window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.settings.js',
  factory() {
    return { create }

    function create({
      React, h, VERSION, MAX_SIZE_LABEL, MAX_DURATION_LABEL, LINE, styles, PageTabs, cloudTransfers,
      SettingsCard, StatusBadge, useGlobalProfile, aboutRow,
    }) {
      const { useState } = React

      const SETTINGS_TABS = [
        { id: 'storage', label: '存储与目录' },
        { id: 'privacy', label: '隐私与授权' },
        { id: 'about', label: '关于' },
      ]

      function DataDirectorySettings(props) {
        const {
          settings, busy, pathEditing, pathDraft, setPathDraft, setPathEditing,
          onPick, onSave, onReset,
        } = props
        const effective = settings?.effective || null
        const canPick = settings?.picker === 'native'
        const disabled = Boolean(busy)

        if (settings?.unavailable) {
          return h(SettingsCard, {
            title: '数据目录',
            description: '当前运行的 DSH 还没有加载新版插件的目录接口。完全退出并重新启动 DSH Desktop 后，这里可以选择固定目录；在此之前，录音仍保存在默认位置。',
          })
        }

        return h('div', null,
          h(SettingsCard, {
            title: '工作台资料库',
            description: '所有会话共用此目录。切换目录后，原有录音、转写和合成历史会留在原处。',
            badge: h(StatusBadge, { tone: effective?.custom ? 'ok' : 'idle' }, sourceLabelOf(effective?.source)),
          },
            h('div', { style: styles.pathBox },
              h('span', { style: styles.pathText }, effective?.path || '正在读取…'),
            ),
            h('div', { style: styles.buttonRow },
              canPick
                ? h('button', {
                    type: 'button', style: { ...styles.button, ...(disabled ? styles.disabled : {}) },
                    disabled, onClick: onPick,
                  }, busy === 'pick' ? '等待选择…' : '选择目录…')
                : null,
              h('button', {
                type: 'button', style: styles.button, disabled,
                onClick: () => setPathEditing(!pathEditing),
              }, pathEditing ? '取消输入' : '输入路径'),
              h('button', {
                type: 'button', style: { ...styles.ghostButton, ...(disabled || !effective?.custom ? styles.disabled : {}) },
                disabled: disabled || !effective?.custom, onClick: onReset,
              }, busy === 'save' ? '保存中…' : '恢复默认'),
            ),
            pathEditing
              ? h('div', { style: styles.inputRow },
                  h('input', {
                    style: styles.input, value: pathDraft, placeholder: '例如 D:\\录音归档',
                    onChange: (event) => setPathDraft(event.target.value),
                    onKeyDown: (event) => { if (event.key === 'Enter') onSave(pathDraft) },
                  }),
                  h('button', {
                    type: 'button', style: { ...styles.primaryButton, ...(disabled ? styles.disabled : {}) },
                    disabled, onClick: () => onSave(pathDraft),
                  }, '保存'),
                )
              : null,
            !canPick && settings
              ? h('p', { style: styles.hint }, '当前环境没有可用的系统目录选择框，请手动输入路径。')
              : null,
          ),
        )
      }

      function PrivacySettings() {
        const { voice, settings, error, setError } = useGlobalProfile()
        const [busy, setBusy] = useState('')
        async function revoke(flag) {
          setBusy(flag)
          setError('')
          try { await voice.profile({ revision: settings.revision, [flag]: false }) }
          catch (err) { setError(err.message); await voice.profile().catch(() => {}) }
          finally { setBusy('') }
        }
        return h(React.Fragment, null,
          h(SettingsCard, {
            title: 'DeepSeek 云端语音',
            description: '语音对话、工作台和会话工具共用发送确认。首次发送时询问，撤回会取消相关云端任务。DSH 原生按钮沿用宿主设置。',
          },
            error ? h('div', { style: styles.inlineError, role: 'alert' }, error) : null,
            !settings ? error ? null : h('div', { style: styles.muted }, '正在读取授权状态…')
              : Object.values(cloudTransfers).map(({ flag, tab, content, purpose }) =>
                h('div', { key: flag, style: { ...styles.buttonRow, flexWrap: 'wrap', paddingTop: 10, borderTop: '1px solid ' + LINE } },
                  h('div', { style: { flex: '1 1 145px' } },
                    h('strong', null, tab),
                    h('div', { style: styles.fieldHint }, purpose),
                  ),
                  h(StatusBadge, { tone: settings[flag] ? 'ok' : 'idle' }, settings[flag] ? '已确认' : '未确认'),
                  settings[flag] ? h('button', { type: 'button', style: styles.button, disabled: !!busy, onClick: () => revoke(flag) },
                    busy === flag ? '撤回中…' : '撤回' + content + '发送确认') : null,
                )),
          ),
          h(SettingsCard, { title: '资料与自定义服务',
            description: '聊天附件只能从来源会话导入。导入后，录音和转写可在共享资料库中访问。自定义远程引擎会收到相应的音频或文字，请仅使用可信服务。',
          }),
        )
      }

      function SettingsPane(props) {
        const {
          settings, busy, initialTab, pathEditing, pathDraft, setPathDraft, setPathEditing,
          onPick, onSave, onReset,
          onModelStorage,
        } = props
        const [tab, setTab] = useState(SETTINGS_TABS.some(item => item.id === initialTab) ? initialTab : 'storage')
        const content = tab === 'privacy'
          ? h(PrivacySettings)
          : tab === 'about'
            ? h(SettingsCard, { title: '关于' },
                aboutRow('版本', VERSION),
                aboutRow('工作台资料库', settings?.effective?.path || '…'),
                aboutRow('默认位置', settings?.defaultPath || '…'),
                aboutRow('导入上限', `${MAX_SIZE_LABEL} · ${MAX_DURATION_LABEL} · 16 kHz 单声道`),
                h('p', { style: styles.hint },
                  '转写默认使用本地 SenseVoice，合成默认使用 GPT-SoVITS V5 Turbo。',
                ),
              )
            : h('div', null,
                h(DataDirectorySettings, {
                  settings, busy, pathEditing, pathDraft, setPathDraft, setPathEditing,
                  onPick, onSave, onReset,
                }),
                h('button', { type: 'button', style: styles.linkButton, onClick: onModelStorage }, '前往模型管理调整模型目录'),
              )

        return h(React.Fragment, null,
          h(PageTabs, { label: '设置', items: SETTINGS_TABS, active: tab, onChange: setTab }),
          h('div', { key: tab, style: styles.settingsBody, role: 'tabpanel', 'aria-label': SETTINGS_TABS.find(item => item.id === tab).label },
            content,
          ),
        )
      }

      function sourceLabelOf(source) {
        if (source === 'custom') return '自定义目录'
        if (source === 'default') return '默认位置'
        return '读取中'
      }

      return { SettingsPane }
    }
  },
})
