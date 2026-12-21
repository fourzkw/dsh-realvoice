import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { PassThrough } from 'node:stream'
import { EventEmitter, once } from 'node:events'
import { createNativeController } from '../host/native.js'
import { createNativeEngines } from '../host/native-engines.js'
import { createModelWarmups, localWarmups } from '../host/model-warmup.js'
import { createTurboEngine } from '../host/v5turbo.js'
import { createModelResources } from '../host/model-resources.js'
import { createReferenceVoices } from '../host/reference-voice.js'
import { inspectWav, pcmToWav } from '../host/speech.js'
import { recordingDir } from '../host/storage.js'
import { createOfficialSpeech } from '../host/official-speech.js'
import { createVoiceProfile, VoiceError } from '../host/voice-profile.js'
import { randomUUID } from 'node:crypto'

async function temp(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'realvoice-native-'))
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }))
  return root
}

async function fixture(t, file, overrides = {}) {
  file ||= path.join(await temp(t), 'settings.json')
  const input = { options: { id: 'speech-to-text', name: '@deepseek-ai/dsh-experimental-speech-to-text' } }
  const output = { options: { id: 'text-to-speech', name: '@deepseek-ai/dsh-text-to-speech' } }
  const calls = []
  const engines = {
    async check(id) { if (id === 'nano') throw new Error('not installed') },
    async listen(id, request, signal) { calls.push({ id, request, signal }); return { text: '本地结果' } },
    async *speak(text, signal) { calls.push({ text, signal }); yield Buffer.from([2, 0]) },
    ...overrides,
  }
  const controller = createNativeController({ entries: () => [input, output], engines, file })
  await controller.load()
  function init(key, row, initial) {
    const listeners = new Set()
    const providers = new Map()
    const fiber = row.fiber = {
      rawConfig: { ...initial },
      async update(next, noSave) {
        assert.equal(noSave, true)
        this.rawConfig = next
        for (const fn of listeners) fn()
      },
    }
    row.options.config = initial
    row.providers = providers
    const service = {
      register(p) {
        const id = p.info.id
        assert.ok(!providers.has(id))
        providers.set(id, p)
        return async () => providers.delete(id)
      },
      subscribe(cb) { listeners.add(cb); return () => listeners.delete(cb) },
      snapshot() {
        const selected = fiber.rawConfig.defaultProvider
        return { selected, selection: { providerId: selected, mode: selected === 'auto' ? 'auto' : 'explicit' },
          providers: [...providers.values()].map(p => p.info) }
      },
    }
    row.rejoin = () => controller.mount(key, service)
    row.replace = (config = initial) => init(key, row, config)
    row.removed = row.rejoin()
  }
  init('output', output, { defaultProvider: 'deepseek-tts', voice: 'saved-voice' })
  init('input', input, { defaultProvider: 'auto', language: 'zh', autoOrder: ['local'] })
  const change = (channel, engine, revision) => controller.change({ channel, engine, revision })
  t.after(() => controller.dispose())
  return { controller, change, input, output, calls, file }
}

test('an obsolete provider-only preference file cannot choose an engine or authorize cloud access', async t => {
  const store = { bootstrap: await temp(t) }
  const file = path.join(store.bootstrap, 'voice-profile.json')
  const invalid = JSON.stringify({ schemaVersion: 1, provider: 'reference', revision: 7,
    voiceId: 'other', turboVoiceId: 'other', allowDeepSeekAsr: true, allowDeepSeekTts: true })
  await fs.writeFile(file, invalid)
  const profile = createVoiceProfile(store, () => ({ choice: 'official', selected: 'deepseek-tts', voice: 'tide' }))
  const current = await profile.get()
  assert.deepEqual([current.revision, current.conversationEngine, current.provider, current.voiceId, current.turboVoiceId],
    [0, 'v5turbo', 'v5turbo', '', ''])
  await assert.rejects(profile.cloudSignal('tts'), { code: 'cloud-disabled' })
  await assert.rejects(profile.cloudSignal('asr'), { code: 'cloud-disabled' })
  assert.equal(await fs.readFile(file, 'utf8'), invalid)
})

