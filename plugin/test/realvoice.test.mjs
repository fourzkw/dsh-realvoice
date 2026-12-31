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
import { createRetention } from '../host/model-retention.js'
import { createTurboEngine } from '../host/v5turbo.js'
import { createModelResources } from '../host/model-resources.js'
import { createReferenceVoices } from '../host/reference-voice.js'
import { migrateVoices } from '../mcp/migrate-voices.js'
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
  assert.equal(current.allowDeepSeekTts, undefined)
  assert.equal(current.allowDeepSeekAsr, undefined)
  assert.equal(await fs.readFile(file, 'utf8'), invalid)
})

test('legacy blocked automatic cloud playback stays off after upgrading preferences', async t => {
  const store = { bootstrap: await temp(t) }
  const file = path.join(store.bootstrap, 'voice-profile.json')
  await fs.writeFile(file, JSON.stringify({ schemaVersion: 1, revision: 2, conversationEngine: 'follow',
    allowDeepSeekTts: false, reply: 'full', announce: true }))
  const profile = createVoiceProfile(store, () => ({ choice: 'official', selected: 'deepseek-tts', voice: 'tide' }))
  const after = await profile.get()
  assert.equal(after.reply, 'off')
  assert.equal(after.announce, false)
  assert.equal((await profile.update({ revision: 2, reply: 'brief' })).reply, 'brief')
  assert.equal((await profile.get()).reply, 'brief')
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /allowDeepSeek/)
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
  for (const patch of [{ conversationEngine: 'sensevoice' }, { provider: 'reference' }, { provider: 'v5turbo' }, { conversationEngine: '' }]) {
    await assert.rejects(restored.update({ revision: 10, ...patch }), { code: 'invalid-voice-profile' })
  }
})

test('a new DSH conversation takes its local output from setup once and preserves manual choices', async t => {
  const store = { bootstrap: await temp(t) }
  const home = await temp(t)
  const setup = (priority, features = ['conversation'], pin) => fs.writeFile(path.join(home, 'setup-preferences.json'),
    JSON.stringify({ version: 1, priority, features, modelRoot: path.join(home, 'models'), pinnedModels: { conversation: pin } }))
  const start = () => createVoiceProfile(store, undefined, home)
  await setup('light', ['tts'])
  assert.equal((await start().get()).provider, 'v5turbo')
  await setup('light')
  const profile = start()
  const initial = await profile.get()
  assert.deepEqual([initial.inputEngine, initial.provider, initial.voiceId, initial.speed], ['sensevoice', 'piper', 'piper', 1])
  await setup('quality')
  assert.equal((await profile.get()).provider, 'piper')
  assert.equal((await start().get()).provider, 'v5turbo')
  await setup('quality', ['conversation'], 'deepseek')
  assert.equal((await start().get()).provider, 'v5turbo')
  await setup('light', ['conversation'], 'v5turbo')
  assert.equal((await start().get()).provider, 'v5turbo')
  assert.deepEqual(await fs.readdir(store.bootstrap), [])
  await profile.update({ revision: 0, conversationEngine: 'piper', speed: 1.1 })
  assert.equal((await start().get()).provider, 'piper')
})

test('Piper conversation speed stays independent of both V5 voices across engine changes', async t => {
  const store = { bootstrap: await temp(t) }
  const profile = createVoiceProfile(store, () => ({ choice: 'v5turbo' }))
  await profile.update({ revision: 0, voiceId: 'chat', speed: 0.9, turboVoiceId: 'read', turboSpeed: 1.25 })
  const values = item => [item.provider, item.voiceId, item.speed, item.modelId]
  assert.deepEqual(values(await profile.update({ revision: 1, conversationEngine: 'piper' })), ['piper', 'piper', 1, ''])
  for (const patch of [{ speed: 3 }, { voiceId: 'chat' }, { modelId: 'other' }]) {
    await assert.rejects(profile.update({ revision: 2, ...patch }), { code: 'invalid-voice-profile' })
  }
  await profile.update({ revision: 2, voiceId: 'piper', speed: 1.5 })
  assert.deepEqual(values(await profile.update({ revision: 3, conversationEngine: 'follow' })), ['v5turbo', 'read', 1.25, ''])
  assert.deepEqual(values(await profile.update({ revision: 4, conversationEngine: 'v5turbo' })), ['v5turbo', 'chat', 0.9, ''])
  const restored = createVoiceProfile(store)
  assert.deepEqual(values(await restored.update({ revision: 5, conversationEngine: 'piper' })), ['piper', 'piper', 1.5, ''])
})

