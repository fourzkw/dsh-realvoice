import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { SAMPLE_RATE, BYTES_PER_SAMPLE } from './speech.js'
import { receive, validId } from './studio-assets.js'
import { recordingWav } from './recording-wav.js'
import { AUDIO_ATTACHMENT_ID, attachmentError, audioAttachments, canonicalAudio, withCanonicalAttachment } from './attachment-audio.js'
import { collectRecordings, ensureIgnored, readMeta, recordingDir, withRecordingLock } from './storage.js'

const MAX_IMPORT_BYTES = 500 * 1024 * 1024
const MAX_RECORDING_MS = 4 * 60 * 60 * 1000
const MAX_CANONICAL_BYTES = 44 + Math.ceil(MAX_RECORDING_MS / 1000) * SAMPLE_RATE * BYTES_PER_SAMPLE
export const IMPORT_LIMITS = Object.freeze({
  maxFileBytes: MAX_IMPORT_BYTES,
  maxDurationMs: MAX_RECORDING_MS,
  maxCanonicalBytes: MAX_CANONICAL_BYTES,
})

export class RecordingImportError extends Error {
  constructor(code, status, message) {
    super(message)
    this.code = code
    this.status = status
  }
}

export function publicRecording(recording, sessionId) {
  const { sessionId: _sessionId, attachmentSessionId, attachmentId, ...data } = recording
  return sessionId && attachmentId && attachmentSessionId === sessionId ? { ...data, attachmentId } : data
}

// Serialize legacy attachment imports by their original session and identifier.
export function withAttachmentImport(dataRoot, sessionId, attachmentId, use) {
  return withRecordingLock(dataRoot, `attachment:${sessionId}:${attachmentId}`, async () => {
    const existing = (await collectRecordings(dataRoot)).find((item) =>
      item.attachmentId === attachmentId && item.attachmentSessionId === sessionId)
    return use(existing)
  })
}

export async function importSessionAttachment(ctx, { dataRoot, session, sessionId }, id, signal, ffmpeg, store) {
  if (!AUDIO_ATTACHMENT_ID.test(id)) throw attachmentError('bad-attachment-id', '附件 ID 无效。', 400)
  const ref = audioAttachments(session, id)[0]
  if (!ref) throw attachmentError('attachment-not-found', '当前会话没有找到这份音频附件。', 404)
  return withAttachmentImport(dataRoot, sessionId, id, async (existing) => {
    signal?.throwIfAborted()
    if (existing) return publicRecording(existing, sessionId)
    return withCanonicalAttachment({ store, attachments: ctx.get('attachments'), ref, signal, limits: IMPORT_LIMITS, ffmpeg }, async (body, bytes) => {
      try {
        return await importRecording(dataRoot, sessionId, { body, signal, bytes, title: ref.name, attachmentId: id })
      } catch (error) {
        if (!(error instanceof RecordingImportError)) throw error
        throw attachmentError(error.code, '无法将附件导入录音库。', error.status)
      }
    })
  })
}

function checkSize(bytes) {
  if (!Number.isFinite(bytes)) return
  if (bytes > MAX_IMPORT_BYTES) throw new RecordingImportError('too-large', 413)
  if (bytes > MAX_CANONICAL_BYTES) throw new RecordingImportError('audio-too-long', 413)
}