test('V5 read-aloud can be followed or used independently without losing either preset', async t => {
  const store = { bootstrap: await temp(t) }
  const file = path.join(store.bootstrap, 'voice-profile.json')
  const initial = { schemaVersion: 1, revision: 5, conversationEngine: 'follow',
    turboVoiceId: 'read-a', turboSpeed: 1.1, voiceMode: 'queue', submitMs: 1600 }
  await fs.writeFile(file, JSON.stringify(initial))
  const output = () => ({ choice: 'v5turbo' })
  const profile = createVoiceProfile(store, output)
  const values = item => [item.conversationEngine, item.provider, item.voiceId, item.speed, item.turboVoiceId, item.turboSpeed]
  assert.deepEqual(values(await profile.get()), ['follow', 'v5turbo', 'read-a', 1.1, 'read-a', 1.1])
  assert.deepEqual(JSON.parse(await fs.readFile(file)), initial)
  const own = await profile.update({ revision: 5, conversationEngine: 'v5turbo', voiceId: 'chat', speed: 0.9 })
  assert.deepEqual(values(own), ['v5turbo', 'v5turbo', 'chat', 0.9, 'read-a', 1.1])
  const read = await profile.update({ revision: 6, turboVoiceId: 'read-b', turboSpeed: 1.25 })
  assert.deepEqual(values(read), ['v5turbo', 'v5turbo', 'chat', 0.9, 'read-b', 1.25])
  const follow = await profile.update({ revision: 7, conversationEngine: 'follow' })
  assert.deepEqual(values(follow), ['follow', 'v5turbo', 'read-b', 1.25, 'read-b', 1.25])
  await profile.update({ revision: 8, turboSpeed: 1.5 })
  const restored = createVoiceProfile(store, output)
  assert.deepEqual(values(await restored.get()), ['follow', 'v5turbo', 'read-b', 1.5, 'read-b', 1.5])
  const chat = await restored.update({ revision: 9, conversationEngine: 'v5turbo' })
  assert.deepEqual(values(chat), ['v5turbo', 'v5turbo', 'chat', 0.9, 'read-b', 1.5])
  assert.equal(chat.voiceMode, 'queue')
  assert.equal(chat.submitMs, 1600)
  assert.ok(!Object.hasOwn(JSON.parse(await fs.readFile(file)), 'provider'))
  for (const patch of [{ conversationEngine: 'system' }, { provider: 'reference' }, { provider: 'v5turbo' }, { conversationEngine: '' }]) {
    await assert.rejects(restored.update({ revision: 10, ...patch }), { code: 'invalid-voice-profile' })
  }
})

test('following native output is explicit and changing it never writes to the conversation preset', async t => {
  const store = { bootstrap: await temp(t) }
  const file = path.join(store.bootstrap, 'native.json')
  await fs.writeFile(file, JSON.stringify({ input: 'official', output: 'v5turbo', revision: 1 }))
  const profile = createVoiceProfile(store, () => controller.output())
  const { controller, change, output } = await fixture(t, file)
  await controller.snapshot()
  output.providers.set('deepseek-tts', { info: { id: 'deepseek-tts', location: 'cloud', voice: 'tide', voices: ['stella', 'tide'] } })
  assert.equal((await profile.get()).conversationEngine, 'v5turbo')
  await profile.update({ revision: 0, conversationEngine: 'follow' })
  const fileBefore = await fs.readFile(path.join(store.bootstrap, 'voice-profile.json'))
  await change('output', 'official', 1)
  const following = await profile.get()
  assert.equal(following.conversationEngine, 'follow')
  assert.equal(following.provider, 'deepseek')
  assert.equal(following.voiceId, 'tide')
  assert.equal(following.allowDeepSeekTts, false)
  await change('output', 'v5turbo', 2)
  assert.equal((await profile.get()).revision, following.revision)
  assert.equal((await profile.get()).provider, 'v5turbo')
  assert.deepEqual(await fs.readFile(path.join(store.bootstrap, 'voice-profile.json')), fileBefore)
  const fresh = createVoiceProfile({ bootstrap: await temp(t) }, () => ({ choice: 'official', selected: 'deepseek-tts', voice: 'tide' }))
  assert.equal((await fresh.get()).provider, 'v5turbo')
})

