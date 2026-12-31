window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.recordings.js',
  factory() {
    return { create }

    function create({
      h, MAX_SIZE_LABEL, MAX_DURATION_LABEL, INK, LINE, BRAND, DANGER, SUCCESS, styles,
      iconRefresh, voiceIcon, formatClock, formatDate,
    }) {
      function RecordingsPage(props) {
        const {
          recordings, loaded, rootInfo, busy, onImport, onOpen, onDelete, onRefresh,
        } = props
        const empty = recordings.length === 0
        return h('div', { style: styles.home },
          h('div', { style: styles.homeToolbar },
            h('span', { style: styles.sectionLabel }, `录音 · ${recordings.length}`),
            h('span', { style: styles.spacer }),
            h('button', { type: 'button', style: styles.iconButton, title: '刷新列表', onClick: onRefresh }, iconRefresh),
          ),
          h('div', { style: empty ? styles.homeEmpty : styles.homeList },
            empty
              ? h(RecordingImport, { loaded, busy, onImport })
              : recordings.map(recording => h('div', { key: recording.id, style: styles.homeRow },
                  h('button', {
                    type: 'button', title: recording.title, onClick: () => onOpen(recording),
                    style: { ...styles.heading, flex: 1, cursor: 'pointer', textAlign: 'left', padding: '6px 0',
                      background: 'transparent', color: INK, border: 'none' },
                  },
                    h('span', { style: { ...styles.listDot, background: statusColorOf(recording) } }),
                    h('span', { style: styles.listMain },
                      h('span', { style: styles.homeRowTitle }, recording.title),
                      h('span', { style: styles.listMeta },
                        [formatClock(recording.durationMs / 1000), formatDate(recording.createdAt), transcribeShort(recording)].filter(Boolean).join(' · '),
                      ),
                    ),
                  ),
                  h('button', { type: 'button', style: styles.button, 'aria-label': '分析 · ' + recording.title,
                    onClick: () => onOpen(recording, 'analysis') }, '分析'),
                  h('button', { type: 'button', style: styles.listDelete, title: '删除这条录音', 'aria-label': '删除录音 · ' + recording.title,
                    onClick: () => onDelete(recording) }, '×'),
                )),
          ),
          rootInfo?.path
            ? h('details', { style: styles.homeSection },
                  h('summary', { style: styles.summary }, '录音存储位置'),
                  h('div', { style: styles.pathText }, rootInfo.path))
            : null,
        )
      }

      function RecordingImport({ loaded, busy, onImport }) {
        if (!loaded) return h('div', { style: { ...styles.muted, margin: 'auto' }, role: 'status' }, '正在读取录音…')
        return h('button', {
          type: 'button', className: 'rv-upload', disabled: busy, onClick: onImport,
          style: { width: '100%', maxWidth: 560, margin: 'auto', flex: 'none' },
        },
          voiceIcon('wave', 36),
          h('strong', null, busy ? '正在导入录音…' : '拖入录音，或点击选择文件'),
          h('span', null, 'WAV、MP3、M4A、AAC、OGG、FLAC', h('br'),
            h('span', { style: { whiteSpace: 'nowrap' } }, `最大 ${MAX_SIZE_LABEL} · 最长 ${MAX_DURATION_LABEL}`)),
        )
      }

      function transcribeShort(recording) {
        const status = recording?.transcription?.status || 'none'
        if (status === 'done') return '已转写'
        if (status === 'running') return '转写中'
        if (status === 'failed') return '转写失败'
        if (status === 'cancelled') return '已取消'
        if (status === 'interrupted') return '已中断'
        return ''
      }

      function statusColorOf(recording) {
        const status = recording?.transcription?.status || 'none'
        if (status === 'done') return SUCCESS
        if (status === 'running') return BRAND
        if (status === 'failed') return DANGER
        return LINE
      }

      return { RecordingsPage }
    }
  },
})
