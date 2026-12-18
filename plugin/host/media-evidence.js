import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { levelMeter } from './audio-insights.js'
import { segmentPcm, pcmToWav } from './speech.js'
import { isFile, runtimeFor, localEnv } from './local-runtime.js'
import { runLimited } from './media-codec.js'
import { startModel } from './model-resources.js'

const tagger = fileURLToPath(new URL('../tools/media/ced_events.py', import.meta.url))

export async function eventEngine(store) {
  const runtime = await runtimeFor(store)
  const config = runtime?.config.events
  if (!config) return null
  const python = runtime.locate(config.python)
  const directory = runtime.locate(config.directory)
  const packages = runtime.locate(config.packages)
  if (!directory || !await isFile(python) || !await isFile(path.join(directory, 'model.int8.onnx'))
    || !await isFile(path.join(directory, 'class_labels_indices.csv'))) return null
  return async ({ pcm, startMs }, signal) => {
    const args = ['-I', '-X', 'utf8', tagger, directory]
    if (packages) args.push(packages)
    const { data } = await startModel(store, 'events', signal, () => runLimited(python, args, {
      signal, input: pcm, cwd: runtime.root, env: localEnv(runtime.root), limit: 65536, timeout: 60000,
    }))
    const results = JSON.parse(data)
    return results.map(row => ({
      startMs: row.startMs + startMs, endMs: row.endMs + startMs,
      labels: row.labels.map(item => ({ label: item.label, score: item.score })),
    }))
  }
}

// Look for a narrow, stable sinusoid in each 20 ms window, independently
// from classifier labels. Crossing interpolation estimates its frequency.
// The projection ratio excludes aperiodic noise, speech and most music.
function sinusoid(samples) {
  let first, last, count = 0, power = 0
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i]
    power += value * value
    if (i && samples[i - 1] <= 0 && value > 0) {
      last = i - value / (value - samples[i - 1])
      first ??= last
      count++
    }
  }
  if (count < 5 || power < samples.length * 200 ** 2) return
  const hz = (count - 1) * 16000 / (last - first)
  if (hz < 250 || hz > 6000) return
  const angle = 2 * Math.PI * hz / 16000
  const twice = 2 * Math.cos(angle)
  let prev = 0, prev2 = 0
  for (const x of samples) {
    const next = x + twice * prev - prev2
    prev2 = prev
    prev = next
  }
  const ratio = 2 * (prev * prev + prev2 * prev2 - twice * prev * prev2) / (power * samples.length)
  if (ratio >= 0.84) return hz
}

// Estimate the fundamental of a periodic sound, not the identity, emotion
// or gender of a speaker. One bounded 40 ms frame at a time. Prefer the
// shortest strong peak to avoid mistaking harmonics for a lower pitch.
function periodicHz(input) {
  const n = input.length / 2
  const x = new Float64Array(n)
  let avg = 0
  for (let i = 0; i < n; i++) avg += x[i] = (input[2 * i] + input[2 * i + 1]) / 2
  avg /= n
  let total = 0
  for (let i = 0; i < n; i++) {
    x[i] -= avg
    total += x[i] * x[i]
  }
  if (total < n * 120 ** 2) return
  const corr = new Float64Array(117)
  let left = total, right = total
  for (let lag = 1; lag < corr.length; lag++) {
    left -= x[n - lag] ** 2
    right -= x[lag - 1] ** 2
    if (Math.min(left, right) < total * 0.15) continue
    let sum = 0
    for (let i = lag; i < n; i++) sum += x[i] * x[i - lag]
    corr[lag] = sum / Math.sqrt(left * right)
  }
  const peaks = []
  for (let i = 2; i < corr.length - 1; i++) {
    if (corr[i] > 0.72 && corr[i] > corr[i - 1] && corr[i] >= corr[i + 1]) peaks.push(i)
  }
  if (!peaks.length) return
  const best = Math.max(...peaks.map(i => corr[i]))
  const idx = peaks.find(i => corr[i] >= best * 0.92)
  const delta = (corr[idx - 1] - corr[idx + 1]) / (2 * (corr[idx - 1] - 2 * corr[idx] + corr[idx + 1]))
  const hz = Math.round(8000 / (idx + delta))
  if (hz >= 70 && hz <= 500) return hz
}

function percentile(sorted, fraction) {
  return sorted[Math.round((sorted.length - 1) * fraction)]
}

