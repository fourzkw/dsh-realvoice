window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  chunk: 'client.media.js',
  factory() {
    return { create }

    function create({ React, h, API, styles, LINK, SUCCESS, MUTED, SOFT, BRAND, WARN_BG, WARN_INK,
      evidenceSources, checkStates, formatClock, voicePath, jsonPost }) {
      const { useEffect, useRef, useState } = React

      function SceneResults({ scene, understanding, cue, label }) {
        const [filter, setFilter] = useState('all')
        const rows = scene.timeline.filter(row => filter === 'all' || row.source === filter)
        const span = row => label(row.startMs) + ' – ' + label(row.endMs)
        const reviews = understanding?.reviews || []
        const duration = Math.max(1, scene.endMs - scene.startMs)
        const pct = ms => (100 * (ms - scene.startMs) / duration) + '%'
        const bands = [
          ['发言', LINK, scene.timeline.filter(r => r.source === 'speakers' && r.kind === 'speech')],
          ['声音', SUCCESS, scene.timeline.filter(r => r.source === 'dsp' && ['burst', 'tone'].includes(r.kind))],
          ['复听', MUTED, reviews],
        ]
        return h('section', { 'aria-label': '场景分析', style: { fontSize: 12, lineHeight: 1.6, marginTop: 8, overflowWrap: 'anywhere' } },
          h('div', { style: { ...styles.card, padding: 10 } },
            h('strong', null, '场景与时间关系'),
            h('div', { style: { margin: '4px 0 8px' } }, scene.summary),
            bands.map(([name, color, data]) => data.length ? h('div', { key: name,
              style: { display: 'flex', alignItems: 'center', gap: 10, color: MUTED } },
              name,
              h('div', { style: { flex: 1, position: 'relative', height: 8, borderRadius: 3, background: SOFT, overflow: 'hidden' } },
                data.map((row, i) => h('div', { key: i, title: span(row) + ' ' + (row.text || row.reason),
                  style: { position: 'absolute', height: '100%', borderRadius: 3, background: color, minWidth: 2,
                    left: pct(row.startMs), width: (100 * (row.endMs - row.startMs) / duration) + '%' } }))),
            ) : null),
            h('div', { style: { display: 'flex', marginLeft: 34, justifyContent: 'space-between', color: MUTED, fontVariantNumeric: 'tabular-nums' } },
              h('span', null, label(scene.startMs)), h('span', null, label(scene.endMs))),
            scene.relations.length ? h('details', { style: { marginTop: 6 } },
              h('summary', { style: { cursor: 'pointer' } }, '发言前后 · ' + scene.relations.length),
              scene.relations.map((r, i) => h('div', { key: i, style: { marginTop: 5 } },
                r.before.text ? h('div', null, '之前 · ' + r.before.text) : null,
                cue(r.startMs, r.text, 'gap-' + i),
                r.labels.length ? h('div', { style: styles.fieldHint }, '同一时间窗口的分类候选 · ' + r.labels.join(' / ')) : null,
                r.after.text ? h('div', null, '之后 · ' + r.after.text) : null))) : null),
          scene.conflicts.length ? h('div', { style: { marginTop: 8, padding: '8px 10px', borderRadius: 8, background: WARN_BG, color: WARN_INK } },
            h('strong', null, '证据差异 · ' + scene.conflicts.length),
            scene.conflicts.map((row, i) => cue(row.startMs, label(row.startMs) + '  ' + row.text + ' · ' + checkStates[row.status], 'check-' + i)),
            '模型描述仅供参考，可点击时间回听核对。') : null,
          reviews.map((row, i) => h('div', { key: i, style: { marginTop: 6 } },
            cue(row.startMs, '自动复听 ' + (i + 1) + ' · ' + span(row), 'review-' + i),
            h('div', { style: styles.fieldHint }, row.reason + (row.failed ? ' · ' + row.error : '')))),
          h('details', { open: true, style: { marginTop: 8 } },
            h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, '事件时间轴 · ' + scene.timeline.length),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, margin: '6px 0' } },
              h('select', { 'aria-label': '筛选证据来源', value: filter, onChange: e => setFilter(e.target.value), style: styles.select },
                h('option', { value: 'all' }, '全部来源'),
                Object.entries(evidenceSources).filter(([key]) => scene.timeline.some(row => row.source === key))
                  .map(([key, name]) => h('option', { key, value: key }, name))),
              h('span', { style: styles.fieldHint }, '点击条目回听')),
            h('div', { style: { maxHeight: 210, overflowY: 'auto' } },
              rows.map((row, i) => cue(row.startMs, span(row) + '  ' + evidenceSources[row.source] + ' · ' + row.text, 'time-' + i))),
            scene.truncated ? h('div', { style: styles.fieldHint }, '部分证据未展开，请缩短片段查看。') : null))
      }

      function ListeningResults({ understanding, speakers, cue, label, scene }) {
        const listening = (item, title) => item ? h('div', { style: { marginTop: 6, overflowWrap: 'anywhere' } },
          h('strong', { style: { fontSize: 12 } }, title + ' · ' + label(item.startMs) + ' – ' + label(item.endMs)),
          item.summary ? h('div', { style: { fontSize: 12, lineHeight: 1.65 } }, item.summary) : null,
          item.observations.map((row, i) => cue(row.startMs, label(row.startMs) + '  ' + row.text, title + i))) : null
        return h('div', null,
          scene ? h(SceneResults, { scene, understanding, cue, label }) : null,
          understanding ? h('details', { open: !scene?.conflicts.length, style: { marginTop: 8 } },
            h('summary', { style: { cursor: 'pointer', fontSize: 12, fontWeight: 600 } }, '原声模型描述 · ' + understanding.model),
            listening(understanding, '原声分析'),
            understanding.reviews.map((r, i) => r.failed ? null : h('div', { key: i }, listening(r, '复听 ' + (i + 1))))) : null,
          speakers && !scene ? h('details', { open: true, style: { marginTop: 6, maxHeight: 280, overflowY: 'auto' } },
            h('summary', { style: styles.fieldHint }, '发言 ' + speakers.turns.length + ' 段 · 编号仅限本片段'),
            speakers.overlaps.map((row, i) => cue(row.startMs, label(row.startMs) + '  可能重叠 · ' + row.speakers.join(' / '), 'overlap' + i)),
            speakers.turns.map((row, i) => cue(row.startMs, label(row.startMs) + ' – ' + label(row.endMs) + '  ' + row.speaker, 'turn' + i)),
          ) : null)
      }

      function MediaReview({ artifact, sessionId }) {
        const { review, audioState, tones = [], bursts = [], notes, bins = [], events = [], transcript = [], frames = [] } = artifact
        const [url, setUrl] = useState('')
        const [video, setVideo] = useState(false)
        const [error, setError] = useState('')
        const [loading, setLoading] = useState(false)
        const [time, setTime] = useState(review.startMs)
        const pending = useRef(null)
        const player = useRef(null)
        const target = useRef(0)
        const duration = review.endMs - review.startMs
        const label = ms => formatClock(Math.floor(ms / 1000)) + '.' + String(ms % 1000).padStart(3, '0')
        const percent = ms => Math.max(0, Math.min(100, (ms - review.startMs) / duration * 100)) + '%'
        useEffect(() => () => { pending.current?.abort() }, [sessionId, review])
        useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])
        function seek(node) {
          if (!node) return
          node.currentTime = target.current
          void node.play().catch(() => {})
        }
        async function load(showVideo, atMs = review.startMs) {
          const when = Math.max(review.startMs, Math.min(review.endMs - 1, atMs))
          target.current = (when - review.startMs) / 1000
          setTime(when)
          if (url && player.current && video === showVideo && !error) {
            if (player.current.readyState >= 1) seek(player.current)
            return
          }
          pending.current?.abort()
          const controller = new AbortController()
          pending.current = controller
          setLoading(true)
          setError('')
          setUrl('')
          try {
            const response = await fetch(API + voicePath('review', sessionId),
              { credentials: 'same-origin', cache: 'no-store', ...jsonPost({ ...review, video: showVideo }, controller.signal) })
            if (!response.ok || !/^(video\/mp4|audio\/wav)/.test(response.headers.get('content-type') || '')) {
              throw new Error((await response.json().catch(() => null))?.message || '片段读取失败，请重新查看媒体。')
            }
            const audio = await response.blob()
            controller.signal.throwIfAborted()
            setVideo(showVideo)
            setUrl(URL.createObjectURL(audio))
          } catch (err) {
            if (!controller.signal.aborted) setError(err.message)
          } finally {
            if (pending.current === controller) { pending.current = null; setLoading(false) }
          }
        }
        function cue(ms, title, kind, leadMs = 0) {
          return h('button', {
            type: 'button', key: kind + ms, disabled: loading, title: '从原片 ' + label(Math.max(review.startMs, ms - leadMs)) + ' 播放',
            onClick: () => load(kind === 'frame' || (url ? video : review.videoTrack != null), ms - leadMs),
            style: { ...styles.linkButton, display: 'block', textAlign: 'left', fontSize: 11, lineHeight: 1.6,
              maxWidth: '100%', overflowWrap: 'anywhere', whiteSpace: 'normal', marginTop: 4, fontVariantNumeric: 'tabular-nums' },
          }, title)
        }
        const eventNames = {
          Speech: '说话声', Music: '音乐', 'Beep, bleep': '提示音', Applause: '掌声', Laughter: '笑声',
          'Sound effect': '音效', 'Electronic music': '电子音乐', 'Computer keyboard': '键盘', Vehicle: '车辆',
          Dog: '狗叫', 'Speech synthesizer': '合成语音', 'Female speech, woman speaking': '女声',
          'Male speech, man speaking': '男声', Conversation: '交谈声', Narration: '旁白',
          'Narration, monologue': '旁白或独白', 'Child speech, kid speaking': '童声',
          Singing: '歌声', 'Background music': '背景音乐', 'Musical instrument': '乐器',
          'Inside, small room': '小房间内', 'Inside, large room or hall': '大厅内',
          Silence: '静音', Noise: '噪声', Wind: '风声', 'White noise': '白噪声',
          'Environmental noise': '环境噪声', 'Clicking': '咔哒声', 'Alarm': '警报声',
        }
        const rows = events.filter(e => e.labels?.length)
        const toneCue = t => cue(t.startMs, label(t.startMs) + ' – ' + label(t.endMs) + ' · ' + t.hz + ' Hz 稳定音调', 'tone')
        const audioNote = {
          'outside-track': '所选音轨未覆盖这段时间。', 'no-track': '此视频没有音轨。',
          'decode-failed': '所选音轨解码失败。', silent: '所选区间的音轨为静音。',
        }[audioState]

        const control = (title, showVideo) => h('button', {
          style: styles.linkButton, disabled: loading, type: 'button', onClick: () => load(showVideo),
        }, title)
        return h('div', { style: { ...styles.card, marginTop: 8, maxWidth: 480 } },
          h('div', { style: { ...styles.buttonRow, alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
            h('strong', { style: { fontSize: 12, fontVariantNumeric: 'tabular-nums' } }, label(review.startMs), ' – ', label(review.endMs)),
            review.videoTrack != null ? control('回看片段', true) : null,
            review.audioTrack != null && !['outside-track', 'decode-failed'].includes(audioState) ? control('回听声音', false) : null,
            url ? h('button', { type: 'button', style: styles.linkButton, onClick: () => { setUrl(''); setTime(review.startMs) } }, '收起播放') : null,
            loading ? h('button', { type: 'button', style: styles.linkButton, onClick: () => pending.current?.abort() }, '取消') : null,
          ),
          bins.length ? h('button', {
            type: 'button', 'aria-label': '点击音量图定位播放', disabled: loading,
            title: '点击任意位置，从对应时间播放',
            style: { position: 'relative', display: 'block', cursor: 'pointer', width: '100%', height: 38,
              margin: '8px 0 4px', background: SOFT, borderRadius: 6, padding: 0, border: 0, overflow: 'hidden' },
            onClick: e => {
              const rect = e.currentTarget.getBoundingClientRect()
              const x = e.detail ? (e.clientX - rect.left) / Math.max(1, rect.width) : 0
              void load(url ? video : review.videoTrack != null, review.startMs + Math.round(duration * x))
            },
          },
            bins.map(({ startMs, endMs, peakDb }) => {
              const height = peakDb == null ? 2 : Math.max(2, Math.min(34, (peakDb + 60) * 0.6))
              return h('span', { key: startMs, style: {
                position: 'absolute', top: '50%', transform: 'translateY(-50%)',
                left: percent(startMs), width: 'max(1px, calc(' + ((endMs - startMs) / duration * 100) + '% - 2px))',
                height, background: BRAND, opacity: startMs <= time && url ? 0.95 : 0.48, borderRadius: 3,
              } })
            }),
            tones.map(t => h('span', { key: 'tone-' + t.startMs, style: {
              position: 'absolute', bottom: 0, height: 3, background: BRAND, left: percent(t.startMs),
              width: 'max(2px, ' + ((t.endMs - t.startMs) / duration * 100) + '%)',
            } })),
            url ? h('span', { style: { position: 'absolute', top: 0, bottom: 0, left: percent(time), background: BRAND, width: 2 } }) : null,
          ) : null,
          bins.length ? h('div', { style: { ...styles.fieldHint, display: 'flex', justifyContent: 'space-between' } },
            h('span', null, '音量变化 · 点击定位'), h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, label(time))) : null,
          audioNote ? h('div', { style: styles.fieldHint }, audioNote) : null,
          h(ListeningResults, { scene: artifact.scene, understanding: artifact.understanding, speakers: artifact.speakers, cue, label }),
          tones.slice(0, 3).map(toneCue),
          url ? h(video ? 'video' : 'audio', {
            controls: true, playsInline: true, src: url, ref: player, style: { display: 'block', maxHeight: 350, width: '100%', marginTop: 7 },
            onLoadedMetadata: e => seek(e.currentTarget),
            onTimeUpdate: e => setTime(review.startMs + Math.min(duration, Math.round(e.currentTarget.currentTime * 1000))),
            onError: () => setError('当前播放器无法解码此片段。'),
          }) : null,
          frames.length || rows.length || transcript.length || bursts.length || tones.length > 3 ? h('details', { style: { marginTop: 7 } },
            h('summary', { style: { ...styles.fieldHint, cursor: 'pointer', userSelect: 'none' } },
              [transcript.length ? '对白 ' + transcript.length + ' 段' : '', rows.length ? '声音线索' : '',
                bursts.length ? '短促峰值 ' + bursts.length + ' 处' : '',
                tones.length > 3 ? '另有 ' + (tones.length - 3) + ' 处稳定音调' : '',
                frames.length ? '画面 ' + frames.length + ' 帧' : ''].filter(Boolean).join(' · ')),
            h('div', { style: { maxHeight: 196, overflowY: 'auto' } },
              transcript.map((s, i) => cue(s.startMs, label(s.startMs) + '  ' + s.text.slice(0, 120) + (s.text.length > 120 ? '…' : ''), 'speech-' + i)),
              tones.slice(3).map(toneCue),
              bursts.length ? h('div', { style: { ...styles.fieldHint, marginTop: 6 } }, '短促峰值 · 提前 0.15 秒播放，方便核对声源') : null,
              bursts.map(b => cue(b.peakAtMs, label(b.peakAtMs) + '  短促峰值 · ' + b.peakDb + ' dBFS', 'burst', 150)),
              rows.length ? h('div', { style: { ...styles.fieldHint, marginTop: 6 } }, '本地声音分类 · 时间为分析区间，分数仅作参考') : null,
              rows.map(e => cue(e.startMs, label(e.startMs) + ' – ' + label(e.endMs) + '  ' +
                e.labels.slice(0, 3).map(item => (eventNames[item.label] || item.label) + ' ' + item.score.toFixed(2)).join(' / '), 'event')),
              frames.length ? h('div', { style: { ...styles.buttonRow, gap: 10, flexWrap: 'wrap' } },
                ...frames.map(s => cue(s.timeMs, '画面 ' + label(s.timeMs), 'frame'))) : null,
            ),
          ) : null,
          notes?.length ? h('div', { style: styles.fieldHint }, notes.join(' ')) : null,
          error ? h('div', { style: styles.inlineError, role: 'alert' }, error) : null,
        )
      }

      return { ListeningResults, MediaReview }
    }
  },
})
