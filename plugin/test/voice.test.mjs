import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { registerTestWorkbench } from './host-fixture.mjs'
import { createVoiceProfile } from '../host/voice-profile.js'
import { createOfficialSpeech, pickProviderId } from '../host/official-speech.js'
import { pcmToWav, inspectWav } from '../host/speech.js'

const phrase = pcmToWav(Int16Array.from({ length: 16000 }, (_, i) => Math.round(Math.sin(i / 8) * 9000)))
const pcm = Buffer.alloc(4800)
const ready = { phase: 'ready' }
const deep = { id: 'deepseek-asr', location: 'cloud', languages: ['auto'], preparation: ready }
const local = { id: 'audio-workbench-sensevoice', location: 'host-local', preparation: ready }
const synth = {
  id: 'deepseek-tts', location: 'cloud', availability: ready,
  audio: { sampleRate: 24000, encoding: 'pcm-s16le' }, voices: ['stella', 'tide'],
}

async function fixture(t, providers = [deep, local]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-voice-'))
  const calls = [], routes = new Map(), disposers = []
  const services = {
    realVoiceIntegration: { output: () => ({ choice: 'official', selected: 'deepseek-tts', voice: 'tide' }) },
    speechToText: {
      snapshot: () => ({ providers, selection: { mode: 'auto', providerId: 'deepseek-asr' } }),
      resolve: input => ({ ...input, provider: { info: providers.find(p => p.id === input.providerId) } }),
      async transcribe(spec, signal) {
        signal.throwIfAborted()
        calls.push([spec.providerId, spec.language])
        return { text: '合成测试' }
      },
    },
    textToSpeech: {
      snapshot: () => ({ selected: synth.id, providers: [synth] }),
      resolve: input => ({ ...input, provider: { info: synth } }),
      async *synthesize(spec, signal) {
        signal.throwIfAborted()
        calls.push([synth.id, spec.voice])
        yield pcm.subarray(0, 15)
        yield pcm.subarray(15)
      },
    },
  }
  const ctx = {
    sessions: { get(id) { if (['s1', 's2'].includes(id)) return { header: { cwd: root } } } },
    get(name) { return name === 'sessions' ? this.sessions : services[name] },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) },
    connection: { fetch: { register({ path, fetch }) { routes.set(path, fetch); return () => routes.delete(path) } } },
  }
  const store = { bootstrap: path.join(root, 'prefs') }
  const core = registerTestWorkbench(ctx, { dataRoot: store.bootstrap })
  t.after(async () => {
    for (const dispose of disposers.reverse()) await dispose()
    await fs.rm(root, { force: true, recursive: true })
  })
  async function call(name, body, id = 's1', query = '') {
    const url = new URL('/api/audio-workbench/' + name + '?sessionId=' + id + query, 'http://local')
    const opts = body === undefined ? {} : {
      method: 'POST', body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
      headers: { 'content-type': Buffer.isBuffer(body) ? 'audio/wav' : 'application/json' },
    }
    return routes.get(url.pathname)(new Request(url, opts))
  }
  return { ctx, store, services, calls, call, core }
}

