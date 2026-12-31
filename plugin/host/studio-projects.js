import path from 'node:path'
import { createReadStream, promises as fs } from 'node:fs'
import { asset, cachedAsset, commitFiles, context, fail, fileOf, hash, inspect, number, openRoot, parse, publicAsset,
  receive, temporary, titleOf, transaction, uid, validId, verifyFile } from './studio-assets.js'
import { audioAttachments, withAttachmentSource } from './attachment-audio.js'
import { engines, publicEngines } from './studio-engines.js'
import { backingOffset, encodeMp3, soundtrack } from './studio-audio.js'
import { render } from './studio-render.js'
import { archive } from './studio-archive.js'
import { turboSamples } from './v5turbo.js'
import { isProfileId } from './reference-voice.js'
import { canPlayVoice, changeVoice, checkVoice, prepareVoice, registerVoice,
  removeSample, singingSample, suggestReference, voiceLibrary } from './studio-voices.js'

const latestProjects = `SELECT body FROM revisions r WHERE owner=? AND revision=(
  SELECT max(revision) FROM revisions WHERE id=r.id AND owner=r.owner)`
const newest = (db, owner, id) => parse(db.prepare(
  'SELECT body FROM revisions WHERE owner=? AND id=? ORDER BY revision DESC LIMIT 1').get(owner, id))
const jobRow = (db, scope, id) => {
  const row = validId(id) && parse(db.prepare('SELECT body FROM jobs WHERE owner=? AND id=?').get(scope.owner, id))
  if (!row) fail('job', '当前范围找不到此任务。', 404)
  return row
}
const saveJob = (db, scope, job) => db.prepare('UPDATE jobs SET body=? WHERE owner=? AND id=?')
  .run(JSON.stringify(job), scope.owner, job.id)
const now = () => new Date().toISOString()
function safeMessage(err) {
  if (err?.code === 'system-memory' && Number.isFinite(err.availableMiB) && Number.isFinite(err.requiredMiB)) {
    return (err.onCommit ? '系统提交余量' : '可用物理内存') + '仅 ' + err.availableMiB + ' MiB，启动此步骤需要 ' + err.requiredMiB +
      ' MiB。请释放闲置模型后重试，已完成的分轨可以复用。'
  }
  if (err?.code === 'ENOSPC') return '资料库磁盘空间不足，请腾出空间后重试。'
  return err?.code?.startsWith?.('studio-') || ['media-decode', 'decoder-unavailable', 'system-memory'].includes(err?.code)
    ? err.message : '本地处理失败，请检查音频、可用空间和本机配置。'
}

const routingDefaults = { separator: 'htdemucs', duet: false, dereverb: false, natural: false, reverb: 0,
  muteBed: false, splitHarmony: false, harmonyDb: 0, muteHarmony: false,
  singerId: '', singerStartMs: 0, othersDb: 0, muteOthers: false }
const draftFields = ['id', 'expectedRevision', 'title', 'input', 'sourceId', 'bedId', 'voiceId', 'pitch', 'vocalDb', 'bedDb', 'offsetMs',
  ...Object.keys(routingDefaults)]

// Never change an existing project's sound when new models are installed.
async function initialSettings(store, data) {
  if (!data || data.id) return routingDefaults
  const { harmony, roformer, duet } = await engines(store)
  return { ...routingDefaults, separator: roformer ? 'roformer' : 'htdemucs',
    splitHarmony: data.input !== 'vocal' && !!harmony, duet: !!duet, natural: true }
}

function renderDraft(data) {
  if (data.draft === undefined) return null
  if (!data.draft || typeof data.draft !== 'object' || Array.isArray(data.draft) ||
      data.retryId !== undefined || data.projectId !== undefined || data.revision !== undefined) {
    fail('input', '请提交草稿、指定作品版本或重试原任务。')
  }
  // A stable field order makes replay independent of JSON property order.
  return Object.fromEntries(draftFields.filter(key => data.draft[key] !== undefined).map(key => [key, data.draft[key]]))
}

