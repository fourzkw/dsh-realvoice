window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.review.js',
  factory() {
    return { create }

    function create({
      React, h, API, SPEEDS, LANGUAGES, LINE, styles, iconRefresh, PageTabs, forUse, VoiceToggle,
      ListeningResults, request, progressBar, statusLabel, displayText, formatDuration, formatClock,
      formatBytes, voicePath, jsonPost,
    }) {
      const { useCallback, useEffect, useState, useMemo, useRef } = React

      // ---------------------------------------------------------------------
      // Transcript

      const reviewTabs = [
        { id: 'transcript', label: '转写与校对' },
        { id: 'analysis', label: '原声分析与检索' },
        { id: 'level', label: '音量与停顿' },
      ]

      function ReviewPane(props) {
        const { review, onReview, recordingId, sessionId, transcript, seekTo, activeMs, durationMs } = props
        const tab = review.tab || 'transcript'
        // Open analysis on demand, then keep results and in-flight requests while
        // the user checks a timestamp against the transcript of this recording.
        const [openedAnalysis, setOpenedAnalysis] = useState(tab === 'analysis')
        function select(id) {
          if (id === 'analysis') setOpenedAnalysis(true)
          onReview({ tab: id })
        }
        return h(React.Fragment, null,
          h(PageTabs, { label: '录音详情', items: reviewTabs, active: tab, onChange: select }),
          h('div', { style: styles.pane, role: 'tabpanel', 'aria-label': '转写与校对', hidden: tab !== 'transcript' },
            h(TranscriptPane, props)),
          openedAnalysis ? h('div', { style: styles.pane, role: 'tabpanel', 'aria-label': '原声分析与检索', hidden: tab !== 'analysis' },
            h(RecordingAnalysis, {
              key: [transcript?.revision, transcript?.textRevision].join(':'),
              recordingId, sessionId, activeMs, durationMs, seekTo, configure: props.onConfigureAnalysis, review, onReview,
            })) : null,
          tab === 'level' ? h('div', { style: styles.pane, role: 'tabpanel', 'aria-label': '音量与停顿' },
            h(AudioInsights, { recordingId, revision: transcript?.textRevision, seekTo })) : null,
        )
      }

      function AudioInsights({ recordingId, revision, seekTo }) {
        const [report, setReport] = useState(null)
        const [error, setError] = useState('')
        useEffect(() => {
          if (!recordingId) return
          const abort = new AbortController()
          setReport(null)
          setError('')
          request('/voice/analysis?id=' + encodeURIComponent(recordingId), { signal: abort.signal })
            .then(body => { if (!abort.signal.aborted) setReport(body) })
            .catch(err => { if (!abort.signal.aborted) setError(err.message) })
          return () => abort.abort()
        }, [recordingId, revision])
        const db = x => x == null ? '静音' : x + ' dBFS'
        const jump = (ms, label) => h('button', {
          key: ms + label, type: 'button', style: styles.button, onClick: () => seekTo(ms),
        }, label)
        return h('div', { style: { padding: '6px 2px', borderBottom: `1px solid ${LINE}` } },
          !report ? h('span', { style: error ? styles.inlineError : styles.muted }, error || '本机分析中…')
            : h('div', { style: { fontSize: 11, lineHeight: 1.9 } },
                h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '1px 12px' } }, [
                  '平均 ' + db(report.rmsDb), '峰值 ' + db(report.peakDb),
                  '低电平 ' + report.quietPercent + '%', '近满幅 ' + report.nearClipPercent + '%',
                  report.charactersPerMinute != null ? '约 ' + report.charactersPerMinute + ' 字/分' : '',
                ].filter(Boolean).map(label => h('span', { key: label, style: { whiteSpace: 'nowrap' } }, label))),
                h('div', { style: styles.fieldHint }, '以 ' + report.floorDb + ' dBFS 为界，有 ' + report.pauseCount + ' 段低电平持续至少 0.7 秒。点击可从稍早处回听。'),
                h('div', { style: styles.buttonRow },
                  report.peakDb != null ? jump(Math.max(0, report.peakAtMs - 500), '峰值 ' + formatClock(report.peakAtMs / 1000)) : null,
                  report.pauses.map(p => jump(Math.max(0, p.startMs - 450), formatClock(p.startMs / 1000) + ' · 停 ' + (p.durationMs / 1000).toFixed(1) + ' 秒')),
                ),
                report.nearClipPercent > 0.2 || report.quietPercent > 85
                  ? h('div', { style: styles.noticeCard }, report.quietPercent > 85 ? '录音里有较长的低电平段，请先核对有效内容。' : '较多样本接近满幅，建议回听峰值附近是否失真。')
                  : null,
              ),
        )
      }

      function RecordingMemory({ recordingId, path, available, query, stamp, cue, startMs, endMs }) {
        const [state, setState] = useState(null)
        const [options, setOptions] = useState({ ...available, stems: false })
        const [op, setOp] = useState('')
        const [error, setError] = useState('')
        const [kind, setKind] = useState('')
        const [page, setPage] = useState(null)
        const [sample, setSample] = useState('1')
        const [confirm, setConfirm] = useState('')
        const pending = useRef(null)
        const running = state?.status === 'running'
        const indexed = !!state?.completed
        const row = { ...styles.buttonRow, flexWrap: 'wrap', alignItems: 'center', marginTop: 5 }
        const hint = text => h('div', { style: styles.fieldHint }, text)
        const btn = (label, fn, disabled = false) => h('button', { type: 'button', style: styles.button,
          disabled: !!op || disabled, onClick: fn }, label)
        const names = { sound: '原声向量', clap: '声音描述', events: '事件分类', speakers: '匿名说话人',
          music: '节拍与变化', stems: '人声遮蔽（较慢）' }
        const phases = { empty: '尚未扫描', running: '扫描中', paused: '已暂停', interrupted: '已中断',
          cancelled: '已停止', done: '已完成', failed: '扫描失败' }
        const kinds = { '': '全部事件', tone: '稳定音调', burst: '短响', quiet: '低电平', tag: '声音分类', speaker: '说话人',
          overlap: '重叠讲话', music: '音乐区间', tempo: '节拍', change: '音乐变化', mask: '人声遮蔽' }
        async function send(operation, extra = {}) {
          pending.current?.abort()
          const controller = pending.current = new AbortController()
          setError('')
          setConfirm('')
          setOp(operation)
          try {
            const body = await request(path, jsonPost({ recordingId, action: 'archive', operation, ...extra }, controller.signal))
            if (controller.signal.aborted) return
            if (body.status) setState(body)
            if (operation === 'timeline' || extra.action) setPage(body)
            else if (['scan', 'clear'].includes(operation)) setPage(null)
            if (operation === 'progress' && body.options) setOptions(body.options)
          } catch (e) { if (!controller.signal.aborted) setError(e.message) }
          finally { if (!controller.signal.aborted) setOp('') }
        }
        useEffect(() => {
          send('progress')
          return () => pending.current?.abort()
        }, [recordingId, path])
        useEffect(() => {
          if (!running || op || error) return
          const timer = setTimeout(() => send('progress'), 2500)
          return () => clearTimeout(timer)
        }, [running, op, state, error])
        const list = (filter = kind, cursor = 0) => send('timeline', { kind: filter, cursor })
        const search = method => send(method, { action: 'search', query, method, ...(method === 'sound' ?
          { startMs, endMs: Math.min(endMs, startMs + Math.round(Number(sample) * 1000)) } : {}) })
        function result(r) {
          return h('div', { key: r.id ?? r.startMs },
            cue(r.startMs, stamp(r.startMs) + ' – ' + stamp(r.endMs) + '  ' + r.text, 'row'),
            r.beats?.length ? h('div', { style: row }, r.beats.map(t => cue(t, stamp(t), t))) : null,
            r.bandsDb ? hint('人声 ' + r.voiceDb + ' dBFS · 伴奏 ' + r.bedDb + ' dBFS · 频带差 ' +
              r.bandsDb.map(v => v ?? '—').join(' / ') + ' dB') : null)
        }
        const controls = Object.keys(names).filter(k => available[k])
        return h('section', { style: { marginTop: 8, borderTop: '1px solid ' + LINE, paddingTop: 8 } },
          h('strong', { style: { fontSize: 13 } }, '整段扫描与原声检索'),
          hint('每段 30 秒，重叠 3 秒。事件与向量保存在本机，关闭面板后继续扫描。'),
          state ? hint(phases[state.status] + (state.total ? ' · ' + state.completed + ' / ' + state.total +
            ' 段 · 已覆盖 ' + stamp(state.coveredMs) + ' · ' + state.eventCount + ' 个事件' : '')) : null,
          state?.total ? h('progress', { style: { width: '100%', height: 5 }, value: state.coveredMs, max: state.durationMs,
            'aria-label': '扫描进度' }) : null,
          !running && state ? h('details', { open: state.status === 'empty' || undefined },
            h('summary', { style: styles.fieldHint }, '扫描选项 · 修改后需重新扫描'),
            h('div', { style: row }, controls.map(k => h('label', { key: k, style: styles.fieldHint },
              h('input', { type: 'checkbox', checked: !!options[k], disabled: !!op,
                onChange: e => setOptions({ ...options, [k]: e.target.checked }) }), names[k]))),
            controls.length < 6 ? hint('未配置 ' + Object.keys(names).filter(k => !available[k]).map(k => names[k]).join('、') +
              '。仍可扫描音调和短响。') : null) : null,
          h('div', { style: row },
            running ? btn('暂停扫描', () => send('pause')) : null,
            running ? btn('停止扫描', () => send('cancel')) : null,
            ['paused', 'interrupted', 'cancelled', 'failed'].includes(state?.status) ?
              btn('继续扫描', () => send('resume')) : null,
            state?.status === 'empty' ? btn('开始整段扫描', () => send('scan', { options })) : null,
            !running && state && state.status !== 'empty' ? btn('重新扫描', () => setConfirm('scan')) : null,
            !running && state && state.status !== 'empty' ? btn('清除索引', () => setConfirm('clear')) : null,
            btn('刷新进度', () => send('progress'))),
          confirm ? h('div', { style: row }, hint('将删除现有索引，录音和转写保留。'),
            btn(confirm === 'clear' ? '确认清除' : '确认重建', () => send(confirm, { options, rebuild: true })),
            btn('返回', () => setConfirm(''))) : null,
          state?.message ? hint(state.message) : null,
          indexed ? h('div', { style: row },
            h('select', { style: styles.select, value: kind, 'aria-label': '事件类型', disabled: !!op,
              onChange: e => { setKind(e.target.value); list(e.target.value) } },
              Object.entries(kinds).map(([id, label]) => h('option', { key: id, value: id }, label))),
            btn('查看时间轴', () => list()), btn('查事件', () => search('events'), !query.trim())) : null,
          indexed && (state.options.sound || state.options.clap) ? h('div', { style: row },
            state.options.sound ? h('select', { 'aria-label': '原声样本时长', value: sample, style: styles.select,
              onChange: e => setSample(e.target.value) }, [0.5, 1, 2, 5].map(s => h('option', { key: s, value: String(s) }, s + ' 秒'))) : null,
            state.options.sound ? btn('以播放位置搜原声', () => search('sound')) : null,
            state.options.clap ? btn('按描述搜原声', () => search('clap'), !query.trim()) : null) : null,
          indexed && state.options.clap ? hint('在上方输入英文或常见中文声音词，例如「狗叫」「提示音」。相似度仅供回听筛选。') : null,
          available.stems ? h('div', { style: row },
            btn('分轨试听', () => send('preview', { action: 'stems', startMs, endMs: Math.min(endMs, startMs + 30000) }), running),
            hint('从播放位置起，最长 30 秒。')) : null,
          op && op !== 'progress' ? h('div', { role: 'status', style: row },
            hint(op === 'preview' ? '正在分离人声与伴奏…' : '正在处理…'),
            h('button', { type: 'button', style: styles.linkButton,
              onClick: () => { pending.current?.abort(); setOp(''); send('progress') } }, '停止等待')) : null,
          error ? h('div', { role: 'alert', style: styles.inlineError }, error) : null,
          page?.vocals ? h('div', null, hint(stamp(page.startMs) + ' – ' + stamp(page.endMs)),
            [['vocals', '人声'], ['bed', '伴奏']].map(([id, title]) => {
              const src = 'data:audio/wav;base64,' + page[id]
              return h('div', { key: id }, h('a', { style: styles.linkButton, href: src, download: id + '.wav' }, '保存' + title),
                h('audio', { style: { width: '100%', height: 35 }, 'aria-label': title, controls: true, src }))
            })) : null,
          page?.hits ? h('div', { style: { marginTop: 6, maxHeight: 320, overflowY: 'auto' } },
            hint(page.scope + ' 本页 ' + page.hits.length + ' 项。'),
            page.hits.some(r => r.bandsDb) ? hint('100、300、1000、2000、4000、6000 Hz 分隔五个频带。正值表示伴奏较强，— 表示人声不足。风险为估计。') : null,
            page.hits.map(result),
            page.nextCursor != null ? btn('下一页事件', () => send('timeline', { kind: page.kind || '', query: page.query || '', cursor: page.nextCursor })) : null) : null)
      }

      function RecordingAnalysis({ recordingId, sessionId, durationMs, activeMs, seekTo, configure, review, onReview }) {
        const [status, setStatus] = useState(null)
        const [error, setError] = useState('')
        const [busy, setBusy] = useState(false)
        const { query = '', duration = '30', relisten = true } = review
        const [result, setResult] = useState(null)
        const pending = useRef(null)
        const path = voicePath('understanding', sessionId)
        const startMs = Math.max(0, Math.min(Math.round(activeMs || 0), durationMs - 1))
        const endMs = Math.min(durationMs, startMs + Number(duration) * 1000)
        const stamp = ms => formatClock(ms / 1000) + '.' + String(ms % 1000).padStart(3, '0')
        useEffect(() => {
          const controller = new AbortController()
          request(path, { signal: controller.signal }).then(body => {
            if (!controller.signal.aborted) setStatus(body.analysis)
          }).catch(e => { if (!controller.signal.aborted) setError(e.message) })
          return () => { controller.abort(); pending.current?.abort() }
        }, [path])
        function cancel() {
          pending.current?.abort()
          setBusy(false)
        }
        async function run(options) {
          const controller = pending.current = new AbortController()
          setBusy(true)
          setResult(null)
          setError('')
          try {
            const data = await request(path, jsonPost({ recordingId, ...options }, controller.signal))
            if (!controller.signal.aborted) setResult(data)
          } catch (err) { if (!controller.signal.aborted) setError(err.message) }
          finally { if (!controller.signal.aborted) setBusy(false) }
        }
        const view = mode => run({ action: 'view', startMs, endMs, listen: mode === 'listen', scene: mode === 'scene', speakers: mode === 'speakers',
          question: query, relisten: !status.summaryOnly && relisten, revision: status.revision })
        const search = (method, cursor = 0) => run({ action: 'search', method, cursor, query })
        const cue = (ms, title, key) => h('button', { type: 'button', key, onClick: () => seekTo(ms),
          style: { ...styles.linkButton, display: 'block', fontSize: 12, textAlign: 'left', lineHeight: 1.7,
            whiteSpace: 'normal', overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' } }, title)
        const action = (label, click, disabled) => h('button', { type: 'button', style: styles.button, disabled: busy || disabled, onClick: click }, label)
        return h('div', { style: { borderBottom: '1px solid ' + LINE, padding: '6px 2px' } },
          !status && !error ? h('div', { style: styles.muted }, '正在读取分析能力…') : null,
          status ? h('div', { style: { padding: '4px 0 8px' } },
            h('div', { style: { ...styles.buttonRow, alignItems: 'center', flexWrap: 'wrap' } },
              h('span', { style: styles.fieldHint }, '从播放位置 ' + stamp(startMs) + ' 分析'),
              h('select', { 'aria-label': '片段长度', style: styles.select, value: duration, disabled: busy, onChange: e => onReview({ duration: e.target.value }) },
                [5, 15, 30, 60].map(s => h('option', { key: s, value: String(s) }, s + ' 秒'))),
              h('button', { type: 'button', style: styles.linkButton, onClick: configure }, '配置引擎')),
            h('input', { style: { ...styles.input, width: '100%', boxSizing: 'border-box', margin: '6px 0' },
              'aria-label': '分析问题或检索词', maxLength: 240, value: query, disabled: busy,
              placeholder: '提问或查找，例如「哪里有两人同时说话」', onChange: e => { onReview({ query: e.target.value }); setResult(null) } }),
            h('div', { style: styles.fieldHint }, '综合测量、转写和可用的分类与分段。没有已保存转写时，在本机识别所选片段。'),
            status.configured && !status.summaryOnly ? h(VoiceToggle, { value: relisten, label: '自动复听核对', disabled: busy,
              hint: '根据证据差异或模型请求，最多复听两处，合计不超过 15 秒。',
              onChange: relisten => onReview({ relisten }) }) : h('div', { style: styles.fieldHint },
              status.configured ? status.model + ' 只返回片段摘要，不自动复听。可缩短片段再提问。' : status.reason),
            h('div', { style: { ...styles.buttonRow, flexWrap: 'wrap', margin: '8px 0' } },
              status.configured ? action('本机原声分析', () => view('listen')) : null,
              action('本机证据分析', () => view('scene')),
              action('说话人分段', () => view('speakers'), !status.speakers),
              action('查关键词', () => search('keyword'), !query.trim()),
              action('按语义查找', () => search('semantic'), !status.semantic || !query.trim()),
              busy ? h('button', { type: 'button', style: styles.linkButton, onClick: cancel }, '取消分析') : null),
            !status.speakers || !status.semantic ? h('div', { style: styles.fieldHint },
              [!status.speakers && '说话人分段', !status.semantic && '语义检索'].filter(Boolean).join('、') + '需另配本机模型。') : null,
            busy ? h('span', { role: 'status', style: styles.fieldHint }, '正在分析…') : null,
            result?.hits ? h('div', null,
              h('div', { style: styles.fieldHint }, result.scope + ' 本页 ' + result.hits.length + ' 个结果。'),
              result.hits.map((row, i) => cue(row.startMs, stamp(row.startMs) + '  ' + row.text, 'result' + i)),
              result.nextCursor != null ? action('继续检索', () => search(result.method, result.nextCursor)) : null,
            ) : null,
            result?.audioState ? h(ListeningResults, { ...result, label: stamp, cue }) : null,
            result?.notes?.map((text, i) => h('div', { key: i, style: styles.fieldHint }, text)),
            result?.audioState === 'decode-failed' ? h('div', { style: styles.inlineError }, '无法解码，请检查 FFmpeg。') : null,
            status.archive ? h(RecordingMemory, { key: recordingId, recordingId, path, available: status.archive,
              query, stamp, cue, startMs, endMs }) : null,
          ) : null,
          error ? h('div', { style: styles.inlineError, role: 'alert' }, error) : null)
      }

      function TranscriptPane(props) {
        const {
          transcript, transcriptStatus, transcribeTask, speech, provider, preparing,
          activeTask, progress, query, setQuery, language, setLanguage,
          engine, setEngine, engines, selectedEngine, engineReady, asrStatus,
          engineBusy, loadAsrEngine, loadSpeech, checkAsrEngine, onConfigureEngine,
          startTranscribe, cancelTranscribe, activeSegmentId, seekTo, filteredSegments,
          editingId, setEditingId, draft, setDraft, saveSegment,
          recordingId, onSendToTts,
        } = props
        const status = transcript?.status || transcriptStatus?.status || 'none'
        const external = Boolean(selectedEngine) && !selectedEngine.builtin
        const providerPhase = preparing || provider?.preparation?.phase || 'unprepared'
        const canRetry = ['failed', 'cancelled', 'interrupted', 'none'].includes(status)
        const disabled = activeTask || !engineReady
        const total = transcript?.segments?.length || 0
        const matched = filteredSegments.length
        const cloud = Boolean(selectedEngine?.cloud)
        const autoLanguage = cloud || selectedEngine?.extension || (selectedEngine?.custom && selectedEngine.managed)
        const retryId = transcribeTask?.phase === 'failed' && transcribeTask.engine === engine && !cloud
          && transcribeTask.language === (autoLanguage ? 'auto' : language) ? transcribeTask.requestId : undefined
        const engineMissing = external && !cloud && !engineReady
        const localService = engine === 'local-asr' || selectedEngine?.custom || selectedEngine?.missing
        const engineCold = (selectedEngine?.funasr || selectedEngine?.extension || selectedEngine?.managed) && engineReady && !selectedEngine.loaded

        return h('div', null,
          h('div', { style: styles.toolbar },
            h('span', { style: { ...styles.badge, ...badgeStyleOf(status) } }, statusLabel(status)),
            transcript ? h('span', { style: styles.muted }, `r${transcript.textRevision || 1} · ${total} 段`) : null,
            !engineMissing ? h('button', { type: 'button', style: styles.linkButton, onClick: onConfigureEngine }, '识别模型') : null,
            h('span', { style: styles.spacer }),
            h('select', {
              style: { ...styles.select, flex: '1 1 162px', minWidth: 0, maxWidth: 260 }, value: engine || 'sensevoice',
              disabled: activeTask, 'aria-label': '转写引擎',
              title: selectedEngine?.description || '',
              onChange: (event) => {
                setEngine(event.target.value)
              },
            }, engines.map((item) => h('option', { key: item.id, value: item.id }, item.builtin ? item.name : `${item.name}${item.available || item.unchecked || item.missing ? '' : item.cloud || item.managed ? '（未就绪）' : '（未配置）'}`))),
            h('select', {
              style: { ...styles.select, flex: 'none', width: 70 }, value: autoLanguage ? 'auto' : language,
              disabled: Boolean(activeTask || autoLanguage), 'aria-label': '转写语言',
              onChange: (event) => setLanguage(event.target.value),
            }, LANGUAGES.map(([value, label]) => h('option', { key: value, value }, label))),
            activeTask
              ? h('button', { type: 'button', style: styles.button, onClick: () => void cancelTranscribe() }, '取消')
              : h('button', {
                  type: 'button', style: { ...styles.primaryButton, ...(disabled ? styles.disabled : {}) }, disabled,
                  onClick: () => void startTranscribe(retryId),
                }, retryId ? '重试转写' : status === 'done' ? '重新转写' : '开始转写'),
          ),
          cloud ? h('div', { style: styles.noticeCard },
            engineReady ? '开始后会将录音发送给 DeepSeek 识别，可能产生费用。' : selectedEngine.reason || '云端识别暂不可用。',
            !engineReady ? h('button', { type: 'button', style: styles.linkButton, onClick: loadSpeech }, '重新检测') : null,
          ) : null,
          engineMissing
            ? h('div', { style: styles.card },
                h('div', { style: styles.cardTitle }, `${selectedEngine?.name || engine} 未就绪`),
                h('div', { style: styles.muted }, selectedEngine?.reason || '到「模型管理 → 语音识别」配置此识别模型。'),
                h('div', { style: { display: 'flex', gap: 6, marginTop: 6 } },
                  h('button', {
                    type: 'button', style: styles.primaryButton,
                    onClick: onConfigureEngine,
                  }, '去配置'),
                  h('button', {
                    type: 'button', style: styles.button, disabled: engineBusy === 'check',
                    onClick: () => void (localService || selectedEngine?.extension ? loadSpeech() : checkAsrEngine()),
                  }, engineBusy === 'check' ? '检测中…' : '重新检测'),
                  !localService && !selectedEngine?.extension && asrStatus?.configured === false && asrStatus?.hint
                    ? h('span', { style: styles.muted }, asrStatus.hint)
                    : null,
                ),
              )
            : null,
          engineCold
            ? h('div', { style: styles.card },
                h('div', { style: styles.cardTitle }, selectedEngine?.name + ' 尚未加载'),
                h('div', { style: styles.muted }, selectedEngine?.managed
                  ? '模型已配置，首次使用时加载。可在模型管理中预热或释放。'
                  : asrStatus?.mode === 'command'
                  ? `命令行模式每次转写都会冷启动加载模型（约 40–90 秒）。${asrStatus?.deviceName ? `当前设备：${asrStatus.deviceName}` : ''}`
                  : `首次加载需要下载/读取约 1–2 GB 模型，之后常驻内存。${asrStatus?.deviceName ? `当前设备：${asrStatus.deviceName}` : ''}`),
                h('div', { style: { display: 'flex', gap: 6, marginTop: 6 } },
                  !selectedEngine?.managed && asrStatus?.mode === 'command'
                    ? h('span', { style: styles.muted }, '直接点「开始转写」即可。')
                    : h('button', {
                        type: 'button', style: styles.primaryButton, disabled: engineBusy === engine,
                        onClick: () => void loadAsrEngine(),
                      }, engineBusy === engine ? '加载中…' : '加载模型'),
                  !selectedEngine?.managed && asrStatus?.mode === 'command'
                    ? null
                    : h('span', { style: styles.muted }, '也可以直接点「开始转写」，进度会显示在下方。'),
                ),
              )
            : null,
          localService && engineReady ? h('div', { style: styles.fieldHint }, selectedEngine.description) : null,
          selectedEngine?.funasr && engineReady && asrStatus?.summary
            ? h('div', { style: { ...styles.muted, padding: '2px 2px 0' } }, asrStatus.summary)
            : null,
          !external && !provider
            ? h('div', { style: styles.card }, h('div', { style: styles.cardTitle }, '本地转写未启用'), h('div', { style: styles.muted }, '未找到插件专用 SenseVoice 服务，请检查 DSH 版本及插件加载情况。'))
            : !external && providerPhase === 'downloading'
              ? h('div', { style: styles.card },
                  h('div', { style: styles.cardTitle }, '正在准备本地模型'),
                  h('div', { style: styles.muted }, `${provider.preparation?.resource || 'model'} · ${formatBytes(provider.preparation?.completedBytes || 0)} / ${formatBytes(provider.preparation?.totalBytes || 0)}`),
                  progressBar(Number(provider.preparation?.completedBytes || 0) / Math.max(1, Number(provider.preparation?.totalBytes || 1))),
                )
              : !external && providerPhase === 'failed'
                ? h('div', { style: styles.card }, h('div', { style: styles.cardTitle }, '本地模型准备失败'), h('div', { style: styles.inlineError }, provider.preparation?.message || '请重试'))
                : null,
          activeTask ? h('div', { style: styles.card },
            h('div', { style: styles.cardTitle }, `正在转写 · ${phaseLabel(transcribeTask.phase)}${transcribeTask.engine && transcribeTask.engine !== 'sensevoice' ? ` · ${engineLabelOf(engines, transcribeTask.engine)}` : ''}`),
            progressBar(progress),
            h('div', { style: styles.muted }, engine === 'local-asr' || selectedEngine?.runtime === 'http' ? '正在逐段请求本机转写服务，耗时取决于服务响应速度。'
              : cloud ? '正在分段发送给 DeepSeek 识别。'
                : external ? '正在使用所选识别引擎转写。'
                  : '首次使用可能需要下载约 239 MB 的 SenseVoice INT8 模型。'),
          ) : null,
          !activeTask && (transcribeTask?.error || transcript?.error)
            ? h('div', { style: styles.card }, h('div', { style: styles.inlineError }, transcribeTask?.error || transcript.error))
            : null,
          status === 'done' && transcript
            ? h('div', null,
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 } },
                  transcript.engine
                    ? h('span', {
                        style: { ...styles.muted, flex: 'none', maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                        title: `当前转写引擎：${transcript.engine}`,
                      }, transcript.engine)
                    : null,
                  h('input', {
                    style: { ...styles.input, flex: 1 },
                    placeholder: '搜索转写内容…', value: query,
                    onChange: (event) => setQuery(event.target.value),
                  }),
                  query.trim()
                    ? h('span', { style: { ...styles.muted, flex: 'none' } }, `${matched} / ${total}`)
                    : null,
                  query
                    ? h('button', { type: 'button', style: styles.ghostButton, onClick: () => setQuery('') }, '清除')
                    : null,
                ),
                filteredSegments.length === 0
                  ? h('div', { style: styles.muted }, '没有匹配的段落。')
                  : filteredSegments.map((segment) => {
                      const isEditing = editingId === segment.id
                      const isActive = segment.id === activeSegmentId
                      return h('div', {
                        key: segment.id,
                        style: { ...styles.segment, cursor: 'pointer', ...(isActive ? styles.segmentActive : {}) },
                        onClick: (event) => {
                          if (event.target.closest('button, textarea, input')) return
                          seekTo(segment.startMs)
                        },
                      },
                        h('button', { type: 'button', style: styles.segTime, title: '从这一段播放', onClick: () => seekTo(segment.startMs) }, formatClock(segment.startMs / 1000)),
                        h('div', { style: styles.segText },
                          isEditing
                            ? h('div', null,
                                h('textarea', {
                                  style: styles.textarea, rows: 2, value: draft, autoFocus: true,
                                  onChange: (event) => setDraft(event.target.value),
                                  onKeyDown: (event) => {
                                    if (event.key === 'Escape') { setEditingId(''); setDraft('') }
                                    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') void saveSegment(segment)
                                  },
                                }),
                                h('div', { style: { display: 'flex', gap: 6, marginTop: 4 } },
                                  h('button', { type: 'button', style: styles.primaryButton, onClick: () => void saveSegment(segment) }, '保存'),
                                  h('button', { type: 'button', style: styles.ghostButton, onClick: () => { setEditingId(''); setDraft('') } }, '取消'),
                                ),
                              )
                            : h('div', null, displayText(segment)),
                          segment.editedText != null
                            ? h('div', { style: styles.segMeta }, `原文：${segment.text}`)
                            : null,
                        ),
                        h('div', { style: styles.segActions },
                          h('button', {
                            type: 'button', style: styles.tinyButton, title: '校对这一段',
                            onClick: () => { setEditingId(segment.id); setDraft(displayText(segment)) },
                          }, '校对'),
                          onSendToTts
                            ? h('button', {
                                type: 'button', style: styles.tinyButton, title: '把这一段送到语音合成',
                                onClick: () => onSendToTts(segment),
                              }, '配音')
                            : null,
                        ),
                      )
                    }),
                h('div', { style: styles.exportRow },
                  h('span', { style: styles.muted }, '导出'),
                  h('a', { style: styles.link, href: exportUrl(recordingId, 'txt'), download: '' }, 'TXT'),
                  h('a', { style: styles.link, href: exportUrl(recordingId, 'md'), download: '' }, 'Markdown'),
                  h('a', { style: styles.link, href: exportUrl(recordingId, 'srt'), download: '' }, 'SRT'),
                ),
              )
            : canRetry && !activeTask
              ? h('div', { style: { ...styles.muted, marginTop: 10, lineHeight: 1.9 } },
                  status === 'none' ? '还没有转写。' : '转写没有完成。',
                  h('br'),
                  retryId ? '重试会沿用原来的引擎和语言。' : '选择识别引擎和语言后点击「开始转写」。',
                )
              : null,
        )
      }

      // ---------------------------------------------------------------------
      // Player

      function Player({ recording, seekRequest, onSeekHandled, speed, onSpeedChange, onProgress }) {
        const audioRef = useRef(null)
        const canvasRef = useRef(null)
        const [playing, setPlaying] = useState(false)
        const [time, setTime] = useState(0)
        const [playerError, setPlayerError] = useState('')
        const duration = Math.max(0.001, recording.durationMs / 1000)
        const audioUrl = `${API}/audio?id=${encodeURIComponent(recording.id)}`

        useEffect(() => {
          setPlaying(false)
          setTime(0)
          setPlayerError('')
          onProgress?.(0)
        }, [recording.id, onProgress])

        useEffect(() => {
          const audio = audioRef.current
          if (audio) audio.playbackRate = speed
        }, [speed, recording.id])

        useEffect(() => {
          drawWave(canvasRef.current, recording.peaks, Math.min(1, time / duration))
        }, [recording.peaks, time, duration])

        useEffect(() => {
          const onResize = () => drawWave(canvasRef.current, recording.peaks, Math.min(1, time / duration))
          window.addEventListener('resize', onResize)
          return () => window.removeEventListener('resize', onResize)
        }, [recording.peaks, time, duration])

        useEffect(() => {
          if (!seekRequest) return
          if (seekRequest.recordingId && seekRequest.recordingId !== recording.id) return
          const audio = audioRef.current
          if (!audio) return
          const next = Math.max(0, Math.min(duration, seekRequest.seconds))
          audio.currentTime = next
          setTime(next)
          playbackPositions.set(recording.id, next)
          onProgress?.(next * 1000)
          onSeekHandled?.(null)
          if (audio.paused) {
            void audio.play().then(() => setPlayerError('')).catch(error => {
              if (error.name !== 'AbortError') setPlayerError('已定位到这一段，请点击播放。')
            })
          }
        }, [duration, onProgress, onSeekHandled, recording.id, seekRequest])

        const toggle = useCallback(() => {
          const audio = audioRef.current
          if (!audio) return
          if (audio.paused) {
            audio.play().then(() => setPlayerError('')).catch((playError) => setPlayerError(playError?.message || '播放失败'))
          } else {
            audio.pause()
          }
        }, [])

        const seek = useCallback((event) => {
          const audio = audioRef.current
          if (!audio) return
          const rect = event.currentTarget.getBoundingClientRect()
          const ratio = rect.width > 0 ? Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) : 0
          const next = ratio * duration
          audio.currentTime = next
          setTime(next)
          playbackPositions.set(recording.id, next)
          onProgress?.(next * 1000)
        }, [duration, onProgress, recording.id])

        return h('div', { style: styles.player },
          h('div', { style: styles.playerHead },
            h('div', { style: styles.playerTitle, title: recording.title }, recording.title),
            h('span', { style: styles.playerMeta }, formatDuration(recording.durationMs)),
          ),
          h('div', { style: styles.waveWrap },
            h('canvas', {
              ref: canvasRef,
              style: styles.wave,
              role: 'slider',
              'aria-label': '播放进度',
              'aria-valuemin': 0,
              'aria-valuemax': Math.round(duration),
              'aria-valuenow': Math.round(time),
              tabIndex: 0,
              onClick: seek,
              onKeyDown: (event) => {
                const audio = audioRef.current
                if (!audio) return
                if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                  event.preventDefault()
                  const delta = event.key === 'ArrowRight' ? 5 : -5
                  audio.currentTime = Math.min(duration, Math.max(0, audio.currentTime + delta))
                  setTime(audio.currentTime)
                  onProgress?.(audio.currentTime * 1000)
                } else if (event.key === ' ' || event.key === 'Enter') {
                  event.preventDefault()
                  toggle()
                }
              },
            }),
          ),
          h('div', { style: styles.controls },
            h('button', {
              type: 'button', style: styles.playButton, onClick: toggle,
              title: playing ? '暂停' : '播放', 'aria-label': playing ? '暂停' : '播放',
            }, playing ? '❚❚' : '▶'),
            h('span', { style: styles.time }, `${formatClock(time)} / ${formatClock(duration)}`),
            h('button', {
              type: 'button', style: styles.speedButton, title: '切换播放速度',
              onClick: () => onSpeedChange?.(nextSpeed(speed)),
            }, `${speed}×`),
            h('a', {
              href: audioUrl, download: `${recording.title || 'recording'}.wav`,
              style: styles.downloadLink,
            }, '下载 WAV'),
          ),
          playerError ? h('div', { style: { ...styles.inlineError, paddingTop: 6 } }, playerError) : null,
          h('audio', {
            ref: audioRef,
            src: audioUrl,
            preload: 'metadata',
            onPlay: () => setPlaying(true),
            onPause: () => setPlaying(false),
            onEnded: () => {
              setPlaying(false)
              setTime(0)
              playbackPositions.set(recording.id, 0)
              onProgress?.(0)
            },
            onLoadedMetadata: () => {
              const audio = audioRef.current
              if (!audio) return
              const saved = playbackPositions.get(recording.id) || 0
              if (saved > 1 && saved < Math.max(0, audio.duration - 1)) {
                audio.currentTime = saved
                setTime(saved)
                onProgress?.(saved * 1000)
              }
            },
            onTimeUpdate: () => {
              const current = audioRef.current?.currentTime || 0
              setTime(current)
              playbackPositions.set(recording.id, current)
              onProgress?.(current * 1000)
            },
            onError: () => setPlayerError('音频加载失败，请重新导入。'),
            style: { display: 'none' },
          }),
        )
      }

      const playbackPositions = new Map()
      function ReviewWorkspace({ sessionId, selectedId, setSelectedId, selected, setPage, review, setReview,
        recordings, loaded, registry, engine, setEngine, confirmUpload, openModels, openTtsWithSegment, setError, rootInfo }) {
        const requestJson = request
        const currentReview = review.recordingId === selectedId && review.sessionId === sessionId ? review : {}
        const showTranscript = !currentReview.tab || currentReview.tab === 'transcript'
        const [transcript, setTranscript] = useState(null)
        const transcriptRequest = useRef(0)
        const [transcriptStatus, setTranscriptStatus] = useState({ status: 'none' })
        const [transcribeTask, setTranscribeTask] = useState(null)
        const [speech, setSpeech] = useState(null)
        const [language, setLanguage] = useState('auto')
        const [engineBusy, setEngineBusy] = useState('')
        const [query, setQuery] = useState('')
        const [editingId, setEditingId] = useState('')
        const [draft, setDraft] = useState('')
        const [seekRequest, setSeekRequest] = useState(null)
        const [activeMs, setActiveMs] = useState(0)
        const [speed, setSpeed] = useState(1)
        const loadTranscript = useCallback(async () => {
          if (!selectedId) return
          const sequence = ++transcriptRequest.current
          try {
            const body = await requestJson(`/transcript?id=${encodeURIComponent(selectedId)}`)
            if (sequence !== transcriptRequest.current) return
            setTranscript(body?.transcript || null)
            setTranscriptStatus(body?.status || { status: 'none' })
            setTranscribeTask(body?.task || null)
          } catch (readError) {
            if (sequence === transcriptRequest.current) setError(readError?.message || String(readError))
          }
        }, [requestJson, selectedId])

        const speechRequest = useRef(0)
        const loadSpeech = useCallback(async () => {
          const sequence = ++speechRequest.current
          try {
            const body = await requestJson('/speech?engine=' + encodeURIComponent(engine))
            if (sequence === speechRequest.current) setSpeech(body)
          } catch {
            if (sequence === speechRequest.current) setSpeech(null)
          }
        }, [requestJson, engine])

        useEffect(() => {
          if (showTranscript) void loadSpeech()
          return () => { ++speechRequest.current }
        }, [showTranscript, loadSpeech])
        useEffect(() => {
          ++transcriptRequest.current
          setTranscript(null)
          setTranscriptStatus({ status: 'none' })
          setTranscribeTask(null)
          setEditingId('')
          setQuery('')
          setActiveMs(0)
          setSeekRequest(null)
          if (selectedId) void loadTranscript()
        }, [selectedId, rootInfo?.path, loadTranscript])

        useEffect(() => {
          if (!selectedId) return undefined
          const active = transcript?.status === 'running'
            || transcriptStatus?.status === 'running'
            || (transcribeTask && !['done', 'failed', 'cancelled', 'interrupted'].includes(transcribeTask.phase))
          if (!active) return undefined
          const timer = setInterval(() => { void loadTranscript() }, 900)
          return () => clearInterval(timer)
        }, [selectedId, transcript?.status, transcriptStatus?.status, transcribeTask, loadTranscript])

        useEffect(() => {
          if (!showTranscript) return
          const active = transcribeTask && !['done', 'failed', 'cancelled', 'interrupted'].includes(transcribeTask.phase)
          const phase = transcribeTask?.phase || providerOf(speech)?.preparation?.phase
          if (!active && (!phase || !['preparing', 'downloading', 'checking', 'loading', 'waking', 'cancelling'].includes(phase))) return undefined
          const timer = setInterval(() => { void loadSpeech() }, 900)
          return () => clearInterval(timer)
        }, [showTranscript, transcribeTask, speech, loadSpeech])

        const startTranscribe = useCallback(async retryId => {
          if (!selectedId) return
          setError('')
          try {
            if (engine === 'deepseek' && !await confirmUpload('asr')) return
            const body = await requestJson('/transcribe', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(retryId ? { id: selectedId, retryId } : { id: selectedId, language: engine === 'deepseek' ? 'auto' : language, engine }),
            })
            setTranscribeTask(body?.task || { phase: 'preparing', progress: 0 })
            setTranscriptStatus({ status: 'running' })
            void loadSpeech()
          } catch (startError) {
            setError(startError?.message || String(startError))
            void loadSpeech()
          }
        }, [confirmUpload, engine, language, loadSpeech, requestJson, selectedId])

        // External FunASR engines load a GB-scale model on first use. Loading it
        // explicitly keeps the first transcription from looking stuck, and the
        // same endpoint tells the user whether Python/FunASR are even installed.
        const loadAsrEngine = useCallback(async () => {
          const custom = engine.startsWith('user-')
          if (!custom && !['paraformer', 'nano', 'zipformer', 'qwen3-asr'].includes(engine)) return
          setError('')
          setEngineBusy(engine)
          try {
            await requestJson(custom ? '/voice/models' : '/asr/warmup', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(custom ? { action: 'prepare', model: engine } : { engine }),
            })
          } catch (warmError) {
            setError(warmError?.message || String(warmError))
          } finally {
            setEngineBusy('')
            void loadSpeech()
          }
        }, [engine, loadSpeech, requestJson])

        const checkAsrEngine = useCallback(async () => {
          setError('')
          setEngineBusy('check')
          try {
            await requestJson('/asr/check', { method: 'POST' })
          } catch (checkError) {
            setError(checkError?.message || String(checkError))
          } finally {
            setEngineBusy('')
            void loadSpeech()
          }
        }, [loadSpeech, requestJson])

        const cancelTranscribe = useCallback(async () => {
          if (!selectedId) return
          try {
            await requestJson('/transcribe/cancel', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id: selectedId }),
            })
          } catch (cancelError) {
            setError(cancelError?.message || String(cancelError))
          }
        }, [requestJson, selectedId])

        const saveSegment = useCallback(async (segment) => {
          if (!transcript) return
          try {
            const body = await requestJson('/segment', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                recordingId: transcript.recordingId, segmentId: segment.id,
                text: draft, expectedRevision: Number(transcript.revision || 1),
              }),
            })
            setTranscript(body?.transcript || transcript)
            setEditingId('')
            setDraft('')
          } catch (saveError) {
            setError(saveError?.message || String(saveError))
          }
        }, [draft, requestJson, transcript])

        const seekTo = useCallback((ms) => {
          setSeekRequest({ seconds: Math.max(0, ms / 1000), nonce: Date.now(), recordingId: selectedId })
        }, [selectedId])

        const provider = providerOf(speech)
        const engines = forUse(registry?.asr, 'transcribe').map(item => {
          const status = speech?.engines?.find(row => row.id === item.id)
          return { ...status, ...item, builtin: item.id === 'sensevoice', available: Boolean(status?.available) }
        })
        if (registry && !engines.some(row => row.id === engine)) {
          engines.push({ id: engine, name: '原引擎不可用，请重新选择', available: false, missing: true })
        }
        const selectedEngine = engines.find((item) => item.id === engine)
        const engineReady = selectedEngine?.builtin ? Boolean(provider) : Boolean(selectedEngine?.available)
        const asrStatus = speech?.asr || null
        const preparing = provider?.preparation?.phase
        const activeTask = transcribeTask && !['done', 'failed', 'cancelled', 'interrupted'].includes(transcribeTask.phase)
        const progress = activeTask ? Number(transcribeTask.progress || 0) : 0
        const segmentList = transcript?.segments || []
        const filteredSegments = useMemo(() => {
          const needle = query.trim().toLowerCase()
          if (!needle) return segmentList
          return segmentList.filter((segment) => displayText(segment).toLowerCase().includes(needle))
        }, [query, segmentList])
        const activeSegmentId = useMemo(() => {
          let current = ''
          for (const segment of segmentList) {
            if (activeMs >= segment.startMs) current = segment.id
          }
          return current
        }, [activeMs, segmentList])
        useEffect(() => {
          const refresh = () => { if (!document.hidden) void loadTranscript() }
          window.addEventListener('focus', refresh)
          document.addEventListener('visibilitychange', refresh)
          return () => {
            window.removeEventListener('focus', refresh)
            document.removeEventListener('visibilitychange', refresh)
          }
        }, [loadTranscript])
        return h('div', { style: styles.body },
          selected
            ? h('div', { style: styles.review },
                h('div', { style: styles.reviewBar },
                  h('select', {
                    style: { ...styles.select, flex: 1, minWidth: 0 },
                    value: selectedId, 'aria-label': '切换录音',
                    onChange: (event) => setSelectedId(event.target.value),
                  }, recordings.map((recording) => h('option', { key: recording.id, value: recording.id }, recording.title))),
                  h('button', {
                    type: 'button', style: styles.iconButton, title: '刷新当前录音',
                    onClick: () => void loadTranscript(),
                  }, iconRefresh),
                ),
                h(Player, {
                  key: selected.id,
                  recording: selected,
                  seekRequest, onSeekHandled: setSeekRequest,
                  speed,
                  onSpeedChange: setSpeed,
                  onProgress: setActiveMs,
                }),
                h(ReviewPane, {
                  key: JSON.stringify([sessionId, selectedId]),
                  review: currentReview,
                  onReview: patch => setReview(current => ({
                    ...(current.recordingId === selectedId && current.sessionId === sessionId ? current : {}),
                    recordingId: selectedId, sessionId, ...patch,
                  })),
                  onConfigureAnalysis: () => openModels('understanding'),
                  transcript, transcriptStatus, transcribeTask, speech, provider, preparing,
                  activeTask, progress, query, setQuery, language, setLanguage,
                  engine, setEngine, engines, selectedEngine, engineReady, asrStatus,
                  engineBusy, loadAsrEngine, loadSpeech, checkAsrEngine, onConfigureEngine: () => openModels('asr', engine),
                  startTranscribe, cancelTranscribe, activeSegmentId, seekTo, filteredSegments,
                  editingId, setEditingId, draft, setDraft, saveSegment,
                  recordingId: selected.id, onSendToTts: openTtsWithSegment,
                  activeMs, durationMs: selected.durationMs, sessionId,
                }),
              )
            : h('div', { style: styles.emptyState },
                h('div', { style: styles.emptyIcon }, '🎙'),
                h('div', { style: styles.emptyTitle }, loaded ? '录音不存在' : '正在读取…'),
                h('div', { style: styles.emptyText }, '这条录音可能已被移动或删除。'),
                h('div', { style: { marginTop: 10 } },
                  h('button', {
                    type: 'button', style: styles.button,
                    onClick: () => setPage('recordings'),
                  }, '返回录音列表'),
                ),
              ),
        )
      }

      function providerOf(speech) {
        if (!speech?.providers || speech.providers.length === 0) return null
        return speech.providers.find((provider) => provider.id === speech.providerId) || null
      }

      function badgeStyleOf(status) {
        if (status === 'done') return styles.badgeDone
        if (status === 'failed') return styles.badgeError
        if (status === 'running') return styles.badgeRunning
        return {}
      }

      function phaseLabel(phase) {
        if (!phase) return '准备中'
        if (String(phase).startsWith('transcribing')) return String(phase) === 'transcribing' ? '推理中' : String(phase).replace('transcribing ', '第 ') + ' 段'
        if (phase === 'downloading') return '下载模型'
        if (phase === 'loading') return '加载模型'
        if (phase === 'waking') return '唤醒模型'
        if (phase === 'preparing') return '准备模型'
        if (phase === 'segmenting') return '语音分段'
        if (phase === 'timing') return '对齐时间轴'
        if (phase === 'done') return '完成'
        return phase
      }

      function engineLabelOf(engines, id) {
        const found = (engines || []).find((item) => item.id === id)
        if (found) return found.name
        if (id === 'paraformer') return 'SeACo-Paraformer'
        if (id === 'nano') return 'Fun-ASR-Nano'
        return id || 'SenseVoice'
      }

      function exportUrl(recordingId, format) {
        return `${API}/export?id=${encodeURIComponent(recordingId)}&format=${format}`
      }

      function nextSpeed(speed) {
        const index = SPEEDS.indexOf(Number(speed))
        return SPEEDS[(index + 1) % SPEEDS.length]
      }

      function drawWave(canvas, peaks, progress) {
        if (!canvas) return
        const width = canvas.clientWidth
        const height = canvas.clientHeight
        if (!width || !height) return
        const dpr = window.devicePixelRatio || 1
        if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
          canvas.width = Math.round(width * dpr)
          canvas.height = Math.round(height * dpr)
        }
        const context = canvas.getContext('2d')
        if (!context) return
        const computed = getComputedStyle(canvas)
        const activeColor = computed.getPropertyValue('--dsw-alias-label-secondary').trim() || '#646a73'
        const idleColor = computed.getPropertyValue('--dsw-alias-border-l3').trim() || 'rgba(0, 0, 0, 0.12)'
        context.setTransform(dpr, 0, 0, dpr, 0, 0)
        context.clearRect(0, 0, width, height)

        // 360 peaks across a ~370px panel would land between pixels and read as
        // blurry dots, so reduce to one bar per ~2.4px and keep the loudest peak
        // of each bucket.
        const source = Array.isArray(peaks) && peaks.length > 0 ? peaks : new Array(96).fill(0.05)
        const maxBars = Math.max(16, Math.floor(width / 2.4))
        let values = source.map((value) => Math.abs(Number(value) || 0))
        if (values.length > maxBars) {
          const groupSize = values.length / maxBars
          const reduced = []
          for (let bucket = 0; bucket < maxBars; bucket += 1) {
            const start = Math.floor(bucket * groupSize)
            const end = Math.max(start + 1, Math.floor((bucket + 1) * groupSize))
            let peak = 0
            for (let i = start; i < end && i < values.length; i += 1) peak = Math.max(peak, values[i])
            reduced.push(peak)
          }
          values = reduced
        }

        const slot = width / values.length
        const barWidth = Math.max(1.5, Math.min(3, slot * 0.7))
        const playedUntil = Math.max(0, Math.min(1, Number(progress) || 0)) * width
        for (let i = 0; i < values.length; i += 1) {
          const amplitude = Math.max(0.03, Math.min(1, values[i]))
          const barHeight = Math.max(2, amplitude * (height - 6))
          const x = i * slot + (slot - barWidth) / 2
          const y = (height - barHeight) / 2
          context.fillStyle = i * slot <= playedUntil ? activeColor : idleColor
          context.fillRect(x, y, barWidth, barHeight)
        }
      }

      return { ReviewWorkspace }
    }
  },
})
