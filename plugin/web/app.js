// Keep the editor mounted while the local worker is unreachable. Only reads
// can be retried. A disconnected upload or synthesis may already be committed.
;(() => {
  const node = document.getElementById('app')
  const banner = document.getElementById('connection')
  const retry = banner.querySelector('button')
  const api = '/api/audio-workbench'
  const storageKey = 'realvoice.resume'
  const standalone = window.parent === window
  let ticket = location.hash.slice(1)
  history.replaceState(null, '', '/')
  let auth, resume, renewing, revision, timer, lastGrant
  let mounted = false, checking = false, interrupted = false, failures = 0
  const needsAccess = new Error('authorization')
  const grantPattern = /^[\w-]{43}\.\d{1,15}\.[\w-]{43}$/
  function savedGrant() {
    try { return sessionStorage.getItem(storageKey) || (standalone && localStorage.getItem(storageKey)) }
    catch { return null }
  }
  function notify() {
    window.dispatchEvent(new Event('realvoice:change'))
  }
  function authorize() {
    return renewing ??= handshake().finally(() => { renewing = undefined })
  }
  async function handshake() {
    const open = async (path, header, value) => fetch(path, {
      method: 'POST', headers: { [header]: value }, credentials: 'omit',
      redirect: 'error', signal: AbortSignal.timeout(8000),
    })
    let response
    if (/^[\w-]{43}$/.test(ticket)) {
      response = await open('/session', 'x-realvoice-ticket', ticket)
      ticket = ''
    }
    if (!response || response.status === 401) {
      resume ||= savedGrant()
      if (!grantPattern.test(resume)) throw needsAccess
      response = await open('/resume', 'x-realvoice-resume', resume)
    }
    if (response.status === 401) {
      resume = null
      try { sessionStorage.removeItem(storageKey) } catch {}
      throw needsAccess
    }
    if (!response.ok) throw Error('No service')
    const next = await response.json()
    if (!next.access || !next.media || !grantPattern.test(next.resume)) throw Error('Invalid session')
    auth = next
    resume = next.resume
    lastGrant = Date.now()
    try {
      sessionStorage.setItem(storageKey, resume)
      if (standalone) localStorage.setItem(storageKey, resume)
    } catch { /* This tab can still reconnect with its in-memory grant. */ }
    if (mounted) interrupted = true
  }
  async function request(path, init = {}) {
    const headers = new Headers(init.headers)
    const send = () => {
      headers.set('authorization', 'Bearer ' + auth.access)
      return fetch(api + path, { ...init, headers, redirect: 'error', credentials: 'omit' })
    }
    const before = auth
    const result = await send()
    if (result.status !== 401) return result
    if (before === auth) await authorize()
    if (!['GET', 'HEAD'].includes((init.method || 'GET').toUpperCase())) return result
    return send()
  }
  async function mount() {
    const web = {
      api, request, media: '/media/' + auth.media, version: auth.version,
      authorize: xhr => xhr.setRequestHeader('authorization', 'Bearer ' + auth.access),
      page: auth.page, recordingId: auth.recordingId, projectId: auth.projectId,
    }
    // The local adapter only accepts the public presentation chunks.
    const modules = new Map()
    window.__ModuleLoader__ = {
      load({ chunk, factory }) { modules.set(chunk, factory()) },
    }
    async function load(name) {
      const file = 'client.' + name + '.js'
      if (!modules.has(file)) await import('/client/' + file)
      return modules.get(file)
    }
    const names = ['workbench', 'recordings', 'review', 'settings', 'models', 'media', 'studio', 'voices', 'tts']
    const sections = Object.fromEntries(names.map(name => [name, () => load(name)]))
    const { create } = await load('ui')
    const { h, Panel } = create({ React: window.React, web, sections })
    // Only the enclosing local host can request a page change. No URL,
    // credentials, audio or editing operations cross the frame boundary.
    if (window.parent !== window) web.onNavigate = navigate => {
      function receive({ source, origin, data }) {
        if (source !== window.parent || (origin !== 'dsh-app://app' && !/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin))) return
        if (data === 'realvoice:ping') {
          source.postMessage('realvoice:ready', origin)
          return
        }
        if (data === 'realvoice:pause') {
          for (const media of document.querySelectorAll('audio')) media.pause()
        } else if (data?.type === 'realvoice:navigate' && ['studio', 'voices', 'models'].includes(data.page)) {
          const assetId = data.page === 'studio' && typeof data.assetId === 'string' && /^[a-f0-9-]{36}$/.test(data.assetId) ? data.assetId : undefined
          const tab = data.page === 'models' && ['tts', 'asr'].includes(data.tab) ? data.tab : undefined
          navigate(data.page, assetId, tab)
          if (assetId) window.dispatchEvent(new Event('realvoice:change'))
        }
      }
      window.addEventListener('message', receive)
      window.parent.postMessage('realvoice:ready', '*')
      return () => window.removeEventListener('message', receive)
    }
    const root = window.ReactDOM.createRoot(node)
    root.render(h(Panel, { surface: 'main' }))
    mounted = true
  }

  function show(text) {
    banner.hidden = !text || !mounted
    if (!text) return
    const label = mounted ? banner.querySelector('span') : node.querySelector('p')
    if (label) label.textContent = text
    if (!mounted) node.querySelector('main')?.append(retry)
  }
  async function check() {
    if (checking) return
    checking = retry.disabled = true
    clearTimeout(timer)
    try {
      if (!auth || Date.now() - lastGrant >= 24 * 60 * 60_000) await authorize()
      const response = await request('/health', { signal: AbortSignal.timeout(8000) })
      if (!response.ok) throw Error('No service')
      const data = await response.json()
      const changed = revision !== undefined && (revision !== data.revision || interrupted)
      revision = data.revision
      if (!mounted) {
        banner.append(retry)
        await mount()
      }
      show('')
      failures = 0
      interrupted = false
      if (changed) notify()
    } catch (error) {
      interrupted = true
      if (error === needsAccess) {
        show(standalone ? '请从会话打开 RealVoice，或运行 realvoice studio 授权此浏览器。' : '请点击宿主面板的 ↻ 重新授权工作台。')
        return
      }
      failures++
      show(failures > 2 ? '正在重连。若服务已停止，请运行 realvoice start。' : '连接中断，正在自动重连…')
    } finally { checking = retry.disabled = false }
    const delay = failures ? Math.min(15000, 1000 * 2 ** Math.min(4, failures - 1)) : document.hidden ? 25000 : 5000
    timer = setTimeout(check, delay)
  }
  retry.onclick = check
  window.addEventListener('online', check)
  window.addEventListener('storage', event => {
    if (event.key === storageKey && event.newValue && !mounted) void check()
  })
  window.addEventListener('pageshow', event => { if (event.persisted) void check() })
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void check() })
  window.addEventListener('hashchange', () => {
    if (/^#[\w-]{43}$/.test(location.hash)) location.reload()
  })
  void check()
})()
