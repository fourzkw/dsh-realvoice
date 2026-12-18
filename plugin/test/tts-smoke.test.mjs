import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTtsService } from '../host/tts.js'
import { inspectWav } from '../host/speech.js'

const FAKE_ENGINE = `
import { promises as fs } from 'node:fs'
let raw = ''
for await (const chunk of process.stdin) raw += chunk
const request = JSON.parse(raw.trim())
if (request.action === 'probe') {
  process.stdout.write(JSON.stringify({
    ok: true,
    engine: 'fake-engine',
    version: '1.0',
    defaultModel: 'narrator-v2',
    models: ['probe-v3'],
    voices: [{ id: 'narrator', name: '测试音色', language: 'zh' }],
  }) + '\\n')
  process.exit(0)
}
if (request.action !== 'synthesize') process.exit(2)
if (request.text.includes('[fail]')) {
  process.stdout.write(JSON.stringify({ ok: false, message: '故意失败' }) + '\\n')
  process.exit(1)
}
const seconds = request.text.includes('[slow]') ? 5 : 0.5
process.stdout.write(JSON.stringify({ phase: 'synthesizing', progress: 0.3 }) + '\\n')
await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
const sampleRate = 16000
const frames = Math.round(sampleRate * 0.5)
const buffer = Buffer.alloc(44 + frames * 2)
buffer.write('RIFF', 0, 'ascii')
buffer.writeUInt32LE(36 + frames * 2, 4)
buffer.write('WAVE', 8, 'ascii')
buffer.write('fmt ', 12, 'ascii')
buffer.writeUInt32LE(16, 16)
buffer.writeUInt16LE(1, 20)
buffer.writeUInt16LE(1, 22)
buffer.writeUInt32LE(sampleRate, 24)
buffer.writeUInt32LE(sampleRate * 2, 28)
buffer.writeUInt16LE(2, 32)
buffer.writeUInt16LE(16, 34)
buffer.write('data', 36, 'ascii')
buffer.writeUInt32LE(frames * 2, 40)
await fs.writeFile(request.output, buffer)
process.stdout.write(JSON.stringify({ ok: true }) + '\\n')
`

function silentWav(seconds = 0.4, sampleRate = 16000) {
  const frames = Math.round(sampleRate * seconds)
  const buffer = Buffer.alloc(44 + frames * 2)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + frames * 2, 4)
  buffer.write('WAVE', 8, 'ascii')
  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(frames * 2, 40)
  return buffer
}

async function makeService(voices) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aw-tts-'))
  const enginePath = path.join(root, 'fake-engine.mjs')
  await fs.writeFile(enginePath, FAKE_ENGINE)
  if (voices) {
    await fs.writeFile(path.join(root, 'voices.json'), JSON.stringify({ schemaVersion: 1, voices }))
  }
  const store = { bootstrap: root, file: path.join(root, 'settings.json') }
  const dataRoot = path.join(root, 'data')
  const config = {
    tts: {
      mode: 'command',
      label: 'Fake engine',
      command: process.execPath,
      args: [enginePath],
      model: 'narrator-v1',
      models: ['narrator-v1', 'narrator-v2'],
      voices: [{ id: 'narrator', name: '配置音色', language: 'zh' }],
      maxTextLength: 100,
      speeds: [0.85, 1, 1.15],
    },
  }
  return { root, store, dataRoot, config, service: createTtsService({ store, config }) }
}

async function waitFor(service, dataRoot, sessionId, id, predicate, timeoutMs = 6000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const records = await service.history(dataRoot, sessionId)
    const record = records.find((item) => item.id === id)
    if (record && predicate(record)) return record
    await new Promise((resolve) => setTimeout(resolve, 80))
  }
  throw new Error('timed out waiting for tts record')
}

test('speech catalog omits singing-only entries without modifying the saved library', async t => {
  const song = { id: 'song', label: '历史版本', engine: 'rvc', status: 'ready', capabilities: ['singing-vc'] }
  const speech = { id: 'speech', label: '朗读版本', engine: 'fake', status: 'ready', capabilities: ['tts'] }
  const { root, service } = await makeService([
    { id: 'singing-only', versions: [song] },
    { id: 'mixed', versions: [song, speech] },
  ])
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const file = path.join(root, 'voices.json')
  const original = await fs.readFile(file)
  const { mine } = await service.voices()
  assert.deepEqual(mine.map(v => v.id), ['mixed'])
  assert.deepEqual(mine[0].versions.map(v => v.id), ['speech'])
  assert.deepEqual(await fs.readFile(file), original)
})