function revision(db, scope, data, { rendering = false, tool = false, initial } = {}) {
  const existing = data.id && validId(data.id) && newest(db, scope.owner, data.id)
  if (data.id && !existing) fail('project', '当前范围找不到此作品。', 404)
  if (data.expectedRevision !== (existing?.revision || 0)) fail('conflict', '作品已更新，请重新打开作品或另存。', 409)
  if (tool) {
    // A new tool request must name its own voice.
    const voiceId = data.voiceId || ''
    const pitch = data.pitch ?? (voiceId && voiceId === existing?.voiceId ? existing.pitch : 0)
    const offsetMs = data.offsetMs ?? (data.bedId === '' ? 0 : existing?.offsetMs)
    const routing = data.singerId ? { splitHarmony: false } : data.splitHarmony ? { singerId: '', singerStartMs: 0 } : {}
    if (data.singerId !== undefined && data.singerId !== existing?.singerId) routing.singerStartMs = 0
    data = { input: 'song', ...existing, ...routing, ...data, voiceId, pitch, offsetMs }
  }
  const source = asset(db, scope, data.sourceId)
  const bed = data.bedId ? asset(db, scope, data.bedId) : null
  if (!['song', 'vocal'].includes(data.input) || !['source', 'original'].includes(source.kind) ||
      data.input === 'song' && source.kind !== 'source' || bed && (!['source', 'instrumental'].includes(bed.kind) || bed.id === source.id)) {
    fail('input', '请分别选择歌曲或干声，以及可选的伴奏。')
  }
  const voiceId = data.voiceId || ''
  if (voiceId) checkVoice(scope, voiceId)
  const pitch = number(data.pitch, -12, 12, 0)
  if (![0, 12, -12].includes(pitch) || pitch && !voiceId) fail('pitch', '请选择歌声版本和有效的八度设置。')
  const offsetMs = number(data.offsetMs, -60000, 60000, 0)
  if (!bed && offsetMs) fail('offset', '仅外部伴奏支持偏移。')
  const { singerId = existing?.singerId ?? '', muteOthers = existing?.muteOthers ?? false } = data
  const { muteBed = existing?.muteBed ?? false } = data
  const { splitHarmony = singerId ? false : existing?.splitHarmony ?? initial.splitHarmony, muteHarmony = existing?.muteHarmony ?? false,
    separator = existing?.separator ?? initial.separator, dereverb = existing?.dereverb ?? false,
    duet = existing?.duet ?? initial.duet, natural = existing?.natural ?? initial.natural } = data
  if (!['htdemucs', 'roformer'].includes(separator)) fail('input', '请选择可用的人声提取模型。')
  if ([splitHarmony, muteHarmony, muteOthers, muteBed, duet, dereverb, natural].some(v => typeof v !== 'boolean')) {
    fail('input', '人声处理和静音开关必须为布尔值。')
  }
  if (typeof singerId !== 'string' || singerId && splitHarmony) fail('input', '按歌手提取和按主唱分离只能选择一种。')
  const singer = singerId ? asset(db, scope, singerId) : null
  if (singer && (!['source', 'original'].includes(singer.kind) || singer.id === bed?.id)) fail('input', '请使用独唱人声作为歌手参考。')
  const singerStartMs = number(data.singerStartMs, 0, singer?.durationMs || 0, singer && singerId === existing?.singerId ? existing.singerStartMs : 0)
  if (singer && singer.durationMs - singerStartMs < 3000) fail('input', '原歌手参考需至少 3 秒，请提前起点或选择更长的独唱。')
  const harmonyDb = number(data.harmonyDb, -36, 12, existing?.harmonyDb ?? 0)
  const fields = {
    title: titleOf(data.title || path.parse(source.title).name),
    input: data.input, sourceId: source.id, bedId: bed?.id || '', voiceId, pitch,
    separator, duet, dereverb, natural, reverb: number(data.reverb, 0, 30, existing?.reverb ?? 0),
    vocalDb: number(data.vocalDb, -36, 12, 0), bedDb: number(data.bedDb, -36, 12, 0), offsetMs,
    splitHarmony, muteHarmony, harmonyDb, muteBed: muteBed && (data.input === 'song' || !!bed), durationMs: source.durationMs,
    singerId, singerStartMs, othersDb: number(data.othersDb, -36, 12, existing?.othersDb ?? 0), muteOthers,
  }
  const matches = project => Object.keys(fields).every(key => fields[key] === (project[key] ?? routingDefaults[key]))
  if (rendering && existing && matches(existing)) return existing
  if (tool && !existing) {
    // Legacy calls have no project ID. Only reuse an exact current snapshot.
    const rows = db.prepare(latestProjects + " AND json_extract(body, '$.sourceId')=? ORDER BY r.rowid DESC")
    for (const row of rows.iterate(scope.owner, source.id)) {
      const project = parse(row)
      if (matches(project)) return project
    }
  }
  const item = { id: existing?.id || uid(), revision: (existing?.revision || 0) + 1, ...fields, updatedAt: now() }
  db.prepare('INSERT INTO revisions VALUES(?,?,?,?)').run(scope.owner, item.id, item.revision, JSON.stringify(item))
  return item
}

