import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { setImmediate as tick } from 'node:timers/promises'
import { classifySpeech } from '../host/voice-call.js'
import { parseCanonicalWav, pcmToWav } from '../host/speech.js'

const client = await readFile(new URL('../client/index.js', import.meta.url), 'utf8')
const shared = await readFile(new URL('../client/client.ui.js', import.meta.url), 'utf8')
const event = (type, data = {}) => ({ type, data: { turn: 1, ...data } })
const reply = (text, id = 'a1') => ({
  ...event('assistant/message', { message: { id, content: [
    { type: 'reasoning', text: 'private reasoning' }, { type: 'tool-call', arguments: 'private input' },
    { type: 'text', text },
  ] } }), surfaceOp: 'append',
})
const delta = (text, type = 'text-delta') => event('assistant/live-chunk', { attemptId: 'one', chunk: { index: 0, type, text } })
const end = kind => event('turn/end', { reason: { kind } })
const start = event('turn/start')
const entry = e => ({ type: e.type === 'assistant/live-chunk' ? 'transient' : 'event', event: e })

// Drive the registered composer slots and inspect their shared session controller.
async function mount(t, preferences = {}, custom = {}) {
  const spoken = [], submitted = [], audio = [], listens = [], cancellations = [], started = []
  const tracks = [], slots = new Map(), effects = [], observers = new Set(), listeners = new Map()
  let windowState = { revision: 0, entries: [], change: { kind: 'replace', entries: [] } }
  let exported, mountEffects = false, processor
  const React = {
    createElement(type, props, ...children) { return { type, props: { ...props, children } } },
    useState(fn) { return [typeof fn === 'function' ? fn() : fn, () => {}] },
    useEffect(fn) { if (mountEffects) effects.push(fn()) },
    useRef(initial) { return { current: initial } },
    useCallback(fn) { return fn }, useMemo(fn) { return fn() },
  }
  const document = {
    hidden: false,
    addEventListener(name, cb) { listeners.set(name, cb) },
    removeEventListener(name) { listeners.delete(name) },
  }
  let ui, chunk
  const window = { document, confirm: custom.confirm, __ModuleLoader__: { load(def) {
    if (def.chunk) { chunk = def.factory(); return }
    const require = () => React
    require.async = async name => {
      assert.equal(name, './client.ui.js')
      return { create: args => (ui = chunk.create(args)) }
    }
    exported = def.factory(require)
  } } }
  class AudioContext {
    constructor(options) { this.currentTime = 0; this.sampleRate = options?.sampleRate || 48000; this.state = 'running' }
    async resume() { this.state = 'running' }
    async suspend() { this.state = 'suspended' }
    async close() { this.state = 'closed' }
    createBufferSource() {
      return {
        connect() {}, disconnect() {}, playbackRate: {}, start(time) { started.push({ time, source: this }) },
        stop() { this.stopped = true },
      }
    }
    createBuffer(_, count, rate) {
      const values = new Float32Array(count)
      audio.push(values)
      return { duration: count / rate, getChannelData() { return values } }
    }
    async decodeAudioData(data) { custom.onDecode?.(data); return { duration: 0.25 } }
    createMediaStreamSource() { return { connect() {}, disconnect() {} } }
    createGain() { return { gain: {}, connect() {} } }
    createScriptProcessor() {
      processor = { connect() {}, disconnect() {}, onaudioprocess: null }
      return processor
    }
  }
  const navigator = { mediaDevices: {
    async getUserMedia() {
      await custom.micPermission?.()
      const track = { stop() { this.stopped = true }, addEventListener() {} }
      tracks.push(track)
      return { getTracks: () => [track], getAudioTracks: () => [track] }
    },
  } }
  const source = { getSnapshot: () => windowState, subscribe(fn) { observers.add(fn); return () => observers.delete(fn) } }
  const snapshot = { running: false, openState: 'open', pendingSubmissions: [] }
  const inbox = { 'next-turn': [], 'next-step': [] }
  const handles = [], requests = []
  let connected = true, disconnected
  const generation = { getSnapshot: () => connected || undefined, subscribe(fn) { disconnected = fn; return () => { disconnected = null } } }
  const session = {
    getSnapshot: () => snapshot,
    projections: { faceOf: () => ({ getSnapshot: () => inbox }) },
    beginSubmission(input) {
      const handle = { ...input, requestId: randomUUID(), abandon() { this.abandoned = true } }
      handles.push(handle)
      return handle
    },
    async prompt(content, mode, signal, requestId) {
      assert.equal(signal.aborted, false)
      assert.equal(requestId, handles.at(-1).requestId)
      assert.equal(content[0].text, handles.at(-1).text)
      assert.equal(mode, handles.at(-1).mode)
      assert.equal(handles.at(-1).attachments.length, 0)
      submitted.push({ text: content[0].text, mode })
      return custom.prompt?.(handles.at(-1), signal) ?? { ok: true }
    },
    ...custom.session,
  }
  // The root plugin can only use optional services through ctx.get().
  const sessions = { binding: id => id === 'demo' ? { eventSource: source, session } : undefined }
  const ctx = {
    get: name => name === 'sessions' ? sessions : name === 'connection' && { generation },
    inject(_services, mount) { mount(ctx) },
    effect(fn) { effects.push(fn()) },
    sidebarRightTabs: { register() {} }, uiConversation: { events: { register() {} } },
    slots: {
      inject(_name, fn) { const result = fn(); if (result?.next) Array.from(result) },
      register({ name }, fn) { slots.set(name, fn) },
    },
  }
  const settings = { revision: 1, provider: 'system', voiceId: '', speed: 1, inputEngine: 'sensevoice', interrupt: true, reply: 'full', ...preferences }
  const fetch = async (url, init = {}) => {
    const target = new URL(url, 'http://localhost')
    const preview = target.pathname.endsWith('/say') && JSON.parse(init.body).preview
    const permission = custom.previewConsent && target.pathname.endsWith('/profile') && init.method === 'POST'
    assert.equal(target.searchParams.get('sessionId'), preview || permission ? null : 'demo')
    switch (target.pathname.split('/').pop()) {
      case 'profile': {
        custom.onProfile?.(settings)
        if (init.method === 'POST') {
          const patch = JSON.parse(init.body)
          assert.equal(patch.revision, settings.revision)
          custom.onSave?.(patch)
          Object.assign(settings, patch, { revision: settings.revision + 1 })
        }
        return Response.json({ settings, local: custom.local?.() || { available: true, phase: 'ready' },
          cloud: custom.cloud || { asr: { available: true }, tts: { available: true } } })
      }
      case 'local': return Response.json(custom.local())
      case 'check-input': return custom.checkInput?.() || Response.json({ ok: true })
      case 'prepare':
        await custom.prepare(JSON.parse(init.body))
        return Response.json({ ok: true })
      case 'tts': return Response.json(custom.tts?.(target.searchParams.get('provider')) ||
        { engine: { available: true }, voices: [{ id: 'local' }] })
      case 'call': {
        const value = JSON.parse(init.body)
        requests.push(value)
        if (value.action === 'route') {
          const intent = classifySpeech(value.text)
          const result = await custom.route?.(value)
          return Response.json(result || (intent.kind === 'stop' && !settings.voiceStop ? { kind: 'disabled' } : intent))
        }
        return Response.json({ ok: true })
      }
      case 'listen':
        listens.push(parseCanonicalWav(Buffer.from(await init.body.arrayBuffer())))
        return custom.listen?.(init) || Response.json({ text: '测试语音' })
      case 'say':
        spoken.push(JSON.parse(init.body))
        return custom.say?.(init) || new Response(new Uint8Array(24), { headers: { 'content-type': 'audio/wav' } })
      case 'cancel': cancellations.push(JSON.parse(init.body).requestId); return Response.json({ ok: true })
      default: throw new Error('unexpected call')
    }
  }
  runInNewContext(shared + '\n' + client, {
    window, document, navigator, fetch, URL, URLSearchParams, crypto: { randomUUID }, AudioContext,
    AbortController, Blob, setTimeout, clearTimeout,
  })
  await exported.apply(ctx)
  for (const name of ['input.activity', 'chat.assistant-actions']) {
    assert.equal(slots.has('conversation.' + name), false, 'must not duplicate the native voice controls')
  }
  const voice = ui.voiceRuntime.for('demo')
  if (!custom.composerOnly) {
    effects.push(voice.attachPanel())
    voice.useNativeOutput(false)
    void voice.profile().catch(() => {})
  }
  const slot = name => {
    const node = slots.get('conversation.input.' + name)({ sessionId: 'demo' })
    return node.type(node.props)
  }
  const button = () => slot('right').props
  const render = () => slot('dock')
  const cleanup = () => { for (const dispose of effects.splice(0).reverse()) dispose?.() }
  t.after(cleanup)
  const dispatch = change => {
    const entries = change.kind === 'settle-assistant' ? (change.entry ? [change.entry] : []) : change.entries
    windowState = { revision: windowState.revision + 1, entries: [...windowState.entries, ...entries], change }
    for (const row of entries) {
      if (row.event.type === 'turn/start') snapshot.running = true
      if (row.event.type === 'turn/end') snapshot.running = false
    }
    observers.forEach(fn => fn())
  }
  const buttons = (node, title) => {
    if (!node?.props) return
    if (node.type === 'button' && node.props.children[0] === title) return node.props
    if (typeof node.type === 'function') return buttons(node.type(node.props), title)
    return node.props.children.map(child => buttons(child, title)).find(Boolean)
  }
  const click = label => {
    if (button()['aria-label'] === label) return button().onClick()
    const dock = buttons(render(), label)
    if (dock) return dock.onClick()
    return buttons(ui.VoiceControls({ voice, state: voice.get() }), label).onClick()
  }
  const microphone = async () => {
    await click('语音对话')
    return (value, count) => {
      for (let n = 0; n < count; n++) {
        processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(1024).fill(value) } })
      }
    }
  }
  await tick()
  return {
    spoken, audio, started, tracks, submitted, listens, cancellations, voice, render, button, click, cleanup, microphone,
    snapshot, inbox, requests, handles, disconnect() { connected = false; disconnected?.() },
    observers, mountButton() {
      const count = effects.length
      mountEffects = true
      button()
      mountEffects = false
      return () => { for (const dispose of effects.splice(count).reverse()) dispose?.() }
    },
    escape() { listeners.get('keydown')?.({ key: 'Escape' }) },
    append: (...events) => dispatch({ kind: 'append', entries: events.map(entry) }),
    retire: attemptId => dispatch({ kind: 'settle-assistant', attemptId }),
    settle: (item, attemptId = 'one') => dispatch({ kind: 'settle-assistant', attemptId, entry: entry(item) }),
    hydrate: (...events) => dispatch({ kind: 'replace', entries: events.map(entry) }),
    hide() { document.hidden = true; listeners.get('visibilitychange')() },
  }
}

