import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { IMPORT_LIMITS } from '../host/index.js'
import { createStore, resolveRoots } from '../host/storage.js'
import { registerTestWorkbench } from './host-fixture.mjs'
import { pcmToWav, segmentPcm } from '../host/speech.js'

const FAKE_ENGINE = `
import { promises as fs } from 'node:fs'
let raw = ''
for await (const chunk of process.stdin) raw += chunk
const request = JSON.parse(raw.trim())
if (request.action === 'probe') {
  process.stdout.write(JSON.stringify({ ok: true, engine: 'fake', version: '1.0', voices: [{ id: 'narrator', name: '测试音色', language: 'zh' }] }) + '\\n')
  process.exit(0)
}
if (request.text.includes('[fail]')) {
  process.stdout.write(JSON.stringify({ ok: false, message: '故意失败' }) + '\\n')
  process.exit(1)
}
if (request.text.includes('[slow]')) {
  process.stdout.write(JSON.stringify({ phase: 'synthesizing', progress: 0.2 }) + '\\n')
  await new Promise((resolve) => setTimeout(resolve, 5000))
}
const sampleRate = 16000
const frames = Math.round(sampleRate * 0.4)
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

async function setup({ noSessions = false, inlineTts = true, output, textToSpeech } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aw-routes-'))
  const workspace = path.join(root, 'workspace')
  const anotherWorkspace = path.join(root, 'another-workspace')
  const enginePath = path.join(root, 'fake-engine.mjs')
  await fs.mkdir(workspace, { recursive: true })
  await fs.mkdir(anotherWorkspace, { recursive: true })
  await fs.writeFile(enginePath, FAKE_ENGINE)
  const routes = new Map()
  const tools = new Map()
  const attachmentFiles = new Map()
  const attachments = []
  const toolService = {
    register(definition) {
      tools.set(definition.name, definition)
      return () => tools.delete(definition.name)
    },
  }
  const sessions = noSessions ? undefined : {
    get(id) {
      if (id === 'session-separate') return { header: { cwd: anotherWorkspace } }
      if (!['session-test', 'session-other'].includes(id)) return undefined
      return {
        header: { cwd: workspace },
        snapshotEvents: () => id === 'session-test' ? [{
          type: 'user/message',
          data: { content: attachments.map((attachment) => ({ type: 'file', attachment })) },
        }] : [],
      }
    },
  }
  let native
  const ctx = {
    provide(name, value) { if (name === 'realVoiceEngines') native = value },
    effect(fn) {
      const dispose = fn()
      return () => { if (typeof dispose === 'function') dispose() }
    },
    inject(_services, callback) {
      callback()
    },
    connection: {
      fetch: {
        register({ path: routePath, methods, fetch }) {
          routes.set(routePath, { methods, fetch })
          return () => routes.delete(routePath)
        },
      },
    },
    get(name) {
      if (name === 'sessions') return sessions
      if (name === 'tools') return toolService
      if (name === 'realVoiceIntegration' && output) return { output: () => output }
      if (name === 'textToSpeech') return textToSpeech
      if (name === 'attachments') return {
        async *readFileStream(ref) { yield attachmentFiles.get(ref.attachmentId) },
      }
      if (name === 'speechToText') return {
        snapshot: () => ({
          providers: [{ id: 'audio-workbench-sensevoice', preparation: { phase: 'ready' } }],
        }),
        resolve: (spec) => spec,
        transcribe: async () => ({ text: '试点从下周开始。' }),
      }
      return undefined
    },
  }
  registerTestWorkbench(ctx, {
    dataRoot: path.join(root, 'bootstrap'),
    tts: inlineTts ? {
      mode: 'command',
      label: 'Fake routes engine',
      command: process.execPath,
      args: [enginePath],
      model: 'fake-model',
      models: ['fake-model', 'fake-model-alt'],
      voices: [{ id: 'narrator', name: '配置音色', language: 'zh' }],
      maxTextLength: 100,
    } : undefined,
  })
  return { root, workspace, anotherWorkspace, routes, tools, enginePath, attachmentFiles, attachments, native }
}

function canonicalWav(seconds = 0.2, sampleRate = 16000) {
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

const RECORDING_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

async function seedRecording(library, { id = RECORDING_ID, title = '渠道洽谈' } = {}) {
  const dir = path.join(library, 'recordings', id)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'recording.json'), JSON.stringify({
    schemaVersion: 3,
    id,
    title,
    durationMs: 5200,
    transcription: { status: 'done', textRevision: 2 },
    createdAt: '2026-11-26T08:00:00.000Z',
    revision: 1,
  }))
  await fs.writeFile(path.join(dir, 'transcript.json'), JSON.stringify({
    recordingId: id,
    status: 'done',
    revision: 7,
    textRevision: 2,
    segments: [
      { id: 'seg-1', startMs: 0, endMs: 1200, text: '开场介绍' },
      { id: 'seg-2', startMs: 1200, endMs: 2600, text: '讨论渠道政策' },
      { id: 'seg-3', startMs: 2600, endMs: 4100, text: '确定先做小范围试点' },
      { id: 'seg-4', startMs: 4100, endMs: 5200, text: '范围外内容' },
    ],
  }))
  await fs.writeFile(path.join(dir, 'audio.wav'), canonicalWav(5.2))
  return dir
}

async function waitForTools(tools, timeoutMs = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (tools.has('audio_workbench_read')) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('timed out waiting for audio workbench tools')
}

function toolExec(sessionId = 'session-test') {
  return {
    agent: { session: { id: sessionId } },
    signal: new AbortController().signal,
  }
}

function route(routes, name) {
  const entry = routes.get(`/api/audio-workbench/${name}`)
  assert.ok(entry, `route ${name} is registered`)
  return entry
}

async function call(routes, name, { method = 'GET', query = '', body, headers = {} } = {}) {
  const entry = route(routes, name)
  const url = `http://local.test/api/audio-workbench/${name}${query}`
  const init = { method, headers: { ...headers } }
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  return entry.fetch(new Request(url, init))
}

