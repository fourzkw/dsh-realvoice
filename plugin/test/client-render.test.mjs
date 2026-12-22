import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { synthesisCatalog, recognitionCatalog } from '../host/engine-registry.js'

const registry = {
  tts: synthesisCatalog({ windows: true }),
  asr: recognitionCatalog({ configured: true, remote: false }),
}

const here = path.dirname(fileURLToPath(import.meta.url))
const source = await readFile(path.join(here, '..', 'client', 'index.js'), 'utf8')

function createReact(overrideState) {
  return {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children }
    },
    useCallback(fn) { return fn },
    useEffect() {},
    useMemo(fn) { return fn() },
    useRef(value) { return { current: value } },
    useState(value) {
      const initial = typeof value === 'function' ? value() : value
      return [overrideState(initial), () => {}]
    },
  }
}

async function loadPanel(overrideState = (initial) => initial, rootOnly = false, options = {}) {
  const storage = new Map()
  const windowObject = {
    sessionStorage: {
      getItem(key) { return storage.has(key) ? storage.get(key) : null },
      setItem(key, value) { storage.set(key, value) },
    },
    devicePixelRatio: 1, addEventListener() {}, removeEventListener() {},
  }
  const modules = new Map()
  let exported
  windowObject.__ModuleLoader__ = {
    load({ id, chunk, factory }) {
      assert.equal(id, 'dsh-realvoice')
      if (chunk) return modules.set(chunk, factory())
      const require = name => {
        if (name === 'react') return { ...createReact(overrideState), ...options.react }
        throw new Error(`unexpected require: ${name}`)
      }
      require.async = async spec => {
        assert.match(spec, /^\.\/client\.[a-z]+\.js$/)
        const name = spec.slice(2)
        if (!modules.has(name)) {
          options.download?.(name)
          const file = path.join(here, '..', 'client', name)
          vm.runInNewContext(await readFile(file, 'utf8'), sandbox, { filename: file })
        }
        return modules.get(name)
      }
      exported = factory(require)
    },
  }
  const sandbox = {
    window: windowObject,
    document: { addEventListener() {}, removeEventListener() {} },
    console,
    fetch: options.fetch || (async () => { throw new Error('fetch should not run during render') }),
    AbortController, AbortSignal,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    Date,
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Object,
    Array,
    Promise,
    Error,
    Map,
    Set,
  }
  vm.runInNewContext(source.replace("inject: ['slots',", "sections, loadSection, inject: ['slots',"), sandbox, { filename: 'client/index.js' })
  assert.ok(exported, 'client module is registered')
  let main, navigation, sidebar, tabTitle
  let Panel
  let turnArtifacts
  let artifactEvents
  const ctx = {
    inject(_services, mount) { if (!rootOnly) mount(ctx) },
    effect(fn) { return fn() },
    sidebarRightTabs: { register(definition) { sidebar = definition; return () => {} } },
    uiConversation: { events: { register(value) { artifactEvents = value } } },
    slots: {
      inject(name, callback) {
        const registration = callback()
        if (typeof registration?.next === 'function') [...registration]
      },
      register(spec, component) {
        if (spec.name === 'main') main = { spec, component }
        if (spec.name === 'sidebar.panellist') navigation = spec
        if (spec.name === 'sidebar.right.pane.tab') Panel = component
        if (spec.name === 'sidebar.right.pane.tab.title') tabTitle = { spec, component }
        if (spec.name === 'conversation.chat.turnTail') turnArtifacts = component
        return () => {}
      },
    },
  }
  if (rootOnly) {
    delete ctx.sidebarRightTabs
    delete ctx.uiConversation
  }
  exported.apply(ctx)
  if (options.preload !== false) await Promise.all(Object.keys(exported.sections).map(exported.loadSection))
  assert.equal(typeof Panel, rootOnly ? 'undefined' : 'function')
  return { Panel, main, navigation, sidebar, tabTitle, storage, turnArtifacts, artifactEvents, loadSection: exported.loadSection }
}

function renderTree(node, depth = 0) {
  assert.ok(depth < 40, 'component tree should terminate')
  if (node === null || node === undefined || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) renderTree(child, depth + 1)
    return
  }
  if (typeof node.type === 'function') {
    const props = { ...(node.props || {}) }
    if (node.children?.length) props.children = node.children.length === 1 ? node.children[0] : node.children
    renderTree(node.type(props), depth + 1)
    return
  }
  for (const child of node.children || []) renderTree(child, depth + 1)
}

function collectText(node, pieces = [], depth = 0) {
  assert.ok(depth < 40, 'component tree should terminate')
  if (node === null || node === undefined) return pieces
  if (typeof node === 'string' || typeof node === 'number') {
    pieces.push(String(node))
    return pieces
  }
  if (typeof node !== 'object') return pieces
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, pieces, depth + 1)
    return pieces
  }
  if (typeof node.type === 'function') {
    const props = { ...(node.props || {}) }
    if (node.children?.length) props.children = node.children.length === 1 ? node.children[0] : node.children
    collectText(node.type(props), pieces, depth + 1)
    return pieces
  }
  for (const child of node.children || []) collectText(child, pieces, depth + 1)
  return pieces
}

function findComponent(node, name, found = [], depth = 0) {
  if (node === null || node === undefined || typeof node !== 'object' || depth > 40) return found
  if (Array.isArray(node)) {
    for (const child of node) findComponent(child, name, found, depth + 1)
    return found
  }
  if (node.type === name) found.push(node)
  if (typeof node.type === 'function') {
    if (node.type.name === name) found.push(node)
    const props = { ...(node.props || {}) }
    if (node.children?.length) props.children = node.children.length === 1 ? node.children[0] : node.children
    findComponent(node.type(props), name, found, depth + 1)
    return found
  }
  for (const child of node.children || []) findComponent(child, name, found, depth + 1)
  return found
}