test('the composer starts and ends a conversation without opening settings or narrating idle chat', async t => {
  let reads = 0
  const f = await mount(t, {}, { composerOnly: true, onProfile: () => reads++ })
  assert.equal(f.button()['aria-pressed'], false)
  assert.match(f.button().title, /停顿后自动发送/)
  assert.equal(f.render(), null)
  assert.equal(reads, 0)
  assert.equal(f.observers.size, 0)
  assert.equal(f.tracks.length, 0)
  await f.click('语音对话')
  assert.equal(f.tracks.length, 1)
  assert.equal(f.button()['aria-pressed'], true)
  assert.match(JSON.stringify(f.render()), /聆听中.*停顿后自动发送/)
  const closePanel = f.voice.attachPanel()
  f.voice.useNativeOutput(true)
  assert.equal(f.observers.size, 1)
  closePanel()
  assert.equal(f.observers.size, 1)
  assert.ok(!f.tracks[0].stopped)
  f.append(start, reply('对话回复。'), end('completed'))
  await tick()
  assert.deepEqual(f.spoken.map(x => x.text), ['对话回复。'])
  await f.click('结束语音对话')
  assert.ok(f.tracks[0].stopped)
  assert.equal(f.observers.size, 0)
  assert.equal(f.render(), null)
  f.append(start, reply('普通文字消息。'), end('completed'))
  await tick()
  assert.equal(f.spoken.length, 1)
})

