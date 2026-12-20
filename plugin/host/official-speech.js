import { promises as fs } from 'node:fs'
import { inspectWav, pcmToWav } from './speech.js'
import { VoiceError } from './voice-profile.js'
import { observeSpeech } from './speech-observer.js'

const LOCAL_IDS = ['audio-workbench-sensevoice', 'sensevoice-local']
const MAX_AUDIO = 60 * 1024 * 1024 - 44
const signIn = '请先登录 DeepSeek 账号或在 DSH 配置可用的 DeepSeek API Key。'
const cloudError = {
  'sign-in-required': signIn,
  'api-key-invalid': 'DeepSeek API Key 无效，请检查 DSH 模型设置。',
  'quota-exceeded': 'DeepSeek 可用额度不足。',
  'service-unavailable': 'DeepSeek 语音服务不可用，请检查网络和服务地址。',
  'rate-limited': 'DeepSeek 语音请求过于频繁，请稍后再试。',
  'text-rejected': 'DeepSeek 未接受这段文本。',
  'invalid-audio': 'DeepSeek 未接受这段音频，请检查时长和格式。',
  timeout: 'DeepSeek 语音服务响应超时。',
}

function failure(error, signal) {
  signal?.throwIfAborted()
  if (error instanceof VoiceError) return error
  // Provider exceptions can include remote response bodies. Never surface them.
  return new VoiceError('speech-failed', cloudError[error?.code] || 'DeepSeek 语音处理失败，请检查 DSH 账号和网络。', 502)
}

function permittedLocal(item) {
  // Older versions did not expose a location. Only recognize their two known IDs.
  return item && LOCAL_IDS.includes(item.id) && [undefined, 'local', 'host-local'].includes(item.location)
}

export function pickProviderId(snapshot) {
  return LOCAL_IDS.find(id => snapshot?.providers?.some(p => p.id === id && permittedLocal(p))) || null
}

function unavailable(availability) {
  if (availability?.phase === 'ready') return ''
  return availability?.reason === 'sign-in-required' ? signIn : 'DeepSeek 语音服务尚未就绪，请检查 DSH 的账号和网络设置。'
}

