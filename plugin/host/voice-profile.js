/** User settings are separate from the shared recording and synthesis library.
 * Cloud permission is never accepted on a recognition or synthesis request.
 */
import path from 'node:path'
import { readJsonFile, writeJsonAtomic } from './storage.js'
import { customModelId, managedAudio } from './model-catalog.js'
import { enginesFor } from './engine-registry.js'

export class VoiceError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

const inputEngines = enginesFor('listen').map(row => row.id)
const conversationEngines = enginesFor('conversation').map(row => row.id)
export const gemmaModels = Object.freeze({
  e2b: 'Gemma 4 E2B',
  'e2b-qat': 'Gemma 4 E2B QAT',
  'e4b-qat': 'Gemma 4 E4B QAT',
})
export const defaultProfile = Object.freeze({
  schemaVersion: 1,
  revision: 0,
  conversationEngine: 'v5turbo',
  voiceId: '',
  modelId: '',
  speed: 1,
  // Read-aloud always has its own local preset, including in follow mode.
  turboVoiceId: '',
  turboSpeed: 1,
  inputEngine: 'sensevoice',
  reply: 'off',
  announce: false,
  interrupt: true,
  voiceMode: 'smart',
  voiceStop: false,
  mergeSpeech: true,
  silenceMs: 500,
  submitMs: 1200,
  sensitivity: 'normal',
  callPrompt: '通话时请用适合听的短句，先说结论。听到补充时，结合最新要求继续回答。',
  // Remember each first-use confirmation. DSH owns credentials and service readiness.
  allowDeepSeekAsr: false,
  allowDeepSeekTts: false,
  understanding: 'off',
  gemmaVariant: 'e2b',
  gemmaVramMiB: 3072,
  gemmaReserveMiB: 1024,
  localAudioPort: 8080,
  localAudioModel: 'local-audio',
  localAsrPort: 8129,
  localAsrModel: '',
  liveSounds: false,
})

function checkedProfile(value) {
  const out = {}
  const invalid = () => { throw new VoiceError('invalid-voice-profile', '请检查声音设置中的引擎、音色和语速。') }
  for (const [key, fallback] of Object.entries(defaultProfile)) {
    const field = Object.hasOwn(value, key) ? value[key] : fallback
    if (typeof field !== typeof fallback) invalid()
    out[key] = field
  }
  if (!Number.isInteger(out.localAsrPort) || out.localAsrPort < 1 || out.localAsrPort > 65535
    || (out.localAsrModel && !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(out.localAsrModel))) {
    throw new VoiceError('invalid-voice-profile', '请填写 1 至 65535 的本机转写端口和有效的模型名称。')
  }
  if (out.schemaVersion !== 1 || !Number.isSafeInteger(out.revision) || out.revision < 0
    || !['follow', ...conversationEngines].includes(out.conversationEngine)
    || !inputEngines.includes(out.inputEngine)
    || (!['off', 'local', ...managedAudio].includes(out.understanding) && !customModelId(out.understanding))
    || !Object.hasOwn(gemmaModels, out.gemmaVariant)
    || ![0, 1024, 1536, 2048, 3072, 4096, 6144, 8192].includes(out.gemmaVramMiB)
    || ![768, 1024, 1536, 2048, 3072, 4096].includes(out.gemmaReserveMiB)
    || !Number.isInteger(out.localAudioPort) || out.localAudioPort < 1 || out.localAudioPort > 65535
    || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(out.localAudioModel)
    || !['off', 'brief', 'full'].includes(out.reply)
    || !['smart', 'steer', 'queue'].includes(out.voiceMode)
    || !['low', 'normal', 'high'].includes(out.sensitivity)
    || ![350, 500, 700, 900].includes(out.silenceMs)
    || ![1000, 1200, 1600, 2200].includes(out.submitMs)
    || out.callPrompt.length > 800 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(out.callPrompt)
    || [out.speed, out.turboSpeed].some(speed => !Number.isFinite(speed) || speed < 0.5 || speed > 2)
    || [out.voiceId, out.turboVoiceId].some(id => id.length > 100 || /[\\/\s\u0000-\u001f]/.test(id))
    || out.modelId.length > 160 || /[\u0000-\u001f]/.test(out.modelId)) invalid()
  return out
}