test('the shared registry is session scoped, does not probe by itself and excludes remote ASR from local dictation', async t => {
  const { call, calls, store } = await fixture(t)
  assert.equal((await call('voice/engines', undefined, 'missing')).status, 404)
  const registry = async () => (await call('voice/engines')).json()
  const clean = await registry()
  const local = ['v5turbo', 'piper', 'indextts', ...(process.platform === 'win32' ? ['system'] : [])]
  assert.deepEqual(clean.tts.filter(e => e.uses.includes('read')).map(e => e.id), local)
  assert.deepEqual(clean.tts.filter(e => e.uses.includes('conversation')).map(e => e.id), [...local, 'deepseek'])
  assert.equal(clean.tts.find(e => e.id === 'indextts').capabilities.cloning, true)
  assert.equal(clean.tts.find(e => e.id === 'piper').capabilities.streaming, false)
  assert.ok(!clean.tts.some(e => ['configured', 'reference'].includes(e.id)))
  assert.deepEqual(clean.asr.filter(e => e.uses.includes('listen')).map(e => e.id),
    ['sensevoice', 'paraformer', 'nano', 'zipformer', 'qwen3-asr', 'local-asr', 'deepseek'])
  await fs.mkdir(store.bootstrap, { recursive: true })
  const probe = path.join(store.bootstrap, 'unexpected-probe')
  await fs.writeFile(path.join(store.bootstrap, 'tts-engine.json'), JSON.stringify({
    mode: 'command', command: process.execPath, args: ['-e', 'require("fs").writeFileSync(process.argv[1], "probe")', probe], model: 'LocalExample',
  }))
  await fs.writeFile(path.join(store.bootstrap, 'asr-engine.json'), JSON.stringify({
    mode: 'http', baseUrl: 'https://speech.invalid', token: 'fixture-token',
  }))
  const remote = await registry()
  assert.deepEqual(remote.asr.filter(e => e.uses.includes('dictate')).map(e => e.id), ['sensevoice', 'zipformer', 'qwen3-asr', 'local-asr'])
  assert.deepEqual(remote.asr.filter(e => e.uses.includes('transcribe')).map(e => e.id), ['sensevoice', 'paraformer', 'nano', 'zipformer', 'qwen3-asr', 'local-asr', 'deepseek'])
  assert.equal(remote.tts.find(e => e.id === 'configured').name, 'LocalExample')
  assert.doesNotMatch(JSON.stringify(remote), /unexpected-probe|fixture-token|speech\.invalid|baseUrl|configFile/)
  await assert.rejects(fs.stat(probe), { code: 'ENOENT' })
  assert.deepEqual(calls, [])
})

test('a local or previous remote selection cannot send replies to a replacement service', async t => {
  const { call, store } = await fixture(t)
  await fs.mkdir(store.bootstrap, { recursive: true })
  const config = baseUrl => fs.writeFile(path.join(store.bootstrap, 'tts-engine.json'), JSON.stringify({
    mode: 'http', baseUrl, skipProbe: true, voices: [{ id: 'voice' }],
  }))
  const choose = revision => call('voice/profile', { revision, conversationEngine: 'configured' })
  const speak = revision => call('voice/say', { revision, text: '对话测试。' }, 's1', '&requestId=endpoint-test')
  await config('http://127.0.0.1:9876')
  assert.equal((await choose(0)).status, 200)
  await config('https://first.invalid')
  assert.equal((await (await speak(1)).json()).error, 'tts-changed')
  const settings = await (await choose(1)).json()
  assert.match(settings.settings.endpointId, /^[a-f0-9]{64}$/)
  assert.ok(!JSON.stringify(settings).includes('first.invalid'))
  await config('https://second.invalid')
  assert.equal((await (await speak(2)).json()).error, 'tts-changed')
  assert.equal((await call('voice/profile', { revision: 2, endpointId: 'override' })).status, 400)
})

test('Piper speaks conversation sentences locally, honoring the session and profile without creating history', async t => {
  const { call, calls, core } = await fixture(t)
  const { settings } = await (await call('voice/profile', { revision: 0, conversationEngine: 'piper', speed: 1.25 })).json()
  assert.equal(settings.provider, 'piper')
  const say = (revision, id = 's1') => call('voice/say', { revision, text: '本机测试。', provider: 'deepseek' }, id, '&requestId=piper-test')
  assert.equal((await say(1, 'missing')).status, 404)
  assert.equal((await say(0)).status, 409)
  assert.equal((await say(1)).status, 409, 'missing Piper must not invoke another engine')
  const syntheses = []
  core.store.managed.synthesis = async id => ({
    mode: id, available: true, voices: [{ id: 'piper', name: '测试' }],
    async synthesize({ text, voice, speed, outputPath }) {
      syntheses.push({ id, text, voice, speed })
      await fs.writeFile(outputPath, phrase)
    },
  })
  const result = await say(1)
  assert.equal(result.headers.get('content-type'), 'audio/wav')
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), phrase)
  assert.deepEqual(syntheses, [{ id: 'piper', text: '本机测试。', voice: 'piper', speed: 1.25 }])
  assert.deepEqual(calls, [])
  assert.deepEqual((await (await call('tts/history')).json()).records, [])
})

