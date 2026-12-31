// Audio leaves the private host only on an explicit selection. Neither a
// client-supplied path nor the original transcript is part of this operation.
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { audioAttachments, withAttachmentSource } from '../host/attachment-audio.js'
import { IMPORT_LIMITS } from '../host/recording-import.js'
import { readMeta, recordingDir, RECORDING_RE, resolveRoots } from '../host/storage.js'
import { json, readJson, sessionOf } from '../host/routes.js'
import { native } from './services.js'

const missing = () => json({ error: 'media-not-found', message: '音频不存在或当前会话无权访问。' }, 404)

export async function share(ctx, { store, tts }, call, request) {
  const { signal } = request
  const sessionId = sessionOf(request)
  const sessions = ctx.get('sessions')
  const session = sessionId && sessions?.get(sessionId)
  const count = new URL(request.url).searchParams.getAll('sessionId').length
  if (count && (count !== 1 || !session)) return missing()
  const current = () => !sessionId || sessions.get(sessionId) === session
  const data = await readJson(request)
  if (!data || typeof data !== 'object' || Object.keys(data).length !== 1 ||
      !['attachmentId', 'recordingId', 'synthesisId'].includes(Object.keys(data)[0])) return missing()

  async function transfer(file, title, permitted = current) {
    if (!permitted()) return missing()
    async function* stream() {
      for await (const chunk of createReadStream(file, { signal })) {
        if (!permitted()) throw Error('Session changed')
        yield chunk
      }
    }
    const name = encodeURIComponent(path.basename(title).toWellFormed())
    const res = await native(call, 'import?name=' + name, stream(), signal)
    return json(await res.json(), 201)
  }

  if (session && typeof data.attachmentId === 'string' && data.attachmentId) {
    const ref = audioAttachments(session, data.attachmentId)[0]
    if (!ref) return missing()
    const options = { store, ref, attachments: ctx.get('attachments'), limits: IMPORT_LIMITS, signal }
    return withAttachmentSource(options, file => transfer(file, ref.name,
      () => current() && audioAttachments(session, ref.attachmentId).length > 0))
  }

  const id = data.recordingId ?? data.synthesisId
  if (typeof id !== 'string' || !RECORDING_RE.test(id)) return missing()
  const { effective } = await resolveRoots(store)
  let file
  if (data.recordingId) {
    const meta = await readMeta(effective, id)
    if (!meta || sessionId && meta.attachmentSessionId && meta.attachmentSessionId !== sessionId) return missing()
    file = path.join(recordingDir(effective, id), 'audio.wav')
  } else {
    file = (await tts.audioFile(effective, sessionId, id))?.file
  }
  const stat = file && await fs.lstat(file).catch(() => null)
  if (!stat?.isFile() || stat.nlink !== 1 || path.relative(file, await fs.realpath(file))) return missing()
  // A title may contain text from a private conversation.
  return transfer(file, data.recordingId ? 'DSH 录音.wav' : 'DSH 配音.wav')
}
