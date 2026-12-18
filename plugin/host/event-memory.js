import { dimensions, floats, invalid, similarity } from './acoustics.js'

// A 30 s inference window owns the middle of each overlap. Use the same
// half-open intervals for events, speaker turns, beats and restart checkpoints.
export function scanWindow(index, durationMs) {
  const startMs = index * 27000
  const endMs = Math.min(startMs + 30000, durationMs)
  return { startMs, endMs, from: index ? startMs + 1500 : 0, to: endMs === durationMs ? durationMs : endMs - 1500 }
}

export function linkVoices(centers, voices) {
  const links = new Map(), used = new Set()
  const candidates = Object.entries(voices || {}).map(([key, data]) => {
    const vector = floats(data)
    const matches = centers.map(c => ({ c, score: similarity(vector, c.vector) })).sort((a, b) => b.score - a.score)
    return { key: Number(key), vector, best: matches[0], second: matches[1] }
  }).sort((a, b) => (b.best?.score || 0) - (a.best?.score || 0))
  for (const { key, vector, best, second } of candidates) {
    let center = best?.c
    if (!best || best.score < .38) {
      if (centers.length === 64) continue
      center = { id: 'S' + (centers.length + 1), vector, count: 1 }
      centers.push(center)
    } else {
      if (best.score < .62 || second && best.score - second.score < .08 || used.has(center.id)) continue
      const weight = Math.min(center.count, 8)
      const mean = vector.map((x, i) => x + center.vector[i] * weight)
      const length = Math.sqrt(mean.reduce((s, x) => s + x * x, 0))
      center.vector = mean.map(x => x / length)
      center.count++
    }
    used.add(center.id)
    links.set(key, center.id)
  }
  return links
}

export function memoryEvents({ report, models, base, window, centers, index }) {
  const rows = []
  function add(kind, item, text, key = text, extra = {}) {
    const startMs = Math.max(window.from, item.startMs), endMs = Math.min(window.to, item.endMs)
    if (Number.isSafeInteger(startMs) && Number.isSafeInteger(endMs) && endMs > startMs) {
      rows.push({ kind, startMs, endMs, text, key: kind + '-' + key, ...extra })
    }
  }
  const absolute = r => ({ startMs: base + r.startMs, endMs: base + r.endMs })
  for (const t of report?.tones || []) add('tone', t, '稳定音调 ' + t.hz + ' Hz', t.hz, { hz: t.hz })
  for (const b of report?.bursts || []) add('burst', b, '短促峰值', 'peak', { peakAtMs: b.peakAtMs })
  for (const pause of report?.pauses || []) add('quiet', pause, '低电平区间')
  for (const tag of models.tags || []) {
    for (const { label, score } of tag.labels) add('tag', absolute(tag), label, label, { score })
  }
  const links = linkVoices(centers, models.voices)
  const turns = []
  for (const [a, b, local] of models.turns || []) {
    const speaker = links.get(local)
    const id = speaker || 'W' + (index + 1) + '-' + (local + 1)
    const turn = { startMs: base + a, endMs: base + b }
    add('speaker', turn, speaker ? '说话人 ' + id : '说话人待确认 ' + id, id, { speaker: id, uncertain: !speaker })
    for (const prev of turns) {
      if (prev.id === id || prev.endMs <= turn.startMs) continue
      const pair = [id, prev.id].sort().join(' + ')
      add('overlap', { ...turn, endMs: Math.min(prev.endMs, turn.endMs) }, '重叠讲话候选 ' + pair, pair)
    }
    turns.push({ ...turn, id })
  }
  for (const r of models.music || []) {
    const { kind, startMs, endMs, ...data } = r
    if (kind === 'tempo') {
      data.beats = data.beats.map(ms => ms + base).filter(ms => ms >= window.from && ms < window.to)
      if (data.beats.length) add(kind, absolute(r), '节拍 ' + r.bpm + ' BPM', startMs + base, data)
    }
    if (kind === 'music') add(kind, absolute(r), '音乐候选')
    if (kind === 'change') add(kind, absolute(r), '音乐变化 ' + data.deltaDb + ' dB', 'change', data)
    if (kind === 'mask') add(kind, absolute(r), '人声遮蔽风险' + ({ high: '高', medium: '中', low: '低' })[data.risk],
      startMs + base, data)
  }
  return rows.sort((a, b) => a.startMs - b.startMs)
}

const tables = [
  'CREATE TABLE IF NOT EXISTS progress(id INTEGER PRIMARY KEY, body TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, kind TEXT, name TEXT, label TEXT, start INTEGER, end INTEGER, data TEXT)',
  'CREATE INDEX IF NOT EXISTS by_name ON events(name, end)',
  'CREATE INDEX IF NOT EXISTS by_time ON events(start,id)',
  'CREATE TABLE IF NOT EXISTS vectors(model TEXT, start INTEGER, end INTEGER, embedding BLOB)',
  'CREATE INDEX IF NOT EXISTS by_model ON vectors(model,start)',
  'CREATE TABLE IF NOT EXISTS voices(id TEXT PRIMARY KEY, count INTEGER, center BLOB)',
  'CREATE TABLE IF NOT EXISTS windows(id INTEGER PRIMARY KEY, start INTEGER, end INTEGER, peak REAL, rms REAL)',
]

