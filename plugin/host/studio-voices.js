// Create a concrete version on first use. Saved projects keep that version.
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { clip } from './studio-audio.js'
import { referenceStart } from './studio-vocal.js'
import { isReferenceEngine, referenceEngineIds } from './studio-engines.js'
import { asset, commitFiles, fail, fileOf, inspect, number, parse, temporary, titleOf, transaction, uid, validId, verifyFile } from './studio-assets.js'

const describe = ({ id, name, engine, status, createdAt, profileId, sampleId, speechId }) =>
  ({ id, name, engine, status, createdAt, capabilities: ['singing-vc'],
    profileId: profileId || 'ref-' + id, sampleId: speechId || sampleId,
    sampleType: speechId ? 'speech' : engine === 'rvc' ? 'model' : 'singing' })
// Older interactive imports waited for a playback acknowledgement. There
// are no training jobs in this store. Leave stopped and removed versions alone.
function normalize(v) {
  return v.status === 'candidate' ? { ...v, status: 'enabled' } : v
}
function find(db, id) {
  const version = validId(id) && parse(db.prepare('SELECT body FROM versions WHERE id=?').get(id))
  if (version && version.id === id) return normalize(version)
}
const get = (db, id) => {
  return find(db, id) || fail('version', '歌声版本不存在，请重新选择。', 404)
}
const put = (db, version) => db.prepare('INSERT OR REPLACE INTO versions VALUES(?,?)').run(version.id, JSON.stringify(version))
const runtimeOf = (catalog, v) => isReferenceEngine(v.engine) ? catalog[v.engine]
  : v.engine === 'rvc' ? catalog.rvc.find(m => m.id === v.modelId) : undefined
const voiceScope = scope => ({ ...scope, root: scope.voiceRoot, owner: 'singing' })

export function voices(scope, catalog) {
  return transaction(scope.voiceRoot, false, db => db.prepare('SELECT body FROM versions ORDER BY rowid DESC').all()
    .map(parse).map(normalize)
    .map(v => ({ ...describe(v), available: runtimeOf(catalog, v)?.fingerprint === v.engineVersion })))
}

// The original stores remain authoritative. Group by ID, never by display
// name. No raw paths, transcripts, or hashes leave the Host.
export function voiceLibrary(scope, catalog, speech, presets = []) {
  const versions = voices(scope, catalog)
  const profiles = new Map()
  function group(id, name) {
    if (!profiles.has(id)) profiles.set(id, { id, name, speech: [], singing: [], versions: [] })
    return profiles.get(id)
  }
  for (const s of speech) group(s.profileId, s.name).speech.push({ id: s.id, durationMs: s.endMs - s.startMs })
  for (const { id, profileId, name, durationMs, language } of presets) {
    group(profileId, name).speech.push({ id: profileId, durationMs, preset: { id, name, language } })
  }
  const tracks = transaction(scope.voiceRoot, false, db => db.prepare(
    "SELECT body FROM assets WHERE owner='singing' ORDER BY rowid DESC").all().map(parse))
  const legacy = new Map(versions.filter(v => v.status !== 'revoked' && v.sampleType === 'singing').map(v => [v.sampleId, v]))
  for (const s of tracks) {
    if (s.kind !== 'reference') continue
    const owner = s.profileId ? s : legacy.get(s.id)
    if (owner) group(owner.profileId, owner.name || s.title).singing.push({ id: s.id, durationMs: s.durationMs })
  }
  for (const v of versions) {
    if (v.status === 'revoked') continue
    const profile = group(v.profileId, v.name)
    if (v.sampleType !== 'model' && !profile[v.sampleType].some(s => s.id === v.sampleId)) v.available = false
    profile.versions.push(v.id)
  }
  for (const p of profiles.values()) {
    const sample = p.singing[0] || p.speech[0]
    p.sampleId = sample?.id
    p.sampleType = p.singing.length ? 'singing' : sample ? 'speech' : 'model'
    const matches = versions.filter(v => v.profileId === p.id && v.sampleId === p.sampleId && v.available && v.status !== 'revoked')
    const existing = matches.find(v => v.status === 'enabled')
    // An explicit stop takes precedence over automatic model selection.
    if (existing) p.versionId = existing.id
    else if (sample && !matches.length) p.engine = referenceEngineIds.find(id => catalog[id])
  }
  return { profiles: [...profiles.values()], voices: versions }
}

// List usable versions and first-use choices without writing to the library.
export function coverChoices({ profiles, voices }) {
  const current = new Set(profiles.map(p => p.versionId))
  const saved = voices.filter(v => v.status === 'enabled' && v.available).map(v => ({ ...v, preferred: current.has(v.id) }))
  return saved.concat(profiles.filter(p => p.engine).map(({ id, name, sampleType, sampleId, engine }) => ({
    id, profileId: id, name, engine, sampleType, sampleId, available: true, preferred: true, capabilities: ['singing-vc'],
  })))
}

