import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { withRecordingLock } from '../host/storage.js'
import { registerTestWorkbench } from './host-fixture.mjs'

// Fake FunASR CLI: same one-line JSON stdin / NDJSON stdout protocol as
// tools/asr/funasr_cli.py, without Python or a GPU.
const FAKE_ASR_CLI = `
const fs = require('node:fs')
let raw = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => { raw += chunk })
process.stdin.on('end', () => {
  const request = JSON.parse(raw.split('\\n')[0] || '{}')
  if (request.action === 'probe') {
    console.log(JSON.stringify({
      ok: true, engine: 'funasr', version: '1.0.0', device: 'cuda:0',
      deviceName: 'Route GPU', cuda: true, funasr: '1.4.29',
      engines: [{ id: 'paraformer', loaded: true }, { id: 'nano', loaded: false }],
    }))
    return
  }
  if (request.action !== 'transcribe') {
    console.log(JSON.stringify({ ok: false, code: 'bad-action', message: 'unknown' }))
    process.exitCode = 1
    return
  }
  console.log(JSON.stringify({ phase: 'loading', progress: 0.2 }))
  console.log(JSON.stringify({ phase: 'transcribing', progress: 0.7 }))
  const payload = {
    engine: request.engine,
    model: request.engine === 'nano' ? 'Fun-ASR-Nano-2512' : 'SeACo-Paraformer-large',
    device: 'cuda:0',
    deviceName: 'Route GPU',
    audioSeconds: 0.4,
    inferenceSeconds: 0.05,
    segments: [
      { startMs: 60, endMs: 180, text: '弯的趋势会是怎么样？' },
      { startMs: 220, endMs: 380, text: '第二部分呢。' },
    ],
  }
  fs.writeFileSync(request.output, JSON.stringify(payload), 'utf8')
  console.log(JSON.stringify({ ok: true, output: request.output, segmentCount: 2 }))
})
`

const RECORDING_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

function canonicalWav(seconds = 0.4, sampleRate = 16000) {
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

async function setup({ configureAsr = true, withSpeech = true, physicalMiB = 16384 } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aw-asr-routes-'))
  const workspace = path.join(root, 'workspace')
  const dataRoot = path.join(root, 'bootstrap')
  await fs.mkdir(workspace, { recursive: true })
  await fs.mkdir(dataRoot, { recursive: true })

  // Seed one recording with canonical 16 kHz mono WAV.
  const recordingDir = path.join(dataRoot, 'recordings', RECORDING_ID)
  await fs.mkdir(recordingDir, { recursive: true })
  await fs.writeFile(path.join(recordingDir, 'recording.json'), JSON.stringify({
    schemaVersion: 3,
    id: RECORDING_ID,
    title: '渠道洽谈',
    durationMs: 400,
    transcription: { status: 'none' },
    createdAt: '2026-12-03T06:00:00.000Z',
    revision: 1,
  }))
  await fs.writeFile(path.join(recordingDir, 'audio.wav'), canonicalWav(0.4))

  if (configureAsr) {
    const cliPath = path.join(root, 'fake-asr-cli.cjs')
    await fs.writeFile(cliPath, FAKE_ASR_CLI, 'utf8')
    await fs.writeFile(path.join(dataRoot, 'asr-engine.json'), JSON.stringify({
      mode: 'command',
      command: process.execPath,
      args: [cliPath],
      timeoutMs: 30000,
    }))
  }

  const routes = new Map()
  const ctx = {
    effect(fn) {
      const dispose = fn()
      return () => { if (typeof dispose === 'function') dispose() }
    },
    connection: {
      fetch: {
        register({ path: routePath, methods, fetch }) {
          routes.set(routePath, { methods, fetch })
          return () => routes.delete(routePath)
        },
      },
    },
    sessions: {
      get(id) {
        return id === 'session-test' ? { header: { cwd: workspace } } : undefined
      },
    },
    get(name) {
      if (name === 'sessions') return this.sessions
      if (name === 'speechToText' && withSpeech) {
        return {
          snapshot: () => ({
            selection: { providerId: 'audio-workbench-sensevoice' },
            providers: [{
              id: 'audio-workbench-sensevoice',
              name: 'SenseVoiceSmall',
              location: 'local',
              languages: ['auto', 'zh', 'en', 'ja', 'ko', 'yue'],
              preparation: { phase: 'ready' },
            }],
          }),
        }
      }
      if (name === 'tools') return { register() { return () => undefined } }
      if (name === 'agents') return { get() { return undefined } }
      return undefined
    },
  }
  registerTestWorkbench(ctx, { dataRoot }, { physicalMiB, reserveMiB: 512 })
  return { root, workspace, dataRoot, routes }
}

function route(routes, name) {
  const entry = routes.get(`/api/audio-workbench/${name}`)
  assert.ok(entry, `route ${name} is registered`)
  return entry
}

async function call(routes, name, { method = 'GET', query = '', body } = {}) {
  const entry = route(routes, name)
  const init = { method, headers: {} }
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  return entry.fetch(new Request(`http://local.test/api/audio-workbench/${name}${query}`, init))
}

async function waitForTranscript(routes, predicate, timeoutMs = 6000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const response = await call(routes, 'transcript', { query: `?sessionId=session-test&id=${RECORDING_ID}` })
    if (response.status === 200) {
      const body = await response.json()
      if (predicate(body)) return body
    }
    await new Promise((resolve) => setTimeout(resolve, 60))
  }
  throw new Error('timed out waiting for transcript')
}

