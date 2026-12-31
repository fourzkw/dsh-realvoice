import { promises as fs } from 'node:fs'
import { temporaryRoot } from './storage.js'
import path from 'node:path'
import { parseCanonicalWav, SAMPLE_RATE } from './speech.js'
import { VoiceError } from './voice-profile.js'
import { pickProviderId } from './official-speech.js'
import { customModelId, sherpaAsr } from './model-catalog.js'
import { FUNASR_ENGINES, LOCAL_ASR, TTS_IDS } from './engine-registry.js'
import { AsrError, localAsrHttp } from './asr-engine.js'
import { createModelWarmups, localWarmups } from './model-warmup.js'
import { pcmDataOf } from './dialogue.js'

// DSH advertises one fixed PCM format per provider. Most local engines
// return a complete WAV instead. Convert in small blocks without a second
// full-length audio buffer, a decoder process or files in the library.
export const nativeSampleRate = 48000
function *nativePcm(audio, signal) {
  const { data, info: { channels, sampleRate } } = pcmDataOf(audio)
  const frames = data.length / (2 * channels)
  const count = Math.max(1, Math.round(frames * nativeSampleRate / sampleRate))
  const sample = channels === 1 ? i => data.readInt16LE(2 * i)
    : i => (data.readInt16LE(4 * i) + data.readInt16LE(4 * i + 2)) / 2
  for (let start = 0; start < count; start += 4800) {
    signal.throwIfAborted()
    const end = Math.min(count, start + 4800)
    if (channels === 1 && sampleRate === nativeSampleRate) {
      yield data.subarray(start * 2, end * 2)
      continue
    }
    const chunk = Buffer.allocUnsafe((end - start) * 2)
    for (let i = start; i < end; i++) {
      // Derive the position from the absolute frame to avoid drift across blocks.
      const position = i * sampleRate / nativeSampleRate
      const left = Math.floor(position)
      const a = sample(left), b = sample(Math.min(frames - 1, left + 1))
      chunk.writeInt16LE(Math.round(a + (b - a) * (position - left)), (i - start) * 2)
    }
    yield chunk
  }
}

