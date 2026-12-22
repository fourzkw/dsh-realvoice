import { extensions } from './model-catalog.js'

// Scene evidence uses absolute source milliseconds. Never infer a speaker's
// intention, a physical source or a causal link from temporal proximity.
const intersects = (a, b) => a.startMs < b.endMs && b.startMs < a.endMs
const inside = (a, b) => a.startMs >= b.startMs && a.endMs <= b.endMs
const order = (a, b) => a.startMs - b.startMs || a.endMs - b.endMs
const seconds = ms => (ms / 1000).toFixed(3).replace(/\.?0+$/, '')
const rangeText = row => seconds(row.startMs) + '–' + seconds(row.endMs) + ' 秒'
const excerpt = text => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 80)

function clamp(row, clip) {
  const startMs = Math.max(clip.startMs, row.startMs)
  const endMs = Math.min(clip.endMs, row.endMs)
  if (Number.isSafeInteger(startMs) && Number.isSafeInteger(endMs) && startMs < endMs) {
    return { ...row, startMs, endMs }
  }
}

// Gap boundaries come from the union of speech intervals. An overlapping
// turn ending early must not open a gap while somebody else is speaking.
function speechGaps(clip, turns, segments) {
  const input = turns.length ? turns : segments
  const spans = input.map(row => clamp(row, clip)).filter(Boolean).sort(order)
  const gaps = []
  let prev
  for (const row of spans) {
    if (prev && row.startMs - prev.endMs >= 300) {
      const gap = { startMs: prev.endMs, endMs: row.startMs, source: turns.length ? 'speakers' : 'transcript' }
      // Recognition may include the sound between turns. Link a segment by
      // its speech overlap, but never assign a line spanning both turns.
      const prior = segments.findLast(s => intersects(prev, s) && s.endMs <= gap.endMs)
      const next = segments.find(s => intersects(row, s) && s.startMs >= gap.startMs)
      gap.before = { speaker: prev.speaker, segmentId: prior?.id, text: excerpt(prior?.text) }
      gap.after = { speaker: row.speaker, segmentId: next?.id, text: excerpt(next?.text) }
      gaps.push(gap)
    }
    if (!prev || row.endMs > prev.endMs) prev = row
  }
  return gaps
}

function evidenceRows(details) {
  const rows = []
  const add = (row, kind, source, text) => rows.push({ startMs: row.startMs, endMs: row.endMs, kind, source, text })
  const { measurements, speakers, transcript, events, understanding } = details
  for (const row of measurements.tones) add(row, 'tone', 'dsp', '稳定音调 ' + row.hz + ' Hz')
  for (const row of measurements.bursts) add(row, 'burst', 'dsp', '短促峰值 ' + row.peakDb + ' dBFS')
  for (const row of measurements.pauses) add(row, 'quiet', 'dsp', '低电平 ' + row.durationMs + ' ms')
  for (const row of speakers?.turns || []) add(row, 'speech', 'speakers', row.speaker + ' 发言')
  for (const row of speakers?.overlaps || []) add(row, 'overlap', 'speakers', row.speakers.join(' / ') + ' 重叠')
  for (const row of transcript?.segments || []) add(row, 'speech', 'transcript', excerpt(row.text))
  for (const row of events?.windows || []) {
    if (row.labels.length) add(row, 'window', 'ced', row.labels.map(l => l.label).join(' / ').slice(0, 160))
  }
  for (const row of understanding?.observations || []) add(row, row.kind, 'model', row.text)
  for (const review of understanding?.reviews || []) {
    for (const row of review.observations || []) add(row, row.kind, 'review', row.text)
  }
  for (const frame of details.frames || []) {
    add({ startMs: frame.timeMs, endMs: frame.timeMs }, 'frame', 'video', '采样画面')
  }
  return rows
}

function soundText(tones, bursts) {
  const items = []
  if (tones.length) {
    const hz = tones.slice(0, 5).map(t => t.hz).join('、')
    items.push(tones.length + ' 段稳定音调（' + hz + (tones.length > 5 ? ' 等' : '') + ' Hz）')
  }
  if (bursts.length) items.push(bursts.length + ' 处短促峰值')
  return items.join('、')
}