test('startup warmup is opt-in per profile, revision checked, and deduplicated across restores', async t => {
  const file = path.join(await temp(t), 'native.json')
  await fs.writeFile(file, JSON.stringify({ input: 'sensevoice', output: 'v5turbo', revision: 4 }))
  const calls = []
  const start = async (provider = 'v5turbo') => {
    const adapters = [
      ['tts', 'v5turbo'], ['asr', 'sensevoice'], ['tts', 'future'], ['asr', 'future'],
    ].map(([kind, engine]) => ({ kind, engine, name: engine, prepare() { calls.push(kind + ':' + engine) } }))
    const warmups = createModelWarmups(adapters, { async get() { return { provider, inputEngine: 'sensevoice' } } })
    t.after(warmups.dispose)
    const { controller, output } = await fixture(t, file, { warmups })
    const update = (engine, enabled, revision) => controller.change({ channel: 'warmup', engine, enabled, revision })
    const state = await controller.snapshot()
    return { controller, output, update, state }
  }
  const first = await start()
  assert.ok(first.state.warmups.every(item => !item.enabled))
  assert.deepEqual(calls, [])
  for (const [id, value] of [['tts:deepseek', true], ['asr:sensevoice', 'yes'], ['__proto__', true]]) {
    await assert.rejects(first.update(id, value, 4), { code: 'invalid-warmup' })
  }
  await first.update('tts:v5turbo', true, 4)
  await assert.rejects(first.update('asr:sensevoice', true, 4), { code: 'native-conflict' })
  await first.update('asr:sensevoice', true, 5)
  await first.update('tts:future', true, 6)
  await first.update('asr:future', true, 7)
  assert.deepEqual(calls, [])
  await first.controller.dispose()
  const second = await start()
  assert.deepEqual(calls.sort(), ['asr:sensevoice', 'tts:v5turbo'])
  assert.ok(second.state.warmups.every(item => item.enabled))
  await second.output.removed()
  second.output.replace()
  await second.controller.snapshot()
  assert.equal(calls.length, 2)
  await second.update('asr:sensevoice', false, 8)
  await second.controller.dispose()
  calls.length = 0
  await start('future')
  assert.deepEqual(calls.sort(), ['tts:future', 'tts:v5turbo'])
})

test('startup warming only wakes cached SenseVoice, never downloads or uses a cloud provider', async () => {
  let phase = 'unprepared'
  let location = 'host-local'
  const calls = []
  const service = {
    snapshot: () => ({ providers: [{ id: 'audio-workbench-sensevoice', location, preparation: { phase } }] }),
    prepare(id) { calls.push(id) },
  }
  const speech = createOfficialSpeech({ get: () => service })
  const asr = localWarmups({ speech }).find(row => row.engine === 'sensevoice')
  const signal = new AbortController().signal
  for (phase of ['unprepared', 'failed', 'cancelled', 'downloading', 'waking', 'ready']) await asr.prepare(signal)
  assert.deepEqual(calls, [])
  phase = 'standby'
  await asr.prepare(signal)
  assert.deepEqual(calls, ['audio-workbench-sensevoice'])
  location = 'cloud'
  const abort = new AbortController()
  const blocked = asr.prepare(abort.signal)
  abort.abort()
  await assert.rejects(blocked, { name: 'AbortError' })
  assert.equal(calls.length, 1)
})

test('warmup failures are isolated and shutdown prevents late startup work', async () => {
  const calls = []
  const adapters = [
    { kind: 'tts', engine: 'example', prepare() { calls.push('tts'); throw new Error('private diagnostics') } },
    { kind: 'asr', engine: 'example', prepare() { calls.push('asr') } },
  ]
  const profile = { async get() { return { provider: 'example', inputEngine: 'example' } } }
  const ids = ['tts:example', 'asr:example']
  const warmups = createModelWarmups(adapters, profile)
  warmups.start(ids)
  warmups.start(ids)
  await new Promise(resolve => setImmediate(resolve))
  const rows = await warmups.list(ids)
  assert.match(rows[0].message, /预热失败/)
  assert.doesNotMatch(rows[0].message, /private/)
  assert.equal(rows[1].message, undefined)
  warmups.dispose()
  const late = createModelWarmups(adapters, profile)
  late.start(ids)
  late.dispose()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, ['tts', 'asr'])
})