test('only known local IDs can satisfy a SenseVoice request', async t => {
  assert.equal(pickProviderId({ providers: [{ ...local, location: 'cloud' }] }), null)
  assert.equal(pickProviderId({ providers: [deep, { ...local, id: 'other' }] }), null)
  assert.equal(pickProviderId({ providers: [deep, local] }), local.id)
  const { call, calls } = await fixture(t, [deep])
  const status = await (await call('speech')).json()
  assert.equal(status.providerId, null)
  assert.equal(status.engines[0].available, false)
  assert.equal(status.engines.find(p => p.cloud).available, true)
  assert.equal(status.engines.find(p => p.cloud).allowed, undefined)
  assert.equal((await call('speech/prepare', { providerId: deep.id })).status, 409)
  assert.equal((await call('voice/listen', phrase, 's1', '&revision=0&requestId=mic-sample')).status, 409)
  const imported = await call('recordings/import', phrase)
  const { id } = await imported.json()
  assert.ok(id)
  assert.equal((await call('transcribe', { id })).status, 409)
  assert.deepEqual(calls, [])
})

test('selected DSH cloud jobs run directly, discovery and offline providers never send', async t => {
  const { call, calls, services } = await fixture(t)
  const profile = await (await call('voice/profile')).json()
  assert.equal(profile.cloud.asr.available, true)
  assert.equal(profile.cloud.tts.available, true)
  const status = await (await call('tts', undefined, 's1', '&provider=deepseek')).json()
  assert.equal(status.engine.available, true)
  assert.deepEqual(status.voices.map(v => v.id), ['stella', 'tide'])
  await call('voice/profile', { revision: 0, conversationEngine: 'follow' })
  assert.deepEqual(calls, [])
  const response = await call('tts/synthesize', { provider: 'deepseek', voiceId: 'tide', text: '测试' })
  assert.equal(response.status, 202)
  for (let n = 0; n < 80 && !calls.length; n++) await delay(25)
  assert.deepEqual(calls, [[synth.id, 'tide']])
  const offline = { phase: 'unavailable', reason: 'sign-in-required' }
  services.textToSpeech.snapshot = () => ({ selected: synth.id, providers: [{ ...synth, availability: offline }] })
  services.speechToText.snapshot = () => ({ providers: [{ ...deep, preparation: offline }, local] })
  const { cloud } = await (await call('voice/profile')).json()
  for (const status of [cloud.asr, cloud.tts]) {
    assert.equal(status.available, false)
    assert.match(status.reason, /登录/)
  }
})

test('revision conflicts are rejected and local preferences survive reload', async t => {
  const { call, store } = await fixture(t)
  const { settings } = await (await call('voice/profile')).json()
  assert.equal(settings.reply, 'off')
  assert.ok(!('allowDeepSeekAsr' in settings || 'allowDeepSeekTts' in settings))
  const race = await Promise.all([0.75, 1.25].map(speed => call('voice/profile', { revision: 0, speed })))
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409])
  assert.equal((await call('voice/profile', { revision: 1, allowDeepSeekAsr: 'yes' })).status, 400)
  assert.equal((await call('voice/profile', { revision: 1, voiceId: '../path' })).status, 400)
  assert.equal((await call('voice/profile', { revision: 1, key: 'forbidden' })).status, 400)
  const after = await createVoiceProfile(store).get()
  assert.equal(after.revision, 1)
  assert.ok([0.75, 1.25].includes(after.speed))
  assert.deepEqual((await (await call('voice/profile', undefined, 's2')).json()).settings, after)
  assert.equal((await call('voice/profile', { revision: 1 }, 'missing')).status, 404)
  assert.equal((await call('voice/say', { revision: 1 }, 'missing')).status, 404)
  assert.equal((await call('voice/listen', phrase, 'missing')).status, 404)
})

test('live recognition never creates recordings, ignores host auto/cloud preference and checks bounds', async t => {
  const { call, calls } = await fixture(t)
  const mic = (bytes = phrase, revision = 0) => call('voice/listen', bytes, 's1', '&requestId=mic-voice&revision=' + revision)
  assert.equal((await (await mic()).json()).engine, 'sensevoice')
  for (const invalid of ['', '0.0', '0x0', '-0', '00', '1e40']) assert.equal((await mic(phrase, invalid)).status, 400)
  assert.equal((await mic(phrase.subarray(0, 7))).status, 400)
  assert.equal((await mic(Buffer.alloc(1920100))).status, 413)
  assert.equal((await mic(pcmToWav(new Int16Array(80), 24000))).status, 400)
  await call('voice/profile', { revision: 0, inputEngine: 'deepseek' })
  assert.equal((await mic()).status, 409)
  assert.equal((await (await mic(phrase, 1)).json()).engine, 'deepseek')
  assert.deepEqual(calls, [[local.id, 'auto'], [deep.id, 'auto']])
  const list = await (await call('recordings')).json()
  assert.equal((list.recordings || list.items).length, 0)
})