test('opening the workbench loads only the selected DSH page, then reuses the module', async () => {
  const downloads = []
  const { loadSection } = await loadPanel(undefined, false, { preload: false, download: file => downloads.push(file) })
  assert.deepEqual(downloads, [])
  await loadSection('workbench')
  await loadSection('tts')
  await loadSection('tts')
  assert.deepEqual(downloads, ['client.workbench.js', 'client.tts.js'])
})

test('a synthesis or storage page never starts a speech probe or a library scan in its effects', async () => {
  for (const page of ['settings', 'tts']) {
    const effects = [], requests = []
    const { Panel, storage } = await loadPanel(undefined, false, {
      react: { useEffect(fn) { effects.push(fn) } },
      fetch: async url => {
        requests.push(url.split('/api/audio-workbench/')[1])
        return Response.json(url.endsWith('/voice/engines') ? registry : {})
      },
    })
    storage.set('dsh-realvoice:workbench:sidebar', JSON.stringify({ page, selectedId: 'old-recording' }))
    renderTree(Panel({ sessionId: 'session-test' }))
    const cleanup = effects.map(fn => fn()).filter(Boolean)
    await new Promise(resolve => setImmediate(resolve))
    for (const dispose of cleanup.reverse()) dispose()
    assert.deepEqual(requests.sort(), page === 'tts' ? ['tts/history', 'voice/engines'] : ['settings'])
  }
})

test('switching engines takes synthesis defaults only from the current catalog', async () => {
  const chosen = new Map()
  let slot = 0
  let catalog = { ...registry, provider: 'v5turbo', readingPreset: { id: 'qing', speed: 1.2 },
    engine: { models: ['turbo'], speeds: [1, 1.2] }, voices: [{ id: 'qing' }] }
  const { Panel, storage } = await loadPanel(undefined, false, {
    react: { useState(initial) {
      const key = slot++
      const value = typeof initial === 'function' ? initial() : initial
      return [chosen.has(key) ? chosen.get(key) : value === null ? catalog : value, next => chosen.set(key, next)]
    } },
  })
  storage.set('dsh-realvoice:workbench:sidebar', JSON.stringify({ page: 'tts' }))
  function render() {
    slot = 0
    return findComponent(Panel({ sessionId: 'session-test' }), 'TtsPage')[0].props
  }
  const turbo = render()
  assert.equal(turbo.voiceId, 'qing')
  assert.equal(turbo.speed, 1.2)
  turbo.onCreator('piper')
  assert.equal(render().voiceId, '', 'previous response must not set a voice while Piper loads')
  catalog = { ...registry, provider: 'piper', engine: { models: ['piper'], speeds: [1] }, voices: [{ id: 'xiaoya' }] }
  const piper = render()
  assert.deepEqual([piper.modelId, piper.voiceId, piper.speed], ['piper', 'xiaoya', 1])
  piper.setVoiceId('removed-voice')
  assert.equal(render().voiceId, 'removed-voice', 'an invalid explicit selection must be reselected by the user')
})

test('the right sidebar guide and the open tab both show the RealVoice waveform', async () => {
  const { sidebar, tabTitle } = await loadPanel()
  assert.equal(tabTitle.spec.key, sidebar.id)
  const guideIcon = sidebar.guide[0].icon({ size: 26 })
  assert.equal(guideIcon.type, 'svg')
  assert.equal(guideIcon.props.width, 26)
  const title = tabTitle.component({ useTabInfo: () => ({ tab: { title: 'RealVoice' } }) })
  const icon = title.children[0]
  assert.equal(icon.type, sidebar.guide[0].icon)
  assert.equal(icon.type(icon.props).props.height, 14)
  assert.equal(guideIcon.props['aria-hidden'], true)
  assert.equal(title.children[1], 'RealVoice')
})

test('the main workbench can render every page without a session or controller', async () => {
  const { main, navigation, storage } = await loadPanel(undefined, true)
  assert.equal(navigation.id, main.spec.key)
  assert.equal(navigation.label(), '语音工作台')
  assert.equal(main.spec.inject, undefined)
  for (const page of ['voice', 'recordings', 'review', 'tts', 'voices', 'models', 'settings']) {
    storage.set('dsh-realvoice:workbench', JSON.stringify({ page }))
    const tree = main.component({})
    assert.equal(findComponent(tree, 'Panel')[0].props.sessionId, undefined)
    assert.equal(findComponent(tree, 'Panel')[0].props.surface, 'main')
    const nav = findComponent(tree, 'WorkspaceNav')[0]
    assert.equal(nav.props.rail, true)
    assert.deepEqual(collectText(nav), ['RealVoice', '语音交互', '录音与分析', '语音合成', '音色库', '模型管理', '设置'])
    renderTree(tree)
  }
})

test('all workspace pages render without React', async () => {
  const { Panel, storage } = await loadPanel()
  for (const page of ['voice', 'recordings', 'review', 'tts', 'voices', 'models', 'settings']) {
    storage.set('dsh-realvoice:workbench', JSON.stringify({ page, selectedId: '', view: 'transcript' }))
    const tree = Panel({ sessionId: 'session-test' })
    assert.ok(tree && typeof tree === 'object', `${page} returns a tree`)
    renderTree(tree)
  }
})

