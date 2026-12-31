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
    devicePixelRatio: 1, addEventListener() {}, removeEventListener() {}, confirm: options.confirm,
  }
  const modules = new Map()
  let exported, ui, sections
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
          if (name !== 'client.ui.js') options.download?.(name)
          const file = path.join(here, '..', 'client', name)
          vm.runInNewContext(await readFile(file, 'utf8'), sandbox, { filename: file })
        }
        const chunk = modules.get(name)
        if (name !== 'client.ui.js') return chunk
        return { create(options) {
          sections = { ...options.sections }
          for (const page of ['workbench', 'settings', 'models', 'recordings', 'review', 'tts', 'studio', 'voices']) {
            sections[page] = () => require.async('./client.' + page + '.js')
          }
          return ui = chunk.create({ ...options, sections })
        } }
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
    setTimeout: options.setTimeout || setTimeout,
    clearTimeout: options.clearTimeout || clearTimeout,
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
  vm.runInNewContext(source, sandbox, { filename: 'client/index.js' })
  assert.ok(exported, 'client module is registered')
  let main, navigation, sidebar, tabTitle, workbenchLink
  const opened = []
  let Panel
  let turnArtifacts
  let artifactEvents
  const ctx = {
    get() { return undefined },
    inject(_services, mount) { if (!rootOnly) mount(ctx) },
    effect(fn) { return fn() },
    sidebarRight: { openContent(...args) { opened.push(args) }, openTab(kind) { opened.push([kind]) } },
    sidebarRightTabs: { register(definition) { sidebar = definition; return () => {} } },
    uiConversation: { events: { register(value) { artifactEvents = value } } },
    slots: {
      inject(name, callback) {
        const registration = callback()
        if (typeof registration?.next === 'function') [...registration]
      },
      register(spec, component) {
        if (spec.name === 'tool.call.toolview' && spec.key === 'mcp__realvoice__realvoice_open_workbench') workbenchLink = component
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
  await exported.apply(ctx)
  if (options.preload !== false) await Promise.all(Object.keys(sections).map(ui.loadSection))
  assert.equal(typeof Panel, rootOnly ? 'undefined' : 'function')
  // Exercise the shared page components independently of the DSH iframe container.
  return { hostMain: main, hostSidebar: Panel, workbenchLink, opened,
    VoicePanel: ({ sessionId }) => ui.h(ui.lazyComponent('voice', 'VoicePage'), { sessionId }),
    Panel: ({ sessionId }) => ui.h(ui.Panel, { sessionId, key: sessionId, surface: 'sidebar' }),
    main: { ...main, component: () => ui.h(ui.Panel, { surface: 'main' }) },
    navigation, sidebar, tabTitle, storage, turnArtifacts, artifactEvents, loadSection: ui.loadSection }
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

function findComponent(node, name, found = [], depth = 0, visible = false) {
  if (node === null || node === undefined || typeof node !== 'object' || depth > 40) return found
  if (Array.isArray(node)) {
    for (const child of node) findComponent(child, name, found, depth + 1, visible)
    return found
  }
  if (visible && node.props?.hidden) return found
  if (node.type === name) found.push(node)
  if (typeof node.type === 'function') {
    if (node.type.name === name) found.push(node)
    const props = { ...(node.props || {}) }
    if (node.children?.length) props.children = node.children.length === 1 ? node.children[0] : node.children
    findComponent(node.type(props), name, found, depth + 1, visible)
    return found
  }
  const closed = visible && node.type === 'details' && !node.props.open
  for (const child of node.children || []) {
    if (!closed || child?.type === 'summary') findComponent(child, name, found, depth + 1, visible)
  }
  return found
}

const visibleComponents = (tree, name) => findComponent(tree, name, [], 0, true)

test('opening the workbench loads only the selected Web page, then reuses the module', async () => {
  const downloads = []
  const { loadSection } = await loadPanel(undefined, false, { preload: false, download: file => downloads.push(file) })
  assert.deepEqual(downloads, [])
  await loadSection('workbench')
  await loadSection('tts')
  await loadSection('tts')
  assert.deepEqual(downloads, ['client.workbench.js', 'client.tts.js'])
})

test('concurrent media cards share a download and can retry after a load failure', async () => {
  const downloads = []
  const { loadSection } = await loadPanel(undefined, false, {
    preload: false,
    download(file) {
      downloads.push(file)
      if (downloads.length === 1) throw new Error('offline')
    },
  })
  await assert.rejects(loadSection('media'), /offline/)
  await Promise.all([loadSection('media'), loadSection('media')])
  await loadSection('media')
  assert.deepEqual(downloads, ['client.media.js', 'client.media.js'])
})

test('a slow synthesis history poll completes before the next tick and stops after unmount', async () => {
  const effects = [], timers = new Set()
  const reads = []
  const { Panel, storage } = await loadPanel(undefined, false, {
    react: {
      useEffect(fn) { effects.push(fn) },
      useState(initial) {
        const value = typeof initial === 'function' ? initial() : initial
        return [Array.isArray(value) ? [{ id: 'one', status: 'running', params: {} }] : value, () => {}]
      },
    },
    setTimeout(fn, delay) { if (delay === 900) timers.add(fn); return fn },
    clearTimeout(fn) { timers.delete(fn) },
    fetch: async url => {
      if (!url.includes('tts/history')) return Response.json(registry)
      if (!reads.length) { reads.push(null); return Response.json({ records: [] }) }
      return new Promise(resolve => reads.push(() => resolve(Response.json({ records: [] }))))
    },
  })
  storage.set('realvoice:workbench:sidebar', JSON.stringify({ page: 'tts' }))
  findComponent(Panel({ sessionId: 'one' }), 'TtsPage')
  const dispose = effects.map(fn => fn()).filter(Boolean)
  const tick = () => {
    assert.equal(timers.size, 1)
    const [poll] = timers
    timers.delete(poll)
    return poll()
  }
  await new Promise(resolve => setImmediate(resolve))
  const first = tick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(timers.size, 0)
  reads[1]()
  await first
  const second = tick()
  await new Promise(resolve => setImmediate(resolve))
  for (const cleanup of dispose.reverse()) cleanup()
  reads[2]()
  await second
  assert.equal(timers.size, 0)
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
    storage.set('realvoice:workbench:sidebar', JSON.stringify({ page, selectedId: 'old-recording' }))
    renderTree(Panel({ sessionId: 'session-test' }))
    const cleanup = effects.map(fn => fn()).filter(Boolean)
    await new Promise(resolve => setImmediate(resolve))
    for (const dispose of cleanup.reverse()) dispose()
    assert.deepEqual(requests.sort(), page === 'tts' ? ['tts/history?sessionId=session-test', 'voice/engines'] : ['settings'])
  }
})

test('synthesis drafts survive remounts only on the same surface and in the same session', async () => {
  const state = new Map()
  let index = 0
  const effects = []
  const { Panel, main, storage } = await loadPanel(undefined, false, {
    react: {
      useState(initial) {
        const key = index++
        if (!state.has(key)) state.set(key, typeof initial === 'function' ? initial() : initial)
        return [state.get(key), next => state.set(key, typeof next === 'function' ? next(state.get(key)) : next)]
      },
      useEffect(fn) { effects.push(fn) },
    },
    fetch: async url => Response.json(url.endsWith('/voice/engines') ? registry : {}),
  })
  for (const surface of ['main', 'sidebar']) storage.set('realvoice:workbench:' + surface, JSON.stringify({ page: 'tts' }))
  async function render(sessionId, remount = true) {
    if (remount) state.clear()
    index = 0
    const tree = sessionId ? Panel({ sessionId }) : main.component()
    const page = findComponent(tree, 'TtsPage')[0].props
    const dispose = effects.splice(0).map(fn => fn()).filter(Boolean)
    await new Promise(resolve => setImmediate(resolve))
    for (const cleanup of dispose.reverse()) cleanup()
    return page
  }
  assert.notEqual(Panel({ sessionId: 'one' }).props.key, Panel({ sessionId: 'two' }).props.key)
  const a = await render('one')
  a.setTitle('A only')
  a.setText('甲：测试')
  a.onCreator('piper')
  a.setDialogue(true)
  a.setRoles({ 甲: 'voice-a' })
  a.setGap(500)
  await render('one', false)
  const other = await render('two')
  assert.deepEqual([other.title, other.text, other.creator, other.dialogue, other.gap], ['', '', 'v5turbo', false, 360])
  other.setText('B only')
  await render('two', false)
  assert.equal((await render()).text, '')
  const restored = await render('one')
  assert.deepEqual([restored.title, restored.text, restored.creator, restored.dialogue, restored.gap, restored.roles.甲],
    ['A only', '甲：测试', 'piper', true, 500, 'voice-a'])
  assert.equal((await render('two')).text, 'B only')
  assert.doesNotMatch([...storage.values()].join(' '), /A only|B only|甲：测试|voice-a/)
})

test('scoped history ignores an older response and scopes all synthesis actions and audio URLs', async () => {
  const requests = [], effects = [], histories = []
  let resolveOld
  const old = new Promise(resolve => { resolveOld = resolve })
  const { Panel, storage } = await loadPanel(undefined, false, {
    confirm: () => true,
    react: {
      useEffect(fn) { effects.push(fn) },
      useState(initial) {
        const value = typeof initial === 'function' ? initial() : initial
        return [value, next => { if (Array.isArray(next)) histories.push(next) }]
      },
    },
    fetch: async url => {
      const path = url.split('/api/audio-workbench/')[1]
      if (!path.startsWith('tts/')) return Response.json(registry)
      requests.push(path)
      if (requests.length === 1) return old
      return Response.json({ records: [{ id: 'fresh' }] })
    },
  })
  storage.set('realvoice:workbench:sidebar', JSON.stringify({ page: 'tts' }))
  const page = findComponent(Panel({ sessionId: 'one' }), 'TtsPage')[0]
  const cleanup = effects.map(fn => fn()).filter(Boolean)
  await new Promise(resolve => setImmediate(resolve))
  const record = { id: 'sample', title: 'Test', status: 'done', params: { speed: 1 } }
  page.props.onRetry(record)
  page.props.onCancel(record)
  page.props.onDelete(record)
  await new Promise(resolve => setImmediate(resolve))
  resolveOld(Response.json({ records: [{ id: 'old' }] }))
  await new Promise(resolve => setImmediate(resolve))
  for (const dispose of cleanup.reverse()) dispose()
  assert.ok(requests.every(path => path.endsWith('?sessionId=one')))
  for (const path of ['history', 'synthesize', 'cancel', 'delete']) assert.ok(requests.includes('tts/' + path + '?sessionId=one'))
  assert.equal(histories.at(-1)[0].id, 'fresh')
  const view = page.type({ ...page.props, history: [record] })
  const url = '/api/audio-workbench/tts/audio?id=sample&sessionId=one'
  assert.equal(findComponent(view, 'audio')[0].props.src, url)
  assert.equal(findComponent(view, 'a')[0].props.href, url)
  const library = page.type({ ...page.props, sessionId: '', history: [record] })
  assert.equal(findComponent(library, 'audio')[0].props.src, '/api/audio-workbench/tts/audio?id=sample')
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
      const current = chosen.has(key) ? chosen.get(key) : value === null ? catalog : value
      return [current, next => chosen.set(key, typeof next === 'function' ? next(chosen.has(key) ? chosen.get(key) : current) : next)]
    } },
  })
  storage.set('realvoice:workbench:sidebar', JSON.stringify({ page: 'tts' }))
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