test('a provider replacement and an aborted request block further requests', async t => {
  const { ctx, services, store, calls } = await fixture(t)
  const profile = createVoiceProfile(store)

  const speech = createOfficialSpeech(ctx, profile)
  const stop = new AbortController()
  const signal = stop.signal
  const localReader = await speech.recognition('sensevoice', signal)
  services.speechToText.resolve = () => ({ provider: { info: deep } })
  await assert.rejects(localReader.transcribe(phrase), { code: 'provider-changed' })
  const reader = await speech.recognition('deepseek', signal)
  const speaker = await speech.synthesisStatus()
  stop.abort()
  await assert.rejects(reader.transcribe(phrase), { name: 'AbortError' })
  await assert.rejects(speaker.stream({ text: 'test', voice: 'tide', signal }).next(), { name: 'AbortError' })
  assert.deepEqual(calls, [])
})

test('follow mode uses the current DSH voice and rejects stale or unavailable providers', async t => {
  const { call, calls, services } = await fixture(t)
  const output = { choice: 'official', selected: 'deepseek-tts', voice: 'tide' }
  services.realVoiceIntegration = { output: () => output }
  const say = revision => call('voice/say', {
    revision, text: '测试。', expectedProvider: 'deepseek', expectedVoice: 'tide',
  }, 's1', '&requestId=follow-test')
  const { settings } = await (await call('voice/profile', { revision: 0, conversationEngine: 'follow' })).json()
  assert.equal(settings.provider, 'deepseek')
  assert.equal(settings.voiceId, 'tide')
  const response = await say(1)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), pcm)
  output.voice = 'stella'
  assert.equal((await say(1)).status, 409)
  output.selected = 'unsupported'
  const unavailable = await call('voice/say', { revision: 1, text: '测试。' }, 's1', '&requestId=missing-voice')
  assert.equal(unavailable.status, 409)
  assert.equal((await unavailable.json()).error, 'tts-unavailable')
  assert.deepEqual(calls, [[synth.id, 'tide']])
})

test('streaming a voice keeps split samples intact, honors the persona and leaves no history', async t => {
  const { call, calls } = await fixture(t)
  const say = revision => call('voice/say', {
    revision, text: '测试。', voiceId: 'stella', provider: 'deepseek',
  }, 's1', '&requestId=listen-test')
  await call('voice/profile', { revision: 0, conversationEngine: 'follow' })
  assert.equal((await say(0)).status, 409)
  const response = await say(1)
  assert.equal(response.headers.get('content-type'), 'audio/pcm')
  assert.equal(response.headers.get('x-sample-rate'), '24000')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), pcm)
  assert.deepEqual(calls, [[synth.id, 'tide']])
  assert.deepEqual((await (await call('tts/history')).json()).records, [])
  const forged = await call('voice/say', { text: 'test', revision: 1, preview: true, provider: 'deepseek', voiceId: 'wrong' }, 's1', '&requestId=wrong-voice')
  assert.equal(forged.status, 400)
})

test('other sessions cannot interrupt a pending utterance or read it back', async t => {
  const { services, call } = await fixture(t)
  await call('voice/profile', { revision: 0, conversationEngine: 'follow' })
  let ready
  const started = new Promise(resolve => { ready = resolve })
  services.textToSpeech.synthesize = async function *(_spec, signal) {
    ready()
    await delay(2000, null, { signal })
    yield pcm
  }
  const pending = call('voice/say', { text: 'test', revision: 1 }, 's1', '&requestId=pending-test')
  await started
  for (const session of ['s2', 's1']) {
    const result = await (await call('voice/cancel', { requestId: 'pending-test' }, session)).json()
    assert.equal(result.stopped, session === 's1')
  }
  assert.equal((await pending).status, 409)
})