function gapRelation(gap, measurements, windows) {
  const tones = measurements.tones.filter(t => intersects(t, gap))
  const bursts = measurements.bursts.filter(t => intersects(t, gap))
  const sounds = [...tones, ...bursts].sort(order)
  const lowMs = measurements.pauses.reduce((sum, p) => sum +
    Math.max(0, Math.min(gap.endMs, p.endMs) - Math.max(gap.startMs, p.startMs)), 0)
  const quiet = lowMs >= 0.9 * (gap.endMs - gap.startMs)
  const kind = sounds.length ? 'sound-in-gap' : quiet ? 'quiet-gap' : 'gap'
  const scope = gap.source === 'speakers' ? '发言间隙' : '转写段间隙'
  const fact = sounds.length ? '检测到' + (sounds.every(s => inside(s, gap)) ? ' ' : '与间隙相交的 ') + soundText(tones, bursts)
    : quiet ? '大部分时间为低电平，未检出稳定音调或独立短响' : '未检出稳定音调或独立短响，不能判定为静音'
  const after = gap.after.speaker ? '随后 ' + gap.after.speaker + ' 发言' : '随后有转写内容'
  const candidates = windows.filter(w => sounds.some(s => intersects(w, s)))
    .flatMap(w => w.labels.filter(l => l.score >= 0.25 && !vocal.test(l.label)))
    .sort((a, b) => b.score - a.score)
  const labels = [...new Set(candidates.map(l => excerpt(l.label)))].slice(0, 3)
  return { ...gap, kind, sounds: sounds.map(s => s.startMs), labels,
    text: rangeText(gap) + '的' + scope + '内，' + fact + '。' + after + '。' }
}

// Compare timed observations rather than trying to interpret arbitrary prose
// as a reliable detector. CED scores describe windows, never event onsets.
const vocal = /speech|speaking|conversation|narration|whisper|monologue|silence|talking|chatter/i
const categories = [
  [/beep|bell|ringtone|dial tone|sine wave|busy signal|alarm|buzzer|chime/i, 'tone'],
  [/music|singing|guitar|piano|drum/i, 'music'],
  [/noise|static|hiss/i, 'noise'],
]
function matches(event, model) {
  return model?.observations?.some(obs => intersects(event, obs) && (
    event.kind === obs.kind || (event.kind === 'burst' && ['background', 'noise', 'other'].includes(obs.kind))
  ))
}

function conflicts(clip, details, model) {
  if (!model || extensions[model.provider]?.summaryOnly) return []
  const { measurements, events, speakers } = details
  const issues = []
  function add(row, kind, source, text) {
    issues.push({ startMs: row.startMs, endMs: row.endMs, kind, source, text })
  }
  for (const row of measurements.tones) {
    if (!matches({ ...row, kind: 'tone' }, model)) add(row, 'tone', 'dsp', row.hz + ' Hz 稳定音调缺少对应的模型标记')
  }
  for (const row of measurements.bursts) {
    if (!matches({ ...row, kind: 'burst' }, model)) add(row, 'burst', 'dsp', '短促峰值缺少对应的模型标记')
  }
  for (const row of speakers?.overlaps || []) {
    if (!matches({ ...row, kind: 'overlap' }, model)) add(row, 'overlap', 'speakers', '分段显示可能有人声重叠，模型未标记')
  }
  for (const win of events?.windows || []) {
    const hit = win.labels.find(row => row.score >= 0.30 && !vocal.test(row.label))
    if (!hit) continue
    const kind = categories.find(([re]) => re.test(hit.label))?.[1] || 'background'
    if (kind === 'tone' && measurements.tones.some(t => intersects(t, win))) continue
    if (!matches({ ...win, kind }, model)) add(win, kind, 'ced', '分类窗口提示 ' + excerpt(hit.label) + '，模型未标记，类别待核实')
  }
  // No semantic label, even one with high confidence, can identify a sound
  // in an all-zero PCM interval. Low-level audio alone is not silence.
  for (const row of model.observations) {
    if (digitalSilence(clip, row)) add(row, 'silent', 'dsp', '模型在数字静音区间标记了声音')
  }
  return issues.sort(order)
}

export function digitalSilence(clip, range) {
  const pcm = clip.pcm.subarray((range.startMs - clip.startMs) * 32, (range.endMs - clip.startMs) * 32)
  return pcm.length > 0 && !pcm.some(x => x !== 0)
}