test('probe, synthesize, inspect and delete', async () => {
  const { root, dataRoot, service } = await makeService([{
    id: 'mine-1',
    name: '我的音色',
    language: 'zh',
    currentVersionId: 'v1',
    versions: [{ id: 'v1', label: '第一版', status: 'ready', engine: 'fake' }],
  }])

  const status = await service.status()
  assert.equal(status.engine.available, true)
  assert.equal(status.engine.label, 'Fake engine')
  assert.equal(status.engine.defaultModel, 'narrator-v1')
  assert.deepEqual(status.engine.models, ['narrator-v1', 'narrator-v2', 'probe-v3'])
  assert.equal(status.voices[0].id, 'narrator')
  assert.equal(status.mine.length, 1)
  assert.equal(status.mine[0].versionLabel, '第一版')

  const record = await service.synthesize({
    dataRoot,
    sessionId: 'session-test',
    input: { text: '你好，这是一段测试。', voiceId: 'narrator', modelId: 'narrator-v2', speed: 1.1 },
  })
  assert.equal(record.status, 'running')
  assert.equal(record.voiceId, 'narrator')
  assert.equal(record.modelId, 'narrator-v2')

  const done = await waitFor(service, dataRoot, 'session-test', record.id, (item) => item.status === 'done')
  assert.equal(done.status, 'done')
  assert.ok(done.sizeBytes > 44)
  assert.equal(done.durationMs, 500)
  assert.equal(done.sampleRate, 16000)

  const found = await service.audioFile(dataRoot, 'session-test', record.id)
  assert.ok(found)
  const buffer = await fs.readFile(found.file)
  assert.equal(inspectWav(buffer).durationMs, 500)

  assert.equal((await service.history(dataRoot, 'session-test')).length, 1)
  await service.remove(dataRoot, 'session-test', record.id)
  assert.equal((await service.history(dataRoot, 'session-test')).length, 0)
  await fs.rm(root, { recursive: true, force: true })
})

test('synthesis rejects a model that the engine did not advertise', async () => {
  const { root, dataRoot, service } = await makeService()
  await assert.rejects(
    service.synthesize({
      dataRoot,
      sessionId: 'session-bad-model',
      input: { text: '你好', voiceId: 'narrator', modelId: 'unknown-model' },
    }),
    (error) => error?.code === 'tts-bad-model',
  )
  await fs.rm(root, { recursive: true, force: true })
})

test('failed synthesis is recorded with the engine message', async () => {
  const { root, dataRoot, service } = await makeService()
  const record = await service.synthesize({
    dataRoot,
    sessionId: 'session-fail',
    input: { text: '[fail] 这段会失败', voiceId: 'narrator', speed: 1 },
  })
  const failed = await waitFor(service, dataRoot, 'session-fail', record.id, (item) => item.status === 'failed')
  assert.match(failed.error, /故意失败/)
  assert.equal(failed.hasAudio, false)
  await fs.rm(root, { recursive: true, force: true })
})

test('cancel stops a running synthesis and keeps the record', async () => {
  const { root, dataRoot, service } = await makeService()
  const record = await service.synthesize({
    dataRoot,
    sessionId: 'session-cancel',
    input: { text: '[slow] 这段会很慢', voiceId: 'narrator', speed: 1 },
  })
  await new Promise((resolve) => setTimeout(resolve, 250))
  await service.cancel(dataRoot, 'session-cancel', record.id)
  const cancelled = await waitFor(service, dataRoot, 'session-cancel', record.id, (item) => item.status === 'cancelled')
  assert.equal(cancelled.error, '已取消')
  assert.equal((await service.history(dataRoot, 'session-cancel')).length, 1)
  await fs.rm(root, { recursive: true, force: true })
})

