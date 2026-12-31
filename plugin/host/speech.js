/**
 * Audio segmentation for the workbench.
 *
 * SenseVoice's public `Transcript` has text only, so paragraph timestamps come
 * from an energy/hysteresis segmenter over the canonical 16 kHz PCM16 WAV.
 * Each returned slice is padded, merged across short pauses, and capped below
 * the provider's `maxAudioBytes` (4 MB by default, ~2 minutes of PCM16).
 */
export const SAMPLE_RATE = 16000
export const BYTES_PER_SAMPLE = 2

const FRAME_MS = 20
export const FRAME_SAMPLES = Math.round((SAMPLE_RATE * FRAME_MS) / 1000)
const PAD_MS = 200
const MIN_SPEECH_MS = 220
const MIN_SILENCE_MS = 320
const MAX_SEGMENT_MS = 28000

export function parseCanonicalWav(buffer) {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer)
  if (buffer.length < 46) throw new Error('WAV 太短')
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') throw new Error('不是 RIFF WAV')
  if (buffer.toString('ascii', 8, 12) !== 'WAVE') throw new Error('不是 WAVE')
  if (buffer.toString('ascii', 12, 16) !== 'fmt ') throw new Error('缺少 fmt 块')
  if (buffer.toString('ascii', 36, 40) !== 'data') throw new Error('缺少 data 块')
  const dataBytes = buffer.length - 44
  if (buffer.readUInt32LE(40) !== dataBytes) throw new Error('WAV data 长度不一致')
  if (buffer.readUInt16LE(20) !== 1 || buffer.readUInt16LE(22) !== 1) throw new Error('只接受单声道 PCM')
  if (buffer.readUInt32LE(24) !== SAMPLE_RATE || buffer.readUInt16LE(34) !== 16) throw new Error('只接受 16 kHz / 16 bit')
  const samples = new Int16Array(dataBytes / BYTES_PER_SAMPLE)
  for (let i = 0; i < samples.length; i += 1) samples[i] = buffer.readInt16LE(44 + i * 2)
  return samples
}

/**
 * Read the format and duration of any PCM/float WAV, not only the canonical
 * 16 kHz mono file accepted for import. TTS engines commonly return 24 kHz or
 * 44.1 kHz stereo, and the panel only needs enough detail to label the result.
 */
export function inspectWav(buffer) {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer)
  if (buffer.length < 44) return undefined
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return undefined
  let offset = 12
  let format
  let dataBytes
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ' && size >= 16 && body + 16 <= buffer.length) {
      format = {
        audioFormat: buffer.readUInt16LE(body),
        channels: buffer.readUInt16LE(body + 2),
        sampleRate: buffer.readUInt32LE(body + 4),
        bitsPerSample: buffer.readUInt16LE(body + 14),
      }
    }
    if (id === 'data') {
      dataBytes = Math.min(size, Math.max(0, buffer.length - body))
      break
    }
    if (size === 0 && id !== 'data') break
    offset = body + size + (size % 2)
  }
  if (!format || !dataBytes || !format.channels || !format.sampleRate) return undefined
  const bytesPerFrame = format.channels * (format.bitsPerSample / 8)
  if (!bytesPerFrame) return undefined
  return {
    ...format,
    dataOffset: offset + 8,
    dataBytes,
    durationMs: Math.round((dataBytes / bytesPerFrame / format.sampleRate) * 1000),
  }
}

export function pcmToWav(samples, sampleRate = SAMPLE_RATE) {
  const buffer = Buffer.alloc(44 + samples.length * BYTES_PER_SAMPLE)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + samples.length * BYTES_PER_SAMPLE, 4)
  buffer.write('WAVE', 8, 'ascii')
  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * BYTES_PER_SAMPLE, 28)
  buffer.writeUInt16LE(BYTES_PER_SAMPLE, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(samples.length * BYTES_PER_SAMPLE, 40)
  for (let i = 0; i < samples.length; i += 1) buffer.writeInt16LE(samples[i], 44 + i * 2)
  return buffer
}

export function segmentPcm(samples, options = {}) {
  return segmentLevels(frameLevels(samples), options).map(({ startMs, endMs }) => ({
    startMs, endMs, samples: samples.subarray(startMs * SAMPLE_RATE / 1000, endMs * SAMPLE_RATE / 1000),
  }))
}

export function frameLevels(samples) {
  const frames = Math.floor(samples.length / FRAME_SAMPLES)
  const rms = new Float32Array(frames)
  for (let frame = 0; frame < frames; frame += 1) {
    let sum = 0
    const start = frame * FRAME_SAMPLES
    for (let i = 0; i < FRAME_SAMPLES; i += 1) {
      const value = samples[start + i] / 32768
      sum += value * value
    }
    rms[frame] = Math.sqrt(sum / FRAME_SAMPLES)
  }
  return rms
}

