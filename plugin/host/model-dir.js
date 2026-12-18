/**
 * Model storage for the external FunASR bridge.
 *
 * FunASR downloads its weights through ModelScope (and Hugging Face for
 * Fun-ASR-Nano) into per-user caches under the home directory. This module
 * lets the panel point both caches at one user-chosen directory and move the
 * already downloaded models there, without the bridge ever seeing a path the
 * user did not pick.
 *
 * Layout of a custom directory:
 *
 *   <modelDir>/modelscope     MODELSCOPE_CACHE
 *   <modelDir>/huggingface    HF_HOME
 */
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const MODEL_DIR_ENV = 'AUDIO_WORKBENCH_MODEL_DIR'
export const MODEL_DIR_FILE = 'asr-model-dir.json'

export const MODEL_CACHES = Object.freeze([
  { key: 'modelscope', label: 'ModelScope', env: 'MODELSCOPE_CACHE' },
  { key: 'huggingface', label: 'Hugging Face', env: 'HF_HOME' },
])

// Scanning is only used to show sizes and to report what a migration moved.
// A model cache can hold tens of thousands of files, so both limits are capped
// and the result says so instead of walking forever.
const MAX_SCAN_ENTRIES = 40_000
const MAX_SCAN_DEPTH = 16

export function normalizeModelDir(raw) {
  const value = String(raw ?? '').trim()
  if (!value) return { ok: true, value: '' }
  if (value.length > 320) return { ok: false, error: 'path-too-long' }
  if (value.includes('\0')) return { ok: false, error: 'path-not-absolute' }
  if (!path.isAbsolute(value)) return { ok: false, error: 'path-not-absolute' }
  return { ok: true, value: path.resolve(value) }
}

export function defaultCacheRoots() {
  const home = os.homedir()
  return {
    modelscope: process.env.MODELSCOPE_CACHE || path.join(home, '.cache', 'modelscope'),
    huggingface: process.env.HF_HOME || path.join(home, '.cache', 'huggingface'),
  }
}

export function customCacheRoots(modelDir) {
  return {
    modelscope: path.join(modelDir, 'modelscope'),
    huggingface: path.join(modelDir, 'huggingface'),
  }
}

export function resolveCacheRoots(modelDir) {
  return modelDir ? customCacheRoots(modelDir) : defaultCacheRoots()
}

/** Create the directory when missing and prove that it can be written to. */
export async function ensureModelDir(dir) {
  const stat = await fs.stat(dir).catch(() => undefined)
  if (stat && !stat.isDirectory()) return { ok: false, error: 'not-a-directory' }
  if (!stat) {
    try {
      await fs.mkdir(dir, { recursive: true })
    } catch {
      return { ok: false, error: 'cannot-create' }
    }
  }
  const probe = path.join(dir, `.audio-workbench-probe-${process.pid}-${Date.now()}`)
  try {
    await fs.writeFile(probe, 'ok')
    await fs.rm(probe, { force: true })
  } catch {
    return { ok: false, error: 'not-writable' }
  }
  return { ok: true, value: dir }
}

export async function describeCacheRoot(key, dir) {
  const cache = MODEL_CACHES.find((item) => item.key === key)
  const stat = await fs.stat(dir).catch(() => undefined)
  if (!stat || !stat.isDirectory()) {
    return { key, label: cache?.label || key, path: dir, exists: false, entries: 0, bytes: 0, truncated: false }
  }
  const scan = await scanDirectory(dir)
  return { key, label: cache?.label || key, path: dir, exists: true, ...scan }
}

