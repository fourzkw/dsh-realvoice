window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.workbench.js',
  factory() {
    return { create }

    function create({
      React, h, API, SAMPLE_RATE, MAX_IMPORT_BYTES, MAX_RECORDING_MS, TOO_LARGE_MESSAGE,
      TOO_LONG_MESSAGE, LINE_STRONG, LINK, styles, iconGear, useSection, followUnavailable,
      confirmCloudUse, useEngineCatalog, request, encodeWav, describeError, displayText, formatClock,
      voiceRuntime, voiceIcon,
    }) {
      const { useCallback, useEffect, useState, useMemo, useRef } = React

      function Workspace({ surface, sessionId = '' }) {
        const initialWorkspace = useMemo(() => readWorkspaceState(surface), [surface])
        const initialDraft = useMemo(() => synthesisDraft, [])

        const rootRef = useRef(null)
        const [recordings, setRecordings] = useState([])
        const [selectedId, setSelectedId] = useState(initialWorkspace?.selectedId || '')
        const [page, setPage] = useState(() => {
          const saved = initialWorkspace?.page
          return Object.hasOwn(pageNames, saved) ? saved : 'voice'
        })
        const [returnPage, setReturnPage] = useState(() => {
          const saved = initialWorkspace?.returnPage
          return taskPages.includes(saved) || saved === 'review' ? saved : 'voice'
        })
        const [modelTarget, setModelTarget] = useState({ tab: 'all' })
        const [review, setReview] = useState({})
        const [loaded, setLoaded] = useState(false)

        const [status, setStatus] = useState('')
        const [error, setError] = useState('')
        const [layout, setLayout] = useState(surface === 'main' ? 'wide' : 'compact')
        const rail = layout !== 'compact'
        const wide = layout === 'wide'

        const [engine, setEngine] = useState(() => {
          const saved = initialWorkspace?.engine
          return typeof saved === 'string' && saved && saved !== 'deepseek' ? saved : 'sensevoice'
        })

        const [rootInfo, setRootInfo] = useState(null)
        const [settings, setSettings] = useState(null)
        const [settingsBusy, setSettingsBusy] = useState('')

        const [pathEditing, setPathEditing] = useState(false)
        const [pathDraft, setPathDraft] = useState('')

        const { registry, refresh: refreshRegistry, error: registryError } = useEngineRegistry(!['recordings', 'settings'].includes(page))

        const [creatorProvider, setCreatorProvider] = useState(initialDraft.creatorProvider ?? '')

        const creator = creatorProvider || 'v5turbo'

        const confirmUpload = useUploadConfirmation(page, selectedId, engine, creator)

        const selected = useMemo(() => recordings.find((item) => item.id === selectedId) || null, [recordings, selectedId])

        const requestJson = useCallback(async (path, init) => request(path, init), [])

        const load = useCallback(async () => {
          setError('')
          try {
            const body = await requestJson('/recordings')
            // Older Host builds answered with a bare array; keep working until the app restarts.
            const next = Array.isArray(body) ? body : (Array.isArray(body?.recordings) ? body.recordings : [])
            setRecordings(next)
            setRootInfo(body?.root || null)
            setSelectedId((current) => {
              if (next.some((item) => item.id === current)) return current
              const saved = initialWorkspace?.selectedId
              if (saved && next.some((item) => item.id === saved)) return saved
              return ''
            })
          } catch (loadError) {
            setError(loadError?.message || String(loadError))
          } finally {
            setLoaded(true)
          }
        }, [initialWorkspace, requestJson])

        const loadSettings = useCallback(async () => {
          try {
            const body = await requestJson('/settings')
            setSettings(body)
          } catch (settingsError) {
            // The running Host may predate the settings routes; the panel still works
            // with the default location until DSH Desktop is restarted.
            setSettings({ unavailable: true, message: settingsError?.message || String(settingsError) })
          }
        }, [requestJson])

        const { fileRef, busy, uploadProgress, sessionAudio, attachingId, dropActive, loadSessionAudio,
          onPick, importSessionAudio, onDragEnter, onDragOver, onDragLeave, onDrop } =
          useRecordingImport({ sessionId, page, setPage, setSelectedId, setStatus, setError, load })
        const { asrEngine, modelStorage, modelBusy, loadAsrStatus, loadStorage, loadModelStorage,
          applyModelDir, migrateModels, pickModelDir } = useModelStorage({ loadSettings, setError, setStatus })
        const { ttsStatus, loadTtsStatus, ttsEngineBusy, saveTtsConfig, checkEngine, refreshCatalog,
          ttsHistory, loadTtsHistory, creatorCatalog, dialogue, setDialogue, roles, setRoles, gap, setGap,
          ttsText, setTtsText, ttsTitle, setTtsTitle, ttsModelId, setTtsModelId, ttsVoiceId, setTtsVoiceId,
          ttsSpeed, setTtsSpeed, ttsSending, synthesizeTts, cancelTts, deleteTts, reuseTts, openTtsWithSegment } =
          useSynthesis({ page, setPage, setError, setStatus, registry, refreshRegistry, initialDraft,
            creatorProvider, setCreatorProvider, creator, confirmUpload, selected })
        const section = useSection(page)
        const needsLibrary = ['recordings', 'voices', 'review'].includes(page)
        const needsSettings = ['settings', 'recordings'].includes(page)
        useEffect(() => { if (needsLibrary) void load() }, [load, needsLibrary])
        useEffect(() => { if (needsSettings) void loadSettings() }, [loadSettings, needsSettings])

        // The workbench keeps the selected page and recording when the host
        // remounts the pane (for example after switching sidebar tabs).
        useEffect(() => {
          if (page === 'settings') return
          writeWorkspaceState(surface, { page, selectedId, engine, returnPage: page === 'models' ? returnPage : undefined })
        }, [surface, engine, page, selectedId, returnPage])

        useEffect(() => {
          const element = rootRef.current
          if (surface !== 'main' || !element || typeof ResizeObserver === 'undefined') return
          const observer = new ResizeObserver((entries) => {
            const measured = entries[0]?.contentRect?.width
            if (measured > 0) setLayout(measured >= 900 ? 'wide' : measured >= 660 ? 'rail' : 'compact')
          })
          observer.observe(element)
          return () => observer.disconnect()
        }, [surface])

        useEffect(() => {
          if (page !== 'review' || !loaded) return
          if (!selectedId || !recordings.some((item) => item.id === selectedId)) setPage('recordings')
        }, [loaded, page, recordings, selectedId])

        // Coming back to the tab should show recordings imported meanwhile —
        // previously the list only refreshed when the panel remounted.
        useEffect(() => {
          const refresh = () => {
            if (document.hidden) return
            if (needsLibrary) void load()
            if (needsSettings) void loadSettings()
            if (page === 'tts') void loadTtsHistory()
            refreshRegistry()
          }
          window.addEventListener('focus', refresh)
          document.addEventListener('visibilitychange', refresh)
          return () => {
            window.removeEventListener('focus', refresh)
            document.removeEventListener('visibilitychange', refresh)
          }
        }, [load, loadSettings, loadTtsHistory, page, needsLibrary, needsSettings, refreshRegistry])

        useEffect(() => {
          if (!status) return undefined
          const timer = setTimeout(() => setStatus(''), 4200)
          return () => clearTimeout(timer)
        }, [status])

        const deleteRecording = useCallback(async (recording) => {
          const target = recording || selected
          if (!target) return
          if (!window.confirm(`从当前录音库删除「${target.title}」及其转写与关联资料？`)) return
          try {
            await requestJson('/recordings/delete', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id: target.id }),
            })
            await load()
          } catch (deleteError) {
            setError(deleteError?.message || String(deleteError))
          }
        }, [load, requestJson, selected, selectedId])

        const applyDirectory = useCallback(async (dataDir) => {
          setSettingsBusy('save')
          setError('')
          try {
            const body = await requestJson('/settings', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ dataDir }),
            })
            setSettings(body)
            setPathEditing(false)
            setPathDraft(body?.effective?.path || '')
            setStatus('资料库目录已更新')
            setLoaded(false)
            setRecordings([])
          } catch (saveError) {
            setError(saveError?.message || String(saveError))
          } finally {
            setSettingsBusy('')
          }
        }, [requestJson])

        const chooseDirectory = useCallback(async () => {
          setSettingsBusy('pick')
          setError('')
          try {
            const picked = await requestJson('/settings/picker', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: '{}',
            })
            if (picked?.path) await applyDirectory(picked.path)
          } catch (pickError) {
            const message = pickError?.message || String(pickError)
            if (message.includes('系统目录选择')) setPathEditing(true)
            else setError(message)
          } finally {
            setSettingsBusy('')
          }
        }, [applyDirectory, requestJson])

        function navigate(next, target) {
          if (next === page) return
          setError('')
          if (next === 'settings' || next === 'models') {
            if (page !== 'settings' && page !== 'models') setReturnPage(page)
            if (next === 'models') setModelTarget(target || { tab: 'all' })
            else {
              setPathDraft(settings?.effective?.path || '')
              setPathEditing(false)
            }
          }
          setPage(next)
        }
        const openModels = (tab, id, edit = false) => navigate('models', { tab, id, edit })

        const openRecording = useCallback((recording, tab = 'transcript') => {
          if (!recording) return
          setReview({ recordingId: recording.id, sessionId, tab })
          setSelectedId(recording.id)
          setPage('review')
          setError('')
        }, [sessionId])

        return h('div', {
          ref: rootRef,
          'data-realvoice': surface, 'data-layout': rail ? 'rail' : 'compact',
          style: { ...styles.root, flexDirection: rail ? 'row' : 'column',
            ...(rail ? { '--rv-card-padding': '16px 18px', '--rv-heading-size': '15px', '--rv-note-size': '12px' } : {}) },
          onPlayCapture: event => {
            if (event.target?.tagName === 'AUDIO') voiceRuntime.suspend()
          },
          onDragEnter, onDragOver, onDragLeave, onDrop,
        },
          rail ? h(WorkspaceNav, { page, rail, onNavigate: navigate }) : null,
          h('div', { style: { ...styles.workspaceContent, ...(rail ? { padding: '0 12px' } : {}) } },
            h(WorkspaceHeader, {
              page, rail, busy, uploadProgress, onNavigate: navigate,
              onBack: () => navigate(page === 'review' ? 'recordings' : returnPage),
              onImport: () => fileRef.current?.click(),
            }),
            !rail ? h(WorkspaceNav, { page, onNavigate: navigate }) : null,
            h('input', {
              ref: fileRef, type: 'file', accept: 'audio/*,.wav,.mp3,.m4a,.aac,.ogg,.flac',
              style: { display: 'none' }, onChange: onPick,
            }),
            busy && uploadProgress > 0
              ? h('div', { style: styles.progressTrack }, h('div', { style: { ...styles.progressFill, width: `${Math.round(uploadProgress * 100)}%` } }))
              : null,
            error
              ? h('div', { style: styles.banner, role: 'alert' },
                  h('span', { style: styles.bannerText }, error),
                  h('button', { type: 'button', style: styles.bannerClose, title: '关闭提示', onClick: () => setError('') }, '×'),
                )
              : null,
            registryError ? h('div', { style: styles.banner, role: 'alert' },
              h('span', { style: styles.bannerText }, registryError),
              h('button', { type: 'button', style: styles.button, onClick: refreshRegistry }, '重新检测'),
            ) : null,
            status ? h('div', { style: styles.statusLine }, status) : null,
            renderPage(),
            dropActive && page === 'recordings'
              ? h('div', { style: styles.dropOverlay },
                  h('div', { style: styles.dropTitle }, '松开以导入'),
                  h('div', { style: styles.dropText }, '会自动转成 16 kHz 单声道 WAV'),
                )
              : null,
          ),
        )

        function renderPage() {
          if (!section.components) return section.placeholder
          const { ReviewWorkspace, SettingsPane, EngineManagement, VoicePage, TtsPage, VoicesPage, RecordingsPage } = section.components
          if (page === 'review') return h(ReviewWorkspace, { sessionId, selectedId, setSelectedId, selected, setPage, review, setReview,
            recordings, loaded, registry, engine, setEngine, confirmUpload, openModels, openTtsWithSegment, setError, rootInfo })
          if (page === 'settings') return h(SettingsPane, {
            settings,
            busy: settingsBusy,
            pathEditing,
            pathDraft,
            setPathDraft,
            setPathEditing,
            onPick: () => void chooseDirectory(),
            onSave: value => void applyDirectory(value),
            onReset: () => void applyDirectory(''),
            onModelStorage: () => navigate('models', { tab: 'asr', storage: true }),
          })
          if (page === 'models') return h(EngineManagement, {
            target: modelTarget, wide, registry, ttsStatus, onLoadTts: loadTtsStatus,
            ttsBusy: ttsEngineBusy,
            onSaveTts: saveTtsConfig,
            onCheckTts: () => void checkEngine(),
            asrStatus: asrEngine, onLoadAsr: loadAsrStatus,
            onLoadStorage: loadStorage,
            storageProps: { storage: modelStorage, busy: modelBusy, canPick: settings?.picker === 'native',
              onPick: pickModelDir, onSave: applyModelDir, onMigrate: migrateModels, onRefresh: loadModelStorage },
            onAsrSaved: refreshRegistry,
            onEnginesChanged: () => { refreshRegistry(); refreshCatalog(n => n + 1) },
          })
          if (page === 'voice') return h(VoicePage, { sessionId, registry, wide, onManage: openModels, onVoices: () => setPage('voices'),
            onRefresh: refreshRegistry })
          if (page === 'recordings') return h(RecordingsPage, {
            recordings,
            loaded,
            rootInfo,
            sessionAudio,
            attachingId,
            busy,
            onOpen: openRecording,
            onDelete: (recording) => void deleteRecording(recording),
            onRefresh: () => { void load(); void loadSettings(); void loadSessionAudio() },
            onImport: () => fileRef.current?.click(),
            onImportAttachment: (item) => void importSessionAudio(item),
          })
          if (page === 'tts') return h(TtsPage, {
            registry, status: creatorCatalog, onManage: () => openModels('tts', creator),
            creator, dialogue, setDialogue, roles, setRoles, gap, setGap,
            onUseConversationVoice: async () => {
              try {
                const { settings: chosen } = await voiceRuntime.for().profile()
                if (!chosen.provider) throw new Error(followUnavailable)
                const catalog = await requestJson(`/tts?provider=${chosen.provider}`)
                if (!catalog.engine?.available) throw new Error(catalog.engine?.message || '对话音色暂不可用。')
                const target = chosen.voiceId || catalog.voices?.[0]?.id
                if (!target || !catalog.voices.some(v => v.id === target)) throw new Error('对话音色已失效，请在「语音交互」中重选。')
                if (chosen.modelId && !catalog.engine.models?.includes(chosen.modelId)) throw new Error('对话模型已失效，请在「语音交互」中重选。')
                setCreatorProvider(chosen.provider)
                setTtsVoiceId(target)
                setTtsModelId(chosen.modelId || catalog.engine.defaultModel || catalog.engine.models?.[0] || '')
                setTtsSpeed(chosen.provider === 'deepseek' ? 1 : chosen.speed)
                setDialogue(false)
                setError('')
              } catch (err) { setError(err.message) }
            },
            onCreator: next => {
              setCreatorProvider(next)
              setTtsVoiceId('')
              setTtsModelId('')
              setTtsSpeed(undefined)
              setRoles({})
            },
            onRefreshCatalog: () => { refreshRegistry(); refreshCatalog(n => n + 1) },
            history: ttsHistory,
            text: ttsText,
            setText: setTtsText,
            title: ttsTitle,
            setTitle: setTtsTitle,
            modelId: ttsModelId,
            setModelId: setTtsModelId,
            voiceId: ttsVoiceId,
            setVoiceId: setTtsVoiceId,
            speed: ttsSpeed,
            setSpeed: setTtsSpeed,
            sending: ttsSending,
            wide,
            onSynthesize: lines => void synthesizeTts(lines),
            onCancel: (record) => void cancelTts(record),
            onDelete: (record) => void deleteTts(record),
            onReuse: reuseTts,
            onRetry: record => void synthesizeTts(null, record.id),
            onCheck: () => void checkEngine(),
            onConfigure: () => openModels('tts', 'configured', true),
            onOpenVoices: () => setPage('voices'),
            checking: Boolean(ttsEngineBusy),
          })
          if (page === 'voices') return h(VoicesPage, {
            recordings, selectedId, onImport: () => setPage('recordings'),
            registry, onRefresh: refreshRegistry, onManage: id => openModels('tts', id),
            onUse: (provider, id) => {
              setCreatorProvider(provider)
              setTtsVoiceId(id)
              setTtsModelId('')
              setTtsSpeed(1)
              setDialogue(false)
              setRoles({})
              setPage('tts')
            },
          })

          return null
        }
      }

      // ---------------------------------------------------------------------
      // Workspace pages

      const pageNames = {
        voice: '语音交互', recordings: '录音与分析', tts: '语音合成', voices: '音色库',
        models: '模型管理', settings: '设置', review: '回听与校对',
      }
      const taskPages = ['voice', 'recordings', 'tts', 'voices']
      const navIcons = {
        recordings: 'M3 5h6l2 3h10v11H3zM7 12v3m3-4v5m3-4v3m3-2v1',
        tts: 'M3 5h11M3 10h8M3 15h5M13 10l8 5-8 5z',
        voices: 'M8 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 20c0-7 12-7 12 0M16 10v4m3-7v10m3-7v4',
        models: 'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3m-6 14v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
      }

      function navIcon(id) {
        if (id === 'settings') return iconGear
        if (id === 'voice') return voiceIcon('wave', 17)
        return h('svg', { viewBox: '0 0 24 24', width: 17, height: 17, fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        }, h('path', { d: navIcons[id] }))
      }

      function WorkspaceNav({ page, rail, onNavigate }) {
        const item = id => {
          const active = id === (page === 'review' ? 'recordings' : page)
          return h('button', {
            key: id, type: 'button', 'aria-current': active ? 'page' : undefined,
            style: { ...(rail ? styles.railItem : styles.workspaceTab), ...(active ? styles.workspaceTabActive : {}) },
            onClick: () => onNavigate(id),
          }, rail ? navIcon(id) : null, pageNames[id])
        }
        return h('nav', { style: rail ? styles.workspaceRail : styles.workspaceNav, 'aria-label': 'RealVoice · 真声' },
          rail ? h('div', { style: styles.wordmark },
            h('span', { style: { display: 'flex', color: LINK } }, voiceIcon('wave', 22)), 'RealVoice') : null,
          taskPages.map(item),
          rail ? h(React.Fragment, null,
            h('div', { style: { borderTop: '1px solid ' + LINE_STRONG, margin: '9px 8px' } }),
            item('models'), h('div', { style: styles.spacer }), item('settings'),
          ) : null,
        )
      }

      function WorkspaceHeader({ page, rail, onNavigate, onBack, onImport, busy, uploadProgress }) {
        const shortcut = id => h('button', {
          type: 'button', style: { ...styles.iconButton, ...(id === page ? styles.workspaceTabActive : {}) },
          title: pageNames[id], 'aria-label': pageNames[id], 'aria-current': id === page ? 'page' : undefined,
          onClick: () => onNavigate(id),
        }, navIcon(id))
        return h('div', { style: { ...styles.header, ...(rail ? { minHeight: 60 } : {}) } },
          h('div', { style: styles.heading },
            ['review', 'models', 'settings'].includes(page) ? h('button', {
              type: 'button', style: styles.iconButton, title: '返回', 'aria-label': '返回', onClick: onBack,
            }, '←') : null,
            h('h2', { style: { ...styles.title, fontSize: rail ? 18 : 13 } }, pageNames[page]),
          ),
          h('div', { style: styles.headerActions },
            page === 'recordings' ? h('button', {
              type: 'button', style: { ...styles.importButton, ...(busy ? styles.disabled : {}) },
              disabled: busy, onClick: onImport,
            }, busy ? (uploadProgress ? `上传 ${Math.round(uploadProgress * 100)}%` : '处理中…') : '导入录音') : null,
            !rail ? shortcut('models') : null,
            !rail ? shortcut('settings') : null,
          ),
        )
      }

      async function fileToCanonicalWav(file) {
        if (file.size > MAX_IMPORT_BYTES) throw new Error(TOO_LARGE_MESSAGE)
        const probedSeconds = await probeAudioDuration(file)
        if (probedSeconds && probedSeconds * 1000 > MAX_RECORDING_MS) throw new Error(TOO_LONG_MESSAGE)
        const source = await file.arrayBuffer()
        let decoded
        try {
          const probe = new OfflineAudioContext(1, 1, SAMPLE_RATE)
          decoded = await probe.decodeAudioData(source)
        } catch {
          throw new Error('无法解码这个音频文件；请换成 WAV、MP3 或 M4A。')
        }
        if (!decoded || !decoded.duration || !Number.isFinite(decoded.duration)) {
          throw new Error('音频时长为空，无法导入。')
        }
        if (decoded.duration * 1000 > MAX_RECORDING_MS) throw new Error(TOO_LONG_MESSAGE)
        const frames = Math.max(1, Math.ceil(decoded.duration * SAMPLE_RATE))
        const offline = new OfflineAudioContext(1, frames, SAMPLE_RATE)
        const node = offline.createBufferSource()
        node.buffer = decoded
        node.connect(offline.destination)
        node.start(0)
        const rendered = await offline.startRendering()
        const samples = rendered.getChannelData(0)
        return {
          blob: encodeWav(samples),
          peaks: computePeaks(samples, 360),
          durationMs: Math.round((samples.length / SAMPLE_RATE) * 1000),
        }
      }

      // Read container metadata before decodeAudioData allocates the full PCM
      // buffer. Some containers expose no reliable metadata, so decoding still
      // performs the authoritative duration check.
      function probeAudioDuration(file) {
        if (typeof Audio !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
          return Promise.resolve(null)
        }
        let objectUrl
        try {
          objectUrl = URL.createObjectURL(file)
        } catch {
          return Promise.resolve(null)
        }
        return new Promise((resolve) => {
          let audio
          try {
            audio = new Audio()
          } catch {
            URL.revokeObjectURL(objectUrl)
            resolve(null)
            return
          }
          let settled = false
          let timer
          const finish = (seconds) => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            audio.removeEventListener('loadedmetadata', onMetadata)
            audio.removeEventListener('error', onError)
            try {
              audio.removeAttribute('src')
              audio.load()
            } catch {
              // The temporary element is discarded below.
            }
            URL.revokeObjectURL(objectUrl)
            resolve(seconds)
          }
          const onMetadata = () => {
            finish(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null)
          }
          const onError = () => finish(null)
          timer = setTimeout(() => finish(null), 2500)
          audio.addEventListener('loadedmetadata', onMetadata, { once: true })
          audio.addEventListener('error', onError, { once: true })
          audio.preload = 'metadata'
          audio.src = objectUrl
        })
      }

      function computePeaks(samples, buckets) {
        const peaks = []
        const bucketSize = Math.max(1, Math.floor(samples.length / buckets))
        for (let bucket = 0; bucket < buckets; bucket += 1) {
          const start = bucket * bucketSize
          if (start >= samples.length) break
          const end = Math.min(samples.length, start + bucketSize)
          let peak = 0
          for (let i = start; i < end; i += 1) peak = Math.max(peak, Math.abs(samples[i]))
          peaks.push(Math.round(peak * 1000) / 1000)
        }
        return peaks
      }

      function uploadWav(fileName, wav, onProgress, source) {
        return new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest()
          const title = stripExtension(fileName) || '未命名录音'
          const query = new URLSearchParams({ title })
          if (source) {
            query.set('sessionId', source.sessionId)
            query.set('attachmentId', source.attachmentId)
            const abort = () => xhr.abort()
            source.signal.throwIfAborted()
            source.signal.addEventListener('abort', abort, { once: true })
            xhr.onloadend = () => source.signal.removeEventListener('abort', abort)
          }
          const url = API + '/recordings/import?' + query
          xhr.open('POST', url, true)
          xhr.setRequestHeader('content-type', 'audio/wav')
          xhr.setRequestHeader('x-audio-peaks', JSON.stringify(wav.peaks))
          xhr.upload.onprogress = (event) => {
            if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total)
          }
          xhr.onload = () => {
            let body = null
            try { body = JSON.parse(xhr.responseText) } catch { /* non-JSON gateway error */ }
            if (xhr.status >= 200 && xhr.status < 300 && body) resolve(body)
            else reject(new Error(describeError(body, xhr.status)))
          }
          xhr.onerror = () => reject(new Error('上传失败：无法连接本地服务。'))
          xhr.onabort = () => reject(new Error('上传已取消。'))
          xhr.send(wav.blob)
        })
      }

      const workspaceKey = 'dsh-realvoice:workbench'

      let synthesisDraft = {}
      const workspaceState = new Map()
      function readWorkspaceState(surface) {
        try {
          // Keep the legacy location until each surface has its own history.
          const raw = window.sessionStorage.getItem(workspaceKey + ':' + surface) || window.sessionStorage.getItem(workspaceKey)
          if (raw) return JSON.parse(raw)
        } catch { /* Keep the in-memory state in a sandboxed webview. */ }
        return workspaceState.get(surface)
      }

      function writeWorkspaceState(surface, value) {
        workspaceState.set(surface, value)
        try { window.sessionStorage.setItem(workspaceKey + ':' + surface, JSON.stringify(value)) } catch {}
      }

      function useRecordingImport({ sessionId, page, setPage, setSelectedId, setStatus, setError, load }) {
        const requestJson = request
        const activeAttachment = useRef(null)
        const currentSession = useRef(sessionId)
        currentSession.current = sessionId
        const fileRef = useRef(null)
        const [busy, setBusy] = useState(false)
        const [uploadProgress, setUploadProgress] = useState(0)
        const [attachmentList, setAttachmentList] = useState(null)
        const sessionAudio = sessionId && attachmentList?.owner === sessionId ? attachmentList.items : []
        const [attachingId, setAttachingId] = useState('')
        const [dropActive, setDropActive] = useState(false)
        const dropDepth = useRef(0)
        const loadSessionAudio = useCallback(async () => {
          if (!sessionId || currentSession.current !== sessionId) return
          try {
            const body = await requestJson('/session-audio?sessionId=' + encodeURIComponent(sessionId))
            if (currentSession.current === sessionId) {
              setAttachmentList({ owner: sessionId, items: Array.isArray(body?.items) ? body.items : [] })
            }
          } catch {
            if (currentSession.current === sessionId) setAttachmentList(null)
          }
        }, [requestJson, sessionId])

        useEffect(() => {
          setAttachmentList(null)
          if (sessionId && page === 'recordings') void loadSessionAudio()
        }, [loadSessionAudio, page, sessionId])
        useEffect(() => () => { activeAttachment.current?.abort() }, [sessionId])
        const importFile = useCallback(async (file) => {
          if (!file) return
          if (file.size > MAX_IMPORT_BYTES) {
            setError(TOO_LARGE_MESSAGE)
            return
          }
          setBusy(true)
          setError('')
          setUploadProgress(0)
          try {
            setStatus('正在解码并重采样到 16 kHz…')
            const wav = await fileToCanonicalWav(file)
            setStatus('正在上传…')
            const meta = await uploadWav(file.name, wav, (ratio) => {
              setUploadProgress(ratio)
              setStatus(`正在上传 ${Math.round(ratio * 100)}%`)
            })
            setStatus(`已导入「${meta.title}」`)
            await load()
            setSelectedId(meta.id)
            setPage('review')
          } catch (importError) {
            setError(importError?.message || String(importError))
            setStatus('')
          } finally {
            setBusy(false)
            setUploadProgress(0)
          }
        }, [load])

        const onPick = useCallback((event) => {
          const file = event.target.files && event.target.files[0]
          event.target.value = ''
          void importFile(file)
        }, [importFile])

        const importSessionAudio = useCallback(async (item) => {
          if (!item || !sessionId || currentSession.current !== sessionId) return
          const controller = new AbortController()
          activeAttachment.current = controller
          const { signal } = controller
          setAttachingId(item.attachmentId)
          setBusy(true)
          setError('')
          setUploadProgress(0)
          try {
            if (Number(item.bytes) > MAX_IMPORT_BYTES) throw new Error(TOO_LARGE_MESSAGE)
            setStatus(`正在读取会话附件「${item.name}」…`)
            const response = await fetch(`/api/audio-workbench/session-audio/file?sessionId=${encodeURIComponent(sessionId)}&attachmentId=${encodeURIComponent(item.attachmentId)}`, {
              credentials: 'same-origin', signal,
            })
            if (!response.ok) throw new Error(`附件读取失败（${response.status}）`)
            const blob = await response.blob()
            setStatus('正在解码并重采样到 16 kHz…')
            const wav = await fileToCanonicalWav(new File([blob], item.name || 'attachment.wav', { type: blob.type || 'application/octet-stream' }))
            signal.throwIfAborted()
            const meta = await uploadWav(item.name || '会话附件', wav, (ratio) => {
              setUploadProgress(ratio)
              setStatus(`正在导入会话附件 ${Math.round(ratio * 100)}%`)
            }, { sessionId, attachmentId: item.attachmentId, signal })
            signal.throwIfAborted()
            setStatus(`已从会话附件导入「${meta.title}」`)
            await load()
            setSelectedId(meta.id)
            setPage('review')
            await loadSessionAudio()
          } catch (attachError) {
            if (signal.aborted) { setStatus(''); return }
            setError(attachError?.message || String(attachError))
            setStatus('')
          } finally {
            if (activeAttachment.current === controller) activeAttachment.current = null
            setBusy(false)
            setAttachingId('')
            setUploadProgress(0)
          }
        }, [load, loadSessionAudio, sessionId])

        const onDragEnter = useCallback((event) => {
          if (page !== 'recordings' || !hasFiles(event)) return
          event.preventDefault()
          dropDepth.current += 1
          setDropActive(true)
        }, [page])

        const onDragOver = useCallback((event) => {
          if (page !== 'recordings' || !hasFiles(event)) return
          event.preventDefault()
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
        }, [page])

        const onDragLeave = useCallback(() => {
          dropDepth.current = Math.max(0, dropDepth.current - 1)
          if (dropDepth.current === 0) setDropActive(false)
        }, [])

        const onDrop = useCallback((event) => {
          if (page !== 'recordings' || !event.dataTransfer?.files?.length) return
          event.preventDefault()
          dropDepth.current = 0
          setDropActive(false)
          void importFile(event.dataTransfer.files[0])
        }, [importFile, page])
        return { fileRef, busy, uploadProgress, sessionAudio, attachingId, dropActive, loadSessionAudio,
          onPick, importSessionAudio, onDragEnter, onDragOver, onDragLeave, onDrop }
      }

      function useModelStorage({ loadSettings, setError, setStatus }) {
        const requestJson = request
        const [asrEngine, setAsrEngine] = useState(null)
        const [modelStorage, setModelStorage] = useState(null)
        const [modelBusy, setModelBusy] = useState('')
        // Model availability and the storage migration UI use the same ASR status.
        const asrRequest = useRef(0)
        const loadAsrStatus = useCallback(async (force = false) => {
          const sequence = ++asrRequest.current
          try {
            const body = await requestJson(force ? '/asr/check' : '/asr?probe=0', {
              method: force ? 'POST' : undefined,
            })
            if (sequence === asrRequest.current) setAsrEngine(body || null)
          } catch (statusError) {
            if (sequence === asrRequest.current) setAsrEngine({ unavailable: true, message: statusError?.message || String(statusError) })
          }
        }, [requestJson])

        // Model storage: where FunASR keeps its downloaded weights, plus the
        // migration that moves the models that are already on disk.
        const loadModelStorage = useCallback(async () => {
          try {
            const body = await requestJson('/asr/models')
            setModelStorage(body || null)
          } catch (storageError) {
            setModelStorage({ unavailable: true, message: storageError?.message || String(storageError) })
          }
        }, [requestJson])

        const applyModelDir = useCallback(async (modelDir, migrate = false) => {
          setModelBusy(migrate ? 'migrate' : 'save')
          setError('')
          try {
            const body = await requestJson('/asr/models', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ modelDir, migrate }),
            })
            setModelStorage(body || null)
            const movedCount = (body?.moved || []).reduce((sum, item) => sum + (item.moved?.length || 0), 0)
            setStatus(migrate
              ? (movedCount > 0 ? `已迁移 ${movedCount} 个模型目录项` : '模型目录已更新，没有需要迁移的模型')
              : '模型目录已更新')
            void loadAsrStatus()
          } catch (saveError) {
            setError(saveError?.message || String(saveError))
          } finally {
            setModelBusy('')
          }
        }, [loadAsrStatus, requestJson])

        const migrateModels = useCallback(async (from) => {
          setModelBusy('migrate')
          setError('')
          try {
            const body = await requestJson('/asr/models', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ modelDir: modelStorage?.modelDir || '', migrate: true, from }),
            })
            setModelStorage(body || null)
            const movedCount = (body?.moved || []).reduce((sum, item) => sum + (item.moved?.length || 0), 0)
            setStatus(movedCount > 0 ? `已迁移 ${movedCount} 个模型目录项` : '没有需要迁移的模型')
            void loadAsrStatus()
          } catch (migrateError) {
            setError(migrateError?.message || String(migrateError))
          } finally {
            setModelBusy('')
          }
        }, [loadAsrStatus, modelStorage?.modelDir, requestJson])

        const pickModelDir = useCallback(async (migrate = false) => {
          setModelBusy('pick')
          setError('')
          try {
            const picked = await requestJson('/settings/picker', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: '{}',
            })
            if (picked?.path) await applyModelDir(picked.path, migrate)
          } catch (pickError) {
            const message = pickError?.message || String(pickError)
            if (message.includes('系统目录选择')) setError('当前环境没有系统目录选择框，请在下方手动输入模型目录。')
            else setError(message)
          } finally {
            setModelBusy('')
          }
        }, [applyModelDir, requestJson])

        const loadStorage = useCallback(() => {
          void loadSettings()
          void loadModelStorage()
        }, [loadSettings, loadModelStorage])
        return { asrEngine, modelStorage, modelBusy, loadAsrStatus, loadStorage, loadModelStorage,
          applyModelDir, migrateModels, pickModelDir }
      }

      function useSynthesis({ page, setPage, setError, setStatus, registry, refreshRegistry, initialDraft,
        creatorProvider, setCreatorProvider, creator, confirmUpload, selected }) {
        const requestJson = request
        const [ttsStatus, setTtsStatus] = useState(null)
        const [ttsHistory, setTtsHistory] = useState([])
        const [ttsText, setTtsText] = useState(initialDraft.ttsText ?? '')
        const [ttsTitle, setTtsTitle] = useState(initialDraft.ttsTitle ?? '')
        const [chosenModel, setTtsModelId] = useState(initialDraft.chosenModel ?? '')
        const [chosenVoice, setTtsVoiceId] = useState(initialDraft.chosenVoice ?? '')
        const [chosenSpeed, setTtsSpeed] = useState(initialDraft.chosenSpeed)
        const [dialogue, setDialogue] = useState(initialDraft.dialogue ?? false)
        const [roles, setRoles] = useState(initialDraft.roles ?? {})
        const [gap, setGap] = useState(initialDraft.gap ?? 360)
        const [catalogVersion, refreshCatalog] = useState(0)
        const creatorCatalog = useEngineCatalog(page === 'tts' && registry?.tts.some(row => row.id === creator) ? creator : '', catalogVersion)
        // Derive defaults from the active provider. A late render of the previous
        // catalog must never write its defaults into the user's next selection.
        const currentEngine = creatorCatalog?.engine
        const ttsModelId = currentEngine?.models?.includes(chosenModel)
          ? chosenModel : currentEngine?.defaultModel || currentEngine?.models?.[0] || ''
        const ttsVoiceId = chosenVoice || creatorCatalog?.readingPreset?.id || creatorCatalog?.voices?.[0]?.id || ''
        const speed = chosenSpeed ?? creatorCatalog?.readingPreset?.speed ?? 1
        const speeds = currentEngine?.speeds
        const ttsSpeed = !speeds?.length || speeds.includes(speed) ? speed : speeds.includes(1) ? 1 : speeds[0]
        const [ttsSending, setTtsSending] = useState(false)
        const [ttsEngineBusy, setTtsEngineBusy] = useState('')
        const ttsStatusRequest = useRef(0)
        const loadTtsStatus = useCallback(async (refresh = false) => {
          const requestId = ++ttsStatusRequest.current
          try {
            const body = refresh
              ? await requestJson('/tts/check', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: '{}',
                })
              : await requestJson('/tts')
            if (requestId === ttsStatusRequest.current) {
              setTtsStatus(body)
              refreshRegistry()
            }
            return Boolean(body?.engine?.available)
          } catch (readError) {
            if (requestId === ttsStatusRequest.current) {
              setTtsStatus((current) => ({
                ...current,
                engine: { ...current?.engine, available: false, label: '状态读取失败', message: readError?.message || String(readError) },
              }))
            }
            return false
          }
        }, [refreshRegistry, requestJson])

        const loadTtsHistory = useCallback(async () => {
          try {
            const body = await requestJson('/tts/history')
            setTtsHistory(Array.isArray(body?.records) ? body.records : [])
          } catch (readError) {
            setError(readError?.message || String(readError))
          }
        }, [requestJson])

        useEffect(() => {
          if (page === 'tts') void loadTtsHistory()
        }, [loadTtsHistory, page])

        // Keep unpublished text only in memory when DSH replaces a pane.
        useEffect(() => {
          synthesisDraft = { ttsText, ttsTitle, chosenModel, chosenVoice, chosenSpeed, creatorProvider, dialogue, roles, gap }
        }, [ttsText, ttsTitle, chosenModel, chosenVoice, chosenSpeed, creatorProvider, dialogue, roles, gap])

        useEffect(() => {
          if (page !== 'tts' || !ttsHistory.some((record) => record.status === 'running')) return undefined
          const timer = setInterval(() => { void loadTtsHistory() }, 900)
          return () => clearInterval(timer)
        }, [page, ttsHistory, loadTtsHistory])

        const openTtsWithSegment = useCallback((segment) => {
          if (!segment) return
          setDialogue(false)
          setTtsText(displayText(segment))
          setTtsTitle(selected ? `${selected.title} · ${formatClock(segment.startMs / 1000)}` : '')
          setPage('tts')
          setError('')
        }, [selected])

        const checkEngine = useCallback(async () => {
          setTtsEngineBusy('check')
          setError('')
          setStatus('')
          try {
            const ok = await loadTtsStatus(true)
            refreshCatalog(n => n + 1)
            setStatus(ok ? '文本合成引擎已就绪' : '文本合成引擎暂不可用，请查看检测结果')
          } finally {
            setTtsEngineBusy('')
          }
        }, [loadTtsStatus])

        const saveTtsConfig = useCallback(async (input) => {
          ++ttsStatusRequest.current
          setTtsEngineBusy(input.reset ? 'reset' : 'save')
          setError('')
          setStatus('')
          try {
            const body = await requestJson('/tts/config', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(input),
            })
            ++ttsStatusRequest.current
            setTtsStatus(body)
            refreshRegistry()
            refreshCatalog(n => n + 1)
            if (creator === 'configured') {
              setTtsModelId('')
              setTtsVoiceId('')
              setRoles({})
            }
            const message = body?.engine?.values?.skipProbe ? '配置已保存，已跳过连接检测'
              : body?.engine?.available ? '配置已保存，文本合成引擎已就绪' : '配置已保存，请查看检测结果'
            setStatus(input.reset ? '已清除文本合成引擎配置' : message)
            return true
          } catch (saveError) {
            setError(saveError?.message || String(saveError))
            return false
          } finally {
            setTtsEngineBusy('')
          }
        }, [creator, refreshRegistry, requestJson])

        const synthesizeTts = useCallback(async (lines, retryId) => {
          if (!retryId && !ttsText.trim()) return
          setTtsSending(true)
          setError('')
          try {
            if (!retryId && creator === 'deepseek' && !await confirmUpload('tts')) return
            const body = await requestJson('/tts/synthesize', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(retryId ? { retryId } : {
                provider: creator,
                ...(lines ? { lines, gapMs: gap } : {}),
                title: ttsTitle,
                text: ttsText,
                modelId: ttsModelId,
                voiceId: ttsVoiceId,
                speed: ttsSpeed,
              }),
            })
            if (body?.record) {
              setTtsHistory((current) => [body.record, ...current.filter((item) => item.id !== body.record.id)])
            }
            await loadTtsHistory()
          } catch (synthesisError) {
            setError(synthesisError?.message || String(synthesisError))
          } finally {
            setTtsSending(false)
          }
        }, [confirmUpload, creator, gap, loadTtsHistory, requestJson, ttsModelId, ttsSpeed, ttsText, ttsTitle, ttsVoiceId])

        const cancelTts = useCallback(async (record) => {
          if (!record) return
          try {
            await requestJson('/tts/cancel', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id: record.id }),
            })
            await loadTtsHistory()
          } catch (cancelError) {
            setError(cancelError?.message || String(cancelError))
          }
        }, [loadTtsHistory, requestJson])

        const deleteTts = useCallback(async (record) => {
          if (!record) return
          if (!window.confirm(`删除「${record.title}」及其合成音频？`)) return
          try {
            await requestJson('/tts/delete', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id: record.id }),
            })
            setTtsHistory((current) => current.filter((item) => item.id !== record.id))
            await loadTtsHistory()
          } catch (deleteError) {
            setError(deleteError?.message || String(deleteError))
          }
        }, [loadTtsHistory, requestJson])

        const reuseTts = useCallback((record) => {
          if (!record) return
          setTtsText(record.text || '')
          setTtsTitle(record.title || '')
          setCreatorProvider(record.providerId || 'configured')
          setDialogue(Boolean(record.lines?.length))
          setRoles(Object.fromEntries((record.lines || []).map(line => [line.role, line.voiceId])))
          setGap(record.params?.gapMs ?? 360)
          setTtsModelId(record.modelId || '')
          setTtsVoiceId(record.voiceId || '')
          setTtsSpeed(Number(record.params?.speed) || 1)
          setPage('tts')
          setError('')
        }, [])
        return { ttsStatus, loadTtsStatus, ttsEngineBusy, saveTtsConfig, checkEngine, refreshCatalog,
          ttsHistory, loadTtsHistory, creatorCatalog, dialogue, setDialogue, roles, setRoles, gap, setGap,
          ttsText, setTtsText, ttsTitle, setTtsTitle, ttsModelId, setTtsModelId, ttsVoiceId, setTtsVoiceId,
          ttsSpeed, setTtsSpeed, ttsSending, synthesizeTts, cancelTts, deleteTts, reuseTts, openTtsWithSegment }
      }

      function useEngineRegistry(enabled) {
        const [registry, setRegistry] = useState(null)
        const [error, setError] = useState('')
        const [version, bump] = useState(0)
        const refresh = useCallback(() => bump(n => n + 1), [])
        useEffect(() => {
          if (!enabled) return
          const controller = new AbortController()
          const { signal } = controller
          request('/voice/engines', { signal }).then(data => {
            if (signal.aborted) return
            if (!Array.isArray(data?.tts) || !Array.isArray(data?.asr)) throw new Error('请重启 DSH 以加载新版插件。')
            setRegistry(data)
            setError('')
          }).catch(err => {
            if (!signal.aborted) setError('无法读取语音引擎。' + err.message)
          })
          return () => controller.abort()
        }, [enabled, version])
        return { registry, error, refresh }
      }

      function useUploadConfirmation(page, recordingId, engine, creator) {
        const pending = useRef(null)
        useEffect(() => () => pending.current?.abort(), [page, recordingId, engine, creator])
        return useCallback(async type => {
          if (pending.current) return false
          const controller = new AbortController()
          pending.current = controller
          try {
            const data = await confirmCloudUse(null, [type], null, controller.signal)
            return Boolean(data && !controller.signal.aborted && !document.hidden)
          } catch (err) {
            if (controller.signal.aborted) return false
            throw err
          } finally { pending.current = null }
        }, [])
      }

      function stripExtension(name) {
        return String(name || '').replace(/\.[^.]+$/, '').trim()
      }

      function hasFiles(event) {
        const types = event.dataTransfer?.types
        if (!types) return false
        return Array.from(types).includes('Files')
      }

      return { Workspace }
    }
  },
})