test('custom voices retain independent reading and conversation presets across restarts and removal', async t => {
  let available = true
  const store = { bootstrap: await temp(t), registry: { get: (id, kind) => available && id === 'user-local' && kind === 'tts' } }
  const profile = () => createVoiceProfile(store, () => ({ choice: 'user-local' }))
  const values = current => [current.provider, current.voiceId, current.speed, current.modelId]
  const pick = { conversationEngine: 'user-local', voiceId: 'chat', modelId: 'A', speed: 0.9 }
  const readingPresets = { 'user-local': { voiceId: 'read', modelId: 'B', speed: 1.1 } }
  const change = (revision, patch) => profile().update({ revision, ...patch })
  assert.deepEqual(values(await change(0, { ...pick, readingPresets })), ['user-local', 'chat', 0.9, 'A'])
  assert.deepEqual(values(await change(1, { conversationEngine: 'follow' })), ['user-local', 'read', 1.1, 'B'])
  assert.deepEqual(values(await change(2, { readingPresets: { 'user-local': { speed: 1.5 } } })), ['user-local', 'read', 1.5, 'B'])
  for (const readingPresets of [null, [], { deepseek: {} }, { 'user-local': { speed: -1 } },
    { 'user-local': { voiceId: '../abc' } }, { 'user-local': { port: 99 } }]) {
    await assert.rejects(change(3, { readingPresets }), { code: 'invalid-voice-profile' })
  }
  await change(3, { conversationEngine: 'indextts', voiceId: 'reference', speed: 1.1 })
  assert.deepEqual(values(await change(4, { conversationEngine: 'user-local' })), ['user-local', 'chat', 0.9, 'A'])
  available = false
  assert.deepEqual(values(await profile().get()), ['user-local', 'chat', 0.9, 'A'])
  await assert.rejects(change(5, pick), { code: 'model-unavailable' })
  assert.equal((await change(5, { conversationEngine: 'piper' })).provider, 'piper')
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
  assert.equal(following.allowDeepSeekTts, undefined)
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

test('native providers follow the live local catalog, including named models, and never cross kinds', async t => {
  const rows = {
    tts: [
      { id: 'user-narrator', name: 'Narrator', uses: ['read', 'conversation', 'create'] },
      { id: 'configured', remote: true, uses: ['create', 'read'] },
      { id: 'user-batch', uses: ['create'] },
    ],
    asr: [{ id: 'user-listener', name: 'Listener', runtime: 'qwen3-asr', uses: ['dictate', 'listen', 'transcribe'] }],
  }
  const calls = []
  const overrides = {
    catalog: kind => rows[kind],
    async check(id, kind) { assert.ok(rows[kind].some(r => r.id === id)) },
    async *speak(text, signal, id) { calls.push(id); yield Buffer.alloc(2) },
  }
  const { controller, change, input, output, file } = await fixture(t, null, overrides)
  for (const [channel, engine] of [['output', 'user-listener'], ['input', 'user-narrator'], ['output', 'configured'], ['output', 'user-batch']]) {
    await assert.rejects(change(channel, engine, 0), { code: 'native-selection' })
  }
  await change('input', 'user-listener', 0)
  await change('output', 'user-narrator', 1)
  assert.deepEqual(input.providers.get('realvoice-user-listener').info.languages, ['auto'])
  const voice = output.providers.get('realvoice-user-narrator')
  assert.equal(voice.info.name, 'RealVoice · Narrator')
  await voice.synthesize({ text: 'demo' }, new AbortController().signal).next()
  assert.deepEqual(calls, ['user-narrator'])
  rows.tts = []
  assert.match((await controller.snapshot()).output.message, /已移除/)
  await controller.dispose()
  const restored = await fixture(t, file, overrides)
  const state = await restored.controller.snapshot()
  assert.equal(state.input.selected, 'realvoice-user-listener')
  assert.equal(state.output.selected, 'realvoice-user-narrator')
  assert.match(state.output.message, /已移除/)
  assert.equal((await restored.change('output', 'official', 2)).output.selected, 'deepseek-tts')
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
  assert.deepEqual(calls, [{ provider: 'v5turbo', text: '测试', voiceId: 'two', speed: 1.5, localOnly: true }])
  await assert.rejects(restored.update({ revision: 6, provider: 'system' }), { code: 'invalid-voice-profile' })
  const changed = await restored.update({ revision: 6, turboVoiceId: 'removed' })
  assert.deepEqual([changed.voiceId, changed.speed], ['chat', 0.9])
  await assert.rejects(native.check('v5turbo'), { code: 'turbo-voice' })
})

test('native readers use independent presets and adapt WAV to mono PCM16 at 48 kHz', async () => {
  const readingPresets = { 'user-voice': { voiceId: 'A', speed: 1.25, modelId: 'en' } }
  const profile = { async get() { return { readingPresets, voiceId: 'chat', speed: 0.8 } } }
  const calls = []
  const stereo = pcmToWav(Int16Array.of(0, 0, 2000, 1000, 4000, 2000), 24000)
  stereo.writeUInt16LE(2, 22)
  stereo.writeUInt32LE(24000 * 4, 28)
  stereo.writeUInt16LE(4, 32)
  let audio = stereo
  const tts = {
    async voices() { return { engine: { available: true, models: ['en'] }, presets: [{ id: 'A' }] } },
    async speak(session, request) { calls.push(request); return { audio } },
  }
  const native = createNativeEngines({ store: {}, profile, tts })
  const cancel = new AbortController()
  const speak = (engine = 'user-voice') => native.speak('Hello', cancel.signal, engine)
  await native.check('user-voice', 'tts')
  const pcm = Buffer.concat(await Array.fromAsync(speak()))
  assert.deepEqual(Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2)), [0, 750, 1500, 2250, 3000, 3000])
  assert.deepEqual(calls[0], { provider: 'user-voice', text: 'Hello', localOnly: true, ...readingPresets['user-voice'] })
  readingPresets['user-voice'].modelId = 'removed'
  await assert.rejects(native.check('user-voice', 'tts'), { code: 'tts-bad-model' })
  audio = pcmToWav(Int16Array.of(1, -2, 3, -4), 48000)
  assert.deepEqual(Buffer.concat(await Array.fromAsync(speak('system'))), audio.subarray(44))
  audio = audio.subarray(0, audio.length - 2)
  await assert.rejects(speak('system').next(), { code: 'invalid-line' })
  audio = pcmToWav(new Int16Array(22050).fill(1000), 22050)
  const reader = speak('piper')
  const first = await reader.next()
  assert.equal(first.value.length, 9600)
  assert.equal(first.value.readInt16LE(0), 1000)
  assert.equal(calls.at(-1).speed, 1)
  cancel.abort()
  await assert.rejects(reader.next(), { name: 'AbortError' })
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
  const root = path.join(await temp(t), 'audio-workbench')
  const recordingId = randomUUID(), folder = recordingDir(root, recordingId)
  await fs.mkdir(folder, { recursive: true })
  const pcm = Int16Array.from({ length: 80000 }, (_, i) => Math.sin(i * 0.07) * 5000)
  await fs.writeFile(path.join(folder, 'audio.wav'), pcmToWav(pcm))
  await fs.writeFile(path.join(folder, 'recording.json'), JSON.stringify({ id: recordingId, durationMs: 5000 }))
  const refs = createReferenceVoices({ bootstrap: root })
  t.after(() => refs.dispose())
  const input = { recordingId, startMs: 0, endMs: 4500, ...(engine && { engine }), prompt: '示例', name: '本地', language: 'zh' }
  const { id } = await refs.add(root, input)
  return { root, refs, id, input }
}

test('new samples support both compatible engines immediately and respect stops after restart', async t => {
  const { root, refs, id, input } = await referenceFixture(t, null)
  const file = path.join(root, 'references', id, 'reference.json')
  const original = await refs.sample(id)
  const record = JSON.parse(await fs.readFile(file))
  assert.equal(record.version, 2)
  assert.ok(!('engine' in record) && !('enabled' in record))
  assert.deepEqual(record.enabledEngines.slice().sort(), ['indextts', 'v5turbo'])
  assert.ok(!('authorizedAt' in record))
  const first = await refs.pinIndex(id, id)
  first.release()
  const calls = []
  const render = async ({ text, speed }, voice) => {
    calls.push({ text, speed, ...voice })
    return Buffer.alloc(32)
  }
  const preview = engine => refs.preview({ id, engine }, signalForTest(), { v5turbo: render, indextts: render })
  for (const engine of [undefined, 'configured', 'system', 'piper', '__proto__']) {
    await assert.rejects(preview(engine), { code: 'reference-engine' })
  }
  const a = await preview('v5turbo')
  const b = await preview('indextts')
  assert.ok(!('proof' in a || 'proof' in b))
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], calls[1])
  assert.equal(calls[0].speed, 1)
  assert.notEqual(calls[0].text, input.prompt)
  await refs.change({ id, engine: 'indextts', action: 'disable' })
  await assert.rejects(refs.pinIndex(id, id), { code: 'reference-disabled' })
  await refs.change({ action: 'enable', id, engine: 'indextts' })
  const restored = createReferenceVoices({ bootstrap: root })
  t.after(() => restored.dispose())
  const [voice] = await restored.list()
  assert.deepEqual(voice.enabledEngines.sort(), ['indextts', 'v5turbo'])
  assert.equal(voice.id, id)
  assert.ok(!('prompt' in voice) && !('digest' in voice) && !('recordingId' in voice))
  assert.deepEqual(await restored.sample(id), original)
  assert.deepEqual((await fs.readdir(path.dirname(file))).sort(), ['reference.json', 'sample.wav'])
  const { turbo } = pipeEngine(t, root, restored)
  assert.ok((await turbo.status()).voices.some(row => row.id === id))
  const live = await restored.pinIndex(id, id)
  assert.equal(live.voice.reference, calls[0].reference)
  await restored.change({ id, engine: 'v5turbo', action: 'disable' })
  assert.equal(live.signal.aborted, false)
  assert.ok(!(await turbo.status()).voices.some(row => row.id === id))
  live.release()
  await assert.rejects(restored.pinTurbo(id, id), { code: 'reference-disabled' })
  const index = await restored.pinIndex(id, id)
  await restored.change({ id, action: 'remove' })
  assert.equal(index.signal.aborted, true)
  index.release()
  await assert.rejects(restored.sample(id), { code: 'missing-reference' })
})