test('Escape and composer unmount both release capture while settings stay open', async t => {
  const f = await mount(t)
  for (const escape of [true, false]) {
    await f.click('语音对话')
    const unmount = f.mountButton()
    if (escape) f.escape()
    else unmount()
    assert.ok(f.tracks.at(-1).stopped)
    assert.equal(f.render(), null)
    assert.equal(f.submitted.length, 0)
    if (escape) unmount()
  }
})

test('a cold history tab waits for its session, ignores loaded history, then speaks new replies', async t => {
  let phase = 'loading', callback, reads = 0
  const f = await mount(t, {}, {
    session: {
      getSnapshot: () => ({ openState: phase }),
      subscribe(fn) { callback = fn; return () => { callback = null } },
    },
    onProfile: () => { reads++ },
  })
  f.hydrate(start, reply('先前会话。'), end('completed'))
  assert.equal(reads, 0)
  phase = 'open'
  callback()
  await tick()
  assert.equal(callback, null)
  assert.equal(reads, 1)
  assert.equal(f.spoken.length, 0)
  f.append(start, reply('新的消息。'), end('completed'))
  await tick()
  assert.deepEqual(f.spoken.map(x => x.text), ['新的消息。'])
})

test('unloading a cold history tab releases its wait without requesting stale session data', async t => {
  let released = false, reads = 0
  const f = await mount(t, {}, {
    session: {
      getSnapshot: () => ({ openState: 'cold' }),
      subscribe() { return () => { released = true } },
    },
    onProfile: () => { reads++ },
  })
  f.cleanup()
  await tick()
  assert.equal(released, true)
  assert.equal(reads, 0)
})

test('only new visible text is spoken, once, before settlement', async t => {
  const f = await mount(t)
  f.hydrate(start, reply('历史记录。'))
  f.append(reply('恢复旧消息。'))
  assert.equal(f.spoken.length, 0)
  f.append(start, delta('私密内容。', 'reasoning-delta'), delta('工具参数。', 'tool-call-delta'), delta('今天我们'))
  assert.equal(f.spoken.length, 0)
  f.append(delta('来测试。'), delta('\n```js\nprivateCode();\n'))
  assert.equal(f.spoken[0].text, '今天我们来测试。')
  f.append(delta('```\n**已经完成**。'))
  f.settle(reply('今天我们来测试。\n```js\nprivateCode();\n```\n**已经完成**。'))
  f.append(end('completed'))
  await tick()
  assert.deepEqual(f.spoken.map(x => x.text), ['今天我们来测试。', '已经完成。'])
  assert.deepEqual(Object.keys(f.spoken[0]).sort(), ['revision', 'text'])
})

test('manual read works with automatic reading off and never exposes reasoning or links', async t => {
  const f = await mount(t, { reply: 'off' })
  f.append(start, reply('看看[文档](https://example.test/private)。\n`secret`'), end('completed'))
  assert.equal(f.spoken.length, 0)
  void f.voice.read('a1')
  await tick()
  assert.deepEqual(f.spoken.map(x => x.text), ['看看文档。'])
  f.click('暂停')
  f.click('继续播放')
  f.click('停止朗读')
  assert.ok(f.started[0].source.stopped)
})

test('a stop mutes trailing deltas, settlement and announcements until the next turn', async t => {
  const f = await mount(t, { announce: true })
  f.append(start, delta('第一句。'))
  await tick()
  f.click('停止朗读')
  f.append(delta('第二句。'), reply('第一句。第二句。'), event('tool/call'), end('completed'))
  f.append(start, reply('新回合。'), end('completed'))
  await tick()
  assert.deepEqual(f.spoken.map(x => x.text), ['第一句。', '新回合。'])
})

test('brief reading waits for completion and understands DSH structured turn outcomes', async t => {
  const f = await mount(t, { reply: 'brief', announce: true })
  for (const kind of ['interrupted', 'aborted', 'forked']) f.append(start, event('tool/call'), reply('未完成。'), end(kind))
  assert.equal(f.spoken.length, 0)
  f.append(start, reply('先说结论。这里是细节。最后复核。'))
  assert.equal(f.spoken.length, 0)
  f.append(end('completed'))
  assert.equal(f.spoken[0].text, '先说结论。 最后复核。')
  f.append(start, reply('草稿。'), end('error'))
  await tick()
  assert.match(f.spoken.at(-1).text, /没能完成/)
  f.append(start, event('tool/call'), end('blocked'))
  await tick()
  assert.match(f.spoken.at(-1).text, /受阻/)
  f.append(start, event('tool/call'), end('completed'))
  await tick()
  assert.match(f.spoken.at(-1).text, /任务已结束/)
})

