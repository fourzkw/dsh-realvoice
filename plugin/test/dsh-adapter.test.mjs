import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { apply, registerMcp } from '../dsh/host.js'
import { nativeAccess } from '../host/native-access.js'
import { importRecording } from '../host/recording-import.js'
import { saveTtsHistory } from '../host/storage.js'
import { pcmToWav } from '../host/speech.js'
import { client, runWorker } from '../mcp/runtime.js'
import { tools } from '../mcp/catalog.js'
import { entry, version } from '../mcp/home.js'

const audio = ['ffmpeg', 'ffprobe'].every(bin => spawnSync(bin, ['-version'], { windowsHide: true }).status === 0)
const prefix = '/api/audio-workbench/'
const wav = pcmToWav(Int16Array.from({ length: 16000 }, (_, i) => 3200 * Math.sin(i / 7)))

test('Harness reuses an existing MCP registration and never removes it', () => {
  let teardown
  const ctx = {
    inject(_, bind) { bind(this) }, effect(register) { teardown = register() },
    mcpManager: {
      list: () => [{ name: 'realvoice', status: { state: 'connected', toolCount: 8 } }],
      register: () => assert.fail('must not override another configuration'),
    },
  }
  const state = registerMcp(ctx, {})
  assert.deepEqual(state(), { owner: 'existing', state: 'connected', toolCount: 8 })
  teardown()
  assert.equal(state().state, 'unavailable')
})

async function harness(t) {
  const temp = await fs.mkdtemp(path.join(tmpdir(), 'rv-dsh-'))
  const privateHome = path.join(temp, 'host')
  const home = path.join(temp, 'shared')
  const worker = await runWorker(home, version)
  const routes = new Map(), sessions = new Map(), services = new Map(), disposers = []
  let registration
  const ctx = {
    get: id => services.get(id), provide: (id, value) => services.set(id, value),
    inject(_, bind) { bind(this) }, effect(register) { disposers.push(register()) },
    connection: { fetch: { register(route) {
      assert.ok(!routes.has(route.path))
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    } } },
    mcpManager: {
      list: () => registration ? [{ name: 'realvoice', status: { state: 'connected', toolCount: tools.length } }] : [],
      register(name, spec) {
        assert.equal(name, 'realvoice')
        registration = spec
        return () => { registration = null }
      },
    },
  }
  services.set('sessions', sessions)
  const dispose = async () => {
    for (const close of disposers.splice(0).reverse()) await close?.()
  }
  t.after(async () => {
    await dispose()
    await worker.close()
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4 })
  })
  apply(ctx, { dataRoot: privateHome, realvoiceHome: home })
  assert.equal(registration.command, process.execPath)
  assert.deepEqual(registration.args, [entry, 'mcp', '--sidebar'])
  assert.deepEqual(registration.env, { REALVOICE_HOME: home })
  assert.equal(registration.transport, 'stdio')
  const api = (name, data) => {
    const req = new Request('http://localhost' + prefix + name, data === undefined ? {} :
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
    return routes.get(new URL(req.url).pathname).fetch(req)
  }
  return { api, home, privateHome, sessions, services, routes, dispose, registration: () => registration, agent: client(home, version) }
}