test('legacy references can be previewed on another engine and switched without proof', async t => {
  const { root, refs, id } = await referenceFixture(t)
  const file = path.join(root, 'references', id, 'reference.json')
  const audio = await refs.sample(id)
  const record = JSON.parse(await fs.readFile(file))
  await fs.writeFile(file, JSON.stringify({ ...record, authorizedAt: record.createdAt }))
  const before = await fs.readFile(file, 'utf8')
  assert.deepEqual((await refs.list())[0].enabledEngines, ['v5turbo'])
  const comparison = await refs.preview({ id, engine: 'indextts' }, signalForTest(), { indextts: async () => audio })
  assert.deepEqual(comparison.audio, audio)
  assert.equal(await fs.readFile(file, 'utf8'), before)
  await assert.rejects(refs.pinIndex(id, id), { code: 'missing-reference' })
  await refs.change({ id, action: 'enable', engine: 'indextts' })
  const saved = JSON.parse(await fs.readFile(file))
  assert.deepEqual(saved.enabledEngines, ['v5turbo', 'indextts'])
  assert.equal(saved.version, 2)
  assert.equal(saved.authorizedAt, JSON.parse(before).authorizedAt)
  assert.deepEqual(await refs.sample(id), audio)
  assert.equal((await refs.list()).length, 1)
  const home = await temp(t)
  assert.equal((await migrateVoices(home, { dshHome: path.dirname(root), apply: true })).migrated, 1)
  const copy = JSON.parse(await fs.readFile(path.join(home, 'references', id, 'reference.json')))
  assert.deepEqual(copy.enabledEngines, saved.enabledEngines)
  assert.ok(!('recordingId' in copy))
})

