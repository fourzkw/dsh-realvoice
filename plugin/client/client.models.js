window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.models.js',
  factory() {
    return { create }

    function create({
      React, h, API, LINE, BRAND, SUCCESS, SUCCESS_BG, styles, PageTabs, VoiceSelect, twoColumns,
      voiceGrid, SettingsCard, StatusBadge, useGlobalProfile, aboutRow, request, statusLabel,
      formatBytes, jsonPost,
    }) {
      const { useEffect, useState, useRef } = React

      function TtsEngineSettings({ engine, busy, onCheck, onSave }) {
        const values = engine?.values || {}
        const previousArgs = (values.args || []).join('\n')
        const [form, setForm] = useState(() => ({
          label: values.label || '',
          mode: values.mode || 'http',
          baseUrl: values.baseUrl || '',
          command: values.command || '',
          argsText: previousArgs,
          model: values.model || '',
          modelsText: (values.models || []).join('\n'),
          voicesText: (values.voiceIds || []).join('\n'),
          apiKey: '',
          clearApiKey: false,
          healthPath: values.healthPath || '',
          skipProbe: Boolean(values.skipProbe),
        }))
        const http = form.mode === 'http'
        const inline = engine?.source === 'inline'
        const modelOptionsId = 'audio-workbench-tts-models'
        const apiKeySet = values.apiKeySet && form.baseUrl.trim().replace(/\/+$/, '') === values.baseUrl
        const disabled = Boolean(busy)
        const missingAddress = !(http ? form.baseUrl : form.command).trim()
        const statusLabel = values.skipProbe ? '已配置 · 跳过检测'
          : engine?.available ? `已就绪 · ${engine.label}` : engine?.configured ? '暂不可用' : engine?.label
        const setField = (key, value) => setForm((current) => ({ ...current, [key]: value }))
        const field = (key, label, attrs = {}, tag = 'input') => h('label', { style: styles.settingsField },
          label,
          h(tag, {
            style: { ...styles.input, minWidth: 0, ...(tag === 'textarea' ? { resize: 'vertical' } : {}) },
            disabled, value: form[key], onChange: (event) => setField(key, event.target.value),
            ...attrs,
          }),
        )
        const checkbox = (key, label) => h('label', { style: { ...styles.row, ...styles.hint } },
          h('input', {
            type: 'checkbox', disabled, checked: form[key], onChange: (event) => setField(key, event.target.checked),
          }),
          label,
        )
        const submit = async (event) => {
          event.preventDefault()
          if (disabled || missingAddress) return
          const lines = (text) => text.split(/\r?\n/).filter((line) => line.trim())
          const input = {
            label: form.label, mode: form.mode, model: form.model, models: lines(form.modelsText), voiceIds: lines(form.voicesText),
          }
          if (http) {
            input.baseUrl = form.baseUrl
            input.healthPath = form.healthPath
            input.skipProbe = form.skipProbe
            if (apiKeySet && form.clearApiKey) input.apiKey = ''
            else if (form.apiKey.trim()) input.apiKey = form.apiKey
          } else {
            input.command = form.command
            if (form.argsText !== previousArgs) input.args = lines(form.argsText)
          }
          if (await onSave(input)) setForm((current) => ({ ...current, apiKey: '', clearApiKey: false }))
        }

        const tone = !engine ? 'idle'
          : engine.available || values.skipProbe ? 'ok'
            : engine.configured ? 'warn' : 'idle'
        return h(SettingsCard, {
          title: engine?.configured ? '编辑合成引擎' : '接入合成引擎',
          description: '可接入一个 HTTP 服务或本地命令。保存后，在「语音合成」按名称选择。',
          badge: engine ? h(StatusBadge, { tone }, statusLabel) : null,
        },
          engine
            ? h('div', null,
                engine.configured ? aboutRow('默认模型', engine.defaultModel || '由服务选择') : null,
                engine.models?.length ? aboutRow('可用模型', engine.models.join('、')) : null,
                engine.configFile && !inline ? aboutRow('配置文件', engine.configFile) : null,
                inline ? h('p', { style: styles.hint }, '当前引擎由插件的 tts 内联配置管理。请在插件配置中编辑。') : null,
                engine.message ? h('p', { style: styles.hint, role: 'status' }, engine.message) : null,
                engine.remote ? h('p', { style: styles.hint }, '合成文本会发送到配置的远程语音服务。') : null,
                !inline ? h('form', { onSubmit: (event) => void submit(event) },
                  field('label', '引擎名称', { maxLength: 40, placeholder: '例如 CosyVoice，留空时自动识别' }),
                  h('label', { style: styles.settingsField }, '接入方式',
                    h('select', {
                      style: styles.select, disabled, value: form.mode, 'aria-label': '接入方式',
                      onChange: (event) => setField('mode', event.target.value),
                    },
                      h('option', { value: 'http' }, 'HTTP 语音服务'),
                      h('option', { value: 'command' }, '本地命令行'),
                    ),
                  ),
                  http
                    ? h('div', null,
                        field('baseUrl', '服务地址', { type: 'url', placeholder: 'http://127.0.0.1:8000' }),
                        field('apiKey', 'API Key（可选）', {
                          type: 'password', autoComplete: 'new-password',
                          placeholder: apiKeySet ? '已设置，留空保留' : '填写服务的 API Key',
                          disabled: disabled || Boolean(apiKeySet && form.clearApiKey),
                        }),
                        apiKeySet ? checkbox('clearApiKey', '清除已保存的 API Key') : null,
                      )
                    : h('div', null,
                        field('command', '可执行文件或命令', { placeholder: 'python' }),
                        field('argsText', '命令参数（每行一个）', { rows: 2, placeholder: 'D:\\tools\\tts-bridge.py' }, 'textarea'),
                      ),
                  field('model', '默认模型', { list: modelOptionsId, placeholder: '留空时自动选择' }),
                  h('datalist', { id: modelOptionsId },
                    (engine.models || []).map((id) => h('option', { key: id, value: id })),
                  ),
                  field('modelsText', '补充模型 ID（每行一个）', { rows: 2, placeholder: '留空时使用服务提供的模型' }, 'textarea'),
                  field('voicesText', '预置音色 ID（每行一个）', { rows: 2, placeholder: http ? '例如 alloy，填写服务支持的音色' : '留空时使用桥接进程提供的音色' }, 'textarea'),
                  http ? h('details', { style: { marginTop: 8 } },
                    h('summary', { style: styles.muted }, '检测选项'),
                    field('healthPath', '自定义检测路径', { placeholder: '默认检测 /v1/models' }),
                    checkbox('skipProbe', '跳过连接检测'),
                  ) : null,
                  h('div', { style: styles.buttonRow },
                    h('button', {
                      type: 'submit', disabled: disabled || missingAddress,
                      style: { ...styles.primaryButton, ...(disabled || missingAddress ? styles.disabled : {}) },
                    }, busy === 'save' ? '保存中…' : '保存并检测'),
                    engine.configured && !values.skipProbe ? h('button', {
                      type: 'button', style: styles.button, disabled, onClick: onCheck,
                    }, busy === 'check' ? '检测中…' : '重新检测') : null,
                    engine.source === 'file' ? h('button', {
                      type: 'button', style: styles.ghostButton, disabled, onClick: () => void onSave({ reset: true }),
                    }, busy === 'reset' ? '清除中…' : '清除配置') : null,
                  ),
                ) : h('div', { style: styles.buttonRow },
                  h('button', { type: 'button', style: styles.button, disabled, onClick: onCheck }, busy === 'check' ? '检测中…' : '重新检测'),
                ),
              )
            : h('p', { style: styles.hint }, '正在读取合成引擎状态…'),
        )
      }

      function CacheRootRow({ item }) {
        return h('div', { style: styles.cacheRow },
          h('div', { style: styles.cacheMain },
            h('span', { style: styles.cacheLabel }, item.label),
            h('span', { style: styles.cachePath, title: item.path }, item.path),
          ),
          h('span', { style: styles.cacheSize },
            item.exists
              ? `${formatBytes(item.bytes)}${item.truncated ? '+' : ''} · ${item.entries} 项`
              : '尚无缓存',
          ),
        )
      }

      function ModelStorageSettings({ storage, busy, asrStatus, onSave, onMigrate, onRefresh }) {
        const [editing, setEditing] = useState(false)
        const [draft, setDraft] = useState('')
        const [moveOnSave, setMoveOnSave] = useState(false)
        const disabled = Boolean(busy)
        const roots = Array.isArray(storage?.roots) ? storage.roots : []
        const pending = (Array.isArray(storage?.legacy) ? storage.legacy : [])
          .filter((item) => item.exists && item.entries > 0)
        const custom = Boolean(storage?.modelDir)
        const bridgeLoaded = asrStatus?.mode === 'http' && (asrStatus?.engines || []).some((item) => !item.managed && item.loaded)
        const bridgeMismatch = Boolean(asrStatus?.mode === 'http' && asrStatus?.available && custom && (asrStatus?.bridgeModelDir || '') !== storage?.modelDir)

        if (storage?.unavailable) {
          return h(SettingsCard, {
            title: '模型目录',
            description: storage.message || '暂时无法读取模型缓存目录，请检查本机服务并重试。',
          })
        }

        const origins = []
        for (const item of pending) {
          let group = origins.find((entry) => entry.origin === item.origin)
          if (!group) {
            group = { origin: item.origin, label: item.originLabel || '其他位置', items: [] }
            origins.push(group)
          }
          group.items.push(item)
        }

        const apply = (value) => {
          setEditing(false)
          setDraft('')
          onSave(value, moveOnSave)
        }

        return h('div', null,
          h(SettingsCard, {
            title: '模型目录',
            description: '这里设置 FunASR 缓存。未指定新模型位置时，Agent 可用此目录下的 RealVoice 子目录。更改位置不会移动已接入的引擎。',
            badge: h(StatusBadge, { tone: custom ? 'ok' : 'idle' }, custom ? '自定义目录' : '默认缓存'),
          },
            h('div', { style: styles.pathBox },
              h('span', { style: styles.pathText },
                !storage ? '正在读取…' : (storage.modelDir || '默认缓存目录（跟随当前用户）')),
            ),
            roots.length
              ? h('div', { style: { marginTop: 8 } }, roots.map((item) => h(CacheRootRow, { key: item.key, item })))
              : h('p', { style: styles.hint }, '正在读取模型缓存…'),
            h('div', { style: styles.buttonRow },
              h('button', {
                type: 'button', style: styles.button, disabled,
                onClick: () => setEditing(!editing),
              }, editing ? '取消输入' : '输入路径'),
              h('button', {
                type: 'button', style: { ...styles.ghostButton, ...(disabled || !custom ? styles.disabled : {}) },
                disabled: disabled || !custom, onClick: () => apply(''),
              }, busy === 'save' ? '保存中…' : '恢复默认'),
              h('button', {
                type: 'button', style: { ...styles.ghostButton, ...(disabled ? styles.disabled : {}) },
                disabled, onClick: onRefresh,
              }, '刷新'),
            ),
            editing
              ? h('div', { style: styles.inputRow },
                  h('input', {
                    style: styles.input, value: draft, placeholder: '例如 D:\\models',
                    onChange: (event) => setDraft(event.target.value),
                    onKeyDown: (event) => { if (event.key === 'Enter') apply(draft) },
                  }),
                  h('button', {
                    type: 'button', style: { ...styles.primaryButton, ...(disabled || !draft.trim() ? styles.disabled : {}) },
                    disabled: disabled || !draft.trim(), onClick: () => apply(draft),
                  }, '保存'),
                )
              : null,
            h('label', { style: { ...styles.row, ...styles.hint, marginTop: 8, cursor: 'pointer' } },
              h('input', {
                type: 'checkbox', checked: moveOnSave, disabled,
                onChange: (event) => setMoveOnSave(event.target.checked),
              }),
              '保存时迁移 ModelScope 和 Hugging Face 缓存',
            ),
            bridgeLoaded
              ? h('div', { style: styles.noticeCard },
                  'HTTP 常驻服务已把模型加载进内存。迁移前请先停止 asr_server.py，避免模型文件被占用。')
              : null,
            bridgeMismatch
              ? h('div', { style: styles.noticeCard },
                  `常驻服务仍在使用 ${asrStatus?.bridgeModelDir || '默认缓存目录'}，重启 asr_server.py 后才会改用新目录。`)
              : null,
            storage?.file
              ? h('p', { style: styles.hint }, `配置保存在 ${storage.file}`)
              : null,
          ),
          origins.map((group) => h(SettingsCard, {
            key: group.origin || 'default',
            title: `${group.label}还有模型`,
            description: '迁移到当前目录后，引擎会直接使用这些模型，不需要重新下载。已存在的同名目录会保留。',
          },
            group.items.map((item) => h(CacheRootRow, { key: item.key, item })),
            h('div', { style: { marginTop: 8 } },
              h('button', {
                type: 'button', style: { ...styles.primaryButton, ...(disabled ? styles.disabled : {}) },
                disabled, onClick: () => onMigrate(group.origin),
              }, busy === 'migrate' ? '迁移中…' : '迁移到当前目录'),
            ),
          )),
        )
      }

      function serviceField(label, value, change, disabled, props) {
        return h('label', { style: { ...styles.field, minWidth: 0 } },
          h('span', { style: styles.fieldLabel }, label),
          h('input', { 'aria-label': label, value, disabled, onChange: e => change(e.target.value), ...props,
            style: { ...styles.input, width: '100%', minWidth: 0, boxSizing: 'border-box' } }))
      }

      async function saveProfilePatch({ voice, settings, setError }, setBusy, patch, onSaved) {
        if (!settings) return
        setBusy(true)
        setError('')
        try {
          await voice.profile({ revision: settings.revision, ...patch }, null)
          if (onSaved) await onSaved()
        } catch (e) {
          setError(e.message)
          await voice.profile().catch(() => {})
        } finally { setBusy(false) }
      }

      function LocalAsrSettings({ onSaved, profile, busy, setBusy }) {
        const { settings, error } = profile
        const [port, setPort] = useState('')
        const [model, setModel] = useState('')
        useEffect(() => {
          setPort(String(settings?.localAsrPort || ''))
          setModel(settings?.localAsrModel || '')
        }, [settings?.localAsrPort, settings?.localAsrModel])
        const configured = Boolean(settings?.localAsrModel)
        const saved = configured && settings.localAsrPort === Number(port) && settings.localAsrModel === model.trim()
        const validPort = /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65535
        const disabled = busy || !settings
        const save = patch => saveProfilePatch(profile, setBusy, patch, onSaved)
        return h('div', { style: { marginTop: 8 } },
          h('div', { style: { ...styles.fieldHint, overflowWrap: 'anywhere' } },
            '自定义本机转写服务可用于听写、语音对话和录音转写。仅连接 127.0.0.1 的 /v1/audio/transcriptions。'),
          h('div', { style: voiceGrid },
            serviceField('转写服务端口', port, setPort, disabled, { inputMode: 'numeric', maxLength: 5, placeholder: '8129' }),
            serviceField('转写模型名称', model, setModel, disabled, { maxLength: 120, placeholder: 'whisper-base' })),
          port && !validPort ? h('div', { role: 'alert', style: styles.inlineError }, '端口应为 1 至 65535 的整数。') : null,
          h('div', { style: { ...styles.buttonRow, flexWrap: 'wrap', marginTop: 6 } },
            h('button', { type: 'button', style: styles.button, disabled: disabled || !validPort || !model.trim() || saved,
              onClick: () => save({ localAsrPort: Number(port), localAsrModel: model.trim() }) }, '保存转写服务'),
            configured ? h('button', { type: 'button', style: styles.linkButton, disabled: busy,
              onClick: () => save({ localAsrModel: '' }) }, '清除配置') : null),
          saved ? h('div', { role: 'status', style: styles.fieldHint }, '已保存。选择本机转写服务后，开始识别时才会连接。') : null,
          error ? h('div', { role: 'alert', style: styles.inlineError }, error) : null)
      }

      function UnderstandingSettings({ version, models = [], gemmaMinutes, saveRetention }) {
        const profile = useGlobalProfile()
        const { settings, error, setError } = profile
        const [analysis, setAnalysis] = useState(null)
        const [busy, setBusy] = useState(false)
        const [port, setPort] = useState('')
        const [model, setModel] = useState('')
        useEffect(() => {
          const controller = new AbortController()
          request('/voice/understanding', { signal: controller.signal })
            .then(body => { if (!controller.signal.aborted) setAnalysis(body.analysis) })
            .catch(e => { if (!controller.signal.aborted) setError(e.message) })
          return () => controller.abort()
        }, [settings?.revision, version])
        useEffect(() => {
          setPort(String(settings?.localAudioPort || 8080))
          setModel(settings?.localAudioModel || 'local-audio')
        }, [settings?.localAudioPort, settings?.localAudioModel])
        const provider = settings?.understanding || 'off'
        const memory = analysis?.memory
        const variants = analysis?.variants || []
        const memorySelect = (label, key, choices) => h(VoiceSelect, {
          label, value: settings[key], disabled: busy || (key === 'gemmaReserveMiB' && !settings.gemmaVramMiB),
          choices: choices.map(n => [n, n ? n + ' MiB' : '仅用 CPU']),
          onChange: value => save({ [key]: Number(value) }),
        })
        const save = patch => saveProfilePatch(profile, setBusy, patch)
        return h(SettingsCard, { title: '原声理解' },
          h(VoiceSelect, { label: '原声理解', caption: '分析引擎', value: provider, disabled: busy || !settings,
            choices: [['off', '关闭 · 保留转写与测量'], ['gemma', 'Gemma 4 · 本机', !variants.length && provider !== 'gemma'],
              ...models.map(row => [row.id, row.name + (row.available ? '' : ' · 未配置'), !row.available && provider !== row.id]),
              ...(provider.startsWith('user-') && !models.some(row => row.id === provider)
                ? [[provider, '原服务不可用，请重新选择', true]] : []),
              ['local', '自定义本机音频服务']],
            onChange: understanding => save({ understanding }) }),
          (provider === 'gemma' || models.some(row => row.id === provider && row.managed)) ? h('div', null,
            provider !== 'gemma' ? null : h(VoiceSelect, { label: 'Gemma 模型', value: settings.gemmaVariant, disabled: busy,
              choices: [...(analysis?.gemma ? [] : [[settings.gemmaVariant, '当前模型不可用', true]]),
                ...variants.map(row => [row.id, row.label])],
              onChange: gemmaVariant => save({ gemmaVariant }) }),
            h('details', { style: { marginTop: 6 } },
              h('summary', { style: styles.summary }, '显存设置'),
              h('div', { style: voiceGrid },
                memorySelect(provider === 'gemma' ? 'Gemma 显存预算' : '模型显存预算', 'gemmaVramMiB', [0, 1024, 1536, 2048, 3072, 4096, 6144, 8192]),
                memorySelect('预留显存', 'gemmaReserveMiB', [768, 1024, 1536, 2048, 3072, 4096]))),
            h('div', { style: styles.fieldHint },
              provider !== 'gemma' ? analysis?.reason || '首次分析时载入，使用独立本机服务处理原声。' : analysis?.gemma ? '按启动时的可用显存分配。显存紧张时先检查系统内存，余量允许才切换到 CPU。' : '请先配置本机 Gemma 模型和音频组件。',
              memory?.mode === 'auto' ? ' 本次预算 ' + memory.target + ' MiB。' :
                memory?.mode === 'cpu' ? ' 本次使用 CPU。' : ''),
            provider === 'gemma' && Number.isInteger(gemmaMinutes) ? h(Retention, {
              row: { id: 'gemma', name: 'Gemma 4' }, minutes: gemmaMinutes, disabled: busy, save: saveRetention,
            }) : null,
            analysis?.loaded ? h('button', { type: 'button', style: styles.linkButton, disabled: busy, onClick: async () => {
              try { setAnalysis((await request('/voice/understanding', jsonPost({ action: 'release' }))).analysis) }
              catch (e) { setError(e.message) }
            } }, provider === 'gemma' ? '释放 Gemma' : '释放模型') : null,
          ) : null,
          provider === 'local' ? h('div', null,
            h('div', { style: styles.fieldHint }, '请先启动支持 WAV input_audio 的本机服务。仅连接 127.0.0.1 的 /v1/chat/completions。'),
            h('div', { style: voiceGrid },
              serviceField('本机服务端口', port, setPort, busy),
              serviceField('音频模型名称', model, setModel, busy)),
            h('button', { type: 'button', style: styles.button, disabled: busy || !port || !model.trim(),
              onClick: () => save({ localAudioPort: Number(port), localAudioModel: model.trim() }) }, '保存本机引擎'),
            Number(port) === settings.localAudioPort && model === settings.localAudioModel
              ? h('span', { style: styles.fieldHint }, ' 已保存，分析时连接') : null,
          ) : null,
          h('div', { style: { ...styles.fieldHint, marginTop: 8 } },
            '可在「回听与校对」里分析所选片段。额外的本机模型可在 realvoice.json 配置。',
            analysis ? ' 说话人分段' + (analysis.speakers ? '已配置' : '未配置') + ' · 语义检索' + (analysis.semantic ? '已配置' : '未配置') : ''),
          error ? h('div', { role: 'alert', style: styles.inlineError }, error) : null)
      }

      const featureNames = {
        read: '朗读', conversation: '对话', create: '语音合成',
        dictate: '听写', listen: '语音对话', transcribe: '录音转写', understanding: '原声理解',
      }

      const modelTabs = [
        { id: 'all', label: '全部' }, { id: 'asr', label: '语音识别' },
        { id: 'tts', label: '语音合成' }, { id: 'understanding', label: '原声理解' },
        { id: 'studio', label: '翻唱' },
      ]

      function StudioModels({ rows, compact }) {
        if (!rows) return h('div', { style: styles.muted }, '正在检查翻唱模型…')
        const count = rows.filter(row => row.available).length
        const title = '翻唱模型 · 已配置 ' + count + ' / ' + rows.length
        return h(compact ? 'details' : 'section', { style: styles.settingsCard, 'data-studio-models': true },
          h(compact ? 'summary' : 'strong', { style: styles.summary }, title),
          h('p', { style: styles.fieldHint }, '制作时按需加载。此处检查本机配置与必要文件，不会下载模型或启动推理。'),
          rows.map(row => h('div', { key: row.id, 'data-engine': row.id,
            style: { borderTop: '1px solid ' + LINE, padding: '10px 0', display: 'flex', alignItems: 'center', gap: 8 } },
            h('div', { style: { flex: 1, minWidth: 0 } },
              h('div', { style: { fontSize: 13, fontWeight: 500 } }, row.name),
              h('div', { style: styles.fieldHint }, row.use, row.issue ? ' · ' + row.issue : '')),
            h(StatusBadge, { tone: row.available ? 'ok' : 'idle' }, row.available
              ? row.count ? row.count + ' 个模型' : '已配置' : '未配置'))),
          h('p', { style: styles.fieldHint }, '使用 RealVoice 资料库中的 studio-engine.json 配置翻唱引擎。参考音色保存后可直接用于翻唱。'))
      }

      function ServiceEditor({ target, close, onSaved, profile, onAsrSaved }) {
        const [kind, setKind] = useState(target.kind)
        const [busy, setBusy] = useState(false)
        return h(SettingsCard, { title: target.id ? '编辑本机服务' : '添加本机服务',
          badge: h('button', { type: 'button', style: styles.linkButton, disabled: busy, onClick: close }, '关闭') },
          h(VoiceSelect, { label: '服务用途', value: kind, disabled: busy || !!target.id, onChange: setKind,
            choices: [['asr', '语音识别'], ['local-asr', '自定义转写服务'], ['tts', '语音合成'], ['understanding', '原声理解']] }),
          kind === 'local-asr' ? h(LocalAsrSettings, { profile, onSaved: onAsrSaved, busy, setBusy })
            : h(RegisteredService, { target, kind, onSaved, busy, setBusy }))
      }

      function RegisteredService({ target, kind, onSaved, busy, setBusy }) {
        const [form, setForm] = useState(null)
        const [error, setError] = useState('')
        const editing = Boolean(target.id)
        useEffect(() => {
          const controller = new AbortController()
          const { signal } = controller
          request('/voice/registry', { signal }).then(({ items, revision }) => {
            if (signal.aborted) return
            const row = items.find(item => item.id === target.id)
            if (editing && !row) throw new Error('登记已变更，请关闭后重新检测。')
            setForm({ revision, id: row?.id.slice(5) || '', name: row?.name || '',
              model: row?.model || '', port: row?.port || '', voices: row?.voices?.join(', ') || '' })
          }).catch(err => { if (!signal.aborted) setError(err.message) })
          return () => controller.abort()
        }, [target, editing])
        async function save(action) {
          if (!form || busy) return
          if (action === 'remove' && !window.confirm('移除「' + form.name + '」的登记？已有作品和服务文件将保留。')) return
          setError('')
          setBusy(true)
          const id = 'user-' + form.id.trim()
          const item = { runtime: 'http', name: form.name.trim(), kind, model: form.model.trim(), port: Number(form.port),
            ...(kind === 'tts' ? { voices: form.voices.split(/[,，]/).map(x => x.trim()).filter(Boolean) } : {}) }
          try {
            await request('/voice/registry', jsonPost({ action, id, item, revision: form.revision }))
            onSaved(kind)
          } catch (err) { setError(err.message) }
          finally { setBusy(false) }
        }
        function field(key, label, placeholder) {
          return h('label', { style: { ...styles.field, minWidth: 0 } },
            h('span', { style: styles.fieldLabel }, label),
            h('input', { style: { ...styles.input, width: '100%', boxSizing: 'border-box' }, value: form[key],
              'aria-label': label, disabled: busy || (key === 'id' && editing), placeholder, autoComplete: 'off',
              onChange: e => setForm({ ...form, [key]: e.target.value }) }))
        }
        const paths = { asr: 'audio/transcriptions', tts: 'audio/speech', understanding: 'chat/completions' }
        return h(React.Fragment, null,
          form ? h(React.Fragment, null,
            h('p', { style: styles.fieldHint }, '仅连接 127.0.0.1 的 /v1/' + paths[kind] + '。请自行启动兼容服务。'),
            h('div', { style: voiceGrid },
              field('name', '显示名称', '例如 本机中文模型'), field('id', '登记 ID · 自动加 user- 前缀', '小写字母、数字、短横线或下划线'),
              field('port', '服务端口', '8000'), field('model', '服务模型 ID', '与服务的模型名一致')),
            kind === 'tts' ? field('voices', '音色 ID', '多个音色用逗号分隔') : null,
            h('div', { style: styles.buttonRow },
              h('button', { type: 'button', disabled: busy, style: styles.primaryButton,
                onClick: () => save(editing ? 'edit' : 'add') }, busy ? '保存中…' : '保存登记'),
              editing ? h('button', { type: 'button', disabled: busy, style: styles.linkButton, onClick: () => save('remove') }, '移除登记') : null))
            : error ? null : h('div', { style: styles.muted }, '正在读取…'),
          error ? h('div', { role: 'alert', style: styles.inlineError }, error) : null)
      }

      function Retention({ row, minutes, disabled, save }) {
        const presets = [1, 5, 10, 15, 30, 60, 120]
        const [custom, setCustom] = useState(false)
        const [draft, setDraft] = useState(String(minutes || 10))
        if (minutes && !presets.includes(minutes)) presets.push(minutes)
        const label = '空闲释放 · ' + row.name
        return h('div', { style: { ...styles.buttonRow, flexWrap: 'wrap', marginTop: 6 } },
          h('span', { style: styles.fieldHint }, '空闲释放'),
          h('select', { style: { ...styles.select, width: 'auto', minWidth: 0 }, 'aria-label': label,
            title: '首次使用或预热后生效。正在使用的模型不会被回收。', disabled,
            value: custom ? 'custom' : String(minutes),
            onChange: e => {
              const value = e.target.value
              setCustom(value === 'custom')
              if (value !== 'custom') void save(row.id, Number(value))
            },
          }, presets.map(n => h('option', { key: n, value: String(n) }, n + ' 分钟' + (n === 10 ? '（默认）' : ''))),
          h('option', { value: '0' }, '加载后常驻'), h('option', { value: 'custom' }, '自定义…')),
          custom ? h('form', { style: { ...styles.buttonRow, flexWrap: 'wrap' }, onSubmit: async event => {
            event.preventDefault()
            if (await save(row.id, Number(draft))) setCustom(false)
          } },
          h('input', { type: 'number', required: true, min: 1, max: 1440, step: 1, disabled, value: draft,
            style: { ...styles.input, width: 75, minWidth: 0 }, 'aria-label': '空闲分钟数 · ' + row.name,
            onChange: event => setDraft(event.target.value) }),
          h('span', { style: styles.fieldHint }, '分钟'), h('button', { type: 'submit', style: styles.button, disabled }, '保存')) : null)
      }

      function EngineManagement({ registry, target = {}, wide, ttsStatus, ttsBusy, onLoadTts, onSaveTts, onCheckTts,
        asrStatus, onEnginesChanged, onAsrSaved, onLoadAsr, onLoadStorage, storageProps }) {
        const [tab, setTab] = useState(target.tab || 'all')
        // The embedded workbench stays mounted while DSH shows its voice
        // panel. Each navigation can target another tab on this same page.
        useEffect(() => {
          if (target.tab) setTab(target.tab)
        }, [target])
        const [storageOpen, showStorage] = useState(Boolean(target.storage))
        const profile = useGlobalProfile()
        const [service, setService] = useState(target.id === 'local-asr' ? { kind: 'local-asr' } : null)
        const [editing, setEditing] = useState(Boolean(target.edit))
        const [state, setState] = useState(null)
        const [pending, setPending] = useState('')
        const [error, setError] = useState('')
        const [copy, setCopy] = useState(null)
        const [version, refresh] = useState(0)
        const probe = useRef(false)
        const endpoint = '/voice/setup'
        const [modelNotice, setModelNotice] = useState('')
        const scrollPane = useRef(null)
        const editor = useRef(null)
        useEffect(() => {
          const pane = scrollPane.current
          if (!pane) return
          pane.scrollTop = 0
          if (editing && !service && tab === 'tts' && editor.current) {
            pane.scrollTop = editor.current.getBoundingClientRect().top - pane.getBoundingClientRect().top - 10
          }
        }, [tab, editing, service])
        async function manageMemory(release) {
          setPending('memory')
          setModelNotice('')
          setError('')
          try {
            const result = await request('/voice/models', release ? jsonPost({ action: 'release', model: 'idle' }) : undefined)
            const labels = { gemma: 'Gemma', nano: 'Nano', paraformer: 'Paraformer', v5turbo: 'V5 Turbo' }
            const names = ids => ids.map(id => labels[id] || state?.choices?.find(row => row.id === id)?.name || id).join('、')
            const size = value => value == null ? '未知' : (value / 1024).toFixed(1) + ' GiB'
            const { memory, models, released, skipped } = result
            const idle = Object.keys(models).filter(id => models[id] === 'ready')
            const working = Object.keys(models).filter(id => !['cold', 'ready'].includes(models[id]))
            const pressure = { normal: '余量充足', caution: '谨慎加载', low: '优先轻量任务', critical: '暂缓模型任务', unknown: '内存读数不可用' }
            setModelNotice([
              release && (released.length ? '已释放 ' + names(released) : '没有可释放的闲置模型'),
              skipped.length > 0 && '已跳过忙碌模型 ' + names(skipped),
              !release && (idle.length ? '闲置 ' + names(idle) : '没有闲置模型'),
              !release && working.length > 0 && '使用中 ' + names(working),
              '可用内存 ' + size(memory.physicalMiB), memory.commitMiB != null && '提交余量 ' + size(memory.commitMiB),
              memory.reserveMiB != null && '系统预留 ' + memory.reserveMiB + ' MiB', pressure[memory.level],
              memory.waiting > 0 && '等待加载 ' + memory.waiting,
            ].filter(Boolean).join(' · '))
            recheck()
          } catch (err) { setError(err.message) }
          finally { setPending('') }
        }
        const engine = ttsStatus?.engine
        useEffect(() => {
          if (tab === 'all' || tab === 'asr') void onLoadAsr(probe.current)
          probe.current = false
        }, [tab, version, onLoadAsr])
        useEffect(() => { if (tab === 'asr' && storageOpen) onLoadStorage() }, [tab, storageOpen, onLoadStorage])
        useEffect(() => { if (editing && (tab === 'all' || tab === 'tts')) void onLoadTts() }, [editing, tab, onLoadTts])
        useEffect(() => {
          const controller = new AbortController()
          const { signal } = controller
          let timer
          async function load() {
            try {
              const result = await request(endpoint, { signal })
              if (signal.aborted) return
              if (!result?.prompts) throw new Error('请重新加载 RealVoice 模型管理。')
              setState(result)
              if (Object.values(result.phases || {}).some(phase => ['loading', 'busy', 'speaking'].includes(phase))) timer = setTimeout(load, 1800)
            } catch (err) { if (!signal.aborted) setError(err.message) }
          }
          void load()
          return () => { controller.abort(); clearTimeout(timer) }
        }, [endpoint, version])
        function recheck() {
          setCopy(null)
          setError('')
          refresh(n => n + 1)
          onEnginesChanged?.()
        }
        useEffect(() => {
          const invalidate = () => refresh(n => n + 1)
          window.addEventListener('realvoice:change', invalidate)
          return () => window.removeEventListener('realvoice:change', invalidate)
        }, [])
        async function saveRetention(id, minutes) {
          setPending(id)
          setError('')
          try {
            const saved = await request('/voice/models', jsonPost({ action: 'retention', model: id, idleMinutes: minutes }))
            setState(prev => ({ ...prev, idleMinutes: { ...prev.idleMinutes, [id]: saved.idleMinutes } }))
            return true
          } catch (err) { setError(err.message); return false }
          finally { setPending('') }
        }
        async function toggle(id, loaded) {
          setPending(id)
          setError('')
          try {
            await request('/voice/models', jsonPost({ model: id, action: loaded ? 'release' : 'prepare' }))
            recheck()
          } catch (err) { setError(err.message) }
          finally { setPending('') }
        }
        async function copyPrompt(id) {
          const text = state?.prompts?.[id]
          if (!text) return
          try {
            await navigator.clipboard.writeText(text)
            setCopy({ id })
          } catch {
            setCopy({ id, text })
          }
        }
        const audioRows = (state?.choices || []).filter(row => row.kind === 'understanding')
        const hardware = state?.hardware
        const gib = n => n == null ? '未知' : (n / 1024).toFixed(1) + ' GiB'
        function group(kind, title) {
          const rows = kind === 'understanding' ? audioRows.map(row => ({ ...row, extension: true, uses: [kind] })) : registry?.[kind] || []
          const configure = registry?.tts.some(item => item.id === 'configured') ? '编辑合成引擎' : '接入合成引擎'
          const current = [], optional = []
          for (const row of rows) {
            const v5 = row.id === 'v5turbo'
            const extra = state?.choices?.find(item => item.id === row.id)
            const setup = !row.custom && (v5 || row.funasr || row.extension)
            const asr = row.funasr && asrStatus?.engines?.find(item => item.id === row.id)
            const local = row.id === 'local-asr'
            const available = local ? Boolean(profile.settings?.localAsrModel) : v5 ? state?.v5Available : extra?.available ?? asr?.available
            const phase = state?.phases?.[row.id]
            const loaded = phase === 'ready' || (phase == null && (extra?.loaded || asr?.loaded))
            const loading = pending === row.id || ['busy', 'loading', 'speaking'].includes(phase)
            const control = (available || loaded) && (v5 || asr?.managed || extra?.managed)
            const device = v5 ? state?.turbo?.device : extra?.device || asr?.device
            const deviceLabel = device === 'auto' ? '自动选择 GPU / CPU' : device === 'cpu' ? 'CPU' : device === 'cuda' ? 'GPU' : ''
            const label = loading ? '处理中…' : loaded ? '释放模型' : '预热'
            const status = loading ? '使用中' : asr?.unchecked ? '已登记' : available ? loaded ? '已加载' : '可用' : available == null ? '检测中' : row.configured || extra?.configured ? '未就绪' : '未配置'
            const origin = row.remote ? '远程' : '本机'
            const copied = copy?.id === row.id
            const disabled = !state?.prompts?.[row.id]
            const focused = target.tab === kind && target.id === row.id
            const configured = available || loaded || loading || row.configured || extra?.configured || asr?.configured
            const show = focused || configured || (!setup && !local)
            const info = extra ? [row.custom && row.id, extra.framework, extra.description,
              extra.loaded || extra.requiredMiB == null ? '' : '启动需可用内存 ' + gib(extra.requiredMiB),
              extra.requiredVramMiB ? '可用显存 ' + gib(extra.requiredVramMiB) : '', extra.fitReason,
              extra.configured && extra.reason].filter(Boolean).join(' · ') : ''
            const details = h(React.Fragment, null,
              info ? h('div', { style: styles.fieldHint }, info) : null,
              setup ? h('button', {
                type: 'button', disabled, 'aria-label': '复制配置提示词 · ' + row.name,
                style: { ...styles.linkButton, ...(disabled ? styles.disabled : {}) },
                onClick: () => void copyPrompt(row.id),
              }, '复制配置提示词') : null)
            const groupRows = show ? current : optional
            groupRows.push(h('div', { key: row.id, 'data-engine': row.id, 'aria-current': focused ? 'true' : undefined,
              style: { borderTop: '1px solid ' + LINE, padding: '11px 0',
                ...(focused ? { paddingLeft: 10, borderLeft: '3px solid ' + BRAND, background: 'color-mix(in srgb, ' + BRAND + ' 5%, transparent)' } : {}) } },
              h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 } },
                h('div', { style: { flex: '1 1 132px', minWidth: 0 } },
                  h('div', { style: { fontSize: 13, fontWeight: 500 } }, row.name,
                    extra?.recommended ? h('span', { style: { ...styles.chip, color: SUCCESS, background: SUCCESS_BG, marginLeft: 6 } }, '硬件推荐') : null),
                  h('div', { style: styles.fieldHint }, (row.supportedUses || row.uses).map(use => featureNames[use]).join(' · '),
                    deviceLabel ? ' · ' + deviceLabel : ''),
                ),
                h(StatusBadge, { tone: setup || local ? available ? 'ok' : 'idle' : row.cloud || row.remote ? 'warn' : 'ok' },
                  local ? (available ? '已配置' : '未配置') : row.custom && !row.managed ? '已登记' : setup || row.managed ? status : origin),
                local ? h('button', { type: 'button', style: styles.linkButton,
                  onClick: () => setService({ kind: 'local-asr' }) }, available ? '编辑服务' : '配置服务') : null,
                row.runtime === 'http' && row.custom ? h('button', { type: 'button', style: styles.linkButton,
                  'aria-label': '编辑登记 · ' + row.name, onClick: () => setService({ kind, id: row.id }) }, '编辑登记') : null,
                control ? h('button', {
                  type: 'button', style: styles.button, disabled: !!pending || loading,
                  'aria-label': label + ' · ' + row.name, onClick: () => void toggle(row.id, loaded),
                }, label) : null,
              ),
              control && Number.isInteger(state?.idleMinutes?.[row.id]) ? h(Retention, {
                row, minutes: state.idleMinutes[row.id], disabled: !!pending, save: saveRetention,
              }) : null,
              (setup || info) && show && !focused && available ? h('details', null,
                h('summary', { style: styles.summary }, '配置详情'), details) : details,
              copied && !copy.text ? h('div', { role: 'status', style: { ...styles.fieldHint, marginTop: 6 } },
                row.name + ' 提示词已复制，请粘贴给能操作本机的 AI。') : null,
              copied && copy.text ? h('div', { style: { marginTop: 6 } },
                h('div', { role: 'status', style: styles.fieldHint }, '无法访问剪贴板，请选中下方提示词手动复制。'),
                h('textarea', { 'aria-label': row.name + ' 配置提示词', rows: 6, readOnly: true, autoFocus: true,
                  value: copy.text, style: styles.ttsTextarea, onFocus: event => event.target.select() })) : null,
            ))
          }
          return h(SettingsCard, { title, badge: kind === 'tts' ? h('button', {
            type: 'button', style: styles.linkButton, disabled: !!ttsBusy, onClick: () => {
              if (!editing) setTab('tts')
              setEditing(!editing)
            },
            'aria-expanded': editing,
          }, editing ? '收起配置' : configure) : null },
            !registry ? h('div', { style: styles.muted }, '正在读取引擎…') : null,
            current,
            optional.length ? h('details', { style: styles.details },
              h('summary', { style: styles.summary }, '更多' + (kind === 'asr' ? '识别模型' : kind === 'tts' ? '合成模型' : title) + ' · ' + optional.length),
              h('div', { style: styles.fieldHint }, '复制配置提示词，交给能操作本机的 AI。配置后点击「重新检测」。'),
              optional) : null)
        }
        const all = tab === 'all'
        return h(React.Fragment, null,
          h(PageTabs, { label: '模型管理', items: modelTabs, active: tab, onChange: id => { setTab(id); setService(null) } }),
          h('div', { style: styles.settingsBody, role: 'tabpanel', 'aria-label': modelTabs.find(item => item.id === tab).label + '模型',
            ref: scrollPane },
            h('div', { style: { ...styles.buttonRow, margin: '2px 0 12px' } },
              h('span', { style: styles.spacer }),
              tab !== 'studio' ? h('button', { type: 'button', style: styles.button, onClick: () => setService({ kind: all ? 'asr' : tab }) }, '添加本机服务') : null,
              h('button', { type: 'button', style: styles.button, onClick: () => { probe.current = tab === 'asr'; recheck() } }, '重新检测')),
            service ? h(ServiceEditor, { key: service.id || service.kind, target: service, profile, onAsrSaved,
              close: () => setService(null),
              onSaved: kind => { setService(null); setTab(kind); recheck() } }) : null,
            tab === 'asr' ? h('div', { style: { marginBottom: 10 } },
              h('button', { type: 'button', style: styles.linkButton, 'aria-expanded': storageOpen,
                onClick: () => showStorage(!storageOpen) }, storageOpen ? '收起模型目录' : '管理 FunASR 模型目录'),
              storageOpen ? h(ModelStorageSettings, { ...storageProps, asrStatus }) : null) : null,
            error ? h('div', { role: 'alert', style: styles.inlineError }, error) : null,
            state?.warnings?.length ? h('div', { role: 'alert', style: styles.inlineError },
              '请检查模型配置文件。' + state.warnings.join('、')) : null,
            all ? h('details', { style: { ...styles.settingsCard, padding: '7px 14px' } },
              h('summary', { style: styles.summary }, '本机模型与内存',
                hardware ? ' · 可用 ' + gib(hardware.availableMiB) : ''),
              hardware ? h('div', { style: { ...styles.fieldLabel, marginBottom: 6 } },
                [hardware.platform + ' · ' + hardware.arch, hardware.threads + ' 线程', '可用内存 ' + gib(hardware.availableMiB),
                  '系统预留 ' + gib(hardware.reserveMiB), '可用显存 ' + gib(hardware.vramMiB)].join(' · ')) : null,
              h('div', { style: styles.fieldHint }, '按当前可用资源估算扩展模型的适配性，优先已配置的模型。推荐不会自动切换、下载或加载模型。模型首次使用或预热时加载，空闲时间按每个模型最后一次使用结束计算。常驻模型也可手动释放。'),
              h('div', { style: { ...styles.buttonRow, flexWrap: 'wrap', marginTop: 8 } },
                h('button', { type: 'button', style: styles.button, disabled: !!pending, onClick: () => manageMemory(false) }, '查看内存与模型'),
                h('button', { type: 'button', style: styles.button, disabled: !!pending, onClick: () => manageMemory(true) }, '释放闲置模型')),
              modelNotice ? h('div', { role: 'status', style: { ...styles.fieldHint, marginTop: 8 } }, modelNotice) : null) : null,
            all || tab === 'studio' ? h(StudioModels, { rows: state?.studio, compact: all }) : null,
            h('div', { style: all && wide ? twoColumns : undefined },
              all || tab === 'asr' ? group('asr', '语音识别') : null,
              all || tab === 'tts' ? group('tts', '语音合成') : null,
            ),
            editing ? h('div', { ref: editor, hidden: !all && tab !== 'tts' },
              h(TtsEngineSettings, {
                key: JSON.stringify(engine?.values || null), engine, busy: ttsBusy, onSave: onSaveTts, onCheck: onCheckTts,
              })) : null,
            all || tab === 'understanding' ? h(UnderstandingSettings, { version, models: audioRows, gemmaMinutes: state?.idleMinutes?.gemma, saveRetention }) : null,
            (all || tab === 'understanding') && audioRows.length ? group('understanding', '原声模型') : null,
          ),
        )
      }

      return { EngineManagement }
    }
  },
})