test('both DSH slots render the host bridge, not another editing surface', async () => {
  const { hostMain, hostSidebar } = await loadPanel()
  for (const surface of [hostMain.component(), hostSidebar({ sessionId: 'example' })]) {
    assert.equal(findComponent(surface, 'HostPanel').length, 1)
    assert.equal(findComponent(surface, 'Workspace').length, 0)
    assert.ok(collectText(surface).includes('DSH 语音'))
  }
  assert.notEqual(hostSidebar({ sessionId: 'one' }).props.key, hostSidebar({ sessionId: 'two' }).props.key)
})

test('DSH opens a safe MCP destination in its sidebar without forwarding the ticket or unrelated data', async () => {
  const { hostSidebar, workbenchLink, opened } = await loadPanel()
  const recordingId = 'fd4239b0-d116-4adb-aba9-6aa14929122f'
  const make = target => workbenchLink({ phase: 'result', block: {
    content: [{ type: 'text', text: JSON.stringify({ target, url: 'do-not-copy' }) }],
  } })
  const button = make({ recordingId, url: 'do-not-copy', sessionId: 'private' })
  assert.equal(collectText(button).join(''), '在侧栏打开 RealVoice')
  button.props.onClick()
  assert.deepEqual(JSON.parse(JSON.stringify(opened[0])), ['audio-workbench', { realvoice: { recordingId } }, { key: recordingId }])
  const panel = hostSidebar({ sessionId: 'local', useTabInfo: () => ({ tab: { navigation: { params: opened[0][1] } } }) })
  assert.equal(findComponent(panel, 'HostPanel')[0].props.target.recordingId, recordingId)
  make({ page: 'other', url: 'do-not-copy' }).props.onClick()
  assert.deepEqual(opened[1], ['audio-workbench'])
  const error = workbenchLink({ phase: 'result', block: { isError: true } })
  assert.equal(findComponent(error, 'button').length, 0)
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
  assert.equal(navigation.label(), 'RealVoice')
  assert.equal(main.spec.inject, undefined)
  for (const page of ['voice', 'recordings', 'review', 'tts', 'studio', 'voices', 'models', 'settings']) {
    storage.set('realvoice:workbench', JSON.stringify({ page }))
    const tree = main.component({})
    assert.equal(findComponent(tree, 'Panel')[0].props.sessionId, undefined)
    assert.equal(findComponent(tree, 'Panel')[0].props.surface, 'main')
    const nav = findComponent(tree, 'WorkspaceNav')[0]
    assert.equal(nav.props.rail, true)
    assert.deepEqual(collectText(nav), ['RealVoice', '录音与分析', '语音合成', '歌曲翻唱', '音色库', '模型管理', '设置'])
    renderTree(tree)
  }
})

test('all workspace pages render without React', async () => {
  const { Panel, storage } = await loadPanel()
  for (const page of ['voice', 'recordings', 'review', 'tts', 'voices', 'models', 'settings']) {
    storage.set('realvoice:workbench', JSON.stringify({ page, selectedId: '', view: 'transcript' }))
    const tree = Panel({ sessionId: 'session-test' })
    assert.ok(tree && typeof tree === 'object', `${page} returns a tree`)
    renderTree(tree)
  }
})

test('the compact Web view has four direct tasks and sends legacy or DSH-only pages to the studio', async () => {
  const { Panel, storage } = await loadPanel()
  for (const page of ['cover', 'separate', 'voice', 'recordings', 'tts', 'studio', 'voices', 'models', 'settings']) {
    storage.set('realvoice:workbench', JSON.stringify({ page }))
    const tree = Panel({ sessionId: 'session-test' })
    assert.doesNotMatch(collectText(tree).join(' '), /RVC|去混响|训练任务/)
    if (page === 'studio' || page === 'tts') assert.match(collectText(tree).join(' '), /语音合成.*歌曲翻唱/)
    if (page === 'studio') assert.equal(findComponent(tree, 'StudioPage').length, 1)
    const nav = findComponent(tree, 'WorkspaceNav')[0]
    assert.deepEqual(collectText(nav), ['录音与分析', '语音合成', '歌曲翻唱', '音色库'])
    assert.equal(tree.props.surface, 'sidebar')
    const header = findComponent(tree, 'WorkspaceHeader')[0]
    assert.equal(header.props.rail, false)
    if (['cover', 'separate', 'voice'].includes(page)) assert.equal(nav.props.page, 'studio')
    if (page === 'settings') {
      const settings = findComponent(tree, 'SettingsPane')[0]
      const text = collectText(settings.type({ ...settings.props, initialTab: 'rvc' })).join(' ')
      assert.match(text, /存储与目录.*数据与隐私.*关于/)
      assert.doesNotMatch(text, /RVC|翻唱|引擎管理|本机模型与内存/)
    }
  }
})