test('http engine probes models and returns WAV bytes', async () => {
  const wav = silentWav(0.4)
  let speechBody
  const server = http.createServer((request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ data: [{ id: 'fake-tts' }, { id: 'fake-tts-alt' }] }))
      return
    }
    if (request.url === '/v1/audio/speech' && request.method === 'POST') {
      let raw = ''
      request.on('data', (chunk) => { raw += chunk })
      request.on('end', () => {
        speechBody = JSON.parse(raw)
        response.setHeader('content-type', 'audio/wav')
        response.end(wav)
      })
      return
    }
    response.statusCode = 404
    response.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aw-tts-http-'))
  const service = createTtsService({
    store: { bootstrap: root, file: path.join(root, 'settings.json') },
    config: {
      tts: {
        mode: 'http',
        label: 'HTTP fake',
        baseUrl: `http://127.0.0.1:${port}/v1/`,
        voices: [{ id: 'alloy', name: '默认音色', language: 'zh' }],
        maxTextLength: 100,
      },
    },
  })
  try {
    const status = await service.status()
    assert.equal(status.engine.available, true)
    assert.equal(status.engine.defaultModel, 'fake-tts')
    assert.deepEqual(status.engine.models, ['fake-tts', 'fake-tts-alt'])
    const automatic = await service.synthesize({
      dataRoot: path.join(root, 'data'),
      sessionId: 'session-http',
      input: { text: '默认合成', voiceId: 'alloy' },
    })
    await waitFor(service, path.join(root, 'data'), 'session-http', automatic.id, (item) => item.status === 'done')
    assert.equal(automatic.modelId, 'fake-tts')
    assert.equal(speechBody.model, 'fake-tts')
    const record = await service.synthesize({
      dataRoot: path.join(root, 'data'),
      sessionId: 'session-http',
      input: { text: 'HTTP 合成', voiceId: 'alloy', modelId: 'fake-tts-alt', speed: 1.2 },
    })
    assert.equal(record.modelId, 'fake-tts-alt')
    const done = await waitFor(service, path.join(root, 'data'), 'session-http', record.id, (item) => item.status === 'done')
    assert.equal(done.durationMs, 400)
    assert.equal(done.modelId, 'fake-tts-alt')
    assert.equal(speechBody.model, 'fake-tts-alt')
    assert.equal(speechBody.input, 'HTTP 合成')
    assert.equal(speechBody.voice, 'alloy')
    assert.equal(speechBody.speed, 1.2)
    assert.equal(speechBody.response_format, 'wav')
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('panel edits preserve advanced values in an existing tts-engine.json', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aw-tts-file-'))
  const enginePath = path.join(root, 'fake-engine.mjs')
  await fs.writeFile(enginePath, FAKE_ENGINE)
  await fs.writeFile(path.join(root, 'tts-engine.json'), `\uFEFF${JSON.stringify({
    mode: 'command',
    label: 'File engine',
    command: process.execPath,
    args: [enginePath],
    cwd: root,
    env: { TTS_CONFIG_FIXTURE: 'fixture-value' },
    maxTextLength: 120,
    voices: [{ id: 'narrator', name: '文件音色', language: 'zh', description: '已有说明' }],
  })}`)
  const service = createTtsService({ store: { bootstrap: root, file: path.join(root, 'settings.json') }, config: {} })
  const status = await service.status()
  assert.equal(status.engine.available, true)
  assert.equal(status.engine.label, 'File engine')
  assert.equal(status.voices[0].id, 'narrator')
  assert.equal(status.engine.source, 'file')
  assert.ok(!JSON.stringify(status).includes('fixture-value'))
  await service.saveConfig({ model: 'narrator-v1', voiceIds: ['narrator', 'new-voice'] })
  const edited = JSON.parse(await fs.readFile(path.join(root, 'tts-engine.json'), 'utf8'))
  assert.deepEqual(edited.env, { TTS_CONFIG_FIXTURE: 'fixture-value' })
  assert.equal(edited.cwd, root)
  assert.equal(edited.maxTextLength, 120)
  assert.equal(edited.voices[0].description, '已有说明')
  assert.deepEqual(edited.voices[1], { id: 'new-voice' })
  const restarted = createTtsService({ store: { bootstrap: root }, config: {} })
  assert.equal((await restarted.status()).engine.defaultModel, 'narrator-v1')
  await fs.rm(root, { recursive: true, force: true })
})

test('unconfigured engine disables synthesis honestly', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aw-tts-empty-'))
  const service = createTtsService({ store: { bootstrap: root, file: path.join(root, 'settings.json') }, config: {} })
  const status = await service.status()
  assert.equal(status.engine.available, false)
  assert.equal(status.engine.configured, false)
  await assert.rejects(
    service.synthesize({ dataRoot: root, sessionId: 'session-none', input: { text: '你好', voiceId: 'x' } }),
    /还没有配置/,
  )
  await fs.rm(root, { recursive: true, force: true })
})
