// Stable IDs belong to engines. Follow/official are user choices, persona is a
// tool alias. One reference ID may be enabled for several local engines.
import { extensions, localSynthesis, sherpaAsr } from './model-catalog.js'

export const referenceLanguages = new Map([
  ['v5turbo', ['zh', 'en', 'ja', 'ko', 'yue']],
  ['indextts', ['zh', 'en', 'ja', 'es', 'ar']],
])

const synthesis = [
  { id: 'v5turbo', name: 'GPT-SoVITS V5 Turbo', uses: ['read', 'conversation', 'create'], references: true },
  ...localSynthesis.map(id => ({ id, name: extensions[id].name, uses: ['create'], extension: true, references: referenceLanguages.has(id) })),
  { id: 'system', name: 'Windows 系统声音', uses: ['create'] },
  { id: 'deepseek', name: 'DeepSeek 云端', uses: ['create'], cloud: true },
  { id: 'configured', uses: ['create'] },
]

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

export const LOCAL_ASR = { id: 'local-asr', name: '自定义本机转写服务', uses: ['dictate', 'transcribe'] }

const recognition = [
  { id: 'sensevoice', name: 'SenseVoice', uses: ['dictate', 'listen', 'transcribe'] },
  ...FUNASR_ENGINES.map(({ id, shortName }) => ({ id, name: shortName, uses: ['dictate', 'transcribe'], funasr: true })),
  ...sherpaAsr.map(id => ({ id, name: extensions[id].name, uses: ['dictate', 'listen', 'transcribe'], extension: true })),
  LOCAL_ASR,
  { id: 'deepseek', name: 'DeepSeek 云端', uses: ['listen', 'transcribe'], cloud: true },
]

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
    if (row.id === 'configured') return custom ? [{ ...row, name: custom.name, remote: custom.remote }] : []
    return [row]
  })
}

export function recognitionCatalog({ configured, remote }) {
  return recognition.map(row => row.funasr ? {
    ...row, configured, remote,
    // DSH dictation accepts local providers only. File transcription can
    // still use an explicitly configured remote FunASR service.
    uses: remote ? row.uses.filter(use => use !== 'dictate') : row.uses,
  } : row)
}
