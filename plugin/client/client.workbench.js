window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.workbench.js',
  factory() {
    return { create }

    function create({
      React, h, API, web, MAX_IMPORT_BYTES, TOO_LARGE_MESSAGE,
      LINE_STRONG, LINK, styles, iconGear, useSection, useOnFocus, sessionPath, jsonPost,
      request, describeError, displayText, formatClock, voiceIcon,
    }) {
      const { useCallback, useEffect, useState, useMemo, useRef } = React

      function Workspace({ surface, sessionId = '' }) {
        const initialWorkspace = useMemo(() => readWorkspaceState(surface), [surface])
        const { draft, updateDraft } = useSynthesisDraft(surface, sessionId)
        const [sending, setSending] = useState(false)

        const rootRef = useRef(null)
        const studioMemory = useRef(null)
        const [sharedAsset, setSharedAsset] = useState('')
        const [recordings, setRecordings] = useState([])
        const [selectedId, setSelectedId] = useState(web?.recordingId || initialWorkspace?.selectedId || '')
        const [page, setPage] = useState(() => {
          const saved = web?.page || initialWorkspace?.page
          return saved === 'singing' ? 'voices' : Object.hasOwn(pageNames, saved) ? saved : 'studio'
        })
        const [returnPage, setReturnPage] = useState(() => {
          const saved = initialWorkspace?.returnPage
          return saved === 'singing' ? 'voices' : taskPages.includes(saved) || saved === 'review' ? saved : 'studio'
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
          return typeof saved === 'string' && saved && !['deepseek', 'sensevoice'].includes(saved) ? saved : 'zipformer'
        })

        const [rootInfo, setRootInfo] = useState(null)
        const [settings, setSettings] = useState(null)
        const needsRegistry = !['recordings', 'settings', 'studio'].includes(page)
        const { registry, refresh: refreshRegistry, error: registryError } = useEngineRegistry(needsRegistry)

        const creator = draft.creator || registry?.defaults?.tts || (web ? 'piper' : 'v5turbo')
        useEffect(() => {
          if (page === 'tts' && registry?.defaults?.tts && !draft.creator) updateDraft({ creator })
        }, [page, creator, draft.creator, registry, updateDraft])

        const selected = useMemo(() => recordings.find((item) => item.id === selectedId) || null, [recordings, selectedId])

        const load = useCallback(async () => {
          setError('')
          try {
            const body = await request('/recordings')
            const next = body.recordings || []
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
        }, [initialWorkspace])

        const loadSettings = useCallback(async () => {
          try {
            const body = await request('/settings')
            setSettings(body)
          } catch (settingsError) {
              setSettings({ unavailable: true, message: settingsError?.message || String(settingsError) })
          }
        }, [])

        const { fileRef, busy, uploadProgress, dropActive, onPick, cancelImport,
          onDragEnter, onDragOver, onDragLeave, onDrop } =
          useRecordingImport({ page, setPage, setSelectedId, setStatus, setError, load })
        const pickRecording = () => fileRef.current?.click()
        const { asrEngine, modelStorage, modelBusy, loadAsrStatus, loadStorage, loadModelStorage,
          applyModelDir, migrateModels } = useModelStorage({ setError, setStatus })
        const { ttsStatus, loadTtsStatus, ttsEngineBusy, saveTtsConfig, checkEngine, catalogVersion, refreshCatalog } =
          useTtsSettings({ setError, setStatus, refreshRegistry, updateDraft })
        const section = useSection(page)
        const needsLibrary = ['recordings', 'voices', 'review'].includes(page)
        const needsSettings = page === 'settings'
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
        useOnFocus(useCallback(() => {
          if (needsLibrary) void load()
          if (needsSettings) void loadSettings()
          refreshRegistry()
        }, [load, loadSettings, needsLibrary, needsSettings, refreshRegistry]))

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
            await request('/recordings/delete', jsonPost({ id: target.id }))
            await load()
          } catch (deleteError) {
            setError(deleteError?.message || String(deleteError))
          }
        }, [load, selected, selectedId])

        function navigate(next, target) {
          if (next === 'singing') next = 'voices'
          if (next === page) {
            if (next === 'models' && target) setModelTarget(target)
            return
          }
          setError('')
          if (next === 'settings' || next === 'models') {
            if (page !== 'settings' && page !== 'models') setReturnPage(page)
            if (next === 'models') setModelTarget(target || { tab: 'all' })
          }
          setPage(next)
        }
        const route = useRef()
        route.current = navigate
        useEffect(() => web?.onNavigate?.((page, assetId, tab) => {
          if (assetId) setSharedAsset(assetId)
          route.current(page, tab && { tab })
        }), [web])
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
          onDragEnter, onDragOver, onDragLeave, onDrop,
        },
          rail ? h(WorkspaceNav, { page, rail, onNavigate: navigate }) : null,
          h('div', { style: { ...styles.workspaceContent, ...(rail ? { padding: '0 12px' } : {}) } },
            h(WorkspaceHeader, {
              page, rail, busy, uploadProgress, onNavigate: navigate,
              onBack: () => navigate(page === 'review' ? 'recordings' : returnPage),
              onImport: busy ? cancelImport : pickRecording,
            }),
            !rail ? h(WorkspaceNav, { page, onNavigate: navigate }) : null,
            h('input', {
              ref: fileRef, type: 'file', accept: 'audio/*,.wav,.mp3,.m4a,.aac,.ogg,.flac,.mp4,.mov,.mkv,.webm',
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
            registryError && needsRegistry ? h('div', { style: styles.banner, role: 'alert' },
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
          const { ReviewWorkspace, SettingsPane, EngineManagement, TtsWorkspace, VoicesPage, RecordingsPage } = section.components
          if (page === 'studio') return h(section.components.StudioPage, {
            key: sessionId || 'library', sessionId, wide, navigate,
            sharedAsset, setSharedAsset, memory: studioMemory, onReview: recording => {
              setLoaded(false)
              openRecording(recording)
            },
          })
          if (page === 'review') return h(ReviewWorkspace, { sessionId, selectedId, setSelectedId, selected, setPage, review, setReview,
            recordings, loaded, registry, engine, setEngine, openModels, setError, rootInfo,
            openTtsWithSegment: segment => {
              if (!segment) return
              updateDraft({ dialogue: false, text: displayText(segment),
                title: selected ? `${selected.title} · ${formatClock(segment.startMs / 1000)}` : '' })
              setPage('tts')
              setError('')
            } })
          if (page === 'settings') return h(SettingsPane, {
            settings,
            onModelStorage: () => navigate('models', { tab: 'asr', storage: true }),
          })
          if (page === 'models') return h(EngineManagement, {
            target: modelTarget, wide, registry, ttsStatus, onLoadTts: loadTtsStatus,
            ttsBusy: ttsEngineBusy,
            onSaveTts: saveTtsConfig,
            onCheckTts: () => void checkEngine(),
            asrStatus: asrEngine, onLoadAsr: loadAsrStatus,
            onLoadStorage: loadStorage,
            storageProps: { storage: modelStorage, busy: modelBusy,
              onSave: applyModelDir, onMigrate: migrateModels, onRefresh: loadModelStorage },
            onAsrSaved: refreshRegistry,
            onEnginesChanged: () => { refreshRegistry(); refreshCatalog(n => n + 1) },
          })
          if (page === 'recordings') return h(RecordingsPage, {
            recordings,
            loaded,
            rootInfo,
            busy, onImport: pickRecording,
            onOpen: openRecording,
            onDelete: (recording) => void deleteRecording(recording),
            onRefresh: load,
          })
          if (page === 'tts') return h(TtsWorkspace, {
            sessionId, wide, registry, creator, draft, updateDraft, sending, setSending, setError,
            catalogVersion, onRefreshCatalog: () => { refreshRegistry(); refreshCatalog(n => n + 1) },
            onCheck: checkEngine, checking: Boolean(ttsEngineBusy),
            onManage: () => openModels('tts', creator),
            onConfigure: () => openModels('tts', 'configured', true),
            onOpenVoices: () => setPage('voices'),
          })
          if (page === 'voices') return h(VoicesPage, {
            recordings, selectedId, onImport: () => setPage('recordings'),
            registry, onRefresh: refreshRegistry, onManage: id => openModels('tts', id),
            onStudio: (operation, profileId, voiceId) => {
              studioMemory.current = { ...studioMemory.current, operation, target: { profileId, voiceId } }
              setPage('studio')
            },
            onUse: (provider, id) => {
              updateDraft({ creator: provider, voiceId: id, modelId: '', speed: 1, dialogue: false, roles: {} })
              setPage('tts')
            },
          })

          return null
        }
      }

      // ---------------------------------------------------------------------
      // Workspace pages

      const pageNames = {
        recordings: '录音与分析', tts: '语音合成', studio: '歌曲翻唱', voices: '音色库',
        models: '模型管理', settings: '设置', review: '回听与校对',
      }
      const taskPages = ['recordings', 'tts', 'studio', 'voices']
      const navIcons = {
        recordings: 'M3 5h6l2 3h10v11H3zM7 12v3m3-4v5m3-4v3m3-2v1',
        tts: 'M3 5h11M3 10h8M3 15h5M13 10l8 5-8 5z',
        studio: 'M9 17V6l12-3v11M9 17a3 3 0 1 1-3-3h3m12 0a3 3 0 1 1-3-3h3M9 10l12-3',
        voices: 'M8 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 20c0-7 12-7 12 0M16 10v4m3-7v10m3-7v4',
        models: 'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3m-6 14v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
      }

      function navIcon(id) {
        if (id === 'settings') return iconGear
        return h('svg', { viewBox: '0 0 24 24', width: 17, height: 17, fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        }, h('path', { d: navIcons[id] }))
      }

      const parentPage = { review: 'recordings' }
      function WorkspaceNav({ page, rail, onNavigate }) {
        const item = id => {
          const active = id === (parentPage[page] || page)
          return h('button', {
            key: id, type: 'button', 'aria-current': active ? 'page' : undefined,
            style: { ...(rail ? styles.railItem : styles.workspaceTab), ...(active ? styles.workspaceTabActive : {}) },
            onClick: () => onNavigate(active && page !== 'review' ? page : id),
          }, rail ? navIcon(id) : null, pageNames[id])
        }
        return h('nav', { style: rail ? styles.workspaceRail : styles.workspaceNav, 'aria-label': 'RealVoice' },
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
        const detail = ['review', 'models', 'settings'].includes(page)
        const shortcut = id => h('button', {
          type: 'button', style: { ...styles.iconButton, ...(id === page ? styles.workspaceTabActive : {}) },
          title: pageNames[id], 'aria-label': pageNames[id], 'aria-current': id === page ? 'page' : undefined,
          onClick: () => onNavigate(id),
        }, navIcon(id))
        return h('div', { style: { ...styles.header, ...(rail ? { minHeight: 60 } : {}) } },
          h('div', { style: styles.heading },
            detail ? h('button', {
              type: 'button', style: styles.iconButton, title: '返回', 'aria-label': '返回', onClick: onBack,
            }, '←') : null,
            !rail && !detail ? h('span', { style: { display: 'flex', color: LINK } }, voiceIcon('wave', 18)) : null,
            h('h2', { style: { ...styles.title, fontSize: rail ? 18 : 14 } }, rail || detail ? pageNames[page] : 'RealVoice'),
          ),
          h('div', { style: styles.headerActions },
            page === 'recordings' ? h('button', {
              type: 'button', style: styles.importButton, onClick: onImport,
            }, busy ? (uploadProgress && uploadProgress < 1 ? `取消导入 ${Math.round(uploadProgress * 100)}%` : '取消导入') : '导入录音') : null,
            !rail ? shortcut('models') : null,
            !rail ? shortcut('settings') : null,
          ),
        )
      }

      // Upload the selected file directly. The worker checks duration,
      // normalizes the audio and scans the waveform a block at a time.
      function uploadRecording(file, onProgress, signal) {
        return new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest()
          const title = stripExtension(file.name) || '未命名录音'
          const abort = () => xhr.abort()
          signal.throwIfAborted()
          signal.addEventListener('abort', abort, { once: true })
          xhr.onloadend = () => signal.removeEventListener('abort', abort)
          const url = (web?.api || API) + sessionPath('/recordings/import', '', { title })
          xhr.open('POST', url, true)
          web?.authorize(xhr)
          xhr.setRequestHeader('content-type', 'application/octet-stream')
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
          xhr.send(file)
        })
      }

      const workspaceKey = 'realvoice:workbench'

      // Neither unpublished scripts nor role assignments belong in sessionStorage.
      const synthesisDrafts = new Map()
      function useSynthesisDraft(surface, sessionId) {
        const key = surface + ':' + sessionId
        const [draft, setDraft] = useState(() => synthesisDrafts.get(key) || {})
        const updateDraft = useCallback(patch => setDraft(previous => ({
          ...previous, ...(typeof patch === 'function' ? patch(previous) : patch),
        })), [])
        useEffect(() => {
          if (Object.keys(draft).length) synthesisDrafts.set(key, draft)
        }, [key, draft])
        return { draft, updateDraft }
      }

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

      function useRecordingImport({ page, setPage, setSelectedId, setStatus, setError, load }) {
        const fileRef = useRef(null)
        const active = useRef(null)
        const [busy, setBusy] = useState(false)
        const [uploadProgress, setUploadProgress] = useState(0)
        const [dropActive, setDropActive] = useState(false)
        const dropDepth = useRef(0)
        const cancelImport = useCallback(() => active.current?.abort(), [])
        useEffect(() => cancelImport, [cancelImport])
        const importAudio = useCallback(async file => {
          if (!file || active.current) return
          const controller = new AbortController()
          active.current = controller
          const { signal } = controller
          setBusy(true)
          setError('')
          setUploadProgress(0)
          try {
            if (file.size > MAX_IMPORT_BYTES) throw new Error(TOO_LARGE_MESSAGE)
            setStatus('正在导入…')
            const meta = await uploadRecording(file, ratio => {
              setUploadProgress(ratio)
              if (ratio === 1) setStatus('正在检查音频并生成波形…')
            }, signal)
            setStatus('已导入「' + meta.title + '」')
            await load()
            setSelectedId(meta.id)
            setPage('review')
          } catch (error) {
            if (!signal.aborted) setError(error?.message || String(error))
            setStatus(signal.aborted ? '已取消导入' : '')
          } finally {
            active.current = null
            setBusy(false)
            setUploadProgress(0)
          }
        }, [load])

        const onPick = useCallback((event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          void importAudio(file)
        }, [importAudio])

        const onDragEnter = useCallback((event) => {
          if (page !== 'recordings' || !hasFiles(event)) return
          event.preventDefault()
          if (busy) return
          dropDepth.current += 1
          setDropActive(true)
        }, [page, busy])

        const onDragOver = useCallback((event) => {
          if (page !== 'recordings' || !hasFiles(event)) return
          event.preventDefault()
          if (event.dataTransfer) event.dataTransfer.dropEffect = busy ? 'none' : 'copy'
        }, [page, busy])

        const onDragLeave = useCallback(() => {
          dropDepth.current = Math.max(0, dropDepth.current - 1)
          if (dropDepth.current === 0) setDropActive(false)
        }, [])

        const onDrop = useCallback((event) => {
          if (page !== 'recordings' || !event.dataTransfer?.files?.length) return
          event.preventDefault()
          dropDepth.current = 0
          setDropActive(false)
          void importAudio(event.dataTransfer.files[0])
        }, [importAudio, page])
        return { fileRef, busy, uploadProgress, dropActive, onPick, cancelImport,
          onDragEnter, onDragOver, onDragLeave, onDrop }
      }

      function useModelStorage({ setError, setStatus }) {
        const [asrEngine, setAsrEngine] = useState(null)
        const [modelStorage, setModelStorage] = useState(null)
        const [modelBusy, setModelBusy] = useState('')
        // Model availability and the storage migration UI use the same ASR status.
        const asrRequest = useRef(0)
        const loadAsrStatus = useCallback(async (force = false) => {
          const sequence = ++asrRequest.current
          try {
            const body = await request(force ? '/asr/check' : '/asr?probe=0', {
              method: force ? 'POST' : undefined,
            })
            if (sequence === asrRequest.current) setAsrEngine(body || null)
          } catch (statusError) {
            if (sequence === asrRequest.current) setAsrEngine({ unavailable: true, message: statusError?.message || String(statusError) })
          }
        }, [])

        // Model storage: where FunASR keeps its downloaded weights, plus the
        // migration that moves the models that are already on disk.
        const loadModelStorage = useCallback(async () => {
          try {
            const body = await request('/asr/models')
            setModelStorage(body || null)
          } catch (storageError) {
            setModelStorage({ unavailable: true, message: storageError?.message || String(storageError) })
          }
        }, [])

        const applyModelDir = useCallback(async (modelDir, migrate = false, from) => {
          setModelBusy(migrate ? 'migrate' : 'save')
          setError('')
          try {
            const body = await request('/asr/models', jsonPost({ modelDir, migrate, from }))
            setModelStorage(body || null)
            const movedCount = (body?.moved || []).reduce((sum, item) => sum + (item.moved?.length || 0), 0)
            const empty = from === undefined ? '模型目录已更新，没有需要迁移的模型' : '没有需要迁移的模型'
            setStatus(!migrate ? '模型目录已更新' : movedCount > 0 ? `已迁移 ${movedCount} 个模型目录项` : empty)
            void loadAsrStatus()
          } catch (error) {
            setError(error?.message || String(error))
          } finally {
            setModelBusy('')
          }
        }, [loadAsrStatus])

        const migrateModels = useCallback(from => applyModelDir(modelStorage?.modelDir || '', true, from),
          [applyModelDir, modelStorage?.modelDir])

        return { asrEngine, modelStorage, modelBusy, loadAsrStatus, loadStorage: loadModelStorage, loadModelStorage,
          applyModelDir, migrateModels }
      }

      function useTtsSettings({ setError, setStatus, refreshRegistry, updateDraft }) {
        const [ttsStatus, setTtsStatus] = useState(null)
        const [catalogVersion, refreshCatalog] = useState(0)
        const [ttsEngineBusy, setTtsEngineBusy] = useState('')
        const ttsStatusRequest = useRef(0)
        const loadTtsStatus = useCallback(async (refresh = false) => {
          const requestId = ++ttsStatusRequest.current
          try {
            const body = refresh
              ? await request('/tts/check', jsonPost({}))
              : await request('/tts')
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
        }, [refreshRegistry])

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
            const body = await request('/tts/config', jsonPost(input))
            ++ttsStatusRequest.current
            setTtsStatus(body)
            refreshRegistry()
            refreshCatalog(n => n + 1)
            updateDraft(current => current.creator === 'configured' ? { modelId: '', voiceId: '', roles: {} } : {})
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
        }, [refreshRegistry, updateDraft])

        return { ttsStatus, loadTtsStatus, ttsEngineBusy, saveTtsConfig, checkEngine, catalogVersion, refreshCatalog }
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
            if (!Array.isArray(data?.tts) || !Array.isArray(data?.asr)) throw new Error('请重新打开 RealVoice 以加载最新的引擎列表。')
            setRegistry(data)
            setError('')
          }).catch(err => {
            if (!signal.aborted) setError('无法读取语音引擎。' + err.message)
          })
          return () => controller.abort()
        }, [enabled, version])
        return { registry, error, refresh }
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
