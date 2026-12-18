import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  ASR_ENGINES,
  AsrError,
  createAsrEngine,
  describeAsrStatus,
  __testing,
} from '../host/asr-engine.js'
import { createModelWarmups, localWarmups } from '../host/model-warmup.js'

// A stand-in for tools/asr/funasr_cli.py: same stdin/stdout protocol, Node only,
// so the adapter can be tested without Python, FunASR, or a GPU.
const FAKE_CLI = `
const fs = require('node:fs')
let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => { input += chunk })
process.stdin.on('end', () => {
  const request = JSON.parse(input.split('\\n')[0] || '{}')
  const mode = process.env.FAKE_MODE || ''
  if (request.action === 'probe') {
    console.log(JSON.stringify({
      ok: true, engine: 'funasr', version: '9.9.9', device: 'cuda:0',
      deviceName: 'Fake GPU', cuda: true, funasr: '1.4.29',
      engines: [
        { id: 'paraformer', available: true, loaded: true },
        { id: 'nano', available: true, loaded: false },
      ],
    }))
    return
  }
  if (request.action !== 'transcribe') {
    console.log(JSON.stringify({ ok: false, code: 'bad-action', message: 'unknown action' }))
    process.exitCode = 1
    return
  }
  if (mode === 'fail') {
    console.log(JSON.stringify({ ok: false, code: 'asr-load-failed', message: 'model load failed' }))
    process.exitCode = 1
    return
  }
  if (mode === 'hang') {
    setTimeout(() => {}, 60000)
    return
  }
  console.log(JSON.stringify({ phase: 'loading', progress: 0.1 }))
  console.log(JSON.stringify({ phase: 'transcribing', progress: 0.5 }))
  const payload = mode === 'empty'
    ? { engine: request.engine, model: 'empty', audioSeconds: 25, segments: [] }
    : {
        engine: request.engine,
        model: request.engine === 'nano' ? 'Fun-ASR-Nano-2512' : 'SeACo-Paraformer-large',
        device: 'cuda:0',
        deviceName: 'Fake GPU',
        text: '弯的趋势会是怎么样？第二部分呢。',
        audioSeconds: 12.5,
        inferenceSeconds: 3.25,
        segments: [
          { startMs: 300, endMs: 1860, text: '弯的趋势会是怎么样？' },
          { startMs: 2640, endMs: 9660, text: '第二部分呢。' },
        ],
      }
  if (request.output) fs.writeFileSync(request.output, JSON.stringify(payload), 'utf8')
  console.log(JSON.stringify({ ok: true, output: request.output, segmentCount: payload.segments.length }))
})
`

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-asr-'))
  const cliPath = path.join(root, 'fake-cli.cjs')
  fs.writeFileSync(cliPath, FAKE_CLI, 'utf8')
  const audioPath = path.join(root, 'audio.wav')
  fs.writeFileSync(audioPath, Buffer.alloc(64))
  return { root, cliPath, audioPath, store: { bootstrap: root } }
}

function commandConfig(cliPath, extra = {}) {
  return {
    asr: { mode: 'command', command: process.execPath, args: [cliPath], timeoutMs: 60000, ...extra },
  }
}

test('without asr-engine.json the status is configured=false and every engine is unavailable', async () => {
  const { store } = makeRoot()
  const engine = createAsrEngine({ store })
  const status = await engine.status(false)
  assert.equal(status.configured, false)
  assert.equal(status.available, false)
  assert.equal(status.mode, null)
  assert.equal(status.engines.length, ASR_ENGINES.length)
  for (const item of status.engines) {
    assert.equal(item.available, false)
    assert.equal(item.loaded, false)
  }
  assert.equal(describeAsrStatus(status), '未配置外部转写引擎')
})

test('an unreadable asr-engine.json is reported as invalid instead of crashing', async () => {
  const { root, store } = makeRoot()
  fs.writeFileSync(path.join(root, 'asr-engine.json'), JSON.stringify({ mode: 'http' }), 'utf8')
  const engine = createAsrEngine({ store })
  const status = await engine.status(false)
  assert.equal(status.configured, false)
  assert.match(status.message, /格式/)
})