test('multi-role production checks all voices before sending and commits one timed WAV', async t => {
  const { call, calls } = await fixture(t)
  await call('voice/profile', { revision: 0, conversationEngine: 'follow' })
  const a = { role: '甲', text: '早安。', voiceId: 'stella' }
  const b = { role: '乙', text: '你好。', voiceId: 'tide' }
  const make = lines => call('tts/synthesize', { provider: 'deepseek', lines, gapMs: 300 })
  assert.equal((await make([a, { ...b, voiceId: 'fake' }])).status, 400)
  assert.equal((await make([a])).status, 400)
  assert.equal(calls.length, 0)
  const result = await make([a, b])
  assert.equal(result.status, 202)
  const { record } = await result.json()
  let done
  for (let n = 0; n < 30; n++) {
    const history = await (await call('tts/history')).json()
    if (history.records[0]?.status === 'done') { done = history.records[0]; break }
    await delay(20)
  }
  assert.equal(done?.id, record.id)
  assert.equal(done.lines[1].role, '乙')
  assert.equal(done.durationMs, 500)
  assert.equal(done.providerId, 'deepseek')
  assert.equal(done.params.gapMs, 300)
  const audio = await call('tts/audio', undefined, 's1', '&id=' + done.id)
  assert.equal(inspectWav(Buffer.from(await audio.arrayBuffer())).sampleRate, 24000)
  assert.equal((await call('tts/audio', undefined, 's2', '&id=' + done.id)).status, 404)
  assert.deepEqual(calls, [[synth.id, 'stella'], [synth.id, 'tide']])
})

test('provider diagnostic text is kept out of speech errors', async t => {
  const { services, call } = await fixture(t)
  services.textToSpeech.synthesize = async function *() { throw Object.assign(new Error('private diagnostic'), { code: 'quota-exceeded' }) }
  await call('voice/profile', { revision: 0, conversationEngine: 'follow' })
  const response = await call('voice/say', { text: 'test', revision: 1 }, 's1', '&requestId=failed-voice')
  assert.equal(response.status, 502)
  const body = await response.json()
  assert.match(body.message, /额度/)
  assert.doesNotMatch(body.message, /private/)
})

async function sampleFixture(t) {
  const env = await fixture(t)
  const audio = pcmToWav(Int16Array.from({ length: 5 * 16000 }, (_, i) =>
    i < 16000 || i >= 64000 ? 0 : Math.round(8000 * Math.sin(i / 8))))
  const response = await env.call('recordings/import', audio)
  assert.equal(response.status, 201)
  const { id } = await response.json()
  const create = { action: 'create', recordingId: id, startMs: 500, endMs: 4500,
    engine: 'v5turbo', language: 'zh', name: '样例', prompt: '合成样例，仅供测试。' }
  return { ...env, id, create }
}

test('stopping a transfer cancels only the selected recognition or speech job', { timeout: 8000 }, async t => {
  const { id, services, call } = await sampleFixture(t)
  const prefs = { revision: 0, conversationEngine: 'follow' }
  assert.equal((await call('voice/profile', prefs)).status, 200)
  const waitAsr = Promise.withResolvers(), waitTts = Promise.withResolvers()
  services.speechToText.transcribe = async (input, signal) => {
    waitAsr.resolve({ signal, language: input.language, id: input.providerId })
    await delay(4000, null, { signal })
    return { text: '不应写入' }
  }
  services.textToSpeech.synthesize = async function *(_spec, signal) {
    yield pcm
    waitTts.resolve(signal)
    await delay(4000, null, { signal })
    yield pcm
  }
  assert.equal((await call('transcribe', { id, engine: 'deepseek', language: 'en' })).status, 202)
  const asr = await waitAsr.promise
  assert.equal(asr.language, 'auto')
  assert.equal(asr.id, deep.id)
  const live = await call('voice/say', { revision: 1, text: '中断测试。' }, 's1', '&requestId=abort-stream')
  const reader = live.body.getReader()
  assert.deepEqual(Buffer.from((await reader.read()).value), pcm)
  const tts = await waitTts.promise
  await call('transcribe/cancel', { id })
  assert.equal(asr.signal.aborted, true)
  assert.equal(tts.aborted, false)
  const next = assert.rejects(reader.read(), /interrupted/)
  await call('voice/cancel', { requestId: 'abort-stream' })
  assert.equal(tts.aborted, true)
  await next
  const op = await (await call('voice/cancel', { requestId: 'abort-stream' })).json()
  assert.equal(op.stopped, false)
  let result
  for (let n = 0; n < 80; n++) {
    result = await (await call('transcript', undefined, 's1', '&id=' + id)).json()
    if (['failed', 'cancelled', 'done'].includes(result.task?.phase)) break
    await delay(25)
  }
  assert.equal(result.task.phase, 'cancelled')
  assert.equal(result.transcript.status, 'cancelled')
  assert.match(result.transcript.error, /取消/)
  assert.deepEqual(result.transcript.segments, [])
})

