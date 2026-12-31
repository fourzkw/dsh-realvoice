import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, promises as fs } from 'node:fs'
import { temporaryRoot } from './storage.js'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { BYTES_PER_SAMPLE, SAMPLE_RATE } from './speech.js'

export const AUDIO_ATTACHMENT_ID = /^[A-Za-z0-9:_-]{1,200}$/

export function audioAttachments(session, onlyId) {
  const items = new Map()
  for (const event of session?.snapshotEvents?.() || []) {
    if (event.type !== 'user/message' || !Array.isArray(event.data?.content)) continue
    for (const block of event.data.content) {
      if (block?.type !== 'file') continue
      const ref = block.attachment
      if (!AUDIO_ATTACHMENT_ID.test(ref?.attachmentId || '') || (onlyId && ref.attachmentId !== onlyId)) continue
      if (!/\.(wav|mp3|m4a|aac|ogg|oga|flac|webm|mp4)$/i.test(ref.name || '')) continue
      if (!items.has(ref.attachmentId)) items.set(ref.attachmentId, ref)
    }
  }
  return [...items.values()]
}

export function attachmentError(code, message, status) {
  return Object.assign(new Error(message), { code, status })
}

export async function withAttachmentSource({ attachments, ref, signal, limits, store }, use) {
  const { maxFileBytes } = limits
  const version = createHash('sha256')
  if (Number(ref.bytes) > maxFileBytes) throw attachmentError('too-large', '附件超过 500 MiB。', 413)
  if (typeof attachments?.readFileStream !== 'function' && typeof attachments?.fileHostPath !== 'function') {
    throw attachmentError('attachment-store-unavailable', '当前宿主无法读取会话附件。', 503)
  }

  signal?.throwIfAborted()
  const dir = await fs.mkdtemp(path.join(await temporaryRoot(store), 'aw-attachment-'))
  try {
    const source = path.join(dir, 'source')
    let bytes = 0
    let stream
    if (typeof attachments.readFileStream === 'function') {
      stream = attachments.readFileStream(ref, signal)
    } else {
      const sourcePath = attachments.fileHostPath(ref)
      if (sourcePath) stream = createReadStream(sourcePath)
    }
    if (!stream) throw attachmentError('attachment-unavailable', '附件文件不可用。', 404)
    await pipeline(stream, async function* (chunks) {
      for await (const chunk of chunks) {
        bytes += chunk.byteLength
        if (bytes > maxFileBytes) throw attachmentError('too-large', '附件超过 500 MiB。', 413)
        version.update(chunk)
        yield chunk
      }
    }, createWriteStream(source, { flags: 'wx', mode: 0o600 }), { signal })
    if (bytes <= 44) throw attachmentError('invalid-audio', '附件为空或音频已损坏。', 415)
    if (Number.isFinite(ref.bytes) && ref.bytes !== bytes) throw attachmentError('attachment-changed', '附件大小发生变化，请重新读取。', 409)
    return await use(source, bytes, version.digest('base64url'), dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)
  }
}

export async function withCanonicalAttachment(options, use) {
  return withAttachmentSource(options, async (source, _, _version, dir) => {
    const file = await canonicalAudio(source, path.join(dir, 'audio.wav'), options)
    return use(Readable.toWeb(createReadStream(file)), (await fs.stat(file)).size)
  })
}

// All inputs use the same PCM layout. Return a valid original as-is, including
// on a machine without FFmpeg. Never change or move the caller's source here.
export async function canonicalAudio(source, target, { signal, limits, ffmpeg }) {
  signal?.throwIfAborted()
  let file = source
  const handle = await fs.open(source, 'r')
  try {
    const header = Buffer.alloc(44)
    const { size } = await handle.stat()
    if ((await handle.read(header)).bytesRead !== 44 || !isCanonicalWav(header, size - 44)) file = target
  } finally {
    await handle.close()
  }
  if (file !== source) await decodeAudio(ffmpeg, source, file, limits.maxDurationMs, signal)
  if ((await fs.stat(file)).size > limits.maxCanonicalBytes) throw attachmentError('audio-too-long', '音频超过 4 小时。', 413)
  signal?.throwIfAborted()
  return file
}

export async function decodeAudio(command, source, target, maxDurationMs, signal) {
  await new Promise((resolve, reject) => {
    const child = spawn(command || 'ffmpeg', [
      '-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'wav,mp3,mov,aac,ogg,flac,matroska,webm',
      '-i', source, '-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '1', '-ar', String(SAMPLE_RATE),
      '-c:a', 'pcm_s16le', '-fflags', '+bitexact', '-flags:a', '+bitexact', '-map_metadata', '-1',
      '-t', String(maxDurationMs / 1000 + 1), '-f', 'wav', target,
    ], { windowsHide: true, stdio: 'ignore', signal, timeout: 5 * 60 * 1000, shell: false })
    let launchError
    child.once('error', (error) => { launchError = error })
    child.once('close', (code) => {
      if (signal?.aborted) return reject(signal.reason)
      if (launchError) {
        return reject(attachmentError('decoder-unavailable', '无法启动 FFmpeg。请在运行 RealVoice 的环境配置 FFmpeg，或上传 16 kHz 单声道 PCM WAV。', 503))
      }
      if (code === 0) return resolve()
      reject(attachmentError('invalid-audio', '音频解码失败、超时或格式不受支持。', 415))
    })
  })
}

export function isCanonicalWav(header, dataBytes) {
  return dataBytes > 0 && dataBytes % BYTES_PER_SAMPLE === 0
    && header.toString('ascii', 0, 4) === 'RIFF'
    && header.toString('ascii', 8, 12) === 'WAVE'
    && header.toString('ascii', 12, 16) === 'fmt '
    && header.toString('ascii', 36, 40) === 'data'
    && header.readUInt32LE(4) === dataBytes + 36
    && header.readUInt32LE(16) === 16
    && header.readUInt16LE(20) === 1
    && header.readUInt16LE(22) === 1
    && header.readUInt32LE(24) === SAMPLE_RATE
    && header.readUInt16LE(34) === 16
    && header.readUInt32LE(40) === dataBytes
}
