import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export const RECORDING_RE = /^[0-9a-f-]{36}$/

function resolveDataRoot(configured) {
  if (typeof configured === 'string' && configured.trim() !== '') return path.resolve(configured)
  return path.join(os.homedir(), '.dsh', 'audio-workbench')
}

const WORKBENCH_DIR = '.audio-workbench'
const SETTINGS_SCHEMA = 2

export function createStore(config) {
  const bootstrap = resolveDataRoot(config?.dataRoot)
  return { bootstrap, file: path.join(bootstrap, 'settings.json') }
}

export async function writeSettings(store, dataDir) {
  await writeJsonAtomic(store.file, {
    schemaVersion: SETTINGS_SCHEMA,
    dataDir,
    updatedAt: new Date().toISOString(),
  })
}

export async function resolveRoots(store) {
  const raw = !store.fixed && await readJsonFile(store.file)
  const custom = typeof raw?.dataDir === 'string' && path.isAbsolute(raw.dataDir) ? path.resolve(raw.dataDir) : ''
  const effective = await realDirectory(custom || store.bootstrap)
  return { custom, effective, source: custom ? 'custom' : 'default', bootstrap: store.bootstrap }
}

async function realDirectory(dir) {
  if (!dir) return ''
  try {
    return await fs.realpath(dir)
  } catch (error) {
    // The first import or synthesis can create the library. Resolve the existing
    // parent now so junctions and Windows path casing don't change the task key.
    const parent = path.dirname(dir)
    if (error.code !== 'ENOENT' || parent === dir) return dir
    return path.join(await realDirectory(parent), path.basename(dir))
  }
}

// Keep transient media on the same volume as the Host configuration, even
// when the library is workspace-specific or the bootstrap is a junction.
export async function temporaryRoot(store) {
  if (!store?.bootstrap) return os.tmpdir()
  const root = path.join(store.bootstrap, 'tmp')
  await fs.mkdir(root, { recursive: true, mode: 0o700 })
  return fs.realpath(root)
}

/**
 * A workspace-local data directory must not show up as untracked files in the
 * project it lives in, so it carries its own ignore file.
 */
export async function ensureIgnored(root) {
  if (path.basename(root) !== WORKBENCH_DIR) return
  const file = path.join(root, '.gitignore')
  if (await fs.stat(file).catch(() => undefined)) return
  await fs.writeFile(file, '*\n', 'utf8').catch(() => undefined)
}

function recordingsDir(dataRoot) {
  return path.join(dataRoot, 'recordings')
}

export function recordingDir(dataRoot, id) {
  return path.join(recordingsDir(dataRoot), id)
}