test('stopping pending WAV creation leaves no downloadable partial file', { timeout: 8000 }, async t => {
  const { services, call } = await fixture(t)
  await call('voice/profile', { revision: 0, conversationEngine: 'follow' })
  const started = Promise.withResolvers()
  services.textToSpeech.synthesize = async function *(_spec, signal) {
    yield pcm
    started.resolve()
    await delay(4000, null, { signal })
    yield pcm
  }
  const response = await call('tts/synthesize', { provider: 'persona', text: '合成取消测试' })
  assert.equal(response.status, 202)
  const { record } = await response.json()
  await started.promise
  await call('tts/cancel', { id: record.id })
  let entry
  for (let n = 0; n < 80; n++) {
    entry = (await (await call('tts/history')).json()).records[0]
    if (entry.status !== 'running') break
    await delay(25)
  }
  assert.equal(entry.id, record.id)
  assert.equal(entry.status, 'cancelled')
  assert.match(entry.error, /取消/)
  assert.equal((await call('tts/audio', undefined, 's1', '&id=' + record.id)).status, 404)
})

test('preparation polling reads only the built-in model and never starts a download', async t => {
  const info = { ...local, preparation: { phase: 'downloading', totalBytes: 600, completedBytes: 120, resource: 'private' } }
  const { services, call } = await fixture(t, [deep, info])
  const prepared = []
  services.speechToText.prepare = id => prepared.push(id)
  assert.equal((await call('voice/local', undefined, 'unknown')).status, 404)
  assert.deepEqual(await (await call('voice/local')).json(), { available: true, phase: 'downloading', completedBytes: 120, totalBytes: 600 })
  assert.equal((await call('speech/prepare', { providerId: deep.id })).status, 409)
  assert.deepEqual(prepared, [])
  assert.equal((await call('speech/prepare', {})).status, 202)
  assert.deepEqual(prepared, [local.id])
})

test('opportunistic warmup never prepares a missing, failed, remote or running model', async t => {
  const info = { ...local }
  const { services, call } = await fixture(t, [deep, info])
  const prepared = []
  services.speechToText.prepare = id => prepared.push(id)
  const wake = () => call('speech/prepare', { warmOnly: true })
  for (const phase of ['unprepared', 'checking', 'failed', 'waking', 'downloading', 'cancelled', 'ready']) {
    info.preparation = { phase }
    assert.equal((await (await wake()).json()).skipped, true)
  }
  assert.deepEqual(prepared, [])
  info.preparation = { phase: 'standby' }
  assert.equal((await wake()).status, 202)
  assert.deepEqual(prepared, [local.id])
})

test('service resolution errors do not expose remote diagnostics', async t => {
  const { services, call } = await fixture(t)
  services.speechToText.resolve = () => { throw Object.assign(new Error('private failure details'), { code: 'invalid-audio' }) }
  await call('voice/profile', { revision: 0, inputEngine: 'deepseek' })
  const response = await call('voice/listen', phrase, 's1', '&requestId=failed-recognition&revision=1')
  assert.equal(response.status, 502)
  const body = await response.json()
  assert.match(body.message, /音频/)
  assert.doesNotMatch(body.message, /private/)
})

test('recording reports measure the actual WAV and omit the underlying text', async t => {
  const { id, call } = await sampleFixture(t)
  const analyze = session => call('voice/analysis', undefined, session, '&id=' + id)
  assert.equal((await analyze('invalid')).status, 404)
  const report = await (await analyze('s1')).json()
  assert.equal(report.durationMs, 5000)
  assert.equal(report.quietPercent, 40)
  assert.deepEqual(report.pauses, [
    { startMs: 0, endMs: 1000, durationMs: 1000 }, { startMs: 4000, endMs: 5000, durationMs: 1000 },
  ])
  assert.equal(report.peakDb, -12.2)
  assert.equal(report.nearClipPercent, 0)
  assert.ok(!('text' in report))
  assert.equal((await call('voice/analysis', undefined, 's1', '&id=../invalid')).status, 400)
})