test('speech status lists the bundled provider, two configured FunASR engines and an unconfigured local service', async () => {
  const { routes } = await setup()
  const response = await call(routes, 'speech', { query: '?sessionId=session-test' })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.available, true)
  assert.equal(body.providerId, 'audio-workbench-sensevoice')
  const ids = body.engines.map((item) => item.id)
  assert.deepEqual(ids, ['sensevoice', 'paraformer', 'nano', 'zipformer', 'qwen3-asr', 'local-asr'])
  assert.ok(body.engines.slice(3).every(engine => engine.available === false))
  assert.equal(body.engines[0].builtin, true)
  assert.equal(body.engines[1].available, true)
  assert.equal(body.engines[1].loaded, true)
  assert.equal(body.engines[2].loaded, false)
  assert.equal(body.asr.configured, true)
  assert.equal(body.asr.mode, 'command')
  assert.match(body.asr.summary, /Route GPU/)
})

test('model metadata and lightweight ASR do not start a configured command, choosing FunASR probes it', async t => {
  const { root, routes } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const marker = path.join(root, 'started')
  await fs.writeFile(path.join(root, 'fake-asr-cli.cjs'), FAKE_ASR_CLI.replace("let raw = ''",
    "fs.appendFileSync(" + JSON.stringify(marker) + ", '1'); let raw = ''"))
  await call(routes, 'voice/engines')
  await call(routes, 'asr', { query: '?probe=0' })
  for (const engine of ['sensevoice', 'zipformer', 'local-asr']) {
    const status = await (await call(routes, 'speech', { query: '?engine=' + engine })).json()
    assert.equal(status.engines.find(item => item.id === 'paraformer').unchecked, true)
  }
  await assert.rejects(fs.stat(marker), { code: 'ENOENT' })
  const selected = await (await call(routes, 'speech', { query: '?engine=nano' })).json()
  assert.equal(selected.asr.available, true)
  assert.equal(await fs.readFile(marker, 'utf8'), '1')
})

test('custom command ASR runs the registered bridge with the custom model ID', async t => {
  const { root, dataRoot, routes } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const entry = { name: 'Test ASR', runtime: 'command', kind: 'asr', command: process.execPath, args: [path.join(root, 'fake-asr-cli.cjs')] }
  await fs.writeFile(path.join(dataRoot, 'models-v1.json'), JSON.stringify({ version: 1, models: { 'user-file': entry } }))
  const started = await call(routes, 'transcribe', { method: 'POST', body: { id: RECORDING_ID, engine: 'user-file' } })
  assert.equal(started.status, 202)
  const { transcript } = await waitForTranscript(routes, body => body.transcript?.status === 'done')
  assert.equal(transcript.engineId, 'user-file')
  assert.equal(transcript.segments.length, 2)
})