test('the rail and sidebar restore separate locations, falling back to the old shared location', async () => {
  const { Panel, main, storage } = await loadPanel()
  const key = 'realvoice:workbench'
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
  storage.set('realvoice:workbench:sidebar', JSON.stringify({ page: 'models' }))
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
  assert.deepEqual(tabs.map(t => t.props.tabIndex), [-1, -1, -1, 0, -1])
  for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) tabs[3].props.onKeyDown({ key, preventDefault() {} })
  assert.deepEqual(changes, ['studio', 'tts', 'all', 'studio'])
})

test('DSH cloud services explain only the selected audio or text transfer inline', async () => {
  const settings = { conversationEngine: 'follow', provider: 'deepseek', inputEngine: 'sensevoice', reply: 'off' }
  const profile = { settings, local: { available: true }, cloud: { asr: { available: true } } }
  const { VoicePanel: Panel } = await loadPanel(value => value?.profile === null ? { ...value, profile } : value)
  const voice = findComponent(Panel({ sessionId: 'chat' }), 'VoicePage')[0]
  const body = () => collectText(voice.type({ ...voice.props, registry })).join(' ')
  assert.match(body(), /朗读文字会发送到 DeepSeek 云端.*可能计费/)
  assert.doesNotMatch(body(), /识别音频会发送|语音发送确认|撤回音频|撤回文字/)
  Object.assign(settings, { provider: 'v5turbo', conversationEngine: 'v5turbo', inputEngine: 'deepseek' })
  assert.match(body(), /识别音频会发送到 DeepSeek 云端.*可能计费/)
  assert.doesNotMatch(body(), /朗读文字会发送/)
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
  const { VoicePanel: Panel } = await loadPanel(initial => {
    if (initial?.profile === null) return { ...initial, profile, ...playback }
    return initial === null && states.length ? states.shift() : initial
  })
  const page = findComponent(Panel({ sessionId }), 'VoicePage')[0]
  function render(voices = turbo) {
    // Pending profile update, native status and issue, reading and conversation catalogs.
    states.push(null, native, null, turbo, voices)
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
    const choices = (rows, use) => rows.filter(row => row.uses.includes(use)).map(row => [row.id, row.name])
    assert.deepEqual(options(controls(read)[0]), [['official', '跟随 DSH'], ...choices(registry.tts, 'read')])
    assert.deepEqual(options(controls(chat)[0]), [['follow', '沿用朗读设置'], ...choices(registry.tts, 'conversation')])
    assert.deepEqual(options(controls(dictate)[0]), [['official', '跟随 DSH'], ...choices(registry.asr, 'dictate')])
    assert.deepEqual(options(controls(chat).find(row => row.label === '语音识别')), choices(registry.asr, 'listen'))
    assert.deepEqual(controls(chat).map(s => s.label), ['对话', ...(linked ? [] : ['对话音色', '对话语速']), '语音识别', '自动朗读回复', '忙碌时', '语音检测灵敏度', '静音多久断句', '静音多久发送'])
    const advanced = findComponent(chat, 'details').find(d => collectText(d.children[0]).includes('通话高级设置'))
    assert.ok(advanced && !advanced.props.open)
    assert.deepEqual(visibleComponents(chat, 'VoiceSelect').map(s => s.props.label),
      ['对话', ...(linked ? [] : ['对话音色', '对话语速']), '语音识别', '自动朗读回复'])
    assert.equal(visibleComponents(chat, 'textarea').length, 0)
    assert.equal(findComponent(advanced, 'textarea')[0].props['aria-label'], '通话专属提示词')
    return { tree, read, dictate, chat, selects: controls(read), dialogue: controls(chat) }
  }
  const shared = render()
  const toggles = node => findComponent(node, 'VoiceToggle').map(item => item.props).filter(item => item.label.includes('自动预热'))
  assert.deepEqual(toggles(shared.tree).map(t => [t.label, t.value]), [
    ['启动时自动预热 V5 Turbo', false], ['启动时自动预热 SenseVoice', true],
  ])
  native.input.choice = 'sensevoice'
  const both = render()
  const warmups = findComponent(both.tree, 'details').find(d => collectText(d.children[0]).includes('启动时自动预热'))
  assert.ok(warmups && !warmups.props.open)
  assert.equal(toggles(warmups).length, 2)
  assert.equal(toggles(both.tree).length, 2)
  assert.ok(!visibleComponents(both.tree, 'VoiceToggle').some(t => t.props.label.includes('预热')))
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
  assert.match(collectText(render(null).chat).join(' '), /无法沿用 DSH 朗读.*单独选择可用的合成引擎/)
})

test('Piper conversation keeps its catalog and edits separate from native V5 reading', async () => {
  const settings = { revision: 7, conversationEngine: 'piper', provider: 'piper', voiceId: 'piper', modelId: '', speed: 1.25,
    turboVoiceId: 'reference', turboSpeed: 0.9, inputEngine: 'zipformer', reply: 'off' }
  const native = { output: { choice: 'v5turbo', active: true, available: true }, input: { choice: 'official' },
    warmups: [{ id: 'tts:v5turbo', kind: 'tts', engine: 'v5turbo', name: 'V5 Turbo' }] }
  const turbo = { provider: 'v5turbo', engine: { available: true }, voices: [{ id: 'reference', name: '参考音色' }] }
  const piper = { provider: 'piper', engine: { available: true, speeds: [1, 1.25, 1.5] },
    voices: [{ id: 'piper', name: '小雅' }] }
  const states = [], patches = []
  const { VoicePanel } = await loadPanel(initial => {
    if (initial?.profile === null) return { ...initial, profile: { settings } }
    return initial === null && states.length ? states.shift() : initial
  }, false, { fetch: async (url, init) => {
    if (url.endsWith('/voice/profile') && init.method === 'POST') patches.push(JSON.parse(init.body))
    return Response.json({ settings })
  } })
  const page = findComponent(VoicePanel({ sessionId: 'chat' }), 'VoicePage')[0]
  function render(catalog) {
    states.push(null, native, null, turbo, catalog)
    const tree = page.type({ ...page.props, registry })
    const [read, , chat] = findComponent(tree, 'SettingsCard')
    const controls = card => findComponent(card, 'VoiceSelect').map(n => n.props)
    return { tree, read: controls(read), chat, dialogue: controls(chat) }
  }
  const both = render(piper)
  assert.deepEqual(both.read.map(n => n.value), ['v5turbo', 'reference', 0.9])
  assert.deepEqual(both.dialogue.slice(0, 3).map(n => n.value), ['piper', 'piper', 1.25])
  assert.deepEqual(Array.from(both.dialogue[1].choices, pair => [...pair]), [['piper', '小雅']])
  assert.deepEqual(Array.from(both.dialogue[2].choices, pair => pair[0]), [1, 1.25, 1.5])
  assert.equal(findComponent(both.tree, 'TurboWarmup').length, 1)
  assert.equal(findComponent(both.chat, 'TurboWarmup').length, 0)
  assert.doesNotMatch(collectText(both.chat).join(' '), /管理参考音色/)
  await both.dialogue[1].onChange('piper')
  await both.dialogue[2].onChange('1.5')
  await both.read[2].onChange('1.1')
  await both.dialogue[0].onChange('v5turbo')
  assert.deepEqual(patches, [
    { revision: 7, voiceId: 'piper' }, { revision: 7, speed: 1.5 },
    { revision: 7, turboSpeed: 1.1 }, { revision: 7, conversationEngine: 'v5turbo' },
  ])
  native.output = { choice: 'official', available: true }
  const only = render(piper)
  assert.equal(findComponent(only.tree, 'TurboWarmup').length, 0)
  assert.doesNotMatch(collectText(only.chat).join(' '), /启动时自动预热 V5 Turbo/)
  const unavailable = render({ provider: 'piper', engine: { available: false, message: '缺少 Piper 模型' } })
  assert.match(collectText(unavailable.chat).join(' '), /缺少 Piper 模型/)
  assert.ok(findComponent(unavailable.chat, 'button').find(b => b.children[0] === '试听对话声音').props.disabled)
})

