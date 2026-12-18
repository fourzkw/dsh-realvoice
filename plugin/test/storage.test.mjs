import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { collectRecordings, saveTtsHistory, readTtsHistory, writeJsonAtomic } from '../host/storage.js'

const SESSION = 'session-storage'
const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'

test('a temporary file lock preserves the old revision until atomic replacement succeeds', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aw-retry-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const file = path.join(root, 'record.json')
  await writeJsonAtomic(file, { revision: 1 })
  const rename = fs.rename.bind(fs)
  let attempts = 0
  t.mock.method(fs, 'rename', async (from, to) => {
    if (to === file && ++attempts <= 2) {
      assert.deepEqual(JSON.parse(await fs.readFile(to, 'utf8')), { revision: 1 })
      throw Object.assign(new Error('sharing violation'), { code: process.platform === 'win32' ? 'EPERM' : 'EBUSY' })
    }
    return rename(from, to)
  })
  await writeJsonAtomic(file, { revision: 2 })
  assert.equal(attempts, 3)
  assert.deepEqual(await fs.readdir(root), ['record.json'])
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { revision: 2 })
})

test('opening the library never reads or adopts per-chat recordings and history', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aw-library-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const old = path.join(root, 'sessions', SESSION)
  await writeJsonAtomic(path.join(old, 'recordings', A, 'recording.json'), { id: A })
  await writeJsonAtomic(path.join(old, 'tts', 'history.json'), { records: [{ id: B }] })
  await fs.writeFile(path.join(old, 'tts', B + '.wav'), 'untouched')
  const readdir = fs.readdir
  const scan = t.mock.method(fs, 'readdir', (...args) => readdir(...args))
  assert.deepEqual(await collectRecordings(root), [])
  assert.deepEqual(await readTtsHistory(root), [])
  assert.deepEqual(scan.mock.calls.map(c => c.arguments[0]), [path.join(root, 'recordings')])
  assert.equal(await fs.readFile(path.join(old, 'tts', B + '.wav'), 'utf8'), 'untouched')
  assert.equal((await fs.stat(path.join(old, 'recordings', A, 'recording.json'))).isFile(), true)
})

test('one library keeps all synthesis history and scoped origins across saves', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aw-history-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const records = Array.from({ length: 55 }, (_, i) => ({
    id: randomUUID(), status: 'done', ...(i % 2 ? { sessionId: SESSION } : {}),
  }))
  await saveTtsHistory(root, records)
  assert.deepEqual(await readTtsHistory(root), records)
  assert.deepEqual(await fs.readdir(root), ['tts'])
  const saved = JSON.parse(await fs.readFile(path.join(root, 'tts', 'history.json'), 'utf8'))
  assert.equal(saved.schemaVersion, 2)
  assert.deepEqual(saved.records, records)
})

test('unreadable history cannot be silently replaced with a new empty index', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aw-broken-index-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const dir = path.join(root, 'tts')
  await fs.mkdir(dir)
  const file = path.join(dir, 'history.json')
  await fs.writeFile(file, 'invalid')
  await assert.rejects(readTtsHistory(root), /无法读取合成历史/)
  assert.equal(await fs.readFile(file, 'utf8'), 'invalid')
})

test('readTtsHistory ignores invalid record ids', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aw-storage-bad-'))
  const dir = path.join(root, 'tts')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'history.json'), JSON.stringify({
    schemaVersion: 2,
    records: [
      { id: '../../escape', title: 'bad', status: 'running' },
      { id: A, title: 'good', status: 'done' },
    ],
  }))
  const records = await readTtsHistory(root)
  assert.deepEqual(records.map((item) => item.id), [A])
  await fs.rm(root, { recursive: true, force: true })
})
