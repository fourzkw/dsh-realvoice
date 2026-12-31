import { extractPcm, probeMedia } from '../host/media-codec.js'
import { pcmToWav, segmentPcm } from '../host/speech.js'
import { VoiceError } from '../host/voice-profile.js'
import { importStudioRecording, sharedRecording } from '../host/recording-import.js'
import { RECORDING_RE } from '../host/storage.js'
import { customModelId } from '../host/model-catalog.js'
import { engines, providers, recordingEngines } from './catalog.js'

// Only registered loopback services and supported local workers may be
// selected by ID. Command bridges are kept in the interactive workbench.
export const callableModel = row => row?.runtime === 'http' || row?.managed === true

const windowMs = 60000
const fail = (code, message, status) => { throw new VoiceError(code, message, status) }
const receipt = ({ id, providerId, status, phase, progress, durationMs, sampleRate }) =>
  ({ kind: 'synthesis', id, synthesisId: id, engine: providerId, status, phase, progress, durationMs, sampleRate })

export function createMcpSpeech({ store, transcriptions, tts, studio }) {
  const home = store.bootstrap
  const recording = id => sharedRecording(home, id)

  async function checkModel(id, kind, builtins) {
    if (builtins.includes(id)) return
    const row = customModelId(id) && await store.registry.get(id, kind)
    if (!callableModel(row)) fail('engine', '请选择本库已登记的本机服务或支持的本机模型。', 409)
    return row
  }

  async function start({ recordingId, assetId, startMs, endMs, engine = 'zipformer' }, signal) {
    if (startMs !== undefined || endMs !== undefined) fail('range', '完整转写不接受片段范围。')
    await checkModel(engine, 'asr', recordingEngines)
    const { id } = recordingId ? await recording(recordingId) : await importStudioRecording(store, studio, assetId, signal)
    const { task } = await transcriptions.start(home, id, { engine, language: 'auto', signal, localOnly: true })
    return { ...task, id, recordingId: id, status: 'running' }
  }

  async function task({ id, kind, cancel, requestId }) {
    if (kind === 'synthesis') {
      const row = RECORDING_RE.test(id) && (await tts.history(home, '')).find(item => item.id === id && !item.sessionId)
      if (!row) fail('synthesis', '本库没有这份合成记录。', 404)
      if (!cancel || row.status !== 'running') return receipt(row)
      await tts.cancel(home, '', id)
      return { ...receipt(row), status: 'cancelling' }
    }
    await recording(id)
    const live = transcriptions.current(home, id)
    if (cancel) {
      if (!live || live.requestId !== requestId) fail('stale', '任务已变更，请重新查询转写任务。', 409)
      return { kind, id, ...transcriptions.cancel(home, id) }
    }
    if (live) return { ...live, id, recordingId: id, status: 'running' }
    const { status } = await transcriptions.state(home, id)
    return { kind, id, recordingId: id, status: status.status, engine: status.engineId, segmentCount: status.segmentCount }
  }

  async function transcript({ recordingId: id, action = 'read', offset = 0, limit = 20, ...edit }, signal) {
    await recording(id)
    if (action === 'correct') {
      if (!edit.expectedRevision || !edit.segmentId || edit.text === undefined) fail('edit', '请传入段落 ID、修订号和校对文本。')
      const saved = await transcriptions.correct(home, id, { ...edit, signal })
      return { recordingId: id, revision: saved.revision, segmentId: edit.segmentId }
    }
    if (Object.keys(edit).length) fail('edit', '校对请显式指定 correct。')
    const { transcript, status } = await transcriptions.state(home, id)
    const all = transcript?.segments || []
    const segments = []
    let length = 0
    for (const { id, text, editedText, startMs, endMs } of all.slice(offset, offset + limit)) {
      const current = editedText ?? text
      if (segments.length && length + current.length > 12000) break
      length += current.length
      segments.push({ id, text: current, edited: editedText != null, startMs, endMs })
    }
    const nextOffset = offset + segments.length
    return { recordingId: id, status: status.status, revision: transcript?.revision, total: all.length, offset, segments,
      ...(nextOffset < all.length ? { nextOffset } : {}) }
  }

  async function voices(provider = 'piper') {
    await checkModel(provider, 'tts', providers)
    const { presets, engine } = await tts.voices(provider)
    return engine.available ? presets.map(({ id, name, language, profileId }) =>
      ({ provider, id, name, language, ...(profileId && { profileId }) })) : []
  }
  async function synthesize({ text, lines, gapMs, provider = 'piper', voiceId, speed = 1, background = false }, signal) {
    if (lines ? (voiceId || text !== undefined) : gapMs !== undefined) {
      fail('input', '多角色配音请在每条台词中指定音色，只有多角色模式支持间隔。')
    }
    const size = lines ? lines.reduce((n, row) => n + row.text.length, 0) : text?.trim().length
    await checkModel(provider, 'tts', providers)
    if (!size || size > 1200 ||
        !Number.isFinite(speed) || speed < 0.5 || speed > 2) {
      fail('input', '请使用本机合成引擎，输入 1 到 1200 字，语速范围为 0.5 到 2。')
    }
    if (!lines && !voiceId) {
      if (['v5turbo', 'indextts'].includes(provider)) fail('voice', '请指定本库可用的朗读音色。')
      voiceId = (await voices(provider))[0]?.id
      if (!voiceId) fail('model-unavailable', '当前本机合成引擎没有可用音色。', 409)
    }
    const input = { provider, speed, ...(lines ? { lines, gapMs } : { voiceId, text: text.trim() }) }
    const row = await tts.synthesize({ dataRoot: home, sessionId: '', input,
      signal, waitForResult: !background })
    if (row.status === 'failed') fail('synthesis-failed', '合成失败，请在工作台的合成记录中查看原因。', 409)
    return receipt(row)
  }
  async function synthesis(id) {
    const result = RECORDING_RE.test(id) && await tts.audioFile(home, '', id)
    if (!result || result.record.sessionId) fail('synthesis', '本库没有这份已完成的配音。', 404)
    return result
  }

  async function transcribe(file, { engine = 'zipformer', startMs = 0, endMs = startMs + windowMs }, signal) {
    const custom = await checkModel(engine, 'asr', engines)
    if (custom && !custom.managed) fail('engine', '本机转写服务请使用 save=true 提交完整转写。')
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0 ||
        endMs <= startMs || endMs - startMs > windowMs) {
      throw new VoiceError('range', '请指定不超过 60 秒的有效毫秒区间。')
    }
    const model = await store.managed.recognizer(engine, signal)
    const info = await probeMedia(file, {}, signal)
    const track = info.tracks.find(t => t.type === 'audio')
    const clip = track && await extractPcm(file, info, track, { startMs, endMs }, {}, signal)
    if (!clip) throw new VoiceError('range', '所选区间没有可读取的音频。')
    const samples = new Int16Array(clip.pcm.buffer, clip.pcm.byteOffset, clip.pcm.length / 2)
    const segments = []
    let length = 0
    for (const part of segmentPcm(samples)) {
      signal?.throwIfAborted()
      const { text } = await model.transcribe(pcmToWav(part.samples))
      if (!text) continue
      length += text.length
      if (length > 8000) throw new VoiceError('transcript-limit', '转写结果过长，请缩短时间范围。')
      segments.push({ startMs: clip.startMs + part.startMs, endMs: clip.startMs + part.endMs, text })
    }
    return { engine, startMs: clip.startMs, endMs: clip.endMs, durationMs: info.durationMs,
      ...(endMs < info.durationMs ? { nextStartMs: endMs } : {}),
      text: segments.map(s => s.text).join('\n'), segments }
  }

  return { recording, transcribe, start, transcript, voices, synthesize, synthesis, task }
}