async function referenceAsset(scope, id, signal) {
  const source = transaction(scope.root, false, db => asset(db, scope, id))
  if (!['source', 'original', 'lead', 'singer', 'clean'].includes(source.kind) || source.voiceId) {
    fail('reference', '请选择单独导入的独唱或本作品未换声的人声分轨。')
  }
  const file = await verifyFile(scope, source, signal)
  return { source, file }
}

export async function suggestReference(scope, data, codec, signal) {
  const { source, file } = await referenceAsset(scope, data.sourceId, signal)
  const length = number(data.durationMs, 3000, Math.min(source.durationMs, 20000))
  return temporary(scope.root, async dir => {
    const audio = path.join(dir, 'scan.wav')
    await clip(codec, file, audio, { startMs: 0, endMs: source.durationMs, rate: 16000 }, signal)
    const at = await referenceStart(audio, 16000, length, signal)
    await scope.verify(signal)
    const startMs = Math.min(source.durationMs - length, at)
    return { startMs, endMs: startMs + length }
  })
}

export async function registerVoice(scope, data, catalog, codec, signal, profile) {
  const extract = data.action === 'extract'
  const rawName = profile?.name || data.name
  if (data.profileId && data.profileId !== profile?.id) fail('profile', '音色已移除，请重新选择。', 409)
  if (!(extract || isReferenceEngine(data.engine) || data.engine === 'rvc') || !rawName?.trim?.()) {
    fail('reference', '请填写音色名称并选择有效的引擎。')
  }
  const runtime = extract ? null : runtimeOf(catalog, data)
  if (!extract && !runtime) fail('engine', '请先在本机配置相应的歌声引擎。', 409)
  const now = new Date().toISOString()
  const name = profile?.name || titleOf(rawName).slice(0, 40)
  const profileId = profile?.id || 'ref-' + uid()
  const version = runtime && { id: uid(), name, profileId, engine: data.engine, modelId: runtime.id,
    engineVersion: runtime.fingerprint, createdAt: now, status: 'enabled' }
  if (extract || isReferenceEngine(data.engine)) {
    const { source, file } = await referenceAsset(scope, data.sourceId, signal)
    const startMs = number(data.startMs, 0, source.durationMs, 0)
    const endMs = number(data.endMs, startMs + 3000, Math.min(source.durationMs, startMs + 20000))
    const refs = voiceScope(scope)
    return temporary(refs.root, async dir => {
      const output = path.join(dir, 'sample.wav')
      await clip(codec, file, output, { startMs, endMs, rate: 44100 }, signal)
      await referenceStart(output, 44100, endMs - startMs, signal)
      const sample = await inspect(output, codec, signal, { kind: 'reference', title: name,
        ...(extract && { profileId, startMs, endMs, sourceDigest: source.digest }) })
      if (extract) {
        await commitFiles(refs, [[output, sample]], signal)
        return { id: sample.id, profileId, name, durationMs: sample.durationMs }
      }
      Object.assign(version, { startMs, endMs, sampleId: sample.id, sourceDigest: source.digest })
      await commitFiles(refs, [[output, sample]], signal, db => put(db, version))
      return describe(version)
    })
  }
  await scope.verify(signal)
  transaction(scope.voiceRoot, true, db => put(db, version))
  return describe(version)
}

async function speechSource(scope, id) {
  if (id.startsWith('v5-')) {
    const preset = (await scope.presets()).find(v => v.profileId === id)
    if (!preset) fail('reference', '本机预置已变化，请重新选择。', 409)
    return { file: preset.reference, digest: preset.digest, profileId: preset.profileId }
  }
  try { return await scope.references.singingSource(id) }
  catch { fail('reference', '朗读样本已移除或发生变化，请重新选择。', 409) }
}

export async function prepareVoice(scope, data, catalog, profile, signal) {
  if (!profile || profile.id !== data.profileId || !isReferenceEngine(data.engine)) fail('profile', '请重新选择音色和翻唱引擎。')
  const { sampleType, id: profileId, name } = profile
  const sample = profile[sampleType]?.find(s => s.id === (data.sampleId || profile.sampleId))
  if (!sample) fail('reference', '首选素材已变化，请重新选择音色。', 409)
  const runtime = catalog[data.engine]
  if (!runtime) fail('engine', '翻唱引擎尚未就绪。', 409)
  const now = new Date().toISOString()
  const v = { id: uid(), profileId, name, engine: data.engine, engineVersion: runtime.fingerprint,
    createdAt: now, status: 'enabled' }
  if (sampleType === 'speech') {
    const ref = await speechSource(scope, sample.id)
    if (ref.profileId !== profileId) fail('profile', '样本不属于这个音色。')
    Object.assign(v, { speechId: sample.id, sourceDigest: ref.digest })
  } else {
    await singingSample(scope, sample.id, signal)
    v.sampleId = sample.id
  }
  await scope.verify(signal)
  return transaction(scope.voiceRoot, true, db => {
    if (v.sampleId) asset(db, voiceScope(scope), v.sampleId)
    const same = db.prepare('SELECT body FROM versions ORDER BY rowid DESC').all().map(parse).find(old =>
      old.status !== 'revoked' && (old.profileId || 'ref-' + old.id) === profileId &&
      old.engine === v.engine && old.engineVersion === v.engineVersion && old.speechId === v.speechId &&
      old.sampleId === v.sampleId && (!v.speechId || old.sourceDigest === v.sourceDigest))
    if (same?.status === 'disabled') fail('disabled', '此翻唱版本已停用，请在音色库恢复。', 409)
    if (same) return describe(normalize(same))
    put(db, v)
    return describe(v)
  })
}