export function createOfficialSpeech(ctx, profile, resources) {
  function prepare(service, id, signal, options, priority = 'transcription') {
    const load = () => service.prepare(id, options)
    return resources && LOCAL_IDS.includes(id) ? resources.cold('sensevoice', signal, load, priority) : load()
  }
  function snapshot() {
    return ctx?.get?.('speechToText')?.snapshot() || { providers: [] }
  }

  // Share preparation state with DSH so first use, source choice and
  // cancellation are presented by the existing microphone workflow.
  function localPreparation() {
    const service = ctx?.get?.('speechToText')
    const id = pickProviderId(service?.snapshot())
    if (!id) return
    const view = () => service.snapshot().providers.find(item => item.id === id && permittedLocal(item))
    const local = view()
    if (!local?.preparation) return
    const state = () => view()?.preparation || { phase: 'failed', message: '本地识别引擎已退出。' }
    return {
      setupEstimate: local.setupEstimate, downloadSources: local.downloadSources, languages: local.languages,
      preparation: {
        snapshot: state,
        subscribe(listener) {
          let last = JSON.stringify(state())
          return observeSpeech(service, () => {
            const next = JSON.stringify(state())
            if (last !== next) { last = next; listener() }
          })
        },
        prepare(options) { return prepare(service, id, options?.signal, options, 'realtime') },
        async cancel() { await service.cancelPreparation(id) },
      },
    }
  }

  async function recognitionStatus() {
    const info = snapshot().providers.find(p => p.id === 'deepseek-asr' && p.location === 'cloud')
    if (!info) return undefined
    const allowed = (await profile.get()).allowDeepSeekAsr
    const reason = unavailable(info.preparation)
    return {
      id: 'deepseek', name: 'DeepSeek 云端', variant: 'cloud', cloud: true, builtin: false,
      description: '录音将分段发送给 DeepSeek，按音频时长计费。语言自动识别。',
      languages: ['auto'], available: !reason, loaded: !reason, reason, allowed,
    }
  }

  async function recognition(engine, signal, priority = 'transcription') {
    const remote = engine === 'deepseek'
    if (remote) signal = await profile.cloudSignal('asr', signal)
    const service = ctx?.get?.('speechToText')
    const state = service?.snapshot()
    const providerId = remote ? 'deepseek-asr' : pickProviderId(state)
    const info = state?.providers.find(p => p.id === providerId)
    if (!info || (remote ? info.location !== 'cloud' : !permittedLocal(info))) {
      throw new VoiceError('speech-unavailable', remote ? '未加载 DeepSeek 识别服务。' : '本地 SenseVoice 未加载，录音未发送。', 409)
    }
    if (remote && unavailable(info.preparation)) throw new VoiceError('speech-unavailable', unavailable(info.preparation), 409)
    const check = p => p?.id === providerId && (remote ? p.location === 'cloud' : permittedLocal(p))
    return {
      service: !remote && resources ? {
        snapshot: () => service.snapshot(), prepare: id => prepare(service, id, signal, undefined, priority),
      } : service,
      providerId, signal, engine, name: remote ? 'DeepSeek ASR' : 'SenseVoiceSmall',
      // The bounded WAV scan and a single 28-second slice fit the inference budget.
      checkInput: () => resources?.check('inference', signal),
      async transcribe(audio, language = 'auto') {
        signal?.throwIfAborted()
        try {
          if (!service.snapshot().providers.some(check)) throw new VoiceError('provider-changed', '识别服务已变更，请重试。', 409)
          const spec = service.resolve({ audio, providerId, language: remote ? 'auto' : language })
          if (spec.provider && !check(spec.provider.info)) throw new VoiceError('provider-changed', '识别服务已变更，请重试。', 409)
          const cold = !remote && service.snapshot().providers.find(check)?.preparation?.phase === 'standby'
          if (!remote && !cold) await resources?.check('inference', signal)
          const result = cold && resources
            ? await resources.cold('sensevoice', signal, () => service.transcribe(spec, signal), priority)
            : await service.transcribe(spec, signal)
          signal?.throwIfAborted()
          return result
        } catch (error) {
          if (remote) throw failure(error, signal)
          throw error
        }
      },
    }
  }

  async function synthesisStatus() {
    const service = ctx?.get?.('textToSpeech')
    const state = service?.snapshot()
    const info = state?.providers?.find(p => p.id === 'deepseek-tts' && p.location === 'cloud')
    const allowed = (await profile.get()).allowDeepSeekTts
    const sampleRate = info?.audio?.sampleRate
    const reason = (!info || state.selected !== info.id || info.audio?.encoding !== 'pcm-s16le'
        || !Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 96000)
      ? '当前 DSH 没有可用的 DeepSeek 合成服务。' : unavailable(info.availability)
    const names = { stella: '海星 · 女声', tide: '暗潮 · 男声' }
    const voices = (info?.voices || []).map(id => ({ id, name: names[id] || id, language: 'auto' }))
    const maxTextLength = Math.min(5000, info?.maxCharacters || 5000)

    async function *stream({ text, voice, signal }) {
      if (reason) throw new VoiceError('tts-unavailable', reason, 409)
      signal = await profile.cloudSignal('tts', signal)
      let total = 0
      try {
        const spec = service.resolve({ text, voice })
        if (spec.provider?.info?.id !== 'deepseek-tts' || spec.provider.info.location !== 'cloud'
          || spec.provider.info.audio.sampleRate !== sampleRate || spec.voice !== voice) {
          throw new VoiceError('provider-changed', '合成服务已更改，请重新选择音色。', 409)
        }
        for await (const chunk of service.synthesize(spec, signal)) {
          signal.throwIfAborted()
          total += chunk.byteLength
          if (total > MAX_AUDIO) throw new VoiceError('audio-too-long', '合成音频超过 60 MiB。', 413)
          if (chunk.byteLength) yield Buffer.from(chunk)
        }
        signal.throwIfAborted()
        if (!total || total % 2) throw new VoiceError('invalid-pcm', '收到的音频为空或不完整。', 502)
      } catch (error) { throw failure(error, signal) }
    }
    return {
      mode: 'deepseek', label: 'DeepSeek 云端', source: 'dsh', configured: Boolean(info), available: !reason,
      allowed, remote: true, message: reason, models: [], speeds: [1], maxTextLength, voices, sampleRate, stream,
      async synthesize(request) {
        const chunks = []
        for await (const bytes of stream(request)) chunks.push(bytes)
        const pcm = Buffer.concat(chunks)
        const wav = pcmToWav(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2), sampleRate)
        await fs.writeFile(request.outputPath, wav, { signal: request.signal })
        return { info: inspectWav(wav), bytes: wav.length, engine: 'DeepSeek TTS' }
      },
    }
  }

  return { snapshot, prepare, localPreparation, recognitionStatus, recognition, synthesisStatus }
}