test('asr/check forces a fresh probe and asr/warmup rejects the bundled engine', async () => {
  const { routes } = await setup()
  const status = await call(routes, 'asr/check', { method: 'POST', query: '?sessionId=session-test', body: {} })
  assert.equal(status.status, 200)
  const statusBody = await status.json()
  assert.equal(statusBody.configured, true)
  assert.equal(statusBody.available, true)

  const badWarmup = await call(routes, 'asr/warmup', {
    method: 'POST', query: '?sessionId=session-test', body: { engine: 'sensevoice' },
  })
  assert.equal(badWarmup.status, 400)
  assert.equal((await badWarmup.json()).error, 'bad-engine')

  const warmup = await call(routes, 'asr/warmup', {
    method: 'POST', query: '?sessionId=session-test', body: { engine: 'nano' },
  })
  assert.equal(warmup.status, 200)
  assert.equal((await warmup.json()).ok, true)
  assert.equal((await (await call(routes, 'asr/warmup', {
    method: 'POST', query: '?sessionId=session-test', body: { engine: 'whisper' },
  })).json()).error, 'bad-engine')
})

test('asr config can be read and rewritten from the panel', async () => {
  const { routes, dataRoot } = await setup()
  const initial = await call(routes, 'asr', { query: '?sessionId=session-test' })
  assert.equal(initial.status, 200)
  const before = await initial.json()
  assert.equal(before.source, 'file')
  assert.equal(before.values.mode, 'command')
  assert.equal(before.values.command, process.execPath)
  assert.ok(before.configFile.endsWith('asr-engine.json'))

  const saved = await call(routes, 'asr/config', {
    method: 'POST',
    query: '?sessionId=session-test',
    body: { mode: 'http', baseUrl: 'http://127.0.0.1:9', device: 'cpu', timeoutMinutes: '30' },
  })
  assert.equal(saved.status, 200)
  const after = await saved.json()
  assert.equal(after.configured, true)
  assert.equal(after.mode, 'http')
  assert.equal(after.values.baseUrl, 'http://127.0.0.1:9')
  assert.equal(after.values.device, 'cpu')
  assert.equal(after.values.timeoutMinutes, 30)
  assert.equal(after.values.tokenSet, false)

  const onDisk = JSON.parse(await fs.readFile(path.join(dataRoot, 'asr-engine.json'), 'utf8'))
  assert.equal(onDisk.mode, 'http')
  assert.equal(onDisk.baseUrl, 'http://127.0.0.1:9')
  assert.equal(onDisk.device, 'cpu')

  const reset = await call(routes, 'asr/config', {
    method: 'POST', query: '?sessionId=session-test', body: { reset: true },
  })
  assert.equal(reset.status, 200)
  const cleared = await reset.json()
  assert.equal(cleared.configured, false)
  await assert.rejects(fs.readFile(path.join(dataRoot, 'asr-engine.json'), 'utf8'))
})

test('asr config rejects an invalid baseUrl instead of writing it', async () => {
  const { routes, dataRoot } = await setup()
  const response = await call(routes, 'asr/config', {
    method: 'POST', query: '?sessionId=session-test', body: { mode: 'http', baseUrl: 'not-a-url' },
  })
  assert.equal(response.status, 400)
  assert.equal((await response.json()).error, 'asr-invalid-config')
  const onDisk = JSON.parse(await fs.readFile(path.join(dataRoot, 'asr-engine.json'), 'utf8'))
  assert.equal(onDisk.mode, 'command')
})

