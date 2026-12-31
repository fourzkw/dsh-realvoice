window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.tts.js',
  factory() {
    return { create }

    function create({
      React, h, API, MUTED, DANGER, styles, engineChoices, voiceName, voiceLabel,
      VoiceSelect, voiceGrid, clipSeconds, progressBar, formatDuration, formatDate,
      request, sessionPath, jsonPost, usePolling, useOnFocus, useEngineCatalog,
    }) {
      const { useState, useCallback, useEffect, useRef } = React

      function useHistory(sessionId, sending, setError) {
        const [history, setHistory] = useState([])
        const sequence = useRef(0)
        const refresh = useCallback(async () => {
          const current = ++sequence.current
          try {
            const body = await request(sessionPath('/tts/history', sessionId))
            if (current === sequence.current) setHistory(Array.isArray(body?.records) ? body.records : [])
          } catch (error) {
            if (current === sequence.current) setError(error?.message || String(error))
          }
        }, [sessionId, setError])

        // Also refresh when a submission made before navigating away finishes.
        useEffect(() => {
          if (!sending) void refresh()
          return () => { ++sequence.current }
        }, [refresh, sending])
        useOnFocus(refresh)
        usePolling(history.some(record => record.status === 'running'), refresh)

        async function submit(input) {
          const body = await request(sessionPath('/tts/synthesize', sessionId), jsonPost(input))
          if (body?.record) setHistory(rows => [body.record, ...rows.filter(item => item.id !== body.record.id)])
        }
        async function change(action, record) {
          if (!record || (action === 'delete' && !window.confirm(`删除「${record.title}」及其合成音频？`))) return
          try {
            await request(sessionPath('/tts/' + action, sessionId), jsonPost({ id: record.id }))
            if (action === 'delete') setHistory(rows => rows.filter(item => item.id !== record.id))
            await refresh()
          } catch (error) {
            setError(error?.message || String(error))
          }
        }
        return { history, submit, change }
      }

      function TtsWorkspace({ sessionId, registry, creator, draft, updateDraft, sending, setSending, setError,
        catalogVersion, ...controls }) {
        const { history, submit, change } = useHistory(sessionId, sending, setError)
        const { text = '', title = '', dialogue = false, roles = {}, gap = 360 } = draft
        const catalog = useEngineCatalog(registry?.tts.some(row => row.id === creator) ? creator : '', catalogVersion)
        // Defaults are derived from the active catalog, never written back by a late response.
        const engine = catalog?.engine
        const modelId = engine?.models?.includes(draft.modelId)
          ? draft.modelId : engine?.defaultModel || engine?.models?.[0] || ''
        const voiceId = draft.voiceId || catalog?.readingPreset?.id || catalog?.voices?.[0]?.id || ''
        const chosen = draft.speed ?? catalog?.readingPreset?.speed ?? 1
        const speeds = engine?.speeds
        const speed = !speeds?.length || speeds.includes(chosen) ? chosen : speeds.includes(1) ? 1 : speeds[0]

        async function synthesize(lines, retryId) {
          if (!retryId && !text.trim()) return
          setSending(true)
          setError('')
          try {
            await submit(retryId ? { retryId } : {
              provider: creator, title, text, modelId, voiceId, speed,
              ...(lines ? { lines, gapMs: gap } : {}),
            })
          } catch (error) {
            setError(error?.message || String(error))
          } finally {
            setSending(false)
          }
        }

        function reuse(record) {
          if (!record) return
          updateDraft({
            text: record.text || '', title: record.title || '', creator: record.providerId || 'configured',
            dialogue: Boolean(record.lines?.length), gap: record.params?.gapMs ?? 360,
            roles: Object.fromEntries((record.lines || []).map(line => [line.role, line.voiceId])),
            modelId: record.modelId || '', voiceId: record.voiceId || '', speed: Number(record.params?.speed) || 1,
          })
          setError('')
        }

        return h(TtsPage, {
          ...controls, registry, sessionId, status: catalog, history, sending, creator,
          text, title, dialogue, gap, roles, modelId, voiceId, speed,
          setText: text => updateDraft({ text }), setTitle: title => updateDraft({ title }),
          setDialogue: dialogue => updateDraft({ dialogue }), setGap: gap => updateDraft({ gap }),
          setRoles: value => updateDraft(current => ({ roles: typeof value === 'function' ? value(current.roles || {}) : value })),
          setModelId: modelId => updateDraft({ modelId }), setVoiceId: voiceId => updateDraft({ voiceId }),
          setSpeed: speed => updateDraft({ speed }),
          onCreator: creator => updateDraft({ creator, voiceId: '', modelId: '', speed: undefined, roles: {} }),
          onReuse: reuse,
          onSynthesize: lines => synthesize(lines), onRetry: record => synthesize(null, record.id),
          onCancel: record => change('cancel', record), onDelete: record => change('delete', record),
        })
      }

      function dialogueDraft(text, roles, voices) {
        const rows = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
        const cast = new Map()
        const lines = []
        let invalid = ''
        for (const [i, row] of rows.entries()) {
          const parts = /^([^:：]{1,40})[:：]\s*(.+)$/.exec(row)
          if (!parts || !parts[1].trim() || !parts[2].trim()) { invalid = '请检查第 ' + (i + 1) + ' 行，每行填写“角色：台词”。'; break }
          const role = parts[1].trim()
          if (!cast.has(role)) cast.set(role, Object.hasOwn(roles, role) ? roles[role] : suggestActor(voices, parts[2], cast.size))
          lines.push({ role, text: parts[2].trim(), voiceId: cast.get(role) })
        }
        if (!invalid && (rows.length < 2 || rows.length > 40)) invalid = '每行一位角色的台词，共 2 至 40 行。'
        if (!invalid && lines.some(line => !voices.some(v => v.id === line.voiceId))) invalid = '请为每个角色选择可用音色。'
        return { cast, lines, invalid, length: lines.reduce((sum, line) => sum + line.text.length, 0) }
      }

      function TtsPage(props) {
        const {
          status, history, text, setText, title, setTitle, modelId, setModelId, voiceId, setVoiceId,
          speed, setSpeed, sending, wide, onSynthesize, onCancel,
          onDelete, onReuse, onRetry, onCheck, onConfigure, onOpenVoices, checking,
          creator, onCreator, dialogue, setDialogue, roles, setRoles, gap, setGap, onRefreshCatalog,
        } = props
        const engine = status?.engine || {
          available: false, configured: false, label: '正在读取…', message: '', hint: '',
          maxTextLength: 5000, speeds: [1], models: [], defaultModel: '',
        }
        const voices = Array.isArray(status?.voices) ? status.voices : []
        const speeds = Array.isArray(engine.speeds) && engine.speeds.length > 0 ? engine.speeds : [1]
        const models = Array.from(new Set([
          engine.defaultModel,
          ...(Array.isArray(engine.models) ? engine.models : []),
        ].filter(Boolean)))
        const maxText = Number(engine.maxTextLength) || 5000
        const running = history.find((record) => record.status === 'running') || null
        const script = dialogue ? dialogueDraft(text, roles, voices) : null
        const length = script ? script.length : text.length
        const availableVoice = voices.some(v => v.id === voiceId)
        const canSynthesize = Boolean(
          engine.available && text.trim() && length <= maxText && (script ? !script.invalid : availableVoice)
          && (!models.length || modelId) && !sending && !running,
        )

        const editor = h('div', { style: styles.ttsEditor },
          h('div', { style: styles.ttsHead },
            h('span', { style: styles.sectionLabel }, '文本'),
            h('span', { style: { ...styles.muted, color: length > maxText ? DANGER : MUTED } }, `${length} / ${maxText}`),
          ),
          h('input', {
            style: { ...styles.input, width: '100%', boxSizing: 'border-box', marginTop: 6 },
            placeholder: '标题（可选，默认取第一行）',
            value: title,
            onChange: (event) => setTitle(event.target.value),
          }),
          h('textarea', {
            style: styles.ttsTextarea,
            rows: wide ? 13 : 7,
            'aria-label': '合成文本',
            placeholder: dialogue ? '主持人：今天一起听听这段录音。\n嘉宾：好，我们开始吧。' : '输入要朗读的文字，或从「录音与分析」选择一段原文。',
            value: text,
            onChange: (event) => setText(event.target.value),
          }),
          script ? h('div', null,
            script.invalid ? h('div', { style: styles.hint }, script.invalid) : null,
            h('div', { style: voiceGrid }, [...script.cast].slice(0, 40).map(([role, value]) =>
              h(VoiceSelect, {
                key: role, label: role + ' 的音色', value,
                choices: [...(value && !voices.some(v => v.id === value) ? [[value, '已失效，请重选']] : []), ...voices.map(v => [v.id, voiceLabel(v)])],
                onChange: id => setRoles(previous => ({ ...previous, [role]: id })),
              }))),
            script.cast.size > 1 && new Set(script.cast.values()).size === 1 && !script.invalid
              ? h('div', { style: styles.hint }, '所有角色目前共用一个音色，可以分别调整。') : null,
          ) : null,
          models.length > 0 && (models.length > 1 || creator !== 'v5turbo')
            ? h('div', { style: { ...styles.toolbar, marginTop: 8, marginBottom: 4 } },
                h('span', { style: styles.sectionLabel }, '模型'),
                h('select', {
                  style: { ...styles.select, flex: 1, minWidth: 0 },
                  value: modelId || models[0],
                  disabled: !engine.available,
                  title: '选择合成模型',
                  onChange: (event) => setModelId(event.target.value),
                }, models.map((model) => h('option', { key: model, value: model },
                  `${model}${model === engine.defaultModel ? '（默认）' : ''}`))),
              )
            : null,
          h('div', { style: { ...styles.toolbar, marginTop: models.length > 0 ? 0 : 8 } },
            dialogue ? h('select', {
              'aria-label': '台词间隔', style: { ...styles.select, flex: 1, minWidth: 0 }, value: gap,
              onChange: event => setGap(Number(event.target.value)),
            }, [...new Set([0, 200, 360, 500, 800, 1200, gap])].map(n => h('option', { key: n, value: n }, '间隔 ' + n + ' ms'))) : h('select', {
              'aria-label': '合成音色',
              style: { ...styles.select, flex: '1 1 164px', minWidth: 0, textOverflow: 'ellipsis' },
              value: voiceId,
              disabled: !engine.available || voices.length === 0,
              onChange: (event) => setVoiceId(event.target.value),
            },
              voices.length && voiceId && !availableVoice ? h('option', { value: voiceId }, '音色已失效，请重选') : null,
              voices.length === 0
                ? h('option', { value: '' }, status ? '没有可用音色' : '正在读取音色…')
                : voices.map((voice) => h('option', { key: `${voice.id}:${voice.versionId || ''}`, value: voice.id },
                    `${voiceLabel(voice)}${voice.versionLabel ? ` · ${voice.versionLabel}` : ''}`)),
            ),
            h('div', { style: { ...styles.row, marginLeft: 'auto' } },
              h('select', {
                'aria-label': '合成语速', style: { ...styles.select, flex: 'none', width: 70 },
                value: speed,
                disabled: !engine.available,
                onChange: (event) => setSpeed(Number(event.target.value)),
              }, speeds.map((value) => h('option', { key: value, value }, `${formatSpeed(value)}×`))),
              running
                ? h('button', { type: 'button', style: styles.button, onClick: () => onCancel(running) }, '取消')
                : h('button', {
                    type: 'button',
                    style: { ...styles.primaryButton, ...(canSynthesize ? {} : styles.disabled) },
                    disabled: !canSynthesize,
                    onClick: () => onSynthesize(script?.lines),
                  }, sending ? '提交中…' : '合成语音'),
            ),
          ),
          h('div', { style: styles.hint },
            engine.remote ? '合成文本会发送到配置的远程语音服务。' : engine.available && creator === 'v5turbo'
              ? '本机生成 48 kHz 单声道 WAV，首次加载可能需要几十秒。'
              : null,
            !status || engine.available ? null : h('span', { style: { display: 'block', marginTop: 3 } }, '引擎未连接时仍可编辑文本和选择历史记录。'),
          ),
          status && (!engine.available || !voices.length)
            ? creator === 'configured'
              ? h('div', { style: { marginTop: 10 } }, h(TtsEngineCard, { engine, onCheck, onConfigure, checking, needsVoice: engine.available && !voices.length }))
              : h('div', { style: styles.noticeCard }, engine.message || '没有可用音色。',
                  onRefreshCatalog ? h('button', { type: 'button', style: styles.linkButton, onClick: onRefreshCatalog }, '重新检测') : null)
            : null,
        )

        const recordCard = record => h(TtsRecordCard, {
          key: record.id, sessionId: props.sessionId, recent: record === history[0], record, onCancel, onDelete, onReuse, onRetry, sending,
        })
        const earlier = history.slice(3).filter(record => record.status !== 'running')
        const historyPane = h('div', { style: styles.ttsHistoryWrap },
          h('div', { style: styles.ttsHead },
            h('span', { style: styles.sectionLabel }, `历史 · ${history.length}`),
            h('span', { style: styles.spacer }),
            h('button', { type: 'button', style: styles.linkButton, onClick: onOpenVoices }, '音色库'),
          ),
          history.length === 0
            ? h('div', { style: { ...styles.muted, marginTop: 8 } }, '还没有合成记录。')
            : history.filter((record, i) => i < 3 || record.status === 'running').map(recordCard),
          earlier.length ? h('details', { style: styles.details, onToggle: event => {
            if (!event.currentTarget.open) event.currentTarget.querySelectorAll('audio').forEach(audio => audio.pause())
          } },
            h('summary', { style: styles.summary }, '更早的合成记录 · ' + earlier.length),
            earlier.map(recordCard)) : null,
        )

        const controls = h(React.Fragment, null,
          h('div', { style: { ...voiceGrid, gridTemplateColumns: 'repeat(auto-fit, minmax(min(154px, 100%), 1fr))', marginTop: -9 } },
            h(VoiceSelect, {
              label: '合成引擎', value: creator, disabled: !props.registry || sending,
              choices: [
                ...engineChoices(props.registry?.tts, 'create'),
                ...(props.registry && !props.registry.tts.some(row => row.id === creator)
                  ? [[creator, '原引擎不可用，请重新选择', true]] : []),
              ],
              onChange: onCreator,
            }),
            h(VoiceSelect, {
              label: '配音方式', value: dialogue ? 'dialogue' : 'single', choices: [['single', '单人朗读'], ['dialogue', '多角色对话']],
              onChange: next => setDialogue(next === 'dialogue'),
            }),
          ),
          h('div', { style: styles.buttonRow },
            h('span', { style: styles.spacer }),
            h('button', { type: 'button', style: styles.linkButton, onClick: props.onManage }, '管理合成模型'),
          ),
          engine.available && creator !== 'v5turbo' && engine.version
            ? h('div', { style: styles.fieldHint }, engine.label, ' · ', String(engine.version).replace(/^(?=\d)/, 'v')) : null,
        )
        return h('div', { style: styles.pageScroll },
          h('div', { style: wide ? styles.ttsTwoCol : styles.ttsStack },
            h('div', { style: { ...styles.ttsEditor, ...styles.settingsCard, marginBottom: 0 } },
              controls, h('div', { style: styles.details }, editor)),
            historyPane),
        )
      }

      function TtsRecordCard({ sessionId, record, recent, onCancel, onDelete, onReuse, onRetry, sending }) {
        const running = record.status === 'running'
        return h('div', { style: styles.ttsRecord },
          h('div', { style: styles.ttsRecordHead },
            h('span', { style: styles.ttsRecordTitle, title: record.title }, record.title),
            h('span', { style: { ...styles.badge, ...ttsBadgeStyle(record.status) } }, ttsStatusLabel(record.status)),
          ),
          h('div', { style: { ...styles.ttsRecordMeta, overflowWrap: 'anywhere' } },
            [record.lines?.length ? record.lines.length + ' 行台词' : '', record.providerId === 'v5turbo' ? 'V5 Turbo' : record.modelId || record.provider, record.voiceName, record.voiceVersionLabel, `${formatSpeed(record.params?.speed)}×`, formatDate(record.createdAt)].filter(Boolean).join(' · '),
          ),
          running ? progressBar(record.progress || 0.05) : null,
          record.error ? h('div', { style: styles.inlineError }, record.error) : null,
          record.status === 'done'
            ? h('div', null,
                h('audio', {
                  controls: true,
                  preload: recent ? 'metadata' : 'none',
                  src: ttsAudioUrl(record.id, sessionId),
                  style: styles.ttsAudio,
                }),
                h('div', { style: styles.exportRow },
                  h('a', {
                    style: styles.link,
                    href: ttsAudioUrl(record.id, sessionId),
                    download: `${sanitizeDownloadName(record.title || 'speech')}.wav`,
                  }, '下载 WAV'),
                  record.durationMs ? h('span', { style: styles.muted }, record.durationMs < 60000 ? clipSeconds(record.durationMs) + ' 秒' : formatDuration(record.durationMs)) : null,
                  h('span', { style: styles.spacer }),
                  h('button', { type: 'button', style: styles.tinyButton, onClick: () => onReuse(record) }, '再生成'),
                  h('button', { type: 'button', style: { ...styles.tinyButton, color: DANGER }, onClick: () => onDelete(record) }, '删除'),
                ),
              )
            : h('div', { style: styles.exportRow },
                running
                  ? h('button', { type: 'button', style: styles.button, onClick: () => onCancel(record) }, '取消')
                  : record.retryable ? h('button', { type: 'button', style: styles.tinyButton, disabled: sending,
                      onClick: () => onRetry(record) }, '重试合成')
                  : h('button', { type: 'button', style: styles.tinyButton, onClick: () => onReuse(record) }, '再生成'),
                h('span', { style: styles.spacer }),
                running
                  ? null
                  : h('button', { type: 'button', style: { ...styles.tinyButton, color: DANGER }, onClick: () => onDelete(record) }, '删除'),
              ),
        )
      }

      function TtsEngineCard({ engine, onCheck, onConfigure, checking, needsVoice }) {
        const available = Boolean(engine?.available)
        return h('div', { style: { ...styles.card, ...(available ? {} : styles.warnCard) } },
          h('div', { style: styles.cardTitle },
            h('span', null, engine?.label || '合成引擎'),
            h('span', { style: { ...styles.badge, ...(available ? styles.badgeDone : styles.badgeError) } }, available ? '可用' : '未连接'),
          ),
          h('div', { style: styles.muted },
            available
              ? (needsVoice ? '请填写服务支持的音色 ID。' : '文本合成引擎已就绪。')
              : (engine?.message || '还没有配置文本合成引擎。'),
          ),
          h('div', { style: styles.buttonRow },
            h('button', {
              type: 'button', style: styles.primaryButton, onClick: onConfigure,
            }, '配置合成引擎'),
            engine?.configured
              ? h('button', {
                  type: 'button', style: { ...styles.button, ...(checking ? styles.disabled : {}) },
                  disabled: checking, onClick: onCheck,
                }, checking ? '检测中…' : '重新检测')
              : null,
          ),
        )
      }

      function suggestActor(voices, text, index) {
        // Several Windows voices produce empty audio for unsupported scripts.
        // Only suggest an initial voice. Explicit actor choices are never changed.
        const lang = /[\u3040-\u30ff]/.test(text) ? 'ja' : /[\uac00-\ud7a3]/.test(text) ? 'ko'
          : /\p{Script=Han}/u.test(text) ? 'zh' : /[A-Za-z]{2}/.test(text) ? 'en' : ''
        const matches = lang ? voices.filter(v => v.language?.toLowerCase().split(/[-_]/)[0] === lang) : []
        const pool = matches.length ? matches : voices
        return pool.length ? pool[index % pool.length].id : ''
      }

      function ttsAudioUrl(id, sessionId) {
        return API + sessionPath('/tts/audio', sessionId, { id })
      }

      function formatSpeed(value) {
        const number = Number(value)
        if (!Number.isFinite(number)) return '1'
        return String(Math.round(number * 100) / 100)
      }

      function ttsStatusLabel(status) {
        if (status === 'running') return '合成中'
        if (status === 'done') return '已完成'
        if (status === 'failed') return '失败'
        if (status === 'cancelled') return '已取消'
        if (status === 'interrupted') return '已中断'
        return status || '未知'
      }

      function ttsBadgeStyle(status) {
        if (status === 'done') return styles.badgeDone
        if (status === 'failed') return styles.badgeError
        if (status === 'running') return styles.badgeRunning
        return {}
      }

      function sanitizeDownloadName(value) {
        return String(value || 'speech').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)
      }

      return { TtsWorkspace }
    }
  },
})