test('official actions switch independently, remount, restore and never commit host provider IDs', async t => {
  const { controller, change, input, output, calls, file } = await fixture(t)
  const signal = new AbortController().signal
  assert.equal((await controller.snapshot()).input.automatic, true)
  const chosen = await change('output', 'v5turbo', 0)
  assert.equal(chosen.output.active, true)
  assert.equal(chosen.input.automatic, true)
  assert.equal(output.fiber.rawConfig.voice, 'saved-voice')
  const provider = output.providers.get('realvoice-v5turbo')
  assert.equal(provider.info.audio.sampleRate, 48000)
  assert.equal(provider.info.audio.encoding, 'pcm-s16le')
  const part = await provider.synthesize({ text: '原文' }, signal).next()
  assert.deepEqual(part.value, Buffer.from([2, 0]))
  assert.deepEqual(calls[0], { text: '原文', signal })
  await output.removed()
  assert.equal(output.providers.size, 0)
  output.removed = output.rejoin()
  assert.equal(output.providers.size, 1)
  const both = await change('input', 'sensevoice', 1)
  assert.ok(both.output.active && both.input.active)
  const mic = input.providers.get('realvoice-sensevoice')
  assert.equal((await mic.transcribe({ language: 'zh' }, signal)).text, '本地结果')
  assert.equal(calls[1].id, 'sensevoice')
  await assert.rejects(change('output', 'official', 1), { code: 'native-conflict' })
  await assert.rejects(change('input', 'nano', 2), /not installed/)
  assert.equal(input.providers.size, 1)
  assert.equal((await change('input', 'official', 2)).input.automatic, true)
  assert.deepEqual(input.fiber.rawConfig, input.options.config)
  assert.equal(output.options.config.defaultProvider, 'deepseek-tts')
  await controller.dispose()
  assert.deepEqual(output.fiber.rawConfig, output.options.config)
  assert.equal(output.providers.size, 0)
  const next = await fixture(t, file)
  assert.ok((await next.controller.snapshot()).output.active)
  assert.equal((await next.change('output', 'official', 3)).output.selected, 'deepseek-tts')
})

test('re-enabling either official bundle restores its local preference and preserves automatic input on release', async t => {
  const { controller, change, input, output } = await fixture(t)
  await change('output', 'v5turbo', 0)
  await change('input', 'sensevoice', 1)
  for (const row of [output, input, output]) {
    const old = row.fiber
    await row.removed()
    assert.equal(row.providers.size, 0)
    row.replace()
    assert.notEqual(row.fiber, old)
    const state = await controller.snapshot()
    assert.equal(state.revision, 2)
    assert.ok(state.input.active && state.output.active)
    assert.equal(input.providers.size, 1)
    assert.equal(output.providers.size, 1)
  }
  await controller.dispose()
  assert.equal(output.fiber.rawConfig.defaultProvider, 'deepseek-tts')
  assert.equal(input.fiber.rawConfig.defaultProvider, 'auto')
})

test('an explicit new provider on a fresh host instance takes precedence over saved preferences', async t => {
  const { controller, change, input } = await fixture(t)
  await change('input', 'sensevoice', 0)
  await input.removed()
  input.replace({ defaultProvider: 'user-picked', language: 'en' })
  assert.equal((await controller.snapshot()).input.choice, 'official')
  assert.equal(input.providers.size, 0)
  await controller.dispose()
  assert.equal(input.fiber.rawConfig.defaultProvider, 'user-picked')
})

test('a later host preference takes precedence, including on disable', async t => {
  const { controller, input, change } = await fixture(t)
  await change('input', 'paraformer', 0)
  await input.fiber.update({ defaultProvider: 'user-picked', language: 'en' }, true)
  assert.equal((await controller.snapshot()).input.choice, 'official')
  await controller.dispose()
  assert.deepEqual(input.fiber.rawConfig, { defaultProvider: 'user-picked', language: 'en' })
})

test('a saved local selection cannot fall through to a network provider when the runtime disappears', async t => {
  const file = path.join(await temp(t), 'saved.json')
  await fs.writeFile(file, JSON.stringify({ revision: 3, input: 'official', output: 'v5turbo' }))
  let missing = true
  const { controller, change, output } = await fixture(t, file, {
    async check() { if (missing) throw new VoiceError('offline', '本地模型不可用。', 409) },
  })
  const local = (await controller.snapshot()).output
  assert.equal(local.selected, 'realvoice-v5turbo')
  assert.equal(local.message, '本地模型不可用。')
  assert.equal(output.options.config.defaultProvider, 'deepseek-tts')
  missing = false
  assert.equal((await controller.snapshot()).output.message, '')
  assert.equal((await change('output', 'official', 3)).output.selected, 'deepseek-tts')
})