export function segmentLevels(rms, options = {}) {
  const maxMs = Math.max(1000, Math.min(MAX_SEGMENT_MS, options.maxSegmentMs || MAX_SEGMENT_MS))
  const frames = rms.length
  if (frames < 2) return []
  const noise = percentile(rms, 0.15)
  let peak = 0
  for (let i = 0; i < frames; i += 1) peak = Math.max(peak, rms[i])
  if (peak < 0.004) return []

  const high = Math.min(0.12, Math.max(0.006, noise * 2.8, peak * 0.055))
  const low = high * 0.62

  // Hysteresis: open on a loud frame, close after sustained quiet.
  const silenceFrames = Math.max(2, Math.round(MIN_SILENCE_MS / FRAME_MS))
  let active = false
  let quietRun = 0
  const raw = []
  let start = 0
  for (let frame = 0; frame < frames; frame += 1) {
    const value = rms[frame]
    if (!active) {
      if (value >= high) {
        active = true
        quietRun = 0
        start = frame
      }
    } else if (value < low) {
      quietRun += 1
      if (quietRun >= silenceFrames) {
        raw.push([start, frame - quietRun + 1])
        active = false
        quietRun = 0
      }
    } else {
      quietRun = 0
    }
  }
  if (active) raw.push([start, frames])

  // Merge pauses shorter than 320 ms, then apply padding and minimum length.
  const merged = []
  for (const interval of raw) {
    const previous = merged[merged.length - 1]
    if (previous && interval[0] - previous[1] <= Math.ceil(320 / FRAME_MS)) previous[1] = interval[1]
    else merged.push([...interval])
  }

  const pad = Math.round(PAD_MS / FRAME_MS)
  const minFrames = Math.round(MIN_SPEECH_MS / FRAME_MS)
  const padded = []
  for (const [from, to] of merged) {
    if (to - from < minFrames) continue
    const left = Math.max(0, from - pad)
    const right = Math.min(frames, to + pad)
    const previous = padded[padded.length - 1]
    if (previous && left - previous[1] <= 2) previous[1] = right
    else padded.push([left, right])
  }
  if (padded.length === 0) {
    // Constant-energy audio (tones, music beds) has no usable noise floor;
    // still give the recognizer one chance instead of silently returning empty.
    if (peak >= 0.004) padded.push([0, frames])
    else return []
  }

  const maxFrames = Math.round(maxMs / FRAME_MS)
  const result = []
  for (const [from, to] of padded) {
    for (const [a, b] of splitLong(from, to, maxFrames, rms)) {
      result.push({ startMs: a * FRAME_MS, endMs: b * FRAME_MS })
    }
  }
  return result
}

function splitLong(from, to, maxFrames, rms) {
  const parts = []
  let cursor = from
  while (to - cursor > maxFrames) {
    // Cut at the quietest frame in the last 40% of the allowed window so the
    // boundary does not land in the middle of a syllable.
    const lower = cursor + Math.floor(maxFrames * 0.6)
    const upper = cursor + maxFrames
    let cut = upper
    let quietest = Infinity
    for (let frame = lower; frame < upper; frame += 1) {
      if (rms[frame] < quietest) {
        quietest = rms[frame]
        cut = frame + 1
      }
    }
    parts.push([cursor, cut])
    cursor = cut
  }
  if (to - cursor > 0) parts.push([cursor, to])
  return parts
}

function percentile(values, ratio) {
  if (values.length === 0) return 0
  const sorted = values.slice().sort()
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * ratio)))
  return sorted[index]
}

export function peakMeter(length, count = 360) {
  const width = Math.max(1, Math.floor(length / count))
  const peaks = new Array(count).fill(0)
  let bucket = 0, position = 0
  function push(samples) {
    for (let index = 0; index < samples.length; index++) {
      if (position === width && bucket < count - 1) {
        bucket++
        position = 0
      }
      const value = Math.abs(samples[index])
      if (value > peaks[bucket]) peaks[bucket] = value
      position++
    }
  }
  return { push, finish: () => peaks.map(peak => Math.round((peak / 32768) * 1000) / 1000) }
}

export function peaksFromSamples(samples, count = 360) {
  if (!samples?.length || !count) return []
  const meter = peakMeter(samples.length, count)
  meter.push(samples)
  return meter.finish()
}

export function formatTime(ms, comma = false) {
  const total = Math.max(0, Math.round(ms))
  const hours = Math.floor(total / 3600000)
  const minutes = Math.floor((total % 3600000) / 60000)
  const seconds = Math.floor((total % 60000) / 1000)
  const millis = total % 1000
  const clock = hours > 0
    ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  return comma ? `${clock},${String(millis).padStart(3, '0')}` : clock
}