async function waitForHistory(routes, sessionId, id, predicate, timeoutMs = 6000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const response = await call(routes, 'tts/history', { query: sessionId ? `?sessionId=${sessionId}` : '' })
    const body = await response.json()
    const record = body.records.find((item) => item.id === id)
    if (record && predicate(record)) return record
    await new Promise((resolve) => setTimeout(resolve, 80))
  }
  throw new Error('timed out waiting for history')
}
test('the workbench needs no sessions service, but chat actions and forged scopes fail closed', async t => {
  const { root, routes, tools } = await setup({ noSessions: true })
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  for (const name of ['settings', 'speech', 'recordings', 'tts', 'tts/history', 'voice/engines',
    'voice/setup', 'voice/profile', 'voice/turbo', 'voice/references']) {
    assert.equal((await call(routes, name)).status, 200, name)
  }
  for (const name of ['session-audio', 'session-audio/file']) {
    assert.equal((await call(routes, name)).status, 404, name)
  }
  for (const name of ['voice/listen', 'voice/call', 'voice/review', 'voice/say']) {
    assert.equal((await call(routes, name, { method: 'POST', body: {} })).status, 404, name)
  }
  for (const query of ['?sessionId=', '?sessionId=closed', '?sessionId=unknown&sessionId=unknown', '?sessionId=..']) {
    assert.equal((await call(routes, 'recordings', { query })).status, 404, query)
  }
  const upload = suffix => route(routes, 'recordings/import').fetch(new Request(
    'http://local.test/api/audio-workbench/recordings/import?title=Sample' + suffix,
    { method: 'POST', body: canonicalWav() },
  ))
  assert.equal((await upload('&attachmentId=unowned')).status, 404)
  const imported = await upload('')
  assert.equal(imported.status, 201)
  const { id } = await imported.json()
  const query = '?id=' + id
  assert.equal((await call(routes, 'audio', { query })).status, 200)
  assert.equal((await call(routes, 'recordings')).status, 200)
  const started = await call(routes, 'tts/synthesize', { method: 'POST', body: { text: '工作台', voiceId: 'narrator' } })
  assert.equal(started.status, 202)
  const { record } = await started.json()
  const done = await waitForHistory(routes, '', record.id, item => item.status === 'done')
  assert.equal((await call(routes, 'tts/audio', { query: '?id=' + done.id })).status, 200)
  assert.equal((await call(routes, 'tts/delete', { method: 'POST', body: { id: done.id } })).status, 200)
  await waitForTools(tools)
  await assert.rejects(tools.get('audio_workbench_read').execute({ action: 'list' }, toolExec()), { code: 'unknown-session' })
})


test('recording import, list and range audio still work', async () => {
  const { root, routes, attachments } = await setup()
  attachments.push({ attachmentId: 'att-1', name: 'range-test.wav', bytes: 6400 })
  const wav = canonicalWav(0.2)
  const entry = route(routes, 'recordings/import')
  const response = await entry.fetch(new Request(
    'http://local.test/api/audio-workbench/recordings/import?sessionId=session-test&title=RangeTest&attachmentId=att-1',
    { method: 'POST', headers: { 'content-type': 'audio/wav', 'content-length': String(wav.length) }, body: wav },
  ))
  assert.equal(response.status, 201)
  const meta = await response.json()
  assert.equal(meta.title, 'RangeTest')
  assert.equal(meta.durationMs, 200)
  assert.equal(meta.attachmentId, 'att-1')

  const plain = await (await call(routes, 'recordings')).json()
  assert.equal(plain.recordings[0].id, meta.id)
  for (const field of ['attachmentId', 'attachmentSessionId', 'sessionId']) {
    assert.equal(field in plain.recordings[0], false)
  }
  const own = await (await call(routes, 'session-audio', { query: '?sessionId=session-test' })).json()
  assert.equal(own.items[0].recordingId, meta.id)
  const other = await (await call(routes, 'session-audio', { query: '?sessionId=session-other' })).json()
  assert.deepEqual(other.items, [])
  const duplicate = '?sessionId=session-test&sessionId=session-other'
  assert.equal((await call(routes, 'recordings', { query: duplicate })).status, 404)

  const list = await (await call(routes, 'recordings', { query: '?sessionId=session-test' })).json()
  assert.equal(list.recordings.length, 1)
  assert.equal(list.recordings[0].id, meta.id)
  const shared = await (await call(routes, 'recordings', { query: '?sessionId=session-other' })).json()
  assert.equal(shared.recordings[0].id, meta.id)
  assert.equal(shared.recordings[0].attachmentId, undefined)
  const separate = await (await call(routes, 'recordings', { query: '?sessionId=session-separate' })).json()
  assert.equal(separate.recordings[0].id, meta.id)
  assert.equal(separate.recordings[0].attachmentId, undefined)

  const audio = await call(routes, 'audio', {
    query: `?sessionId=session-other&id=${meta.id}`,
    headers: { range: 'bytes=10-59' },
  })
  assert.equal(audio.status, 206)
  assert.equal(audio.headers.get('content-range'), `bytes 10-59/${wav.length}`)
  assert.equal((await audio.arrayBuffer()).byteLength, 50)

  const invalid = await route(routes, 'audio').fetch(new Request(
    `http://local.test/api/audio-workbench/audio?sessionId=session-test&id=${meta.id}`,
    { headers: { range: 'bytes=999999-' } },
  ))
  assert.equal(invalid.status, 416)
  const independent = await call(routes, 'audio', { query: '?sessionId=session-separate&id=' + meta.id })
  assert.equal(independent.status, 200)

  await fs.rm(root, { recursive: true, force: true })
})

test('recording import validates streamed audio even with supplied peaks and cleans up rejected files', async t => {
  const { root, routes } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const entry = route(routes, 'recordings/import')
  const upload = body => entry.fetch(new Request('http://local.test/api/audio-workbench/recordings/import', {
    method: 'POST', body, headers: { 'x-audio-peaks': '[0.125,0.5]' },
  }))
  const missing = await upload(null)
  assert.equal(missing.status, 400)
  assert.equal((await missing.json()).error, 'empty-body')
  for (const bad of [Buffer.alloc(16), canonicalWav(0.1, 44100)]) {
    const invalid = await upload(bad)
    assert.equal(invalid.status, 415)
    assert.equal((await invalid.json()).error, 'invalid-wav')
  }
  const dir = path.join(root, 'bootstrap', 'recordings')
  assert.deepEqual(await fs.readdir(dir), [])
  const wav = canonicalWav(2.5)
  const imported = await upload(wav)
  assert.equal(imported.status, 201)
  const meta = await imported.json()
  assert.deepEqual(meta.peaks, [0.125, 0.5])
  assert.equal(meta.durationMs, 2500)
  assert.deepEqual(await fs.readFile(path.join(dir, meta.id, 'audio.wav')), wav)
})

test('recording import rejects excessive file size and duration before writing', async () => {
  const { root, workspace, routes } = await setup()
  const entry = route(routes, 'recordings/import')
  const url = 'http://local.test/api/audio-workbench/recordings/import?sessionId=session-test&title=LimitTest'

  const tooLarge = await entry.fetch(new Request(url, {
    method: 'POST',
    headers: {
      'content-type': 'audio/wav',
      'content-length': String(IMPORT_LIMITS.maxFileBytes + 1),
    },
    body: new Uint8Array(1),
  }))
  assert.equal(tooLarge.status, 413)
  assert.equal((await tooLarge.json()).error, 'too-large')

  const tooLong = await entry.fetch(new Request(url, {
    method: 'POST',
    headers: {
      'content-type': 'audio/wav',
      'content-length': String(IMPORT_LIMITS.maxCanonicalBytes + 1),
    },
    body: new Uint8Array(1),
  }))
  assert.equal(tooLong.status, 413)
  assert.equal((await tooLong.json()).error, 'audio-too-long')
  assert.ok(IMPORT_LIMITS.maxCanonicalBytes < IMPORT_LIMITS.maxFileBytes)
  assert.equal(await fs.stat(path.join(workspace, '.audio-workbench')).catch(() => null), null)

  await fs.rm(root, { recursive: true, force: true })
})