test('the original microphone forwards local preparation, progress, source and cancellation', async t => {
  const events = new EventEmitter()
  let state = { phase: 'unprepared' }
  const calls = []
  const service = {
    snapshot: () => ({ providers: [
      { id: 'deepseek-asr', location: 'cloud' },
      { id: 'audio-workbench-sensevoice', location: 'host-local', preparation: state,
        languages: ['auto', 'zh'], downloadSources: ['local-test'], setupEstimate: { minimumMinutes: 1 } },
    ] }),
    async *follow(signal) {
      yield this.snapshot()
      for (;;) {
        await once(events, 'update', { signal })
        yield this.snapshot()
      }
    },
    prepare(id, options) { calls.push({ id, options }); state = { phase: 'loading', startedAt: 10 }; events.emit('update') },
    async cancelPreparation(id) { calls.push({ id }); state = { phase: 'cancelled' }; events.emit('update') },
  }
  const speech = createOfficialSpeech({ get: k => k === 'speechToText' && service })
  const { input, change } = await fixture(t, null, { localPreparation: speech.localPreparation })
  await change('input', 'sensevoice', 0)
  const { preparation, info } = input.providers.get('realvoice-sensevoice')
  assert.deepEqual(info.downloadSources, ['local-test'])
  assert.equal(preparation.snapshot().phase, 'unprepared')
  const phases = []
  const unsubscribe = preparation.subscribe(() => phases.push(preparation.snapshot().phase))
  const tick = () => new Promise(resolve => setImmediate(resolve))
  await tick()
  preparation.prepare({ downloadSource: 'local-test' })
  await tick()
  await preparation.cancel()
  await tick()
  assert.deepEqual(phases, ['loading', 'cancelled'])
  assert.ok(calls.every(c => c.id === 'audio-workbench-sensevoice'))
  assert.deepEqual(calls[0].options, { downloadSource: 'local-test' })
  unsubscribe()
  await tick()
  assert.equal(events.listenerCount('update'), 0)
})

test('V5 read-aloud retains its local voice and speed across conversation overrides and restarts', async t => {
  const store = { bootstrap: await temp(t) }
  const file = path.join(store.bootstrap, 'voice-profile.json')
  await fs.writeFile(file, JSON.stringify({ schemaVersion: 1, revision: 4, conversationEngine: 'v5turbo', turboVoiceId: 'one', turboSpeed: 1.25 }))
  const profile = createVoiceProfile(store)
  const initial = await profile.get()
  assert.deepEqual([initial.turboVoiceId, initial.turboSpeed], ['one', 1.25])
  await profile.update({ revision: 4, voiceId: 'chat', speed: 0.9 })
  const custom = await profile.update({ revision: 5, turboVoiceId: 'two', turboSpeed: 1.5 })
  assert.deepEqual([custom.provider, custom.voiceId, custom.speed], ['v5turbo', 'chat', 0.9])
  await assert.rejects(profile.update({ revision: 6, turboVoiceId: '../file' }), { code: 'invalid-voice-profile' })
  await assert.rejects(profile.update({ revision: 6, turboSpeed: 3 }), { code: 'invalid-voice-profile' })
  const restored = createVoiceProfile(store)
  const calls = []
  const tts = {
    async voices() { return { engine: { available: true }, presets: [{ id: 'two' }] } },
    async speak(_session, request) {
      calls.push(request)
      return { sampleRate: 48000, stream: [Buffer.alloc(2)] }
    },
  }
  const native = createNativeEngines({ store, profile: restored, tts })
  await native.check('v5turbo')
  await native.speak('测试', new AbortController().signal).next()
  assert.deepEqual(calls, [{ provider: 'v5turbo', text: '测试', voiceId: 'two', speed: 1.5 }])
  await assert.rejects(restored.update({ revision: 6, provider: 'system' }), { code: 'invalid-voice-profile' })
  const changed = await restored.update({ revision: 6, turboVoiceId: 'removed' })
  assert.deepEqual([changed.voiceId, changed.speed], ['chat', 0.9])
  await assert.rejects(native.check('v5turbo'), { code: 'turbo-voice' })
})