test('a queued recording has one active job across both engine paths and can be cancelled before recognition', async t => {
  const { routes, root, dataRoot } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const post = (name, body) => call(routes, name, { method: 'POST', body })
  for (const engine of ['sensevoice', 'paraformer']) {
    let requestId
    // Hold the same recording lock as the importer so neither engine can finish before cancellation.
    await withRecordingLock(await fs.realpath(dataRoot), RECORDING_ID, async () => {
      const start = engine => post('transcribe', { id: RECORDING_ID, engine })
      const first = await start(engine)
      assert.equal(first.status, 202)
      requestId = (await first.json()).task.requestId
      const second = await (await start(engine === 'sensevoice' ? 'paraformer' : 'sensevoice')).json()
      assert.equal(second.task.requestId, requestId)
      assert.equal(second.task.engine, engine)
      const speech = await (await call(routes, 'speech')).json()
      assert.equal(speech.task.requestId, requestId)
      assert.equal((await post('recordings/delete', { id: RECORDING_ID })).status, 409)
      assert.equal((await post('asr/models', { migrate: true })).status, 409)
      assert.equal((await post('transcribe/cancel', { id: RECORDING_ID })).status, 200)
    })
    const cancelled = await waitForTranscript(routes, body => body.task?.phase === 'cancelled')
    assert.equal(cancelled.task.requestId, requestId)
    assert.equal(cancelled.task.error, '已取消')
    assert.equal((await (await call(routes, 'speech')).json()).task, null)
    assert.equal((await post('transcribe/cancel', { id: RECORDING_ID })).status, 409)
    assert.equal((await post('transcribe', { id: RECORDING_ID, retryId: requestId })).status, 409)
  }
})

