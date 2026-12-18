import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { isFile, analysisRuntime, localEnv } from './local-runtime.js'
import { runLimited } from './media-codec.js'
import { startModel } from './model-resources.js'
import { attachmentError } from './attachment-audio.js'

const bridge = fileURLToPath(new URL('../tools/media/analysis_models.py', import.meta.url))
const bad = message => attachmentError('bad-media-search', message, 400)
const digest = s => createHash('sha256').update(s).digest('base64url')

async function localModel(store, kind) {
  const runtime = await analysisRuntime(store, kind)
  const config = runtime?.config[kind]
  if (!config) return
  const python = runtime.locate(config.python)
  const dir = runtime.locate(config.directory)
  const packages = runtime.locate(config.packages)
  const companion = kind === 'speakers' ? 'embedding.onnx' : 'tokenizer.json'
  if (!dir || !await isFile(python) || !await isFile(path.join(dir, 'model.onnx'))
    || !await isFile(path.join(dir, companion))) return
  const args = ['-I', '-X', 'utf8', bridge, kind, dir]
  if (packages) args.push(packages)
  return {
    key: digest(JSON.stringify([python, dir, packages, config.version])),
    async run(input, signal) {
      return (await startModel(store, kind, signal, () => runLimited(python, args, {
        cwd: runtime.root, env: localEnv(runtime.root), input, signal,
        limit: kind === 'speakers' ? 64 * 1024 : 4 * 1024 * 1024, timeout: 120000 }))).data
    },
  }
}

export async function indexStatus(store) {
  const [speakers, semantic] = await Promise.all(['speakers', 'semantic'].map(kind => localModel(store, kind)))
  return { speakers: !!speakers, semantic: !!semantic }
}

export function speakerTimeline(rows, clip, segments) {
  if (!Array.isArray(rows) || rows.length > 500) throw bad('说话人分段无效。')
  const labels = new Map()
  const turns = []
  const overlaps = []
  for (const [start, end, id] of rows) {
    if (![start, end, id].every(Number.isSafeInteger) || id < 0 || start < 0 || end <= start) continue
    const startMs = start + clip.startMs, endMs = Math.min(clip.endMs, end + clip.startMs)
    if (startMs >= endMs) continue
    if (!labels.has(id)) labels.set(id, 'S' + (labels.size + 1))
    const speaker = labels.get(id)
    const turn = { startMs, endMs, speaker }
    const linked = segments?.filter(s => s.id && s.startMs < endMs && s.endMs > startMs).map(s => s.id)
    if (linked?.length) turn.segmentIds = linked.slice(0, 12)
    for (const prev of turns) {
      if (prev.speaker === speaker || prev.endMs <= startMs || overlaps.length >= 100) continue
      overlaps.push({ startMs, endMs: Math.min(endMs, prev.endMs), speakers: [prev.speaker, speaker] })
    }
    turns.push(turn)
  }
  return { source: 'sherpa-onnx', scope: 'clip', turns, overlaps }
}

export async function diarize(store, clip, segments, signal) {
  const engine = await localModel(store, 'speakers')
  if (!engine) throw attachmentError('no-speakers', '未配置本机说话人模型。', 409)
  const data = await engine.run(clip.pcm, signal)
  return speakerTimeline(JSON.parse(data), clip, segments)
}

function transcriptRows(saved) {
  if (saved?.status !== 'done') return []
  const rows = []
  for (const s of saved.segments || []) {
    const text = String(s.editedText ?? s.text ?? '').trim()
    for (let offset = 0; offset < text.length; offset += 200) {
      rows.push({ startMs: s.startMs, endMs: s.endMs, kind: 'speech', segmentId: s.id, text: text.slice(offset, offset + 200) })
    }
  }
  return rows
}