test('tts routes reject malformed requests and ambiguous session scopes before dispatch', async t => {
  const { root, routes } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const query = '?sessionId=session-test&sessionId=session-other'
  for (const name of ['tts', 'tts/check', 'tts/config', 'tts/history', 'tts/synthesize',
    'tts/cancel', 'tts/delete', 'tts/audio', 'voices']) {
    const response = await call(routes, name, { method: route(routes, name).methods[0], query })
    assert.equal(response.status, 404, name)
    assert.equal((await response.json()).error, 'unknown-session', name)
  }
  for (const name of ['tts/cancel', 'tts/delete', 'tts/audio']) {
    const response = await call(routes, name, name === 'tts/audio'
      ? { query: '?id=invalid' } : { method: 'POST', body: { id: 'invalid' } })
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error, 'bad-tts-id')
  }
  const malformed = await route(routes, 'tts/config').fetch(new Request(
    'http://local.test/api/audio-workbench/tts/config', { method: 'POST', body: '{' }))
  assert.equal(malformed.status, 400)
  assert.equal((await malformed.json()).error, 'tts-invalid-config')
})

test('tts routes: status, synthesize, range audio and voices', async () => {
  const { root, routes } = await setup()

  const health = await (await call(routes, 'health')).json()
  assert.equal(health.version, 7)

  const statusResponse = await call(routes, 'tts', { query: '?sessionId=session-test' })
  assert.equal(statusResponse.status, 200)
  const status = await statusResponse.json()
  assert.equal(status.engine.available, true)
  assert.equal(status.engine.source, 'inline')
  assert.equal(status.engine.defaultModel, 'fake-model')
  assert.deepEqual(status.engine.models, ['fake-model', 'fake-model-alt'])
  assert.equal(status.voices[0].id, 'narrator')
  const checked = await call(routes, 'tts/check', { method: 'POST', query: '?provider=configured' })
  assert.equal(checked.status, 200)
  assert.equal((await checked.json()).engine.defaultModel, status.engine.defaultModel)
  const locked = await call(routes, 'tts/config', {
    method: 'POST', query: '?sessionId=session-test', body: { reset: true },
  })
  assert.equal(locked.status, 409)
  assert.equal((await locked.json()).error, 'tts-config-inline')

  const synthResponse = await call(routes, 'tts/synthesize', {
    method: 'POST',
    query: '?sessionId=session-test',
    body: { text: '你好，路由测试。', voiceId: 'narrator', modelId: 'fake-model-alt', speed: 1 },
  })
  assert.equal(synthResponse.status, 202)
  const { record } = await synthResponse.json()
  assert.equal(record.status, 'running')
  assert.equal(record.modelId, 'fake-model-alt')

  const done = await waitForHistory(routes, 'session-test', record.id, (item) => item.status === 'done')
  assert.equal(done.durationMs, 400)
  assert.equal(done.modelId, 'fake-model-alt')
  const library = await (await call(routes, 'tts/history')).json()
  assert.equal(library.records[0].id, record.id)
  assert.equal(library.records[0].sessionId, undefined)
  const foreign = await call(routes, 'tts/audio', { query: '?sessionId=session-other&id=' + record.id })
  assert.equal(foreign.status, 404)
  const foreignDelete = await call(routes, 'tts/delete', {
    method: 'POST', query: '?sessionId=session-other', body: { id: record.id },
  })
  assert.equal(foreignDelete.status, 404)
  assert.equal((await foreignDelete.json()).error, 'not-found')
  assert.deepEqual(route(routes, 'tts/audio').methods, ['GET', 'HEAD'])
  const head = await call(routes, 'tts/audio', {
    method: 'HEAD', query: `?sessionId=session-test&id=${record.id}&download=1`,
  })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), String(done.sizeBytes))
  assert.match(head.headers.get('content-disposition'), /^attachment; filename\*=UTF-8''.+\.wav$/)
  assert.equal(head.body, null)

  const audioResponse = await call(routes, 'tts/audio', {
    query: `?sessionId=session-test&id=${record.id}`,
    headers: { range: 'bytes=0-99' },
  })
  assert.equal(audioResponse.status, 206)
  assert.equal(audioResponse.headers.get('content-range'), `bytes 0-99/${done.sizeBytes}`)
  assert.equal((await audioResponse.arrayBuffer()).byteLength, 100)

  const voices = await (await call(routes, 'voices', { query: '?sessionId=session-test' })).json()
  assert.equal(voices.presets[0].id, 'narrator')

  const unknown = await call(routes, 'tts', { query: '?sessionId=session-missing' })
  assert.equal(unknown.status, 404)

  await fs.rm(root, { recursive: true, force: true })
})

test('studio and speech tools are registered while legacy RVC routes stay disabled', async t => {
  const { root, routes, tools } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await waitForTools(tools)
  assert.equal(tools.has('audio_workbench_rvc'), false)
  assert.ok(tools.has('audio_workbench_cover'))
  assert.ok(routes.has('/api/audio-workbench/studio/render'))
  assert.ok(tools.has('audio_workbench_tts'))
  assert.ok(tools.has('audio_workbench_transcribe'))
  assert.ok(routes.has('/api/audio-workbench/tts/synthesize'))
  assert.deepEqual([...routes.keys()].filter(name => name.startsWith('/api/audio-workbench/rvc')), [])
})

test('retired imports are absent and switching libraries leaves archived singing data in place', async t => {
  const { root, workspace, routes } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const old = path.join(workspace, '.audio-workbench')
  const relative = path.join('sessions', 'session-test', 'rvc')
  const fixture = path.join(old, relative)
  await fs.mkdir(path.join(fixture, 'media'), { recursive: true })
  await fs.writeFile(path.join(fixture, 'tasks.json'), '{"tasks":[]}')
  await fs.writeFile(path.join(fixture, 'media', 'sample.wav'), canonicalWav())
  const target = path.join(root, 'fixed')
  const options = { method: 'POST', query: '?sessionId=session-test' }
  assert.equal(routes.has('/api/audio-workbench/settings/migrate'), false)
  for (const body of [{ legacyDir: old }, { dataDir: target, migrate: true }]) {
    assert.equal((await call(routes, 'settings', { ...options, body })).status, 400)
  }
  const saved = await call(routes, 'settings', { ...options, body: { dataDir: target } })
  assert.equal(saved.status, 200)
  const payload = await saved.json()
  assert.equal('legacy' in payload, false)
  assert.equal('moved' in payload, false)
  const persisted = JSON.parse(await fs.readFile(path.join(root, 'bootstrap', 'settings.json'), 'utf8'))
  assert.deepEqual(Object.keys(persisted).sort(), ['dataDir', 'schemaVersion', 'updatedAt'])
  assert.equal(persisted.schemaVersion, 2)
  assert.equal(await fs.readFile(path.join(fixture, 'tasks.json'), 'utf8'), '{"tasks":[]}')
  assert.deepEqual(await fs.readFile(path.join(fixture, 'media', 'sample.wav')), canonicalWav())
  await assert.rejects(fs.stat(path.join(target, relative)), { code: 'ENOENT' })
})

