import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { clapPrompt, scanOptions } from '../host/acoustics.js'
import { commitWindow, database, linkVoices, resetMemory, saveProgress, scanWindow, timeline } from '../host/event-memory.js'
import { vectorHits } from '../host/media-archive.js'
import { motionPair, soundTargets } from '../host/media-motion.js'

const vector = (...v) => Buffer.from(Float32Array.from(v).buffer).toString('base64')
const embed = (a, b) => vector(a, b, ...Array(1022).fill(0))
const init = { completed: 0, total: 2, status: 'running' }

async function databaseFile(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'rv-index-'))
  t.after(() => fs.rm(dir, { force: true, recursive: true }))
  const file = join(dir, 'source.sqlite')
  database(file, true, db => saveProgress(db, init))
  return file
}

test('core intervals cover each millisecond once, including very short tails', () => {
  for (const duration of [1, 120, 29999, 30000, 30001, 57000, 57001, 81001, 14400000]) {
    let last = 0
    for (let i = 0; last < duration; i++) {
      const w = scanWindow(i, duration)
      assert.equal(w.from, last)
      assert.ok(w.to > last && w.to <= duration)
      assert.ok(w.endMs - w.startMs <= 30000)
      last = w.to
    }
  }
})

test('speaker assignment is one-to-one and ambiguous or weak matches stay local', () => {
  const centers = []
  assert.deepEqual([...linkVoices(centers, { 0: vector(1, 0), 1: vector(0, 1) })], [[0, 'S1'], [1, 'S2']])
  const next = linkVoices(centers, { 4: vector(.98, .199), 5: vector(.8, .6), 6: vector(.707, .707), 7: vector(0, 1) })
  assert.equal(next.get(4), 'S1')
  assert.equal(next.get(7), 'S2')
  assert.equal(next.has(5), false)
  assert.equal(next.has(6), false)
  assert.equal(centers.length, 2)
  assert.equal(centers[0].count, 2)
  assert.equal(linkVoices(centers, { 8: vector(-1, 0) }).get(8), 'S3')
})

test('checkpoint, merged events, embeddings and private centers survive reopen and roll back together', async t => {
  const file = await databaseFile(t)
  const first = scanWindow(0, 46000), last = scanWindow(1, 46000)
  const commit = models => database(file, true, (db, s) => commitWindow(db, s, first, 0,
    { tones: [{ startMs: 28000, endMs: 30000, hz: 880 }] }, models))
  assert.throws(() => commit({ vectors: [['sound', 500, 1400, vector(1, 0)]], voices: { 1: vector(1, 0) } }))
  database(file, false, (db, state) => {
    assert.equal(state.completed, 0)
    assert.equal(timeline(db, {}).hits.length, 0)
    assert.equal(db.prepare('select count(*) as n from voices').get().n, 0)
  })
  const firstState = commit({ turns: [[26000, 30000, 1]], voices: { 1: vector(1, 0) },
    vectors: [['sound', 500, 1460, embed(1, 0)], ['sound', 980, 1940, embed(.9, .436)]] })
  assert.equal(firstState.coveredMs, 28500)
  database(file, true, (db, s) => commitWindow(db, s, last, 27000,
    { tones: [{ startMs: 27000, endMs: 30700, hz: 881 }] },
    { turns: [[0, 5500, 9], [3500, 4900, 2]], voices: { 9: vector(1, 0) },
      vectors: [['sound', 2400, 3360, embed(.8, .6)]] }))
  database(file, false, (db, s) => {
    assert.equal(s.status, 'done')
    assert.equal(s.coveredMs, 46000)
    const saved = { status: 'done', revision: 2, textRevision: 5, segments: [
      { id: 's-1', startMs: 28000, endMs: 28800, text: 'private' }] }
    const page = timeline(db, { kind: 'speaker' }, saved)
    assert.equal(page.hits.length, 2)
    assert.equal(page.hits[0].speaker, 'S1')
    assert.equal(page.hits[0].endMs, 32500)
    assert.deepEqual(page.hits[0].segmentIds, ['s-1'])
    assert.equal(page.textRevision, 5)
    assert.equal(page.hits[1].uncertain, true)
    assert.doesNotMatch(JSON.stringify(page), /private|embedding|center/)
    assert.equal(timeline(db, { kind: 'overlap' }).hits[0].startMs, 30500)
    const tones = timeline(db, { kind: 'tone' }).hits
    assert.equal(tones.length, 1)
    assert.equal(tones[0].endMs, 30700)
    const ref = new Float32Array(1024)
    ref[0] = 1
    const found = vectorHits(db, 'sound', ref, null, 10)
    assert.deepEqual(found.map(h => h.startMs), [500, 29400])
    assert.equal(vectorHits(db, 'sound', ref, { startMs: 350, endMs: 2600 }, 10)[0].startMs, 29400)
    assert.throws(() => timeline(db, { cursor: -1 }))
  })
  database(file, true, resetMemory)
  database(file, false, (db, s) => {
    assert.equal(s, null)
    assert.equal(timeline(db, {}).hits.length, 0)
  })
})

test('archive options are opt-in for source separation, reject missing components and untrusted paths', () => {
  const available = { speakers: false, sound: true, clap: true, stems: true }
  assert.equal(scanOptions(available).stems, false)
  assert.equal(scanOptions(available).sound, true)
  assert.throws(() => scanOptions(available, { speakers: true }), /缺少/)
  assert.throws(() => scanOptions(available, { python: 'other' }))
  assert.throws(() => scanOptions(available, { sound: 'yes' }))
  assert.equal(clapPrompt('哪里有狗叫'), 'dog barking')
  assert.equal(clapPrompt('音乐'), 'the sound of music')
  assert.equal(clapPrompt('a door slamming'), 'a door slamming')
  assert.throws(() => clapPrompt('无法映射的描述'), /英文/)
})

test('dynamic frame planner de-duplicates triggers and does not invent motion in a static clip', () => {
  const selected = soundTargets({ startMs: 0, endMs: 5000, measurements: {
    tones: [{ startMs: 810 }, { startMs: 4300 }], bursts: [{ peakAtMs: 800 }] } }, 2)
  assert.deepEqual(selected.map(t => t.timeMs), [800, 4300])
  const pair = motionPair([{ timeMs: 760, change: 0 }, { timeMs: 810, change: .01 }], selected[0])
  assert.equal(pair.review.change, null)
  assert.equal(pair.review.offsetMs, undefined)
  assert.equal(pair.chosen.length, 2)
})
