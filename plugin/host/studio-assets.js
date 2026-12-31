// Studio files are immutable. A session is a separate namespace even in the
// same library. Callers supply IDs only, never disk paths or SQL predicates.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, promises as fs } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'
import { probeMedia } from './media-codec.js'
import { attachmentError } from './attachment-audio.js'
import { resolveRoots } from './storage.js'

export const fail = (code, message, status = 400) => { throw attachmentError('studio-' + code, message, status) }
export const uid = () => randomUUID()
export const validId = id => typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)
export const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export const titleOf = name => String(name || '').split(/[\\/]/).pop().replace(/[\x00-\x1f<>:"|?*]/g, '').trim().slice(0, 96) || '未命名作品'
export function number(value, min, max, fallback) {
  if (value === undefined && fallback !== undefined) return fallback
  if (!Number.isSafeInteger(value) || value < min || value > max) fail('range', '请检查时间、音量和音高设置。')
  return value
}

const schema = [
  'CREATE TABLE IF NOT EXISTS assets(owner TEXT, id TEXT, cache TEXT, body TEXT, PRIMARY KEY(owner,id))',
  'CREATE INDEX IF NOT EXISTS asset_cache ON assets(owner,cache)',
  'CREATE TABLE IF NOT EXISTS revisions(owner TEXT,id TEXT,revision INTEGER,body TEXT,PRIMARY KEY(owner,id,revision))',
  'CREATE TABLE IF NOT EXISTS jobs(owner TEXT,id TEXT,request TEXT,body TEXT,PRIMARY KEY(owner,id),UNIQUE(owner,request))',
  'CREATE TABLE IF NOT EXISTS versions(id TEXT PRIMARY KEY,body TEXT)',
]
// No asynchronous work in a transaction. No open database handles when
// switching libraries, unloading the extension, or starting an inference.
export function transaction(root, write, fn) {
  const SQLite = process.getBuiltinModule?.('node:sqlite')?.DatabaseSync
  if (!SQLite) fail('sqlite', '当前宿主不支持 SQLite，无法使用创作工作室。', 503)
  const db = new SQLite(path.join(root, 'studio.sqlite'), { enableDoubleQuotedStringLiterals: false })
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1600')
    if (write) db.exec('BEGIN IMMEDIATE')
    else db.exec('BEGIN')
    const result = fn(db)
    db.exec('COMMIT')
    return result
  } finally { db.close() }
}

export async function openRoot(base) {
  const root = path.join(base, 'studio')
  await fs.mkdir(path.join(root, 'assets'), { recursive: true })
  await fs.mkdir(path.join(root, 'tmp'), { recursive: true })
  transaction(root, true, db => { for (const sql of schema) db.exec(sql) })
  return root
}

export function context(store, call, root, current) {
  const { dataRoot, sessionId } = call
  return {
    root, agent: call.agent === true, owner: sessionId ? 'session/' + sessionId : 'library',
    async verify(signal) {
      signal?.throwIfAborted()
      if ((await resolveRoots(store)).effective !== dataRoot || !current()) {
        fail('stale', '会话或资料库已变化，请重新打开作品。', 409)
      }
      signal?.throwIfAborted()
    },
  }
}

export const parse = row => row && JSON.parse(row.body)
export function asset(db, scope, id) {
  const item = validId(id) && parse(db.prepare('SELECT body FROM assets WHERE owner=? AND id=?').get(scope.owner, id))
  if (!item || item.id !== id) fail('asset', '当前范围找不到这份素材。', 404)
  return item
}
export const fileOf = (scope, item) => {
  if (!validId(item.id)) fail('asset', '无效的素材编号。')
  return path.join(scope.root, 'assets', item.id)
}
export const publicAsset = ({ id, title, kind, durationMs, sampleRate, channels, bytes, createdAt }) =>
  ({ id, title, kind, durationMs, sampleRate, channels, bytes, createdAt })

export async function checksum(file, signal, observe) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(file, { signal })) {
    digest.update(chunk)
    observe?.(chunk)
  }
  return digest.digest('hex')
}
export async function verifyFile(scope, item, signal, observe) {
  const file = fileOf(scope, item)
  const stat = await fs.lstat(file).catch(() => null)
  if (!stat?.isFile() || stat.size !== item.bytes || await checksum(file, signal, observe) !== item.digest) {
    fail('changed', '素材已移除或更改，请重新导入。', 409)
  }
  return file
}