test('TTS settings detect models, keep credentials private, and switch or clear the engine', async (t) => {
  const { root, routes, enginePath } = await setup({ inlineTts: false })
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const configFile = path.join(root, 'bootstrap', 'tts-engine.json')
  let probeAuthorization
  const speechServer = http.createServer((request, response) => {
    probeAuthorization = request.headers.authorization
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ data: [{ id: 'speech-a' }, { id: 'speech-b' }] }))
  })
  await new Promise((resolve) => speechServer.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => speechServer.close(resolve)))
  const baseUrl = `http://127.0.0.1:${speechServer.address().port}`
  const fixtureKey = 'model-probe-fixture'
  const saveConfig = (body, sessionId = 'session-test') => call(routes, 'tts/config', {
    method: 'POST', query: `?sessionId=${sessionId}`, body,
  })
  const catalog = async () => (await call(routes, 'voice/engines', { query: '?sessionId=session-test' })).json()
  const configured = async () => (await catalog()).tts.find(row => row.id === 'configured')
  assert.equal(await configured(), undefined)
  const initial = await saveConfig({ mode: 'http', label: '本机示例', baseUrl, apiKey: fixtureKey, voiceIds: ['alloy'] })
  assert.equal(initial.status, 200)
  const saved = await initial.json()
  assert.equal(saved.engine.source, 'file')
  assert.equal(saved.engine.available, true)
  assert.equal(saved.engine.defaultModel, 'speech-a')
  assert.deepEqual(saved.engine.models, ['speech-a', 'speech-b'])
  assert.equal(saved.voices[0].id, 'alloy')
  assert.equal(saved.engine.values.apiKeySet, true)
  assert.equal(saved.engine.values.label, '本机示例')
  assert.deepEqual(await configured(), { id: 'configured', name: '本机示例', uses: ['read', 'conversation', 'create'], remote: false,
    capabilities: { streaming: false, speed: false, playbackSpeed: false, cloning: false, latency: 'unknown' } })
  const publicCatalog = JSON.stringify(await catalog())
  assert.ok(!publicCatalog.includes(fixtureKey) && !publicCatalog.includes(baseUrl))
  assert.equal((await saveConfig({ label: 'x'.repeat(41) })).status, 400)
  assert.ok(!JSON.stringify(saved).includes(fixtureKey))
  assert.equal(probeAuthorization, `Bearer ${fixtureKey}`)

  const updated = await (await saveConfig({ model: 'speech-b', models: ['custom-model'] })).json()
  assert.equal((await configured()).name, '本机示例')
  assert.equal(updated.engine.defaultModel, 'speech-b')
  assert.deepEqual(updated.engine.models, ['speech-b', 'custom-model', 'speech-a'])
  assert.equal(probeAuthorization, `Bearer ${fixtureKey}`)
  const configText = await fs.readFile(configFile, 'utf8')
  assert.equal(JSON.parse(configText).apiKey, fixtureKey)
  assert.equal((await saveConfig({ baseUrl: 'file:///wrong-protocol' })).status, 400)
  assert.equal((await saveConfig({ reset: true }, 'session-missing')).status, 404)
  assert.equal(await fs.readFile(configFile, 'utf8'), configText)

  const moved = await (await saveConfig({ baseUrl: `${baseUrl}/other` })).json()
  assert.equal(moved.engine.values.apiKeySet, false)
  assert.equal(probeAuthorization, undefined)
  const command = await (await saveConfig({
    mode: 'command', command: process.execPath, args: [enginePath, 'argument with spaces'], model: 'command-model',
  })).json()
  assert.equal(command.engine.available, true)
  assert.equal(command.engine.values.mode, 'command')
  assert.deepEqual(command.engine.values.args, [enginePath, 'argument with spaces'])
  assert.equal(command.engine.defaultModel, 'command-model')

  const cleared = await (await saveConfig({ reset: true })).json()
  assert.equal(cleared.engine.source, 'missing')
  assert.equal(cleared.engine.available, false)
  assert.equal(await configured(), undefined)
  await assert.rejects(fs.stat(configFile), { code: 'ENOENT' })
})

test('tts cancel and delete accept the session from the query', async () => {
  const { root, routes } = await setup()

  const slowResponse = await call(routes, 'tts/synthesize', {
    method: 'POST',
    query: '?sessionId=session-test',
    body: { text: '[slow] 慢慢合成', voiceId: 'narrator' },
  })
  assert.equal(slowResponse.status, 202)
  const slow = (await slowResponse.json()).record
  await new Promise((resolve) => setTimeout(resolve, 250))
  const cancelled = await call(routes, 'tts/cancel', {
    method: 'POST',
    query: '?sessionId=session-test',
    body: { id: slow.id },
  })
  assert.equal(cancelled.status, 200)
  const cancelledRecord = await waitForHistory(routes, 'session-test', slow.id, (item) => item.status === 'cancelled')
  assert.equal(cancelledRecord.error, '已取消')

  const doneResponse = await call(routes, 'tts/synthesize', {
    method: 'POST',
    query: '?sessionId=session-test',
    body: { text: '删除我', voiceId: 'narrator' },
  })
  assert.equal(doneResponse.status, 202)
  const done = (await doneResponse.json()).record
  await waitForHistory(routes, 'session-test', done.id, (item) => item.status === 'done')

  const deleted = await call(routes, 'tts/delete', {
    method: 'POST',
    query: '?sessionId=session-test',
    body: { id: done.id },
  })
  assert.equal(deleted.status, 200)
  const history = await (await call(routes, 'tts/history', { query: '?sessionId=session-test' })).json()
  assert.equal(history.records.some((item) => item.id === done.id), false)
  const audio = await call(routes, 'tts/audio', { query: `?sessionId=session-test&id=${done.id}` })
  assert.equal(audio.status, 404)

  await fs.rm(root, { recursive: true, force: true })
})

test('tts route rejects a missing voice and a failing engine cleanly', async () => {
  const { root, routes } = await setup()

  const badVoice = await call(routes, 'tts/synthesize', {
    method: 'POST',
    query: '?sessionId=session-test',
    body: { text: '你好', voiceId: 'missing' },
  })
  assert.equal(badVoice.status, 400)
  assert.equal((await badVoice.json()).error, 'tts-bad-voice')

  const badModel = await call(routes, 'tts/synthesize', {
    method: 'POST',
    query: '?sessionId=session-test',
    body: { text: '你好', voiceId: 'narrator', modelId: 'missing-model' },
  })
  assert.equal(badModel.status, 400)
  assert.equal((await badModel.json()).error, 'tts-bad-model')

  const response = await call(routes, 'tts/synthesize', {
    method: 'POST',
    query: '?sessionId=session-test',
    body: { text: '[fail] 你好', voiceId: 'narrator' },
  })
  assert.equal(response.status, 202)
  const { record } = await response.json()
  const failed = await waitForHistory(routes, 'session-test', record.id, (item) => item.status === 'failed')
  assert.match(failed.error, /故意失败/)

  const gone = await call(routes, 'tts/audio', { query: `?sessionId=session-test&id=${record.id}` })
  assert.equal(gone.status, 404)

  await fs.rm(root, { recursive: true, force: true })
})

