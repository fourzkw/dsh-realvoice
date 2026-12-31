window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.settings.js',
  factory() {
    return { create }

    function create({
      React, h, VERSION, MAX_SIZE_LABEL, MAX_DURATION_LABEL, styles, PageTabs,
      SettingsCard, aboutRow,
    }) {
      const { useState } = React

      const SETTINGS_TABS = [
        { id: 'storage', label: '存储与目录' },
        { id: 'privacy', label: '数据与隐私' },
        { id: 'about', label: '关于' },
      ]

      function DataDirectorySettings({ settings }) {
        return h(SettingsCard, {
          title: '共享资料库',
          description: '所有连接到这份资料库的客户端共用素材、音色和任务。可以通过 REALVOICE_HOME 指定位置。',
        }, settings?.unavailable ? h('p', { role: 'alert', style: styles.inlineError }, settings.message)
          : h('div', { style: styles.pathBox }, h('span', { style: styles.pathText }, settings?.effective?.path || '正在读取…')))
      }

      function PrivacySettings() {
        return h(React.Fragment, null,
          h(SettingsCard, { title: '共享范围',
            description: '接入这份资料库的 Agent 可以查询素材、录音、合成历史和转写。DSH 的会话和附件保留在宿主，只有手动复制的音频会进入共享库。',
          }),
          h(SettingsCard, { title: '音色使用',
            description: '保存的样本可直接用于兼容的朗读和翻唱引擎。连接本库的 Agent 也能使用。停用版本不会删除已导出的文件。',
          }),
          h(SettingsCard, { title: '外部服务',
            description: 'MCP 使用本机引擎。选择远程服务或 DSH 云端语音后，服务会收到相应音频或文字，可能产生费用。',
          }),
        )
      }

      function SettingsPane({ settings, initialTab, onModelStorage }) {
        const [tab, setTab] = useState(SETTINGS_TABS.some(item => item.id === initialTab) ? initialTab : 'storage')
        const content = tab === 'privacy'
          ? h(PrivacySettings)
          : tab === 'about'
            ? h(SettingsCard, { title: '关于' },
                aboutRow('版本', VERSION),
                aboutRow('工作台资料库', settings?.effective?.path || '…'),
                aboutRow('导入上限', `${MAX_SIZE_LABEL} · ${MAX_DURATION_LABEL} · 16 kHz 单声道`),
                h('p', { style: styles.hint },
                  '本机运行。连接本资料库的 Agent 使用同一个 RealVoice 服务。',
                ),
              )
            : h('div', null,
                h(DataDirectorySettings, { settings }),
                h('button', { type: 'button', style: styles.linkButton, onClick: onModelStorage }, '前往模型管理调整模型目录'),
              )

        return h(React.Fragment, null,
          h(PageTabs, { label: '设置', items: SETTINGS_TABS, active: tab, onChange: setTab }),
          h('div', { key: tab, style: styles.settingsBody, role: 'tabpanel', 'aria-label': SETTINGS_TABS.find(item => item.id === tab).label },
            content,
          ),
        )
      }

      return { SettingsPane }
    }
  },
})