test('V5 preview applies the selected speed in synthesis only', async t => {
  const f = await mount(t, { provider: 'system', speed: 0.9 }, {
    say: () => new Response(new Uint8Array(9600), { headers: { 'content-type': 'audio/pcm', 'x-sample-rate': '48000' } }),
  })
  f.voice.preview('试听', { revision: 1, provider: 'v5turbo', voiceId: 'local', speed: 1.25 }, 'read')
  await tick()
  assert.equal(f.voice.get().previewSource, 'read')
  assert.equal(f.spoken[0].preview, true)
  assert.equal('previewSource' in f.spoken[0], false)
  assert.equal(f.spoken[0].provider, 'v5turbo')
  assert.equal(f.spoken[0].speed, 1.25)
  assert.equal(f.started[0].source.playbackRate.value, 1)
  f.voice.stop()
  assert.equal(f.voice.get().previewSource, '')
})

test('Piper preview and live replies play complete host WAVs at 1× without changing native reading', async t => {
  const decoded = [], catalogs = []
  const wav = pcmToWav(new Int16Array(4000).fill(100))
  const f = await mount(t, { provider: 'piper', conversationEngine: 'piper', voiceId: 'piper', modelId: '', speed: 1.5,
    inputEngine: 'zipformer', turboVoiceId: 'reference', turboSpeed: 0.9, reply: 'off' }, {
    local: () => ({ available: false }),
    tts(provider) {
      catalogs.push(provider)
      return { engine: { available: true }, voices: [{ id: 'piper' }] }
    },
    say: () => new Response(wav, { headers: { 'content-type': 'audio/wav' } }),
    onDecode: data => decoded.push(Buffer.from(data)),
  })
  f.voice.useNativeOutput(true)
  await f.voice.preview('试听', f.voice.get().profile.settings)
  await tick()
  assert.deepEqual(f.spoken[0], { preview: true, revision: 1, provider: 'piper', voiceId: 'piper', modelId: '', speed: 1.5, text: '试听' })
  f.voice.stop()
  await f.voice.listen()
  assert.deepEqual(catalogs, ['piper'])
  assert.equal(f.tracks.length, 1)
  f.append(start, reply('对话回复。'), end('completed'))
  await tick()
  assert.deepEqual(f.spoken[1], { revision: 1, text: '对话回复。' })
  assert.deepEqual(decoded, [wav, wav])
  assert.deepEqual(f.started.map(item => item.source.playbackRate.value), [1, 1])
  f.voice.leave()
  f.append(start, reply('恢复原生朗读。'), end('completed'))
  assert.equal(f.spoken.length, 2)
})

test('an unavailable Piper voice prevents microphone startup and does not fall back to V5', async t => {
  const f = await mount(t, { provider: 'piper', conversationEngine: 'piper', turboVoiceId: 'reference' }, {
    tts: () => ({ engine: { available: false, message: '缺少 Piper 模型' }, voices: [] }),
  })
  await f.voice.listen()
  assert.match(f.voice.get().error, /缺少 Piper 模型/)
  assert.equal(f.tracks.length, 0)
  assert.equal(f.spoken.length, 0)
})

test('following a custom reader keeps its voice, validates its model, and stops if the native model changes', async t => {
  let model = 'second'
  const f = await mount(t, { provider: 'user-reader', conversationEngine: 'follow', voiceId: 'a', speed: 1.5,
    inputEngine: 'user-asr', reply: 'off' }, {
    local: () => ({ available: false }),
    onProfile(settings) { settings.modelId = model },
    tts: provider => {
      assert.equal(provider, 'user-reader')
      return { engine: { available: true, models: ['first', 'second'] }, voices: [{ id: 'a' }] }
    },
    say: () => new Response(new Uint8Array(9600), { headers: { 'content-type': 'audio/pcm', 'x-sample-rate': '48000' } }),
  })
  await f.voice.listen()
  assert.equal(f.tracks.length, 1)
  f.append(start, reply('当前朗读。'), end('completed'))
  await tick()
  assert.deepEqual(f.spoken, [{ revision: 1, text: '当前朗读。', expectedProvider: 'user-reader', expectedVoice: 'a' }])
  assert.equal(f.started[0].source.playbackRate.value, 1)
  model = 'first'
  await f.voice.profile()
  assert.ok(f.tracks[0].stopped && f.started[0].source.stopped)
  model = 'missing'
  await f.voice.listen()
  assert.match(f.voice.get().error, /朗读模型已失效/)
  assert.equal(f.tracks.length, 1)
})

test('reading previews preserve the model and speed independently of the selected conversation engine', async t => {
  const f = await mount(t, { provider: 'deepseek', conversationEngine: 'deepseek', speed: 1.25 }, {
    cloud: { tts: { available: false, reason: '请登录 DSH' } },
  })
  const reading = { revision: 1, provider: 'user-reader', voiceId: 'default', modelId: 'reader-2', speed: 1.5 }
  await f.voice.preview('试听', reading, 'read')
  await tick()
  assert.deepEqual(f.spoken, [{ ...reading, text: '试听', preview: true, localOnly: true }])
  assert.equal(f.started[0].source.playbackRate.value, 1)
  f.voice.stop()
  await f.voice.preview('云端试听', f.voice.get().profile.settings)
  assert.match(f.voice.get().error, /请登录 DSH/)
  assert.equal(f.spoken.length, 1)
})

test('follow mode cannot implicitly send replies to a reader reconfigured as a remote service', async t => {
  const f = await mount(t, { provider: 'configured', conversationEngine: 'follow', reply: 'off' }, {
    tts: () => ({ engine: { available: true, remote: true }, voices: [{ id: 'voice' }] }),
  })
  await f.voice.listen()
  assert.match(f.voice.get().error, /无法沿用 DSH 朗读/)
  assert.equal(f.tracks.length, 0)
  assert.equal(f.spoken.length, 0)
  await f.voice.profile({ revision: 1, conversationEngine: 'configured' })
  await f.voice.listen()
  assert.equal(f.tracks.length, 1)
})