test('the compact sidebar has four tasks and restores legacy singing pages to voice interaction', async () => {
  const { Panel, storage } = await loadPanel()
  for (const page of ['cover', 'separate', 'voice', 'recordings', 'tts', 'voices', 'models', 'settings']) {
    storage.set('dsh-realvoice:workbench', JSON.stringify({ page }))
    const tree = Panel({ sessionId: 'session-test' })
    assert.doesNotMatch(collectText(tree).join(' '), /RVC|翻唱|人声分离|去混响|歌声音色|训练任务/)
    const nav = findComponent(tree, 'WorkspaceNav')[0]
    assert.deepEqual(collectText(nav), ['语音交互', '录音与分析', '语音合成', '音色库'])
    assert.equal(tree.props.surface, 'sidebar')
    const header = findComponent(tree, 'WorkspaceHeader')[0]
    assert.equal(header.props.rail, false)
    if (['cover', 'separate'].includes(page)) assert.equal(nav.props.page, 'voice')
    if (page === 'settings') {
      const settings = findComponent(tree, 'SettingsPane')[0]
      const text = collectText(settings.type({ ...settings.props, initialTab: 'rvc' })).join(' ')
      assert.match(text, /存储与目录.*隐私与授权.*关于/)
      assert.doesNotMatch(text, /RVC|翻唱|引擎管理|本机模型与内存/)
    }
  }
})

test('the rail and sidebar restore separate locations, falling back to the old shared location', async () => {
  const { Panel, main, storage } = await loadPanel()
  const key = 'dsh-realvoice:workbench'
  const current = tree => findComponent(tree, 'WorkspaceNav')[0].props.page
  storage.set(key, JSON.stringify({ page: 'voices' }))
  assert.equal(current(main.component({})), 'voices')
  storage.set(key + ':main', JSON.stringify({ page: 'models' }))
  assert.equal(current(main.component({})), 'models')
  assert.equal(current(Panel({ sessionId: 'chat' })), 'voices')
  storage.set(key + ':sidebar', JSON.stringify({ page: 'tts' }))
  assert.equal(current(Panel({ sessionId: 'chat' })), 'tts')
  assert.equal(current(main.component({})), 'models')
  const compact = await loadPanel(value => value === 'wide' ? 'compact' : value, true)
  const narrow = compact.main.component({})
  assert.equal(findComponent(narrow, 'WorkspaceHeader')[0].props.rail, false)
  const buttons = findComponent(findComponent(narrow, 'WorkspaceHeader')[0], 'button')
  assert.deepEqual(buttons.map(b => b.props['aria-label']), ['模型管理', '设置'])
})

test('model links filter by purpose, mark the chosen engine and support keyboard tab switching', async () => {
  const { Panel, storage } = await loadPanel()
  storage.set('dsh-realvoice:workbench:sidebar', JSON.stringify({ page: 'models' }))
  const manager = findComponent(Panel({ sessionId: 'chat' }), 'EngineManagement')[0]
  const show = target => manager.type({ ...manager.props, registry, target })
  for (const [tab, id] of [['asr', 'nano'], ['tts', 'v5turbo']]) {
    const panel = show({ tab, id })
    const focused = findComponent(panel, 'div').filter(n => n.props['aria-current'])
    assert.deepEqual(focused.map(n => n.props['data-engine']), [id])
    assert.equal(findComponent(panel, 'UnderstandingSettings').length, 0)
    assert.equal(findComponent(panel, 'TtsEngineSettings').length, 0)
  }
  const analysis = show({ tab: 'understanding' })
  assert.equal(findComponent(analysis, 'UnderstandingSettings').length, 1)
  assert.equal(findComponent(analysis, 'div').some(n => n.props['data-engine']), false)
  const nav = findComponent(analysis, 'PageTabs')[0]
  const changes = []
  const tabs = findComponent(nav.type({ ...nav.props, onChange: id => changes.push(id) }), 'button')
  assert.deepEqual(tabs.map(t => t.props.tabIndex), [-1, -1, -1, 0])
  for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) tabs[3].props.onKeyDown({ key, preventDefault() {} })
  assert.deepEqual(changes, ['all', 'tts', 'all', 'understanding'])
})

test('privacy shows audio and text consent separately and only offers withdrawal for a saved choice', async () => {
  const settings = { allowDeepSeekAsr: true, allowDeepSeekTts: false }
  const { Panel, storage } = await loadPanel(value => value?.profile === null ? { ...value, profile: { settings } } : value)
  storage.set('dsh-realvoice:workbench:sidebar', JSON.stringify({ page: 'settings' }))
  const pane = findComponent(Panel({ sessionId: 'chat' }), 'SettingsPane')[0]
  const privacy = () => pane.type({ ...pane.props, initialTab: 'privacy' })
  assert.match(collectText(privacy()).join(' '), /语音识别.*已确认.*撤回音频发送确认.*语音合成.*未确认/)
  assert.doesNotMatch(collectText(privacy()).join(' '), /撤回文字|复制配置提示词|迁移到当前目录/)
  settings.allowDeepSeekTts = true
  assert.match(collectText(privacy()).join(' '), /撤回文字发送确认/)
  assert.equal(findComponent(privacy(), 'VoiceToggle').length, 0)
})