async function writeWav(file, body, signal) {
  const reader = body.getReader()
  let total = 0
  try {
    while (true) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      checkSize(total)
      await file.writeFile(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

async function inspectRecording(file, signal, rawPeaks) {
  // Validate the actual file even if a legacy client supplied waveform peaks.
  const { size: total } = await file.stat()
  checkSize(total)
  const wav = await recordingWav(file, MAX_CANONICAL_BYTES).catch(error => {
    if (error.code === 'invalid-wav') throw new RecordingImportError('invalid-wav', 415)
    throw error
  })
  const peaks = parsePeaks(rawPeaks)
  return {
    sizeBytes: total, durationMs: Math.round(wav.seconds * 1000),
    peaks: peaks.length ? peaks : await wav.peaks(signal),
  }
}

export async function sharedRecording(dataRoot, id) {
  const row = validId(id) && await readMeta(dataRoot, id)
  if (!row || row.sessionId || row.attachmentSessionId) throw new RecordingImportError('recording', 404, '本库没有这份录音。')
  return row
}

export async function importRecordingAsset(store, studio, id, signal) {
  const dataRoot = store.bootstrap
  const meta = await sharedRecording(dataRoot, id)
  // Open lazily so a busy or cancelled import does not leak a file handle.
  async function* wav() {
    yield* createReadStream(path.join(recordingDir(dataRoot, id), 'audio.wav'), { signal })
  }
  return studio.upload({ dataRoot, sessionId: '' }, { name: path.parse(meta.title).name + '.wav', body: wav() }, signal)
}

// A high-fidelity source always stays in Studio. Only make a mono review
// copy for full transcription, sharing that copy across concurrent clients.
export async function importStudioRecording(store, studio, id, signal) {
  if (!validId(id)) throw new RecordingImportError('asset-id', 400, '请选择本库的原始素材。')
  signal?.throwIfAborted()
  const dataRoot = store.bootstrap
  return withRecordingLock(dataRoot, 'studio:' + id, async () => {
    const track = await studio.audio({ dataRoot, sessionId: '' }, id, signal)
    if (track.kind !== 'source') throw new RecordingImportError('source-required', 400, '请从原始素材创建转写副本。')
    const existing = (await collectRecordings(dataRoot)).find(row => row.studioAssetId === id)
    if (existing) return publicRecording(existing, '')
    return commitRecording(dataRoot, '', { signal, title: track.title, studioAssetId: id }, async target => {
      const ready = await canonicalAudio(track.file, target, { limits: IMPORT_LIMITS, signal })
      if (ready === track.file) await fs.copyFile(ready, target, fs.constants.COPYFILE_EXCL)
    })
  })
}

export function importUpload(dataRoot, { signal, title, body, bytes }) {
  if (!body) throw new RecordingImportError('empty-body', 400)
  if (bytes > MAX_IMPORT_BYTES) throw new RecordingImportError('too-large', 413)
  return commitRecording(dataRoot, '', { signal, title }, async target => {
    const raw = target + '.source'
    await receive(body, raw, MAX_IMPORT_BYTES, signal)
    const ready = await canonicalAudio(raw, target, { limits: IMPORT_LIMITS, signal })
    if (ready === raw) await fs.rename(raw, target)
    else await fs.unlink(raw)
  })
}

export async function importRecording(dataRoot, sessionId, { body, signal, bytes, peaks, title, attachmentId }) {
  checkSize(bytes)
  if (!body) throw new RecordingImportError('empty-body', 400)
  return commitRecording(dataRoot, sessionId, { signal, peaks, title, attachmentId }, async target => {
    const file = await fs.open(target, 'wx', 0o600)
    try { await writeWav(file, body, signal) }
    finally { await file.close() }
  })
}

// One commit point for file uploads, reviewed Studio assets and legacy PCM.
// The metadata file makes the recording visible only after validation.
async function commitRecording(dataRoot, sessionId, { signal, peaks, title, attachmentId, studioAssetId }, prepare) {
  signal?.throwIfAborted()
  const id = randomUUID()
  const dir = recordingDir(dataRoot, id)
  try {
    await ensureIgnored(dataRoot)
    await fs.mkdir(dir, { recursive: true })
  } catch {
    throw new RecordingImportError('data-dir-unwritable', 507, `无法写入数据目录：${dataRoot}`)
  }

  const partial = path.join(dir, '.audio.part')
  try {
    await prepare(partial)
    const file = await fs.open(partial, 'r')
    let audio
    try {
      audio = await inspectRecording(file, signal, peaks)
    } finally {
      await file.close()
    }
    await fs.rename(partial, path.join(dir, 'audio.wav'))
    const meta = {
      schemaVersion: 3, id, title: cleanTitle(title), ...audio,
      sampleRate: SAMPLE_RATE, channels: 1, bitsPerSample: 16,
      attachmentId: attachmentId || undefined,
      studioAssetId,
      attachmentSessionId: attachmentId ? sessionId : undefined,
      transcription: { status: 'none' },
      createdAt: new Date().toISOString(),
      revision: 1,
    }
    signal?.throwIfAborted()
    await fs.writeFile(path.join(dir, 'recording.json'), JSON.stringify(meta, null, 2), { flag: 'wx' })
    return publicRecording(meta, sessionId)
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)
    throw error
  }
}

function parsePeaks(raw) {
  if (!raw || raw.length > 20000) return []
  try {
    const values = JSON.parse(raw)
    if (!Array.isArray(values)) return []
    return values.slice(0, 512).map((value) => {
      const number = Number(value)
      return Number.isFinite(number) ? Math.min(1, Math.max(0, Math.round(number * 1000) / 1000)) : 0
    })
  } catch {
    return []
  }
}

function cleanTitle(raw) {
  const value = String(raw || '').replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return value.slice(0, 120) || '未命名录音'
}