test('transcribing with an external engine stores its segments and engine name', async () => {
  const { routes, dataRoot } = await setup()
  const response = await call(routes, 'transcribe', {
    method: 'POST',
    query: '?sessionId=session-test',
    body: { id: RECORDING_ID, engine: 'paraformer', language: 'zh' },
  })
  assert.equal(response.status, 202)
  const started = await response.json()
  assert.equal(started.status, 'running')
  assert.equal(started.task.engine, 'paraformer')

  const transcript = await waitForTranscript(routes, (body) => body.transcript?.status === 'done').then((body) => body.transcript)
  assert.equal(transcript.status, 'done')
  assert.equal(transcript.engine, 'SeACo-Paraformer-large')
  assert.equal(transcript.engineId, 'paraformer')
  assert.equal(transcript.providerId, 'asr:paraformer')
  assert.equal(transcript.segments.length, 2)
  assert.deepEqual(transcript.segments.map((item) => [item.id, item.startMs, item.endMs, item.text]), [
    ['seg-1', 60, 180, '弯的趋势会是怎么样？'],
    ['seg-2', 220, 380, '第二部分呢。'],
  ])
  assert.equal(transcript.text, transcript.segments.map((item) => item.text).join('\n'))

  // The transcript is committed just before the recording meta is patched, so
  // wait for the meta instead of assuming they land in the same tick.
  const metaPath = path.join(dataRoot, 'recordings', RECORDING_ID, 'recording.json')
  const deadline = Date.now() + 3000
  let meta = null
  while (Date.now() < deadline) {
    meta = JSON.parse(await fs.readFile(metaPath, 'utf8'))
    if (meta.transcription?.status === 'done') break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.equal(meta.transcription.status, 'done')
  assert.equal(meta.transcription.engineId, 'paraformer')
  assert.equal(meta.transcription.engine, 'SeACo-Paraformer-large')
  assert.equal(meta.transcription.language, 'zh')
  assert.equal(meta.transcription.segmentCount, 2)
})

test('retranscription replaces engine metadata and counts, archives the previous edit and repairs legacy summaries on read', async t => {
  const { routes, root, dataRoot } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const dir = path.join(dataRoot, 'recordings', RECORDING_ID)
  const metaPath = path.join(dir, 'recording.json')
  const submit = async engine => {
    const response = await call(routes, 'transcribe', { method: 'POST', body: { id: RECORDING_ID, engine } })
    assert.equal(response.status, 202)
    const { task } = await response.json()
    return waitForTranscript(routes, state => state.task?.requestId === task.requestId && state.task.phase === 'done')
  }
  const first = await submit('paraformer')
  const edit = await call(routes, 'segment', { method: 'POST', body: {
    recordingId: RECORDING_ID, segmentId: 'seg-1', text: '已校对', expectedRevision: first.transcript.revision,
  } })
  assert.equal(edit.status, 200)
  const empty = await submit('sensevoice')
  assert.equal(empty.status.engineId, 'sensevoice')
  assert.equal(empty.status.segmentCount, 0)
  assert.equal(empty.status.textRevision, empty.transcript.textRevision)
  const current = await submit('nano')
  assert.equal(current.status.engineId, 'nano')
  assert.equal(current.status.segmentCount, 2)
  assert.equal(current.status.textRevision, current.transcript.textRevision)
  const oldFiles = (await fs.readdir(dir)).filter(name => name.startsWith('transcript-'))
  assert.equal(oldFiles.length, 2)
  const old = await Promise.all(oldFiles.map(async name => JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'))))
  assert.equal(old.find(row => row.engineId === 'paraformer').segments[0].editedText, '已校对')
  const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'))
  assert.equal(meta.transcription.engineId, 'nano')
  meta.transcription.engineId = 'sensevoice'
  await fs.writeFile(metaPath, JSON.stringify(meta))
  const transcriptPath = path.join(dir, 'transcript.json')
  const legacy = { ...current.transcript }
  delete legacy.engineId
  await fs.writeFile(transcriptPath, JSON.stringify(legacy))
  const list = await (await call(routes, 'recordings')).json()
  assert.equal(list.recordings[0].transcription.engineId, 'nano')
  const state = await (await call(routes, 'transcript', { query: '?id=' + RECORDING_ID })).json()
  assert.equal(state.status.engineId, 'nano')
  assert.equal(state.transcript.engineId, 'nano')
  assert.equal(JSON.parse(await fs.readFile(metaPath, 'utf8')).transcription.engineId, 'sensevoice')
  assert.equal(JSON.parse(await fs.readFile(transcriptPath, 'utf8')).engineId, undefined)
})

test('a failed retranscription before reading audio keeps the existing transcript and its summary', async t => {
  const { routes, root, dataRoot } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const submit = engine => call(routes, 'transcribe', { method: 'POST', body: { id: RECORDING_ID, engine } })
  assert.equal((await submit('paraformer')).status, 202)
  const first = await waitForTranscript(routes, state => state.task?.phase === 'done')
  const dir = path.join(dataRoot, 'recordings', RECORDING_ID)
  await fs.rename(path.join(dir, 'audio.wav'), path.join(dir, 'unavailable.wav'))
  assert.equal((await submit('nano')).status, 202)
  const after = await waitForTranscript(routes, state => state.task?.phase === 'failed')
  assert.ok(after.task.error)
  assert.deepEqual(after.transcript, first.transcript)
  assert.deepEqual(after.status, first.status)
  const list = await (await call(routes, 'recordings')).json()
  assert.deepEqual(list.recordings[0].transcription, first.status)
})

test('a command engine under memory pressure fails explicitly without changing engines', async () => {
  const { routes } = await setup({ physicalMiB: 4520 })
  const response = await call(routes, 'transcribe', {
    method: 'POST', query: '?sessionId=session-test', body: { id: RECORDING_ID, engine: 'paraformer' },
  })
  assert.equal(response.status, 202)
  const { transcript, status } = await waitForTranscript(routes, body => body.task?.phase === 'failed')
  assert.equal(status.engineId, 'paraformer')
  assert.equal(status.engine, transcript.engine)
  assert.equal(status.segmentCount, 0)
  assert.match(transcript.error, /可用内存/)
  assert.equal(transcript.engineId, 'paraformer')
  assert.equal(transcript.segments.length, 0)
  const retryId = (await response.json()).task.requestId
  const submit = () => call(routes, 'transcribe', { method: 'POST', body: { id: RECORDING_ID, retryId, engine: 'sensevoice' } })
  const retry = await submit()
  assert.equal(retry.status, 202)
  assert.equal((await retry.json()).task.engine, 'paraformer')
  assert.equal((await submit()).status, 409)
  await waitForTranscript(routes, body => body.task?.phase === 'failed')
})

test('an unknown engine id is rejected by the route before starting a task', async () => {
  const { routes } = await setup()
  const response = await call(routes, 'transcribe', {
    method: 'POST', query: '?sessionId=session-test', body: { id: RECORDING_ID, engine: 'whisper' },
  })
  assert.equal(response.status, 400)
  assert.equal((await response.json()).error, 'bad-engine')
})

test('without asr-engine.json the external engine fails honestly instead of pretending', async () => {
  const { routes } = await setup({ configureAsr: false })
  const response = await call(routes, 'transcribe', {
    method: 'POST', query: '?sessionId=session-test', body: { id: RECORDING_ID, engine: 'nano' },
  })
  assert.equal(response.status, 202)
  const transcript = await waitForTranscript(routes, (body) => body.transcript?.status === 'failed').then((body) => body.transcript)
  assert.equal(transcript.status, 'failed')
  assert.match(transcript.error, /配置识别模型/)
})

test('speech status still works when the bundled speech service is missing', async () => {
  const { routes } = await setup({ withSpeech: false })
  const response = await call(routes, 'speech', { query: '?sessionId=session-test' })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.available, true)
  assert.equal(body.providerId, null)
  assert.equal(body.engines[0].available, false)
  assert.equal(body.engines[1].available, true)
})

test('the model directory can be read, changed and migrated from the panel', async () => {
  const { root, routes, dataRoot } = await setup()
  const previous = { ms: process.env.MODELSCOPE_CACHE, hf: process.env.HF_HOME }
  process.env.MODELSCOPE_CACHE = path.join(root, 'default', 'modelscope')
  process.env.HF_HOME = path.join(root, 'default', 'huggingface')
  try {
    const seed = path.join(root, 'default', 'modelscope', 'hub', 'models', 'paraformer.bin')
    await fs.mkdir(path.dirname(seed), { recursive: true })
    await fs.writeFile(seed, Buffer.alloc(2048, 1))

    const initial = await call(routes, 'asr/models', { query: '?sessionId=session-test' })
    assert.equal(initial.status, 200)
    const before = await initial.json()
    assert.equal(before.modelDir, null)
    assert.equal(before.canMigrate, false)
    assert.ok(before.roots.some((item) => item.key === 'modelscope' && item.bytes === 2048))

    const target = path.join(root, 'models')
    const saved = await call(routes, 'asr/models', {
      method: 'POST', query: '?sessionId=session-test', body: { modelDir: target },
    })
    assert.equal(saved.status, 200)
    const savedBody = await saved.json()
    assert.equal(savedBody.modelDir, target)
    assert.equal(savedBody.canMigrate, true)
    const onDisk = JSON.parse(await fs.readFile(path.join(dataRoot, 'asr-model-dir.json'), 'utf8'))
    assert.equal(onDisk.modelDir, target)

    const migrated = await call(routes, 'asr/models', {
      method: 'POST', query: '?sessionId=session-test', body: { modelDir: target, migrate: true },
    })
    assert.equal(migrated.status, 200)
    const migratedBody = await migrated.json()
    assert.equal(migratedBody.complete, true)
    assert.equal(migratedBody.canMigrate, false)
    assert.ok(await fs.stat(path.join(target, 'modelscope', 'hub', 'models', 'paraformer.bin')))
    await assert.rejects(fs.stat(path.join(root, 'default', 'modelscope')))
  } finally {
    if (previous.ms === undefined) delete process.env.MODELSCOPE_CACHE
    else process.env.MODELSCOPE_CACHE = previous.ms
    if (previous.hf === undefined) delete process.env.HF_HOME
    else process.env.HF_HOME = previous.hf
  }
})

test('a relative model directory is rejected by the route', async () => {
  const { routes, dataRoot } = await setup()
  const response = await call(routes, 'asr/models', {
    method: 'POST', query: '?sessionId=session-test', body: { modelDir: 'models' },
  })
  assert.equal(response.status, 400)
  assert.equal((await response.json()).error, 'asr-invalid-model-dir')
  await assert.rejects(fs.readFile(path.join(dataRoot, 'asr-model-dir.json'), 'utf8'))
})