test('native mic checks local processing and removes its temporary WAV even on cancellation', async () => {
  const cancel = new AbortController()
  const audio = pcmToWav(new Int16Array(16000).fill(1200))
  let file
  const asr = { status: async () => ({ mode: 'command', engines: [{ id: 'paraformer', available: true }] }),
    async transcribe(request) {
      assert.equal(request.localOnly, true)
      file = request.audioPath
      assert.deepEqual(await fs.readFile(file), audio)
      cancel.abort()
      return { text: 'too late' }
    },
  }
  const engine = createNativeEngines({ store: {}, asr })
  await assert.rejects(engine.listen('paraformer', { audio, language: 'zh' }, cancel.signal), { name: 'AbortError' })
  await assert.rejects(fs.access(file), { code: 'ENOENT' })
  const status = await asr.status()
  asr.status = async () => ({ ...status, mode: 'http', values: { baseUrl: 'https://not-local.example' } })
  await assert.rejects(engine.check('paraformer'), { code: 'local-only' })
})

function pipeEngine(t, root, references, flags = {}, resources) {
  const starts = [], jobs = [], envs = []
  const turbo = createTurboEngine({
    store: { bootstrap: root, resources }, references,
    readSettings: async () => ({ root, source: root, python: 'test', device: 'cpu', ...flags,
      voices: [{ id: 'demo', name: '演示', reference: 'local', prompt: '已授权样例', language: 'zh' }],
    }),
    start(exe, args, options) {
      assert.equal(options.shell, false)
      assert.ok(!Object.keys(options.env).some(key => /API_KEY|PASSWORD/.test(key)))
      envs.push(options.env)
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), killed: false, exitCode: null,
        kill() { this.killed = true; this.stdout.end(); return true },
      })
      starts.push(child)
      let current
      child.stdin.on('data', message => {
        const job = JSON.parse(message)
        const send = obj => child.stdout.write(JSON.stringify(obj) + '\n')
        if (job.op === 'cancel') { current = null; return }
        if (job.op === 'pull') {
          if (current.text === 'hold') return
          if (current.sent) { send({ done: true }); return }
          current.sent = true
          send({ pcm: Buffer.alloc(4800, current.text === 'silent' ? 0 : 8).toString('base64') })
          return
        }
        jobs.push(job)
        current = job
        send({ version: job.text === 'wrong' ? 'v4' : 'v5turbo', rate: 48000, pull: true })
      })
      return child
    },
  })
  t.after(() => turbo.dispose())
  return { turbo, starts, jobs, envs }
}

test('AI may independently warm V5 and waits for the actual handshake without synthesizing input', async t => {
  const root = await temp(t)
  const resources = createModelResources({}, () => ({ physicalMiB: 12000, commitMiB: 12000 }))
  const { turbo, starts, jobs } = pipeEngine(t, root, undefined, {}, resources)
  const signal = new AbortController().signal
  assert.equal((await turbo.prepare({ signal, wait: true })).phase, 'ready')
  assert.equal(jobs[0].op, 'prepare')
  assert.equal(jobs[0].text, undefined)
  assert.equal((await turbo.prepare({ signal, wait: true })).phase, 'ready')
  assert.equal(starts.length, 1)
  assert.equal((await resources.status()).starting, null)
  assert.equal(turbo.release().phase, 'cold')
})

test('V5 rejects unsafe cold starts and preserves an existing model on a refused request', async t => {
  const root = await temp(t)
  let commitMiB = 6100
  const resources = createModelResources({}, async () => ({ physicalMiB: 12000, commitMiB }))
  const { turbo, starts } = pipeEngine(t, root, undefined, {}, resources)
  await assert.rejects(turbo.prepare(), { code: 'system-memory' })
  assert.equal(starts.length, 0)
  commitMiB = 12000
  const engine = await turbo.status()
  const request = { voice: 'demo', text: '资源保护' }
  await engine.render(request)
  assert.equal(turbo.state().phase, 'ready')
  commitMiB = 3000
  await resources.status(true)
  await assert.rejects(engine.render(request), { code: 'system-memory' })
  assert.equal(turbo.state().phase, 'ready')
  assert.equal(starts.length, 1)
  assert.equal(turbo.release().phase, 'cold')
})

test('V5 keeps the configured CPU start budget and reloads when the reserve changes', async t => {
  const root = await temp(t)
  const resources = createModelResources({}, () => ({ physicalMiB: 14000, commitMiB: 14000 }))
  const flags = { memoryReserveMiB: 1024 }
  const { turbo, starts, envs } = pipeEngine(t, root, undefined, flags, resources)
  assert.equal((await turbo.prepare({ signal: new AbortController().signal, wait: true })).phase, 'ready')
  assert.equal(starts.length, 1)
  if (process.platform === 'win32') assert.equal(envs[0].REALVOICE_CPU_START_MIB, '5120')
  await turbo.prepare({ signal: new AbortController().signal, wait: true })
  assert.equal(starts.length, 1)
  flags.memoryReserveMiB = 2048
  assert.equal((await turbo.prepare({ signal: new AbortController().signal, wait: true })).phase, 'ready')
  assert.equal(starts.length, 2)
  if (process.platform === 'win32') assert.equal(envs[1].REALVOICE_CPU_START_MIB, '6144')
  assert.equal(turbo.release().phase, 'cold')
})

