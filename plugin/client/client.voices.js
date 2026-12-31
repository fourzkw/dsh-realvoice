window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.voices.js',
  factory() {
    return { create }

    function create({
      React, h, API, fetchAudio, LANGUAGES, MUTED, LINE, LINK, styles, forUse, voiceName, voiceLanguage, VoiceSelect, useOnFocus,
      voiceGrid, useEngineCatalog, clipSeconds, SettingsCard, StatusBadge, request,
      displayText, formatDuration, useGlobalProfile, jsonPost, requestKey, voiceIcon,
    }) {
      const { useCallback, useEffect, useState, useRef } = React

      const referenceLanguages = [...LANGUAGES.filter(([code]) => code !== 'auto'), ['es', '西班牙语'], ['ar', '阿拉伯语']]
      const compatible = (engines, language) => engines.filter(row => row.languages.includes(language))

      function ReferenceForm({ recordings, selectedId, onCreate, onImport, busy, engines, profile }) {
        const [name, setName] = useState(profile?.name || '')
        const [language, setLanguage] = useState('zh')
        const [recording, setRecording] = useState(selectedId || '')
        const source = recordings.find(item => item.id === recording) || recordings[0]
        const [from, setFrom] = useState('0')
        const [to, setTo] = useState('')
        const [prompt, setPrompt] = useState('')
        const [segments, setSegments] = useState([])
        const [reviewed, review] = useState(false)
        const [issue, setIssue] = useState('')
        const player = useRef(null)
        const startMs = Math.round(Number(from) * 1000)
        const endMs = Math.round(Number(to) * 1000)
        const valid = Boolean(source && from !== '' && to !== '' && startMs >= 0 && endMs <= source.durationMs
          && endMs - startMs >= 3000 && endMs - startMs <= 10000)
        useEffect(() => {
          if (!source) return
          setFrom('0')
          setTo(String(clipSeconds(Math.min(8000, source.durationMs))))
          setPrompt('')
          setSegments([])
          setIssue('')
          const abort = new AbortController()
          request(`/transcript?id=${source.id}`, { signal: abort.signal })
            .then(body => { if (!abort.signal.aborted) setSegments(body?.transcript?.segments || []) })
            .catch(() => {})
          return () => abort.abort()
        }, [source?.id])
        useEffect(() => {
          player.current?.pause()
          review(false)
        }, [source?.id, startMs, endMs])
        if (!source) return h('div', { style: styles.noticeCard }, '先导入一段清晰的独白。',
          h('button', { type: 'button', style: styles.linkButton, onClick: onImport }, '前往录音与分析'))
        const suggestion = segments.filter(seg => seg.startMs < endMs && seg.endMs > startMs).map(displayText).join(' ')
        const targets = compatible(engines, language)
        const ready = targets.length > 0 && valid && prompt.trim() && name.trim() && !busy
        function field(label, value, change, options = {}) {
          return h('label', { style: { ...styles.field, minWidth: 0 } },
            h('span', { style: styles.fieldLabel }, label),
            h('input', {
              style: { ...styles.input, boxSizing: 'border-box', minWidth: 0, width: '100%' }, value, 'aria-label': label,
              onChange: e => change(e.target.value), ...options,
            }))
        }
        async function play() {
          try {
            setIssue('')
            const audio = player.current
            if (!audio.paused) { audio.pause(); return }
            audio.currentTime = startMs / 1000
            await audio.play()
          } catch { setIssue('播放失败，请重新选择录音。') }
        }
        return h('div', { style: { paddingBottom: 8 } },
          h(VoiceSelect, {
            label: '样本来源', value: source.id,
            choices: recordings.map(r => [r.id, r.title + ' · ' + formatDuration(r.durationMs)]), onChange: setRecording,
          }),
          h('div', { style: voiceGrid },
            field('起点（秒）', from, setFrom, { type: 'number', min: 0, step: 0.01 }),
            field('终点（秒）', to, setTo, { type: 'number', min: 0, step: 0.01 }),
          ),
          h('audio', {
            ref: player, preload: 'none', src: `${API}/audio?id=${source.id}`,
            onTimeUpdate: e => {
              const audio = e.currentTarget
              if (audio.currentTime * 1000 >= endMs - 80) {
                audio.pause()
                if (valid) review(true)
              }
            },
            onEnded: () => { if (valid) review(true) },
          }),
          h('div', { style: styles.buttonRow },
            h('button', { type: 'button', style: { ...styles.button, ...(!valid ? styles.disabled : {}) }, disabled: !valid, onClick: play }, reviewed ? '再次回听' : '回听所选片段'),
            h('span', { style: styles.muted }, valid ? clipSeconds(endMs - startMs) + ' 秒' + (reviewed ? ' · 已回听' : '') : '请选择 3 至 10 秒的独白。'),
          ),
          h('div', { style: voiceGrid },
            profile ? h('strong', { style: styles.fieldLabel }, '添加到 ' + profile.name) : field('参考音色名称', name, setName, { maxLength: 40, placeholder: '例如 我的旁白' }),
            h(VoiceSelect, { label: '样本语种', value: language,
              choices: referenceLanguages.filter(([code]) => compatible(engines, code).length),
              onChange: setLanguage }),
          ),
          h('label', { style: styles.field },
            h('span', { style: styles.fieldLabel }, '片段原话'),
            h('textarea', {
              style: { ...styles.textarea, minHeight: 58 }, 'aria-label': '片段原话', value: prompt, maxLength: 300,
              placeholder: '逐字核对所选片段说了什么', rows: 2, onChange: e => setPrompt(e.target.value),
            }),
          ),
          suggestion && valid ? h('button', {
            type: 'button', style: styles.linkButton, onClick: () => setPrompt(suggestion.slice(0, 300)),
          }, '填入相交段落的转写，需核对首尾') : null,
          h('div', { style: { ...styles.fieldHint, marginTop: 6 } },
            targets.length ? '保存后可直接用于 ' + targets.map(row => row.name).join('、') + ' 和翻唱。' : '正在读取兼容引擎…'),
          issue ? h('div', { style: styles.inlineError }, issue) : null,
          h('div', { style: styles.buttonRow },
            h('button', {
              type: 'button', style: { ...styles.primaryButton, ...(!ready ? styles.disabled : {}) }, disabled: !ready,
              onClick: () => onCreate({ action: 'create', profileId: profile?.id, recordingId: source.id, name, language, prompt, startMs, endMs }),
            }, profile ? '保存朗读样本' : '保存参考音色'),
          ),
        )
      }

      // Only the current reference keeps its A/B clips. Presets use one player
      // and are discarded immediately on switch, just like pending requests.
      function usePreview() {
        const [clip, setClip] = useState()
        const active = useRef(null)
        const player = useRef(null)
        const cache = useRef(new Map())
        const stop = useCallback((keepId) => {
          player.current?.pause()
          player.current = null
          const run = active.current
          active.current = null
          if (run?.pending) {
            run.controller.abort()
            void request('/voice/cancel', jsonPost({ requestId: run.requestId })).catch(() => {})
          }
          if (run?.provider && run.src) URL.revokeObjectURL(run.src)
          for (const [engine, sample] of cache.current) {
            if (sample.id === keepId && sample.until > Date.now()) continue
            URL.revokeObjectURL(sample.src)
            cache.current.delete(engine)
          }
          setClip(null)
        }, [])
        useEffect(() => () => stop(), [stop])

        function cached(id, engine) {
          const sample = cache.current.get(engine)
          if (sample?.id === id && sample.until > Date.now()) return sample
        }
        function discard(id, engine) {
          const sample = cache.current.get(engine)
          if (sample?.id !== id) return
          cache.current.delete(engine)
          if (active.current?.src === sample.src) stop(id)
          URL.revokeObjectURL(sample.src)
        }

        async function start(item, { provider, engine }) {
          const id = item.id
          const sample = cached(id, engine?.id)
          stop(engine ? id : undefined)
          const key = { id, provider, engine: engine?.id, requestId: requestKey() }
          if (sample) {
            active.current = sample
            setClip({ ...sample, ...key })
            return
          }
          const run = { ...key, controller: new AbortController(), pending: true }
          active.current = run
          setClip({ ...key, pending: true })
          const route = provider ? 'engine-preview' : 'reference-preview'
          const data = provider ? { provider, voiceId: id } : { id, engine: engine.id }
          try {
            const response = await fetchAudio('/voice/' + route + '?requestId=' + run.requestId, {
              ...jsonPost(data, run.controller.signal), credentials: 'same-origin', cache: 'no-store',
            })
            if (!response.ok) {
              const body = await response.json().catch(() => null)
              throw new Error(body?.message || '试听失败，请检查合成引擎后重试。')
            }
            const blob = await response.blob()
            if (active.current !== run) return
            const ready = { ...key, src: URL.createObjectURL(blob) }
            if (engine) cache.current.set(engine.id, { ...ready, until: Date.now() + 15 * 60_000 })
            active.current = ready
            setClip(ready)
          } catch (err) {
            if (active.current !== run) return
            active.current = null
            setClip({ ...key, error: err.message })
          }
        }

        function onPlay(event) {
          if (active.current?.pending) stop(active.current.id)
          if (player.current !== event.target) player.current?.pause()
          player.current = event.target
        }
        return { clip, start, stop, cached, discard, onPlay }
      }

      function ReferenceVoices({ recordings, selectedId, onImport, onUse, onManage, onStudio, version, preview }) {
        const [{ items, engines, profiles, voices = [] }, setLibrary] = useState({ items: [], engines: [] })
        const groups = profiles || items.map(s => ({ id: s.id, name: s.name, speech: [s], singing: [], versions: [] }))
        const [adding, setAdding] = useState('')
        const [error, setError] = useState('')
        const [saving, setSaving] = useState(false)
        const { voice, settings, error: profileError } = useGlobalProfile()
        const trial = preview.clip?.engine ? preview.clip : null
        const busy = saving || trial?.pending
        const url = '/voice/references'
        const generation = useRef(0)
        const refresh = useCallback(async () => {
          const current = ++generation.current
          try {
            const data = await request(url + '?engines=1&profiles=1')
            if (current === generation.current) setLibrary(data)
          } catch (err) {
            if (current === generation.current) setError(err.message)
          }
        }, [url])
        useOnFocus(refresh)
        useEffect(() => { void refresh() }, [refresh, version])
        useEffect(() => {
          if (trial && !items.some(item => item.id === trial.id)) preview.stop()
        }, [items, trial, preview.stop])

        async function change(data) {
          setError('')
          setSaving(true)
          try {
            if (data.action === 'choose') {
              await voice.profile({ revision: settings.revision, turboVoiceId: data.id })
              return
            }
            const studio = ['disableSong', 'enableSong', 'removeSample'].includes(data.action)
            const action = { disableSong: 'disable', enableSong: 'enable' }[data.action] || data.action
            await request(studio ? '/studio/voice' : url, jsonPost({ ...data, action }))
            if (data.action === 'create') setAdding('')
            if (data.action === 'remove' || data.action === 'create') preview.stop()
            if (data.action === 'disable') preview.discard(data.id, data.engine)
            await refresh()
          } catch (err) {
            setError(err.message)
          } finally { setSaving(false) }
        }
        const action = (title, fn, style = styles.button, label, disabled = busy) => h('button', {
          type: 'button', disabled: Boolean(disabled), onClick: fn, 'aria-label': label,
          style: disabled ? { ...style, ...styles.disabled } : style,
        }, ...(Array.isArray(title) ? title : [title]))
        const form = profile => h(ReferenceForm, {
          key: adding, recordings: recordings || [], selectedId, onCreate: change, onImport, busy, engines, profile,
        })
        const add = (id, text) => action(adding === id ? '收起' : text, () => {
          setAdding(adding === id ? '' : id)
          setError('')
        }, id === 'new' ? styles.button : styles.linkButton)
        function profileCard(profile) {
          const { id, name, speech, singing } = profile
          const versions = voices.filter(v => profile.versions.includes(v.id))
          const use = version => onStudio('cover', id, version?.id)
          const remove = (action, key, detail) => {
            if (window.confirm('「' + name + '」' + detail + '？已生成的整曲和原录音会保留。')) {
              preview.stop()
              void change({ action, id: key })
            }
          }
          const wrap = { ...styles.buttonRow, gap: 10, marginTop: 6 }
          const quiet = { ...styles.linkButton, color: MUTED }
          return h('section', { key: id, style: { ...styles.details, marginTop: 10, minWidth: 0 } },
            h('div', { style: styles.settingsCardHead },
              h('strong', { style: { ...styles.settingsCardTitle, overflowWrap: 'anywhere' } }, name),
              action('用于翻唱', () => use(), styles.linkButton, '用于翻唱 · ' + name)),
            h('div', { style: styles.fieldHint },
              ['朗读 ' + speech.length, '歌唱 ' + singing.length, !singing.length && speech.length ? '翻唱可复用朗读样本' : ''].filter(Boolean).join(' · ')),
            h('div', { style: wrap }, add(id, '补充朗读'), action('补充歌唱', () => onStudio('extract', id), styles.linkButton)),
            adding === id ? form(profile) : null,
            speech.map((s, i) => {
              if (s.preset) return h(VoiceCard, {
                key: s.id, voice: s.preset, embedded: true,
                clip: preview.clip?.provider === 'v5turbo' && preview.clip.id === s.preset.id ? preview.clip : null,
                onPreview: () => preview.start(s.preset, { provider: 'v5turbo' }),
                onStop: preview.stop, onUse: () => onUse('v5turbo', s.preset.id),
              })
              const item = items.find(x => x.id === s.id)
              return item && h(ReferenceCard, {
                key: s.id, item, index: i, engines: compatible(engines, item.language), preview, settings, action, change,
                onUse, onManage, setError,
              })
            }),
            singing.map((s, i) => h('details', { key: s.id, style: { marginTop: 9 } },
              h('summary', { style: styles.summary }, '歌唱 ' + (i + 1) + ' · ' + clipSeconds(s.durationMs) + ' 秒' + (i ? '' : ' · 翻唱首选')),
              h('audio', { controls: true, preload: 'none', style: styles.ttsAudio, src: API + '/voice/reference-audio?kind=singing&id=' + s.id }),
              action('移除歌唱样本', () => remove('removeSample', s.id, '移除这段歌唱样本和关联的翻唱版本'), quiet))),
            versions.length ? h('details', { style: { marginTop: 9 } },
              h('summary', { style: styles.summary }, '翻唱版本 · ' + versions.length),
              versions.map(v => {
                const samples = v.sampleType === 'speech' ? speech : singing
                const index = samples.findIndex(s => s.id === v.sampleId)
                const label = { seed: 'Seed-VC', soulx: 'SoulX', rvc: 'RVC' }[v.engine]
                const source = index < 0 ? '' : (v.sampleType === 'speech' ? '朗读 ' : '歌唱 ') + (index + 1)
                return h('div', { key: v.id, style: wrap },
                  h('span', { style: styles.fieldHint }, [label, source, !v.available ? '不可用' : v.status === 'disabled' ? '已停用' : ''].filter(Boolean).join(' · ')),
                  v.available && v.status === 'enabled' ? action('用于翻唱', () => use(v), styles.linkButton) : null,
                  v.status === 'disabled' ? action('恢复', () => change({ action: 'enableSong', id: v.id }), styles.linkButton, undefined, busy || !v.available)
                    : action('停用', () => change({ action: 'disableSong', id: v.id }), quiet))
              })) : null)
        }
        return h(SettingsCard, {
          title: '参考音色 · ' + groups.length,
          description: '同一个音色可以保存多段朗读和歌唱样本。',
          badge: add('new', '添加朗读'),
        },
          adding === 'new' ? form() : null,
          action('从歌声提取音色', () => onStudio('extract'), styles.linkButton),
          error || profileError ? h('div', { role: 'alert', style: styles.inlineError }, error || profileError) : null,
          groups.map(profileCard),
        )
      }

      function ReferenceCard({ item, index, engines, preview, settings, action, change, onUse, onManage, setError }) {
        const { id, name, enabledEngines } = item
        const current = settings?.turboVoiceId === id
        const trial = preview.clip?.id === id && preview.clip.engine ? preview.clip : null
        const [confirm, setConfirm] = useState('')
        const [playing, setPlaying] = useState(false)
        const active = engines.find(row => row.id === trial?.engine)
        function audition(engine) {
          setError('')
          setPlaying(false)
          setConfirm('')
          void preview.start(item, { engine })
        }
        const language = referenceLanguages.find(([code]) => code === item.language)?.[1]
        function row(engine) {
          const enabled = enabledEngines.includes(engine.id)
          const selected = active === engine
          const sample = preview.cached(id, engine.id)
          const v5 = engine.id === 'v5turbo'
          const title = v5 ? 'V5 Turbo' : engine.name
          const label = text => [text, title, name].join(' · ')
          const state = !engine.ready ? '未就绪' : !enabled ? '已停用' : v5 && current ? '默认配音' : ''
          const toggle = action => change({ id, engine: engine.id, action })
          const cancel = selected && trial.pending
          const stop = selected && playing
          const listen = cancel ? '取消试听' : stop ? '停止' : sample ? '重播' : '试听'
          function click() {
            if (cancel || stop) {
              setPlaying(false)
              preview.stop(id)
            } else audition(engine)
          }
          const control = { ...styles.button, display: 'inline-flex', alignItems: 'center', gap: 4, padding: '5px 8px' }
          return h('div', { key: engine.id, style: { ...styles.settingsCardHead, padding: '6px 0', gap: 6 } },
            h('div', { style: { ...styles.buttonRow, marginTop: 0, fontSize: 12, gap: 8 } },
              h('span', { style: { minWidth: 82, fontWeight: 500, color: selected ? LINK : undefined }, title: engine.reason || engine.name }, title),
              engine.ready || cancel
                ? action([voiceIcon(stop || cancel ? 'stop' : 'read', 13), listen], click, control, label(listen), cancel ? false : undefined)
                : action('配置模型', () => onManage(engine.id), styles.linkButton, label('配置模型')),
              state ? h(StatusBadge, { tone: enabled ? 'ok' : 'idle' }, state) : null),
            h('div', { style: { ...styles.buttonRow, marginTop: 0, gap: 10, marginLeft: 'auto' } },
              !enabled && engine.ready ? action('恢复', () => toggle('enable'), styles.linkButton, label('恢复')) : null,
              enabled && engine.ready ? action('用于合成', () => onUse(engine.id, id), styles.linkButton, label('用于合成')) : null,
              enabled && engine.ready && v5 && settings && !current
                ? action('设为默认配音', () => change({ id, action: 'choose' }), styles.linkButton, label('设为默认配音')) : null,
              enabled ? action('停用', () => toggle('disable'), { ...styles.linkButton, color: MUTED }, label('停用')) : null))
        }
        return h('div', { style: { ...styles.details, marginTop: 10 } },
          h('div', { style: styles.settingsCardHead },
            h('strong', { style: styles.fieldLabel }, '朗读 ' + (index + 1)),
            action('移除', () => setConfirm('remove'), { ...styles.linkButton, color: MUTED }, '移除 · ' + name)),
          h('details', { style: { marginBottom: 4 } },
            h('summary', { style: styles.summary }, [language, clipSeconds(item.endMs - item.startMs) + ' 秒', '回听原始样本'].join(' · ')),
            h('audio', { controls: true, preload: 'none', src: API + '/voice/reference-audio?id=' + id, style: styles.ttsAudio }),
            item.quality?.rmsDb != null ? h('div', { style: styles.fieldHint }, item.quality.rmsDb + ' dBFS · 低电平 ' + item.quality.quietPercent + '%') : null),
          engines.map(row),
          active ? h('div', { style: styles.fieldHint, role: 'status' },
            trial.pending ? '正在生成 ' + active.name + ' 试听…' : trial.error ? null : active.name + ' · ' + item.previewText) : null,
          trial?.error ? h('div', { role: 'alert', style: styles.inlineError }, trial.error) : null,
          trial?.src ? h('audio', {
            key: trial.requestId, controls: true, autoPlay: true, src: trial.src, style: styles.ttsAudio,
            'aria-label': '试听 · ' + active?.name,
            onPlaying: () => setPlaying(true),
            onPause: () => setPlaying(false), onEnded: () => setPlaying(false),
            onError: () => { preview.discard(id, trial.engine); setError('试听音频无法播放，请重新试听。') },
          }) : null,
          confirm === 'remove' ? h('div', { style: styles.noticeCard },
            '移除这段朗读样本和原话，同时移除依赖它的朗读和翻唱版本。其他样本和已生成的整曲会保留。', current ? '请重新选择默认配音。' : '',
            h('div', { style: styles.buttonRow },
              action('确认移除', () => change({ id, action: 'remove' })), action('保留', () => setConfirm(''))),
          ) : null,
          current && !enabledEngines.includes('v5turbo') ? h('div', { style: styles.noticeCard }, '当前默认配音已停用，请重新选择。') : null,
        )
      }

      function VoicesPage({ registry, onRefresh, onUse, ...props }) {
        const [version, bump] = useState(0)
        const preview = usePreview()
        const groups = forUse(registry?.tts, 'create')
        // Preserve access to custom profiles in voices.json when their engine is disconnected.
        if (registry && !groups.some(row => row.id === 'configured')) groups.push({ id: 'configured', disconnected: true })
        return h('div', { style: styles.settingsBody, onPlayCapture: preview.onPlay },
          h(ReferenceVoices, {
            recordings: props.recordings, selectedId: props.selectedId, onImport: props.onImport,
            onUse, onManage: props.onManage, onStudio: props.onStudio, version, preview,
          }),
          h('div', { style: { ...styles.ttsHead, margin: '14px 0 6px' } },
            h('span', { style: styles.sectionLabel }, '引擎音色'),
            h('button', {
              type: 'button', style: styles.linkButton, onClick: () => { preview.stop(); onRefresh(); bump(n => n + 1) },
            }, '刷新音色'),
          ),
          !registry ? h('div', { style: styles.muted }, '正在读取音色…') : null,
          h('div', { style: styles.settingsCard },
            groups.map(row => h(VoiceGroup, { key: row.id, row, version, preview, onUse, onManage: props.onManage }))),
        )
      }

      function VoiceGroup({ row, version, preview, onUse, onManage }) {
        const [opened, setOpened] = useState(false)
        const defer = !opened && !row.disconnected && (row.runtime === 'command' || ['system', 'deepseek', 'configured'].includes(row.id))
        const data = useEngineCatalog(defer ? '' : row.id, version, true)
        const title = row.name || '已保存的自定义音色'
        const presets = (data?.presets || []).filter(item => item.kind !== 'reference' && !item.profileId)
        const voices = [...presets, ...(data?.mine || [])]
        if ((row.disconnected || (row.references && data)) && !voices.length) return null
        const message = row.disconnected ? '未连接对应的合成引擎，已保留原有音色。'
          : data?.engine?.available === false ? data.engine.message || '引擎暂不可用。' : ''
        return h('details', {
          style: { padding: '5px 0' },
          onToggle: e => {
            if (e.currentTarget.open) setOpened(true)
            else if (preview.clip?.provider === row.id) preview.stop()
          },
        },
          h('summary', { style: { ...styles.summary, fontSize: 13 } }, title,
            data ? ' · ' + voices.length : null),
          message ? h('div', { style: styles.fieldHint }, message, ' ',
            h('button', { type: 'button', style: styles.linkButton, onClick: () => onManage(row.id) }, '查看合成模型')) : null,
          data?.engine?.remote ? h('div', { style: styles.fieldHint }, '远程试听会发送固定例句，可能产生费用。') : null,
          !data ? h('div', { style: styles.muted }, '正在读取…')
            : voices.length ? h('div', { style: { ...styles.voiceGrid, marginTop: 6 } }, voices.map(voice => h(VoiceCard, {
                key: voice.kind + ':' + voice.id, voice,
                clip: preview.clip?.provider === row.id && preview.clip.id === voice.id ? preview.clip : null,
                onPreview: () => preview.start(voice, { provider: row.id }),
                onStop: preview.stop,
                onUse: !row.disconnected && data.engine?.available && voice.status === 'ready'
                  ? () => onUse(row.id, voice.id) : null,
              })))
              : !message ? h('div', { style: styles.fieldHint }, '该引擎没有预置音色。') : null,
        )
      }

      function VoiceCard({ voice, onUse, clip, onPreview, onStop, embedded }) {
        const audio = useRef(null)
        const [playing, setPlaying] = useState(false)
        const [failed, setFailed] = useState(false)
        const active = clip?.pending || (clip?.src && playing)
        const label = clip?.pending ? '取消试听' : active ? '停止' : '试听'
        function listen() {
          if (active) {
            setPlaying(false)
            onStop()
          } else if (clip?.src && !failed) {
            void audio.current.play().catch(() => setFailed(true))
          } else {
            setPlaying(false)
            setFailed(false)
            void onPreview()
          }
        }
        return h('div', { style: embedded ? { marginTop: 6 } : active ? { ...styles.voiceCard, borderColor: LINK } : styles.voiceCard },
          embedded ? h('span', { style: styles.fieldHint }, 'V5 Turbo · 本机预置') : h('div', { style: styles.voiceName, title: voice.name }, voiceName(voice)),
          clip?.pending ? h('div', { role: 'status', style: styles.voiceMeta }, '正在生成试听…')
            : embedded ? null : h('div', { style: styles.voiceMeta }, [voiceLanguage(voice.language), voice.kind === 'custom' ? '自定义' : '预置'].filter(Boolean).join(' · ')),
          voice.kind === 'custom'
            ? h('div', { style: styles.voiceVersion },
                h('span', { style: styles.chip }, voice.versionLabel || '无可用版本'),
                h('span', { style: styles.chip }, versionStatusLabel(voice.status)),
              )
            : null,
          onUse ? h('div', { style: { ...styles.buttonRow, justifyContent: 'space-between', marginTop: 5 } },
            h('button', {
              type: 'button', onClick: listen, 'aria-label': label + ' · ' + voiceName(voice),
              style: { ...styles.linkButton, display: 'inline-flex', alignItems: 'center', gap: 3 },
            }, voiceIcon(active ? 'stop' : 'read', 13), label),
            h('button', {
              type: 'button', style: styles.linkButton, onClick: onUse, 'aria-label': '用于合成 · ' + voiceName(voice),
            }, '用于合成'),
          ) : null,
          clip?.src ? h('audio', {
            ref: audio, src: clip.src, autoPlay: true, hidden: true,
            onPlaying: () => setPlaying(true), onPause: () => setPlaying(false),
            onEnded: () => setPlaying(false), onError: () => setFailed(true),
          }) : null,
          clip?.error || (clip?.src && failed) ? h('div', { role: 'alert', style: styles.inlineError },
            clip.error || '音频播放失败，请重新试听。') : null,
        )
      }

      function versionStatusLabel(status) {
        if (status === 'ready') return '可用'
        if (status === 'training') return '训练中'
        if (status === 'failed') return '失败'
        if (status === 'disabled') return '已停用'
        return '无版本'
      }

      return { VoicesPage }
    }
  },
})
