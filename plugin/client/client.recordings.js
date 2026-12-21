window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.recordings.js',
  factory() {
    return { create }

    function create({
      h, MAX_SIZE_LABEL, MAX_DURATION_LABEL, INK, MUTED, LINE, BRAND, DANGER, SUCCESS, styles,
      iconRefresh, formatClock, formatBytes, formatDate,
    }) {
      function RecordingsPage(props) {
        const {
          recordings, loaded, rootInfo, sessionAudio, attachingId, busy,
          onOpen, onDelete, onRefresh, onImport, onImportAttachment,
        } = props
        return h('div', { style: styles.home },
          h('div', { style: styles.homeToolbar },
            h('span', { style: styles.sectionLabel }, `录音 · ${recordings.length}`),
            h('span', { style: styles.spacer }),
            h('button', { type: 'button', style: styles.iconButton, title: '刷新列表', onClick: onRefresh }, iconRefresh),
          ),
          h('div', { style: styles.homeList },
            recordings.length === 0
              ? h('div', { style: styles.homeEmpty },
                  h('div', { style: styles.emptyIcon }, '🎙'),
                  h('div', { style: styles.emptyTitle }, loaded ? '还没有录音' : '正在读取…'),
                  h('div', { style: styles.emptyText },
                    `点击右上角「导入录音」，或把音频文件拖到这个面板里。支持 WAV、MP3、M4A、AAC、OGG、FLAC，单个文件不超过 ${MAX_SIZE_LABEL}、时长不超过 ${MAX_DURATION_LABEL}。`,
                  ),
                  h('div', { style: { marginTop: 12 } },
                    h('button', { type: 'button', style: { ...styles.primaryButton, ...(busy ? styles.disabled : {}) }, disabled: busy, onClick: onImport }, '导入录音'),
                  ),
                )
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
                  h('button', { type: 'button', style: styles.listDelete, title: '删除这条录音',
                    onClick: () => onDelete(recording) }, '×'),
                )),
          ),
          sessionAudio.length > 0
            ? h('div', { style: styles.homeSection },
                h('div', { style: { fontSize: 11, color: MUTED, marginBottom: 2 } }, `会话附件 · ${sessionAudio.length}`),
                sessionAudio.map((item) => {
                  const existing = recordings.find((recording) => recording.id === item.recordingId)
                  return h('div', { key: item.attachmentId, style: { display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 } },
                    h('span', { title: item.name, style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 11 } }, item.name),
                    h('span', { style: { fontSize: 10, color: MUTED } }, item.bytes ? formatBytes(item.bytes) : ''),
                    h('button', {
                      type: 'button', style: { ...styles.button, ...(!existing && busy ? styles.disabled : {}) },
                      disabled: !existing && busy,
                      onClick: () => (existing ? onOpen(existing) : onImportAttachment(item)),
                    }, existing ? '打开' : (attachingId === item.attachmentId ? '导入中…' : '导入')),
                  )
                }),
              )
            : null,
          rootInfo?.path
            ? h('div', { style: styles.homeSection }, h('div', { style: styles.hint }, `录音保存在：${rootInfo.path}`))
            : null,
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