test('DSH dictation and live chat use the selected HTTP recognizer on the shared worker', async t => {
  const { api, home, routes, services, sessions } = await harness(t)
  sessions.set('a', {})
  const calls = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    if (req.url === '/health') return res.end('{"ok":true}')
    if (req.url === '/transcribe') {
      const { engine, audio, language } = JSON.parse(body)
      calls.push([engine, language, wav.equals(await fs.readFile(audio))])
      return res.end(JSON.stringify({ ok: true, segments: [{ text: engine, startMs: 0, endMs: 900 }] }))
    }
    const form = await new Response(body, { headers: req.headers }).formData()
    calls.push([form.get('model'), form.get('language'), wav.equals(Buffer.from(await form.get('file').arrayBuffer()))])
    res.end(JSON.stringify({ text: form.get('model') }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const { port } = server.address()
  await fs.mkdir(home, { recursive: true })
  const models = { 'user-voice': { name: 'Voice', kind: 'asr', runtime: 'http', model: 'registered', port } }
  const registry = path.join(home, 'models-v1.json')
  await fs.writeFile(registry, JSON.stringify({ version: 1, models }))
  await fs.writeFile(path.join(home, 'asr-engine.json'), JSON.stringify({ mode: 'http', baseUrl: 'http://127.0.0.1:' + port }))
  const engines = services.get('realVoiceEngines')
  let revision = 0
  const route = prefix + 'voice/listen'
  const listen = () => routes.get(route).fetch(new Request('http://localhost' + route
    + '?sessionId=a&requestId=voice-test&revision=' + revision, { method: 'POST', body: wav }))
  for (const [engine, text] of [['paraformer', 'paraformer'], ['user-voice', 'registered']]) {
    await engines.check(engine, 'asr')
    const result = await engines.listen(engine, { audio: wav, language: 'zh' }, AbortSignal.timeout(8000))
    assert.equal(result.text, text)
    const response = await api('voice/profile', { revision, inputEngine: engine })
    assert.equal(response.status, 200)
    revision = (await response.json()).settings.revision
    assert.equal((await api('voice/check-input?sessionId=a&revision=' + revision)).status, 200)
    assert.deepEqual(await (await listen()).json(), { text, engine })
  }
  await fs.writeFile(registry, JSON.stringify({ version: 1, models: {} }))
  await assert.rejects(engines.check('user-voice', 'asr'), { code: 'asr-unavailable' })
  assert.equal((await api('voice/check-input?sessionId=a&revision=' + revision)).status, 409)
  assert.equal((await (await listen()).json()).error, 'asr-unavailable')
  assert.deepEqual(calls, [['paraformer', 'zh', true], ['paraformer', 'auto', true],
    ['registered', 'zh', true], ['registered', null, true]])
})

test('DSH has no local voice management routes or host-specific catalog override', async t => {
  const { routes, privateHome } = await harness(t)
  assert.ok(!routes.has(prefix + 'legacy-voices'))
  const signal = AbortSignal.timeout(5000)
  const call = nativeAccess({ tts: {
    voices(...args) { assert.deepEqual(args, ['v5turbo']); return { presets: [] } },
    speak(...args) {
      assert.equal(args.length, 3)
      assert.equal(args[0], null)
      assert.equal(args[2], signal)
      return { audio: wav }
    },
  } })
  const payload = [Buffer.from(JSON.stringify({ provider: 'v5turbo', hostRoot: privateHome }))]
  assert.deepEqual(await call('voices', payload, signal), { presets: [] })
  assert.deepEqual(Buffer.from(await (await call('speak', payload, signal)).arrayBuffer()), wav)
})

test('Harness exposes only its native and historical routes, paired with the shared Web worker', async t => {
  const { api, routes, services, agent, dispose, registration } = await harness(t)
  const status = await (await api('integration')).json()
  assert.equal(status.version, version)
  assert.deepEqual(status.mcp, { owner: 'plugin', state: 'connected', toolCount: tools.length })
  for (const general of ['studio/state', 'studio/render', 'asr/config', 'tts/synthesize', 'recordings/import',
    'voice/models', 'voice/references', 'transcribe', 'segment']) assert.ok(!routes.has(prefix + general))
  const denied = await api('open', { page: 'studio', sessionId: 'foreign' })
  assert.equal(denied.status, 400)
  const host = await (await api('open', { page: 'recordings' })).json()
  const { origin, hash } = new URL(host.url)
  const another = await agent('realvoice_open_workbench', {})
  assert.equal(new URL(another.url).origin, origin)
  const grant = await fetch(origin + '/session', { method: 'POST', headers: { origin, 'x-realvoice-ticket': hash.slice(1) } })
  const { page, access } = await grant.json()
  assert.equal(page, 'recordings')
  const headers = { origin, authorization: 'Bearer ' + access }
  const endpoint = origin + prefix + 'voice/profile'
  const { settings } = await (await fetch(endpoint, { headers })).json()
  const server = http.createServer(async (req, res) => {
    for await (const _ of req) {}
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ text: 'test' }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  assert.equal((await fetch(endpoint, { headers, method: 'POST', body: JSON.stringify({
    revision: settings.revision, localAsrPort: server.address().port, localAsrModel: 'test',
  }) })).status, 200)
  const catalogue = await (await api('tts?provider=v5turbo')).json()
  assert.deepEqual(catalogue.voices, catalogue.presets)
  assert.ok(!JSON.stringify(catalogue).includes('hostRoot'))
  const engines = services.get('realVoiceEngines')
  await engines.check('local-asr')
  const clip = await engines.listen('local-asr', { audio: wav }, AbortSignal.timeout(8000))
  assert.equal(clip.text, 'test')
  const oldProfile = await (await api('voice/profile')).json()
  assert.equal(oldProfile.settings.localAsrModel, '', 'private host preferences stay separate')
  await dispose()
  assert.equal(routes.size, 0)
  assert.equal(registration(), null)
  assert.ok((await agent('realvoice_library', {})).items)
})

test('attachment sharing requires one selection, a current session and unmodified source', { skip: !audio }, async t => {
  const { services, sessions, api, agent } = await harness(t)
  const attachment = { name: '样例.wav', attachmentId: 'audio-ref', bytes: wav.length, key: 'host-private-key' }
  const session = { snapshotEvents: () => [{ type: 'user/message', data: { content: [{ type: 'file', attachment }] } }] }
  sessions.set('a', session)
  sessions.set('b', { snapshotEvents: () => [] })
  let count = 0, removed = false
  services.set('attachments', { async *readFileStream(ref) {
    assert.equal(ref, attachment)
    count++
    yield wav.subarray(0, 40)
    if (removed) sessions.delete('a')
    yield wav.subarray(40)
  } })
  const args = { attachmentId: 'audio-ref' }
  const send = (id, data = args) => api('share?sessionId=' + id, data)
  assert.equal((await send('b')).status, 404)
  assert.equal((await send('a&sessionId=b')).status, 404)
  assert.equal((await send('a', { ...args, confirmed: false })).status, 404)
  assert.equal((await send('a', { ...args, attachmentId: 'other' })).status, 404)
  assert.equal(count, 0)
  const list = await (await api('session-audio?sessionId=a')).json()
  assert.ok(!JSON.stringify(list).includes(attachment.key))
  removed = true
  assert.equal((await send('a')).status, 404)
  assert.equal((await agent('realvoice_library', {})).total, 0)
  removed = false
  sessions.set('a', session)
  const result = await send('a')
  assert.equal(result.status, 201)
  const saved = await result.json()
  const visible = await agent('realvoice_library', {})
  assert.equal(visible.total, 1)
  assert.equal(visible.items[0].id, saved.id)
  assert.equal(visible.items[0].durationMs, 1000)
  for (const privateValue of [attachment.key, attachment.attachmentId]) assert.ok(!JSON.stringify(visible).includes(privateValue))
})

test('legacy recordings and speech only cross on selection without private metadata', { skip: !audio }, async t => {
  const { api, privateHome, sessions, agent } = await harness(t)
  sessions.set('a', {})
  sessions.set('b', {})
  const { id: recordingId } = await importRecording(privateHome, 'a', {
    body: new Request('http://localhost', { method: 'POST', body: wav }).body,
    bytes: wav.length, signal: new AbortController().signal, title: 'private title', attachmentId: 'private-key',
  })
  const synthesisId = randomUUID()
  await fs.mkdir(path.join(privateHome, 'tts'), { recursive: true })
  const speech = pcmToWav(Int16Array.from({ length: 32000 }, (_, i) => 3600 * Math.sin(i / 9)))
  await fs.writeFile(path.join(privateHome, 'tts', synthesisId + '.wav'), speech)
  await saveTtsHistory(privateHome, [{ id: synthesisId, status: 'done', title: 'private', text: 'secret', sessionId: 'a' }])
  const share = (query, input) => api('share' + query, input)
  for (const input of [{ recordingId }, { synthesisId }]) {
    for (const session of ['b', 'unknown', '', 'a&sessionId=b']) {
      assert.equal((await share('?sessionId=' + session, input)).status, 404)
    }
    assert.equal((await share('', { ...input, confirmed: false })).status, 404)
    assert.equal((await share('', { ...input, path: 'untrusted' })).status, 404)
  }
  assert.equal((await share('', { recordingId, synthesisId })).status, 404)
  assert.equal((await agent('realvoice_library', {})).total, 0)
  assert.equal((await share('', { recordingId })).status, 201)
  assert.equal((await share('?sessionId=a', { synthesisId })).status, 201)
  const visible = await agent('realvoice_library', {})
  assert.deepEqual(visible.items.map(item => item.durationMs).sort(), [1000, 2000])
  for (const value of [recordingId, synthesisId, 'private', 'secret']) assert.ok(!JSON.stringify(visible).includes(value))
  for (const kind of ['recordings', 'syntheses']) assert.equal((await agent('realvoice_library', { kind })).total, 0)
})

test('native reading and chat share a registered local TTS but keep separate presets and no history', async t => {
  const { home, services, agent, api, sessions } = await harness(t)
  sessions.set('a', {})
  const posts = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    posts.push({ url: req.url, ...JSON.parse(Buffer.concat(chunks)) })
    res.writeHead(200, { 'content-type': 'audio/wav' })
    res.end(wav)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const id = 'user-speech'
  const model = { kind: 'tts', runtime: 'http', port: server.address().port, model: 'sample', name: 'Local', voices: ['demo'] }
  await fs.mkdir(home, { recursive: true })
  const file = path.join(home, 'models-v1.json')
  await fs.writeFile(file, JSON.stringify({ version: 1, models: { [id]: model } }))
  const engines = services.get('realVoiceEngines')
  assert.ok((await engines.catalog('tts')).find(row => row.id === id).uses.includes('read'))
  await engines.check(id, 'tts')
  const stream = () => engines.speak('demo', AbortSignal.timeout(8000), id)
  const pcm = Buffer.concat(await Array.fromAsync(stream()))
  assert.equal(pcm.length, 48000 * 2)
  assert.equal(pcm.readInt16LE(6), wav.readInt16LE(46))
  assert.deepEqual(posts, [{ url: '/v1/audio/speech', input: 'demo', model: 'sample', voice: 'demo', speed: 1, response_format: 'wav' }])
  const save = patch => api('voice/profile', patch)
  assert.equal((await save({ revision: 0, inputEngine: id })).status, 409, 'TTS cannot receive microphone audio')
  const change = await save({ revision: 0, conversationEngine: id, speed: 1.25, voiceId: 'demo',
    readingPresets: { [id]: { speed: 0.9 } } })
  assert.equal(change.status, 200)
  const say = () => api('voice/say?sessionId=a&requestId=chat-test', { revision: 1, text: 'chat', provider: 'deepseek' })
  const response = await say()
  assert.equal(response.status, 200)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), wav)
  await Array.fromAsync(stream())
  assert.deepEqual(posts.slice(1).map(p => [p.input, p.speed]), [['chat', 1.25], ['demo', 0.9]])
  assert.equal((await agent('realvoice_library', { kind: 'syntheses' })).total, 0)
  await fs.writeFile(file, JSON.stringify({ version: 1, models: {} }))
  await assert.rejects(stream().next(), { code: 'tts-bad-provider' })
  assert.equal((await (await say()).json()).error, 'bad-voice')
  assert.equal(posts.length, 3)
})