test('unsupported languages and malformed engine selections cannot reach a synthesis worker', async t => {
  const { root, refs, input } = await referenceFixture(t, null)
  for (const [language, engine] of [['yue', 'indextts'], ['ko', 'indextts'], ['es', 'v5turbo'], ['ar', 'v5turbo']]) {
    const { id } = await refs.add(root, { ...input, language, enabledEngines: [engine] })
    await assert.rejects(refs.preview({ id, engine }, signalForTest(), {}), { code: 'reference-engine' })
    await assert.rejects(refs.change({ id, engine, action: 'enable' }), { code: 'reference-engine' })
    const file = path.join(root, 'references', id, 'reference.json')
    const record = JSON.parse(await fs.readFile(file))
    assert.ok(record.enabledEngines.length > 0 && !record.enabledEngines.includes(engine))
    for (const bad of [[engine], ['configured'], ['v5turbo', 'v5turbo'], 'indextts', null]) {
      await fs.writeFile(file, JSON.stringify({ ...record, enabledEngines: bad }))
      await assert.rejects(refs.sample(id), { code: 'reference-changed' })
    }
  }
  assert.equal((await refs.list()).length, 1)
})

test('legacy single-engine references keep engine selection until explicitly switched', async t => {
  for (const engine of ['v5turbo', 'indextts']) {
    const { refs, id } = await referenceFixture(t, engine)
    const index = engine === 'indextts'
    const allow = index ? refs.pinIndex : refs.pinTurbo
    const other = index ? refs.pinTurbo : refs.pinIndex
    const direct = await allow(id, id)
    direct.release()
    const ok = async () => Buffer.alloc(32)
    const wrong = () => assert.fail('wrong engine called')
    await refs.preview({ id }, signalForTest(), { v5turbo: index ? wrong : ok, indextts: index ? ok : wrong })
    await assert.rejects(other(id, id), { code: 'missing-reference' })
    const grant = await allow(id, id)
    assert.equal(grant.engine, engine)
    await refs.change({ action: 'disable', id })
    assert.equal(grant.signal.aborted, true)
    grant.release()
  }
})

