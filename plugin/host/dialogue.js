/** Temporary line synthesis is shared by live playback and multi-role creation.
 * Keep intermediate files out of the library and release them even on abort.
 */
import { promises as fs } from 'node:fs'
import { temporaryRoot } from './storage.js'
import path from 'node:path'
import { inspectWav, pcmToWav } from './speech.js'
import { VoiceError } from './voice-profile.js'

const MAX_BYTES = 60 * 1024 * 1024
const badLine = () => new VoiceError('invalid-line', '合成结果不是可用的 PCM WAV，请检查合成引擎。', 502)

export async function renderTemporary(engine, request, store) {
  request.signal?.throwIfAborted()
  if (engine.render) return engine.render(request)
  const dir = await fs.mkdtemp(path.join(await temporaryRoot(store), 'dsh-say-'))
  const outputPath = path.join(dir, 'speech.wav')
  try {
    await engine.synthesize({ ...request, outputPath })
    request.signal?.throwIfAborted()
    const stat = await fs.stat(outputPath)
    if (stat.size > MAX_BYTES) throw badLine()
    const audio = await fs.readFile(outputPath, { signal: request.signal })
    if (!inspectWav(audio)) throw badLine()
    return audio
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

// All actors use one engine, so preserve the native sample rate, channel count
// and sample width. Reject a changing format before committing any mixed file.
function dataOf(wav, expected) {
  const info = inspectWav(wav)
  if (!info || info.audioFormat !== 1 || ![1, 2].includes(info.channels)
    || info.bitsPerSample !== 16 || info.sampleRate < 8000 || info.sampleRate > 192000
    || info.dataBytes % (2 * info.channels)) throw badLine()
  if (expected && (expected.sampleRate !== info.sampleRate || expected.channels !== info.channels)) {
    throw new VoiceError('line-format-changed', '角色音频的采样率或声道不一致，请使用输出格式一致的音色。')
  }
  let offset = 12
  while (offset + 8 <= wav.length) {
    const size = wav.readUInt32LE(offset + 4)
    if (wav.toString('ascii', offset, offset + 4) === 'data') {
      if (size !== info.dataBytes) throw badLine()
      return { data: wav.subarray(offset + 8, offset + 8 + size), info }
    }
    offset += 8 + size + (size & 1)
  }
  throw badLine()
}

export function validateLines(input, voices, maxTextLength) {
  if (!Array.isArray(input) || input.length < 2 || input.length > 40) {
    throw new VoiceError('bad-lines', '角色配音需要 2 至 40 行台词。')
  }
  let total = 0
  return input.map((line, i) => {
    const role = typeof line?.role === 'string' ? line.role.trim() : ''
    const text = typeof line?.text === 'string' ? line.text.trim() : ''
    const voice = voices.find(v => v.id === line?.voiceId)
    if (!voice || !text || !role || role.length > 40 || /[\r\n]/.test(role)) {
      throw new VoiceError('bad-line', '请检查第 ' + (i + 1) + ' 行的角色、台词和音色。')
    }
    total += text.length
    if (total > maxTextLength) throw new VoiceError('tts-too-long', '台词总长度超过 ' + maxTextLength + ' 字。', 413)
    return { role, text, voiceId: voice.id, voiceName: voice.name, versionId: voice.versionId || undefined }
  })
}

export async function renderDialogue(engine, request, lines, gapMs, store) {
  let format, bytes = 0
  const pieces = []
  const append = chunk => {
    bytes += chunk.length
    if (bytes + 44 > MAX_BYTES) throw new VoiceError('audio-too-long', '配音音频超过 60 MiB，请分成几段制作。', 413)
    pieces.push(chunk)
  }
  for (const [i, line] of lines.entries()) {
    request.signal.throwIfAborted()
    const buffer = await renderTemporary(engine, {
      text: line.text, voice: line.voiceId, voiceVersion: line.versionId, speed: request.speed,
      model: request.model, signal: request.signal,
    }, store)
    const { data, info } = dataOf(buffer, format)
    format = info
    if (i && gapMs) append(Buffer.alloc(Math.round(gapMs * info.sampleRate / 1000) * info.channels * 2))
    append(data)
    request.onProgress?.((i + 1) / lines.length, 'synthesizing')
  }
  request.signal.throwIfAborted()
  const header = pcmToWav(new Int16Array(0), format.sampleRate)
  header.writeUInt32LE(bytes + 36, 4)
  header.writeUInt16LE(format.channels, 22)
  header.writeUInt32LE(format.sampleRate * format.channels * 2, 28)
  header.writeUInt16LE(format.channels * 2, 32)
  header.writeUInt32LE(bytes, 40)
  const wav = Buffer.concat([header, ...pieces])
  await fs.writeFile(request.outputPath, wav, { signal: request.signal })
  return { info: inspectWav(wav), bytes: wav.length, engine: engine.label }
}