// Keep the independent preset on disk. Resolve the active provider only for callers.
function effectiveVoice(current, output) {
  if (current.conversationEngine !== 'follow') return { ...current, provider: current.conversationEngine }
  if (output?.choice === 'v5turbo') {
    return { ...current, provider: 'v5turbo', voiceId: current.turboVoiceId, speed: current.turboSpeed, modelId: '' }
  }
  if (output?.choice === 'official' && output.selected === 'deepseek-tts' && output.voice) {
    return { ...current, provider: 'deepseek', voiceId: output.voice, speed: 1, modelId: '' }
  }
  return { ...current, provider: '', voiceId: '', speed: 1, modelId: '' }
}

export function createVoiceProfile(store, getOutput = () => undefined) {
  const file = path.join(store.bootstrap, 'voice-profile.json')
  const grants = { asr: new AbortController(), tts: new AbortController() }
  let localAsr = new AbortController()
  let writes = Promise.resolve()

  async function read() {
    const saved = await readJsonFile(file)
    if (saved?.schemaVersion === 1 && Object.hasOwn(saved, 'conversationEngine')) {
      try { return checkedProfile(saved) } catch { /* Invalid preferences never grant access. */ }
    }
    return { ...defaultProfile }
  }

  async function resolve(current) {
    const settings = effectiveVoice(current, getOutput())
    if (customModelId(current.understanding)) {
      const entry = await store.registry?.get(current.understanding, 'understanding')
      // Keep connection details on the Host. Never substitute the old local service.
      Object.defineProperty(settings, 'customAudio', { value: entry })
    }
    return settings
  }

  function update(patch) {
    const save = writes.then(async () => {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)
        || Object.keys(patch).some(key => !Object.hasOwn(defaultProfile, key))) {
        throw new VoiceError('invalid-voice-profile', '声音设置格式不正确。')
      }
      const current = await read()
      if (current.revision !== patch.revision) {
        throw new VoiceError('voice-profile-changed', '其他窗口已更改声音设置，请刷新后再保存。', 409)
      }
      const next = checkedProfile({ ...current, ...patch, revision: current.revision + 1 })
      const settings = await resolve(next)
      if (customModelId(patch.understanding) && !settings.customAudio) {
        throw new VoiceError('model-unavailable', '所选原声服务已移除或配置无效。', 409)
      }
      await writeJsonAtomic(file, next, { mode: 0o600 })
      if (current.localAsrPort !== next.localAsrPort || current.localAsrModel !== next.localAsrModel) {
        localAsr.abort(new VoiceError('local-asr-changed', '本机转写服务配置已更改，请重新开始。', 409))
        localAsr = new AbortController()
      }
      for (const [type, flag] of [['asr', 'allowDeepSeekAsr'], ['tts', 'allowDeepSeekTts']]) {
        if (current[flag] && !next[flag]) {
          grants[type].abort(new VoiceError('cloud-disabled', '用户已撤回发送确认。', 409))
          grants[type] = new AbortController()
        }
      }
      return settings
    })
    writes = save.catch(() => {})
    return save
  }

  async function get(revision) {
    await writes
    const current = await read()
    if (revision !== undefined && revision !== current.revision) {
      throw new VoiceError('voice-profile-changed', '声音设置已更改，请刷新后重试。', 409)
    }
    return resolve(current)
  }

  async function cloudSignal(type, signal) {
    // Pin the grant before the read so revocation also cancels a pending admission.
    const grant = grants[type].signal
    const current = await get()
    if (!(type === 'asr' ? current.allowDeepSeekAsr : current.allowDeepSeekTts)) {
      throw new VoiceError('cloud-disabled', type === 'asr'
        ? '尚未确认向 DeepSeek 发送音频。请在「录音与分析」选择 DeepSeek 云端，点击「开始转写」并确认。'
        : '尚未确认向 DeepSeek 发送文字。请在「语音合成」选择 DeepSeek 云端，点击「合成语音」并确认。', 403)
    }
    const combined = signal ? AbortSignal.any([signal, grant]) : grant
    combined.throwIfAborted()
    return combined
  }

  return { get, update, cloudSignal, localAsrSignal: () => localAsr.signal }
}