test('reading and dictation stay separate and only independent conversation voices have a second editor', async () => {
  const sessionId = 'session-test'
  const settings = { conversationEngine: 'follow', provider: 'v5turbo', voiceId: 'local', speed: 1.25,
    turboVoiceId: 'local', turboSpeed: 1.25, inputEngine: 'sensevoice', reply: 'off' }
  const profile = { settings, local: { available: true } }
  const native = {
    output: { choice: 'v5turbo', active: true, available: true },
    input: { choice: 'official', available: true },
    warmups: [
      { id: 'tts:v5turbo', kind: 'tts', engine: 'v5turbo', name: 'V5 Turbo', enabled: false },
      { id: 'asr:sensevoice', kind: 'asr', engine: 'sensevoice', name: 'SenseVoice', enabled: true },
    ],
  }
  const catalog = (provider, id) => ({ provider, sessionId, engine: { available: true }, voices: [{ id, name: id }] })
  const turbo = catalog('v5turbo', 'local')
  turbo.voices.push({ id: 'second', name: 'second' })
  const states = []
  const playback = {}
  const { Panel } = await loadPanel(initial => {
    if (initial?.profile === null) return { ...initial, profile, ...playback }
    return initial === null && states.length ? states.shift() : initial
  })
  const page = findComponent(Panel({ sessionId }), 'VoicePage')[0]
  function render(voices = turbo) {
    // Pending profile update, native status and issue, one catalog for both uses.
    states.push(null, native, null, voices)
    const tree = page.type({ ...page.props, registry })
    const cards = findComponent(tree, 'SettingsCard')
    assert.deepEqual(cards.map(c => c.props.title), ['朗读', '听写', '语音对话'])
    assert.doesNotMatch(collectText(tree).join(' '), /官方朗读|官方语音输入|朗读与语音输入|日常声音|日常引擎|云端授权|允许发送音频|允许发送文字/)
    const controls = card => findComponent(card, 'VoiceSelect').map(node => node.props)
    const [read, dictate, chat] = cards
    assert.match(chat.props.description, /输入框.*听写旁的声波按钮/)
    assert.ok(!collectText(chat).some(label => ['开启语音对话', '开始对话', '结束对话', '结束语音对话', '准备本地模型'].includes(label)))
    assert.deepEqual(controls(dictate).map(s => s.label), ['听写引擎'])
    assert.equal(controls(dictate)[0].value, native.input.choice)
    const linked = settings.conversationEngine === 'follow'
    const options = select => Array.from(select.choices, pair => [...pair])
    assert.deepEqual(options(controls(read)[0]), [['official', '跟随 DSH'], ['v5turbo', 'GPT-SoVITS V5 Turbo']])
    assert.deepEqual(options(controls(chat)[0]), [['follow', '沿用朗读设置'], ['v5turbo', 'GPT-SoVITS V5 Turbo']])
    assert.deepEqual(options(controls(dictate)[0]).map(([id]) => id), ['official', 'sensevoice', 'paraformer', 'nano', 'zipformer', 'qwen3-asr', 'local-asr'])
    assert.deepEqual(options(controls(chat).find(row => row.label === '语音识别')).map(([id]) => id), ['sensevoice', 'zipformer', 'qwen3-asr', 'deepseek'])
    assert.deepEqual(controls(chat).map(s => s.label), ['对话', ...(linked ? [] : ['对话音色', '对话语速']), '语音识别', '自动朗读回复', '忙碌时', '语音检测灵敏度', '静音多久断句', '静音多久发送'])
    assert.doesNotMatch(JSON.stringify(chat), /"type":"details"|"type":"summary"/)
    return { tree, read, dictate, chat, selects: controls(read), dialogue: controls(chat) }
  }
  const shared = render()
  const toggles = node => findComponent(node, 'VoiceToggle').map(item => item.props).filter(item => item.label.includes('自动预热'))
  assert.deepEqual(toggles(shared.tree).map(t => [t.label, t.value]), [
    ['启动时自动预热 V5 Turbo', false], ['启动时自动预热 SenseVoice', true],
  ])
  native.input.choice = 'sensevoice'
  const both = render()
  assert.equal(toggles(both.read).length, 1)
  assert.equal(toggles(both.dictate).length, 1)
  assert.equal(toggles(both.chat).length, 0)
  assert.equal(toggles(both.tree).length, 2)
  native.input.choice = 'official'
  assert.deepEqual(shared.selects.map(s => s.label), ['朗读引擎', '朗读音色', '语速'])
  assert.deepEqual(shared.selects.map(s => s.value), ['v5turbo', 'local', 1.25])
  assert.equal(shared.dialogue[0].value, 'follow')
  assert.ok(!shared.dialogue[0].disabled)
  assert.equal(collectText(shared.tree).filter(t => t === 'GPT-SoVITS V5 Turbo').length, 2)
  assert.equal(findComponent(shared.tree, 'TurboWarmup').length, 1)
  assert.match(collectText(shared.read).join(' '), /管理参考音色.*试听声音/)
  assert.match(collectText(shared.chat).join(' '), /沿用朗读设置.*local · 1.25×/)
  assert.doesNotMatch(collectText(shared.chat).join(' '), /对话朗读引擎|对话音色|对话语速|试听对话声音|管理参考音色/)
  settings.speed = 1.5
  assert.match(collectText(render().chat).join(' '), /local · 1.5×/)
  settings.voiceId = 'missing'
  assert.match(collectText(render().chat).join(' '), /声音不可用.*朗读/)
  settings.voiceId = 'local'
  Object.assign(playback, { speaking: true, previewSource: 'read' })
  assert.ok(collectText(render().read).includes('暂停'))
  assert.equal(collectText(render().tree).filter(t => t === '停止朗读').length, 1)
  playback.mic = '聆听中'
  assert.ok(!collectText(render().chat).includes('停止朗读'))
  Object.assign(playback, { speaking: false, mic: '' })
  Object.assign(settings, { conversationEngine: 'v5turbo', voiceId: 'second', speed: 0.9, turboVoiceId: 'local', turboSpeed: 1.1 })
  const custom = render()
  assert.deepEqual(custom.selects.map(s => s.value), ['v5turbo', 'local', 1.1])
  assert.deepEqual(custom.dialogue.slice(0, 3).map(s => s.value), ['v5turbo', 'second', 0.9])
  assert.equal(findComponent(custom.tree, 'TurboWarmup').length, 1)
  assert.match(collectText(custom.chat).join(' '), /对话音色.*对话语速.*试听对话声音/)
  Object.assign(playback, { speaking: true, previewSource: 'conversation' })
  assert.ok(collectText(render().chat).includes('暂停'))
  assert.equal(collectText(render().tree).filter(t => t === '停止朗读').length, 1)
  playback.speaking = false
  native.output = { choice: 'official', available: true }
  const host = render()
  assert.deepEqual(host.selects.map(s => s.label), ['朗读引擎'])
  assert.doesNotMatch(collectText(host.read).join(' '), /预热|试听/)
  assert.deepEqual(toggles(host.chat).map(t => t.label), ['启动时自动预热 V5 Turbo', '启动时自动预热 SenseVoice'])
  assert.match(collectText(host.chat).join(' '), /对话音色.*对话语速.*试听对话声音/)
  Object.assign(settings, { conversationEngine: 'follow', provider: 'deepseek', voiceId: 'tide', speed: 1 })
  const followDSH = render(catalog('deepseek', 'tide'))
  assert.match(collectText(followDSH.chat).join(' '), /DSH · tide · 1×/)
  assert.doesNotMatch(collectText(followDSH.chat).join(' '), /对话音色|对话语速|试听对话声音/)
  assert.equal(findComponent(followDSH.tree, 'TurboWarmup').length, 0)
  settings.provider = ''
  assert.match(collectText(render(null).chat).join(' '), /无法沿用 DSH 朗读/)
})