// This cache is per Host instance. Only the session-bound, byte-verified
// sourceRef + track + transcript revisions can address an entry. No PCM,
// vectors or generated descriptions are written to the user's library.
export function createMediaIndex(store) {
  const sources = new Map()
  function entry(ref, track, saved) {
    const key = [ref, track, saved?.status, saved?.revision, saved?.textRevision].join(':')
    const data = sources.get(key) || { rows: new Map(), vectors: new Map(), evicted: false }
    sources.delete(key)
    sources.set(key, data)
    if (sources.size > 8) sources.delete(sources.keys().next().value)
    return data
  }
  function remember(details, saved) {
    const { sourceRef, audioTrack, transcript, events, measurements, speakers, understanding } = details
    const data = entry(sourceRef, audioTrack, saved)
    function add(range, kind, text) {
      if (!text) return
      const { startMs, endMs } = range
      const item = { startMs, endMs, kind, text: text.slice(0, 240) }
      data.rows.set(JSON.stringify(item), item)
      if (data.rows.size > 4096) {
        data.rows.delete(data.rows.keys().next().value)
        data.evicted = true
      }
    }
    if (transcript?.source === 'SenseVoice') for (const s of transcript.segments) add(s, 'speech', s.text)
    for (const win of events?.windows || []) add(win, 'event', win.labels.map(l => l.label).join(' / '))
    for (const t of measurements?.tones || []) add(t, 'tone', '稳定音调 ' + t.hz + ' Hz')
    for (const b of measurements?.bursts || []) add(b, 'burst', '短促峰值')
    for (const s of speakers?.overlaps || []) add(s, 'overlap', '人声重叠')
    for (const relation of details.scene?.relations || []) add(relation, 'relation', relation.text)
    for (const result of [understanding, ...(understanding?.reviews || [])]) {
      if (!result || result.failed) continue
      // Do not promote disputed descriptions into later search results.
      const disputed = row => details.scene?.conflicts.some(c => c.startMs < row.endMs && c.endMs > row.startMs
        && (result === understanding || c.status !== 'confirmed'))
      if (!disputed(result)) add(result, 'summary', result.summary)
      for (const obs of result.observations) if (!disputed(obs)) add(obs, obs.kind, obs.text)
    }
  }

  async function search(source, track, args) {
    const { sourceRef, saved, signal } = source
    const { query, method = 'keyword', cursor = 0, limit = 8 } = args
    if (typeof query !== 'string' || !query.trim() || query.length > 240 || !['keyword', 'semantic'].includes(method)
      || !Number.isSafeInteger(cursor) || cursor < 0 || !Number.isInteger(limit) || limit < 1 || limit > 20) {
      throw bad('请提供 1 至 240 字的查询和有效的检索方式、分页参数。')
    }
    const data = entry(sourceRef, track, saved)
    const savedRows = transcriptRows(saved)
    const rows = [...savedRows, ...data.rows.values()].sort((a, b) => a.startMs - b.startMs)
    const page = rows.slice(cursor, cursor + 512)
    const key = query.trim().toLowerCase()
    const out = { sourceRef, audioTrack: track, method, indexed: rows.length, savedSegments: savedRows.length,
      textRevision: saved?.textRevision, cursor, scanned: page.length, evicted: data.evicted,
      scope: '已完成转写与本次运行中查看过的声音线索，不代表全部音频。', hits: [] }
    if (cursor + page.length < rows.length) out.nextCursor = cursor + page.length
    if (!rows.length) { out.scope = '还没有索引。请先转写录音，或用 view 分页分析原声。'; return out }
    if (method === 'keyword') {
      out.hits = page.filter(row => row.text.toLowerCase().includes(key))
      if (out.hits.length > limit) {
        out.scanned = page.indexOf(out.hits[limit - 1]) + 1
        out.nextCursor = cursor + out.scanned
      }
    } else if (page.length) {
      const engine = await localModel(store, 'semantic')
      if (!engine) throw attachmentError('no-embedding', '未配置本机语义向量模型，可选择关键词查找。', 409)
      const vectors = data.vectors
      const cacheKey = text => engine.key + ':' + digest(text)
      const missing = [...new Set(page.map(row => row.text))].filter(s => !vectors.has(cacheKey(s)))
      const input = [query.trim(), ...missing]
      let buf
      try { buf = await engine.run(Buffer.from(JSON.stringify(input)), signal) }
      catch (error) {
        signal.throwIfAborted()
        if (error.code === 'system-memory') throw error
        throw attachmentError('embedding-failed', '本机语义索引失败，请检查模型和 Python 依赖。', 503)
      }
      const n = buf.length / 4 / input.length
      if (!Number.isInteger(n) || n < 8 || n > 1536) throw bad('向量模型输出维度异常。')
      const values = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length))
      if (!values.every(Number.isFinite)) throw bad('向量模型输出无效。')
      missing.forEach((text, i) => vectors.set(cacheKey(text), values.slice(n * (i + 1), n * (i + 2))))
      out.hits = page.map(row => {
        const vector = vectors.get(cacheKey(row.text))
        let score = 0
        for (let i = 0; i < n; i++) score += vector[i] * values[i]
        return { ...row, score: Math.round(score * 10000) / 10000 }
      }).sort((a, b) => b.score - a.score)
      while (vectors.size > 1024) vectors.delete(vectors.keys().next().value)
    }
    out.hits = out.hits.slice(0, limit)
    return out
  }
  return { search, remember, clear: () => sources.clear() }
}