test('command mode probes the bridge and exposes the two FunASR engines', async () => {
  const { cliPath, store } = makeRoot()
  const engine = createAsrEngine({ store, config: commandConfig(cliPath) })
  const status = await engine.status(false)
  assert.equal(status.configured, true)
  assert.equal(status.available, true)
  assert.equal(status.mode, 'command')
  assert.equal(status.version, '9.9.9')
  assert.equal(status.deviceName, 'Fake GPU')
  assert.equal(status.cuda, true)
  assert.equal(status.funasr, '1.4.29')
  assert.deepEqual(
    status.engines.map((item) => [item.id, item.available, item.loaded]),
    [['paraformer', true, true], ['nano', true, false]],
  )
  assert.match(describeAsrStatus(status), /Fake GPU/)

  const cached = await engine.status(false)
  assert.equal(cached.available, true)
  const forced = await engine.status(true)
  assert.equal(forced.available, true)
})

test('transcribe() runs the CLI, forwards progress and normalizes segments', async () => {
  const { cliPath, audioPath, store } = makeRoot()
  const engine = createAsrEngine({ store, config: commandConfig(cliPath) })
  const progress = []
  const result = await engine.transcribe({
    audioPath,
    engine: 'nano',
    language: 'zh',
    onProgress: (phase, ratio) => progress.push([phase, ratio]),
  })
  assert.deepEqual(progress.map((item) => item[0]), ['loading', 'transcribing'])
  assert.equal(progress[1][1], 0.5)
  assert.equal(result.engine, 'nano')
  assert.equal(result.model, 'Fun-ASR-Nano-2512')
  assert.equal(result.deviceName, 'Fake GPU')
  assert.equal(result.audioSeconds, 12.5)
  assert.equal(result.inferenceSeconds, 3.25)
  assert.deepEqual(result.segments, [
    { startMs: 300, endMs: 1860, text: '弯的趋势会是怎么样？' },
    { startMs: 2640, endMs: 9660, text: '第二部分呢。' },
  ])
})

test('transcribe() rejects engine failures with the CLI error code', async () => {
  const { cliPath, audioPath, store } = makeRoot()
  const engine = createAsrEngine({ store, config: commandConfig(cliPath, { env: { FAKE_MODE: 'fail' } }) })
  await assert.rejects(
    () => engine.transcribe({ audioPath, engine: 'paraformer' }),
    (error) => error instanceof AsrError && error.code === 'asr-load-failed',
  )
})

test('transcribe() rejects an empty result instead of saving a blank transcript', async () => {
  const { cliPath, audioPath, store } = makeRoot()
  const engine = createAsrEngine({ store, config: commandConfig(cliPath, { env: { FAKE_MODE: 'empty' } }) })
  await assert.rejects(
    () => engine.transcribe({ audioPath, engine: 'paraformer' }),
    (error) => error instanceof AsrError && error.code === 'asr-empty',
  )
})

test('aborting the signal kills the bridge process and reports asr-cancelled', async () => {
  const { cliPath, audioPath, store } = makeRoot()
  const engine = createAsrEngine({ store, config: commandConfig(cliPath, { env: { FAKE_MODE: 'hang' } }) })
  const controller = new AbortController()
  const job = engine.transcribe({ audioPath, engine: 'paraformer', signal: controller.signal })
  setTimeout(() => controller.abort(new Error('cancelled')), 120)
  await assert.rejects(job, (error) => error instanceof AsrError && error.code === 'asr-cancelled')
})

test('an unknown engine id is rejected before spawning anything', async () => {
  const { cliPath, audioPath, store } = makeRoot()
  const engine = createAsrEngine({ store, config: commandConfig(cliPath) })
  await assert.rejects(
    () => engine.transcribe({ audioPath, engine: 'whisper' }),
    (error) => error instanceof AsrError && error.code === 'asr-bad-engine',
  )
})