async function scanDirectory(root) {
  let entries = 0
  let bytes = 0
  let truncated = false
  const stack = [{ dir: root, depth: 0 }]
  while (stack.length > 0 && !truncated) {
    const { dir, depth } = stack.pop()
    let items
    try {
      items = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const item of items) {
      if (entries >= MAX_SCAN_ENTRIES) {
        truncated = true
        break
      }
      entries += 1
      const full = path.join(dir, item.name)
      if (item.isDirectory()) {
        if (depth < MAX_SCAN_DEPTH) stack.push({ dir: full, depth: depth + 1 })
        else truncated = true
        continue
      }
      if (!item.isFile()) continue
      const stat = await fs.stat(full).catch(() => undefined)
      if (stat) bytes += stat.size
    }
  }
  return { entries, bytes, truncated }
}

function overlaps(from, to) {
  const a = path.resolve(from)
  const b = path.resolve(to)
  if (a === b) return false
  const relative = path.relative(a, b)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

// A Windows junction may keep the old cache path usable after relocation.
// Resolve even a missing leaf through its closest existing parent.
async function physicalDir(dir) {
  const absolute = path.resolve(dir)
  try { return await fs.realpath(absolute) } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const parent = path.dirname(absolute)
    return parent === absolute ? absolute : path.join(await physicalDir(parent), path.basename(absolute))
  }
}

export async function sameCacheRoot(from, to) {
  const [a, b] = await Promise.all([physicalDir(from), physicalDir(to)])
  return path.relative(a, b) === ''
}

/**
 * Merge the contents of one cache root into another.
 *
 * Directories that exist on both sides are merged entry by entry, and files
 * that already exist at the destination are kept, so an interrupted migration
 * can simply be repeated. `moved` / `skipped` hold paths relative to the
 * cache root; `bytes` only counts entries that had to be copied (a rename is
 * free and its size is reported by the storage summary instead).
 */
export async function moveCacheRoot(key, from, to) {
  const result = { key, from, to, complete: false, moved: [], skipped: [], failed: [], bytes: 0 }
  if (path.resolve(from) === path.resolve(to)) return { ...result, same: true }
  const stat = await fs.stat(from).catch(() => undefined)
  if (!stat || !stat.isDirectory()) return { ...result, missing: true }
  const [a, b] = await Promise.all([physicalDir(from), physicalDir(to)])
  if (!path.relative(a, b)) return { ...result, same: true }
  if (overlaps(a, b) || overlaps(b, a) || overlaps(from, to) || overlaps(to, from)) return { ...result, error: 'overlap' }

  await fs.mkdir(to, { recursive: true })
  await mergeInto(from, to, '', result)
  result.complete = result.skipped.length === 0 && result.failed.length === 0
  // Keep the source tree when anything was skipped or failed. The user can
  // resolve conflicts and retry without losing the only copy of a model.
  if (result.complete) await fs.rmdir(from).catch(() => undefined)
  return result
}

async function mergeInto(sourceDir, targetDir, prefix, result) {
  const entries = await fs.readdir(sourceDir, { withFileTypes: true })
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    const source = path.join(sourceDir, entry.name)
    const target = path.join(targetDir, entry.name)
    const existing = await fs.stat(target).catch(() => undefined)
    if (existing) {
      if (existing.isDirectory() && entry.isDirectory()) {
        await mergeInto(source, target, relative, result)
        await fs.rmdir(source).catch(() => undefined)
        continue
      }
      result.skipped.push(relative)
      continue
    }
    try {
      await fs.rename(source, target)
      result.moved.push(relative)
      continue
    } catch {
      // Cross-volume moves (and Windows locks) need a real copy.
    }
    try {
      const size = await scanDirectory(source)
      await fs.cp(source, target, { recursive: true, errorOnExist: true, force: false })
      await fs.rm(source, { recursive: true, force: true })
      result.moved.push(relative)
      result.bytes += size.bytes
    } catch (error) {
      await fs.rm(target, { recursive: true, force: true }).catch(() => undefined)
      result.failed.push({ name: relative, message: String(error?.message || error) })
    }
  }
}

export const __testing = {
  scanDirectory,
  overlaps,
  MAX_SCAN_ENTRIES,
}