test('creation and engine management present actual engines and keep optional providers out of an empty setup', async () => {
  const { Panel, storage } = await loadPanel()
  function page(name, type, props) {
    storage.set('dsh-realvoice:workbench', JSON.stringify({ page: name }))
    const component = findComponent(Panel({ sessionId: 'session-test' }), type)[0]
    return component.type({ ...component.props, registry, ...props })
  }
  const options = tree => Array.from(findComponent(tree, 'VoiceSelect').find(c => c.props.label === '合成引擎').props.choices, row => [...row])
  const plain = page('tts', 'TtsPage')
  assert.deepEqual(options(plain), [['v5turbo', 'GPT-SoVITS V5 Turbo'], ['piper', 'Piper'], ['indextts', 'IndexTTS 2.5'], ['system', 'Windows 系统声音'], ['deepseek', 'DeepSeek 云端']])
  const catalog = { ...registry, tts: synthesisCatalog({ windows: true, custom: { name: '示例服务' } }) }
  const named = page('tts', 'TtsPage', { registry: catalog })
  assert.deepEqual(options(named), [...options(plain), ['configured', '示例服务']])
  const missing = page('tts', 'TtsPage', { creator: 'reference' })
  assert.deepEqual(options(missing).at(-1), ['reference', '原引擎不可用，请重新选择', true])
  const manager = page('models', 'EngineManagement')
  const listening = findComponent(manager, 'VoiceSelect').find(c => c.props.label === '原声理解').props
  assert.equal(listening.value, 'off')
  assert.deepEqual(Array.from(listening.choices, row => row[0]), ['off', 'gemma', 'local'])
  const overview = collectText(manager).join(' ')
  assert.match(overview, /语音合成.*接入合成引擎.*GPT-SoVITS V5 Turbo.*朗读 · 对话 · 语音合成/)
  assert.match(overview, /语音识别.*SenseVoice.*听写 · 语音对话 · 录音转写/)
  assert.equal(overview.split('复制配置提示词').length - 1, 7)
  assert.doesNotMatch(overview, /安装选项|设备与离线安装|离线包目录/)
  assert.doesNotMatch(overview, /配置 FunASR|本地命令行|HTTP 常驻服务/)
  assert.doesNotMatch(overview, /HTTP 语音服务|服务地址|API v2|本机参考音色|自定义合成引擎/)
  const voices = page('voices', 'VoicesPage')
  assert.match(collectText(voices).join(' '), /参考音色.*GPT-SoVITS V5 Turbo.*Windows 系统声音.*DeepSeek 云端/)
  assert.doesNotMatch(collectText(voices).join(' '), /配置合成引擎|API v2|本机参考音色/)
})

test('voice groups keep enabled reference samples out of the preset grid and pair engine IDs with voice IDs', async () => {
  const data = {
    sessionId: 'session-test', provider: 'v5turbo', engine: { available: true },
    presets: [{ id: 'test', kind: 'preset', name: '样例', status: 'ready' }, { id: 'ref-id', kind: 'reference', name: '参考样本' }],
  }
  const { Panel, storage } = await loadPanel(initial => initial === null ? data : initial)
  storage.set('dsh-realvoice:workbench', JSON.stringify({ page: 'voices' }))
  const page = findComponent(Panel({ sessionId: 'session-test' }), 'VoicesPage')[0]
  let selected
  const tree = page.type({ ...page.props, registry, onUse: (...args) => { selected = args } })
  const cards = findComponent(tree, 'VoiceCard')
  assert.equal(cards.length, 1)
  assert.equal(cards[0].props.voice.name, '样例')
  cards[0].props.onUse()
  assert.deepEqual(selected, ['v5turbo', 'test'])
  const card = voice => collectText(cards[0].type({ voice })).join(' ')
  assert.equal(card({ id: 'win-test', name: 'Microsoft Huihui Desktop', language: 'zh-CN' }), '慧慧 中文 · 预置')
  assert.equal(card({ id: 'test', name: '样例', language: 'auto' }), '样例 自动 · 预置')
})