test('disabling a V5 voice cancels pending audio and restoration needs no audition', async t => {
  const { refs, id } = await referenceFixture(t)
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const preview = refs.preview({ id }, signalForTest(), { v5turbo: async ({ signal, text }, { prompt, reference }) => {
    assert.notEqual(text, prompt)
    assert.equal(path.basename(path.dirname(reference)), id)
    started.resolve(signal)
    return finish.promise
  } })
  const signal = await started.promise
  await refs.change({ action: 'disable', id })
  assert.equal(signal.aborted, true)
  finish.resolve(Buffer.alloc(32))
  await assert.rejects(preview, { name: 'AbortError' })
  await assert.rejects(refs.pinTurbo(id, id), { code: 'reference-disabled' })
  await refs.change({ action: 'enable', id })
  assert.equal((await refs.list())[0].enabled, true)
})

test('V5 reference works directly, stays out of HTTP and stops when disabled', async t => {
  const { root, refs, id } = await referenceFixture(t)
  const { turbo, starts } = pipeEngine(t, root, refs)
  assert.equal((await refs.list())[0].engine, 'v5turbo')
  assert.equal((await turbo.status()).voices.length, 2)
  await refs.preview({ id }, signalForTest(), { v5turbo: turbo.preview })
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
  await assert.rejects(Array.fromAsync(active.stream({ text: 'test', voice: id, voiceVersion: id })))
})

function signalForTest() { return new AbortController().signal }