export function database(file, write, fn) {
  const Database = process.getBuiltinModule?.('node:sqlite')?.DatabaseSync
  if (!Database) throw invalid('当前宿主缺少内置 SQLite 支持。')
  const db = new Database(file, { readOnly: !write, enableDoubleQuotedStringLiterals: false })
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1500; PRAGMA temp_store=MEMORY')
    if (write) {
      db.exec('BEGIN IMMEDIATE')
      for (const statement of tables) db.exec(statement)
    }
    const state = JSON.parse(db.prepare('SELECT body FROM progress WHERE id=1').get()?.body || 'null')
    const result = fn(db, state)
    if (write) db.exec('COMMIT')
    return result
  } finally { db.close() }
}

export function saveProgress(db, state) {
  db.prepare('INSERT OR REPLACE INTO progress VALUES(1,?)').run(JSON.stringify(state))
}

export function resetMemory(db) {
  for (const table of ['progress', 'events', 'vectors', 'voices', 'windows']) db.exec('DELETE FROM ' + table)
}

function writeEvents(db, rows) {
  const find = db.prepare('SELECT id,end,data FROM events WHERE name=? AND end>=? ORDER BY end DESC LIMIT 1')
  const insert = db.prepare('INSERT INTO events(kind,name,label,start,end,data) VALUES(?,?,?,?,?,?)')
  const extend = db.prepare('UPDATE events SET end=?,data=? WHERE id=?')
  const tone = db.prepare("SELECT id,end,data FROM events WHERE kind='tone' AND end>=? ORDER BY end DESC LIMIT 1")
  for (const { kind, key, text, startMs, endMs, ...data } of rows) {
    const tolerance = { speaker: 180, tone: 30, change: 500 }[kind] || 0
    let prev = find.get(key, startMs - tolerance)
    if (!prev && kind === 'tone') {
      const alt = tone.get(startMs - tolerance)
      if (alt && Math.abs(JSON.parse(alt.data).hz - data.hz) <= Math.max(2, data.hz * .01)) prev = alt
    }
    if (prev) {
      const former = JSON.parse(prev.data)
      if (kind === 'tag') former.score = Math.max(data.score, former.score)
      extend.run(Math.max(prev.end, endMs), JSON.stringify(former), prev.id)
    } else insert.run(kind, key, text, startMs, endMs, JSON.stringify(data))
  }
}

export function commitWindow(db, state, window, base, report, models) {
  const centers = db.prepare('SELECT * FROM voices').all().map(r => ({ id: r.id, count: r.count, vector: floats(r.center) }))
  const rows = memoryEvents({ report, models, base, window, centers, index: state.completed })
  writeEvents(db, rows)
  const voice = db.prepare('INSERT OR REPLACE INTO voices VALUES(?,?,?)')
  for (const c of centers) voice.run(c.id, c.count, Buffer.from(c.vector.buffer))
  const insert = db.prepare('INSERT INTO vectors VALUES(?,?,?,?)')
  for (const [kind, first, last, data] of models.vectors || []) {
    const mid = base + (first + last) / 2
    if (mid < window.from || mid >= window.to || !Object.hasOwn(dimensions, kind)) continue
    insert.run(kind, base + first, base + last, Buffer.from(floats(data, dimensions[kind]).buffer))
  }
  db.prepare('INSERT INTO windows VALUES(?,?,?,?,?)').run(state.completed, window.startMs, window.endMs,
    report?.peakDb ?? null, report?.rmsDb ?? null)
  state.completed++
  state.coveredMs = window.to
  state.eventCount = db.prepare('SELECT COUNT(*) AS total FROM events').get().total
  if (state.completed === state.total) state.status = 'done'
  saveProgress(db, state)
  return state
}

export function timeline(db, args, saved) {
  const { kind = '', query = '', cursor = 0, startMs = 0, endMs = 86400000 } = args
  if (typeof query !== 'string' || query.length > 240 || typeof kind !== 'string' || kind.length > 32 ||
    ![startMs, endMs, cursor].every(Number.isSafeInteger) || cursor < 0 || startMs < 0 || endMs <= startMs) {
    throw invalid('请检查时间范围、事件类别、检索词和分页位置。')
  }
  const rows = db.prepare("SELECT * FROM events WHERE (?='' OR kind=?) AND end>? AND start<? " +
    'AND instr(lower(label),lower(?))>0 ORDER BY start,id LIMIT 41 OFFSET ?').all(kind, kind, startMs, endMs, query.trim(), cursor)
  const hits = rows.slice(0, 40).map(r => {
    const item = { id: r.id, kind: r.kind, text: r.label, startMs: r.start, endMs: r.end, ...JSON.parse(r.data) }
    if (saved?.status === 'done') {
      const refs = saved.segments.filter(s => s.endMs > r.start && s.startMs < r.end).slice(0, 12)
      if (refs.length) item.segmentIds = refs.map(s => s.id)
    }
    return item
  })
  return { hits, kind, query, ...(rows.length > 40 ? { nextCursor: cursor + 40 } : {}),
    ...(saved?.status === 'done' ? { revision: saved.revision, textRevision: saved.textRevision ?? saved.revision } : {}) }
}