test('workspace pages render populated data', async () => {
  const { Panel, storage } = await loadPanel()
  const recording = {
    id: 'rec-1', title: '产品周会', durationMs: 1860000, createdAt: '2026-11-24T05:14:07.525Z',
    transcription: { status: 'done' },
  }
  const ttsStatus = {
    engine: {
      mode: 'http', configured: true, available: true, label: 'Fake', message: '', hint: '',
      configFile: '/tmp/tts-engine.json', maxTextLength: 100, speeds: [0.85, 1, 1.15],
      models: ['fake-tts', 'fake-tts-alt'], defaultModel: 'fake-tts',
      source: 'file',
      values: { mode: 'http', baseUrl: 'http://127.0.0.1:8000', apiKeySet: true, voiceIds: ['narrator'] },
    },
    voices: [{ id: 'narrator', name: '旁白', kind: 'preset', versionId: '', versionLabel: '' }],
    presets: [{ id: 'narrator', name: '旁白', kind: 'preset', language: 'zh', description: '普通话' }],
    mine: [{ id: 'mine-1', name: '我的音色', kind: 'custom', language: 'zh', versionId: 'v1', versionLabel: '第一版', status: 'ready' }],
  }
  const history = [
    { id: 'tts-1', title: '已完成', text: '你好', voiceName: '旁白', voiceVersionLabel: '', params: { speed: 1 }, status: 'done', progress: 1, durationMs: 1200, sizeBytes: 38444, createdAt: '2026-11-24T05:14:07.525Z' },
    { id: 'tts-2', title: '进行中', text: '你好', voiceName: '旁白', voiceVersionLabel: '', params: { speed: 1.1 }, status: 'running', progress: 0.4, createdAt: '2026-11-24T05:14:07.525Z' },
    { id: 'tts-3', title: '失败', text: '你好', voiceName: '旁白', voiceVersionLabel: '', params: { speed: 1 }, status: 'failed', error: '引擎错误', createdAt: '2026-11-24T05:14:07.525Z' },
  ]

  storage.set('dsh-realvoice:workbench', JSON.stringify({ page: 'recordings', selectedId: '', view: 'transcript' }))
  const recordingsTree = Panel({ sessionId: 'session-test' })
  const recordingsPage = findComponent(recordingsTree, 'RecordingsPage')[0]
  assert.ok(recordingsPage)
  renderTree(recordingsPage.type({
    ...recordingsPage.props,
    recordings: [recording],
    loaded: true,
    rootInfo: { path: 'D:\\work\\session' },
    sessionAudio: [{ attachmentId: 'a1', name: '录音.mp3', bytes: 12345 }],
  }))

  storage.set('dsh-realvoice:workbench', JSON.stringify({ page: 'tts', selectedId: '', view: 'transcript' }))
  const ttsTree = Panel({ sessionId: 'session-test' })
  const ttsPage = findComponent(ttsTree, 'TtsPage')[0]
  assert.ok(ttsPage)
  const ttsProps = {
    ...ttsPage.props,
    status: ttsStatus,
    history,
    text: '你好，测试。',
    title: '测试',
    modelId: 'fake-tts-alt',
    setModelId() {},
    voiceId: 'narrator',
    speed: 1,
    wide: true,
    sending: false,
  }
  const ttsTreeRendered = ttsPage.type(ttsProps)
  renderTree(ttsTreeRendered)
  const ttsText = collectText(ttsTreeRendered).join(' ')
  assert.match(ttsText, /模型/)
  assert.match(ttsText, /fake-tts-alt/)
  renderTree(ttsPage.type({
    ...ttsProps,
    status: { ...ttsStatus, engine: { ...ttsStatus.engine, available: false, configured: false, message: '引擎未配置' } },
  }))

  storage.set('dsh-realvoice:workbench', JSON.stringify({ page: 'voices', selectedId: '', view: 'transcript' }))
  const voicesTree = Panel({ sessionId: 'session-test' })
  const voicesPage = findComponent(voicesTree, 'VoicesPage')[0]
  assert.ok(voicesPage)
  renderTree(voicesPage.type({ ...voicesPage.props, data: ttsStatus, loading: false }))

  storage.set('dsh-realvoice:workbench', JSON.stringify({ page: 'settings', selectedId: '', view: 'transcript' }))
  const settingsTree = Panel({ sessionId: 'session-test' })
  const settingsPage = findComponent(settingsTree, 'SettingsPane')[0]
  assert.ok(settingsPage)
  const settingsProps = {
    ...settingsPage.props,
    settings: { effective: { path: 'D:\\work\\library', source: 'default', custom: false }, picker: 'native', defaultPath: 'D:\\work\\library' },
    ttsStatus,
    ttsBusy: '',
  }

  // The settings page is grouped into tabs; each one renders on its own.
  const modelStorage = {
    ok: true,
    modelDir: 'D:\\models',
    source: 'file',
    file: 'D:\\work\\.audio-workbench\\asr-model-dir.json',
    roots: [
      { key: 'modelscope', label: 'ModelScope', path: 'D:\\models\\modelscope', exists: true, entries: 42, bytes: 1073741824 },
      { key: 'huggingface', label: 'Hugging Face', path: 'D:\\models\\huggingface', exists: false, entries: 0, bytes: 0 },
    ],
    legacy: [
      { key: 'modelscope', label: 'ModelScope', path: 'C:\\Users\\me\\.cache\\modelscope', exists: true, entries: 7, bytes: 536870912, origin: '', originLabel: '默认缓存目录' },
    ],
    canMigrate: true,
  }

  const storageTree = settingsPage.type({ ...settingsProps, initialTab: 'storage', modelStorage, modelBusy: '' })
  renderTree(storageTree)
  const storageText = collectText(storageTree).join(' ')
  assert.match(storageText, /工作台资料库/)
  assert.match(storageText, /前往模型管理调整模型目录/)
  assert.doesNotMatch(storageText, /旧位置|旧工作区|迁入|检查目录|选择旧目录/)
  assert.doesNotMatch(storageText, /ModelScope/)
  storage.set('dsh-realvoice:workbench', JSON.stringify({ page: 'models' }))
  const models = findComponent(Panel({ sessionId: 'session-test' }), 'EngineManagement')[0]
  const asrStorage = models.type({ ...models.props, registry, target: { tab: 'asr', storage: true },
    storageProps: { storage: modelStorage, busy: '', canPick: true } })
  const modelText = collectText(asrStorage).join(' ')
  assert.match(modelText, /添加本机服务/)
  assert.match(modelText, /ModelScope/)
  assert.match(modelText, /1\.0 GB|1024\.0 MB/)
  assert.match(modelText, /默认缓存目录还有模型/)
  assert.match(modelText, /迁移到当前目录/)
  assert.match(modelText, /保存时迁移 ModelScope 和 Hugging Face 缓存/)

  storage.set('dsh-realvoice:workbench', JSON.stringify({ page: 'models' }))
  const manager = findComponent(Panel({ sessionId: 'session-test' }), 'EngineManagement')[0]
  const ttsSettingsTree = manager.type({ ...manager.props, registry, ttsStatus, target: { tab: 'tts', id: 'configured', edit: true } })
  renderTree(ttsSettingsTree)
  const settingsText = collectText(ttsSettingsTree).join(' ')
  assert.match(settingsText, /编辑合成引擎/)
  assert.match(settingsText, /引擎名称/)
  assert.match(settingsText, /HTTP 语音服务/)
  assert.match(settingsText, /补充模型 ID/)
  assert.match(settingsText, /清除已保存的 API Key/)
  assert.match(settingsText, /保存并检测/)

  const aboutTree = settingsPage.type({ ...settingsProps, initialTab: 'about' })
  renderTree(aboutTree)
  const aboutText = collectText(aboutTree).join(' ')
  assert.match(aboutText, /500 MiB/)
  assert.match(aboutText, /4 小时/)

  // Only the selected model group should be shown on a link from a task.
  const asrStatus = {
    ok: true,
    configured: true,
    available: false,
    mode: 'http',
    source: 'file',
    configFile: 'D:\\work\\.audio-workbench\\asr-engine.json',
    message: '连接被拒绝',
    values: { mode: 'http', baseUrl: 'http://127.0.0.1:8710', tokenSet: true, device: 'cuda:0', timeoutMinutes: 45 },
    engines: [
      { id: 'paraformer', name: 'SeACo-Paraformer-large', available: true },
      { id: 'nano', name: 'Fun-ASR-Nano-2512', available: false },
    ],
  }
  const asrTree = manager.type({ ...manager.props, registry, target: { tab: 'asr', id: 'nano' }, asrStatus })
  renderTree(asrTree)
  const asrText = collectText(asrTree).join(' ')
  assert.match(asrText, /Paraformer.*可用.*Fun-ASR-Nano/)
  assert.match(asrText, /自定义本机转写服务.*127\.0\.0\.1.*\/v1\/audio\/transcriptions.*转写服务端口.*转写模型名称.*保存转写服务/)
  assert.doesNotMatch(asrText, /本机模型与内存|GPT-SoVITS|Gemma 4/)
  assert.match(asrText, /交给能操作本机的 AI/)
  assert.doesNotMatch(asrText, /配置 FunASR|HTTP 常驻服务|保存并检测|Python 路径/)

  renderTree(settingsPage.type({
    ...settingsProps,
    initialTab: 'storage',
    settings: { ...settingsProps.settings, unavailable: true },
  }))

  renderTree(settingsPage.type({
    ...settingsProps,
    initialTab: 'storage',
    modelStorage: { unavailable: true, message: 'not loaded' },
  }))
})