test('a missing library beneath a directory alias has the same task key before and after creation', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'realvoice-root-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const real = path.join(root, 'real')
  await fs.mkdir(real)
  // Case aliases also work on Windows without symlink permissions.
  const alias = path.join(root, process.platform === 'win32' ? 'REAL' : 'alias')
  if (process.platform !== 'win32') await fs.symlink(real, alias, 'dir')
  const store = createStore({ dataRoot: path.join(alias, 'new', 'library') })
  const before = await resolveRoots(store)
  assert.deepEqual(await fs.readdir(real), [])
  await fs.mkdir(store.bootstrap, { recursive: true })
  assert.equal(before.effective, await fs.realpath(store.bootstrap))
  assert.equal((await resolveRoots(store)).effective, before.effective)
})

test('the selected library is shared across workspaces and directory changes leave data in place', async t => {
  const { root, workspace, anotherWorkspace, routes } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const fixedRoot = path.join(root, 'fixed')
  const secondId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const recording = await seedRecording(fixedRoot)
  await seedRecording(fixedRoot, { id: secondId, title: '第二条录音' })
  for (const folder of [workspace, anotherWorkspace]) {
    await seedRecording(path.join(folder, '.audio-workbench'), { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' })
  }
  await fs.writeFile(path.join(recording, 'summaries.json'), JSON.stringify({
    summaries: [{ id: secondId, recordingId: RECORDING_ID, status: 'done', overview: '旧纪要' }],
  }))
  const listBefore = await (await call(routes, 'recordings')).json()
  assert.deepEqual(listBefore.recordings, [])
  assert.equal('legacy' in listBefore, false)
  const set = await call(routes, 'settings', {
    method: 'POST', query: '?sessionId=session-test', body: { dataDir: fixedRoot },
  })
  assert.equal(set.status, 200)
  assert.equal((await set.json()).effective.source, 'custom')

  const list = await (await call(routes, 'recordings', { query: '?sessionId=session-separate' })).json()
  assert.deepEqual(list.recordings.map((item) => item.id), [RECORDING_ID, secondId])
  assert.equal((await fs.stat(path.join(fixedRoot, 'recordings', RECORDING_ID, 'audio.wav'))).isFile(), true)
  assert.match(await fs.readFile(path.join(recording, 'summaries.json'), 'utf8'), /旧纪要/)
  for (const format of ['md', 'txt', 'srt']) {
    const exported = await call(routes, 'export', { query: '?sessionId=session-separate&id=' + RECORDING_ID + '&format=' + format })
    assert.equal(exported.status, 200)
    const text = await exported.text()
    assert.match(text, /开场介绍/)
    assert.doesNotMatch(text, /旧纪要/)
  }
  await call(routes, 'settings', { method: 'POST', query: '?sessionId=session-test', body: { dataDir: '' } })
  const separate = await call(routes, 'transcript', { query: '?sessionId=session-separate&id=' + RECORDING_ID })
  assert.equal(separate.status, 404)
  assert.equal((await fs.stat(path.join(recording, 'audio.wav'))).isFile(), true)
})

test('session-free recording supports import, transcription, correction, timed playback and export', async (t) => {
  const { root, routes, tools } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const audio = canonicalWav(1.3)
  for (let frame = 0; frame < 16000; frame += 1) {
    audio.writeInt16LE(Math.round(9000 * Math.sin(frame * 0.12)), 44 + 2 * frame)
  }
  const imported = await route(routes, 'recordings/import').fetch(new Request(
    'http://local.test/api/audio-workbench/recordings/import?title=Project%20Meeting',
    { method: 'POST', body: audio },
  ))
  assert.equal(imported.status, 201)
  const { id } = await imported.json()
  const idQuery = '?id=' + id
  const start = await call(routes, 'transcribe', { method: 'POST', body: { id } })
  assert.equal(start.status, 202)
  let transcript
  for (let poll = 0; poll < 80; poll += 1) {
    const status = await (await call(routes, 'transcript', { query: idQuery })).json()
    if (status.transcript?.status === 'done' && status.task?.phase === 'done') {
      transcript = status.transcript
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.equal(transcript?.segments[0]?.text, '试点从下周开始。')
  const first = transcript.segments[0]
  const correction = await call(routes, 'segment', {
    method: 'POST',
    body: { recordingId: id, segmentId: first.id, text: '试点从下周二开始。', expectedRevision: transcript.revision },
  })
  assert.equal(correction.status, 200)
  const staleCorrection = await call(routes, 'segment', {
    method: 'POST', query: '?sessionId=session-test',
    body: { recordingId: id, segmentId: first.id, text: '另一份旧校对。', expectedRevision: transcript.revision },
  })
  assert.equal(staleCorrection.status, 409)

  await waitForTools(tools)
  const read = tools.get('audio_workbench_read')
  assert.equal(routes.has('/api/audio-workbench/summary'), false)
  assert.equal(routes.has('/api/audio-workbench/board'), false)
  assert.equal(tools.has('audio_workbench_save_summary'), false)
  const callCtx = toolExec('session-other')
  const selection = await read.execute({ action: 'list', query: 'Project Meeting' }, callCtx)
  assert.equal(JSON.parse(selection.details).recordings[0].recordingId, id)
  const page = await read.execute({ action: 'transcript', recordingId: id }, callCtx)
  const { segments } = JSON.parse(page.details)
  assert.equal(segments[0].text, '试点从下周二开始。')
  assert.equal(segments[0].id, first.id)

  const { startMs, endMs } = segments[0]
  const clip = await call(routes, 'audio', { query: idQuery + '&fromMs=' + startMs + '&toMs=' + endMs })
  assert.equal(clip.status, 200)
  assert.ok((await clip.arrayBuffer()).byteLength > 44)
  const markdown = await call(routes, 'export', { query: idQuery + '&format=md' })
  assert.equal(markdown.status, 200)
  assert.match(await markdown.text(), /试点从下周二开始/)
})

test('chat tools page the selected range and enforce library and revision checks', async (t) => {
  const { root, routes, tools } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await seedRecording(path.join(root, 'bootstrap'))
  await waitForTools(tools)
  const read = tools.get('audio_workbench_read')
  const exec = toolExec()
  const id = RECORDING_ID

  const shortlist = await read.execute({ action: 'list', query: '渠道' }, exec)
  assert.equal(JSON.parse(shortlist.details).total, 1)
  assert.doesNotMatch(shortlist.details, /audio[.]wav|audio-workbench/)
  const all = JSON.parse((await read.execute({ action: 'transcript', recordingId: id, limit: 2 }, exec)).details)
  assert.equal(all.to, 3)
  assert.equal(all.nextCursor, 2)
  const part = JSON.parse((await read.execute({
    action: 'transcript', recordingId: id, startMs: 1200, endMs: 4100,
    expectedTranscriptRevision: all.transcriptRevision, expectedTextRevision: all.textRevision,
  }, toolExec('session-other'))).details)
  assert.deepEqual(part.segments.map((item) => item.id), ['seg-2', 'seg-3'])
  const shared = await read.execute({ action: 'transcript', recordingId: id }, toolExec('session-separate'))
  assert.equal(JSON.parse(shared.details).segments.length, 4)
  await assert.rejects(read.execute({ action: 'summary', recordingId: id }, exec), { code: 'bad-action' })

  const edit = await call(routes, 'segment', {
    method: 'POST', query: '?sessionId=session-test',
    body: { recordingId: id, segmentId: 'seg-2', text: '新转写', expectedRevision: all.transcriptRevision },
  })
  assert.equal(edit.status, 200)
  await assert.rejects(read.execute({
    action: 'transcript', recordingId: id, cursor: all.nextCursor, expectedTextRevision: all.textRevision,
  }, exec), { code: 'transcript-changed' })
})

test('custom services are versioned, discovered without connecting and used by ID across tools and pages', async t => {
  const { root, routes, tools } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const calls = []
  let fail = true
  const server = http.createServer(async (req, res) => {
    if (req.url === '/v1/audio/transcriptions') {
      const data = await new Response(req, { headers: req.headers }).formData()
      calls.push([req.url, data.get('model'), data.get('file').size > 44])
      return res.end(JSON.stringify({ text: '样例' }))
    }
    const data = await new Response(req).json()
    calls.push([req.url, data.model, data.voice])
    if (req.url === '/v1/audio/speech') {
      if (fail) {
        fail = false
        return res.writeHead(503).end('private-response')
      }
      res.writeHead(200, { 'content-type': 'audio/wav' })
      return res.end(canonicalWav())
    }
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ summary: '样例', observations: [] }) } }] }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const port = server.address().port
  const post = (name, body, query = '') => call(routes, name, { method: 'POST', body, query })
  const registry = 'voice/registry'
  const entry = (kind, model) => ({ kind, name: '测试 ' + model, runtime: 'http', model, port })
  let state = await (await call(routes, registry)).json()
  const put = (id, item, action = 'add', revision = state.revision) => post(registry, { action, id, item, revision })
  for (const [id, item] of [
    ['piper', entry('asr', 'test')], ['__proto__', entry('asr', 'test')], ['user-tts', entry('tts', 'test')],
    ['user-shell', { kind: 'asr', runtime: 'command', command: process.execPath, name: 'test' }],
    ['user-bad', { ...entry('asr', 'test'), baseUrl: 'https://example.invalid' }],
    ['user-token', { ...entry('asr', 'test'), token: 'private' }],
  ]) assert.equal((await put(id, item)).status, 400)
  const first = state.revision
  for (const [id, item] of [
    ['user-small', entry('asr', 'tiny')], ['user-large', entry('asr', 'medium')],
    ['user-speak', { ...entry('tts', 'speaker'), voices: ['one', 'two'] }],
    ['user-listen', entry('understanding', 'audio')],
  ]) {
    const response = await put(id, item)
    assert.equal(response.status, 200)
    state = await response.json()
  }
  assert.equal((await put('user-large', null, 'remove', first)).status, 409)
  assert.equal(state.items.length, 4)
  const engines = await (await call(routes, 'voice/engines')).json()
  assert.deepEqual(engines.asr.filter(x => x.custom).map(x => x.id), ['user-small', 'user-large'])
  assert.equal(engines.tts.find(x => x.custom).id, 'user-speak')
  const status = await (await call(routes, 'voice/models')).json()
  assert.equal(status.choices.filter(row => row.custom && row.phase === 'external').length, 4)
  assert.doesNotMatch(JSON.stringify([engines, status]), /127\.0\.0\.1|"port"|private-response/)
  assert.equal((await post('voice/models', { action: 'prepare', model: 'user-small' })).status, 400)
  await waitForTools(tools)
  const invoke = async (tool, args) => JSON.parse((await tools.get('audio_workbench_' + tool).execute(args, toolExec())).details)
  const voices = await invoke('voices', { provider: 'user-speak' })
  assert.deepEqual(voices.voices.map(row => row.id), ['one', 'two'])
  assert.equal(calls.length, 0)

  const imported = await route(routes, 'recordings/import').fetch(new Request('http://local.test/recordings/import', {
    method: 'POST', body: pcmToWav(new Int16Array(24000).fill(4000)),
  }))
  const { id } = await imported.json()
  assert.equal((await invoke('transcribe', { recordingId: id, engine: 'user-small', wait: true })).status, 'done')
  assert.deepEqual(calls[0], ['/v1/audio/transcriptions', 'tiny', true])
  assert.equal((await post('transcribe', { id, engine: 'user-speak' })).status, 400)
  assert.equal((await post('voice/profile', { revision: 0, understanding: 'user-listen' })).status, 200)
  assert.equal((await put('user-listen', null, 'remove')).status, 409)
  const analysis = await post('voice/understanding', { action: 'view', recordingId: id, startMs: 0, endMs: 1400, listen: true, revision: 1 })
  assert.equal(analysis.status, 200)
  assert.equal((await analysis.json()).understanding.provider, 'user-listen')
  assert.equal(calls.at(-1)[1], 'audio')

  const query = '?sessionId=session-test'
  const synth = body => post('tts/synthesize', body, query)
  const original = await (await synth({ text: '测试合成', provider: 'user-speak', voiceId: 'two' })).json()
  const failed = await waitForHistory(routes, 'session-test', original.record.id, r => r.status === 'failed')
  assert.equal(failed.retryable, true)
  assert.doesNotMatch(failed.error, /private-response/)
  const retry = { retryId: failed.id, text: '不应采用', provider: 'deepseek' }
  assert.equal((await post('tts/synthesize', retry, '?sessionId=session-other')).status, 409)
  const retried = await (await synth(retry)).json()
  assert.equal(retried.record.text, failed.text)
  assert.equal(retried.record.providerId, 'user-speak')
  await waitForHistory(routes, 'session-test', retried.record.id, r => r.status === 'done')
  assert.deepEqual(calls.at(-1), ['/v1/audio/speech', 'speaker', 'two'])
  state = await (await put('user-large', entry('asr', 'new-model'), 'edit')).json()
  assert.equal(state.items.find(row => row.id === 'user-large').model, 'new-model')
  state = await (await put('user-small', undefined, 'remove')).json()
  assert.equal((await post('transcribe', { id, engine: 'user-small' })).status, 400)
  assert.equal(state.items.length, 3)
})

