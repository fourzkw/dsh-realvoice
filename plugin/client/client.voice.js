window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.voice.js',
  factory() {
    return { create }

    function create({
      React, h, MUTED, LINE, CARD, LINK, DANGER, styles, forUse, followUnavailable, voiceLabel,
      VoiceSelect, VoiceToggle, twoColumns, voiceGrid, useEngineCatalog, callModes, SettingsCard,
      StatusBadge, request, jsonPost, useConversation, VoiceMeter, VoiceControls, voiceStatus,
    }) {
      const { useEffect, useState, useMemo } = React

      function TurboWarmup({ version }) {
        const [status, setStatus] = useState(null)
        const [pending, setPending] = useState(false)
        const [error, setError] = useState('')
        const endpoint = '/voice/turbo'
        useEffect(() => {
          if (pending) return
          const controller = new AbortController()
          const { signal } = controller
          let timer
          const load = async () => {
            clearTimeout(timer)
            try {
              const next = await request(endpoint, { signal })
              if (signal.aborted) return
              setStatus(next)
              setError('')
              timer = setTimeout(load, next.phase === 'loading' ? 1500 : next.phase === 'speaking' ? 3500 : 12000)
            } catch (err) { if (!signal.aborted) setError(err.message) }
          }
          void load()
          window.addEventListener?.('focus', load)
          return () => { clearTimeout(timer); controller.abort(); window.removeEventListener?.('focus', load) }
        }, [endpoint, version, pending])
        async function act(action) {
          setPending(true)
          setError('')
          try { setStatus(await request(endpoint, jsonPost({ action }))) }
          catch (err) { setError(err.message) }
          finally { setPending(false) }
        }
        const phase = status?.phase
        const cold = phase === 'cold'
        return h('div', { style: { ...styles.fieldHint, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 6 } },
          h('span', { role: 'status', style: { flex: '1 1 145px', color: error || status?.message ? DANGER : MUTED } },
            error || status?.message || (phase === 'loading' ? '正在预热本机 V5 Turbo，首次加载需要一些时间…'
              : phase === 'speaking' ? 'V5 Turbo 正在合成…'
              : phase === 'ready' ? 'V5 Turbo 已就绪 · ' + (status.playback === 'semantic' ? '流式朗读' : '分句朗读')
              : cold ? '首次使用时加载 V5 Turbo。' : '正在读取模型状态…')),
          phase && phase !== 'speaking' ? h('button', {
            type: 'button', style: styles.linkButton, disabled: pending, onClick: () => act(cold ? 'prepare' : 'release'),
          }, cold ? '预热 V5 Turbo' : phase === 'loading' ? '取消预热' : '释放模型') : null,
        )
      }

      function useNativeSpeech(version, voice, profileRevision) {
        const [state, setState] = useState(null)
        const [pending, setPending] = useState('')
        const [issue, setIssue] = useState(null)
        const [loadError, setLoadError] = useState('')
        const endpoint = '/voice/native'
        useEffect(() => {
          if (pending) return
          const controller = new AbortController()
          const signal = controller.signal
          const load = async () => {
            try {
              const data = await request(endpoint, { signal })
              if (signal.aborted) return
              setLoadError('')
              setState(data)
              voice.useNativeOutput(data.output.active)
            } catch (err) { if (!signal.aborted) setLoadError(err.message) }
          }
          const refresh = () => {
            void load()
            void voice.profile().catch(err => { if (!signal.aborted) setLoadError(err.message) })
          }
          void load()
          window.addEventListener?.('focus', refresh)
          return () => { controller.abort(); window.removeEventListener?.('focus', refresh) }
        }, [endpoint, pending, version, voice, profileRevision])
        async function change(channel, engine, enabled) {
          if (pending || !state) return
          setPending(channel)
          setIssue(null)
          if (channel !== 'warmup') voice.leave()
          try {
            const next = await request(endpoint, jsonPost({ channel, engine, enabled, revision: state.revision }))
            voice.useNativeOutput(next.output.active)
            setState(next)
            if (channel === 'output') await voice.profile()
          } catch (err) {
            const reset = channel === 'output' && ['turbo-voice', 'tts-bad-voice', 'tts-bad-model'].includes(err.code)
              ? { engine, field: err.code === 'tts-bad-model' ? 'modelId' : 'voiceId', profileRevision } : null
            setIssue({ target: channel === 'warmup' ? engine : channel, message: err.message, reset })
          }
          finally { setPending('') }
        }
        return { state, pending, change, issue, loadError, clearError: notice => setIssue(notice ? { notice } : null) }
      }

      function engineFor(rows, use, id) {
        return rows?.find(row => row.id === id && row.uses.includes(use))
      }

      function choicesFor(rows, use, selected, fallback) {
        const choices = forUse(rows, use).map(row => [row.id, row.remote && !row.cloud ? row.name + ' · 远程' : row.name])
        if (fallback) choices.unshift(fallback)
        if (selected && !choices.some(([id]) => id === selected)) {
          choices.push([selected, '当前引擎不可用，请重新选择', true])
        }
        return choices
      }

      function EngineHint({ row, recognition, remote }) {
        if (!row) return null
        const { capabilities, cloud, name } = row
        const features = []
        if (capabilities) {
          if (typeof capabilities.streaming === 'boolean') {
            features.push(recognition
              ? (capabilities.streaming ? '流式识别' : '整段识别')
              : (capabilities.streaming ? '流式合成' : '整句合成'))
          }
          if (capabilities.cloning) features.push('支持音色克隆')
          if (capabilities.playbackSpeed) features.push('播放时调速')
          else if (!recognition && capabilities.speed === false) features.push('固定语速')
          if (capabilities.latency === 'low') features.push('低延迟')
          if (capabilities.latency === 'high') features.push('处理耗时较长，通话时可能需要等待')
        }
        const external = cloud || row.remote || remote
        return h(React.Fragment, null,
          features.length ? h('div', { style: styles.fieldHint }, features.join(' · ')) : null,
          external ? h('div', { style: styles.fieldHint },
            (recognition ? '识别音频' : '朗读文字') + '会发送到' + (cloud ? ' ' + name : '远程服务「' + name + '」') + '。',
            cloud ? '云端语音可能计费。' : null) : null,
        )
      }

      function NativeControls({ native, registry, saving, onRefresh, onManage, children }) {
        const { state, pending, change, issue, loadError } = native
        function select(channel, label, rows, use) {
          const status = state?.[channel]
          const error = issue?.target === channel ? issue.message : status?.message
          const active = status?.name || status?.selected || '尚未就绪'
          const hint = pending === channel ? '正在切换…' : !status ? (loadError ? '' : '读取中…')
            : !status.available ? '请在 DSH 中启用' + (channel === 'input' ? '语音输入' : '朗读') + '插件。'
              : status.active ? '' : (status.automatic ? '自动选择 · ' : '当前 · ') + active
          return h('div', { style: { minWidth: 0 } },
            h(VoiceSelect, {
              label, value: status?.choice || 'official',
              choices: choicesFor(rows, use, status?.choice, ['official', '跟随 DSH']),
              disabled: saving || Boolean(pending) || !registry || !status || (!status.available && status.choice === 'official'),
              onChange: engine => change(channel, engine),
            }),
            error || hint ? h('div', { style: { ...styles.fieldHint, marginTop: 4, color: error ? DANGER : MUTED }, role: error ? 'alert' : 'status' }, error || hint) : null,
          )
        }
        return h(React.Fragment, null,
          h(SettingsCard, {
            title: '朗读',
            badge: saving || pending === 'warmup' ? h(StatusBadge, null, '保存中') : h('div', { style: { ...styles.row, gap: 12 } },
              h('button', { type: 'button', style: styles.linkButton, disabled: !!pending, onClick: onRefresh }, '重新检测'),
              h('button', { type: 'button', style: styles.linkButton, onClick: () => onManage('tts', state?.output?.choice) }, '合成模型')),
          },
            select('output', '朗读引擎', registry?.tts, 'read'),
            children,
            loadError ? h('div', { style: styles.inlineError, role: 'alert' }, loadError) : null,
          ),
          h(SettingsCard, { title: '听写', badge: h('button', {
            type: 'button', style: styles.linkButton, onClick: () => onManage('asr', state?.input?.choice),
          }, '识别模型') },
            select('input', '听写引擎', registry?.asr, 'dictate'),
            h(EngineHint, { row: engineFor(registry?.asr, 'dictate', state?.input?.choice), recognition: true }),
            state?.input?.active ? h('div', { style: styles.fieldHint }, '识别结果填入输入框，可编辑后再发送。') : null,
          ),
        )
      }

      function voiceSelection(settings, catalog, row) {
        const { voiceId, modelId } = settings
        const engine = catalog?.engine
        const voices = catalog?.voices || []
        const selected = voiceId ? voices.find(v => v.id === voiceId) : voices[0]
        const missingModel = Boolean(engine && modelId && !engine.models?.includes(modelId))
        const options = voices.map(v => [v.id, voiceLabel(v)])
        if (catalog && voiceId && !selected) options.unshift([voiceId, '音色已不可用，请重新选择'])
        const capabilities = row?.capabilities
        const fixed = !capabilities?.playbackSpeed && capabilities?.speed === false
        const speed = fixed ? 1 : settings.speed || 1
        return { row, engine, selected, missingModel, options, fixed, speed, available: Boolean(engine?.available && selected && !missingModel) }
      }

      function VoiceFields({ settings, selection, conversation, disabled, onChange, onPreview, onVoices, voice, state, showActivity }) {
        const { voiceId, modelId } = settings
        const { row, engine, selected, missingModel, options, fixed, speed, available } = selection
        const canSpeak = available && !disabled && !state.mic && !state.speaking
        const speeds = fixed ? [1] : !row?.capabilities?.playbackSpeed && engine?.speeds?.length
          ? engine.speeds : [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]
        const speedOptions = speeds.includes(speed) ? speeds : [...speeds, speed].sort((a, b) => a - b)
        const demo = selected?.language?.startsWith('en')
          ? 'Hi, I am here. What shall we work on today?'
          : selected?.language === 'ja' ? 'こんにちは。今日は何をしましょうか。'
            : selected?.language === 'ko' ? '안녕하세요. 오늘은 무엇을 할까요?'
              : selected?.language === 'yue' ? '你好，今日我哋一齊做啲乜嘢？'
                : '我在。今天有什么事，想和我一起做？'
        const level = Math.max(state.level || 0, state.outputLevel || 0)
        return h(React.Fragment, null,
          h(EngineHint, { row, remote: engine?.remote }),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(74px, 27%)', gap: 9 } },
            h(VoiceSelect, {
              label: conversation ? '对话音色' : '朗读音色', value: voiceId || selected?.id || '', choices: options,
              disabled, onChange: voiceId => onChange({ voiceId }),
            }),
            h(VoiceSelect, {
              label: conversation ? '对话语速' : '语速', value: speed, choices: speedOptions.map(n => [n, n + '×']),
              disabled: disabled || fixed || speedOptions.length < 2, onChange: n => onChange({ speed: Number(n) }),
            }),
          ),
          engine?.models?.length > 1 || missingModel ? h(VoiceSelect, {
            label: conversation ? '对话模型' : '朗读模型', value: modelId || engine.defaultModel || engine.models?.[0] || '',
            choices: [
              ...(missingModel ? [[modelId, '模型已不可用，请重新选择'], ['', '跟随引擎默认']] : []),
              ...(engine.models || []).map(m => [m, m]),
            ],
            disabled, onChange: modelId => onChange({ modelId }),
          }) : null,
          engine && !engine.available ? h('div', { style: styles.noticeCard }, engine.message || '暂无可用声音。') : null,
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 } },
            showActivity ? h(React.Fragment, null,
              h(VoiceMark, { level, listening: Boolean(state.mic) }),
              h('span', { role: 'status', style: styles.fieldLabel }, voiceStatus(state)),
              h(VoiceMeter, { active: true, level }),
            ) : row?.references || row?.capabilities?.cloning
              ? h('button', { type: 'button', style: styles.linkButton, onClick: onVoices }, '管理参考音色')
              : h('span', { style: styles.fieldHint }, row?.cloud ? '云端合成' : row?.remote || engine?.remote ? '远程合成' : '本机合成'),
            h('span', { style: styles.spacer }),
            showActivity ? h(VoiceControls, { voice, state }) : h('button', {
              type: 'button', disabled: !canSpeak, style: { ...styles.primaryButton, ...(!canSpeak ? styles.disabled : {}) },
              onClick: () => onPreview(demo, { ...settings, voiceId: selected.id, speed }, conversation ? 'conversation' : 'read'),
            }, conversation ? '试听对话声音' : '试听声音'),
          ),
        )
      }

      function CallOptions({ settings, save, disabled }) {
        const [prompt, edit] = useState(settings.callPrompt || '')
        const select = (label, key, choices, locked = false) => h(VoiceSelect, {
          label, value: settings[key], choices, disabled: disabled || locked,
          onChange: value => save({ [key]: key.endsWith('Ms') ? Number(value) : value }),
        })
        const times = values => values.map(n => [n, n + ' 毫秒'])
        return h(React.Fragment, null,
          h('div', { style: { ...voiceGrid, marginTop: 14 } },
            select('忙碌时', 'voiceMode', callModes),
            select('语音检测灵敏度', 'sensitivity', [['low', '低 · 环境嘈杂'], ['normal', '标准'], ['high', '高 · 轻声']]),
          ),
          h('div', { style: styles.fieldHint }, '智能模式下，补充内容在下一步引导当前任务，说“做完后再…”可排队。通话中可临时切换。'),
          h(VoiceToggle, { label: '连续合并', hint: '从最后发声开始计时，接着说可合成一条消息。关闭后每段单独发送。',
            value: settings.mergeSpeech, onChange: mergeSpeech => save({ mergeSpeech }), disabled }),
          h(VoiceToggle, { label: '通话声音线索', value: settings.liveSounds, disabled,
            hint: '把音高变化、短响等提示随文字发给会话。已选本机原声模型时也会检测背景声和重叠人声，最多额外等待 2.5 秒。',
            onChange: liveSounds => save({ liveSounds }) }),
          h('div', { style: { ...voiceGrid, marginTop: 10 } },
            select('静音多久断句', 'silenceMs', times([350, 500, 700, 900])),
            select('静音多久发送', 'submitMs', times([1000, 1200, 1600, 2200]), !settings.mergeSpeech),
          ),
          h(VoiceToggle, { label: '语音停止当前轮次', hint: '开启后可说“停止当前任务，改为列提纲”。识别可能出错。后台转写、合成请单独取消。',
            value: settings.voiceStop, onChange: voiceStop => save({ voiceStop }), disabled }),
          h('label', { style: { ...styles.field, marginTop: 14 } },
            h('span', { style: styles.fieldLabel }, '通话专属提示词'),
            h('textarea', { 'aria-label': '通话专属提示词', rows: 3, maxLength: 800, value: prompt, disabled,
              placeholder: '留空可关闭', onChange: event => edit(event.target.value),
              style: { ...styles.textarea, width: '100%', height: 'auto', minHeight: 72, boxSizing: 'border-box' } }),
          ),
          h('div', { style: styles.fieldHint }, '只在通话会话生效，随请求发送给当前模型，可能保留在会话历史中。请勿填写秘密。'),
          h('button', { type: 'button', style: styles.linkButton, disabled: disabled || prompt === (settings.callPrompt || ''),
            onClick: () => save({ callPrompt: prompt.trim() }) }, '保存提示词'),
        )
      }

      function VoicePage({ sessionId, registry, wide, onManage, onVoices, onRefresh }) {
        // Only the conversation pane observes replies. Its settings and previews
        // still work while the host is loading (or closing) that conversation.
        const [runtime, state] = useConversation(sessionId || undefined)
        const voice = useMemo(() => ({
          ...runtime, profile: patch => runtime.profile(patch, null),
        }), [runtime])
        useEffect(() => voice.attachPanel(), [voice])
        const [pending, setPending] = useState(null)
        const saving = Boolean(pending)
        const [error, setError] = useState('')
        const [version, bump] = useState(0)
        const profile = state.profile
        // An engine change also resolves its own voice and speed on the Host.
        const settings = pending && !pending.conversationEngine && !pending.readingPresets && profile
          ? { ...profile.settings, ...pending } : profile?.settings
        const native = useNativeSpeech(version, voice, profile?.settings.revision)
        const reading = engineFor(registry?.tts, 'read', native.state?.output?.choice)
        const linked = settings?.conversationEngine === 'follow'
        const selected = engineFor(registry?.tts, 'conversation', settings?.provider)
        // A previously local reader may have been reconfigured as a remote service.
        const output = linked && selected && !selected.cloud && !selected.uses.includes('read') ? null : selected
        const shared = reading && reading.id === output?.id
        const readCatalog = useEngineCatalog(reading?.id, version)
        const chatCatalog = useEngineCatalog(shared ? '' : output?.id, version)
        const catalog = shared ? readCatalog : chatCatalog
        useEffect(() => {
          let live = true
          void voice.profile().catch(e => { if (live) setError(e.message) })
          return () => { live = false }
        }, [voice, version])
        const refresh = () => { native.clearError(); setError(''); bump(n => n + 1); onRefresh() }
        async function save(fields) {
          if (!settings || saving) return
          setError('')
          setPending(fields)
          if (fields.reply || fields.announce) voice.unlock()
          try {
            await voice.profile({ revision: settings.revision, ...fields })
            return true
          } catch (err) { setError(err.message) } finally { setPending(null) }
        }
        const retry = h('button', { type: 'button', style: styles.ghostButton, onClick: refresh }, '刷新')
        if (!settings) return h('div', { style: styles.settingsBody }, error || '正在读取声音设置…', retry)
        const { provider, inputEngine, reply } = settings
        const busy = !registry || saving || Boolean(native.pending)
        const conversation = voiceSelection(settings, catalog, output)
        const activity = !state.mic && state.speaking
        const panelError = error || (!state.conversation && state.error)
        const readingPreview = reading && (linked || state.previewSource === 'read')
        function fields(target, selection, isConversation, onChange) {
          return h(VoiceFields, {
            settings: target, selection, conversation: isConversation, disabled: busy,
            voice, state, onChange, onVoices,
            showActivity: activity && (isConversation ? !readingPreview : readingPreview),
            onPreview: voice.preview,
          })
        }
        const nativeTurbo = reading?.id === 'v5turbo'
        const readSettings = {
          voiceId: '', modelId: '', speed: 1,
          ...(nativeTurbo ? { voiceId: settings.turboVoiceId || '', speed: settings.turboSpeed || 1 }
            : settings.readingPresets?.[reading?.id]),
          provider: reading?.id, revision: settings.revision,
        }
        function saveReading(patch) {
          if (nativeTurbo) return save('voiceId' in patch ? { turboVoiceId: patch.voiceId } : { turboSpeed: patch.speed })
          return save({ readingPresets: { [reading.id]: patch } })
        }
        function resetReadingControl() {
          const reset = native.issue?.reset
          if (!reset || reset.profileRevision !== settings.revision || reset.engine === reading?.id) return null
          const { engine, field } = reset
          const target = engineFor(registry?.tts, 'read', engine)
          const turbo = engine === 'v5turbo'
          if (!target || !(turbo ? settings.turboVoiceId : settings.readingPresets?.[engine]?.[field])) return null
          const name = '「' + target.name + '」的朗读' + (field === 'voiceId' ? '音色' : '模型')
          const patch = turbo ? { turboVoiceId: '' } : { readingPresets: { [engine]: { [field]: '' } } }
          return h('button', {
            type: 'button', style: styles.linkButton, disabled: busy,
            onClick: async () => {
              if (await save(patch)) native.clearError('已重置' + name + '，请重新选择朗读引擎。')
            },
          }, '重置' + name + '为默认值')
        }
        const conversationEngine = h(VoiceSelect, {
          label: '对话', caption: '对话朗读', value: settings.conversationEngine, disabled: busy,
          choices: choicesFor(registry?.tts, 'conversation', settings.conversationEngine, ['follow', '沿用朗读设置']),
          onChange: conversationEngine => save({ conversationEngine }),
        })
        const warmup = h(TurboWarmup, { version: native.state?.revision })
        const warmups = native.state?.warmups?.filter(item => item.kind === 'tts'
          ? item.engine === native.state.output?.choice || (!linked && item.engine === provider)
          : item.kind === 'asr' && (item.engine === native.state.input?.choice || item.engine === inputEngine)) || []
        return h('div', { style: styles.settingsBody },
          h('div', { style: wide ? twoColumns : undefined },
            h(NativeControls, { native, registry, saving, onManage, onRefresh: refresh },
              native.issue?.notice ? h('div', { style: styles.fieldHint, role: 'status' }, native.issue.notice) : resetReadingControl(),
              reading ? fields(readSettings, voiceSelection(readSettings, readCatalog, reading), false, saveReading) : null,
              nativeTurbo ? warmup : null,
              panelError ? h('div', { style: styles.inlineError, role: 'alert' }, panelError, retry) : null,
            ),
          ),
          h(SettingsCard, {
            title: '语音对话',
            description: '点击输入框里听写旁的声波按钮开始对话，停顿后自动发送。',
          },
            state.mic ? h('div', { style: styles.noticeCard }, '保存语音设置会结束本次通话。') : null,
            h('div', { style: wide ? { ...twoColumns, columnGap: 24 } : undefined },
              h('div', { style: { minWidth: 0 } },
                conversationEngine,
                linked ? h('div', { style: { ...styles.fieldHint, marginTop: 6 } },
                  !provider || (registry && !output) ? followUnavailable : !catalog ? '正在读取朗读设置…'
                    : conversation.available ? (shared ? '' : 'DSH · ') + voiceLabel(conversation.selected) + ' · ' + conversation.speed + '×'
                      : catalog.engine?.message || '声音不可用，请检查上方的「朗读」设置。',
                ) : output ? fields(settings, conversation, true, save) : null,
                linked && !shared ? h(EngineHint, { row: output, remote: catalog?.engine?.remote }) : null,
                linked && !reading && activity ? h(VoiceControls, { voice, state }) : null,
                !linked && provider === 'v5turbo' && !nativeTurbo ? warmup : null,
                h('div', { style: voiceGrid },
                  h(VoiceSelect, {
                    label: '语音识别', value: inputEngine, choices: choicesFor(registry?.asr, 'listen', inputEngine),
                    onChange: inputEngine => save({ inputEngine }), disabled: busy,
                  }),
                  h(VoiceSelect, {
                    label: '自动朗读回复', value: reply, choices: [['off', '仅语音对话'], ['brief', '只读要点'], ['full', '逐句朗读']],
                    onChange: reply => save({ reply }), disabled: saving,
                  }),
                ),
                h(EngineHint, { row: engineFor(registry?.asr, 'listen', inputEngine), recognition: true }),
                h('div', { style: { ...styles.fieldHint, marginTop: 6 } },
                  reply === 'brief' ? '提取最后一条回复的首尾句。'
                    : reply === 'off' ? '也可点击回复下的朗读按钮。' : '只读新回复的正文。',
                  reply !== 'off' && native.state?.output?.active ? '当前仅在语音对话时自动播放。' : null),
                inputEngine === 'deepseek' && !profile.cloud.asr.available
                  ? h('div', { style: styles.noticeCard }, profile.cloud.asr.reason || '云端识别暂不可用。')
                  : inputEngine === 'sensevoice' && !profile.local.available
                    ? h('div', { style: styles.noticeCard }, '未找到本地识别服务。') : null,
              ),
              h('div', { style: wide ? { borderLeft: '1px solid ' + LINE, paddingLeft: 24, minWidth: 0 } : undefined },
                h(VoiceToggle, { label: '说话打断朗读', hint: '关闭后，朗读期间暂停听取语音。建议佩戴耳机。', value: settings.interrupt, onChange: interrupt => save({ interrupt }), disabled: saving }),
                h(VoiceToggle, { label: '播报任务结果', hint: '工具执行结束后播报完成或报错。', value: settings.announce, onChange: announce => save({ announce }), disabled: saving }),
                h('details', { style: styles.details },
                  h('summary', { style: styles.summary }, '通话高级设置'),
                  h(CallOptions, { key: profile.settings.callPrompt, settings, save, disabled: saving }),
                ),
                warmups.length ? h('details', { style: styles.details },
                  h('summary', { style: styles.summary }, '启动时自动预热'),
                  warmups.map(item => h(VoiceToggle, {
                    key: item.id, label: '启动时自动预热 ' + item.name, value: item.enabled, disabled: busy,
                    hint: native.issue?.target === item.id ? native.issue.message : item.message || item.hint,
                    onChange: enabled => native.change('warmup', item.id, enabled),
                  })),
                ) : null,
              ),
            ),
          ),
        )
      }

      function VoiceMark({ level, listening }) {
        return h('svg', {
          viewBox: '0 0 54 46', width: 52, height: 44, 'aria-hidden': true,
          style: { color: LINK, flex: 'none' },
        },
          h('circle', { cx: 23, cy: 22, r: 21, fill: 'currentColor', opacity: 0.09 + 0.16 * level }),
          h('path', {
            fill: 'currentColor',
            d: 'M4 24C4 15 12 10 21 10c11 0 16 9 20 10c0-4 3-7 10-7c0 5-1 8-5 10c4 1 5 4 5 8c-5 1-9-1-11-5c-4 5-9 11-19 11C11 37 4 33 4 24Z',
          }),
          h('path', { fill: CARD, opacity: .91, d: 'M5 26c5 2 10 1 16 0c7-2 11-2 17 1c-4 6-10 9-17 9c-9 0-14-4-16-10Z' }),
          h('path', { fill: 'currentColor', d: 'M19 25c2 7 9 8 13 6c-4-1-5-5-6-7' }),
          h('circle', { cx: 14, cy: 21, r: 2.1, fill: CARD }),
          h('path', { fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', d: 'M8 27q4 4 8 0' }),
          [0, 1, 2].map(i => h('circle', {
            key: i, cx: 33 + 4 * i, cy: 10 - [0, 4, 2][i],
            r: (listening ? 1.5 : 1) + level * (i === 1 ? 1.4 : 0.7), fill: 'currentColor', opacity: .4 + i * .2,
          })),
        )
      }

      return { VoicePage }
    }
  },
})