test('saved review tabs open directly to transcription with workspace navigation', async () => {
  const recording = { id: 'rec-1', title: '访谈', durationMs: 1000 }
  // Seed the first array state, which holds the loaded recording list.
  let seeded = false
  const { Panel, storage } = await loadPanel((initial) => {
    if (seeded || !Array.isArray(initial)) return initial
    seeded = true
    return [recording]
  })
  for (const view of ['summary', 'board', 'split']) {
    seeded = false
    storage.set('dsh-realvoice:workbench', JSON.stringify({ page: 'review', selectedId: recording.id, view }))
    const wrapper = Panel({ sessionId: 'session-test' })
    const workspace = wrapper.type(wrapper.props)
    const tree = workspace.type(workspace.props)
    const text = collectText(tree).join(' ')
    assert.equal(findComponent(tree, 'Player').length, 1)
    assert.equal(findComponent(tree, 'TranscriptPane').length, 1)
    assert.match(text, /录音与分析/)
    assert.match(text, /语音合成/)
    assert.match(text, /转写与校对.*原声分析与检索.*音量与停顿/)
    assert.doesNotMatch(text, /纪要|画板|便签|摘录/)
  }
})

test('a recording can open analysis directly, with a shared player and its own model settings link', async () => {
  const recording = { id: 'rec-1', title: '样例', durationMs: 46000 }
  const { Panel, storage } = await loadPanel()
  const key = 'dsh-realvoice:workbench:sidebar'
  const tree = () => Panel({ sessionId: 'chat' })
  storage.set(key, JSON.stringify({ page: 'recordings' }))
  const list = findComponent(tree(), 'RecordingsPage')[0]
  let opened
  const view = list.type({ ...list.props, recordings: [recording], onOpen: (...args) => { opened = args } })
  findComponent(view, 'button').find(b => b.props['aria-label'] === '分析 · 样例').props.onClick()
  assert.deepEqual(opened, [recording, 'analysis'])

  let seeded = false
  let analysisStatus
  const panel = await loadPanel(value => {
    if (value === null && analysisStatus) {
      const status = analysisStatus
      analysisStatus = undefined
      return status
    }
    if (seeded || !Array.isArray(value)) return value
    seeded = true
    return [recording]
  })
  panel.storage.set(key, JSON.stringify({ page: 'review', selectedId: recording.id }))
  const review = findComponent(panel.Panel({ sessionId: 'chat' }), 'ReviewPane')[0]
  assert.equal(findComponent(review, 'RecordingAnalysis').length, 0)
  const props = { ...review.props, review: { tab: 'analysis', query: '提示音', duration: '15' } }
  const analysis = findComponent(review.type(props), 'RecordingAnalysis')[0]
  assert.equal(analysis.props.configure, props.onConfigureAnalysis)
  assert.notEqual(analysis.props.configure, props.onConfigureEngine)
  assert.equal(analysis.props.review.query, '提示音')
  assert.equal(analysis.props.review.duration, '15')
  analysisStatus = { configured: true, model: 'LFM3-Audio-2B', summaryOnly: true }
  const summaryView = analysis.type(analysis.props)
  assert.match(collectText(summaryView).join(' '), /LFM3-Audio-2B 只返回片段摘要.*本机原声分析/)
  assert.equal(findComponent(summaryView, 'VoiceToggle').length, 0)
  analysisStatus = { configured: true, model: 'Gemma 4' }
  assert.equal(findComponent(analysis.type(analysis.props), 'VoiceToggle')[0].props.label, '自动复听核对')
  const levels = review.type({ ...props, review: { tab: 'level' } })
  assert.equal(findComponent(levels, 'AudioInsights')[0].props.seekTo, props.seekTo)
})

