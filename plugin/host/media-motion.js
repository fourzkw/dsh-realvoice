import { extractFrames } from './media-codec.js'

export function soundTargets(details, limit) {
  const targets = [
    ...(details.measurements?.bursts || []).map(b => ({ timeMs: b.peakAtMs, kind: 'burst' })),
    ...(details.measurements?.tones || []).map(t => ({ timeMs: t.startMs, kind: 'tone' })),
    ...(details.understanding?.observations || []).map(t => ({ timeMs: t.startMs, kind: t.kind })),
    ...(details.speakers?.overlaps || []).map(t => ({ timeMs: t.startMs, kind: 'overlap' })),
    ...(details.events?.windows || []).flatMap(w => w.labels.filter(t => t.score >= .25 &&
      !/^(speech|music|silence)$/i.test(t.label)).map(t => ({
      timeMs: Math.round((w.startMs + w.endMs) / 2), kind: t.label, approximate: true,
    }))),
  ]
  const selected = []
  for (const item of targets) {
    if (item.timeMs >= details.startMs && item.timeMs < details.endMs &&
      selected.every(e => Math.abs(e.timeMs - item.timeMs) >= 700)) selected.push(item)
    if (selected.length >= limit) break
  }
  return selected.sort((a, b) => a.timeMs - b.timeMs)
}

export function motionPair(frames, target) {
  // scdet's MAFD measures whole-frame change. A cut, lighting change or camera
  // move can score highly. Supply the actual pair to the image model for review.
  const ranked = frames.slice(1).map((f, i) => ({ before: frames[i], after: f,
    rank: f.change / (1 + Math.abs(f.timeMs - target.timeMs) / 350) }))
    .filter(p => p.after.change >= .35).sort((a, b) => b.rank - a.rank)
  const pair = ranked[0]
  const review = pair ? { ...target, beforeMs: pair.before.timeMs, afterMs: pair.after.timeMs,
    offsetMs: pair.after.timeMs - target.timeMs, change: pair.after.change } : { ...target, change: null }
  const nearest = [...frames].sort((a, b) => Math.abs(a.timeMs - target.timeMs) - Math.abs(b.timeMs - target.timeMs))
  const chosen = pair ? [pair.before, pair.after, ...nearest] :
    [frames.findLast(f => f.timeMs < target.timeMs), frames.find(f => f.timeMs >= target.timeMs), ...nearest]
  return { review, chosen: [...new Set(chosen.filter(Boolean))] }
}

export async function dynamicFrames(file, info, window, details, codec, signal, budget) {
  const { startMs, endMs, video, resolution, frameLimit } = window
  const targets = soundTargets(details, Math.min(3, Math.max(1, Math.floor(frameLimit / 3))))
  const frames = new Map(), fps = Math.min(20, video.fps || 20)
  const add = frame => {
    if (frames.size >= frameLimit || frames.has(frame.timeMs) || frame.data.length > budget) return
    frames.set(frame.timeMs, frame)
    budget -= frame.data.length
  }
  details.motion = []
  for (const target of targets) {
    const radius = target.approximate ? 2000 : 800
    const windowStart = Math.max(startMs, target.timeMs - radius)
    const windowEnd = Math.min(endMs, target.timeMs + radius)
    try {
      const dense = await extractFrames(file, info, video, { startMs: windowStart, endMs: windowEnd, fps,
        resolution, motion: true, frameLimit: Math.ceil((windowEnd - windowStart) * fps / 1000) + 1 },
      codec, signal, 20 * 1024 * 1024)
      const { review, chosen } = motionPair(dense, target)
      chosen.slice(0, 3).forEach(add)
      details.motion.push({ ...review, startMs: windowStart, endMs: windowEnd, sampled: dense.length,
        pairIncluded: frames.has(review.beforeMs) && frames.has(review.afterMs) })
    } catch {
      signal.throwIfAborted()
      details.notes.push('局部画面变化检测不可用，保留常规抽帧。')
    }
  }
  const remaining = frameLimit - frames.size
  const overviewFps = Math.min(window.fps, 1000 * remaining / (endMs - startMs))
  if (remaining && budget > 0) {
    try {
      const overview = await extractFrames(file, info, video, { ...window, fps: overviewFps, frameLimit: remaining },
        codec, signal, budget)
      overview.forEach(add)
    } catch {
      signal.throwIfAborted()
      details.notes.push('概览抽帧失败，已保留可用的局部画面。')
    }
  }
  details.sampling = { dynamic: true, overviewFps, localFps: fps, resolution }
  details.notes.push(targets.length ? 'offsetMs 是变化帧时间减声音时间。画面变化可能来自切镜或光线，需查看前后画面判断动作。' :
    '没有定位到可用声响，已按画面限额抽取概览。')
  return [...frames.values()].sort((a, b) => a.timeMs - b.timeMs)
}