test('DSH custom reading presets, independent IndexTTS and follow mode use the selected engine catalog', async () => {
  const settings = { revision: 8, provider: 'indextts', conversationEngine: 'indextts', voiceId: 'sample', speed: 1.1,
    inputEngine: 'user-input', readingPresets: { 'user-reader': { voiceId: 'two', speed: 1.25, modelId: 'm2' } } }
  const native = { revision: 5, output: { choice: 'user-reader', available: true }, input: { choice: 'nano', available: true } }
  const engines = {
    tts: [...registry.tts, { id: 'user-reader', name: '自定义朗读', uses: ['read', 'conversation'], capabilities: { speed: true } }],
    asr: [...registry.asr, { id: 'user-input', name: '自定义识别', uses: ['listen'], capabilities: { latency: 'high' } }],
  }
  const reader = { provider: 'user-reader', engine: { available: true, models: ['m1', 'm2'], speeds: [1, 1.25] },
    voices: [{ id: 'one', name: '甲' }, { id: 'two', name: '乙' }] }
  const index = { provider: 'indextts', engine: { available: true }, voices: [{ id: 'sample', name: '克隆音色' }] }
  const states = [], patches = []
  const { VoicePanel } = await loadPanel(initial => {
    if (initial?.profile !== undefined) return { ...initial, profile: { settings } }
    return initial === null && states.length ? states.shift() : initial
  }, false, { fetch: async (url, init) => {
    patches.push([url.split('/').pop(), JSON.parse(init.body)])
    return Response.json(url.endsWith('/native') ? native : { settings })
  } })
  const page = findComponent(VoicePanel({ sessionId: 'chat' }), 'VoicePage')[0]
  function render(rows = engines) {
    states.push(null, native, null, reader, index)
    const tree = page.type({ ...page.props, registry: rows })
    const cards = findComponent(tree, 'SettingsCard')
    const controls = cards.map(card => Object.fromEntries(findComponent(card, 'VoiceSelect').map(n => [n.props.label, n.props])))
    return { cards, controls, fields: findComponent(tree, 'VoiceFields') }
  }
  const { cards, controls, fields } = render()
  const [read, dictate, chat] = controls
  const ids = select => Array.from(select.choices, ([id]) => id)
  assert.deepEqual([read.朗读引擎.value, read.朗读音色.value, read.语速.value, read.朗读模型.value], ['user-reader', 'two', 1.25, 'm2'])
  assert.deepEqual(ids(read.朗读音色), ['one', 'two'])
  assert.deepEqual(ids(chat.对话音色), ['sample'])
  for (const id of ['indextts', 'system', 'piper', 'user-reader']) assert.ok(ids(read.朗读引擎).includes(id))
  assert.ok(!ids(read.朗读引擎).includes('deepseek'))
  assert.ok(ids(chat.对话).includes('deepseek'))
  assert.ok(ids(chat.语音识别).includes('user-input') && !ids(dictate.听写引擎).includes('user-input'))
  assert.match(collectText(cards[1]).join(' '), /处理耗时较长/)
  assert.match(collectText(cards[2]).join(' '), /支持音色克隆.*处理耗时较长.*管理参考音色.*处理耗时较长/)
  let preview
  const editor = fields[0].type({ ...fields[0].props, onPreview: (_, preset, source) => { preview = [source, { ...preset }] } })
  findComponent(editor, 'button').find(item => item.children[0] === '试听声音').props.onClick()
  assert.deepEqual(preview, ['read', { revision: 8, provider: 'user-reader', voiceId: 'two', speed: 1.25, modelId: 'm2' }])
  await read.朗读音色.onChange('one')
  await read.语速.onChange('1')
  await read.朗读模型.onChange('m1')
  await chat.语音识别.onChange('nano')
  await chat.对话.onChange('system')
  await dictate.听写引擎.onChange('local-asr')
  assert.deepEqual(patches, [
    ['profile', { revision: 8, readingPresets: { 'user-reader': { voiceId: 'one' } } }],
    ['profile', { revision: 8, readingPresets: { 'user-reader': { speed: 1 } } }],
    ['profile', { revision: 8, readingPresets: { 'user-reader': { modelId: 'm1' } } }],
    ['profile', { revision: 8, inputEngine: 'nano' }], ['profile', { revision: 8, conversationEngine: 'system' }],
    ['native', { revision: 5, channel: 'input', engine: 'local-asr' }],
  ])
  Object.assign(settings, { conversationEngine: 'follow', provider: 'user-reader', ...settings.readingPresets['user-reader'] })
  const linked = render()
  assert.equal(linked.fields.length, 1)
  assert.match(collectText(linked.cards[2]).join(' '), /乙 · 1.25×/)
  settings.conversationEngine = 'user-reader'
  const removed = render(registry)
  assert.equal(removed.fields.length, 0)
  for (const select of [removed.controls[0].朗读引擎, removed.controls[2].对话, removed.controls[2].语音识别]) {
    assert.deepEqual([...select.choices.at(-1)], [select.value, '当前引擎不可用，请重新选择', true])
  }
})

test('a failed native switch can explicitly reset just the stale reading field without selecting the engine', async () => {
  const settings = { revision: 8, conversationEngine: 'piper', provider: 'piper', inputEngine: 'zipformer',
    turboVoiceId: 'deleted', turboSpeed: 1.5, readingPresets: { 'user-reader': { voiceId: 'old', modelId: 'old-model', speed: 1.1 } } }
  const native = { revision: 3, output: { choice: 'system', available: true } }
  const rows = { ...registry, tts: [...registry.tts, { id: 'user-reader', name: '自定义朗读', uses: ['read', 'conversation'] }] }
  const hooks = [], posts = []
  let issue, code
  const { VoicePanel } = await loadPanel(undefined, false, {
    react: {
      useState(value) {
        const initial = typeof value === 'function' ? value() : value
        if (initial?.profile !== undefined) return [{ ...initial, profile: { settings } }, () => {}]
        if (initial === null && hooks.length) return hooks.shift()
        return [initial, () => {}]
      },
    },
    fetch: async (url, init) => {
      posts.push([url.split('/').pop(), JSON.parse(init.body)])
      return url.endsWith('/native') ? Response.json({ error: code, message: '切换失败' }, { status: 409 })
        : Response.json({ settings })
    },
  })
  const page = findComponent(VoicePanel({ sessionId: 'chat' }), 'VoicePage')[0]
  function render() {
    hooks.push([null, () => {}], [native, () => {}], [issue, next => { issue = next }])
    const read = findComponent(page.type({ ...page.props, registry: rows }), 'SettingsCard')[0]
    const select = findComponent(read, 'VoiceSelect')[0].props
    const reset = findComponent(read, 'button').find(n => n.children[0]?.startsWith?.('重置'))
    assert.equal(select.value, 'system')
    return { select, reset, text: collectText(read).join(' ') }
  }
  for (const [engine, failure, label, patch] of [
    ['v5turbo', 'turbo-voice', '「GPT-SoVITS V5 Turbo」的朗读音色', { turboVoiceId: '' }],
    ['user-reader', 'tts-bad-voice', '「自定义朗读」的朗读音色', { readingPresets: { 'user-reader': { voiceId: '' } } }],
    ['user-reader', 'tts-bad-model', '「自定义朗读」的朗读模型', { readingPresets: { 'user-reader': { modelId: '' } } }],
  ]) {
    code = failure
    posts.length = 0
    await render().select.onChange(engine)
    const { reset } = render()
    assert.equal(reset.children[0], '重置' + label + '为默认值')
    assert.deepEqual(posts, [['native', { channel: 'output', engine, revision: 3 }]])
    await reset.props.onClick()
    assert.deepEqual(posts.slice(1), [['profile', { revision: 8, ...patch }]])
    assert.ok(render().text.includes('已重置' + label + '，请重新选择朗读引擎。'))
    assert.equal(render().reset, undefined)
  }
  code = 'tts-unavailable'
  await render().select.onChange('user-reader')
  assert.equal(render().reset, undefined)
  code = 'tts-bad-voice'
  await render().select.onChange('user-reader')
  settings.revision++
  assert.equal(render().reset, undefined)
})