test('local V5 pipeline pins model and format, preserves text, reuses a warm worker, and cancels promptly', async t => {
  const root = await temp(t)
  const { turbo, starts, jobs } = pipeEngine(t, root)
  const engine = await turbo.status()
  const request = { voice: 'demo', text: '不要改写。\n下一句。', speed: 1.1 }
  const wav = await engine.render(request)
  assert.equal(inspectWav(wav).sampleRate, 48000)
  assert.equal(wav.length, 4844)
  assert.equal(jobs[0].text, request.text)
  assert.equal(jobs[0].live, false)
  const stream = engine.stream(request)
  assert.equal((await stream.next()).value.length, 4800)
  assert.equal((await stream.next()).done, true)
  assert.equal(jobs[1].live, true)
  assert.equal(starts.length, 1)
  const abort = new AbortController()
  const written = once(starts[0].stdin, 'data')
  const pending = engine.render({ ...request, text: 'hold', signal: abort.signal })
  await written
  await assert.rejects(engine.render(request), /正在合成/)
  abort.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.ok(starts[0].killed)
  await assert.rejects(engine.render({ ...request, text: 'wrong' }), /48 kHz/)
  await assert.rejects(engine.render({ ...request, text: 'silent' }), /PCM16/)
  assert.equal((await engine.render(request)).length, 4844)
})

test('V5 remains loaded across long idle periods after warm-up and synthesis until released or disposed', async t => {
  const { turbo, starts } = pipeEngine(t, await temp(t), null, { idle: 300 })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const day = 24 * 60 * 60 * 1000
  await turbo.prepare()
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(day)
  assert.equal(turbo.state().phase, 'ready')
  assert.equal('idleSeconds' in turbo.state(), false)
  const engine = await turbo.status()
  const req = { text: '测试。', voice: 'demo' }
  await engine.render(req)
  t.mock.timers.tick(day)
  assert.equal(turbo.state().phase, 'ready')
  assert.equal(starts.length, 1)
  assert.equal(starts[0].killed, false)
  assert.equal(turbo.release().phase, 'cold')
  assert.ok(starts[0].killed)
  await engine.render(req)
  assert.equal(starts.length, 2)
  turbo.dispose()
  assert.ok(starts[1].killed)
})

test('optional bilingual preheating uses only a designated preset and a fixed phrase', async t => {
  const { turbo, jobs } = pipeEngine(t, await temp(t), null, {
    warmupVoice: 'demo', warmupEnglish: true, playback: 'semantic',
  })
  await turbo.prepare()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(turbo.state().phase, 'ready')
  assert.equal(jobs[0].op, 'prepare')
  assert.equal(jobs[0].reference, 'local')
  assert.equal(jobs[0].text, 'RealVoice 准备好了。')
  assert.equal(jobs[0].playback, 'semantic')
  assert.equal(jobs[0].live, true)
})

test('warm-up uses no conversation data, stopping live audio preserves the model and drops the old reply', async t => {
  const { turbo, starts, jobs } = pipeEngine(t, await temp(t))
  assert.equal(turbo.state().phase, 'cold')
  await turbo.prepare()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(turbo.state().phase, 'ready')
  assert.deepEqual(jobs[0], { op: 'prepare', device: 'cpu' })
  const engine = await turbo.status()
  const req = { voice: 'demo', text: '一段语音' }
  const first = engine.stream(req)
  assert.equal((await first.next()).value.length, 4800)
  assert.equal(turbo.release().phase, 'speaking')
  await first.return()
  assert.equal(turbo.state().phase, 'ready')
  const abort = new AbortController()
  const waiting = engine.stream({ text: 'hold', voice: 'demo', signal: abort.signal }).next()
  await new Promise(resolve => setImmediate(resolve))
  abort.abort()
  await assert.rejects(waiting, { name: 'AbortError' })
  starts[0].stdout.write(JSON.stringify({ pcm: 'AAAAAA==' }) + '\n')
  assert.equal((await engine.render(req)).length, 4844)
  assert.equal(starts.length, 1)
  assert.equal(turbo.release().phase, 'cold')
  assert.ok(starts[0].killed)
})