export function createNativeEngines({ store, tts, asr, speech, profile, models, waitForProvider }) {
  const catalog = kind => kind === 'tts' ? tts.catalog() : asr.catalog()
  async function preset(engine) {
    const saved = await profile.get()
    return engine === 'v5turbo' ? { voiceId: saved.turboVoiceId, speed: saved.turboSpeed }
      : saved.readingPresets?.[engine] || { voiceId: '', speed: 1 }
  }
  async function check(engine, kind) {
    if (!kind) kind = TTS_IDS.includes(engine) || (customModelId(engine) && await store.registry?.get(engine, 'tts')) ? 'tts' : 'asr'
    if (kind === 'asr') return asr?.check && engine !== 'sensevoice' ? asr.check(engine) : checkAsr(engine)
    const { engine: status, presets, voices = presets } = await tts.voices(engine)
    if (status.remote) throw new VoiceError('local-only', '原生朗读仅支持本机引擎。', 409)
    const turbo = engine === 'v5turbo'
    if (!status.available) throw new VoiceError(turbo ? 'turbo-unavailable' : 'tts-unavailable', status.message, 409)
    const { voiceId, modelId } = await preset(engine)
    if (!voices.length || (voiceId && !voices.some(v => v.id === voiceId))) {
      throw new VoiceError(turbo ? 'turbo-voice' : 'tts-bad-voice', '朗读音色不可用，请在「DSH 语音」中重新选择。', 409)
    }
    if (modelId && !status.models?.includes(modelId)) {
      throw new VoiceError('tts-bad-model', '朗读模型不可用，请重新选择。', 409)
    }
  }
  async function checkAsr(engine, signal) {
    if (engine === 'sensevoice') {
      if (!pickProviderId(speech.snapshot())) throw new VoiceError('speech-unavailable', '未加载本地 SenseVoice。', 409)
      return
    }
    const custom = customModelId(engine) ? await asr.custom(engine) : undefined
    if (custom?.managed || sherpaAsr.includes(engine)) {
      const reader = await asr.managedRecognizer(engine, signal, true)
      return signal ? reader : undefined
    }
    if (engine === LOCAL_ASR.id || custom?.runtime === 'http') {
      if (signal) return asr.localRecognizer(signal, custom)
      if (!custom) await asr.localRecognizer()
      return
    }
    // File-based bridges need a temporary WAV. Do not probe an unrelated
    // bridge for a missing registry entry, or a remote one for microphone use.
    if (custom?.runtime === 'command') return
    if (FUNASR_ENGINES.some(row => row.id === engine)) {
      const status = await asr.status(false, signal, { selected: engine, localOnly: true })
      const row = status.engines?.find(item => item.id === engine)
      if (!row?.managed && status.mode === 'http' && !localAsrHttp(status.values)) {
        throw new VoiceError('local-only', '听写和语音对话仅支持本机 FunASR 服务。', 409)
      }
      if (row?.available) return
    }
    throw new VoiceError('asr-unavailable', '请先在「模型管理」配置并检查所选识别模型。', 409)
  }
  async function listen(engine, { audio, language }, signal) {
    signal.throwIfAborted()
    if (audio.byteLength > 44 + 10 * 60 * SAMPLE_RATE * 2) throw new VoiceError('too-long', '请分段听写。', 413)
    const samples = parseCanonicalWav(audio)
    if (engine === 'sensevoice') {
      const reader = await speech.recognition(engine, signal, 'realtime')
      await waitForProvider(reader.service, reader.providerId, signal, {})
      return reader.transcribe(audio, language)
    }
    const start = performance.now()
    const reader = await checkAsr(engine, signal)
    signal.throwIfAborted()
    if (reader) {
      const { text } = await reader.transcribe(audio, language)
      signal.throwIfAborted()
      return { text, audioSeconds: samples.length / SAMPLE_RATE, inferenceSeconds: (performance.now() - start) / 1000 }
    }
    const dir = await fs.mkdtemp(path.join(await temporaryRoot(store), 'realvoice-'))
    try {
      const audioPath = path.join(dir, 'input.wav')
      await fs.writeFile(audioPath, audio, { flag: 'wx', mode: 0o600, signal })
      const result = await asr.transcribe({ engine, language, audioPath, signal, localOnly: true, realtime: true })
      signal.throwIfAborted()
      return {
        text: result.text || result.segments.map(s => s.text).join(' '),
        audioSeconds: samples.length / SAMPLE_RATE, inferenceSeconds: (performance.now() - start) / 1000,
      }
    } catch (error) {
      signal.throwIfAborted()
      // Bridge diagnostics can contain arbitrary stderr or HTTP bodies.
      if (!(error instanceof AsrError)) throw error
      if (error.code === 'asr-empty' && error.status === 422) {
        return { text: '', audioSeconds: samples.length / SAMPLE_RATE, inferenceSeconds: (performance.now() - start) / 1000 }
      }
      throw new VoiceError('asr-failed', '所选识别模型处理失败，请检查本机服务或模型配置。', 502)
    } finally {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 })
    }
  }
  async function *speak(text, signal, provider = 'v5turbo') {
    signal.throwIfAborted()
    const { voiceId, speed, modelId } = await preset(provider)
    const input = { provider, text, voiceId, speed, localOnly: true, ...(modelId && { modelId }) }
    const result = await tts.speak(null, input, signal)
    signal.throwIfAborted()
    if (result.audio) return yield * nativePcm(result.audio, signal)
    if (!result.stream || result.sampleRate !== nativeSampleRate) throw new VoiceError('bad-pcm', '朗读引擎返回的音频格式无效。')
    yield * result.stream
  }
  const warmups = createModelWarmups(localWarmups({ tts, speech, asr, models }), profile)
  return { catalog, check, listen, speak, warmups,
    localPreparation: speech?.localPreparation, bootstrap: store.bootstrap }
}