test('cloud preview and manual speech do not prompt or write profile revisions', async t => {
  const prompts = [], saved = []
  const f = await mount(t, { provider: 'deepseek', voiceId: 'local', reply: 'off' }, {
    previewConsent: true,
    confirm: msg => { prompts.push(msg); return prompts.length > 1 },
    onSave: patch => saved.push(patch),
  })
  f.append(start, reply('静默测试'), end('completed'))
  await tick()
  assert.equal(prompts.length, 0)
  assert.equal(f.spoken.length, 0)
  const preview = () => f.voice.preview('固定试听', f.voice.get().profile.settings)
  await preview()
  await tick()
  assert.equal(f.spoken[0].revision, 1)
  f.voice.stop()
  await f.voice.read('script:manual', '手动口播')
  assert.deepEqual(prompts, [])
  assert.deepEqual(saved, [])
  assert.equal(f.spoken[1].revision, 1)
})

test('a removed local recognizer stops a call before opening the microphone', async t => {
  const f = await mount(t, { inputEngine: 'user-removed' }, {
    checkInput: () => Response.json({ error: 'asr-unavailable', message: '本机识别引擎已移除' }, { status: 409 }),
  })
  await f.voice.listen()
  assert.match(f.voice.get().error, /识别引擎已移除/)
  assert.equal(f.tracks.length, 0)
})

test('starting a cloud conversation uses the selected engines without a permission prompt', async t => {
  const prompts = [], saved = []
  const f = await mount(t, { inputEngine: 'deepseek', provider: 'deepseek' }, {
    confirm: msg => { prompts.push(msg); return false },
    onSave: patch => saved.push(patch),
  })
  await f.voice.listen()
  assert.equal(f.tracks.length, 1)
  assert.deepEqual(prompts, [])
  assert.deepEqual(saved, [])
  f.voice.leave()
  await f.voice.listen()
  assert.equal(prompts.length, 0)
  assert.equal(f.tracks.length, 2)
})

test('a manual spoken reply does not prompt or send while DSH is unavailable', async t => {
  let prompts = 0
  const f = await mount(t, { provider: 'deepseek' }, {
    cloud: { tts: { available: false, reason: '请登录 DSH' } },
    confirm: () => { prompts++; return true },
  })
  await f.voice.read('script:one', '手动口播')
  assert.equal(prompts, 0)
  assert.equal(f.spoken.length, 0)
  assert.match(f.voice.get().error, /登录/)
})

test('split PCM frames are decoded at the declared sample rate and browser speed', async t => {
  const pcm = new Uint8Array([0, 128, 0, 0, 255, 127])
  const f = await mount(t, { provider: 'deepseek', speed: 1.5, allowDeepSeekTts: true }, {
    say: () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(pcm.slice(0, 3)); controller.enqueue(pcm.slice(3)); controller.close() },
    }), { headers: { 'content-type': 'audio/pcm', 'x-sample-rate': '24000' } }),
  })
  f.append(start, reply('测试。'), end('completed'))
  await tick()
  assert.deepEqual([...f.audio[0]], [-1, 0, 32767 / 32768])
  assert.equal(f.started[0].source.playbackRate.value, 1.5)
  assert.equal(f.started[0].source.buffer.duration, 3 / 24000)
})

test('speaking interrupts playback and steers a busy Agent with one identified transcript', async t => {
  const f = await mount(t, { reply: 'off', mergeSpeech: false })
  const feed = await f.microphone()
  f.append(start, delta('开始朗读。'))
  await tick()
  feed(0.09, 8)
  assert.equal(f.started[0].source.stopped, true)
  feed(0, 16)
  await tick()
  assert.equal(f.listens.length, 1)
  assert.ok(f.listens[0].length > 16000)
  assert.deepEqual(f.submitted, [{ text: '测试语音', mode: 'steer' }])
  f.append(delta('跳过剩余的回复。'), end('completed'))
  assert.equal(f.spoken.length, 1)
  f.hide()
  assert.ok(f.tracks[0].stopped)
  f.append(start, reply('隐藏窗口。'))
  assert.equal(f.spoken.length, 1)
})

test('only the spoken transcript controls the call, optional sound cues accompany a normal submission', async t => {
  const route = []
  const f = await mount(t, { mergeSpeech: false, liveSounds: true }, {
    listen: () => Response.json({ text: '继续', cues: ['音乐', '音乐'], warning: '仅供参考' }),
    route: value => { route.push(value.text) },
  })
  const feed = await f.microphone()
  feed(0.09, 8)
  feed(0, 16)
  await tick()
  assert.deepEqual(route, ['继续'])
  assert.equal(f.submitted[0].text, '继续\n【本机声音线索，仅供参考】音乐')
})

test('speaking between sentences mutes the interrupted step until fresh input', async t => {
  const f = await mount(t, { mergeSpeech: false })
  const feed = await f.microphone()
  f.append(start, delta('先听第一句。'))
  await tick()
  f.started[0].source.onended()
  feed(0.12, 6)
  f.append(delta('第二句。'), reply('先听第一句。第二句。'), end('completed'))
  feed(0, 15)
  await tick()
  assert.deepEqual(f.spoken.map(item => item.text), ['先听第一句。'])
  assert.equal(f.submitted.length, 1)
  f.append(start, reply('这是下一轮。'))
  await tick()
  assert.equal(f.spoken.at(-1).text, '这是下一轮。')
})

test('an obsolete synthesis model is reported before opening the microphone', async t => {
  const f = await mount(t, { modelId: 'retired' })
  await f.microphone()
  assert.equal(f.tracks.length, 0)
  assert.match(JSON.stringify(f.render()), /朗读模型已失效/)
})