test('FunASR startup warmup uses the selected local HTTP engine only, rechecks config and refuses redirects', { timeout: 8000 }, async t => {
  const { store } = makeRoot()
  const calls = []
  let redirect = false
  const server = createServer(async (request, response) => {
    let data = ''
    for await (const chunk of request) data += chunk
    calls.push([request.url, JSON.parse(data || '{}')])
    if (redirect && request.url === '/warmup') response.writeHead(307, { location: '/other' })
    response.end('{"ok":true}')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const asr = createAsrEngine({ store })
  const config = value => fs.writeFileSync(asr.configFile, JSON.stringify(value))
  const url = 'http://127.0.0.1:' + server.address().port
  const warmups = createModelWarmups(localWarmups({ asr }), { async get() { return {} } })
  t.after(warmups.dispose)
  const supported = async () => (await warmups.list([])).filter(row => ['nano', 'paraformer'].includes(row.engine))
  for (const settings of [{ command: 'unused' }, { baseUrl: 'https://remote.invalid' }]) {
    config(settings)
    assert.deepEqual(await supported(), [])
    await assert.rejects(warmups.change([], 'asr:nano', true), { code: 'invalid-warmup' })
    await assert.rejects(asr.warmup('nano', { localOnly: true }), { code: 'local-only' })
  }
  config({ baseUrl: url })
  assert.equal((await supported()).length, 2)
  const enabled = await warmups.change([], 'asr:nano', true)
  warmups.start(enabled)
  const hit = new Promise(resolve => server.once('request', (_, response) => response.once('finish', resolve)))
  warmups.restore('asr', 'paraformer')
  warmups.restore('asr', 'nano')
  warmups.restore('asr', 'nano')
  await hit
  redirect = true
  await assert.rejects(asr.warmup('paraformer', { localOnly: true }))
  assert.deepEqual(calls, [['/warmup', { engine: 'nano' }], ['/warmup', { engine: 'paraformer' }]])
  config({ baseUrl: 'https://remote.invalid' })
  await assert.rejects(asr.warmup('nano', { localOnly: true }), { code: 'local-only' })
  assert.deepEqual(await warmups.change(enabled, 'asr:nano', false), [])
})

test('http mode reads /health, keeps the bearer token and streams NDJSON', async () => {
  const { audioPath, store } = makeRoot()
  const calls = []
  const server = createServer((request, response) => {
    calls.push({ method: request.method, url: request.url, auth: request.headers.authorization })
    if (request.url === '/health') {
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({
        ok: true, engine: 'funasr', version: '1.0.0', device: 'cuda:0',
        deviceName: 'HTTP GPU', cuda: true,
        engines: [{ id: 'paraformer', loaded: true }, { id: 'nano', loaded: true }],
      }))
      return
    }
    if (request.url === '/warmup') {
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ ok: true, loaded: ['nano'] }))
      return
    }
    if (request.url === '/transcribe') {
      response.setHeader('content-type', 'application/x-ndjson')
      response.write(JSON.stringify({ phase: 'loading', progress: 0.2 }) + '\n')
      response.write(JSON.stringify({ phase: 'transcribing', progress: 0.8 }) + '\n')
      response.end(JSON.stringify({
        ok: true, engine: 'paraformer', model: 'SeACo-Paraformer-large',
        audioSeconds: 12.5, inferenceSeconds: 2,
        segments: [{ startMs: 300, endMs: 1860, text: '第一部分。' }],
      }) + '\n')
      return
    }
    response.statusCode = 404
    response.end('{}')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const engine = createAsrEngine({
      store,
      config: { asr: { mode: 'http', baseUrl: `http://127.0.0.1:${port}/`, token: 'secret', device: 'cuda:0' } },
    })
    const status = await engine.status(false)
    assert.equal(status.available, true)
    assert.equal(status.deviceName, 'HTTP GPU')
    assert.deepEqual(status.engines.map((item) => item.loaded), [true, true])

    const warm = await engine.warmup('nano')
    assert.deepEqual(warm.loaded, ['nano'])

    const progress = []
    const result = await engine.transcribe({
      audioPath,
      engine: 'paraformer',
      onProgress: (phase, ratio) => progress.push([phase, ratio]),
    })
    assert.deepEqual(progress, [['loading', 0.2], ['transcribing', 0.8]])
    assert.equal(result.model, 'SeACo-Paraformer-large')
    assert.equal(result.segments[0].text, '第一部分。')
    for (const call of calls) assert.equal(call.auth, 'Bearer secret')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('http mode surfaces a bridge HTTP failure as asr-http-failed', async () => {
  const { audioPath, store } = makeRoot()
  const server = createServer((request, response) => {
    response.statusCode = 500
    response.end('engine exploded')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const engine = createAsrEngine({ store, config: { asr: { mode: 'http', baseUrl: `http://127.0.0.1:${port}` } } })
    await assert.rejects(
      () => engine.transcribe({ audioPath, engine: 'nano' }),
      (error) => error instanceof AsrError && /500/.test(error.message),
    )
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('normalizeConfig keeps command defaults and clamps timeouts', () => {
  const defaults = __testing.normalizeConfig({ mode: 'command', command: 'python' })
  assert.equal(defaults.ok, true)
  assert.equal(defaults.value.mode, 'command')
  assert.equal(defaults.value.args.length, 1)
  assert.ok(defaults.value.args[0].endsWith(path.join('tools', 'asr', 'funasr_cli.py')))
  assert.ok(defaults.value.timeoutMs >= 60_000)

  const httpDefault = __testing.normalizeConfig({ mode: 'http', baseUrl: 'http://127.0.0.1:8710/' })
  assert.equal(httpDefault.value.baseUrl, 'http://127.0.0.1:8710')
  assert.equal(httpDefault.value.healthPath, '/health')
  assert.equal(httpDefault.value.transcribePath, '/transcribe')

  assert.equal(__testing.normalizeConfig({ mode: 'http' }).ok, false)
  assert.equal(__testing.normalizeConfig({ mode: 'command' }).ok, false)
  assert.equal(__testing.normalizeConfig({}).ok, false)
  assert.equal(__testing.normalizeConfig(null).ok, false)
})

test('normalizeResult drops empty or inverted segments and clamps to the audio length', () => {
  const result = __testing.normalizeResult({
    audioSeconds: 10,
    segments: [
      { startMs: 0, endMs: 0, text: '' },
      { startMs: 500, endMs: 400, text: '去掉' },
      { startMs: 1200, endMs: 1800, text: '  保留  ' },
      { startMs: 9000, endMs: 12000, text: '截断到音频末尾' },
    ],
  }, 'paraformer')
  assert.deepEqual(result.segments, [
    { startMs: 1200, endMs: 1800, text: '保留' },
    { startMs: 9000, endMs: 10000, text: '截断到音频末尾' },
  ])
  assert.equal(result.model, 'SeACo-Paraformer-large')
})

test('save writes asr-engine.json and merges panel fields', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-asr-save-'))
  const engine = createAsrEngine({ store: { bootstrap: root } })
  const first = await engine.save({ mode: 'http', baseUrl: 'http://127.0.0.1:9', token: 'abc', device: 'cpu' })
  assert.equal(first.configured, true)
  assert.equal(first.source, 'file')
  assert.equal(first.values.tokenSet, true)
  assert.equal(first.values.device, 'cpu')
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'asr-engine.json'), 'utf8'))
  assert.deepEqual(Object.keys(onDisk).sort(), ['baseUrl', 'device', 'mode', 'token'])
  // An empty token field means "keep the stored one".
  const second = await engine.save({ mode: 'http', baseUrl: 'http://127.0.0.1:9' })
  assert.equal(second.values.tokenSet, true)
  const kept = JSON.parse(fs.readFileSync(path.join(root, 'asr-engine.json'), 'utf8'))
  assert.equal(kept.token, 'abc')
  await engine.save({ mode: 'command', command: process.execPath, argsText: '--version' })
  const commandConfig = JSON.parse(fs.readFileSync(path.join(root, 'asr-engine.json'), 'utf8'))
  assert.deepEqual(commandConfig.args, ['--version'])
  const reset = await engine.save({ reset: true })
  assert.equal(reset.configured, false)
  assert.equal(reset.source, 'missing')
})

test('panel helpers keep argv quoting and omit defaults from the file', () => {
  const { splitArgs, toFileConfig, mergeConfig, bundledCli } = __testing
  assert.deepEqual(splitArgs('--flag "C:\\Program Files\\x.py"'), ['--flag', 'C:\\Program Files\\x.py'])
  const merged = mergeConfig(null, { mode: 'command', command: 'py.exe', argsText: '' })
  const file = toFileConfig({
    ...merged,
    args: [bundledCli],
    device: '',
    timeoutMs: 45 * 60 * 1000,
  })
  assert.deepEqual(file, { mode: 'command', command: 'py.exe' })
})