// Stable IDs belong to engines. Follow/official are user choices, persona is a
// tool alias. One reference ID may be enabled for several local engines.
import { extensions, localSynthesis, sherpaAsr } from './model-catalog.js'

export const referenceLanguages = new Map([
  ['v5turbo', ['zh', 'en', 'ja', 'ko', 'yue']],
  ['indextts', ['zh', 'en', 'ja', 'es', 'ar']],
])

// Uses follow the adapter protocol and its trust boundary. Streaming is an
// optimization, not a prerequisite for a conversation or native read-aloud.
export function engineFeatures(kind, runtime, { remote, cloud, speed } = {}) {
  if (kind === 'understanding') return { uses: ['understanding'] }
  if (kind === 'asr') {
    const uses = remote ? ['transcribe'] : cloud ? ['listen', 'transcribe'] : ['dictate', 'listen', 'transcribe']
    const latency = ['sensevoice', 'zipformer'].includes(runtime) ? 'low'
      : ['nano', 'command'].includes(runtime) ? 'high' : 'unknown'
    return { uses, capabilities: { latency } }
  }
  // Native providers register as host-local. Cloud voices remain selectable
  // through the host's own provider or explicitly in the conversation.
  const uses = remote || cloud ? ['conversation', 'create'] : ['read', 'conversation', 'create']
  const latency = ['piper', 'system', 'v5turbo'].includes(runtime) ? 'low'
    : ['indextts', 'command'].includes(runtime) ? 'high' : 'unknown'
  return { uses, capabilities: {
    streaming: runtime === 'v5turbo' || cloud === true,
    speed: speed ?? !cloud, playbackSpeed: !!cloud, cloning: referenceLanguages.has(runtime), latency,
  } }
}

const synthesis = [
  { id: 'v5turbo', name: 'GPT-SoVITS V5 Turbo', references: true },
  ...localSynthesis.map(id => ({ id, name: extensions[id].name, extension: true, references: referenceLanguages.has(id) })),
  { id: 'system', name: 'Windows 系统声音' },
  { id: 'deepseek', name: 'DeepSeek 云端', cloud: true },
  { id: 'configured' },
].map(row => ({ ...row, ...engineFeatures('tts', row.id, row) }))

export const FUNASR_ENGINES = Object.freeze([
  {
    id: 'paraformer',
    name: 'SeACo-Paraformer-large',
    variant: 'paraformer', shortName: 'Paraformer',
    description: '中文主力：准确率高、带标点与 VAD，约 80x 实时，4 GB 级显存。',
    languages: ['zh', 'en', 'auto'],
  },
  {
    id: 'nano',
    name: 'Fun-ASR-Nano-2512',
    variant: 'nano', shortName: 'Fun-ASR-Nano',
    description: '质量优先：英文专名更准，约 6x 实时，显存约 3 GB。',
    languages: ['zh', 'en', 'auto'],
  },
])

export const LOCAL_ASR = { id: 'local-asr', name: '自定义本机转写服务', ...engineFeatures('asr', 'http') }

const recognition = [
  { id: 'sensevoice', name: 'SenseVoice' },
  ...FUNASR_ENGINES.map(({ id, shortName }) => ({ id, name: shortName, funasr: true })),
  ...sherpaAsr.map(id => ({ id, name: extensions[id].name, extension: true })),
  LOCAL_ASR,
  { id: 'deepseek', name: 'DeepSeek 云端', cloud: true },
].map(row => ({ ...row, ...engineFeatures('asr', row.id, row) }))

export const TTS_IDS = Object.freeze(synthesis.map(row => row.id))
export const ASR_IDS = Object.freeze(recognition.map(row => row.id))
export function enginesFor(use) {
  return [...synthesis, ...recognition].filter(row => row.uses.includes(use))
}

export function nativeChoices(use) {
  return Object.fromEntries(enginesFor(use).map(row => [row.id, row.name]))
}

// Discovery only reads configuration. It must never
// start a worker, fetch an external URL or disclose connection settings.
export function synthesisCatalog({ custom, windows = process.platform === 'win32' }) {
  return synthesis.flatMap(row => {
    if (row.id === 'system' && !windows) return []
    if (row.id === 'configured') return custom ? [{ ...row, name: custom.name, remote: custom.remote,
      ...(custom.remote && { endpointId: custom.endpointId }),
      ...engineFeatures('tts', custom.mode, custom) }] : []
    return [row]
  })
}

export function recognitionCatalog({ configured, remote }) {
  return recognition.map(row => row.funasr ? {
    ...row, configured, remote,
    ...engineFeatures('asr', row.id, { remote }),
  } : row)
}