test('a hidden session cancels the pending transcription and ignores its late response', async t => {
  let resolve
  const f = await mount(t, {}, { listen: () => new Promise(done => { resolve = done }) })
  const feed = await f.microphone()
  feed(0.08, 8)
  feed(0, 15)
  await tick()
  f.hide()
  assert.equal(f.cancellations.length, 1)
  resolve(Response.json({ text: '不应发送' }))
  await tick()
  assert.equal(f.submitted.length, 0)
  assert.equal(f.tracks[0].stopped, true)
})

test('on-device warmup requires a verified cache and a live microphone grant', async t => {
  const standby = () => ({ available: true, phase: 'standby' })
  const cold = [], denied = [], granted = []
  const ready = await mount(t, { reply: 'off' }, { prepare: input => cold.push(input) })
  await ready.microphone()
  assert.equal(cold.length, 0)
  const forbidden = await mount(t, { reply: 'off' }, {
    local: standby, prepare: input => denied.push(input),
    micPermission() { throw Object.assign(new Error(), { name: 'NotAllowedError' }) },
  })
  await forbidden.microphone()
  assert.deepEqual(denied, [])
  const f = await mount(t, { reply: 'off' }, { local: standby, prepare: input => granted.push(input) })
  assert.deepEqual(granted, [])
  await f.microphone()
  assert.equal(f.tracks.length, 1)
  assert.deepEqual(granted, [{ warmOnly: true }])
  assert.equal(f.listens.length, 0)
})

test('cold start shows download progress, waits for a second gesture and supports retry', async t => {
  let phase = 'unprepared', attempts = 0
  const f = await mount(t, {}, {
    local: () => ({ available: true, phase, ...(phase === 'downloading' ? { completedBytes: 5, totalBytes: 10 } : {}) }),
    prepare(input) { if (!input.warmOnly) phase = ++attempts === 1 ? 'failed' : 'downloading' },
  })
  await f.click('语音对话')
  assert.equal(attempts, 0)
  assert.match(JSON.stringify(f.render()), /首次使用可能需要下载/)
  await f.click('准备本地模型')
  assert.match(JSON.stringify(f.render()), /模型准备失败/)
  const pending = f.click('重试准备')
  await tick()
  assert.match(JSON.stringify(f.render()), /50%/)
  phase = 'standby'
  await pending
  assert.equal(f.tracks.length, 0)
  assert.equal(f.listens.length, 0)
  assert.equal(attempts, 2)
  await f.click('语音对话')
  assert.equal(f.tracks.length, 1)
  assert.equal(f.submitted.length, 0)
})

test('hiding the session while preparing cannot open a microphone later', async t => {
  const job = Promise.withResolvers()
  const f = await mount(t, {}, {
    local: () => ({ available: true, phase: 'unprepared' }),
    prepare: () => job.promise,
  })
  await f.click('语音对话')
  const pending = f.click('准备本地模型')
  f.hide()
  job.resolve()
  await pending
  assert.equal(f.tracks.length, 0)
  assert.equal(f.listens.length, 0)
  assert.equal(f.render(), null)
})

test('a late microphone grant after leaving releases the device and cannot submit audio', async t => {
  const permission = Promise.withResolvers()
  const requested = Promise.withResolvers()
  const f = await mount(t, {}, { micPermission() { requested.resolve(); return permission.promise } })
  const pending = f.microphone()
  await requested.promise
  f.hide()
  permission.resolve()
  await pending
  assert.equal(f.tracks.length, 1)
  assert.equal(f.tracks[0].stopped, true)
  assert.equal(f.listens.length, 0)
  assert.equal(f.submitted.length, 0)
})

test('refusing microphone permission does not start playback or submit a prompt', async t => {
  const f = await mount(t, { reply: 'off' }, {
    micPermission() { throw Object.assign(new Error('permission denied'), { name: 'NotAllowedError' }) },
  })
  await f.microphone()
  f.append(start, reply('只在点击后播放。'), end('completed'))
  assert.equal(f.tracks.length, 0)
  assert.equal(f.spoken.length, 0)
  assert.equal(f.submitted.length, 0)
  assert.match(JSON.stringify(f.render()), /麦克风权限未开启/)
})

test('with interruption disabled, loud playback does not create a microphone prompt', async t => {
  const f = await mount(t, { interrupt: false })
  const feed = await f.microphone()
  f.append(start, delta('继续播放。'))
  await tick()
  feed(0.12, 11)
  feed(0, 22)
  assert.equal(f.listens.length, 0)
  assert.ok(!f.started[0].source.stopped)
  f.cleanup()
  assert.ok(f.started[0].source.stopped)
  assert.ok(f.tracks[0].stopped)
})

function spokenToolResult(callId, text) {
  return { ...event('tool/result', { message: { source: { callId }, content: [
    { type: 'text', text: '口头答复已准备。\n' + JSON.stringify({ spokenReply: text }) },
  ] } }), surfaceOp: 'append' }
}

test('only the matched oral tool can speak its script and the written answer is not repeated', async t => {
  const f = await mount(t, { reply: 'brief', announce: true })
  const call = event('tool/call', { name: 'audio_workbench_say', callId: 'c1' })
  const script = spokenToolResult('c1', '请核对一个时间。')
  f.hydrate(start, call, script, end('completed'))
  f.append(start, call, spokenToolResult('other', '无关内容。'))
  assert.equal(f.spoken.length, 0)
  f.append(script, script, reply('完整书面报告。'), end('completed'))
  await tick()
  assert.deepEqual(f.spoken.map(x => x.text), ['请核对一个时间。'])
})

test('a script alone does not override an opt-out, including with task announcements enabled', async t => {
  const f = await mount(t, { reply: 'off', announce: true })
  f.append(start, event('tool/call', { name: 'audio_workbench_say', callId: 'c1' }),
    spokenToolResult('c1', '口头答复。'), end('completed'))
  await tick()
  assert.equal(f.spoken.length, 0)
})