async function readEntries(dir) {
  try {
    return await fs.readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
}

async function fileExists(file) {
  try {
    await fs.lstat(file)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

export async function collectRecordings(dataRoot) {
  const dir = recordingsDir(dataRoot)
  const recordings = []
  for (const entry of await readEntries(dir)) {
    if (!entry.isDirectory() || !RECORDING_RE.test(entry.name)) continue
    const meta = await readMeta(dataRoot, entry.name)
    if (meta) recordings.push(meta)
  }
  return recordings.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || a.id.localeCompare(b.id))
}

export async function validateDataDir(raw) {
  const value = String(raw ?? '').trim()
  if (value === '') return { ok: true, value: '' }
  if (value.length > 320) return { ok: false, error: 'path-too-long' }
  if (!path.isAbsolute(value)) return { ok: false, error: 'path-not-absolute' }
  const resolved = path.resolve(value)
  const stat = await fs.stat(resolved).catch(() => undefined)
  if (stat && !stat.isDirectory()) return { ok: false, error: 'not-a-directory' }
  if (!stat) {
    try {
      await fs.mkdir(resolved, { recursive: true })
    } catch {
      return { ok: false, error: 'cannot-create' }
    }
  }
  const probe = path.join(resolved, `.audio-workbench-probe-${randomUUID()}`)
  try {
    await fs.writeFile(probe, 'ok')
    await fs.rm(probe, { force: true })
  } catch {
    return { ok: false, error: 'not-writable' }
  }
  return { ok: true, value: await realDirectory(resolved) }
}

export async function readMeta(dataRoot, id) {
  const meta = await readJsonFile(path.join(recordingDir(dataRoot, id), 'recording.json'))
  if (meta?.id !== id) return
  normalizeEngine(meta.transcription)
  return meta
}

// Older external runs updated providerId but could retain the previous engineId.
function normalizeEngine(status) {
  if (typeof status?.providerId === 'string' && status.providerId.startsWith('asr:') && status.providerId.length > 4) {
    status.engineId = status.providerId.slice(4)
  }
}

export async function saveMeta(dataRoot, id, meta) {
  meta.revision = Number(meta.revision || 1) + 1
  await writeJsonAtomic(path.join(recordingDir(dataRoot, id), 'recording.json'), meta)
}

// Replace the summary as a unit. Mixing fields from two runs leaves stale
// engine IDs, errors and segment counts on failed or silent retranscriptions.
export function transcriptionSummary(transcript) {
  const { status, providerId, engineId, engine, language, textRevision, createdAt, updatedAt, error } = transcript
  return {
    status, providerId, engineId, engine, language, textRevision, startedAt: createdAt, updatedAt,
    segmentCount: transcript.segments?.length || 0, ...(error ? { error } : {}),
  }
}

export async function saveTranscriptionStatus(dataRoot, id, transcript) {
  const meta = await readMeta(dataRoot, id)
  if (!meta) return
  meta.transcription = transcriptionSummary(transcript)
  await saveMeta(dataRoot, id, meta)
}

export async function readTranscript(dataRoot, id) {
  const transcript = await readJsonFile(path.join(recordingDir(dataRoot, id), 'transcript.json'))
  normalizeEngine(transcript)
  return transcript
}

export async function saveTranscript(dataRoot, id, transcript) {
  await writeJsonAtomic(path.join(recordingDir(dataRoot, id), 'transcript.json'), transcript)
  await saveTranscriptionStatus(dataRoot, id, transcript)
}

const recordingQueues = new Map()

export function withRecordingLock(dataRoot, id, operation) {
  const key = path.join(dataRoot, id)
  const previous = recordingQueues.get(key) || Promise.resolve()
  const run = previous.then(operation)
  const tail = run.then(() => undefined, () => undefined)
  recordingQueues.set(key, tail)
  return run.finally(() => {
    if (recordingQueues.get(key) === tail) recordingQueues.delete(key)
  })
}

// ---------------------------------------------------------------------------
// Text-to-speech history and the user-level voice library

const VOICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/
const VOICE_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/
const TTS_STATUSES = new Set(['running', 'done', 'failed', 'cancelled', 'interrupted'])

export function ttsDir(dataRoot) {
  return path.join(dataRoot, 'tts')
}

export function withHistoryLock(dataRoot, action) {
  return withRecordingLock(dataRoot, 'tts-history', action)
}

function validHistoryRow(row) {
  return typeof row?.id === 'string' && RECORDING_RE.test(row.id)
}

export async function readTtsHistory(dataRoot) {
  const file = path.join(ttsDir(dataRoot), 'history.json')
  const data = await readJsonFile(file)
  if (Array.isArray(data?.records)) return data.records.filter(validHistoryRow)
  // A damaged history must never be treated as an empty library.
  if (await fileExists(file)) throw new Error('无法读取合成历史，请检查资料库中的 tts/history.json。')
  return []
}

export async function saveTtsHistory(dataRoot, records) {
  await writeJsonAtomic(path.join(ttsDir(dataRoot), 'history.json'), { schemaVersion: 2, records })
}

export function voiceLibraryFile(store) {
  return path.join(store.bootstrap, 'voices.json')
}

/**
 * Custom voices live above the recording directory so switching the recording
 * location never moves or hides a trained voice.
 */
export async function readVoiceLibrary(store) {
  const data = await readJsonFile(voiceLibraryFile(store))
  const voices = Array.isArray(data?.voices)
    ? data.voices.map(cleanVoice).filter(Boolean).slice(0, 200)
    : []
  return { schemaVersion: 2, voices }
}

export async function saveVoiceLibrary(store, library) {
  const voices = Array.isArray(library?.voices) ? library.voices.map(cleanVoice).filter(Boolean).slice(0, 200) : []
  await writeJsonAtomic(voiceLibraryFile(store), { schemaVersion: 2, voices })
  return { schemaVersion: 2, voices }
}

function cleanVoice(value) {
  if (!value || typeof value !== 'object') return null
  const id = typeof value.id === 'string' ? value.id.trim() : ''
  if (!VOICE_ID_RE.test(id)) return null
  const versions = Array.isArray(value.versions)
    ? value.versions.map(cleanVoiceVersion).filter(Boolean).slice(0, 20)
    : []
  const currentVersions = {}
  const requested = value.currentVersions && typeof value.currentVersions === 'object'
    ? value.currentVersions
    : {}
  const legacyTts = typeof value.currentVersionId === 'string' ? value.currentVersionId : ''
  for (const capability of ['tts', 'singing-vc']) {
    const requestedId = cleanLabel(requested[capability], 100)
      || (capability === 'tts' ? legacyTts : '')
    const selected = versions.find((item) =>
      item.id === requestedId && item.status === 'ready' && item.capabilities.includes(capability))
      || versions.find((item) => item.status === 'ready' && item.capabilities.includes(capability))
    if (selected) currentVersions[capability] = selected.id
  }
  return {
    id,
    name: cleanLabel(value.name, 80) || id,
    language: cleanLabel(value.language, 20) || 'zh',
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : undefined,
    currentVersionId: currentVersions.tts || undefined,
    currentVersions,
    versions,
  }
}

function cleanVoiceVersion(value) {
  if (!value || typeof value !== 'object') return null
  const id = typeof value.id === 'string' ? value.id.trim() : ''
  if (!VOICE_VERSION_RE.test(id)) return null
  const status = ['training', 'ready', 'failed', 'disabled'].includes(value.status) ? value.status : 'disabled'
  const declared = Array.isArray(value.capabilities)
    ? value.capabilities.filter((item) => item === 'tts' || item === 'singing-vc')
    : []
  const capabilities = declared.length > 0
    ? [...new Set(declared)]
    : [value.engine === 'rvc' ? 'singing-vc' : 'tts']
  return {
    id,
    label: cleanLabel(value.label, 60) || id,
    status,
    engine: cleanLabel(value.engine, 60) || undefined,
    baseModel: cleanLabel(value.baseModel, 80) || undefined,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : undefined,
    capabilities,
    modelPath: cleanAbsolutePath(value.modelPath),
    indexPath: cleanAbsolutePath(value.indexPath),
    sampleRate: Number.isFinite(Number(value.sampleRate)) ? Math.round(Number(value.sampleRate)) : undefined,
    f0: typeof value.f0 === 'boolean' ? value.f0 : undefined,
    rvcVersion: cleanLabel(value.rvcVersion, 20) || undefined,
    voiceId: Number.isFinite(Number(value.voiceId)) ? Math.round(Number(value.voiceId)) : undefined,
    description: cleanLabel(value.description, 300) || undefined,
  }
}

function cleanAbsolutePath(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > 4096 || /[\u0000\r\n]/.test(text) || !path.isAbsolute(text)) return undefined
  return path.resolve(text)
}

function cleanLabel(value, max) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

export { TTS_STATUSES }

export async function readJsonFile(file) {
  try {
    const text = await fs.readFile(file, 'utf8')
    return JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return undefined
  }
}

export async function writeJsonAtomic(file, value, options) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, JSON.stringify(value, null, 2), options)
    // Windows file viewers and concurrent readers can briefly hold a sharing
    // lock. Retry the same atomic rename, never unlink the committed file.
    const pauses = [15, 35, 75, 150, 300]
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(temporary, file)
        break
      } catch (error) {
        const locked = error.code === 'EBUSY' || (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code))
        if (!locked || attempt === pauses.length) throw error
        await delay(pauses[attempt])
      }
    }
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}
