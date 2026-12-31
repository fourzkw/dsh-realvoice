import { constants, promises as fs } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { uid } from '../host/studio-assets.js'
import { readTranscript, recordingDir } from '../host/storage.js'
import { renderMarkdown, renderTxt, renderSrt } from '../host/export-formats.js'
import { VoiceError } from '../host/voice-profile.js'

export async function workspace(home) {
  const dir = path.join(home, 'workspace')
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  const stat = await fs.lstat(dir)
  if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(dir) !== dir) {
    throw new VoiceError('workspace', '请使用专用的普通交换目录。')
  }
  return dir
}

export async function inputFile(home, name) {
  if (!/^[^\\/:*?"<>|\x00-\x1f]{1,180}\.(wav|mp3|flac|m4a|ogg|aac|mp4|mov|mkv|webm)$/i.test(name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name)) throw new VoiceError('name', '请只提供交换目录中的音视频文件名。')
  const file = path.join(await workspace(home), name)
  const stat = await fs.lstat(file).catch(() => null)
  if (!stat?.isFile() || stat.nlink !== 1 || await fs.realpath(file) !== file) {
    throw new VoiceError('file', '交换目录中找不到该普通文件。请复制音视频文件，不要使用链接。')
  }
  return file
}

// Studio validates the library before it consumes the body. Delay opening
// files until the pipeline is ready to receive data and handle cancellation.
export async function* read(file) {
  const fd = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    const stat = await fd.stat()
    if (!stat.isFile() || stat.nlink !== 1 || await fs.realpath(file) !== file) {
      throw new VoiceError('file', '音频文件已变更，请重新导入。')
    }
    yield* fd.createReadStream({ autoClose: false })
  } finally { await fd.close() }
}

// The browser reads original files through the same permission checks. MCP
// exports write only new random names in the single exchange directory.
const formats = { md: renderMarkdown, txt: renderTxt, srt: (_, transcript) => renderSrt(transcript) }
export async function exportFile(home, { assetId, recordingId, synthesisId, taskId, format }, speech, studio, signal) {
  const ext = format || (taskId ? 'zip' : 'wav')
  const name = uid() + '.' + ext
  const output = path.join(await workspace(home), name)
  const copy = async (file, mime) => {
    await fs.copyFile(file, output, constants.COPYFILE_EXCL)
    return { name, mime }
  }
  if (assetId && ['wav', 'mp3'].includes(ext)) {
    const { file, mime } = await studio.audio(assetId, signal, ext === 'mp3' ? ext : undefined)
    if (ext === 'wav' && mime !== 'audio/wav') throw new VoiceError('format', '请选择 WAV 合成或分轨结果。')
    return copy(file, mime)
  }
  if (synthesisId && ext === 'wav') return copy((await speech.synthesis(synthesisId)).file, 'audio/wav')
  if (recordingId) {
    const recording = await speech.recording(recordingId)
    if (ext === 'wav') return copy(path.join(recordingDir(home, recordingId), 'audio.wav'), 'audio/wav')
    if (Object.hasOwn(formats, ext)) {
      const transcript = await readTranscript(home, recordingId)
      if (transcript?.status !== 'done') throw new VoiceError('not-ready', '请先完成转写。', 409)
      await fs.writeFile(output, formats[ext](recording, transcript), { flag: 'wx', signal, mode: 0o600 })
      return { name, mime: ext === 'srt' ? 'application/x-subrip' : 'text/plain', revision: transcript.revision }
    }
  }
  if (taskId && ext === 'zip') {
    const { body } = await studio.tracks(taskId, signal)
    const fd = await fs.open(output, 'wx', 0o600)
    try { await pipeline(body, fd.createWriteStream(), { signal }) }
    catch (err) {
      await fd.close()
      await fs.unlink(output).catch(() => {})
      throw err
    } finally { await fd.close() }
    return { name, mime: 'application/zip' }
  }
  throw new VoiceError('format', '导出格式与来源不匹配。')
}