test('remote speech shows its destination and fixes unsupported speeds while DeepSeek allows playback speed', async () => {
  const settings = { revision: 2, provider: 'configured', conversationEngine: 'configured', inputEngine: 'zipformer', speed: 1.25 }
  const rows = { ...registry, tts: synthesisCatalog({ windows: true, custom: { name: '服务 A', remote: true, speed: false } }) }
  const states = []
  const { VoicePanel } = await loadPanel(initial => {
    if (initial?.profile === null) return { ...initial, profile: { settings } }
    return initial === null && states.length ? states.shift() : initial
  })
  const page = findComponent(VoicePanel({ sessionId: 'chat' }), 'VoicePage')[0]
  function render() {
    const engine = { available: true, speeds: [1] }
    states.push(null, { output: { choice: 'official', available: true } }, null, null,
      { provider: settings.provider, engine, voices: [{ id: 'default', name: '默认' }] })
    const tree = page.type({ ...page.props, registry: rows })
    const controls = findComponent(tree, 'VoiceSelect').map(n => n.props)
    const field = findComponent(tree, 'VoiceFields')[0]
    let preview
    const editor = field.type({ ...field.props, onPreview: (_, preset) => { preview = preset } })
    findComponent(editor, 'button').find(item => item.children[0] === '试听对话声音').props.onClick()
    return { text: collectText(tree).join(' '), speed: controls.find(row => row.label === '对话语速'), preview,
      reading: controls.find(row => row.label === '朗读引擎') }
  }
  const remote = render()
  assert.match(remote.text, /服务 A · 远程.*固定语速.*朗读文字会发送到远程服务「服务 A」.*远程合成/)
  assert.ok(!remote.reading.choices.some(([id]) => id === 'configured'))
  assert.equal(remote.speed.value, 1)
  assert.equal(remote.speed.disabled, true)
  assert.equal(remote.preview.speed, 1)
  Object.assign(settings, { provider: 'deepseek', conversationEngine: 'deepseek' })
  const cloud = render()
  assert.equal(cloud.speed.disabled, false)
  assert.ok(cloud.speed.choices.some(([value]) => value === 1.5))
  assert.equal(cloud.preview.speed, 1.25)
  assert.match(cloud.text, /播放时调速.*朗读文字会发送到 DeepSeek 云端/)
  assert.doesNotMatch(cloud.text, /发送到远程服务|固定语速/)
})