async function referenceFixture(t, engine = 'v5turbo') {
  const root = await temp(t)
  const recordingId = randomUUID(), folder = recordingDir(root, recordingId)
  await fs.mkdir(folder, { recursive: true })
  const pcm = Int16Array.from({ length: 80000 }, (_, i) => Math.sin(i * 0.07) * 5000)
  await fs.writeFile(path.join(folder, 'audio.wav'), pcmToWav(pcm))
  await fs.writeFile(path.join(folder, 'recording.json'), JSON.stringify({ id: recordingId, durationMs: 5000 }))
  const refs = createReferenceVoices({ bootstrap: root })
  t.after(() => refs.dispose())
  const input = { recordingId, startMs: 0, endMs: 4500, engine, prompt: '示例', name: '本地', language: 'zh' }
  await assert.rejects(refs.add(root, input), { code: 'need-consent' })
  const { id } = await refs.add(root, { ...input, authorized: true })
  return { root, refs, id }
}

test('reference grants and preview callbacks are restricted to the selected synthesis engine', async t => {
  for (const engine of ['v5turbo', 'indextts']) {
    const { refs, id } = await referenceFixture(t, engine)
    const index = engine === 'indextts'
    const allow = index ? refs.pinIndex : refs.pinTurbo
    const other = index ? refs.pinTurbo : refs.pinIndex
    await assert.rejects(allow(id, id), { code: 'reference-disabled' })
    const ok = async () => Buffer.alloc(32)
    const wrong = () => assert.fail('wrong engine called')
    const { proof } = await refs.preview(id, signalForTest(), index ? wrong : ok, index ? ok : wrong)
    await refs.change({ action: 'enable', id, proof })
    await assert.rejects(other(id, id), { code: 'missing-reference' })
    const grant = await allow(id, id)
    assert.equal(grant.engine, engine)
    await refs.change({ action: 'disable', id })
    assert.equal(grant.signal.aborted, true)
    grant.release()
  }
})

test('revoking a V5 preview cancels pending audio and prevents reuse of the authorization', async t => {
  const { refs, id } = await referenceFixture(t)
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const preview = refs.preview(id, signalForTest(), async ({ signal, text }, { prompt, reference }) => {
    assert.notEqual(text, prompt)
    assert.equal(path.basename(path.dirname(reference)), id)
    started.resolve(signal)
    return finish.promise
  })
  const signal = await started.promise
  await refs.change({ action: 'disable', id })
  assert.equal(signal.aborted, true)
  finish.resolve(Buffer.alloc(32))
  await assert.rejects(preview, { name: 'AbortError' })
  await assert.rejects(refs.change({ action: 'enable', id }), { code: 'preview-required' })
  const { proof } = await refs.preview(id, signalForTest(), async () => Buffer.alloc(32))
  await refs.change({ action: 'disable', id })
  await assert.rejects(refs.change({ action: 'enable', id, proof }), { code: 'preview-required' })
})

test('V5 reference requires verified audition, stays out of HTTP and stops when revoked', async t => {
  const { root, refs, id } = await referenceFixture(t)
  const { turbo, starts } = pipeEngine(t, root, refs)
  await assert.rejects(refs.change({ action: 'enable', id }), { code: 'preview-required' })
  assert.equal((await turbo.status()).voices.length, 1)
  const { proof } = await refs.preview(id, signalForTest(), turbo.preview)
  await refs.change({ action: 'enable', id, proof })
  assert.equal((await refs.list())[0].engine, 'v5turbo')
  await assert.rejects(refs.change({ action: 'enable', id, proof }), { code: 'preview-required' })
  const active = await turbo.status()
  assert.equal(active.voices.find(v => v.id === id).kind, 'reference')
  const written = once(starts[0].stdin, 'data')
  const playing = active.render({ text: 'hold', voice: id, voiceVersion: id })
  const stopped = assert.rejects(playing, /停用/)
  await written
  await refs.change({ action: 'disable', id })
  await stopped
  assert.equal((await turbo.status()).voices.length, 1)
  await assert.rejects(active.render({ text: 'test', voice: id, voiceVersion: id }))
})

function signalForTest() { return new AbortController().signal }