export async function singingSample(scope, id, signal) {
  const refs = voiceScope(scope)
  const row = transaction(refs.root, false, db => asset(db, refs, id))
  if (row.kind !== 'reference') fail('sample', '歌唱样本不存在。', 404)
  return verifyFile(refs, row, signal)
}

export function canPlayVoice(scope, id, versions) {
  const v = versions ? versions.get(id) : transaction(scope.voiceRoot, false, db => find(db, id))
  return v?.status === 'enabled'
}

export function checkVoice(scope, id) {
  const v = transaction(scope.voiceRoot, false, db => get(db, id))
  if (v.status !== 'enabled') fail('disabled', '此翻唱版本已停用，请重新选择。', 409)
  return v
}

export async function pinVoice(scope, id, catalog, signal) {
  return resolveVersion(scope, checkVoice(scope, id), catalog, signal)
}

async function resolveVersion(scope, v, catalog, signal) {
  const { id } = v
  if (v.status === 'revoked') fail('disabled', '该翻唱版本已移除。', 409)
  const runtime = runtimeOf(catalog, v)
  if (!runtime || runtime.fingerprint !== v.engineVersion) fail('stale-engine', '歌声模型已改变或不可用，请重新建立音色版本。', 409)
  let reference
  if (v.speechId) {
    const ref = await speechSource(scope, v.speechId)
    if (ref.profileId !== v.profileId || ref.digest !== v.sourceDigest) fail('reference', '朗读样本已变化，请重新选择。', 409)
    reference = ref.file
  } else if (isReferenceEngine(v.engine)) reference = await singingSample(scope, v.sampleId, signal)
  return { id, name: v.name, runtime, reference }
}

function revoke(db, v) {
  v.status = 'revoked'
  v.revokedAt = new Date().toISOString()
  delete v.sampleId
  delete v.speechId
  delete v.proof
  put(db, v)
}

export async function removeSample(scope, id, speech, abort) {
  const refs = voiceScope(scope)
  const affected = []
  const file = transaction(refs.root, true, db => {
    const row = !speech && asset(db, refs, id)
    if (row && row.kind !== 'reference') fail('sample', '请选择有效的歌唱样本。')
    for (const v of db.prepare('SELECT body FROM versions').all().map(parse)) {
      if (v.status === 'revoked' || (speech ? v.speechId : v.sampleId) !== id) continue
      affected.push(v.id)
      revoke(db, v)
    }
    if (row) {
      db.prepare('DELETE FROM assets WHERE owner=? AND id=?').run(refs.owner, id)
      return fileOf(refs, row)
    }
  })
  for (const voice of affected) abort(voice)
  if (file) await fs.rm(file, { force: true, maxRetries: 3 })
}

export async function changeVoice(scope, data, catalog, signal, abort) {
  if (data.action === 'enable') {
    const stored = transaction(scope.voiceRoot, false, db => get(db, data.id))
    await resolveVersion(scope, stored, catalog, signal)
  }
  await scope.verify(signal)
  const refs = voiceScope(scope)
  let remove
  const version = transaction(refs.root, true, db => {
    const v = get(db, data.id)
    if (data.action === 'enable' || data.action === 'disable') {
      if (v.status === 'revoked') fail('disabled', '该翻唱版本已移除。', 409)
      v.status = data.action === 'enable' ? 'enabled' : 'disabled'
      delete v.proof
    } else if (data.action === 'revoke') {
      const sample = v.sampleId && asset(db, refs, v.sampleId)
      if (sample && !sample.profileId && !db.prepare(
        "SELECT 1 FROM versions WHERE id<>? AND json_extract(body,'$.sampleId')=?").get(v.id, v.sampleId)) {
        remove = fileOf(refs, sample)
        db.prepare('DELETE FROM assets WHERE owner=? AND id=?').run(refs.owner, v.sampleId)
      }
      revoke(db, v)
      return v
    } else fail('action', '未知音色操作。')
    put(db, v)
    return v
  })
  if (version.status !== 'enabled') abort(version.id)
  if (remove) await fs.rm(remove, { force: true, maxRetries: 3 })
  return describe(version)
}