test('V5 enrollment validates source and quality and refuses external engines and ports', async t => {
  const { call, create } = await sampleFixture(t)
  for (const bad of [
    { engine: 'api', port: 9880 },
    { engine: undefined, port: 9880 }, { engine: 'reference' }, { port: 9880 },
    { language: 'xx' }, { startMs: 4501 }, { endMs: 6000 },
    { recordingId: '../sample.wav' }, { prompt: '' },
  ]) assert.equal((await call('voice/references', { ...create, ...bad })).status, 400)
  const silent = await call('recordings/import', pcmToWav(new Int16Array(5 * 16000)))
  const poor = await call('voice/references', { ...create, recordingId: (await silent.json()).id })
  assert.equal((await poor.json()).error, 'quiet-clip')
  assert.deepEqual(await (await call('voice/references')).json(), { items: [] })
})

test('a V5 sample is independent of the source recording and verified before playback and preview', async t => {
  const { call, create, id: original, store } = await sampleFixture(t)
  const saved = await call('voice/references', { ...create, ref_audio_path: 'untrusted.wav' })
  assert.equal(saved.status, 201)
  const { item } = await saved.json()
  const { id } = item
  assert.equal(item.enabled, true)
  for (const field of ['prompt', 'port', 'ref_audio_path']) assert.ok(!Object.hasOwn(item, field))
  assert.equal((await call('voice/references', { id, action: 'disable' })).status, 200)
  assert.equal((await call('voice/references', { id, action: 'enable' })).status, 200)
  assert.equal((await call('recordings/delete', { id: original })).status, 200)
  const sample = () => call('voice/reference-audio', undefined, 's1', '&id=' + id)
  const recovered = await sample()
  assert.equal(inspectWav(Buffer.from(await recovered.arrayBuffer())).durationMs, 4000)
  await fs.writeFile(path.join(store.bootstrap, 'references', id, 'sample.wav'), phrase)
  assert.equal((await call('voice/reference-preview', { id }, 's1', '&requestId=trial-002')).status, 409)
  assert.equal((await sample()).status, 409)
  assert.equal((await call('voice/references', { id, action: 'remove' })).status, 200)
  assert.equal((await sample()).status, 404)
})

test('a sample for a different engine cannot be used, reauthorized or modified via V5 routes', async t => {
  const { call, create, store } = await sampleFixture(t)
  const { item: { id } } = await (await call('voice/references', create)).json()
  const dir = path.join(store.bootstrap, 'references', id)
  const file = path.join(dir, 'reference.json')
  const audio = await fs.readFile(path.join(dir, 'sample.wav'))
  const record = JSON.parse(await fs.readFile(file))
  delete record.engine
  const metadata = JSON.stringify({ ...record, port: 9880, enabled: true })
  await fs.writeFile(file, metadata)
  assert.deepEqual(await (await call('voice/references')).json(), { items: [] })
  assert.equal((await call('voice/reference-audio', undefined, 's1', '&id=' + id)).status, 404)
  assert.equal((await call('voice/reference-preview', { id }, 's1', '&requestId=trial-003')).status, 404)
  for (const action of ['enable', 'disable', 'remove']) {
    assert.equal((await call('voice/references', { id, action })).status, 404)
  }
  assert.equal(await fs.readFile(file, 'utf8'), metadata)
  assert.deepEqual(await fs.readFile(path.join(dir, 'sample.wav')), audio)
})

test('the retired provider is absent from discovery and rejected by all synthesis paths', async t => {
  const { call, calls } = await fixture(t)
  const { tts } = await (await call('voice/engines')).json()
  assert.ok(!tts.some(row => row.id === 'reference'))
  const input = { provider: 'reference', voiceId: 'ref-id', text: '测试。' }
  for (const route of ['tts', 'voices']) {
    const response = await call(route, undefined, 's1', '&provider=reference')
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error, 'tts-bad-provider')
  }
  assert.equal((await call('tts/synthesize', input)).status, 400)
  assert.equal((await call('voice/say', { ...input, revision: 0, preview: true }, 's1', '&requestId=retired-1')).status, 400)
  assert.equal((await call('voice/profile', { revision: 0, provider: 'reference' })).status, 400)
  assert.deepEqual((await (await call('tts/history')).json()).records, [])
  assert.deepEqual(calls, [])
})