export async function cachedAsset(scope, key, signal) {
  const item = transaction(scope.root, false, db => parse(db.prepare(
    'SELECT body FROM assets WHERE owner=? AND cache=? ORDER BY rowid DESC LIMIT 1').get(scope.owner, key)))
  if (!item) return null
  try { await verifyFile(scope, item, signal) }
  catch (err) {
    if (err.code === 'studio-changed') return null
    throw err
  }
  return item
}

export async function receive(source, target, limit, signal) {
  if (!source) fail('empty', '请选择音频文件。')
  let bytes = 0
  await pipeline(source, async function* (chunks) {
    for await (const chunk of chunks) {
      bytes += chunk.byteLength
      if (bytes > limit) fail('large', '单个源文件不能超过 500 MiB。', 413)
      yield chunk
    }
  }, createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal })
  if (bytes < 44) fail('empty', '文件为空或已损坏。')
}

export async function inspect(file, codec, signal, fields, probed) {
  const stat = await fs.lstat(file).catch(() => null)
  if (!stat?.isFile() || !stat.size) fail('file', '未产生有效音频。', 422)
  const info = probed || await probeMedia(file, codec, signal)
  const tracks = info.tracks.filter(t => t.type === 'audio')
  const track = tracks[0]
  if (tracks.length !== 1 || !track.sampleRate || ![1, 2].includes(track.channels) ||
      info.tracks.some(t => t.type === 'video')) fail('format', '请提供只有一条单声道或立体声音轨的文件。', 415)
  if (fields.kind === 'mp3' && track.codec !== 'mp3') fail('format', '导出的 MP3 格式无效。', 422)
  if (!['source', 'mp3'].includes(fields.kind) && !track.codec.startsWith('pcm_')) fail('format', '处理结果不是 PCM 音轨。', 422)
  const mime = { mp3: 'audio/mpeg', flac: 'audio/flac', aac: 'audio/mp4', vorbis: 'audio/ogg', opus: 'audio/ogg' }
  return { ...fields, id: uid(), sampleRate: track.sampleRate, channels: track.channels,
    durationMs: track.durationMs || info.durationMs, bytes: stat.size, digest: await checksum(file, signal),
    mime: track.codec.startsWith('pcm_') ? 'audio/wav' : mime[track.codec] || 'application/octet-stream',
    createdAt: new Date().toISOString() }
}

// Move files on the same volume before announcing them. A cancellation or
// stale revision cannot publish an incomplete pair of stems.
export async function commitFiles(scope, entries, signal, finish) {
  const moved = []
  try {
    for (const [file, item] of entries) {
      const target = fileOf(scope, item)
      await fs.rename(file, target)
      moved.push(target)
    }
    await scope.verify(signal)
    transaction(scope.root, true, db => {
      const insert = db.prepare('INSERT INTO assets VALUES(?,?,?,?)')
      for (const [, item] of entries) insert.run(scope.owner, item.id, item.cache || null, JSON.stringify(item))
      finish?.(db)
    })
  } catch (err) {
    await Promise.all(moved.map(file => fs.rm(file, { force: true }).catch(() => {})))
    throw err
  }
}

export async function temporary(root, fn) {
  const folder = await fs.mkdtemp(path.join(root, 'tmp', 'render-'))
  try { return await fn(folder) }
  finally { await fs.rm(folder, { recursive: true, force: true, maxRetries: 4 }).catch(() => {}) }
}