const utter = feed => { feed(0.12, 6); feed(0, 8) }
const step = n => event('step/start', { step: n })
const admit = rpcId => ({ type: 'user/message', data: { source: { kind: 'user', rpcId } } })
const chunk = (step, attemptId, text) => event('assistant/live-chunk', { step, attemptId, chunk: { index: 0, type: 'text-delta', text } })

test('500/1200 share the last voiced sample, resuming speech resets the timer and pending ASR stays FIFO', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const slow = Promise.withResolvers()
  let n = 0
  const f = await mount(t, {}, { listen: () => ++n === 1 ? slow.promise : Response.json({ text: '第二段' }) })
  const feed = await f.microphone()
  feed(0.12, 6); feed(0, 7)
  await tick()
  assert.equal(n, 0)
  feed(0, 1)
  await tick()
  assert.equal(n, 1)
  t.mock.timers.tick(600)
  feed(0.12, 5)
  t.mock.timers.tick(500)
  feed(0, 8)
  await tick()
  assert.equal(n, 1)
  slow.resolve(Response.json({ text: '第一段' }))
  await tick()
  assert.equal(n, 2)
  t.mock.timers.tick(687)
  await tick()
  assert.equal(f.handles.length, 0)
  t.mock.timers.tick(1)
  await tick()
  assert.deepEqual(f.submitted, [{ text: '第一段第二段', mode: 'queue' }])
  assert.equal(f.requests.filter(r => r.action === 'route').length, 1)
  assert.equal(f.handles.length, 1)
})

test('ASR continues through pending prompt, onAccept releases once, a late rejection does not resend', async t => {
  const gate = Promise.withResolvers()
  const f = await mount(t, { mergeSpeech: false }, { prompt: () => gate.promise })
  const feed = await f.microphone()
  utter(feed)
  await tick()
  utter(feed)
  await tick()
  assert.equal(f.listens.length, 2)
  assert.equal(f.submitted.length, 1)
  f.handles[0].onAccept()
  await tick()
  assert.equal(f.submitted.length, 2)
  f.handles[1].onAccept()
  await tick()
  gate.resolve({ ok: false })
  await tick()
  assert.equal(f.submitted.length, 2)
  assert.equal(f.handles.some(h => h.abandoned), false)
})

test('a matching steering admission resumes the next step and stale attempts cannot replay', async t => {
  const f = await mount(t, { mergeSpeech: false })
  const feed = await f.microphone()
  f.append(start, step(1), chunk(1, 'old', '第一句。'))
  await tick()
  utter(feed)
  await tick()
  assert.equal(f.submitted[0].mode, 'steer')
  f.append(chunk(1, 'old', '过时的片段。'), step(2), admit('foreign'), chunk(2, 'ignore', '无关。'))
  f.append(admit(f.handles[0].requestId), chunk(2, 'new', '新回复。'), chunk(1, 'old', '迟到。'))
  const fresh = reply('新回复。')
  fresh.data.step = 2
  f.settle(fresh, 'new')
  f.append(fresh, chunk(2, 'new', '重复。'), end('completed'))
  await tick()
  assert.deepEqual(f.spoken.map(s => s.text), ['第一句。', '新回复。'])
  assert.ok(f.started[0].source.stopped)
})

test('smart queue and temporary mode use one native submission each, including promotion', async t => {
  const f = await mount(t, { mergeSpeech: false }, { listen: () => Response.json({ text: '做完后再补一段' }) })
  const feed = await f.microphone()
  f.append(start, step(1))
  utter(feed)
  await tick()
  assert.equal(f.submitted[0].mode, 'queue')
  f.append(step(2), admit(f.handles[0].requestId), chunk(2, 'b', '已提升。'))
  await tick()
  assert.equal(f.spoken[0].text, '已提升。')
  f.voice.chooseMode('steer')
  utter(feed)
  await tick()
  assert.equal(f.submitted[1].mode, 'steer')
  f.voice.chooseMode('queue')
  utter(feed)
  await tick()
  assert.equal(f.submitted[2].mode, 'queue')
  assert.equal(new Set(f.handles.map(h => h.requestId)).size, 3)
})

test('connection loss, overflow and ASR errors discard unsent batches and release the lease', async t => {
  for (const why of ['disconnect', 'overflow', 'error']) {
    const gate = Promise.withResolvers()
    const f = await mount(t, {}, { listen: () => gate.promise })
    const feed = await f.microphone()
    utter(feed)
    await tick()
    if (why === 'disconnect') f.disconnect()
    if (why === 'overflow') for (let i = 0; i < 9; i++) utter(feed)
    if (why === 'error') gate.reject(new Error('识别失败'))
    else gate.resolve(Response.json({ text: '迟到' }))
    await tick()
    assert.ok(f.tracks[0].stopped, why)
    assert.equal(f.requests.at(-1).action, 'close')
    assert.equal(f.requests.at(-1).requestId, f.requests[0].requestId)
    assert.equal(f.submitted.length, 0)
    assert.ok(f.voice.get().error)
  }
})

test('a failed identified prompt closes capture and never retries pending audio', async t => {
  const f = await mount(t, { mergeSpeech: false }, { prompt: () => ({ ok: false }) })
  const feed = await f.microphone()
  utter(feed); utter(feed)
  await tick()
  assert.equal(f.handles.length, 1)
  assert.equal(f.handles[0].abandoned, true)
  assert.ok(f.tracks[0].stopped)
})