test('legacy model roots, command adapters and secrets survive editing a custom service', async t => {
  const { root, routes, enginePath } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const bootstrap = path.join(root, 'bootstrap')
  await fs.mkdir(bootstrap, { recursive: true })
  const file = path.join(bootstrap, 'realvoice.json')
  const command = { runtime: 'command', kind: 'tts', name: 'Command TTS', command: process.execPath, args: [enginePath] }
  const config = { version: 1, root, memoryReserveMiB: 2048, models: { piper: { directory: 'saved' }, 'user-cmd': command } }
  await fs.writeFile(file, JSON.stringify(config))
  const saved = await (await call(routes, 'voice/registry')).json()
  assert.equal(saved.items.length, 0)
  const item = { runtime: 'http', name: '测试模型', kind: 'asr', port: 8080, model: 'test' }
  const response = await call(routes, 'voice/registry', { method: 'POST', body: { action: 'add', id: 'user-asr', revision: saved.revision, item } })
  assert.equal(response.status, 200)
  const settings = await (await call(routes, 'tts', { query: '?provider=user-cmd' })).json()
  assert.equal(settings.voices[0].id, 'narrator')
  assert.doesNotMatch(JSON.stringify(settings), /fake-engine\.mjs|node\.exe|tts-engine\.json/)
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { ...config, models: { ...config.models, 'user-asr': item } })
  const current = path.join(bootstrap, 'models-v1.json')
  await fs.writeFile(current, '{invalid')
  assert.equal((await call(routes, 'voice/registry', { method: 'POST', body: {} })).status, 400)
  assert.equal(await fs.readFile(current, 'utf8'), '{invalid')
})

