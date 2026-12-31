// Explicit, offline upgrade only. Never scan a host directory from Web or MCP.
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { referenceFiles } from '../host/reference-voice.js'
import { parseCanonicalWav, SAMPLE_RATE } from '../host/speech.js'

async function stat(file) {
  try { return await fs.lstat(file) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

async function checkDirectory(folder) {
  const info = await stat(folder)
  if (info && !info.isDirectory()) throw Error('Unexpected directory link')
  return !!info
}

async function readClip(files, id) {
  const dir = files.location(id)
  if (!await checkDirectory(dir)) return
  const entries = await fs.readdir(dir)
  if (entries.length !== 2) throw Error('Unexpected reference files')
  for (const file of [files.infoFile(id), files.sampleFile(id)]) {
    const info = await stat(file)
    if (!info?.isFile() || info.nlink !== 1 || info.size > 320044) throw Error('Invalid reference file')
  }
  const item = await files.get(id)
  const audio = await files.verifiedSample(item)
  if (parseCanonicalWav(audio).length < 3 * SAMPLE_RATE) throw Error('Short reference')
  return { item, audio }
}

function metadata(item) {
  const { version, id, name, engine, language, startMs, endMs, prompt, createdAt, authorizedAt, enabled, digest } = item
  if (typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt)) ||
      (authorizedAt !== undefined && (typeof authorizedAt !== 'string' || !Number.isFinite(Date.parse(authorizedAt)))) ||
      !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0 ||
      endMs - startMs < 3000 || endMs - startMs > 10000) throw Error('Invalid reference metadata')
  const quality = {}
  for (const key of ['rmsDb', 'quietPercent', 'nearClipPercent']) {
    if (Number.isFinite(item.quality?.[key])) quality[key] = item.quality[key]
  }
  const grants = version === 1 ? { engine, enabled } : { enabledEngines: item.enabledEngines }
  return { version, id, name, language, startMs, endMs, prompt, createdAt, ...(authorizedAt && { authorizedAt }), ...grants, digest, quality }
}

export async function migrateVoices(home, { apply = false, dshHome = process.env.DSH_HOME || path.join(homedir(), '.dsh') } = {}) {
  const result = { eligible: 0, migrated: 0, disabled: 0, conflicts: 0, failed: 0 }
  if (!path.isAbsolute(dshHome)) throw Error('Invalid DSH home')
  const bootstrap = path.join(dshHome, 'audio-workbench')
  if (!await stat(bootstrap)) return result
  // A host may place its entire data directory on another volume.
  const root = await fs.realpath(bootstrap)
  const from = referenceFiles(root)
  if (!await checkDirectory(from.directory)) return result
  const target = await stat(home) ? await fs.realpath(home) : path.resolve(home)
  const relative = path.relative(root, target)
  const outside = path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)
  if (!outside) throw Error('DSH private home')
  const to = referenceFiles(target)
  const archive = path.join(root, 'reference-backups')
  await checkDirectory(to.directory)
  await checkDirectory(archive)

  for (const id of await fs.readdir(from.directory)) {
    if (!id.startsWith('ref-')) continue
    try {
      const { item, audio } = await readClip(from, id)
      if (!(item.enabledEngines?.length || item.enabled)) { result.disabled++; continue }
      const record = metadata(item)
      const backup = path.join(archive, id)
      const existing = await readClip(to, id)
      // Retry a previous interrupted copy, never overwrite a changed grant.
      if (await stat(backup) || existing && !isDeepStrictEqual(existing.item, record)) {
        result.conflicts++
        continue
      }
      result.eligible++
      if (!apply) continue
      await fs.mkdir(archive, { mode: 0o700, recursive: true })
      if (!existing) await to.save(record, audio)
      const saved = await readClip(to, id)
      if (!isDeepStrictEqual(saved?.item, record) || !saved.audio.equals(audio)) throw Error('Copy mismatch')
      const original = await readClip(from, id)
      if (!isDeepStrictEqual(original?.item, item)) throw Error('Source changed')
      await fs.rename(from.location(id), backup)
      result.migrated++
    } catch { result.failed++ }
  }
  return result
}