test('media review card preserves a seekable scene, disagreements and automatic checks', async () => {
  const { artifactEvents, turnArtifacts } = await loadPanel()
  const interval = { startMs: 1100, endMs: 1600 }
  const details = {
    review: { sourceRef: 'sample', startMs: 1000, endMs: 2000, audioTrack: 0 },
    scene: { startMs: 1000, endMs: 2000, summary: '发言之间有音调', timeline: [
      { ...interval, source: 'dsp', text: '稳定音调 720 Hz' },
      { startMs: 3000, endMs: 4000, source: 'dsp', text: '区间外' },
    ], conflicts: [{ ...interval, status: 'unresolved', text: '证据不一致' }],
    relations: [{ ...interval, text: '发言间隙', before: { text: '前一句' }, after: { text: '后一句' } }] },
    understanding: { startMs: 1000, endMs: 2000, model: '本机', summary: '初次回答', reviews: [
      { ...interval, reason: '复查频率', summary: '再次回答' },
    ] },
  }
  let state = artifactEvents.start({}, { event: { type: 'turn/start', data: { turn: 1 } } })
  state = artifactEvents.update({ state }, { event: { type: 'tool/call',
    data: { turn: 1, callId: 'v', name: 'audio_workbench_view' } } })
  state = artifactEvents.update({ state }, { event: { type: 'tool/result', surfaceOp: 'append',
    data: { turn: 1, message: { source: { callId: 'v' }, content: [{ type: 'text', text: '分析完成\n' + JSON.stringify(details) }] } } } })
  const location = artifactEvents.buildLocationData({ state }, 'turn')
  const tree = turnArtifacts({ turn: { data: new Map([[location.key, location.value]]) } })
  const text = collectText(tree).join(' ')
  assert.match(text, /发言之间有音调.*前一句.*后一句.*复听仍有分歧.*自动复听.*稳定音调 720 Hz.*再次回答/)
  assert.doesNotMatch(text, /区间外/)
})

test('completed speech is displayed with a player and download in the chat turn', async () => {
  const { artifactEvents, turnArtifacts } = await loadPanel()
  const started = { type: 'turn/start', data: { turn: 1 } }
  const called = { type: 'tool/call', data: { turn: 1, callId: 'tts-call', name: 'audio_workbench_tts' } }
  const artifact = {
    type: 'audio',
    name: '测试.wav',
    audioUrl: '/api/audio-workbench/tts/audio?sessionId=session-test&id=sample',
    downloadUrl: '/api/audio-workbench/tts/audio?sessionId=session-test&id=sample&download=1',
  }
  const completed = { type: 'tool/result', surfaceOp: 'append', data: {
    turn: 1,
    message: { source: { callId: 'tts-call' }, content: [{ type: 'text', text: '语音已生成。\n' + JSON.stringify({ artifact }) }] },
  } }
  let state = artifactEvents.start({}, { event: started })
  state = artifactEvents.update({ state }, { event: called })
  state = artifactEvents.update({ state }, { event: completed })
  state = artifactEvents.update({ state }, { event: completed })
  const location = artifactEvents.buildLocationData({ state }, 'turn')
  assert.equal(location.value.length, 1)
  const tree = turnArtifacts({ turn: { data: new Map([[location.key, location.value]]) } })
  const files = findComponent(tree, 'WorkbenchArtifact')
  assert.equal(files.length, 1)
  const card = files[0].type(files[0].props)
  assert.equal(card.children[0].type, 'audio')
  assert.equal(card.children[1].props.download, '测试.wav')
  assert.equal(card.children[1].props.href, artifact.downloadUrl.slice(1))
})