test('creation and engine management present actual engines and keep optional providers out of an empty setup', async () => {
  const { Panel, storage } = await loadPanel()
  function page(name, type, props) {
    storage.set('realvoice:workbench', JSON.stringify({ page: name }))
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
  const copyButtons = nodes => nodes.filter(n => n.props['aria-label']?.startsWith('复制配置提示词'))
  assert.equal(copyButtons(findComponent(manager, 'button')).length, 7)
  assert.ok(copyButtons(visibleComponents(manager, 'button')).length < 7)
  const shown = visibleComponents(manager, 'div').map(n => n.props['data-engine']).filter(Boolean)
  assert.ok(shown.includes('sensevoice') && shown.includes('system'))
  assert.ok(!shown.includes('zipformer') && !shown.includes('piper'))
  assert.ok(!visibleComponents(manager, 'button').some(b => collectText(b).includes('释放闲置模型')))
  assert.doesNotMatch(overview, /安装选项|设备与离线安装|离线包目录/)
  assert.doesNotMatch(overview, /配置 FunASR|本地命令行|HTTP 常驻服务/)
  assert.doesNotMatch(overview, /HTTP 语音服务|服务地址|API v2|本机参考音色|自定义合成引擎/)
  const voices = page('voices', 'VoicesPage')
  assert.match(collectText(voices).join(' '), /参考音色.*GPT-SoVITS V5 Turbo.*Windows 系统声音.*DeepSeek 云端/)
  assert.doesNotMatch(collectText(voices).join(' '), /配置合成引擎|API v2|本机参考音色/)
})

test('reference cards offer compatible engines under one sample and select the correct synthesis pair', async () => {
  const sample = { id: 'ref-a', name: '样例', language: 'zh', startMs: 0, endMs: 4000, enabledEngines: ['v5turbo'] }
  const engines = [
    { id: 'v5turbo', name: 'GPT-SoVITS V5 Turbo', languages: ['zh', 'ko'], ready: true },
    { id: 'indextts', name: 'IndexTTS 2.5', languages: ['zh', 'es'], ready: false },
  ]
  const library = { items: [sample], engines }
  const { Panel, storage } = await loadPanel(initial => initial?.items && initial?.engines ? library : initial)
  storage.set('realvoice:workbench', JSON.stringify({ page: 'voices' }))
  const page = findComponent(Panel({ sessionId: 'session-test' }), 'VoicesPage')[0]
  let used, managed
  const render = () => page.type({ ...page.props, registry, onUse: (...args) => { used = args }, onManage: id => { managed = id } })
  const buttons = () => new Map(findComponent(render(), 'button').map(row => [row.props['aria-label'], row.props]))
  assert.equal(findComponent(render(), 'ReferenceCard').length, 1)
  assert.ok(buttons().has('试听 · V5 Turbo · 样例'))
  assert.ok(!buttons().has('试听 · IndexTTS 2.5 · 样例'))
  buttons().get('配置模型 · IndexTTS 2.5 · 样例').onClick()
  assert.equal(managed, 'indextts')
  engines[1].ready = true
  assert.ok(buttons().has('试听 · IndexTTS 2.5 · 样例'))
  assert.ok(!buttons().has('启用 · IndexTTS 2.5 · 样例'))
  assert.ok(!buttons().has('用于合成 · IndexTTS 2.5 · 样例'))
  sample.enabledEngines.push('indextts')
  for (const [id, engine] of [['v5turbo', 'V5 Turbo'], ['indextts', 'IndexTTS 2.5']]) {
    buttons().get('用于合成 · ' + engine + ' · 样例').onClick()
    assert.deepEqual(used, [id, sample.id])
    assert.ok(buttons().has('停用 · ' + engine + ' · 样例'))
  }
  sample.language = 'ko'
  assert.ok(!buttons().has('试听 · IndexTTS 2.5 · 样例'))
  assert.ok(buttons().has('试听 · V5 Turbo · 样例'))
})

test('voice groups keep enabled reference samples out of the preset grid and pair engine IDs with voice IDs', async () => {
  const data = {
    sessionId: 'session-test', provider: 'v5turbo', engine: { available: true },
    presets: [{ id: 'test', kind: 'preset', name: '样例', status: 'ready' }, { id: 'ref-id', kind: 'reference', name: '参考样本' }],
  }
  const { Panel, storage } = await loadPanel(initial => initial === null ? data : initial)
  storage.set('realvoice:workbench', JSON.stringify({ page: 'voices' }))
  const page = findComponent(Panel({ sessionId: 'session-test' }), 'VoicesPage')[0]
  let selected
  const tree = page.type({ ...page.props, registry, onUse: (...args) => { selected = args } })
  const cards = findComponent(tree, 'VoiceCard')
  assert.equal(cards.length, 1)
  assert.equal(cards[0].props.voice.name, '样例')
  const controls = view => findComponent(view, 'button').map(b => b.props['aria-label'])
  const cardView = clip => cards[0].type({ ...cards[0].props, clip })
  assert.deepEqual(controls(cardView()), ['试听 · 样例', '用于合成 · 样例'])
  assert.deepEqual(controls(cardView({ pending: true })), ['取消试听 · 样例', '用于合成 · 样例'])
  assert.equal(findComponent(cardView(), 'audio').length, 0)
  assert.ok(findComponent(cardView({ src: 'blob:sample' }), 'audio')[0].props.autoPlay)
  assert.match(collectText(cardView({ error: '引擎忙' })).join(''), /引擎忙/)
  assert.deepEqual(controls(cards[0].type({ ...cards[0].props, onUse: null })), [])
  cards[0].props.onUse()
  assert.deepEqual(selected, ['v5turbo', 'test'])
  const card = voice => collectText(cards[0].type({ voice })).join(' ')
  assert.equal(card({ id: 'win-test', name: 'Microsoft Huihui Desktop', language: 'zh-CN' }), '慧慧 中文 · 预置')
  assert.equal(card({ id: 'test', name: '样例', language: 'auto' }), '样例 自动 · 预置')
})

test('an empty recording library offers one centered file picker with its limits kept together', async () => {
  const { Panel, main, storage } = await loadPanel()
  storage.set('realvoice:workbench', JSON.stringify({ page: 'recordings' }))
  for (const panel of [Panel, main.component]) {
    const page = findComponent(panel({}), 'RecordingsPage')[0]
    const view = (props = {}) => page.type({ ...page.props, loaded: true, ...props })
    const picker = props => findComponent(view(props), 'button').find(b => b.props.className === 'rv-upload')
    assert.equal(picker({ loaded: false }), undefined)
    assert.equal(picker({ recordings: [{ id: 'r', title: '样例' }] }), undefined)
    assert.ok(picker({ busy: true }).props.disabled)
    let picks = 0
    const button = picker({ onImport: () => { picks++ } })
    assert.equal(button.props.type, 'button')
    assert.equal(button.props.style.margin, 'auto')
    assert.equal(button.props.style.width, '100%')
    const limits = findComponent(button, 'span').find(el => el.props.style?.whiteSpace === 'nowrap')
    assert.match(collectText(limits).join(''), /500 MiB.*4 小时/)
    button.props.onClick()
    assert.equal(picks, 1)
  }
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

  storage.set('realvoice:workbench', JSON.stringify({ page: 'recordings', selectedId: '', view: 'transcript' }))
  const recordingsTree = Panel({ sessionId: 'session-test' })
  const recordingsPage = findComponent(recordingsTree, 'RecordingsPage')[0]
  assert.ok(recordingsPage)
  renderTree(recordingsPage.type({
    ...recordingsPage.props,
    recordings: [recording],
    loaded: true,
    rootInfo: { path: 'D:\\work\\session' },
  }))

  storage.set('realvoice:workbench', JSON.stringify({ page: 'tts', selectedId: '', view: 'transcript' }))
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

  storage.set('realvoice:workbench', JSON.stringify({ page: 'voices', selectedId: '', view: 'transcript' }))
  const voicesTree = Panel({ sessionId: 'session-test' })
  const voicesPage = findComponent(voicesTree, 'VoicesPage')[0]
  assert.ok(voicesPage)
  renderTree(voicesPage.type({ ...voicesPage.props, data: ttsStatus, loading: false }))

  storage.set('realvoice:workbench', JSON.stringify({ page: 'settings', selectedId: '', view: 'transcript' }))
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
  assert.match(storageText, /共享资料库/)
  assert.doesNotMatch(storageText, /固定目录|改变存储位置|选择目录/)
  assert.match(storageText, /前往模型管理调整模型目录/)
  assert.doesNotMatch(storageText, /旧位置|旧工作区|迁入|检查目录|选择旧目录/)
  assert.doesNotMatch(storageText, /ModelScope/)
  storage.set('realvoice:workbench', JSON.stringify({ page: 'models' }))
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

  storage.set('realvoice:workbench', JSON.stringify({ page: 'models' }))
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
  assert.doesNotMatch(asrText, /转写服务端口|保存转写服务/)
  const local = manager.type({ ...manager.props, registry, target: { tab: 'asr', id: 'local-asr' }, asrStatus })
  const uses = findComponent(local, 'VoiceSelect').find(s => s.props.label === '服务用途')
  assert.deepEqual(Array.from(uses.props.choices, choice => choice[0]), ['asr', 'local-asr', 'tts', 'understanding'])
  assert.equal(uses.props.value, 'local-asr')
  assert.match(collectText(local).join(' '), /自定义本机转写服务.*127\.0\.0\.1.*\/v1\/audio\/transcriptions.*转写服务端口.*转写模型名称.*保存转写服务/)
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

test('studio exposes lead, harmony and backing controls and keeps a missing-model project recoverable', async () => {
  const source = { id: 'source', kind: 'source', title: '片段', durationMs: 10000, sampleRate: 44100, channels: 2 }
  const project = { sourceId: source.id, title: source.title, voiceId: 'voice', input: 'song', pitch: 0, splitHarmony: true,
    muteHarmony: true, harmonyDb: -4, vocalDb: 0, bedDb: 0, offsetMs: 0, id: 'p', revision: 1 }
  const state = { projects: [project], assets: [source], jobs: [], voices: [{ id: 'voice', available: true, status: 'enabled' }],
    engines: { separation: true, harmony: true, rvc: [], references: [] } }
  const render = await loadPanel(value => value === null ? state :
    value?.input === 'song' && !value.revision ? project : value)
  render.storage.set('realvoice:workbench:sidebar', JSON.stringify({ page: 'studio' }))
  const editor = findComponent(render.Panel({ sessionId: 'one' }), 'StudioPage')[0]
  const view = () => editor.type(editor.props)
  const ready = view()
  const field = label => findComponent(ready, 'input').find(n => n.props['aria-label'] === label)
  const button = (node, label) => findComponent(node, 'button').find(b => collectText(b).includes(label))
  assert.ok(button(ready, '分离主唱、和声与伴奏'))
  assert.ok(field('主唱增益') && field('伴奏增益'))
  assert.equal(field('和声增益').props.value, -4)
  assert.equal(field('和声增益').props.disabled, true)
  assert.match(collectText(ready).join(' '), /静音伴奏/)
  project.muteBed = true
  const solo = view()
  assert.match(collectText(solo).join(' '), /伴奏静音/)
  assert.equal(findComponent(solo, 'input').find(i => i.props['aria-label'] === '伴奏增益').props.disabled, true)
  project.muteBed = false
  assert.equal(button(ready, '生成整曲').props.disabled, false)
  state.engines.harmony = false
  const missing = view()
  assert.match(collectText(missing).join(' '), /UVR-MDX Karaoke 2/)
  assert.equal(button(missing, '生成整曲').props.disabled, true)
  const mode = node => findComponent(node, 'select').find(i => i.props['aria-label'] === '人声处理方式')
  assert.equal(mode(missing).props.value, 'harmony')
  assert.ok(!mode(missing).props.disabled)
  state.engines.singer = true
  project.splitHarmony = false
  project.singerId = source.id
  project.singerStartMs = 1200
  project.muteOthers = true
  const singer = view()
  assert.equal(mode(singer).props.value, 'singer')
  assert.equal(button(singer, '提取指定歌手').props.disabled, false)
  const input = label => findComponent(singer, 'input').find(n => n.props['aria-label'] === label)
  assert.equal(input('独唱起点（秒）').props.value, 1.2)
  assert.equal(input('其余人声增益').props.disabled, true)
  assert.ok(input('指定歌手增益') && !input('和声增益'))
  assert.ok(button(singer, '试听独唱片段'))
  Object.assign(project, { separator: 'roformer', duet: true, dereverb: true, reverb: 9 })
  const unavailable = view()
  assert.equal(button(unavailable, '生成整曲').props.disabled, true)
  const reason = collectText(unavailable).join(' ')
  for (const name of ['RoFormer', 'UNMIXX', '去混响']) assert.ok(reason.includes(name), name)
  Object.assign(state.engines, { roformer: true, duet: true, dereverb: true })
  const enhanced = view()
  assert.match(collectText(enhanced).join(' '), /双人叠唱增强/)
  assert.equal(findComponent(enhanced, 'input').find(n => n.props['aria-label'] === '空间混响').props.value, 9)
  assert.equal(button(enhanced, '生成整曲').props.disabled, false)
  state.jobs = [{ mode: 'full', project, status: 'done', outputs: { original: 'isolated' } }]
  const isolated = view()
  assert.match(collectText(isolated).join(' '), /用已分离的人声核对独唱/)
  assert.ok(findComponent(isolated, 'audio').some(node => node.props.src.includes('id=isolated')))
  state.jobs[0].mode = 'preview'
  assert.doesNotMatch(collectText(view()).join(' '), /用已分离的人声核对独唱/)
  state.engines.singer = false
  assert.equal(button(view(), '提取指定歌手').props.disabled, true)
  assert.match(collectText(view()).join(' '), /ACappellaSet/)
})

test('studio exposes two workflows, keeping advanced controls and old voice bookmarks accessible', async () => {
  const state = {
    projects: [], assets: [], jobs: [], voices: [],
    engines: { separation: true, rvc: [], references: [{ id: 'seed', label: 'Seed-VC', available: true }] },
  }
  const { Panel, storage } = await loadPanel(value => value === null ? state : value)
  const sidebar = () => Panel({ sessionId: 'one' })
  const page = name => storage.set('realvoice:workbench:sidebar', JSON.stringify({ page: name }))
  page('studio')
  const studio = findComponent(sidebar(), 'StudioPage')[0]
  const view = () => studio.type(studio.props)
  const buttons = node => visibleComponents(node, 'button').flatMap(b => collectText(b))
  assert.deepEqual(buttons(view()).slice(0, 2), ['提取音色', '选择音色翻唱'])
  const drop = visibleComponents(view(), 'button').find(b => b.props['aria-label'] === '导入歌曲')
  assert.equal(typeof drop.props.onDrop, 'function')
  assert.match(collectText(drop).join(' '), /拖入歌曲/)
  assert.deepEqual(visibleComponents(view(), 'select').map(s => s.props['aria-label']), ['演唱音色'])
  assert.ok(!buttons(view()).includes('已有干声'))
  const extract = () => studio.type({ ...studio.props, memory: { current: { operation: 'extract' } } })
  assert.ok(visibleComponents(extract(), 'button').some(b => b.props['aria-label'] === '导入参考录音'))
  assert.doesNotMatch(collectText(extract()).join(' '), /生成整曲|混音设置/)
  const source = { id: 'source', kind: 'source', title: '片段', durationMs: 20000, sampleRate: 48000, channels: 2 }
  state.assets.push(source)
  state.projects.push({ sourceId: source.id, voiceId: 'a', title: source.title, input: 'song', pitch: 0,
    vocalDb: 0, bedDb: 0, offsetMs: 0, id: 'p', revision: 1 })
  state.voices.push({ id: 'a', status: 'enabled', name: '音色 A', available: true, engine: 'seed' },
    { id: 'b', status: 'enabled', name: '已启用 B', available: true, engine: 'seed' },
    { id: 'c', status: 'revoked', name: '已撤销 C', available: true, engine: 'seed' })
  const render = await loadPanel(value => value === null ? state :
    value?.input === 'song' && !value.revision ? state.projects[0] : value)
  render.storage.set('realvoice:workbench:sidebar', JSON.stringify({ page: 'studio' }))
  const editor = findComponent(render.Panel({ sessionId: 'one' }), 'StudioPage')[0]
  const ready = editor.type(editor.props)
  for (const label of ['仅分离人声与伴奏', '保存草稿']) {
    assert.ok(!buttons(ready).includes(label))
    assert.ok(findComponent(ready, 'button').some(b => collectText(b).includes(label)))
  }
  for (const label of ['管理音色', '生成试听', '生成整曲']) {
    assert.ok(buttons(ready).includes(label))
  }
  const button = name => visibleComponents(ready, 'button').find(b => collectText(b).includes(name))
  assert.ok(!button('生成整曲').props.disabled)
  assert.ok(!button('生成试听').props.disabled)
  assert.ok(!button('试听原片段'))
  assert.match(collectText(ready).join(' '), /试听原片段/)
  assert.ok(!button('听过试唱，启用音色'))
  const fields = nodes => nodes.map(n => n.props['aria-label']).filter(Boolean)
  for (const label of ['人声增益', '伴奏增益', '片段时长（秒）']) {
    assert.ok(!fields(visibleComponents(ready, 'input')).includes(label))
    assert.ok(fields(findComponent(ready, 'input')).includes(label))
  }
  page('singing')
  assert.equal(findComponent(sidebar(), 'StudioPage').length, 0)
  assert.equal(findComponent(sidebar(), 'VoicesPage').length, 1)
  assert.equal(findComponent(sidebar(), 'PageTabs').length, 0)
})

test('studio uses speech or singing immediately and keeps pinned project voices', async () => {
  const profile = { id: 'profile', name: '示例', speech: [{ id: 'read', durationMs: 4100 }], singing: [],
    sampleId: 'read', sampleType: 'speech', versions: [] }
  const state = { projects: [], assets: [{ id: 'src', title: '源', kind: 'source', durationMs: 12000 }], jobs: [],
    voices: [], profiles: [profile], engines: { separation: true, rvc: [], references: [{ id: 'seed', label: 'Seed', available: true }] } }
  const draft = { sourceId: 'src', input: 'vocal', id: 'project', revision: 1 }
  const render = await loadPanel(value => value === null ? state : value?.input === 'song' && !value.revision ? draft : value)
  render.storage.set('realvoice:workbench:sidebar', JSON.stringify({ page: 'studio' }))
  const editor = findComponent(render.Panel({ sessionId: 'one' }), 'StudioPage')[0]
  const view = options => editor.type({ ...editor.props, memory: { current: { choice: { profileId: profile.id, ...options } } } })
  const disabled = (node, label) => visibleComponents(node, 'button').find(b => collectText(b).includes(label)).props.disabled
  assert.ok(!disabled(view(), '生成试听'))
  assert.ok(!disabled(view(), '生成整曲'))
  assert.doesNotMatch(collectText(view()).join(' '), /有权|听过试唱|首次使用/)
  assert.match(collectText(view()).join(' '), /复用朗读样本/)
  profile.singing.push({ id: 'sung', durationMs: 5000 })
  Object.assign(profile, { sampleId: 'sung', sampleType: 'singing' })
  assert.match(collectText(view()).join(' '), /歌唱样本/)
  assert.ok(!disabled(view(), '生成试听'))
  assert.ok(disabled(view({ sampleId: 'read' }), '生成试听'))
  state.voices.push({ id: 'old', name: '示例', profileId: profile.id, sampleId: 'read', sampleType: 'speech', engine: 'seed', status: 'enabled', available: true })
  assert.ok(!disabled(view(), '生成整曲'))
  draft.voiceId = 'old'
  assert.match(collectText(view()).join(' '), /复用朗读样本/)
  assert.ok(!disabled(view(), '生成整曲'))
  state.voices[0].status = 'disabled'
  assert.ok(disabled(view(), '生成整曲'))
  assert.ok(disabled(view(), '生成试听'))
})

test('studio reuses a clean full vocal without listing previews, mixes, or duplicate renders as references', async () => {
  const project = { id: 'p', title: '作品', input: 'song', sourceId: 'x', singerId: 'x', revision: 1 }
  const song = { id: 'x', title: '歌曲', kind: 'source', durationMs: 44000, sampleRate: 44100 }
  const state = { projects: [project], assets: [song], voices: [], jobs: [],
    engines: { separation: true, singer: true, rvc: [], references: [{ id: 'seed', label: 'Seed', available: true }] } }
  let initial = true
  const render = await loadPanel(value => {
    if (initial && value === null) { initial = false; return state }
    return value?.input === 'song' && !value.revision ? project : value?.seconds === 12 ? { ...value, engine: 'seed' } : value
  })
  render.storage.set('realvoice:workbench:sidebar', JSON.stringify({ page: 'studio' }))
  const editor = findComponent(render.Panel({ sessionId: 'one' }), 'StudioPage')[0]
  const page = () => { initial = true; return editor.type(editor.props) }
  const canScan = () => findComponent(page(), 'button').some(b => collectText(b).includes('避开静音'))
  const choices = () => {
    initial = true
    const extraction = editor.type({ ...editor.props, memory: { current: { operation: 'extract' } } })
    const select = findComponent(extraction, 'select').find(e => e.props['aria-label'] === '参考录音')
    return findComponent(select, 'option').map(e => e.props.value)
  }
  const entry = { project, id: 'full', mode: 'full', endMs: 44000, status: 'done',
    outputs: { clean: 'dry', singer: 's', vocal: 'converted', mix: 'mix', original: 'o' } }
  state.jobs.push({ ...entry, mode: 'preview', id: 'preview', outputs: { original: 'short' } })
  assert.equal(canScan(), false)
  state.jobs.push(entry, { ...entry, id: 'old', outputs: { lead: 'other' } })
  assert.equal(canScan(), true)
  assert.deepEqual(choices(), ['', 'dry', 'x'])
})

test('studio history offers one scoped archive, omits revoked tracks and falls back to source audio', async () => {
  const project = { id: 'p', title: '作品', input: 'song', sourceId: 'x', voiceId: 'v', revision: 3 }
  const job = { id: 'job', project, mode: 'preview', startMs: 32, endMs: 4321, createdAt: new Date().toISOString(),
    status: 'done', outputs: { mix: 'm', vocal: 'v', original: 'o' } }
  const state = { projects: [project], assets: [], jobs: [job], voices: [], engines: { rvc: [], references: [] } }
  const render = await loadPanel(value => value === null ? state : value)
  render.storage.set('realvoice:workbench:sidebar', JSON.stringify({ page: 'studio' }))
  const editor = findComponent(render.Panel({ sessionId: 'one' }), 'StudioPage')[0]
  const history = () => {
    const output = findComponent(editor.type(editor.props), 'Output')[0]
    return output.type(output.props)
  }
  const ready = history()
  const archive = findComponent(ready, 'a').find(a => collectText(a).includes('全部分轨 ZIP'))
  assert.match(archive.props.href, /studio\/tracks\?/)
  assert.match(archive.props.href, /sessionId=one/)
  assert.match(archive.props.href, /id=job/)
  assert.match(findComponent(ready, 'audio')[0].props.src, /id=m/)
  Object.assign(job.outputs, { instrumental: 'i', bed: 'i' })
  const track = label => visibleComponents(history(), 'button').some(b => collectText(b).includes(label))
  assert.ok(track('伴奏') && !track('原伴奏'))
  project.bedId = 'other'
  job.outputs.bed = 'aligned'
  assert.ok(track('外部伴奏') && track('原伴奏'))
  Object.assign(job, { revoked: true, outputs: { original: 'o' } })
  const revoked = history()
  assert.match(findComponent(revoked, 'audio')[0].props.src, /id=o/)
  assert.match(collectText(revoked).join(' '), /音色已停用/)
  assert.doesNotMatch(collectText(revoked).join(' '), /全部分轨 ZIP|MP3/)
})

test('older TTS history is folded while running jobs keep their controls', async () => {
  const { Panel, storage } = await loadPanel()
  storage.set('realvoice:workbench:sidebar', JSON.stringify({ page: 'tts' }))
  const page = findComponent(Panel({ sessionId: 'one' }), 'TtsPage')[0]
  const history = Array.from({ length: 5 }, (_, i) => ({
    id: 'voice-' + i, title: '示例 ' + i, status: i === 4 ? 'running' : 'done', params: { speed: 1 },
  }))
  const view = page.type({ ...page.props, registry, history })
  assert.deepEqual(visibleComponents(view, 'TtsRecordCard').map(n => n.props.record.id),
    ['voice-0', 'voice-1', 'voice-2', 'voice-4'])
  assert.equal(findComponent(view, 'TtsRecordCard').length, 5)
  assert.ok(visibleComponents(view, 'button').some(b => collectText(b).includes('取消')))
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
    storage.set('realvoice:workbench', JSON.stringify({ page: 'review', selectedId: recording.id, view }))
    const wrapper = Panel({ sessionId: 'session-test' })
    const workspace = wrapper.type(wrapper.props)
    const tree = workspace.type(workspace.props)
    const text = collectText(tree).join(' ')
    assert.equal(findComponent(tree, 'Player').length, 1)
    assert.equal(findComponent(tree, 'TranscriptPane').length, 1)
    assert.match(text, /录音与分析/)
    assert.match(text, /语音合成.*歌曲翻唱/)
    assert.match(text, /转写与校对.*原声分析与检索.*音量与停顿/)
    assert.doesNotMatch(text, /纪要|画板|便签|摘录/)
  }
})

test('correction keeps the revision from when editing began and preserves the draft on conflict', async () => {
  const recording = { id: 'rec-1', title: '访谈', durationMs: 1000 }
  let seeded = false
  const { Panel, storage } = await loadPanel(value => {
    if (seeded || !Array.isArray(value)) return value
    seeded = true
    return [recording]
  })
  storage.set('realvoice:workbench', JSON.stringify({ page: 'review', selectedId: recording.id }))
  const pane = findComponent(Panel({ sessionId: 'session-test' }), 'TranscriptPane')[0]
  let edit
  const view = (revision, text) => {
    const segments = [{ id: 'same', startMs: 0, endMs: 500, text }]
    return pane.type({ ...pane.props, transcript: { status: 'done', revision, segments }, filteredSegments: segments,
      edit, setEdit: next => { edit = next } })
  }
  const correct = tree => findComponent(tree, 'button').find(b => b.props.title === '校对这一段')
  correct(view(4, '原文')).props.onClick()
  assert.deepEqual({ ...edit }, { recordingId: recording.id, segmentId: 'same', expectedRevision: 4, text: '原文' })
  const editor = view(4, '原文')
  assert.equal(correct(editor).props.disabled, true)
  findComponent(editor, 'textarea')[0].props.onChange({ target: { value: '本地校对' } })
  const latest = view(5, '新版')
  const old = findComponent(latest, 'textarea').find(el => el.props['aria-label'] === '未保存的校对稿')
  assert.equal(old.props.readOnly, true)
  assert.equal(old.props.value, '本地校对')
  assert.equal(correct(latest).props.disabled, true)
  assert.ok(collectText(latest).includes('新版'))
  findComponent(latest, 'button').find(el => el.children.includes('关闭旧稿')).props.onClick()
  correct(view(5, '新版')).props.onClick()
  assert.equal(edit.expectedRevision, 5)
  assert.equal(edit.text, '新版')
})

test('a recording can open analysis directly, with a shared player and its own model settings link', async () => {
  const recording = { id: 'rec-1', title: '样例', durationMs: 46000 }
  const { Panel, storage } = await loadPanel()
  const key = 'realvoice:workbench:sidebar'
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
  const options = analysis.type(analysis.props)
  assert.equal(findComponent(options, 'VoiceToggle')[0].props.label, '自动复听核对')
  assert.equal(visibleComponents(options, 'VoiceToggle').length, 0)
  const actions = visibleComponents(options, 'button').flatMap(b => collectText(b))
  assert.ok(actions.includes('本机原声分析') && actions.includes('本机证据分析') && actions.includes('查关键词'))
  assert.ok(!actions.includes('说话人分段') && !actions.includes('按语义查找'))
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
