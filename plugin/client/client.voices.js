window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.voices.js',
  factory() {
    return { create }

    function create({
      React, h, API, LANGUAGES, MUTED, LINE, styles, forUse, voiceName, voiceLanguage, VoiceSelect,
      VoiceToggle, voiceGrid, useEngineCatalog, clipSeconds, SettingsCard, StatusBadge, request,
      displayText, formatDuration, voiceRuntime, jsonPost, requestKey,
    }) {
      const { useCallback, useEffect, useState, useRef } = React

      const referenceLanguages = LANGUAGES.filter(([code]) => code !== 'auto')
      const indexLanguages = [['zh', '中文'], ['en', '英语'], ['ja', '日语'], ['es', '西班牙语'], ['ar', '阿拉伯语']]

      function ReferenceForm({ recordings, selectedId, onCreate, onImport, busy }) {
        const [engine, setEngine] = useState('v5turbo')
        const [name, setName] = useState('')
        const [language, setLanguage] = useState('zh')
        const [recording, setRecording] = useState(selectedId || '')
        const source = recordings.find(item => item.id === recording) || recordings[0]
        const [from, setFrom] = useState('0')
        const [to, setTo] = useState('')
        const [prompt, setPrompt] = useState('')
        const [segments, setSegments] = useState([])
        const [authorized, authorize] = useState(false)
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
          authorize(false)
          review(false)
        }, [source?.id, startMs, endMs])
        if (!source) return h('div', { style: styles.noticeCard }, '先导入一段清晰、已获授权的独白。',
          h('button', { type: 'button', style: styles.linkButton, onClick: onImport }, '前往录音与分析'))
        const suggestion = segments.filter(seg => seg.startMs < endMs && seg.endMs > startMs).map(displayText).join(' ')
        const ready = valid && reviewed && authorized && prompt.trim() && name.trim() && !busy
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
          h(VoiceSelect, { label: '参考音色引擎', value: engine, disabled: busy,
            choices: [['v5turbo', 'GPT-SoVITS V5 Turbo'], ['indextts', 'IndexTTS 2.5']],
            onChange: id => { setEngine(id); setLanguage('zh'); authorize(false) } }),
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
            field('参考音色名称', name, setName, { maxLength: 40, placeholder: '例如 我的旁白' }),
            h(VoiceSelect, { label: '样本和合成语言', value: language, choices: engine === 'indextts' ? indexLanguages : referenceLanguages, onChange: setLanguage }),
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
            engine === 'indextts' ? '样本只交给本机 IndexTTS 2.5。试听并启用后，可在语音合成里制作旁白和多角色配音。'
              : '使用本机 V5 Turbo 试听，启用后可用于朗读、对话和语音合成。'),
          h(VoiceToggle, {
            label: '我有权使用这段声音', hint: '将单独保存片段和原话，供全部会话使用。删除原录音不会移除样本。',
            value: authorized, onChange: authorize,
          }),
          issue ? h('div', { style: styles.inlineError }, issue) : null,
          h('div', { style: styles.buttonRow },
            h('button', {
              type: 'button', style: { ...styles.primaryButton, ...(!ready ? styles.disabled : {}) }, disabled: !ready,
              onClick: () => onCreate({ action: 'create', recordingId: source.id, name, language, prompt, engine, authorized, startMs, endMs }),
            }, '保存候选音色'),
            !reviewed ? h('span', { style: styles.fieldHint }, '保存前请完整回听片段。') : null,
          ),
        )
      }

      function ReferenceVoices({ recordings, selectedId, onImport, onUse, version }) {
        const [items, setItems] = useState([])
        const [adding, setAdding] = useState(false)
        const [error, setError] = useState('')
        const [pending, setPending] = useState('')
        const [trial, setTrial] = useState(null)
        const [heard, setHeard] = useState(false)
        const [removeId, setRemoveId] = useState('')
        const control = useRef(null)
        const voice = voiceRuntime.for()
        const [settings, update] = useState(voice.get().profile?.settings)
        const url = '/voice/references'
        const refresh = useCallback(async () => {
          const data = await request(url)
          setItems(data?.items || [])
        }, [url, version])
        useEffect(() => voice.subscribe(state => update(state.profile?.settings)), [voice])
        useEffect(() => {
          void refresh().catch(err => setError(err.message))
          if (!voice.get().profile) void voice.profile().catch(err => setError(err.message))
          return () => control.current?.cancel()
        }, [refresh, voice])
        useEffect(() => () => { if (trial?.src) URL.revokeObjectURL(trial.src) }, [trial])
        async function change(data) {
          setError('')
          setPending(data.action)
          try {
            if (data.id && (data.id === settings?.turboVoiceId || data.id === settings?.voiceId)) voice.leave()
            await request(url, jsonPost(data))
            setAdding(false)
            setTrial(null)
            setRemoveId('')
            await refresh()
          } catch (err) { setError(err.message) } finally { setPending('') }
        }
        async function audition(item) {
          const id = requestKey()
          const controller = new AbortController()
          const cancel = () => {
            controller.abort()
            void request('/voice/cancel', jsonPost({ requestId: id })).catch(() => {})
          }
          voice.stop()
          setError('')
          setPending(item.id)
          setTrial(null)
          setHeard(false)
          control.current = { cancel }
          try {
            const response = await fetch(API + '/voice/reference-preview?requestId=' + id, {
              ...jsonPost({ id: item.id }, controller.signal), credentials: 'same-origin', cache: 'no-store',
            })
            if (!response.ok) {
              const data = await response.json().catch(() => null)
              throw new Error(data?.message || '参考音色试听失败。')
            }
            const blob = await response.blob()
            controller.signal.throwIfAborted()
            setTrial({ id: item.id, src: URL.createObjectURL(blob), proof: response.headers.get('x-preview-id') })
          } catch (err) {
            if (!controller.signal.aborted) setError(err.message)
          } finally { setPending(''); control.current = null }
        }
        async function choose(item) {
          if (!settings) return
          setPending('choose')
          setError('')
          try {
            await voice.profile({ revision: settings.revision, turboVoiceId: item.id })
          } catch (err) { setError(err.message) } finally { setPending('') }
        }
        const action = (title, fn, primary = false, disabled = false) => h('button', {
          type: 'button', disabled: Boolean(disabled || pending), onClick: fn,
          style: { ...(primary ? styles.primaryButton : styles.button), ...(pending || disabled ? styles.disabled : {}) },
        }, title)
        return h(SettingsCard, {
          title: '参考音色 · ' + items.length,
          description: '用一小段授权独白合成新句子。先试听，再决定是否启用。',
          badge: action(adding ? '收起' : '添加参考音色', () => { setAdding(!adding); setError('') }),
        },
          adding ? h(ReferenceForm, {
            recordings: recordings || [], selectedId, onCreate: change, onImport, busy: pending,
          }) : null,
          error ? h('div', { role: 'alert', style: styles.inlineError }, error) : null,
          items.map(item => {
            const current = settings?.turboVoiceId === item.id
            const usedForChat = settings?.conversationEngine === 'v5turbo' && settings.voiceId === item.id
            const purpose = current && usedForChat ? '朗读和对话音色' : current ? '朗读音色' : usedForChat ? '对话音色' : ''
            return h('div', { key: item.id, style: { borderTop: `1px solid ${LINE}`, paddingTop: 9, marginTop: 10 } },
              h('div', { style: styles.settingsCardHead },
                h('strong', { style: { fontSize: 12, overflowWrap: 'anywhere' } }, item.name),
                h(StatusBadge, { tone: item.enabled ? 'ok' : 'idle' }, item.enabled ? purpose || '已启用' : '候选'),
              ),
              h('div', { style: styles.settingsCardDesc }, [
                item.engine === 'indextts' ? 'IndexTTS 2.5' : 'GPT-SoVITS V5 Turbo',
                (item.engine === 'indextts' ? indexLanguages : referenceLanguages).find(([code]) => code === item.language)?.[1], clipSeconds(item.endMs - item.startMs) + ' 秒',
                item.quality?.rmsDb + ' dBFS', '低电平 ' + item.quality?.quietPercent + '%',
              ].join(' · ')),
              h('details', { style: { marginTop: 5, fontSize: 11, color: MUTED } },
                h('summary', { style: { cursor: 'pointer' } }, '回听原始样本'),
                h('audio', { controls: true, preload: 'none', src: API + '/voice/reference-audio?id=' + item.id, style: styles.ttsAudio }),
              ),
              trial?.id === item.id ? h('audio', {
                controls: true, autoPlay: true, src: trial.src, style: styles.ttsAudio, 'aria-label': '试听候选声音',
                onPlaying: () => setHeard(true), onError: () => setError('试听音频无法播放，请检查本机服务。'),
              }) : null,
              h('div', { style: styles.buttonRow },
                pending === item.id
                  ? h('button', { type: 'button', style: styles.button, onClick: () => control.current?.cancel() }, '取消试听')
                  : action('试听合成', () => audition(item)),
                !item.enabled && trial?.id === item.id ? action('启用此音色', () => change({ id: item.id, action: 'enable', proof: trial.proof }), true, !heard) : null,
                item.enabled ? action('用于合成', () => onUse(item.engine || 'v5turbo', item.id)) : null,
                item.enabled && item.engine !== 'indextts' && !current ? action('设为朗读音色', () => choose(item), true, !settings) : null,
                item.enabled ? action('停用', () => change({ id: item.id, action: 'disable' })) : null,
                action('移除', () => setRemoveId(item.id)),
              ),
              removeId === item.id ? h('div', { style: styles.noticeCard },
                '将删除此音色的样本和原话。已生成的作品会保留。', purpose ? '请重新选择' + purpose + '。' : '',
                h('div', { style: styles.buttonRow },
                  action('确认移除', () => change({ id: item.id, action: 'remove' })), action('保留', () => setRemoveId(''))),
              ) : null,
              purpose && !item.enabled ? h('div', { style: styles.noticeCard }, '当前' + purpose + '已停用，请重新选择。') : null,
            )
          }),
        )
      }

      function VoicesPage({ registry, onRefresh, onUse, ...props }) {
        const [version, bump] = useState(0)
        const groups = forUse(registry?.tts, 'create')
        // Preserve access to custom profiles in voices.json when their engine is disconnected.
        if (registry && !groups.some(row => row.id === 'configured')) groups.push({ id: 'configured', disconnected: true })
        return h('div', { style: styles.settingsBody },
          h(ReferenceVoices, {
            recordings: props.recordings, selectedId: props.selectedId, onImport: props.onImport,
            onUse, version,
          }),
          h('div', { style: { ...styles.ttsHead, margin: '14px 0 6px' } },
            h('span', { style: styles.sectionLabel }, '引擎音色'),
            h('button', {
              type: 'button', style: styles.linkButton, onClick: () => { onRefresh(); bump(n => n + 1) },
            }, '刷新音色'),
          ),
          !registry ? h('div', { style: styles.muted }, '正在读取音色…') : null,
          groups.map(row => h(VoiceGroup, { key: row.id, row, version, onUse, onManage: props.onManage })),
        )
      }

      function VoiceGroup({ row, version, onUse, onManage }) {
        const [opened, setOpened] = useState(false)
        const defer = !opened && !row.disconnected && (row.runtime === 'command' || ['system', 'deepseek', 'configured'].includes(row.id))
        const data = useEngineCatalog(defer ? '' : row.id, version, true)
        if (defer) return h(SettingsCard, { title: row.name,
          badge: h('button', { type: 'button', style: styles.linkButton, onClick: () => setOpened(true) }, '查看音色') })
        const presets = (data?.presets || []).filter(item => item.kind !== 'reference')
        const voices = [...presets, ...(data?.mine || [])]
        if (row.disconnected && !voices.length) return null
        const message = row.disconnected ? '未连接对应的合成引擎，已保留原有音色。'
          : data?.engine?.available === false ? data.engine.message || '引擎暂不可用。' : ''
        return h(SettingsCard, {
          title: row.name || '已保存的自定义音色',
          badge: data ? h(StatusBadge, null, voices.length + ' 个音色') : null,
        },
          message ? h('div', { style: styles.fieldHint }, message, ' ',
            h('button', { type: 'button', style: styles.linkButton, onClick: () => onManage(row.id) }, '查看合成模型')) : null,
          !data ? h('div', { style: styles.muted }, '正在读取…')
            : voices.length ? h('div', { style: { ...styles.voiceGrid, marginTop: 6 } }, voices.map(voice => h(VoiceCard, {
                key: voice.kind + ':' + voice.id, voice,
                onUse: !row.disconnected && data.engine?.available && voice.status === 'ready'
                  ? () => onUse(row.id, voice.id) : null,
              })))
              : !message ? h('div', { style: styles.fieldHint }, '该引擎没有预置音色。') : null,
        )
      }

      function VoiceCard({ voice, onUse }) {
        return h('div', { style: styles.voiceCard },
          h('div', { style: styles.voiceName, title: voice.name }, voiceName(voice)),
          h('div', { style: styles.voiceMeta }, [voiceLanguage(voice.language), voice.kind === 'custom' ? '我的音色' : '预置'].filter(Boolean).join(' · ')),
          voice.kind === 'custom'
            ? h('div', { style: styles.voiceVersion },
                h('span', { style: styles.chip }, voice.versionLabel || '无可用版本'),
                h('span', { style: styles.chip }, versionStatusLabel(voice.status)),
              )
            : null,
          onUse ? h('button', {
            type: 'button', style: { ...styles.linkButton, marginTop: 5 }, onClick: onUse, 'aria-label': '用于合成 · ' + voiceName(voice),
          }, '用于合成') : null,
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
