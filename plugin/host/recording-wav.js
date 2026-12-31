import { endianness } from 'node:os'
import { isCanonicalWav } from './attachment-audio.js'
import { BYTES_PER_SAMPLE, FRAME_SAMPLES, SAMPLE_RATE, frameLevels, peakMeter, segmentLevels } from './speech.js'

const frameBytes = BYTES_PER_SAMPLE * FRAME_SAMPLES
const invalid = () => Object.assign(new Error('录音文件不完整，请重新导入。'), { code: 'invalid-wav' })

// The caller owns the open file. Only frame levels
// (200 bytes per second) and the current WAV slice need to stay in memory.
export async function recordingWav(file, maxBytes) {
  const { size } = await file.stat()
  const bytes = size - 44
  const header = Buffer.alloc(44)
  if (size > maxBytes || (await file.read(header, 0, 44, 0)).bytesRead !== 44 || !isCanonicalWav(header, bytes)) throw invalid()

  async function read(buffer, offset, length, position) {
    while (length) {
      const { bytesRead } = await file.read(buffer, offset, length, 44 + position)
      if (!bytesRead) throw invalid()
      length -= bytesRead
      offset += bytesRead
      position += bytesRead
    }
  }

  async function scan(signal, consume) {
    const block = Buffer.alloc(Math.min(bytes, 1024 * frameBytes))
    for (let offset = 0; offset < bytes; offset += block.length) {
      signal?.throwIfAborted()
      const length = Math.min(block.length, bytes - offset)
      await read(block, 0, length, offset)
      if (endianness() === 'BE') block.swap16()
      consume(new Int16Array(block.buffer, block.byteOffset, length / BYTES_PER_SAMPLE), offset / frameBytes)
    }
    signal?.throwIfAborted()
  }

  async function peaks(signal) {
    const meter = peakMeter(bytes / BYTES_PER_SAMPLE)
    await scan(signal, meter.push)
    return meter.finish()
  }

  async function segments(signal) {
    const levels = new Float32Array(Math.floor(bytes / frameBytes))
    await scan(signal, (samples, frame) => levels.set(frameLevels(samples), frame))
    return segmentLevels(levels)
  }

  async function slice(startMs, endMs, head = false) {
    const start = Math.floor(startMs * SAMPLE_RATE / 1000)
    const end = Math.min(bytes / BYTES_PER_SAMPLE, Math.ceil(endMs * SAMPLE_RATE / 1000))
    if (start >= end) return null
    const length = (end - start) * BYTES_PER_SAMPLE
    if (head) return { length: 44 + length }
    const audio = Buffer.allocUnsafe(44 + length)
    header.copy(audio)
    audio.writeUInt32LE(36 + length, 4)
    audio.writeUInt32LE(length, 40)
    await read(audio, 44, length, start * BYTES_PER_SAMPLE)
    return audio
  }
  return { seconds: bytes / BYTES_PER_SAMPLE / SAMPLE_RATE, segments, peaks, slice }
}
