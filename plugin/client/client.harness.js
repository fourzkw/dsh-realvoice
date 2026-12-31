window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.harness.js',
  factory() {
    return { create }
    function create({ React, h, API, styles, useSection, sessionPath, request, jsonPost, formatDuration, voiceRuntime }) {
      const { useEffect, useState, useRef } = React
      const local = value => /^http:\/\/127\.0\.0\.1:\d{1,5}\/#[\w-]{43}$/.test(value)
      function HostPanel({ sessionId, surface, target }) {
        const initial = useRef(target || { page: 'studio' })
        const [view, select] = useState('studio')
        const [attempt, reconnect] = useState(0)
        const [link, setLink] = useState()
        const [waiting, setWaiting] = useState(true)
        const [error, fail] = useState('')
        const frame = useRef(null)
        const queued = useRef(null)
        const ready = useRef(false)
        useEffect(() => {
          const controller = new AbortController()
          const { signal } = controller
          fail('')
          setWaiting(true)
          ready.current = false
          setLink(null)
          request('/open', jsonPost(initial.current, signal)).then(result => {
            if (!local(result?.url)) throw Error('RealVoice 工作台地址无效。')
            if (!signal.aborted) setLink(result)
          }).catch(err => { if (!signal.aborted) fail(err.message) })
          return () => controller.abort()
        }, [attempt])
        useEffect(() => {
          if (!link) return
          const origin = new URL(link.url).origin
          // A blocked iframe can fire load even when Chromium rendered no
          // document. Only the authenticated workbench can confirm readiness.
          const timer = setTimeout(() => {
            if (!ready.current) fail('工作台未响应。请点击右上角的 ↻ 重新连接，或运行 realvoice studio 在浏览器中打开。')
          }, 15000)
          const receive = event => {
            if (event.origin !== origin || event.source !== frame.current?.contentWindow || event.data !== 'realvoice:ready') return
            ready.current = true
            clearTimeout(timer)
            setWaiting(false)
            fail('')
            if (queued.current) event.source.postMessage(queued.current, origin)
            queued.current = null
          }
          window.addEventListener('message', receive)
          frame.current?.contentWindow?.postMessage('realvoice:ping', origin)
          return () => { clearTimeout(timer); window.removeEventListener('message', receive) }
        }, [link])
        function activate(id, target, options) {
          const child = frame.current?.contentWindow
          if (id === 'studio') {
            voiceRuntime.suspend()
            if (target) {
              const data = { type: 'realvoice:navigate', page: target, ...options }
              if (ready.current && child) child.postMessage(data, new URL(link.url).origin)
              else queued.current = data
            }
          } else if (child) child.postMessage('realvoice:pause', new URL(link.url).origin)
          select(id)
        }
        const item = (id, label) => h('button', { type: 'button',
          style: { ...styles.workspaceTab, ...(view === id ? styles.workspaceTabActive : {}), minWidth: 0, padding: '5px 9px' },
          'aria-pressed': view === id, onClick: () => activate(id) }, label)
        const mcp = link?.mcp
        const warning = mcp?.owner === 'existing' ? '已有名为 realvoice 的 MCP，请确认指向同一资料库。'
          : mcp && ['unavailable', 'failed', 'disabled'].includes(mcp.state) ? 'MCP 未连接，请检查 DSH 的 MCP 服务和本机 Node.js。' : ''
        return h('div', { style: { ...styles.root, flexDirection: 'column' }, 'data-realvoice-host': surface },
          h('div', { style: { ...styles.buttonRow, gap: 4, margin: 0, padding: '6px 8px' } },
            item('studio', '工作台'), item('voice', 'DSH 语音'), item('session', sessionId ? '会话与历史' : 'DSH 历史'),
            h('span', { style: styles.spacer }),
            h('button', { type: 'button', title: '重新连接工作台', 'aria-label': '重新连接工作台',
              style: styles.iconButton, onClick: () => { activate('studio'); reconnect(n => n + 1) } }, '↻')),
          warning ? h('div', { role: 'status', style: styles.noticeCard }, warning) : null,
          view === 'studio' && error ? h('p', { role: 'alert', style: styles.inlineError }, error) : null,
          view === 'studio' && waiting && !error ? h('p', { role: 'status', style: styles.muted }, '正在连接本机工作台…') : null,
          link ? h('iframe', { key: link.url, ref: frame, title: 'RealVoice', src: link.url, referrerPolicy: 'no-referrer',
            allow: 'clipboard-write', hidden: view !== 'studio', style: { flex: 1, width: '100%', minHeight: 0, border: 0 } })
            : null,
          view === 'voice' ? h(HostVoice, { sessionId, wide: surface === 'main', activate }) : null,
          view === 'session' ? h(HostLibrary, { sessionId, activate }) : null)
      }

      function HostVoice({ sessionId, wide, activate }) {
        const [registry, set] = useState(null)
        const [error, fail] = useState('')
        const [tick, reload] = useState(0)
        const { components, placeholder } = useSection('voice')
        useEffect(() => {
          const controller = new AbortController()
          request('/voice/engines', { signal: controller.signal }).then(set)
            .catch(err => { if (!controller.signal.aborted) fail(err.message) })
          return () => controller.abort()
        }, [tick])
        if (error) return h('p', { role: 'alert', style: styles.inlineError }, error)
        return components ? h(components.VoicePage, { sessionId, wide, registry, onRefresh: () => reload(n => n + 1),
          onManage: tab => activate('studio', 'models', { tab }), onVoices: () => activate('studio', 'voices') }) : placeholder
      }

      function HostLibrary({ sessionId, activate }) {
        const [items, set] = useState([])
        const [history, save] = useState([])
        const [busy, pending] = useState('')
        const [status, message] = useState('')
        const signal = useRef(null)
        useEffect(() => {
          const controller = new AbortController()
          signal.current = controller.signal
          const read = name => request(sessionPath('/' + name, sessionId), { signal: controller.signal })
          Promise.all([sessionId ? read('session-audio') : null, read('recordings'), read('tts/history')])
            .then(([media, recordings, tts]) => {
              if (controller.signal.aborted) return
              set(media?.items || [])
              save([...recordings.recordings, ...tts.records.filter(row => row.status === 'done').map(row => ({ ...row, speech: true }))])
            }).catch(e => { if (!controller.signal.aborted) message(e.message) })
          return () => controller.abort()
        }, [sessionId])
        function shareButton(id, source) {
          return h('button', { type: 'button', style: styles.button, disabled: !!busy,
            onClick: () => share(id, source) }, busy === id ? '正在导入…' : '导入共享工作台')
        }
        async function share(id, source) {
          pending(id)
          try {
            const asset = await request(sessionPath('/share', sessionId), jsonPost({ [source]: id }, signal.current))
            if (!signal.current.aborted) activate('studio', 'studio', { assetId: asset.id })
          } catch (e) { if (!signal.current.aborted) message(e.message) }
          finally { pending('') }
        }
        return h('div', { style: styles.pageScroll },
          h('p', { style: styles.fieldHint }, '点击导入后，其他客户端也能使用这份音频。字幕和会话信息保留在 DSH。'),
          sessionId ? h('section', { style: styles.settingsCard },
            h('strong', null, '当前会话附件'),
            items.length ? items.map(item => h('div', { key: item.attachmentId, style: styles.buttonRow },
              h('span', { style: { flex: 1, minWidth: 0, overflowWrap: 'anywhere' } }, item.name),
              shareButton(item.attachmentId, 'attachmentId'))) : h('p', { style: styles.muted }, '当前会话暂无音频附件。')) : null,
          status ? h('div', { role: 'status', style: styles.muted }, status) : null,
          h('section', { style: styles.settingsCard },
            h('strong', null, '旧版录音与配音 · ' + history.length),
            h('p', { style: styles.fieldHint }, '这些文件只保留在 DSH 中，未自动共享。'),
            history.map(row => h('details', { key: row.id, style: styles.details },
              h('summary', { style: styles.summary }, row.title, ' · ', formatDuration(row.durationMs)),
              h('audio', { controls: true, preload: 'none', style: styles.ttsAudio,
                src: API + sessionPath(row.speech ? '/tts/audio' : '/audio', sessionId, { id: row.id }) }),
              h('div', { style: styles.buttonRow },
                shareButton(row.id, row.speech ? 'synthesisId' : 'recordingId'),
                row.transcription?.status === 'done' ? h('a', {
                  href: API + sessionPath('/export', sessionId, { id: row.id, format: 'srt' }),
                }, '导出字幕') : null)))))
      }
      return { HostPanel }
    }
  },
})
