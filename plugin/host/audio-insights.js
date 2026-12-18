import { promises as fs } from 'node:fs'
import path from 'node:path'
import { readMeta, readTranscript, recordingDir, RECORDING_RE, withRecordingLock } from './storage.js'
import { SAMPLE_RATE } from './speech.js'
import { VoiceError } from './voice-profile.js'

// 20 ms windows. "Quiet" is a level measurement, not a speaker or emotion label.
const bytesPerMs = SAMPLE_RATE * 2 / 1000
const frame = SAMPLE_RATE / 50
const floorDb = -43
const floorPower = (32768 * (10 ** (floorDb / 20))) ** 2
const ms = samples => Math.round(samples * 1000 / SAMPLE_RATE)
const db = level => level ? Math.round(200 * Math.log10(level / 32768)) / 10 : null
const invalid = () => new VoiceError('invalid-wav', '录音文件不完整，请重新导入。', 422)

export function levelMeter() {
  let total = 0, quiet = 0, power = 0, peak = 0, clipped = 0
  let partial = 0, square = 0, silentSince = -1, peakAt = 0, pauses = 0
  const longest = []
  function endPause(end) {
    if (silentSince < 0) return
    const durationMs = ms(end - silentSince)
    if (durationMs >= 700) {
      pauses++
      longest.push({ startMs: ms(silentSince), endMs: ms(end), durationMs })
      longest.sort((a, b) => b.durationMs - a.durationMs)
      if (longest.length > 10) longest.pop()
    }
    silentSince = -1
  }
  function classify() {
    if (!partial) return
    if (square < floorPower * partial) {
      quiet += partial
      if (silentSince < 0) silentSince = total - partial
    } else endPause(total - partial)
    partial = square = 0
  }
  function push(pcm) {
    if (pcm.length % 2) throw invalid()
    for (let i = 0; i < pcm.length; i += 2) {
      const value = pcm.readInt16LE(i)
      const abs = Math.abs(value)
      if (abs > peak) { peak = abs; peakAt = total }
      if (abs >= 32760) clipped++
      square += value * value
      power += value * value
      total++
      if (++partial === frame) classify()
    }
  }
  function finish() {
    if (!total) throw invalid()
    classify()
    endPause(total)
    return {
      durationMs: ms(total),
      peakDb: db(peak), peakAtMs: ms(peakAt), rmsDb: db(Math.sqrt(power / total)),
      quietMs: ms(quiet), quietPercent: Math.round(quiet * 1000 / total) / 10, floorDb,
      nearClipPercent: Math.round(clipped * 10000 / total) / 100,
      pauseCount: pauses, pauses: longest.sort((a, b) => a.startMs - b.startMs),
    }
  }
  return { push, finish }
}

export function withRecordingPcm(root, id, operation) {
  if (typeof id !== 'string' || !RECORDING_RE.test(id)) throw new VoiceError('bad-recording', '请选择已有录音。')
  return withRecordingLock(root, id, async () => {
    const meta = await readMeta(root, id)
    if (!meta) throw new VoiceError('not-found', '当前录音库中没有这条录音。', 404)
    const file = path.join(recordingDir(root, id), 'audio.wav')
    const stat = await fs.lstat(file).catch(() => null)
    if (!stat?.isFile() || stat.size < 46 || stat.size % 2 || (meta.sizeBytes != null && stat.size !== meta.sizeBytes)) throw invalid()
    const fd = await fs.open(file, 'r')
    try {
      const header = Buffer.alloc(44)
      const { bytesRead } = await fd.read(header, 0, 44, 0)
      if (bytesRead !== 44 || header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 16) !== 'WAVEfmt '
        || header.readUInt16LE(20) !== 1 || header.readUInt16LE(22) !== 1 || header.readUInt32LE(24) !== SAMPLE_RATE
        || header.readUInt16LE(34) !== 16 || header.toString('ascii', 36, 40) !== 'data'
        || header.readUInt32LE(40) !== stat.size - 44) throw invalid()
      return await operation({ fd, header, meta, bytes: stat.size - 44 })
    } finally { await fd.close() }
  })
}

// Scan in constant memory, including for multi-hour recordings. Cancellation
// yields between reads. No copy of the recording is kept in the report.
export async function analyzeRecording(root, id, signal) {
  return withRecordingPcm(root, id, async ({ fd, bytes }) => {
    const scratch = Buffer.alloc(256 * 1024)
    const meter = levelMeter()
    let pos = 0
    while (pos < bytes) {
      signal?.throwIfAborted()
      const count = Math.min(scratch.length, bytes - pos)
      const { bytesRead } = await fd.read(scratch, 0, count, pos + 44)
      if (bytesRead !== count) throw invalid()
      meter.push(scratch.subarray(0, count))
      pos += count
    }
    const result = meter.finish()
    const transcript = await readTranscript(root, id)
    if (transcript?.status === 'done' && Array.isArray(transcript.segments)) {
      const letters = transcript.segments.reduce((n, seg) =>
        n + (String(seg.editedText ?? seg.text ?? '').match(/[\p{L}\p{N}]/gu) || []).length, 0)
      result.textRevision = Number(transcript.textRevision || 1)
      result.charactersPerMinute = Math.round(letters * 60_000 / Math.max(1, result.durationMs))
    }
    return { recordingId: id, ...result }
  })
}

export async function referenceClip(root, id, startMs, endMs) {
  if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0
    || endMs - startMs < 3000 || endMs - startMs > 10000) {
    throw new VoiceError('bad-interval', '请选择连续的 3 至 10 秒语音。')
  }
  return withRecordingPcm(root, id, async ({ fd, meta, header, bytes }) => {
    if (endMs > meta.durationMs) throw new VoiceError('bad-interval', '所选片段超出录音长度。')
    const offset = startMs * bytesPerMs
    const length = Math.min(endMs * bytesPerMs, bytes) - offset
    if (length < bytesPerMs * 3000) throw new VoiceError('bad-interval', '实际样本不足 3 秒。')
    const pcm = Buffer.alloc(length)
    const { bytesRead } = await fd.read(pcm, 0, length, 44 + offset)
    if (bytesRead !== length) throw invalid()
    const meter = levelMeter()
    meter.push(pcm)
    const report = meter.finish()
    if (report.rmsDb === null || report.rmsDb < -45 || report.quietPercent > 85) {
      throw new VoiceError('quiet-clip', '这段录音过轻或静音过多，请换一段清晰的独白。')
    }
    if (report.nearClipPercent >= 2) throw new VoiceError('clipped-audio', '这段声音接近满幅的样本过多，请换一段没有失真的独白。')
    header.writeUInt32LE(36 + length, 4)
    header.writeUInt32LE(length, 40)
    return { audio: Buffer.concat([header, pcm]), report }
  })
}