test('local-asr shares a loopback multipart service between dictation, tools, timed review and export', async t => {
  const { root, routes, tools, native } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const calls = []
  const server = http.createServer(async (req, res) => {
    const form = await new Response(req, { headers: req.headers }).formData()
    const file = form.get('file')
    if (form.get('language') === 'en') return res.writeHead(503).end('private-error-fixture')
    calls.push({ path: req.url, method: req.method, fields: [...form.keys()].sort(), model: form.get('model'),
      language: form.get('language'), name: file.name, type: file.type, audio: Buffer.from(await file.arrayBuffer()) })
    res.end(JSON.stringify({ text: '  片段' + calls.length + '  ' }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const post = (name, body) => call(routes, name, { method: 'POST', body })
  const engine = 'local-asr'
  await assert.rejects(native.check(engine), { code: 'local-asr-unconfigured' })
  const samples = new Int16Array(24 * 16000 + 127)
  samples.fill(7200, 1600, 14400)
  samples.fill(6500, 20 * 16000, 22 * 16000)
  const audio = pcmToWav(samples)
  const pieces = segmentPcm(samples)
  assert.equal(pieces.length, 2)
  const imported = await route(routes, 'recordings/import').fetch(new Request('http://local.test/recordings/import', {
    method: 'POST', body: audio,
  }))
  const { id } = await imported.json()
  assert.equal((await post('transcribe', { id, engine, port: server.address().port, model: 'other' })).status, 409)
  assert.equal((await post('voice/profile', { revision: 0, localAsrPort: server.address().port, localAsrModel: 'whisper-base' })).status, 200)
  assert.equal((await post('asr/warmup', { engine })).status, 400)
  await native.check(engine)
  await waitForTools(tools)
  const invoke = async (tool, args) => JSON.parse((await tools.get('audio_workbench_' + tool).execute(args, toolExec())).details)
  const available = (await invoke('engines', {})).engines.find(item => item.id === engine)
  assert.equal(available.available, true)
  assert.equal(available.remote, undefined)
  assert.equal(calls.length, 0)

  const phrase = pcmToWav(pieces[0].samples)
  const result = await native.listen(engine, { audio: phrase, language: 'auto' }, new AbortController().signal)
  assert.equal(result.text, '片段1')
  assert.equal(result.audioSeconds, pieces[0].samples.length / 16000)
  assert.deepEqual(calls[0], { path: '/v1/audio/transcriptions', method: 'POST', fields: ['file', 'model'],
    model: 'whisper-base', language: null, name: 'audio.wav', type: 'audio/wav', audio: phrase })
  const failed = await invoke('transcribe', { recordingId: id, engine, language: 'en', wait: true })
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /503/)
  assert.doesNotMatch(failed.error, /private-error-fixture/)
  const done = await invoke('transcribe', { recordingId: id, engine, language: 'zh', wait: true })
  assert.equal(done.status, 'done')
  assert.equal(done.error, undefined)
  assert.equal(done.segmentCount, 2)
  assert.equal(calls.length, 3)
  const query = '?id=' + id
  const { transcript, status } = await (await call(routes, 'transcript', { query })).json()
  assert.equal(status.error, undefined)
  assert.equal(transcript.engineId, engine)
  assert.equal(transcript.providerId, 'asr:local-asr')
  for (const [index, piece] of pieces.entries()) {
    const { startMs, endMs } = piece
    const segment = transcript.segments[index]
    assert.deepEqual([segment.startMs, segment.endMs, segment.text], [startMs, endMs, '片段' + (index + 2)])
    const upload = calls[index + 1]
    assert.equal(upload.language, 'zh')
    assert.equal(upload.model, 'whisper-base')
    assert.deepEqual(upload.audio, pcmToWav(piece.samples))
    const range = query + '&fromMs=' + startMs + '&toMs=' + endMs
    const head = await call(routes, 'audio', { query: range, method: 'HEAD' })
    assert.equal(Number(head.headers.get('content-length')), upload.audio.length)
    const clip = await call(routes, 'audio', { query: range })
    assert.deepEqual(Buffer.from(await clip.arrayBuffer()), upload.audio)
  }
  const corrected = await post('segment', { recordingId: id, segmentId: transcript.segments[0].id,
    text: '修订片段', expectedRevision: transcript.revision })
  assert.equal(corrected.status, 200)
  const srt = await (await call(routes, 'export', { query: query + '&format=srt' })).text()
  assert.match(srt, /修订片段/)
  assert.match(srt, /00:00:19,800 --> 00:00:22,200/)
  assert.equal((await post('voice/profile', { revision: 1, localAsrModel: '' })).status, 200)
  await assert.rejects(native.listen(engine, { audio: phrase }, new AbortController().signal), { code: 'local-asr-unconfigured' })
  assert.equal(calls.length, 3)
})

test('chat tools import and transcribe only attachments owned by the calling session', async (t) => {
  const { root, routes, tools, attachments, attachmentFiles } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const audio = canonicalWav(1.3)
  for (let frame = 0; frame < 16000; frame += 1) {
    audio.writeInt16LE(Math.round(9000 * Math.sin(frame * 0.12)), 44 + 2 * frame)
  }
  const attachmentId = 'sha256:session-audio'
  attachments.push({ attachmentId, name: '访谈.wav', bytes: audio.length })
  attachmentFiles.set(attachmentId, audio)
  await waitForTools(tools)
  const invoke = async (tool, args, sessionId) => JSON.parse((await tools.get(`audio_workbench_${tool}`).execute(args, toolExec(sessionId))).details)

  const found = await invoke('read', { action: 'attachments', query: '访谈' })
  assert.equal(found.attachments[0].attachmentId, attachmentId)
  const hidden = await invoke('read', { action: 'attachments' }, 'session-other')
  assert.equal(hidden.attachments.length, 0)
  await assert.rejects(invoke('transcribe', { attachmentId }, 'session-other'), { code: 'attachment-not-found' })
  const started = await invoke('transcribe', { attachmentId, wait: false })
  const done = await invoke('task', { action: 'status', kind: 'transcription', id: started.id, wait: true })
  assert.equal(done.status, 'done')
  assert.equal(done.segmentCount, 1)
  const read = await invoke('read', { action: 'transcript', recordingId: done.id })
  await invoke('correct', { recordingId: done.id, segmentId: read.segments[0].id, text: '已校对。', expectedRevision: read.transcriptRevision })
  const reused = await invoke('transcribe', { attachmentId })
  assert.equal(reused.id, done.id)
  assert.equal(reused.transcriptRevision, read.transcriptRevision + 1)
  const exported = await invoke('export', { format: 'srt', recordingId: done.id })
  const url = new URL(exported.artifact.downloadUrl, 'http://local.test')
  const response = await call(routes, 'export', { query: url.search })
  assert.equal(response.status, 200)
  assert.match(await response.text(), /已校对。/)
  const library = await call(routes, 'recordings', { query: '?sessionId=session-test' })
  assert.equal((await library.json()).recordings.length, 1)
})

test('chat synthesis exposes a playable downloadable WAV and enforces session isolation', async (t) => {
  const { root, routes, tools } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await waitForTools(tools)
  const invoke = async (tool, args, sessionId) => JSON.parse((await tools.get(`audio_workbench_${tool}`).execute(args, toolExec(sessionId))).details)

  const voices = await invoke('voices', {})
  assert.ok(voices.voices.some(({ id }) => id === 'narrator'))
  assert.ok(voices.engine.available)
  assert.equal(Object.hasOwn(voices.engine, 'configFile'), false)
  const wav = await invoke('tts', { text: '你好，这是测试。', voiceId: 'narrator', title: '试听' })
  assert.equal(wav.status, 'done')
  assert.equal(wav.artifact.type, 'audio')
  const response = await call(routes, 'tts/audio', { query: new URL(wav.artifact.downloadUrl, 'http://local.test').search })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-disposition'), /^attachment;.*\.wav$/)
  assert.equal(Buffer.from(await response.arrayBuffer()).toString('ascii', 0, 4), 'RIFF')
  const other = await call(routes, 'tts/audio', { query: `?sessionId=session-other&id=${wav.id}` })
  assert.equal(other.status, 404)
  await assert.rejects(invoke('task', { action: 'status', kind: 'tts', id: wav.id }, 'session-other'), { code: 'not-found' })
  const slow = await invoke('tts', { text: '[slow] 等待', voiceId: 'narrator', wait: false })
  assert.equal(slow.status, 'running')
  await invoke('task', { action: 'cancel', kind: 'tts', id: slow.id })
  const cancelled = await invoke('task', { action: 'status', kind: 'tts', id: slow.id, wait: true })
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.artifact, undefined)
})

test('persona follows the chosen DSH voice and reports a missing preset without substitution', async t => {
  const output = { choice: 'official', selected: 'deepseek-tts', voice: 'tide' }
  const info = {
    id: 'deepseek-tts', location: 'cloud', availability: { phase: 'ready' },
    voices: ['stella', 'tide'], audio: { sampleRate: 24000, encoding: 'pcm-s16le' },
  }
  const textToSpeech = {
    snapshot: () => ({ selected: info.id, providers: [info] }),
    resolve: input => ({ ...input, provider: { info } }),
    async *synthesize({ voice }) {
      assert.equal(voice, 'tide')
      yield Buffer.alloc(4800)
    },
  }
  const { root, routes, tools } = await setup({ output, textToSpeech })
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await waitForTools(tools)
  const query = '?sessionId=session-test'
  const invoke = async (tool, args) => JSON.parse((await tools.get('audio_workbench_' + tool).execute(args, toolExec())).details)
  const save = body => call(routes, 'voice/profile', { method: 'POST', query, body })
  assert.equal((await save({ revision: 0, provider: 'configured' })).status, 400)
  assert.equal((await save({ revision: 0, conversationEngine: 'follow' })).status, 200)
  const { persona, total } = await invoke('voices', { provider: 'persona', query: 'absent' })
  assert.equal(total, 0)
  assert.equal(persona.available, true)
  assert.equal(persona.provider, 'deepseek')
  assert.equal(persona.voiceId, 'tide')
  assert.equal(persona.speed, 1)
  const result = await invoke('tts', { provider: 'persona', text: '测试对话音色。' })
  assert.equal(result.status, 'done')
  const { records } = await (await call(routes, 'tts/history', { query })).json()
  assert.equal(records[0].params.speed, 1)
  assert.equal(records[0].voiceId, persona.voiceId)
  output.voice = 'removed'
  assert.equal((await invoke('voices', { provider: 'persona' })).persona.available, false)
  await assert.rejects(invoke('tts', { provider: 'persona', text: '不要换成其他声音。' }), { code: 'tts-bad-voice' })
})

test('discovery without a configured engine follows the selected catalog without starting a request', async t => {
  const output = { choice: 'official', selected: 'deepseek-tts', voice: 'tide' }
  const { root, routes, tools } = await setup({ inlineTts: false, output })
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await waitForTools(tools)
  await call(routes, 'voice/profile', { method: 'POST', query: '?sessionId=session-test', body: { revision: 0, conversationEngine: 'follow' } })
  const query = async args => JSON.parse((await tools.get('audio_workbench_voices').execute(args, toolExec())).details)
  const defaultResult = await query({})
  assert.equal(defaultResult.provider, 'deepseek')
  assert.equal(defaultResult.persona.available, false)
  assert.equal(defaultResult.engine.available, false)
  assert.equal(defaultResult.engine.allowed, undefined)
  assert.match(defaultResult.engine.reason, /DSH|登录/)
  assert.equal((await query({ provider: 'configured' })).provider, 'configured')
})

test('tools reject the retired provider and expose only the registered synthesis engines and persona', async t => {
  const { root, tools } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await waitForTools(tools)
  for (const name of ['voices', 'tts']) {
    const tool = tools.get('audio_workbench_' + name)
    const args = { provider: 'reference', ...(name === 'tts' && { text: '测试。' }) }
    await assert.rejects(tool.execute(args, toolExec()), { code: 'tts-bad-provider' })
  }
  const result = await tools.get('audio_workbench_voices').execute({}, toolExec())
  const { providers } = JSON.parse(result.details)
  assert.ok(providers.includes('persona') && providers.includes('v5turbo') && providers.includes('configured'))
  assert.ok(!providers.includes('reference'))
})

test('a role script submitted by the model creates one downloadable file in the calling session', async t => {
  const { root, routes, tools } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await waitForTools(tools)
  const lines = ['甲', '乙'].map((role, i) => ({ role, voiceId: 'narrator', text: '第' + (i + 1) + '句。' }))
  const result = await tools.get('audio_workbench_tts').execute({ provider: 'configured', gapMs: 250, lines }, toolExec())
  const { artifact, status } = JSON.parse(result.details)
  assert.equal(status, 'done')
  const { records } = await (await call(routes, 'tts/history', { query: '?sessionId=session-test' })).json()
  assert.equal(records.length, 1)
  assert.equal(records[0].durationMs, 1050)
  assert.deepEqual(records[0].lines.map(line => line.role), ['甲', '乙'])
  const wav = await call(routes, 'tts/audio', { query: new URL(artifact.downloadUrl, 'http://local.test').search })
  assert.equal(Buffer.from(await wav.arrayBuffer()).length, 44 + 16000 * 2 * 1.05)
})

test('an oral reply prepares a script without invoking TTS or creating persistent history', async t => {
  const { root, routes, tools } = await setup()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await waitForTools(tools)
  const say = text => tools.get('audio_workbench_say').execute({ text }, toolExec('session-test'))
  await assert.rejects(say(' '), { code: 'bad-spoken-reply' })
  await assert.rejects(say('字'.repeat(501)), { code: 'bad-spoken-reply' })
  const result = await say('这是口头摘要。')
  assert.deepEqual(JSON.parse(result.details), { spokenReply: '这是口头摘要。' })
  const history = await call(routes, 'tts/history', { query: '?sessionId=session-test' })
  assert.deepEqual((await history.json()).records, [])
})