export function createStudio(ctx, store, config, limits, references) {
  const codec = { ...limits, ffmpegCommand: config.ffmpegCommand, ffprobeCommand: config.ffprobeCommand }
  const lifetime = new AbortController()
  const roots = new Map()
  const running = new Map()
  const exports = new Map()
  let imports = 0
  function root(dir) {
    if (!roots.has(dir)) roots.set(dir, openRoot(dir).catch(err => { roots.delete(dir); throw err }))
    return roots.get(dir)
  }
  async function owner(call, signal) {
    lifetime.signal.throwIfAborted()
    const scope = context(store, call, await root(call.dataRoot), () => !lifetime.signal.aborted &&
      (!call.sessionId || Boolean(call.session && ctx.get('sessions')?.get(call.sessionId) === call.session)))
    scope.voiceRoot = await root(store.bootstrap)
    scope.references = references
    scope.presets = () => turboSamples(store)
    await scope.verify(signal)
    return scope
  }
  function live(scope, job, versions) {
    const active = running.get(job.id)
    if (active && active.scope.root === scope.root && active.scope.owner === scope.owner) return active.job
    if (job.status === 'running') return { ...job, status: 'interrupted', error: '上次任务已中断，可按原版本重试。' }
    // A revoked voice hides trial mixes and converted stems, including in
    // task replies. Final mixes and the source tracks remain available.
    if (job.outputs && job.project.voiceId && job.mode !== 'separate') {
      const id = job.project.voiceId
      const preview = job.mode === 'preview'
      if (!canPlayVoice(scope, id, versions)) {
        const outputs = { ...job.outputs }
        delete outputs.vocal
        if (preview) delete outputs.mix
        return { ...job, outputs, revoked: true }
      }
    }
    return job
  }
  const voiceScope = async () => ({ voiceRoot: await root(store.bootstrap) })
  async function library(items, catalog) {
    const [scope, models, speech, presets] = await Promise.all([
      voiceScope(), catalog || engines(store), items || references?.list() || [], turboSamples(store),
    ])
    return voiceLibrary(scope, models, speech, presets)
  }
  async function sample(id, signal) {
    const file = await singingSample(await voiceScope(), id, signal)
    return fs.readFile(file, { signal })
  }
  function abortVoice(id) {
    for (const task of running.values()) if (task.job.project.voiceId === id) task.controller.abort()
  }
  async function removeSpeech(id) {
    return removeSample(await voiceScope(), id, true, abortVoice)
  }
  async function state(call, signal) {
    const scope = await owner(call, signal)
    const catalog = await engines(store)
    await scope.verify(signal)
    const { profiles, voices: versions } = await library(null, catalog)
    const permissions = new Map(versions.map(v => [v.id, v]))
    const listing = transaction(scope.root, false, db => {
      const rows = sql => db.prepare(sql).all(scope.owner).map(parse)
      const projects = rows(latestProjects + ' ORDER BY r.rowid DESC')
      // Keep previews playable in history without crowding the source menu.
      const selected = new Set(projects.flatMap(p => [p.sourceId, p.singerId, p.bedId]))
      const assets = rows(`SELECT body FROM assets WHERE owner=? AND
        json_extract(body,'$.kind') IN ('source','original','instrumental') ORDER BY rowid DESC`)
        .filter(item => !item.hidden || selected.has(item.id)).map(publicAsset)
      const jobs = rows('SELECT body FROM jobs WHERE owner=? ORDER BY rowid DESC LIMIT 100').map(j => live(scope, j, permissions))
      return { projects, assets, jobs }
    })
    return { ...listing, engines: publicEngines(catalog), voices: versions, profiles }
  }

  async function withMedia(signal, run) {
    if (imports >= 2) fail('busy', '请等待正在处理的素材。', 409)
    imports++
    try { return await run(AbortSignal.any([lifetime.signal, signal].filter(Boolean))) }
    finally { imports-- }
  }

  async function align(call, { sourceId, bedId }, signal) {
    const scope = await owner(call, signal)
    const [song, bed] = transaction(scope.root, false, db => [asset(db, scope, sourceId), asset(db, scope, bedId)])
    if (song.kind !== 'source' || !['source', 'instrumental'].includes(bed.kind) || sourceId === bedId) {
      fail('input', '请分别选择完整歌曲和同版伴奏。')
    }
    return withMedia(signal, async stop => {
      const src = await verifyFile(scope, song, stop)
      const other = await verifyFile(scope, bed, stop)
      const offsetMs = await backingOffset(codec, src, other, stop)
      await scope.verify(stop)
      return { offsetMs }
    })
  }

  async function upload(call, { body, name, attachmentId, synthesis }, signal) {
    const scope = await owner(call, signal)
    return withMedia(signal, async stop => {
      const save = (source, title) => temporary(scope.root, async dir => {
        const input = path.join(dir, 'audio')
        await receive(source, input, limits.maxFileBytes, stop)
        const { file, info } = await soundtrack(codec, input, stop)
        const name = titleOf(title)
        const item = await inspect(file, codec, stop, {
          kind: 'source', title: info ? name : path.parse(name).name + '.wav',
        }, info)
        item.cache = 'import/' + item.digest
        const old = await cachedAsset(scope, item.cache, stop)
        if (old) {
          await scope.verify(stop)
          return publicAsset(old)
        }
        await commitFiles(scope, [[file, item]], stop)
        return publicAsset(item)
      })
      if (synthesis) return await save(createReadStream(synthesis.file), titleOf(synthesis.record.title) + '.wav')
      if (!attachmentId) return await save(body, name)
      const ref = call.session && audioAttachments(call.session, attachmentId)[0]
      if (!ref) fail('attachment', '当前会话没有此音频附件。', 404)
      return await withAttachmentSource({ store, ref, attachments: ctx.get('attachments'), limits, signal: stop },
        file => save(createReadStream(file), ref.name))
    })
  }

  async function save(call, data, signal) {
    const initial = await initialSettings(store, data)
    const scope = await owner(call, signal)
    return transaction(scope.root, true, db => revision(db, scope, data, { initial }))
  }
  async function start(call, data, signal, panel = false) {
    const scope = await owner(call, signal)
    if (!validId(data.requestId)) fail('request', '缺少有效请求编号。')
    const draft = renderDraft(data)
    const initial = await initialSettings(store, draft)
    const alias = isProfileId(draft?.voiceId)
    const fingerprint = draft
      ? hash('draft', draft, data.mode, data.startMs, data.endMs, panel)
      : hash(data.projectId, data.revision, data.mode, data.startMs, data.endMs, data.retryId, panel)
    const previous = db => parse(db.prepare('SELECT body FROM jobs WHERE owner=? AND request=?').get(scope.owner, data.requestId))
    let preferred
    if (alias && !transaction(scope.root, false, previous)) {
      const catalog = await engines(store)
      const profile = (await library(null, catalog)).profiles.find(p => p.id === draft.voiceId)
      preferred = profile?.versionId
      if (!preferred && profile?.engine) {
        const bound = await bind(scope, { profileId: profile.id, sampleId: profile.sampleId, engine: profile.engine }, catalog, profile, signal)
        preferred = bound.id
      }
    }
    await scope.verify(signal)
    const item = transaction(scope.root, true, db => {
      const prev = previous(db)
      if (prev) {
        if (prev.fingerprint !== fingerprint) fail('request', '请求编号已被其他操作使用。', 409)
        return { prior: live(scope, prev) }
      }
      if (alias) {
        if (!preferred) fail('version', '此音色已停用或没有可用的翻唱引擎。', 409)
        draft.voiceId = preferred
      }
      const retry = data.retryId && live(scope, jobRow(db, scope, data.retryId))
      if (retry && !['cancelled', 'failed', 'interrupted'].includes(retry.status)) fail('retry', '此任务不可重试。', 409)
      // Rejecting an invalid range, a stale edit or a busy renderer rolls back
      // the provisional revision along with the job.
      const project = draft ? revision(db, scope, draft, { rendering: true, tool: !panel, initial })
        : retry ? retry.project : validId(data.projectId) && newest(db, scope.owner, data.projectId)
      if (!project || (!draft && !retry && data.revision !== project.revision)) fail('conflict', '请重新打开作品的最新版本。', 409)
      const mode = retry ? retry.mode : data.mode
      if (!['separate', 'preview', 'full'].includes(mode)) fail('mode', '请选择有效的制作方式。')
      if (mode === 'separate' && project.input !== 'song' && !project.splitHarmony && !project.singerId && !project.dereverb) {
        fail('mode', '已有干声可选择分离主唱、提取指定歌手或去混响。')
      }
      const startMs = retry ? retry.startMs : mode === 'preview' ? number(data.startMs, 0, project.durationMs - 1, 0) : 0
      const endMs = retry ? retry.endMs : mode === 'preview'
        ? number(data.endMs, startMs + 1, Math.min(startMs + 30000, project.durationMs), Math.min(startMs + 30000, project.durationMs))
        : project.durationMs
      if (endMs - startMs < 100) fail('range', '选段太短，请至少选择 100 毫秒。')
      if (call.agent && mode !== 'separate' && !project.voiceId) fail('version', '请先为工程选择可用的翻唱音色。')
      if (project.voiceId && mode !== 'separate') checkVoice(scope, project.voiceId)
      if (running.size) fail('busy', '另一项制作任务正在处理，请稍后再试。', 409)
      const job = { id: uid(), project, mode, startMs, endMs, fingerprint, retryId: retry?.id,
        status: 'running', phase: 'preparing', progress: 0, reused: [], createdAt: now() }
      db.prepare('INSERT INTO jobs VALUES(?,?,?,?)').run(scope.owner, job.id, data.requestId, JSON.stringify(job))
      return { job }
    })
    if (item.prior) return item.prior
    const job = item.job
    const controller = new AbortController()
    const task = { scope, controller, job }
    running.set(job.id, task)
    task.promise = run(task)
    return job
  }
  async function run({ job, controller, scope }) {
    const signal = controller.signal
    try {
      await render(store, codec, scope, job, signal, {
        update(phase, progress) { Object.assign(job, { phase, progress }) },
        commit(db, outputs) {
          signal.throwIfAborted()
          if (running.get(job.id)?.job !== job) fail('stale', '任务已过期。', 409)
          saveJob(db, scope, { ...job, status: 'done', phase: 'done', progress: 1, outputs, endedAt: now() })
        },
      })
    } catch (err) {
      const status = lifetime.signal.aborted ? 'interrupted' : signal.aborted ? 'cancelled' : 'failed'
      try {
        transaction(scope.root, true, db => saveJob(db, scope, { ...job, status, phase: status,
          error: signal.aborted ? '制作已停止。' : safeMessage(err), endedAt: now() }))
      } catch { /* A missing terminal write is recovered as interrupted. */ }
    } finally {
      running.delete(job.id)
      store.changed?.()
    }
  }
  async function task(call, id, cancel, signal) {
    const scope = await owner(call, signal)
    const item = transaction(scope.root, false, db => jobRow(db, scope, id))
    const result = live(scope, item)
    if (cancel && result.status === 'running') running.get(id).controller.abort()
    return result
  }
  // Encode on demand. Browser range requests for the same mix share a job,
  // and the derivative is never a new user-selectable source or audition.
  async function exportMix(scope, row, signal) {
    const key = hash('mp3-320-v1', scope.root, scope.owner, row.id, row.digest)
    const old = await cachedAsset(scope, key, signal)
    if (old) return old
    if (exports.has(key)) return exports.get(key)
    if (exports.size >= 2) fail('busy', '请等待正在导出的混音。', 409)
    const stop = AbortSignal.any([lifetime.signal, signal].filter(Boolean))
    const task = temporary(scope.root, async dir => {
      const output = path.join(dir, 'mix.mp3')
      await encodeMp3(codec, await verifyFile(scope, row, stop), output, stop)
      const item = await inspect(output, codec, stop, { kind: 'mp3', title: row.title, parents: [row.id], cache: key })
      await commitFiles(scope, [[output, item]], stop, () => {
        if (row.voiceId && row.trial) checkVoice(scope, row.voiceId)
      })
      return item
    })
    exports.set(key, task)
    try { return await task } finally { exports.delete(key) }
  }
  async function tracks(call, id, signal, head) {
    const scope = await owner(call, signal)
    const job = transaction(scope.root, false, db => jobRow(db, scope, id))
    return archive(scope, job, AbortSignal.any([lifetime.signal, signal].filter(Boolean)), head)
  }
  async function audio(call, id, signal, format) {
    const scope = await owner(call, signal)
    const row = transaction(scope.root, false, db => asset(db, scope, id))
    if (row.kind === 'mp3') fail('asset', '请从原混音下载。', 404)
    if (format && row.kind !== 'mix') fail('format', '仅支持将混音导出为 MP3。')
    const file = fileOf(scope, row)
    const stat = await fs.lstat(file).catch(() => null)
    if (!stat?.isFile() || stat.size !== row.bytes) fail('asset', '素材已更改或移除。', 404)
    await scope.verify(signal)
    if (row.voiceId && (row.trial || row.kind !== 'mix')) checkVoice(scope, row.voiceId)
    if (format === 'mp3') {
      const mp3 = await exportMix(scope, row, signal)
      await scope.verify(signal)
      if (row.voiceId && row.trial) checkVoice(scope, row.voiceId)
      return { file: fileOf(scope, mp3), mime: mp3.mime, title: row.title, kind: row.kind }
    }
    return { file, mime: row.mime, title: row.title, kind: row.kind }
  }
  function bind(scope, data, catalog, profile, signal) {
    const prepare = () => prepareVoice(scope, data, catalog, profile, signal)
    return profile?.sampleType === 'speech' ? references.bindSpeech(prepare) : prepare()
  }
  async function voice(call, data, signal) {
    const scope = await owner(call, signal)
    if (data.action === 'suggest') {
      return withMedia(signal, stop => suggestReference(scope, data, codec, stop))
    }
    if (data.action === 'removeSample') {
      await removeSample(scope, data.id, false, abortVoice)
      return { removed: true }
    }
    const catalog = await engines(store)
    const profile = data.profileId && (await library(null, catalog)).profiles.find(p => p.id === data.profileId)
    if (data.action === 'prepare') return bind(scope, data, catalog, profile, signal)
    if (data.action === 'add' || data.action === 'extract') {
      return withMedia(signal, stop => registerVoice(scope, data, catalog, codec, stop, profile))
    }
    return changeVoice(scope, data, catalog, signal, abortVoice)
  }
  async function remove(call, id, signal) {
    const scope = await owner(call, signal)
    const file = transaction(scope.root, true, db => {
      const row = asset(db, scope, id)
      if (row.kind !== 'source' || db.prepare(`SELECT 1 FROM revisions WHERE owner=? AND
        ? IN (json_extract(body,'$.sourceId'), json_extract(body,'$.bedId'), json_extract(body,'$.singerId'))`)
        .get(scope.owner, id)) fail('used', '素材仍被作品版本引用，无法删除。', 409)
      db.prepare('DELETE FROM assets WHERE owner=? AND id=?').run(scope.owner, id)
      return fileOf(scope, row)
    })
    await fs.rm(file, { force: true })
    return { ok: true }
  }
  return { state, library, sample, removeSpeech, upload, align, save, start, task, audio, tracks, voice, remove, isBusy: () => imports > 0 || running.size > 0 || exports.size > 0,
    dispose() {
      lifetime.abort()
      for (const task of running.values()) task.controller.abort()
      return Promise.allSettled([...exports.values(), ...Array.from(running.values(), task => task.promise)])
    } }
}