test('a stop is pinned at voice onset and redirects once only after matching end and clean Inbox', async t => {
  for (const scenario of ['clear', 'pending', 'changed', 'hangup', 'missingInbox']) {
    const gate = Promise.withResolvers()
    const f = await mount(t, { mergeSpeech: false, voiceStop: true }, {
      listen: () => Response.json({ text: '停止当前任务，改为画图' }),
      route: () => gate.promise,
    })
    const feed = await f.microphone()
    f.append(start, step(1))
    utter(feed)
    await tick()
    assert.equal(f.requests.at(-1).turn, 1)
    assert.equal(f.submitted.length, 0)
    f.append(end('aborted'))
    if (scenario === 'pending') f.inbox['next-turn'].push({ id: 'keep' })
    if (scenario === 'missingInbox') delete f.inbox['next-step']
    if (scenario === 'changed') f.append(event('turn/start', { turn: 2 }))
    if (scenario === 'hangup') f.voice.leave()
    gate.resolve({ kind: 'stopped', redirect: '改为画图' })
    await tick()
    assert.deepEqual(f.submitted, scenario === 'clear' ? [{ text: '改为画图', mode: 'queue' }] : [])
    if (scenario === 'pending') assert.equal(f.inbox['next-turn'][0].id, 'keep')
  }
})

test('late recognition cannot target a different live turn', async t => {
  const gate = Promise.withResolvers()
  const f = await mount(t, { mergeSpeech: false, voiceStop: true }, {
    listen: () => gate.promise, route: () => ({ kind: 'stale' }),
  })
  const feed = await f.microphone()
  f.append(start)
  utter(feed)
  await tick()
  f.append(end('completed'), event('turn/start', { turn: 2 }))
  gate.resolve(Response.json({ text: '停止当前轮次' }))
  await tick()
  assert.equal(f.requests.at(-1).turn, null)
  assert.equal(f.handles.length, 0)
})


test('an idle retained Inbox cannot be woken by a fresh call', async t => {
  const f = await mount(t, { mergeSpeech: false })
  f.inbox['next-turn'].push({ id: 'owned-by-another-input' })
  const feed = await f.microphone()
  utter(feed)
  await tick()
  assert.equal(f.handles.length, 0)
  assert.match(f.voice.get().error, /待处理消息/)
  assert.ok(f.tracks[0].stopped)
})

test('a hot frame on the submission boundary defers a partial transcript and a blank segment blocks a stop', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let n = 0
  const f = await mount(t, { voiceStop: true }, { listen: () => Response.json({ text: n++ ? '' : '停止当前任务' }) })
  const feed = await f.microphone()
  f.append(start, step(1))
  utter(feed)
  await tick()
  t.mock.timers.tick(650)
  feed(0.2, 1)
  t.mock.timers.tick(40)
  await tick()
  assert.equal(f.requests.length, 1)
  utter(feed)
  await tick()
  t.mock.timers.tick(700)
  await tick()
  assert.equal(f.requests.filter(r => r.action === 'route').length, 0)
  assert.match(f.voice.get().feedback, /未听清/)
})

test('a hidden session abandons unresolved admission and ignores a late acceptance', async t => {
  const receipt = Promise.withResolvers()
  let signal
  const f = await mount(t, { mergeSpeech: false }, { prompt: (_, s) => { signal = s; return receipt.promise } })
  const feed = await f.microphone()
  utter(feed); utter(feed)
  await tick()
  f.hide()
  await tick()
  assert.ok(signal.aborted)
  assert.ok(f.handles[0].abandoned)
  f.handles[0].onAccept()
  receipt.resolve({ ok: true })
  await tick()
  assert.equal(f.handles.length, 1)
  assert.equal(f.render(), null)
})

test('an ongoing turn can be joined without reading history, then steered into a fresh brief reply', async t => {
  const f = await mount(t, { reply: 'brief', mergeSpeech: false }, { composerOnly: true })
  f.hydrate(start, step(1), delta('已经出现过。'))
  const feed = await f.microphone()
  utter(feed)
  await tick()
  assert.equal(f.requests.at(-1).turn, 1)
  assert.equal(f.submitted.at(-1).mode, 'steer')
  f.append(reply('已经出现过。'), step(2), admit(f.handles[0].requestId), reply('新要点。'), end('completed'))
  await tick()
  assert.deepEqual(f.spoken.map(x => x.text), ['新要点。'])
})

test('unrelated late settlement and canceled retry cannot replay a newer attempt', async t => {
  const f = await mount(t)
  f.append(start, step(1), chunk(1, 'first', '尚未完成'))
  f.settle(event('assistant/attempt', { step: 1 }), 'first')
  f.append(chunk(1, 'second', '重试成功。'))
  f.settle(reply('旧尝试。'), 'first')
  f.settle(reply('重试成功。'), 'second')
  f.append(end('completed'))
  await tick()
  assert.deepEqual(f.spoken.map(x => x.text), ['重试成功。'])
})


test('rc.3 retires live chunks after step/end without canceling an admitted answer still synthesizing', async t => {
  const slow = Promise.withResolvers()
  const f = await mount(t, {}, { say: () => slow.promise })
  f.append(start, step(1), chunk(1, 'published', '保留这一句。'))
  await tick()
  f.append(reply('保留这一句。'), event('step/end', { step: 1 }))
  f.retire('published')
  f.append(end('completed'))
  slow.resolve(new Response(new Uint8Array(24), { headers: { 'content-type': 'audio/wav' } }))
  await tick()
  assert.equal(f.cancellations.length, 0)
  assert.equal(f.spoken.length, 1)
  assert.equal(f.started.length, 1)
})

test('empty settlement before assistant/message still retires an abandoned attempt', async t => {
  const f = await mount(t)
  f.append(start, step(1), chunk(1, 'abandoned', '取消这一句。'))
  await tick()
  f.retire('abandoned')
  assert.ok(f.started[0].source.stopped)
  f.append(chunk(1, 'abandoned', '迟到。'), chunk(1, 'fresh', '新尝试。'))
  await tick()
  assert.deepEqual(f.spoken.map(s => s.text), ['取消这一句。', '新尝试。'])
})
