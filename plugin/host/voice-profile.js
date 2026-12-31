// DSH user settings are separate from the shared media library.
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
const readingEngines = enginesFor('read').map(row => row.id)
const presetKeys = ['voiceId', 'modelId', 'speed']
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const validSpeed = n => Number.isFinite(n) && n >= 0.5 && n <= 2
const validVoice = id => typeof id === 'string' && id.length <= 100 && !/[\\/\s\u0000-\u001f]/.test(id)
const validModel = id => typeof id === 'string' && id.length <= 160 && !/[\u0000-\u001f]/.test(id)
const known = (id, ids) => ids.includes(id) || customModelId(id)
const invalid = () => { throw new VoiceError('invalid-voice-profile', '请检查声音设置中的引擎、音色和语速。') }

function presetFor(presets, id) {
  return { voiceId: id === 'piper' ? 'piper' : '', modelId: '', speed: 1, ...presets?.[id] }
}

// Native read-aloud and conversation never share a preset implicitly.
function mergePresets(previous, changes, engines) {
  if (!isObject(changes)) invalid()
  const presets = { ...previous }
  for (const [id, fields] of Object.entries(changes)) {
    if (!known(id, engines) || id === 'v5turbo' || !isObject(fields) ||
        Object.keys(fields).some(key => !presetKeys.includes(key))) invalid()
    const next = { ...presetFor(previous, id), ...fields }
    if (!validSpeed(next.speed) || !validVoice(next.voiceId) || !validModel(next.modelId)) invalid()
    if (id === 'piper' && ((next.voiceId && next.voiceId !== id) || next.modelId)) invalid()
    presets[id] = next
  }
  return presets
}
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
  readingPresets: Object.freeze({}),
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
    || (out.conversationEngine !== 'follow' && !known(out.conversationEngine, conversationEngines))
    || !known(out.inputEngine, inputEngines)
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
    || ![out.speed, out.turboSpeed].every(validSpeed)
    || ![out.voiceId, out.turboVoiceId].every(validVoice) || !validModel(out.modelId)) invalid()
  out.readingPresets = mergePresets({}, out.readingPresets, readingEngines)
  out.conversationPresets = mergePresets({}, value.conversationPresets ?? {}, conversationEngines)
  if (typeof value.endpointId === 'string' && /^[a-f0-9]{64}$/.test(value.endpointId)) out.endpointId = value.endpointId
  return out
}

// Keep the independent preset on disk. Resolve the active provider only for callers.
function effectiveVoice({ conversationPresets, ...current }, output) {
  const provider = current.conversationEngine
  if (provider === 'v5turbo') return { ...current, provider }
  if (provider !== 'follow') return { ...current, provider, ...presetFor(conversationPresets, provider) }
  if (output?.choice === 'v5turbo') {
    return { ...current, provider: 'v5turbo', voiceId: current.turboVoiceId, speed: current.turboSpeed, modelId: '' }
  }
  if (known(output?.choice, readingEngines)) {
    return { ...current, provider: output.choice, ...presetFor(current.readingPresets, output.choice) }
  }
  if (output?.choice === 'official' && output.selected === 'deepseek-tts' && output.voice) {
    return { ...current, provider: 'deepseek', voiceId: output.voice, speed: 1, modelId: '' }
  }
  return { ...current, provider: '', voiceId: '', speed: 1, modelId: '' }
}

export function createVoiceProfile(store, getOutput = () => undefined, setupHome) {
  const file = path.join(store.bootstrap, 'voice-profile.json')
  let localAsr = new AbortController()
  let writes = Promise.resolve()
  let initialEngine

  // Only a new DSH profile consults the shared setup choices. Keep revision 0
  // stable for the lifetime of a live conversation, even if setup runs again.
  async function firstEngine() {
    const prefs = await readJsonFile(path.join(setupHome, 'setup-preferences.json'))
    if (prefs?.version !== 1 || !Array.isArray(prefs.features) || !prefs.features.includes('conversation')) return defaultProfile.conversationEngine
    const selected = prefs.pinnedModels?.conversation
    // An installation preference alone never authorizes a remote provider.
    if (readingEngines.includes(selected) && selected !== 'configured') return selected
    if (customModelId(selected) && await store.registry?.get(selected, 'tts')) return selected
    return prefs.priority === 'light' ? 'piper' : defaultProfile.conversationEngine
  }

  async function read() {
    const saved = await readJsonFile(file)
    if (saved?.schemaVersion === 1 && Object.hasOwn(saved, 'conversationEngine')) {
      try {
        const settings = checkedProfile(saved)
        // Do not start automatic cloud playback that an old profile had blocked.
        if (saved.allowDeepSeekTts === false && effectiveVoice(settings, getOutput()).provider === 'deepseek') {
          settings.reply = 'off'
          settings.announce = false
        }
        return settings
      } catch { /* Keep local defaults on invalid preferences. */ }
    }
    if (saved === undefined && setupHome) {
      initialEngine ??= firstEngine()
      return { ...defaultProfile, conversationEngine: await initialEngine }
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

  function update(patch, { endpointId } = {}) {
    const save = writes.then(async () => {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)
        || Object.keys(patch).some(key => !Object.hasOwn(defaultProfile, key))) {
        throw new VoiceError('invalid-voice-profile', '声音设置格式不正确。')
      }
      const current = await read()
      if (current.revision !== patch.revision) {
        throw new VoiceError('voice-profile-changed', '其他窗口已更改声音设置，请刷新后再保存。', 409)
      }
      const values = { ...current, ...patch, revision: current.revision + 1 }
      if ('conversationEngine' in patch) values.endpointId = patch.conversationEngine === 'configured' ? endpointId : undefined
      if ('readingPresets' in patch) {
        values.readingPresets = mergePresets(current.readingPresets, patch.readingPresets, readingEngines)
      }
      if (values.conversationEngine !== 'v5turbo') {
        const changes = Object.fromEntries(presetKeys.filter(key => key in patch).map(key => [key, patch[key]]))
        if (Object.keys(changes).length) {
          values.conversationPresets = mergePresets(current.conversationPresets,
            { [values.conversationEngine]: changes }, conversationEngines)
        }
        Object.assign(values, { voiceId: current.voiceId, speed: current.speed, modelId: current.modelId })
      }
      const next = checkedProfile(values)
      // An existing selection can outlive an installation. Keep it visible
      // and fail on use, but never accept a missing or mistyped new entry.
      for (const [kind, id] of [['asr', patch.inputEngine], ['tts', patch.conversationEngine],
        ...Object.keys(patch.readingPresets ?? {}).map(id => ['tts', id])]) {
        if (customModelId(id) && !await store.registry?.get(id, kind)) {
          throw new VoiceError('model-unavailable', '语音引擎已移除或类型不匹配，请重新选择。', 409)
        }
      }
      const settings = await resolve(next)
      if (customModelId(patch.understanding) && !settings.customAudio) {
        throw new VoiceError('model-unavailable', '所选原声服务已移除或配置无效。', 409)
      }
      await writeJsonAtomic(file, next, { mode: 0o600 })
      if (current.localAsrPort !== next.localAsrPort || current.localAsrModel !== next.localAsrModel) {
        localAsr.abort(new VoiceError('local-asr-changed', '本机转写服务配置已更改，请重新开始。', 409))
        localAsr = new AbortController()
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

  return { get, update, localAsrSignal: () => localAsr.signal }
}
