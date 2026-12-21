import { promises as fs } from 'node:fs'
import { temporaryRoot } from './storage.js'
import path from 'node:path'
import { parseCanonicalWav, SAMPLE_RATE } from './speech.js'
import { VoiceError } from './voice-profile.js'
import { pickProviderId } from './official-speech.js'
import { sherpaAsr } from './model-catalog.js'
import { LOCAL_ASR } from './engine-registry.js'
import { createModelWarmups, localWarmups } from './model-warmup.js'

export function createNativeEngines({ store, tts, asr, speech, profile, models, waitForProvider }) {
  async function check(engine) {
    if (engine === 'v5turbo') {
      const { engine: status, presets } = await tts.voices('v5turbo')
      if (!status.available) throw new VoiceError('turbo-unavailable', status.message, 409)
      const { turboVoiceId } = await profile.get()
      if (turboVoiceId && !presets.some(v => v.id === turboVoiceId)) {
        throw new VoiceError('turbo-voice', '朗读音色已停用或失效，请重新选择 V5 Turbo 音色。', 409)
      }
    } else if (engine === 'sensevoice') {
      if (!pickProviderId(speech.snapshot())) throw new VoiceError('speech-unavailable', '未加载本地 SenseVoice。', 409)
    } else if (sherpaAsr.includes(engine)) {
      await asr.managedRecognizer(engine)
    } else if (engine === LOCAL_ASR.id) {
      await asr.localRecognizer()
    } else {
      const status = await asr.status()
      if (!status.engines?.some(e => e.id === engine && e.available)) {
        throw new VoiceError('asr-unavailable', '请先在「模型管理」配置并检查识别模型。', 409)
      }
      if (!status.engines.some(e => e.id === engine && e.managed) && status.mode === 'http' && !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(status.values.baseUrl).hostname)) {
        throw new VoiceError('local-only', '原生听写仅支持本机 FunASR 服务。', 409)
      }
    }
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
    if (engine === LOCAL_ASR.id || sherpaAsr.includes(engine)) {
      const reader = engine === LOCAL_ASR.id ? await asr.localRecognizer(signal) : await asr.managedRecognizer(engine, signal, true)
      const { text } = await reader.transcribe(audio, language)
      return { text, audioSeconds: samples.length / SAMPLE_RATE, inferenceSeconds: (performance.now() - start) / 1000 }
    }
    await check(engine)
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
    } finally {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 })
    }
  }
  async function *speak(text, signal) {
    const { turboVoiceId: voiceId, turboSpeed: speed } = await profile.get()
    const result = await tts.speak(null, { provider: 'v5turbo', text, voiceId, speed }, signal)
    if (!result.stream || result.sampleRate !== 48000) throw new VoiceError('bad-pcm', 'V5 Turbo 返回的音频格式无效。')
    yield * result.stream
  }
  const warmups = createModelWarmups(localWarmups({ tts, speech, asr, models }), profile)
  return { check, listen, speak, warmups,
    localPreparation: speech?.localPreparation, bootstrap: store.bootstrap }
}