// Prefer precise waveform evidence to wide tag windows. Group neighboring
// detections before adding context, and never resubmit the entire selection.
export function reviewPlan(clip, details, model) {
  const issues = conflicts(clip, details, model)
  const candidates = []
  for (const row of issues.filter(i => i.source !== 'ced' && i.kind !== 'silent')) {
    const last = candidates.at(-1)
    if (last && row.startMs - last.endMs <= 600 && row.endMs - last.startMs <= 14000) {
      last.endMs = Math.max(last.endMs, row.endMs)
      last.reason = '相邻声音需要一并核对'
      if (last.trigger !== row.source) last.trigger = 'combined'
    } else candidates.push({ startMs: row.startMs, endMs: row.endMs, reason: row.text, trigger: row.source })
  }
  if (model.relisten) candidates.push({ ...model.relisten, reason: '原声模型请求局部复听', trigger: 'model' })
  for (const row of issues.filter(i => i.source === 'ced')) {
    candidates.push({ startMs: row.startMs, endMs: row.endMs, reason: row.text, trigger: 'ced' })
  }

  const plan = []
  let budget = 15000
  for (const candidate of candidates) {
    if (plan.length === 2 || budget < 100) break
    const { trigger, reason } = candidate
    const width = candidate.endMs - candidate.startMs
    const context = trigger === 'model' || trigger === 'ced' ? 0 : 200
    const limit = clip.endMs - clip.startMs
    // For a classification window spanning the selection, inspect its
    // middle half instead of repeating the first pass verbatim.
    const size = Math.min(budget, width >= limit ? Math.floor(limit / 2)
      : width + 2 * context < limit ? width + 2 * context : width)
    if (size < 100 || (trigger === 'model' && size < width)) continue
    const mid = Math.floor((candidate.startMs + candidate.endMs) / 2)
    const startMs = Math.max(clip.startMs, Math.min(clip.endMs - size, mid - Math.floor(size / 2)))
    const range = { startMs, endMs: startMs + size, reason, trigger }
    if (!inside(range, clip) || plan.some(p => intersects(range, p)) || digitalSilence(clip, range)) continue
    plan.push(range)
    budget -= size
  }
  return plan
}

export function buildScene(clip, details) {
  const { measurements, speakers, transcript, understanding } = details
  const gaps = speechGaps(clip, speakers?.turns || [], transcript?.segments || [])
  const relations = gaps.map(g => gapRelation(g, measurements, details.events?.windows || []))
  const reviews = understanding?.reviews || []
  const issues = conflicts(clip, details, understanding)
  for (const issue of issues) {
    const review = reviews.find(r => intersects(r, issue))
    issue.status = issue.kind === 'silent' ? 'rejected' : !review ? 'not-reviewed'
      : review.failed ? 'failed' : matches(issue, review) ? 'confirmed' : 'unresolved'
  }
  for (const review of reviews) {
    for (const obs of review.observations || []) {
      if (digitalSilence(clip, obs)) issues.push({ startMs: obs.startMs, endMs: obs.endMs, source: 'dsp',
        kind: 'silent', status: 'rejected', text: '复听结果在数字静音区间标记了声音' })
      else if (obs.kind === 'speech' && gaps.some(gap => gap.source === 'speakers' && inside(obs, gap))) {
        issues.push({ startMs: obs.startMs, endMs: obs.endMs, source: 'speakers',
          kind: 'speech', status: 'unresolved', text: '复听标记了人声，但该区间位于分段模型的发言间隙内' })
      }
    }
  }
  const timeline = evidenceRows(details)
  for (const gap of relations) timeline.push({ startMs: gap.startMs, endMs: gap.endMs, source: gap.source,
    kind: 'gap', text: gap.source === 'speakers' ? '发言间隙' : '转写段间隙' })

  const sounds = soundText(measurements.tones, measurements.bursts)
  const active = relations.filter(r => r.kind === 'sound-in-gap')
  const focus = active.length ? active : relations
  const key = focus.slice(0, 2)
  const outside = [...measurements.tones, ...measurements.bursts].some(t => !key.some(g => intersects(g, t)))
  const summary = []
  if (measurements.peakDb === null) summary.push('所选片段为数字静音。')
  else {
    if (outside && sounds) summary.push('全片段检出 ' + sounds + '。')
    summary.push(...key.map(r => r.text))
    if (!summary.length) summary.push('未定位到明确发言间隙、稳定音调或独立短响。')
    if (speakers?.overlaps.length) summary.push('分段显示 ' + speakers.overlaps.length + ' 处可能的人声重叠。')
    if (active.length) summary.push('声源与停顿原因仍需核实。')
  }
  if (issues.some(i => i.status === 'unresolved' || i.status === 'failed')) {
    summary.push('复听未能核实全部差异。')
  } else if (issues.some(i => i.status === 'not-reviewed')) {
    summary.push('存在尚未复听的差异。')
  }
  if (issues.some(i => i.status === 'rejected')) summary.push('数字静音区间内的声音描述不可信。')
  const sorted = timeline.filter(row => row.kind === 'frame' ? row.startMs >= clip.startMs && row.startMs < clip.endMs : intersects(row, clip))
    .map(row => row.kind === 'frame' ? row : clamp(row, clip)).filter(Boolean).sort(order)
  return {
    startMs: clip.startMs, endMs: clip.endMs, summary: summary.join(''),
    timeline: sorted.slice(0, 180), relations: relations.slice(0, 60), conflicts: issues.sort(order).slice(0, 64),
    truncated: sorted.length > 180 || relations.length > 60 || issues.length > 64 || !!transcript?.truncated,
  }
}
