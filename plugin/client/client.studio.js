window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.studio.js',
  factory() {
    return { create }

    function create({ React, h, API, web, styles, voiceIcon, useOnFocus, LINK, LINE, MUTED, DANGER, request, sessionPath, jsonPost, requestKey,
      progressBar, formatClock, formatDate, MAX_IMPORT_BYTES, TOO_LARGE_MESSAGE }) {
      const { useEffect, useRef, useState } = React
      const row = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 7 }
      const stack = { display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: 10, minWidth: 0 }
      const inputStyle = { ...styles.textarea, minWidth: 0, fontSize: 12, height: 32, textOverflow: 'ellipsis' }
      const two = { display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 9 }
      const audioStyle = { width: '100%', minWidth: 0, height: 35, display: 'block' }
      const timestamp = ms => formatClock(ms / 1000) + (ms % 1000 ? '.' + String(ms % 1000).padStart(3, '0').replace(/0+$/, '') : '')
      const rangeLabel = (from, to) => timestamp(from) + ' – ' + timestamp(to)
      const mixDefaults = { bedDb: 0, vocalDb: 0, harmonyDb: 0, othersDb: 0,
        muteHarmony: false, muteOthers: false, muteBed: false, natural: true, reverb: 0 }
      const blank = (engines = {}) => ({ ...mixDefaults, title: '', input: 'song', sourceId: '', bedId: '', voiceId: '', pitch: 0,
        separator: engines.roformer ? 'roformer' : 'htdemucs', duet: !!engines.duet, dereverb: false, splitHarmony: !!engines.harmony,
        singerId: '', singerStartMs: 0, offsetMs: 0, revision: 0 })
      const names = { preparing: '准备音轨', separating: '分离人声与伴奏', harmonies: '分离主唱与和声', converting: '转换歌声', mixing: '混合音轨',
        dereverb: '去除原混响', enrolling: '准备原歌手独唱片段', extracting: '提取指定歌手',
        waiting: '等待可用内存', cancelled: '已取消', interrupted: '已中断', failed: '制作失败' }
      function button(label, onClick, disabled, primary, extra = {}) {
        return h('button', { type: 'button', disabled: !!disabled, onClick, ...extra,
          style: { ...(primary ? styles.primaryButton : styles.button), ...(disabled ? styles.disabled : {}), ...extra.style } }, label)
      }
      const note = text => h('div', { style: styles.muted }, text)
      const block = (heading, ...children) => h('section', { style: { ...styles.settingsCard, ...stack, margin: 0 } },
        heading ? h('h3', { style: styles.settingsCardTitle }, heading) : null, ...children)
      function pauseWhenClosed(event) {
        if (!event.currentTarget.open) event.currentTarget.querySelectorAll('audio').forEach(audio => audio.pause())
      }
      const more = (label, ...children) => h('details', { onToggle: pauseWhenClosed },
        h('summary', { style: styles.summary }, label),
        h('div', { style: { ...stack, marginTop: 8 } }, ...children))
      // A leading minus or decimal point is temporarily empty in a number
      // input. Keep the last valid setting until the user finishes typing.
      function useField() {
        const [empty, setEmpty] = useState('')
        return (label, value, set, props = {}) => h('label', { style: { ...stack, gap: 4, fontSize: 12 } },
          label, h('input', { style: inputStyle, 'aria-label': label, value: empty === label ? '' : value, ...props,
            onBlur: () => setEmpty(''),
            onChange: e => {
              const raw = e.target.value
              if (props.type !== 'number') return set(raw)
              setEmpty(raw === '' ? label : '')
              if (raw !== '') set(Number(raw))
            } }))
      }
      const select = (label, value, choices, set, disabled = false) => h('label', { style: { ...stack, gap: 4, fontSize: 12 } },
        label, h('select', { style: inputStyle, value, disabled: !!disabled, 'aria-label': label, onChange: e => set(e.target.value) },
          choices.map(([key, name, disabled]) => h('option', { key, value: key, disabled }, name))))
      const toggle = (label, value, change, disabled) => h('label', { style: { ...row, fontSize: 12 } },
        h('input', { type: 'checkbox', checked: !!value, disabled: !!disabled, onChange: e => change(e.target.checked) }), label)
      function gain(name, val, change, disabled, room = false) {
        return h('label', { style: { display: 'grid', gridTemplateColumns: 'max-content minmax(0,1fr) 52px',
          alignItems: 'center', gap: 6, fontSize: 12, opacity: disabled ? .55 : 1 } }, name,
        h('input', { type: 'range', min: room ? 0 : -36, max: room ? 30 : 12, 'aria-label': room ? name : name + '增益', disabled, value: val,
          style: { minWidth: 0, width: '100%', margin: 0, accentColor: LINK }, onChange: e => change(Number(e.target.value)) }),
        h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, room ? (val ? val + '%' : '关闭') : (val > 0 ? '+' : '') + val + ' dB'))
      }

      function Output({ job: head, latest, previous, voiceLabels, url, archive, load, cancel, retry, busy, onReference }) {
        const outputs = head.outputs && { ...head.outputs, previous: previous?.outputs.mix }
        const [loop, setLoop] = useState(false)
        const [chosen, setTrack] = useState('')
        const [failed, setFailed] = useState('')
        const track = [chosen, 'mix', 'clean', 'singer', 'lead', 'original'].find(k => outputs?.[k])
        const job = track === 'previous' ? previous : head
        const { mode, project, status } = job
        const voiceLabel = voiceLabels.get(project.voiceId)
        const isMix = track === 'mix' || track === 'previous'
        const player = useRef(null)
        const resume = useRef(null)
        const title = mode === 'preview' ? '试听' : mode === 'separate' ? '分轨' : '整曲'
        const parts = { clean: '去混响后', singer: '指定歌手', others: '其余人声' }
        const labels = mode === 'separate' ? { ...parts, lead: '主唱', harmony: '和声', instrumental: '伴奏', original: '原唱人声' } :
          { mix: '混音', previous: '上版混音', vocal: head.project.singerId ? '换声后' : head.project.splitHarmony ? '转换主唱' : '转换人声',
            ...parts, lead: '原主唱', harmony: '和声', bed: head.project.bedId ? '外部伴奏' : '伴奏',
            ...(outputs?.instrumental !== outputs?.bed ? { instrumental: '原伴奏' } : {}), original: '原人声' }
        const active = status === 'running'
        const switchTo = name => {
          if (track === name) return
          const node = player.current
          if (node && !resume.current) resume.current = {
            at: node.currentTime, play: !node.paused, rate: node.playbackRate, volume: node.volume, muted: node.muted,
          }
          setFailed('')
          setTrack(name)
        }
        const download = (label, href, name) => h('a', { style: { ...styles.link, color: LINK, fontSize: 12 },
          href, download: name }, label)
        return h('section', { style: { ...stack, padding: '12px 0', borderTop: '1px solid ' + LINE } },
          h('div', { style: { ...row, justifyContent: 'space-between' } },
            h('strong', { style: { fontSize: 12, overflowWrap: 'anywhere' } }, project.title),
            h('span', { style: styles.badge }, (track === 'previous' ? '上版 · ' : '') + title + ' · v' + project.revision)),
          mode !== 'separate' && voiceLabel ? h('div', { style: { fontSize: 12, overflowWrap: 'anywhere' } }, voiceLabel) : null,
          note(rangeLabel(job.startMs, job.endMs) + ' · ' + formatDate(job.createdAt) +
            (project.singerId ? ' · 按歌手提取' + (mode === 'separate' ? '' : project.muteOthers ? ' · 其余人声静音' : ' · 保留其余人声') : '') +
            (project.splitHarmony && mode !== 'separate' ? (project.muteHarmony ? ' · 和声静音' : ' · 保留和声') : '') +
            (project.muteBed && mode !== 'separate' ? ' · 伴奏静音' : '') +
            (project.singerId && project.duet ? ' · 叠唱增强' : '') + (project.dereverb ? ' · 已去原混响' : '') +
            (project.reverb && mode !== 'separate' ? ' · 混响 ' + project.reverb + '%' : '') +
            (job.reused?.includes('mix') ? ' · 复用混音' : job.reused?.length ? ' · 复用' +
              job.reused.map(n => ({ stems: '人声与伴奏', singer: '歌手分轨', harmony: '主唱与和声', dereverb: '去混响', vocal: '歌声' })[n]).join('、') : '')),
          active ? progressBar(job.progress) : null,
          status !== 'done' ? h('div', { style: row }, note(names[job.phase] || names[status]),
            active ? button('取消任务', cancel, busy) : button('按原版本重试', retry, busy)) : null,
          job.error ? h('div', { style: styles.inlineError }, job.error) : null,
          job.revoked ? note('音色已停用，试听混音和转换人声不可用。') : null,
          track ? h(React.Fragment, null,
            h('div', { role: 'group', 'aria-label': '切换试听音轨', style: { ...row, gap: 4 } }, Object.entries(labels).filter(([key]) => outputs[key]).map(([key, label]) =>
              button(label, () => switchTo(key), false, track === key, { key, 'aria-pressed': track === key,
                style: { fontSize: 12, padding: '4px 8px', minHeight: 26 } }))),
            h('audio', { key: track, ref: player, controls: true, loop, preload: latest || resume.current ? 'metadata' : 'none',
              'aria-label': '试听' + labels[track], style: audioStyle, src: url(outputs[track]),
              onPlaying: () => setFailed(''),
              onLoadedMetadata: e => {
                if (!resume.current) return
                const { at, play, rate, volume, muted } = resume.current
                e.target.muted = muted
                e.target.volume = volume
                e.target.playbackRate = rate
                resume.current = null
                e.target.currentTime = Math.min(at, e.target.duration)
                if (play) void e.target.play().catch(() => {})
              },
              onError: () => { resume.current = null; setFailed(track) },
            }),
            failed === track ? h('div', { role: 'alert', style: styles.inlineError }, '音轨无法播放，请刷新或检查素材与音色。') : null,
            h('div', { style: { ...row, justifyContent: 'space-between' } },
              toggle('循环', loop, setLoop),
              button('复用设置', () => load(job), busy, false, { style: styles.linkButton }),
              onReference && ['original', 'lead', 'clean', 'singer'].includes(track) && job.endMs - job.startMs >= 3000 ?
                button('用作音色参考', () => {
                  player.current?.pause()
                  onReference({ id: outputs[track], title: project.title + ' · ' + labels[track],
                    durationMs: job.endMs - job.startMs }, Math.round((player.current?.currentTime || 0) * 10) / 10)
                }, busy, false, { style: styles.linkButton }) : null),
            h('div', { style: { ...row, gap: 12 } },
              download('下载' + labels[track] + ' WAV', url(outputs[track]) + '&download=1', project.title + '-' + labels[track] + '.wav'),
              isMix ? download('MP3', url(outputs[track]) + '&download=1&format=mp3', project.title + '.mp3') : null,
              !job.revoked && Object.keys(job.outputs).length > 1 ?
                download('全部分轨 ZIP', archive(job.id), project.title + '-v' + project.revision + '-分轨.zip') : null)) : null)
      }

      // Offer the latest unconverted vocal per project in the voice library.
      // A manually picked excerpt stays first, including short previews.
      function referenceOptions(state, picked) {
        const items = new Map(picked ? [[picked.id, picked]] : [])
        const projects = new Set()
        const labels = { clean: '去混响', singer: '指定歌手', lead: '主唱', original: '原人声' }
        for (const { mode, outputs, project, endMs } of state.jobs) {
          if (!outputs || mode === 'preview' || projects.has(project.id)) continue
          const kind = Object.keys(labels).find(k => outputs[k])
          if (!kind || kind === 'original' && project.input !== 'song') continue
          projects.add(project.id)
          const id = outputs[kind]
          if (!items.has(id)) items.set(id, { id, title: project.title + ' · ' + labels[kind], durationMs: endMs })
        }
        for (const item of state.assets) if (item.kind === 'source') items.set(item.id, item)
        return [...items.values()]
      }

      function StudioPage({ sessionId, wide, navigate, memory, onReview, sharedAsset, setSharedAsset }) {
        const initial = useRef(memory?.current || {}).current
        const [operation, setOperation] = useState(initial.operation || 'cover')
        const extracting = operation === 'extract'
        const [choice, setChoice] = useState(initial.target && !extracting ? initial.target : initial.choice || {})
        const [state, setState] = useState(null)
        const [draft, setDraft] = useState(blank)
        const [busy, setBusy] = useState('')
        const [error, setError] = useState('')
        const [notice, setNotice] = useState('')
        const [start, setStart] = useState(memory?.current?.start ?? 0)
        const [length, setLength] = useState(memory?.current?.length ?? 30)
        const [dragging, setDragging] = useState(false)
        const field = useField()
        const [reference, setReference] = useState({
          name: '', sourceId: '', input: 'song', start: 0, seconds: 12, ...initial.reference,
          ...(initial.target && extracting ? { profileId: initial.target.profileId || '' } : {}),
        })
        const [syntheses, setSyntheses] = useState([])
        const [recordings, setRecordings] = useState([])
        const [limit, setLimit] = useState(6)
        const player = useRef(null)
        const singerPlayer = useRef(null)
        const refPlayer = useRef(null)
        const [excerpt, setExcerpt] = useState(initial.excerpt)
        const picker = useRef(null)
        const target = useRef('sourceId')
        const generation = useRef(0)
        const upload = useRef(null)
        const historyPane = useRef(null)
        const revealResult = useRef(false)
        const errorPane = useRef(null)
        const audition = useRef(null)
        function stopTimer() {
          clearTimeout(audition.current?.timer)
          audition.current = null
        }
        const update = patch => setDraft(before => ({ ...before, ...patch }))
        const refEdit = patch => setReference(before => ({ ...before, ...patch }))
        const endpoint = (name, args) => sessionPath('/studio/' + name, sessionId, args)
        const url = id => API + endpoint('audio', { id })
        const post = (name, body) => request(endpoint(name), jsonPost(body))
        async function refresh(first = false) {
          const key = ++generation.current
          const next = await request(endpoint('state'))
          if (key !== generation.current) return
          setState(next)
          if (first || !state) {
            const requested = web?.projectId && next.projects.find(item => item.id === web.projectId)
            const saved = initial.draft || requested || blank(next.engines)
            setDraft(initial.target && !extracting ? { ...saved, voiceId: initial.target.voiceId || '', pitch: 0 } : saved)
            if (!initial.reference && !next.engines.separation && !next.engines.roformer && !next.engines.htdemucs) {
              setReference(r => ({ ...r, input: 'dry' }))
            }
          }
        }
        // Keep edits in this tab only. A model or review detour must not replace
        // the open revision with the last saved project or lose the preview range.
        useEffect(() => {
          if (memory && state) memory.current = { draft, start, length, operation, reference, excerpt, choice }
        }, [state, draft, start, length, memory, operation, reference, excerpt, choice])
        const pending = state?.jobs.some(j => j.status === 'running')
        const latest = state?.projects.find(p => p.id === draft.id)
        const stale = latest && latest.revision > draft.revision
        const conflict = useRef(null)
        useEffect(() => {
          if (stale && !extracting) conflict.current?.scrollIntoView({ block: 'nearest' })
        }, [stale, extracting])
        useEffect(() => {
          if (revealResult.current && historyPane.current) {
            revealResult.current = false
            historyPane.current.scrollIntoView({ block: 'nearest' })
          }
        }, [state])
        function switchTo(value) {
          stopTimer()
          setOperation(value)
          setError('')
          setNotice('')
        }
        function loadSources() {
          void request('/recordings').then(data => setRecordings(data.recordings || [])).catch(() => setRecordings([]))
          void request(endpoint('synthesis')).then(data => setSyntheses(data.items || [])).catch(() => setSyntheses([]))
        }
        useEffect(() => {
          void refresh(true).catch(e => setError(e.message))
          return () => { generation.current++; upload.current?.abort(); stopTimer() }
        }, [sessionId])
        useEffect(() => { if (error) errorPane.current?.scrollIntoView({ block: 'nearest' }) }, [error])
        useEffect(() => {
          loadSources()
        }, [sessionId])
        useOnFocus(() => {
          if (state && !busy && !pending) void refresh().catch(e => setError(e.message))
          loadSources()
        })
        useEffect(() => {
          if (!pending) return
          let attempts = 0, stopped = false
          const poll = () => void refresh().catch(e => {
            if (stopped) return
            if (++attempts < 3) timer = setTimeout(poll, 2000)
            else setError(e.message)
          })
          let timer = setTimeout(poll, 1200)
          return () => { stopped = true; clearTimeout(timer) }
        }, [state, pending])
        async function act(name, fn) {
          if (busy) return
          setBusy(name)
          setError('')
          setNotice('')
          try { await fn(); await refresh() }
          catch (e) { setError(e.name === 'AbortError' ? '导入已取消。' : e.message) }
          finally { setBusy('') }
        }
        // Apply defaults only until the first source is chosen.
        const sourceMode = input => ({ input, ...(!draft.id && !draft.singerId
          ? { splitHarmony: input === 'song' && !!state.engines.harmony } : {}) })
        function choose(id, slot) {
          const item = state.assets.find(a => a.id === id)
          if (slot === 'singerId') return update({ singerId: id || draft.sourceId, singerStartMs: 0, splitHarmony: false })
          if (slot === 'reference') {
            if (underway) return
            const clip = refs.find(r => r.id === id)
            if (clip && !item) setExcerpt(clip)
            return refEdit({ sourceId: id, start: 0, jobId: '', ready: false,
              ...(clip && clip.kind !== 'source' ? { input: 'dry' } : {}) })
          }
          if (slot === 'bedId') return update({ bedId: id, offsetMs: 0, muteBed: false })
          setStart(0)
          update({ sourceId: id, ...(item?.kind === 'original' ? sourceMode('vocal') : {}),
            ...(draft.singerId && draft.singerId === draft.sourceId ? { singerId: id, singerStartMs: 0 } : {}),
            ...(draft.bedId === id ? { bedId: '', offsetMs: 0 } : {}) })
        }
        const incoming = sharedAsset && state?.assets.find(a => a.id === sharedAsset)
        function adoptIncoming() {
          choose(sharedAsset, 'sourceId')
          setSharedAsset('')
        }
        useEffect(() => {
          if (!incoming || busy || extracting) return
          if (draft.sourceId === sharedAsset) setSharedAsset('')
          else if (!draft.id && !draft.sourceId) adoptIncoming()
        }, [incoming, busy, extracting, draft.id, draft.sourceId])
        function pick(slot) { target.current = slot; picker.current.click() }
        function add(file, slot = target.current) {
          if (!file) return
          void act('导入中', async () => {
            if (file.size > MAX_IMPORT_BYTES) throw new Error(TOO_LARGE_MESSAGE)
            upload.current = new AbortController()
            try {
              const saved = await request(endpoint('upload', { name: file.name }), {
                method: 'POST', body: file, signal: upload.current.signal, headers: { 'content-type': 'application/octet-stream' },
              })
              choose(saved.id, slot)
              setNotice('已导入 ' + saved.title)
            } finally { upload.current = null }
          })
        }
        function open(item) {
          setDraft(item || blank(state.engines))
          setChoice({})
          setOperation('cover')
          setStart(0)
          setLength(30)
          setError('')
          setNotice('')
        }
        function save(mode, copy = false) {
          void act('正在保存', async () => {
            const snapshot = { ...draft, id: copy ? '' : draft.id, expectedRevision: copy ? 0 : draft.revision }
            if (mode !== 'separate' && !snapshot.voiceId && profile) {
              if (selected) snapshot.voiceId = selected.id
              else if (prepare) {
                const version = await post('voice', { action: 'prepare', profileId: profile.id, engine, sampleId })
                snapshot.voiceId = version.id
              } else throw new Error('所选音色不可用，请重新选择音色或引擎。')
            }
            let project
            try {
              if (mode) {
                const job = await post('render', { draft: snapshot, mode, startMs: from, endMs: to, requestId: requestKey() })
                project = job.project
                revealResult.current = true
              } else project = await post('save', snapshot)
            } catch (err) {
              // act() refreshes the project list and shows the conflict actions.
              if (snapshot.id && err.code === 'studio-conflict') return
              throw err
            }
            // Preserve edits made while the save request was in flight.
            setDraft(current => current === draft ? project : { ...current, id: project.id, revision: project.revision })
            setNotice(mode ? '已提交制作任务' : '已保存版本 ' + project.revision)
          })
        }
        const processing = reference.jobId && state?.jobs.find(j => j.id === reference.jobId)
        const scanning = useRef('')
        useEffect(() => {
          if (!processing || processing.status !== 'done' || busy || scanning.current === processing.id) return
          scanning.current = processing.id
          const tracks = processing.outputs
          const id = tracks.clean || tracks.singer || tracks.lead || tracks.original
          const clip = { id, title: processing.project.title + ' · 提取人声', durationMs: processing.endMs }
          setExcerpt(clip)
          refEdit({ sourceId: id, input: 'dry', jobId: '', start: 0, ready: false })
          scan(clip)
        }, [processing, busy])
        const reload = () => void act('刷新中', loadSources)
        if (!state) return h('div', { style: styles.pageScroll }, error ?
          h('div', { style: styles.inlineError }, error, button('重试', reload, busy)) : note('正在读取作品…'))
        const source = state.assets.find(a => a.id === draft.sourceId)
        const sources = state.assets.filter(a => a.kind === 'source')
        const profiles = state.profiles || []
        const versions = state.voices.filter(v => v.status !== 'revoked')
        const pinned = state.voices.find(v => v.id === draft.voiceId)
        const profileId = pinned?.profileId || choice.profileId || ''
        const profile = profiles.find(p => p.id === profileId)
        const sampleType = pinned?.sampleType || profile?.sampleType
        const samples = profile?.[sampleType] || []
        const sampleId = pinned?.sampleId || choice.sampleId || profile?.sampleId
        const sample = samples.find(s => s.id === sampleId)
        const references = state.engines.references
        const matches = versions.filter(v => v.profileId === profileId && v.sampleId === sampleId && v.available)
        const engine = pinned?.engine || choice.engine || matches.find(v => v.status === 'enabled')?.engine ||
          matches[0]?.engine || references.find(e => e.available)?.id
        const selected = pinned || matches.find(v => v.engine === engine)
        const missing = Boolean((draft.voiceId && !pinned?.available) || (selected && selected.status !== 'enabled'))
        const prepare = !selected && sample && references.some(e => e.available && e.id === engine)
        const canRender = !missing && Boolean(choice.original || selected || prepare)
        function selectVoice(profileId, settings = {}) {
          setChoice({ profileId, ...settings })
          update({ voiceId: '', pitch: 0 })
          setError('')
          setNotice('')
        }
        const range = source?.durationMs || 0
        const from = Math.round(start * 1000), to = Math.min(range, from + Math.round(length * 1000))
        const invalidClip = from < 0 || to - from < 100 || length > 30
        const song = draft.input === 'song'
        const split = !!draft.splitHarmony
        const bySinger = !!draft.singerId
        const singer = bySinger && state.assets.find(a => a.id === draft.singerId)
        const self = bySinger && draft.singerId === source?.id
        const begin = draft.singerStartMs ?? 0
        const end = Math.min(singer?.durationMs || 0, begin + 10000)
        const badSinger = bySinger && (!singer || begin < 0 || end - begin < 3000 || draft.singerId === draft.bedId)
        const harmonyReady = !!state.engines.harmony
        const separator = draft.separator || 'htdemucs'
        const hd = !!state.engines.roformer
        const ht = state.engines.htdemucs ?? state.engines.separation
        const missingModel = song && !(separator === 'roformer' ? hd : ht)
        const missingDry = draft.dereverb && !state.engines.dereverb
        const blocked = busy || stale || pending || !source || missingModel || missingDry || (split && !harmonyReady) ||
          badSinger || (bySinger && (!state.engines.singer || draft.duet && !state.engines.duet))
        const refs = referenceOptions(state, excerpt)
        const ref = refs.find(a => a.id === reference.sourceId)
        const assetOption = item => [item.id, item.title + ' · ' + formatClock(item.durationMs / 1000)]
        const alignBed = () => void act('对齐伴奏', async () => {
          const { sourceId, bedId } = draft
          const { offsetMs } = await post('align', { sourceId, bedId })
          setDraft(current => current === draft ? { ...current, offsetMs } : current)
          setNotice(offsetMs ? '已设置伴奏偏移 ' + offsetMs + ' 毫秒，请试听确认。' : '歌曲与伴奏已对齐，偏移为 0 毫秒。')
        })
        const drop = (key, label) => h('button', { type: 'button', className: 'rv-upload', disabled: !!busy,
          'aria-label': '导入' + label, 'data-dragging': dragging || undefined,
          onClick: () => pick(key),
          onDragOver: e => { e.preventDefault(); if (!busy) setDragging(true) },
          onDragLeave: () => setDragging(false),
          onDrop: e => {
            e.preventDefault()
            setDragging(false)
            if (busy || key === 'reference' && underway) return
            const files = e.dataTransfer.files
            if (files.length !== 1) return setError('一次请选择一个音频或视频文件。')
            add(files[0], key)
          },
        }, voiceIcon('wave', 36), h('strong', null, dragging ? '松开以导入' : '拖入' + label + '，或点击选择文件'),
        h('span', null, key === 'reference' ? '歌曲、带混响的人声或干声' : song ? '音频或视频 · 保留原始音轨' : '单独的人声录音 · 可稍后添加伴奏'))
        function slot(name, key, items, value, placeholder) {
          const disabled = busy || key === 'reference' && underway
          const menu = () => select(name, value, [['', placeholder], ...items.map(assetOption)], id => choose(id, key), disabled)
          if (!value && (key === 'sourceId' || key === 'reference')) {
            return h(React.Fragment, null, drop(key, name), items.length ? menu() : null)
          }
          if (!items.length && !value) return button('导入' + name, () => pick(key), disabled)
          return h('div', { style: { ...stack, gridTemplateColumns: 'minmax(0,1fr) auto', alignItems: 'end' } },
            menu(), button('换文件', () => pick(key), disabled, false, { 'aria-label': '导入' + name, style: { height: 31 } }))
        }
        function playerFor(item, control) {
          return h('audio', { controls: true, ref: control, key: item.id, style: audioStyle, src: url(item.id), preload: 'metadata',
            onPause: e => { if (audition.current?.node === e.currentTarget && e.currentTarget.paused) stopTimer() },
          })
        }
        function listen(control, begin, end) {
          const node = control.current
          if (!node) return
          if (audition.current?.node === node && !node.paused &&
              audition.current.begin === begin && audition.current.end === end) return node.pause()
          stopTimer()
          const clip = { node, begin, end }
          audition.current = clip
          // Browser timeupdate events may be farther apart than a short cut.
          function tick() {
            if (audition.current !== clip || control.current !== node || node.paused) return
            const left = (end - node.currentTime * 1000) / node.playbackRate
            if (left > 4) clip.timer = setTimeout(tick, Math.min(left, 150))
            else { node.pause(); node.currentTime = end / 1000 }
          }
          node.currentTime = begin / 1000
          void node.play().then(tick).catch(e => {
            if (audition.current !== clip || e.name === 'AbortError') return
            stopTimer()
            setError('无法播放选段，请检查素材和浏览器支持的格式。')
          })
        }
        const startMs = Math.round(reference.start * 1000)
        const wanted = Math.round(reference.seconds * 1000)
        const endMs = Math.min(ref?.durationMs || 0, startMs + wanted)
        // Scanning a complete song would pick up the backing during an intro.
        // Use its isolated vocal only after a full separation has finished.
        const singerTrack = self && song ? state.jobs.find(j => j.mode !== 'preview' && j.outputs?.original &&
          j.project.input === 'song' && j.project.sourceId === source.id &&
          (j.project.separator || 'htdemucs') === separator)?.outputs.original : singer?.id
        const soloPlayer = self && (!song || !singerTrack) ? player : singerPlayer
        const suggest = (sourceId, durationMs, apply) => void act('选择参考片段', async () => {
          const range = await post('voice', { action: 'suggest', sourceId, durationMs })
          apply(range.startMs)
          setNotice('已按音量避开静音，请试听确认只有一人演唱。')
        })
        const findSinger = () => suggest(singerTrack, 10000, at => setDraft(current => current === draft
          ? { ...current, singerStartMs: at } : current))
        const validRange = ref && reference.seconds >= 3 && reference.seconds <= 20 && startMs >= 0 && endMs - startMs >= 3000
        const engineName = engine => references.find(e => e.id === engine)?.label || (engine === 'rvc' ? 'RVC' : engine)
        const voiceLabels = new Map(state.voices.map(v => [v.id, v.name + ' · ' + engineName(v.engine)]))
        const profileOptions = profiles.map(p => [p.id, p.name + (profiles.some(x => x.id !== p.id && p.name === x.name) ? ' · ' + p.id.slice(4, 10) : '')])
        function useExcerpt(clip, at) {
          setExcerpt(clip)
          refEdit({ sourceId: clip.id, input: 'dry', start: Math.min(at, clip.durationMs / 1000 - 3),
            jobId: '', ready: true })
          switchTo('extract')
        }
        function scan(clip) {
          void act('查找清晰片段', async () => {
            const durationMs = Math.min(12000, clip.durationMs)
            const range = await post('voice', { action: 'suggest', sourceId: clip.id, durationMs })
            setReference(r => r.sourceId === clip.id ? { ...r, ready: true, start: range.startMs / 1000,
              seconds: durationMs / 1000 } : r)
          })
        }
        const pure = reference.input === 'dry' || ref && ref.kind !== 'source'
        const hasMusic = !pure && reference.input === 'song'
        const separateLead = !pure && (reference.lead ?? harmonyReady)
        const clean = !pure && (reference.clean ?? !!state.engines.dereverb)
        const underway = processing?.status === 'running'
        function extract() {
          if (pure) return scan(ref)
          void act('开始提取', async () => {
            const job = await post('render', { mode: 'separate', requestId: requestKey(), draft: {
              ...blank(state.engines), expectedRevision: 0, sourceId: ref.id, input: hasMusic ? 'song' : 'vocal',
              title: '提取 · ' + ref.title, splitHarmony: separateLead, dereverb: clean,
            } })
            refEdit({ jobId: job.id })
          })
        }
        const attach = profiles.find(p => p.id === reference.profileId)
        const saveSample = modelId => void act('保存音色', async () => {
          const result = await post('voice', {
            name: reference.name, profileId: modelId ? undefined : reference.profileId,
            ...(modelId ? { action: 'add', engine: 'rvc', modelId } : { action: 'extract', sourceId: ref.id, startMs, endMs }),
          })
          setReference({ sourceId: '', name: '', start: 0, seconds: 12, input: 'song' })
          setExcerpt(null)
          switchTo('cover')
          selectVoice(result.profileId, modelId ? {} : { sampleId: result.id })
          if (modelId) update({ voiceId: result.id })
          setNotice('已保存到「' + result.name + '」，选择歌曲即可翻唱。')
        })
        const targetFields = model => h(React.Fragment, null,
          !model && profiles.length ? select('保存到', reference.profileId || '', [['', '新建音色'], ...profileOptions],
            profileId => refEdit({ profileId }), busy) : null,
          !attach || model ? field('音色名称', reference.name, name => refEdit({ name }), { maxLength: 40, placeholder: '给这个声音起个名字' }) : null,
          button(model ? '添加模型音色' : '保存到音色库', () => saveSample(model), busy ||
            (model || !attach) && !reference.name.trim() || !model && !validRange, true))
        const unavailable = hasMusic && !(hd || ht) || !pure && !hasMusic && !(separateLead || clean) ||
          separateLead && !harmonyReady || clean && !state.engines.dereverb
        const extractPanel = extracting && block(null,
          slot('参考录音', 'reference', refs, reference.sourceId, '选择录音、歌曲或已提取的人声'),
          ref ? playerFor(ref, refPlayer) : null,
          ref && ref.kind === 'source' ? select('素材类型', reference.input, [
            ['song', '完整歌曲 · 分离伴奏'], ['wet', '带和声或混响的人声'], ['dry', '纯人声 · 直接截取']],
          input => refEdit({ input, jobId: '', ready: false }), busy || underway) : null,
          ref && !pure ? more('人声处理' + (separateLead ? ' · 主唱分离' : '') + (clean ? ' · 去混响' : ''),
            toggle('分离主唱与和声', separateLead, lead => refEdit({ lead }), busy || underway || !harmonyReady),
            toggle('去除原混响', clean, clean => refEdit({ clean }), busy || underway || !state.engines.dereverb),
            !harmonyReady ? note('主唱分离模型未就绪') : null,
            !state.engines.dereverb ? note('去混响模型未就绪') : null) : null,
          ref && unavailable ? h('div', { style: row }, note(hasMusic ? '请配置可用的伴奏和人声分离模型。' : '请选择可用的人声处理方式，或改用纯人声。'),
            button('查看模型', () => navigate('models', { tab: 'studio' }), busy, false, { style: styles.linkButton })) : null,
          ref && ref.durationMs < 3000 ? note('素材太短，请选择至少 3 秒的录音。') : null,
          underway ? h('div', { style: stack }, note(names[processing.phase] || '提取中'), progressBar(processing.progress),
            button('取消提取', () => act('取消中', () => post('cancel', { id: processing.id })), busy)) : null,
          processing?.error ? h('div', { style: styles.inlineError }, processing.error) : null,
          ref && !underway && !reference.ready ? button(pure ? '选取有声片段' : '提取人声', extract,
            busy || pending || ref.durationMs < 3000 || unavailable, true) : null,
          ref && pure && ref.durationMs >= 3000 && !underway ? h(React.Fragment, null,
            h('div', { style: row },
              button('回听选段', () => listen(refPlayer, startMs, endMs), busy || !validRange),
              note(validRange ? rangeLabel(startMs, endMs) + ' · 请确认只有一人演唱' : '请选取 3 到 20 秒独唱。')),
            more('调整选段',
              h('div', { style: two },
                field('参考起点（秒）', reference.start, start => refEdit({ start }), { type: 'number', min: 0, step: .1 }),
                field('参考时长（秒）', reference.seconds, seconds => refEdit({ seconds }), { type: 'number', min: 3, max: 20, step: .1 })),
              h('div', { style: row },
                button('取播放位置', () => refEdit({ start: Math.round(refPlayer.current.currentTime * 10) / 10 }), busy),
                button('避开静音', () => suggest(ref.id, Math.min(wanted, ref.durationMs), at => refEdit({ start: at / 1000 })),
                  busy || wanted < 3000 || wanted > 20000))),
            targetFields()) : null,
          !ref && state.engines.rvc.length ? more('使用已有 RVC 模型',
            select('模型', reference.modelId || '', [['', '选择模型'], ...state.engines.rvc.map(m => [m.id, m.name])],
              modelId => refEdit({ modelId }), busy),
            reference.modelId ? targetFields(reference.modelId) : null) : null)

        const backing = slot('伴奏', 'bedId', state.assets.filter(a => a.kind !== 'original' && a.id !== source?.id), draft.bedId,
          song ? '使用分离出的伴奏' : '无伴奏')
        const hasBed = song || !!draft.bedId
        const mix = [
          draft.pitch && (draft.pitch > 0 ? '高八度' : '低八度'),
          draft.offsetMs && '偏移 ' + draft.offsetMs + ' ms',
          draft.vocalDb && (bySinger ? '指定歌手 ' : split ? '主唱 ' : '人声 ') + draft.vocalDb + ' dB',
          bySinger && (draft.muteOthers ? '其余人声静音' : '其余人声 ' + (draft.othersDb ?? 0) + ' dB'),
          split && (draft.muteHarmony ? '和声静音' : '和声 ' + (draft.harmonyDb ?? 0) + ' dB'),
          draft.reverb && '混响 ' + draft.reverb + '%',
          hasBed && (draft.muteBed ? '伴奏静音' : draft.bedDb && '伴奏 ' + draft.bedDb + ' dB'),
        ].filter(Boolean)
        const titles = new Set()
        const duplicates = new Set()
        for (const project of state.projects) {
          if (titles.has(project.title)) duplicates.add(project.title)
          titles.add(project.title)
        }
        const projectOption = p => [p.id, p.title + ' · v' + p.revision + (duplicates.has(p.title) ? ' · ' + p.id.slice(0, 8) : '')]
        const locked = pending || !!busy
        const operationTabs = h('div', { role: 'group', 'aria-label': '翻唱操作', style: { ...two, gap: 4, padding: 4, border: '1px solid ' + LINE, borderRadius: 10 } },
          ...[['extract', '提取音色'], ['cover', '选择音色翻唱']].map(([id, title]) => button(title, () => switchTo(id), busy, false, {
            key: id, 'aria-pressed': operation === id, style: { ...styles.workspaceTab, justifyContent: 'center',
              ...(operation === id ? styles.workspaceTabActive : {}), width: '100%', minHeight: 36, padding: '6px 4px' },
          })))
        const custom = choice.original ? 'original' : profileId
        const voiceField = h(React.Fragment, null,
          select('演唱音色', custom, [['', '从音色库选择'], ...profileOptions,
            ...(custom && !profile && custom !== 'original' ? [[custom, '音色不可用', true]] : []),
            ['original', '保留原声 · 只混音']], id => selectVoice(id === 'original' ? '' : id, { original: id === 'original' }), busy),
          !profiles.length ? note('还没有参考音色。先提取一段歌声，或在音色库添加朗读样本。') : null,
          missing || (profileId && !profile) ? h('div', { style: styles.inlineError }, '原歌声已停用或引擎已变化，请重新选择。') : null,
          profile && sampleType !== 'model' ? h(React.Fragment, null,
            h('div', { style: row },
              h('span', { style: styles.badge }, sampleType === 'speech' ? '复用朗读样本' : '歌唱样本'),
              note([sample && (sample.durationMs / 1000).toFixed(1) + ' 秒', engine && engineName(engine)].filter(Boolean).join(' · '))),
            more('参考片段与引擎',
              samples.length > 1 ? select('参考片段', sampleId, samples.map((s, i) => [s.id,
                (sampleType === 'speech' ? '朗读 ' : '歌唱 ') + (i + 1) + ' · ' + (s.durationMs / 1000).toFixed(1) + ' 秒']),
              sampleId => selectVoice(profileId, { sampleId }), busy) : null,
              sample?.preset ? note('使用本机 V5 预置的朗读样本，可在音色库试听。') : sample ? h('audio', { key: sampleId, controls: true, preload: 'none', style: audioStyle,
                src: API + '/voice/reference-audio?kind=' + sampleType + '&id=' + sampleId }) : null,
              select('翻唱引擎', engine || '', references.map(e => [e.id, e.label + (e.available ? '' : ' · 未就绪'), !e.available]),
                engine => selectVoice(profileId, { sampleId, engine }), busy),
              pinned ? button('重新选择首选样本', () => selectVoice(profileId), busy, false, { style: styles.linkButton }) : null),
            !sample ? note('样本已变化，请重新选择音色。') : null,
            !engine || !prepare && !selected && sample ? button('配置翻唱模型', () => navigate('models', { tab: 'studio' }), busy) : null) : null)
        const vocalOptions = source && more('人声分离与处理',
          select('人声处理方式', bySinger ? 'singer' : split ? 'harmony' : 'all',
            [['all', '全部人声'], ['harmony', '分离主唱与和声', !harmonyReady && !split],
              ['singer', '按歌手提取', !state.engines.singer && !bySinger]],
            mode => update({ singerId: mode === 'singer' ? source.id : '', singerStartMs: 0, splitHarmony: mode === 'harmony' }), busy),
          !harmonyReady && split ? note(state.engines.harmonyIssue || '主唱分离未就绪，请检查 UVR-MDX Karaoke 2。') : null,
          !state.engines.singer && bySinger ? note(state.engines.singerIssue || '按歌手提取需要 ACappellaSet。') : null,
          bySinger ? h(React.Fragment, null,
            note('从原歌手的独唱中提取声音，换成所选演唱音色。'),
            slot('原歌手参考', 'singerId', state.assets.filter(a => a.id !== draft.bedId && a.kind !== 'instrumental'),
              draft.singerId, '使用当前音轨'),
            self ? note(!song ? '从当前干声截取独唱。' : singerTrack ? '用已分离的人声核对独唱。' :
              '试听播放原曲，提取时先分离人声再截取独唱。') : null,
            singerTrack && soloPlayer === singerPlayer ? playerFor({ id: singerTrack }, singerPlayer) : null,
            h('div', { style: { ...row, alignItems: 'end' } },
              field('独唱起点（秒）', begin / 1000, v => update({ singerStartMs: Math.round(v * 1000) }),
                { type: 'number', min: 0, max: Math.max(0, (singer?.durationMs || 0) - 3000) / 1000, step: 0.1 }),
              button('取当前播放位置', () => update({ singerStartMs: Math.round((soloPlayer.current?.currentTime || 0) * 1000) }),
                busy || !singer, false, { style: styles.linkButton }),
              singerTrack && singer?.durationMs > 10000 ? button('避开静音', findSinger, busy) : null,
              button('试听独唱片段', () => listen(soloPlayer, begin, end), busy || badSinger)),
            badSinger ? h('div', { style: styles.inlineError }, '请选择独唱干声或当前音轨，起点后至少保留 3 秒。') :
              note(rangeLabel(begin, end) + ' · 最多取 10 秒。避开前奏、和声与合唱，提取后先单听指定歌手。')) : null,
          split ? note('只转换主唱，原和声可在混音设置中调节或静音。轮唱的歌手可能都在主唱轨。') : null,
          more(['提取设置', song && (separator === 'roformer' ? 'RoFormer' : 'HTDemucs'),
            bySinger && draft.duet && '叠唱增强', draft.dereverb && '去原混响'].filter(Boolean).join(' · '),
            song ? select('人声提取模型', separator, [
              ['roformer', 'Mel-Band RoFormer' + (hd ? ' · 精细' : ' · 未就绪'), !hd],
              ['htdemucs', 'HTDemucs' + (ht ? '' : ' · 未就绪'), !ht],
            ], separator => update({ separator }), busy) : null,
            bySinger && (state.engines.duet || draft.duet) ? toggle('双人叠唱增强', draft.duet,
              duet => update({ duet }), busy || (!state.engines.duet && !draft.duet)) : null,
            bySinger && state.engines.duetIssue ? note(state.engines.duetIssue) : null,
            toggle('去除原混响', draft.dereverb, dereverb => update({ dereverb }), busy || (!state.engines.dereverb && !draft.dereverb)),
            note(state.engines.dereverb ? '只处理准备换声的人声。可在分轨结果对比处理前后。' :
              state.engines.dereverbIssue || '去混响需要单独配置 RoFormer 去混响模型。'),
            !harmonyReady && !split ? note(state.engines.harmonyIssue || '主唱分离需要 UVR-MDX Karaoke 2。') : null,
            !state.engines.singer && !bySinger ? note(state.engines.singerIssue || '按歌手提取需要 ACappellaSet。') : null),
          bySinger && draft.duet && !state.engines.duet ? note('请检查 UNMIXX，或在提取设置里关闭双人叠唱增强。') : null,
          (song || split || bySinger || draft.dereverb) ? button(
            bySinger ? '提取指定歌手' : split ? (song ? '分离主唱、和声与伴奏' : '分离主唱与和声') :
              !song ? '生成人声去混响版' : draft.dereverb ? '分离并去混响' : '仅分离人声与伴奏',
            () => save('separate'), blocked) : null,
          !song || draft.bedId ? backing : null)
        const mixOptions = source && more(['混音设置', ...mix].join(' · '),
          song && !draft.bedId ? backing : null,
          draft.bedId ? h(React.Fragment, null,
            field('伴奏偏移（毫秒，正值延后）', draft.offsetMs, offsetMs => update({ offsetMs }),
              { type: 'number', min: -60000, max: 60000, disabled: !!busy }),
            song ? button('自动对齐同版伴奏', alignBed, busy, false,
              { style: styles.linkButton, title: '查找前后 60 秒内的固定偏移，不变速。请试听确认。' }) : null) : null,
          selected && !missing ? select('人声音域', draft.pitch, [[0, '原调'], [-12, '低八度'], [12, '高八度']],
            n => update({ pitch: Number(n) })) : null,
          gain(bySinger ? '指定歌手' : split ? '主唱' : '人声', draft.vocalDb, vocalDb => update({ vocalDb })),
          bySinger ? gain('其余人声', draft.othersDb ?? 0, othersDb => update({ othersDb }), !!draft.muteOthers) : null,
          split ? gain('和声', draft.harmonyDb ?? 0, harmonyDb => update({ harmonyDb }), !!draft.muteHarmony) : null,
          hasBed ? gain('伴奏', draft.bedDb, bedDb => update({ bedDb }), !!draft.muteBed) : null,
          bySinger || split || hasBed ? h('div', { style: row },
            bySinger ? toggle('静音其余人声', draft.muteOthers, muteOthers => update({ muteOthers })) : null,
            split ? toggle('静音和声', draft.muteHarmony, muteHarmony => update({ muteHarmony })) : null,
            hasBed ? toggle('静音伴奏', draft.muteBed, muteBed => update({ muteBed })) : null) : null,
          gain('空间混响', draft.reverb ?? 0, reverb => update({ reverb }), false, true),
          selected && !missing ? toggle('自然混音', draft.natural, natural => update({ natural })) : null,
          selected && !missing && draft.natural ? note('跟随原演唱力度，缓和突出的齿音，为混音留出峰值余量。') : null,
          button('重置混音', () => update(mixDefaults), busy, false, { style: styles.linkButton }))
        const previewOptions = source && more('试听范围与作品',
          field('作品名称', draft.title, title => update({ title }), { placeholder: '默认使用素材名', maxLength: 96 }),
          h('div', { style: row },
            note(rangeLabel(from, to)),
            button('从播放位置开始', () => setStart(Math.round((player.current?.currentTime || 0) * 1000) / 1000),
              busy, false, { style: styles.linkButton })),
          more('调整试听范围',
            h('div', { style: two }, field('起点（秒）', start, setStart, { type: 'number', min: 0, max: range / 1000, step: .1 }),
              field('片段时长（秒）', length, setLength, { type: 'number', min: .1, max: 30, step: .1 })),
            button('试听原片段', () => listen(player, from, to), busy || invalidClip, false, { title: '再点一次暂停' })),
          button('保存草稿', () => save(), busy || stale || badSinger))
        const editor = !extracting && h('div', { style: stack },
          stale ? h('div', { ref: conflict, role: 'alert', style: styles.noticeCard },
            '此作品已更新到 v' + latest.revision + '。当前修改仍保留在 v' + draft.revision + ' 的草稿中。',
            h('div', { style: styles.buttonRow },
              button('放弃修改并载入新版', () => open(latest), busy),
              button('另存为新作品', () => save(null, true), busy || !source || missing))) : null,
          block(null,
            slot(song ? '歌曲' : '干声', 'sourceId', song ? sources : state.assets.filter(a => a.kind !== 'instrumental'), draft.sourceId, '选择或导入原始音频'),
            source ? playerFor(source, player) : null,
            !source && song ? note('已有干声？在素材选项中切换。') : null,
            more('素材选项' + (!song ? ' · 已有干声' : ''),
              h('div', { style: two },
                button('完整歌曲', () => update({ ...sourceMode('song'), sourceId: source?.kind === 'original' ? '' : draft.sourceId }),
                  busy, false, { 'aria-pressed': song, style: song ? styles.workspaceTabActive : {} }),
                button('已有干声', () => update(sourceMode('vocal')), busy, false,
                  { 'aria-pressed': !song, style: !song ? styles.workspaceTabActive : {} })),
              recordings.length || syntheses.length ? select('从资料库选择', '', [['', '选择已有录音或配音'],
                ...recordings.map(s => ['r:' + s.id, '录音 · ' + s.title + ' · ' + formatDate(s.createdAt)]),
                ...syntheses.map(s => ['s:' + s.id, '配音 · ' + s.title + ' · ' + formatDate(s.createdAt)])],
              value => value && act('载入素材', async () => {
                const id = value.slice(2)
                const recording = recordings.find(r => r.id === id)
                const original = recording && sources.find(a => a.id === recording.studioAssetId)
                const item = original || (recording ? await post('recording', { recordingId: id }) : await post('synthesis', { id }))
                choose(item.id, 'sourceId')
                if (!original) update(sourceMode('vocal'))
                setNotice(original ? '已载入原始音轨' : '已复制到制作素材库')
              })) : null,
              onReview && source?.kind === 'source' ? h('button', { type: 'button', disabled: !!busy, style: { ...styles.linkButton, justifySelf: 'start' },
                onClick: () => void act('准备校对副本', async () => onReview(await post('recording', { assetId: source.id }))) },
                '转写与校对') : null,
              source ? note(source.sampleRate / 1000 + ' kHz · ' + formatClock(range / 1000)) : null),
            voiceField,
            source ? h(React.Fragment, null,
              missingModel ? note(separator === 'roformer' ? state.engines.roformerIssue || 'RoFormer 未就绪，请检查提取设置。' :
                '未检测到 HTDemucs，请配置分轨模型、切换提取设置或选择已有干声。') : null,
              missingModel || missingDry ? h('button', { type: 'button', style: styles.linkButton,
                onClick: () => navigate('models', { tab: 'studio' }) }, '查看翻唱模型') : null,
              missingDry ? note(state.engines.dereverbIssue || '去混响未就绪，请补齐模型或关闭去混响。') : null,
              invalidClip ? h('div', { style: styles.inlineError }, '请调整试听范围，选取 0.1 到 30 秒。') : null,
              h('div', { style: two },
                button('生成试听', () => save('preview'), blocked || !canRender || invalidClip),
                button('生成整曲', () => save('full'), blocked || !canRender, true)),
              more('更多设置', vocalOptions, mixOptions, previewOptions)) : null,
            h('div', { style: { ...row, justifyContent: 'space-between' } },
              button('管理音色', () => navigate('voices'), busy, false, { style: styles.linkButton }),
              source ? button('新建翻唱', () => open(null), locked, false, { style: styles.linkButton }) : null)),
          state.projects.length ? more('已保存的作品 · ' + state.projects.length,
            select('打开作品', draft.id || '', [['', '新作品'], ...state.projects.map(projectOption)],
              id => open(state.projects.find(p => p.id === id)), busy)) : null)
        const history = job => h(Output, { key: job.id, job, url, busy, latest: job === state.jobs[0],
          archive: id => API + endpoint('tracks', { id }), voiceLabels,
          onReference: useExcerpt,
          previous: job.outputs?.mix && state.jobs.slice(state.jobs.indexOf(job) + 1).find(old =>
            old.outputs?.mix && old.outputs.mix !== job.outputs.mix && old.project.sourceId === job.project.sourceId && old.startMs === job.startMs &&
            old.endMs === job.endMs && old.mode === job.mode),
          load: take => {
            open({ ...take.project, id: '', revision: 0 })
            if (take.mode === 'preview') {
              setStart(take.startMs / 1000)
              setLength((take.endMs - take.startMs) / 1000)
            }
            setNotice('已作为新作品载入')
          },
          cancel: () => act('取消中', () => post('cancel', { id: job.id })),
          retry: () => act('提交中', () => post('render', { retryId: job.id, requestId: requestKey() })),
        })
        const hasHistory = state.jobs.length > 0
        const current = state.jobs[0]
        const showLatest = hasHistory && (pending || current.project.id === draft.id)
        const columns = wide && showLatest && !extracting
        return h('div', { style: styles.pageScroll, 'data-studio': true, onPlayCapture: event => {
          for (const other of event.currentTarget.querySelectorAll('audio')) if (other !== event.target) other.pause()
        } },
        h('input', { type: 'file', ref: picker, accept: 'audio/*,.flac,.m4a,.ogg,.mp4,.mov,.mkv,.webm', style: { display: 'none' },
          onChange: e => { add(e.target.files?.[0]); e.target.value = '' } }),
        h('div', { style: { ...stack, maxWidth: columns ? 1160 : 640, margin: '0 auto' } },
          operationTabs,
          error ? h('div', { ref: errorPane, role: 'alert', style: { ...styles.inlineError, marginBottom: 10 } }, error) : null,
          incoming && !extracting && draft.sourceId !== sharedAsset ? h('div', { style: { ...row, marginBottom: 10 } },
            note('已导入「' + incoming.title + '」'),
            button('用作歌曲', adoptIncoming, busy), button('保留当前歌曲', () => setSharedAsset(''), busy)) : null,
          busy || notice ? h('div', { role: 'status', style: { ...row, color: MUTED, fontSize: 12, marginBottom: 8 } }, busy || notice,
            busy === '导入中' ? button('取消导入', () => upload.current?.abort()) : null) : null,
          h('div', { style: {
              ...stack, gridTemplateColumns: columns ? 'repeat(2,minmax(0,1fr))' : 'minmax(0,1fr)', alignItems: 'start',
          } },
            extracting ? extractPanel : editor,
            !extracting && h('div', { style: stack, ref: historyPane },
              showLatest ? block('本次制作', history(current)) : null,
              state.jobs.length > Number(showLatest) ? more('制作历史 · ' + (state.jobs.length - Number(showLatest)),
                ...state.jobs.slice(Number(showLatest), limit).map(history),
                limit < state.jobs.length ? button('加载更多', () => setLimit(limit + 6)) : null) : null,
              sources.length ? more('原始素材 · ' + sources.length, ...sources.map(a => h('div', { key: a.id, style: row },
                h('span', { style: { flex: 1, minWidth: 0, fontSize: 12, overflowWrap: 'anywhere' } }, a.title),
                h('a', { href: url(a.id) + '&download=1', style: styles.link, download: a.title }, '下载原件'),
                button('删除', () => { if (window.confirm('删除这份未被作品引用的素材？')) void act('正在删除', async () => {
                  await post('remove', { id: a.id })
                  if (draft.sourceId === a.id) update({ sourceId: '' })
                  if (draft.singerId === a.id) update({ singerId: '', singerStartMs: 0 })
                  if (draft.bedId === a.id) update({ bedId: '', offsetMs: 0 })
                }) }, busy, false, { style: { color: DANGER } })))) : null)),
          button('刷新', reload, busy, false, { style: { ...styles.linkButton, justifySelf: 'end', color: MUTED } })))
      }
      return { StudioPage }
    }
  }
})