// Short, isolated energy spikes are easy to miss in one-second level bins.
// The measurements describe the waveform, never the object that made it.
function shortBursts(samples, startMs, tones) {
  const step = 80 // 5 ms at 16 kHz
  const energy = new Float64Array(Math.floor(samples.length / step))
  for (let i = 0; i < energy.length; i++) {
    let sum = 0
    for (let j = i * step; j < (i + 1) * step; j++) sum += samples[j] ** 2
    energy[i] = sum / step
  }
  const bursts = []
  const minPower = (32768 * 10 ** (-38 / 20)) ** 2
  const guard = 6
  for (let i = guard; i + guard < energy.length; i++) {
    const power = energy[i]
    if (power < minPower || power < energy[i - 1] || power <= energy[i + 1]) continue
    // Require at least 30 ms on both sides 14 dB below the local peak
    // and a fast attack. Do not infer the duration outside the query.
    const floor = power / 25
    let a = i, b = i
    while (a > 0 && energy[a - 1] >= floor && i - a < 3) a--
    if (i - a >= 3 || a < guard) continue
    while (b + 1 < energy.length && energy[b + 1] >= floor && b - a < 15) b++
    if (b - a >= 15 || b + guard >= energy.length) continue
    let isolated = true
    for (let j = 1; j <= guard; j++) if (energy[a - j] >= floor || energy[b + j] >= floor) isolated = false
    for (let j = a; j <= b; j++) if (energy[j] > power) isolated = false
    if (!isolated) continue
    let peak = 0, peakAt = 0
    for (let j = a * step; j < (b + 1) * step; j++) {
      const value = Math.abs(samples[j])
      if (value > peak) { peak = value; peakAt = j }
    }
    const first = startMs + a * 5, end = startMs + (b + 1) * 5
    if (tones.some(t => t.endMs > first && t.startMs < end)) continue
    bursts.push({ startMs: first, endMs: end, peakAtMs: startMs + Math.floor(peakAt / 16),
      peakDb: Math.round(200 * Math.log10(peak / 32768)) / 10 })
    i = b + guard - 1
  }
  return { bursts: bursts.slice(0, 24), burstResolutionMs: 5, burstCount: bursts.length }
}

export function measure({ pcm, startMs, endMs }) {
  const meter = levelMeter()
  meter.push(pcm)
  const summary = meter.finish()
  summary.peakAtMs += startMs
  for (const pause of summary.pauses) {
    pause.startMs += startMs
    pause.endMs += startMs
  }
  const bins = [], pitch = []
  const stepMs = Math.max(100, Math.ceil((endMs - startMs) / 60 / 100) * 100)
  let tone
  const tones = []
  function finish() {
    if (tone && tone.endMs - tone.startMs >= 80 && tones.length < 60) {
      // Codec edges can skew the first window. Use the central estimate of
      // the stable region instead of reporting the onset as its frequency.
      const hz = Math.round(percentile(tone.values.sort((a, b) => a - b), 0.5))
      tones.push({ startMs: tone.startMs, endMs: tone.endMs, hz })
    }
    tone = undefined
  }
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2)
  for (let a = 0; a < samples.length; a += 320) {
    const t = startMs + a / 16
    if ((t - startMs) % stepMs === 0) {
      const chunk = pcm.subarray(a * 2, a * 2 + stepMs * 32)
      const bin = levelMeter()
      bin.push(chunk)
      const { rmsDb, peakDb } = bin.finish()
      const frequencies = []
      const until = Math.min(a + stepMs * 16, samples.length)
      for (let first = a; first + 640 <= until; first += 640) {
        const hz = periodicHz(samples.subarray(first, first + 640))
        if (hz) frequencies.push(hz)
      }
      frequencies.sort((a, b) => a - b)
      pitch.push(...frequencies)
      bins.push({ startMs: t, endMs: Math.min(t + stepMs, endMs), rmsDb, peakDb,
        ...(frequencies.length >= 2 ? { medianPitchHz: percentile(frequencies, 0.5) } : {}) })
    }
    const hz = a + 320 <= samples.length ? sinusoid(samples.subarray(a, a + 320)) : null
    if (tone && (!hz || Math.abs(tone.hz - hz) > Math.max(8, hz * 0.012))) finish()
    if (hz) {
      tone ??= { startMs: t, hz, values: [] }
      tone.values.push(hz)
      tone.endMs = t + 20
    }
  }
  finish()
  if (pitch.length >= 4) {
    pitch.sort((a, b) => a - b)
    summary.pitch = {
      method: 'periodic-sound', windowMs: 40, measuredWindows: pitch.length,
      p10Hz: percentile(pitch, 0.1), medianHz: percentile(pitch, 0.5), p90Hz: percentile(pitch, 0.9),
    }
  }
  return { ...summary, unit: 'dBFS', stepMs, bins, tones, toneResolutionMs: 20, ...shortBursts(samples, startMs, tones) }
}

export async function transcriptOf({ pcm, startMs, endMs }, saved, speech, waitForProvider, signal) {
  if (saved?.status === 'done' && Array.isArray(saved.segments)) {
    const segments = []
    let remaining = 16000
    let truncated = false
    for (const s of saved.segments) {
      if (s.endMs <= startMs || s.startMs >= endMs) continue
      const text = String(s.editedText ?? s.text)
      const original = s.editedText != null ? String(s.text) : undefined
      const cost = text.length + (original?.length || 0)
      if (segments.length >= 160 || cost > remaining) { truncated = true; break }
      remaining -= cost
      segments.push({ id: s.id, startMs: s.startMs, endMs: s.endMs, text, ...(original !== undefined ? { original } : {}) })
    }
    return { source: 'recording', revision: saved.revision || 1, textRevision: saved.textRevision || saved.revision || 1,
      segments, ...(truncated ? { truncated } : {}) }
  }
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2)
  const pieces = segmentPcm(samples, { maxSegmentMs: 12000 })
  const segments = []
  if (pieces.length) {
    const reader = await speech.recognition('sensevoice', signal)
    await waitForProvider(reader.service, reader.providerId, signal, {})
    for (const part of pieces) {
      signal.throwIfAborted()
      const { text } = await reader.transcribe(pcmToWav(part.samples), 'auto')
      if (text?.trim()) segments.push({ startMs: startMs + part.startMs, endMs: startMs + part.endMs, text: text.trim() })
    }
  }
  return { source: 'SenseVoice', segments }
}