test('one explicit migration preserves the active voice for native streams and shared synthesis', async t => {
  const { refs, root, id } = await referenceFixture(t)
  const home = await temp(t)
  const shared = createReferenceVoices({ bootstrap: home })
  t.after(() => shared.dispose())
  const { turbo, starts } = pipeEngine(t, home, shared)
  const migrate = apply => migrateVoices(home, { dshHome: path.dirname(root), apply })
  await assert.rejects(migrateVoices(path.join(root, 'subfolder'), { dshHome: path.dirname(root), apply: true }),
    /DSH private home/)
  await refs.change({ action: 'disable', id })
  assert.equal((await migrate(true)).disabled, 1)
  await refs.change({ action: 'enable', id })
  const old = await fs.readFile(path.join(root, 'references', id, 'reference.json'))
  assert.equal((await migrate()).eligible, 1)
  assert.deepEqual(await shared.list(), [])
  const request = { text: 'test', voice: id, voiceVersion: id }
  const before = await turbo.status(refs)
  assert.ok(!before.voices.some(v => v.id === id))
  await assert.rejects(Array.fromAsync(before.stream(request)))

  assert.deepEqual(await migrate(true), { eligible: 1, migrated: 1, conflicts: 0, disabled: 0, failed: 0 })
  assert.deepEqual(await refs.list(), [])
  assert.deepEqual(await fs.readFile(path.join(root, 'reference-backups', id, 'reference.json')), old)
  const saved = JSON.parse(await fs.readFile(path.join(home, 'references', id, 'reference.json')))
  const { recordingId, ...authorized } = JSON.parse(old)
  assert.ok(recordingId)
  assert.deepEqual(saved, authorized)
  const active = await turbo.status()
  assert.equal(active.voices.find(v => v.id === id).name, saved.name)
  assert.ok((await Array.fromAsync(active.stream(request))).length)
  assert.equal(inspectWav(await active.render(request)).sampleRate, 48000)
  const written = once(starts[0].stdin, 'data')
  const stopped = assert.rejects(active.render({ ...request, text: 'hold' }), /停用/)
  await written
  await shared.change({ action: 'disable', id })
  await stopped
  assert.equal((await migrate(true)).eligible, 0)
  assert.ok(!(await turbo.status()).voices.some(v => v.id === id))
  await assert.rejects(active.render(request))
  await assert.rejects(Array.fromAsync(active.stream(request)))
})

test('migration rejects corrupted audio, preserves conflicts and can resume an interrupted copy', async t => {
  const { refs, root, id } = await referenceFixture(t, 'indextts')
  const home = await temp(t)
  const migrate = () => migrateVoices(home, { dshHome: path.dirname(root), apply: true })
  const dir = path.join(root, 'references', id)
  const file = path.join(dir, 'sample.wav')
  const sample = await refs.sample(id)
  await fs.writeFile(file, 'bad')
  assert.equal((await migrate()).failed, 1)
  assert.deepEqual(await fs.readdir(home), [])
  await fs.writeFile(file, sample)
  const { recordingId, ...record } = JSON.parse(await fs.readFile(path.join(dir, 'reference.json')))
  const target = path.join(home, 'references', id)
  const saved = path.join(target, 'reference.json')
  await fs.mkdir(target, { recursive: true })
  await fs.writeFile(path.join(target, 'sample.wav'), sample)
  await fs.writeFile(saved, JSON.stringify({ ...record, enabled: false }))
  assert.equal((await migrate()).conflicts, 1)
  assert.equal(JSON.parse(await fs.readFile(saved)).enabled, false)
  assert.equal((await refs.list())[0].enabled, true)
  await fs.writeFile(saved, JSON.stringify(record))
  assert.equal((await migrate()).migrated, 1)
  assert.deepEqual(await refs.list(), [])
})

test('V5 uses its own idle timeout after warmup and production, with on-demand reload and pinning', async t => {
  const root = await temp(t)
  const resources = createModelResources({}, () => ({ physicalMiB: 24000, commitMiB: null }))
  resources.retention = createRetention({ bootstrap: root })
  t.after(async () => { await resources.retention.dispose(); resources.dispose() })
  await resources.retention.save('v5turbo', 1)
  const { turbo, starts } = pipeEngine(t, root, null, {}, resources)
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  assert.equal(starts.length, 0)
  await turbo.prepare({ wait: true })
  t.mock.timers.tick(60000)
  assert.equal(turbo.state().phase, 'cold')
  const engine = await turbo.status()
  const request = { voice: 'demo', text: 'test' }
  await engine.render(request)
  t.mock.timers.tick(59999)
  await engine.render(request)
  t.mock.timers.tick(59999)
  assert.equal(turbo.state().phase, 'ready')
  assert.equal(starts.length, 2)
  await resources.retention.save('v5turbo', 0)
  t.mock.timers.tick(600000)
  assert.equal(turbo.state().phase, 'ready')
  assert.equal(turbo.release().phase, 'cold')
})
