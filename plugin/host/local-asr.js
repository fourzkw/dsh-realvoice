import { LOCAL_ASR } from './engine-registry.js'
import { VoiceError } from './voice-profile.js'

const configure = '请在「模型管理 → 语音识别」填写本机转写服务的端口和模型名称。'
const invalid = () => new VoiceError('local-asr-result', '本机转写服务应返回包含 text 字符串的 JSON。', 502)

// A compatible server need not implement /health or /models. Discovery and
// selecting a dictation provider only validate the saved settings.
export async function localAsrStatus(profile) {
  const { localAsrModel } = await profile.get()
  return {
    ...LOCAL_ASR, configured: Boolean(localAsrModel), available: Boolean(localAsrModel),
    languages: ['auto', 'zh', 'en', 'ja', 'ko', 'yue'],
    reason: localAsrModel ? null : configure,
    description: localAsrModel ? '使用本机 ' + localAsrModel + ' 分段识别，时间戳由工作台生成。' : configure,
  }
}

async function readText(response) {
  // Bound the decoded response too, including when Content-Length is absent.
  if (!response.body) throw invalid()
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > 1024 * 1024) throw invalid()
    chunks.push(chunk)
  }
  let result
  try { result = JSON.parse(Buffer.concat(chunks, size).toString('utf8')) }
  catch { throw invalid() }
  if (typeof result?.text !== 'string' || result.text.length > 40000) throw invalid()
  return result.text.trim()
}

export async function localRecognizer(profile, signal, row) {
  if (!row) {
    const current = profile.localAsrSignal()
    signal = signal ? AbortSignal.any([signal, current]) : current
  }
  const { localAsrPort, localAsrModel } = row ? { localAsrPort: row.port, localAsrModel: row.model } : await profile.get()
  const engine = row?.id || LOCAL_ASR.id
  signal.throwIfAborted()
  if (!localAsrModel) throw new VoiceError('local-asr-unconfigured', configure, 409)
  const url = 'http://127.0.0.1:' + localAsrPort + '/v1/audio/transcriptions'
  return {
    engine, providerId: 'asr:' + engine, name: row?.name || LOCAL_ASR.name + ' · ' + localAsrModel, signal,
    async transcribe(audio, language = 'auto') {
      signal.throwIfAborted()
      const body = new FormData()
      body.append('file', new Blob([audio], { type: 'audio/wav' }), 'audio.wav')
      body.append('model', localAsrModel)
      if (language && language !== 'auto') body.append('language', language)
      const timeout = AbortSignal.timeout(180_000)
      try {
        const response = await fetch(url, {
          method: 'POST', body, signal: AbortSignal.any([signal, timeout]), redirect: 'error',
        })
        if (!response.ok) {
          await response.body?.cancel()
          throw new VoiceError('local-asr-http', '本机转写服务返回 HTTP ' + response.status + '，请检查接口和模型名称。', 502)
        }
        const text = await readText(response)
        signal.throwIfAborted()
        return { text }
      } catch (error) {
        signal.throwIfAborted()
        if (timeout.aborted) throw new VoiceError('local-asr-timeout', '本机转写服务响应超时，请稍后重试。', 504)
        if (error instanceof VoiceError) throw error
        // Never expose a server body, request headers or audio in a saved error.
        throw new VoiceError('local-asr-unavailable', '无法连接本机转写服务，请检查服务是否已启动、端口是否正确。', 502)
      }
    },
  }
}
