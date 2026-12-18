import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { AsrError, createAsrEngine } from '../host/asr-engine.js'
import { moveCacheRoot, normalizeModelDir, __testing } from '../host/model-dir.js'

// A bridge stand-in that reports the model directory it was handed, so the
// adapter can be checked without Python or a GPU.
const FAKE_CLI = `
let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => { input += chunk })
process.stdin.on('end', () => {
  const request = JSON.parse(input.split('\\n')[0] || '{}')
  console.log(JSON.stringify({
    ok: true,
    engine: 'funasr',
    device: 'cpu',
    modelDir: process.env.AUDIO_WORKBENCH_MODEL_DIR || null,
    requestModelDir: request.modelDir || null,
    engines: [{ id: 'paraformer', loaded: false }, { id: 'nano', loaded: false }],
  }))
})
`

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-models-'))
  return root
}

function seed(dir, files) {
  for (const [name, size] of Object.entries(files)) {
    const target = path.join(dir, name)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, Buffer.alloc(size, 1))
  }
}

async function withDefaultCaches(root, run) {
  const previous = { ms: process.env.MODELSCOPE_CACHE, hf: process.env.HF_HOME }
  process.env.MODELSCOPE_CACHE = path.join(root, 'default', 'modelscope')
  process.env.HF_HOME = path.join(root, 'default', 'huggingface')
  try {
    return await run()
  } finally {
    if (previous.ms === undefined) delete process.env.MODELSCOPE_CACHE
    else process.env.MODELSCOPE_CACHE = previous.ms
    if (previous.hf === undefined) delete process.env.HF_HOME
    else process.env.HF_HOME = previous.hf
  }
}

test('normalizeModelDir only accepts an empty value or an absolute path', () => {
  assert.deepEqual(normalizeModelDir(''), { ok: true, value: '' })
  assert.deepEqual(normalizeModelDir('   '), { ok: true, value: '' })
  assert.equal(normalizeModelDir('models').ok, false)
  assert.equal(normalizeModelDir('models').error, 'path-not-absolute')
  assert.equal(normalizeModelDir('x'.repeat(400)).error, 'path-too-long')
  const absolute = normalizeModelDir(path.join(os.tmpdir(), 'aw-models-abs'))
  assert.equal(absolute.ok, true)
  assert.equal(absolute.value, path.resolve(path.join(os.tmpdir(), 'aw-models-abs')))
})

test('a redirected default cache cannot be moved into itself or double-counted', async t => {
  const root = makeRoot()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  await withDefaultCaches(root, async () => {
    const engine = createAsrEngine({ store: { bootstrap: root } })
    t.after(() => engine.dispose())
    const dir = path.join(root, 'external')
    const target = path.join(dir, 'modelscope')
    const link = process.env.MODELSCOPE_CACHE
    seed(target, { 'hub/fixture': 18 })
    fs.mkdirSync(path.dirname(link))
    fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
    const storage = await engine.saveModelDir(dir)
    assert.equal(storage.bytes, 18)
    assert.equal(storage.legacyBytes, 0)
    assert.equal(storage.canMigrate, false)
    assert.equal((await moveCacheRoot('modelscope', link, target)).same, true)
    assert.equal((await moveCacheRoot('modelscope', target, path.join(link, 'nested'))).error, 'overlap')
    assert.equal(fs.statSync(path.join(link, 'hub/fixture')).size, 18)
  })
})

test('moveCacheRoot merges directories and keeps what already exists', async () => {
  const root = makeRoot()
  const from = path.join(root, 'from')
  const to = path.join(root, 'to')
  seed(from, { 'hub/models/a.bin': 10, 'hub/models/b.bin': 20 })
  seed(to, { 'hub/keep.bin': 5 })

  const value = await moveCacheRoot('modelscope', from, to)
  // `hub` exists on both sides, so only the missing `models` folder moves.
  assert.deepEqual(value.moved, ['hub/models'])
  assert.deepEqual(value.failed, [])
  assert.ok(fs.existsSync(path.join(to, 'hub', 'models', 'a.bin')))
  assert.ok(fs.existsSync(path.join(to, 'hub', 'keep.bin')))
  assert.equal(fs.existsSync(from), false)

  // A file that already exists at the destination is kept, not overwritten.
  seed(from, { 'hub/keep.bin': 7, 'other/x.bin': 3 })
  const second = await moveCacheRoot('modelscope', from, to)
  assert.deepEqual(second.skipped, ['hub/keep.bin'])
  assert.deepEqual(second.moved, ['other'])
  assert.equal(second.complete, false)
  assert.ok(fs.existsSync(path.join(from, 'hub', 'keep.bin')))
  assert.equal(fs.statSync(path.join(to, 'hub', 'keep.bin')).size, 5)
})

test('moveCacheRoot refuses to move a directory into itself', async () => {
  const root = makeRoot()
  const from = path.join(root, 'from')
  seed(from, { 'a.bin': 1 })
  const result = await moveCacheRoot('modelscope', from, path.join(from, 'inner'))
  assert.equal(result.error, 'overlap')
  assert.ok(fs.existsSync(path.join(from, 'a.bin')))
  assert.equal(__testing.overlaps(from, path.join(from, 'inner')), true)
  assert.equal(__testing.overlaps(from, path.join(root, 'other')), false)
})

test('model storage reports the default caches and switches to a custom directory', async () => {
  const root = makeRoot()
  await withDefaultCaches(root, async () => {
    seed(path.join(root, 'default', 'modelscope'), { 'hub/models/paraformer.bin': 1024 })
    const engine = createAsrEngine({ store: { bootstrap: root } })

    const before = await engine.modelStorage()
    assert.equal(before.modelDir, null)
    assert.equal(before.source, 'missing')
    assert.equal(before.roots.length, 2)
    const modelscope = before.roots.find((item) => item.key === 'modelscope')
    assert.equal(modelscope.exists, true)
    assert.equal(modelscope.bytes, 1024)
    assert.equal(before.canMigrate, false)

    const target = path.join(root, 'models')
    const saved = await engine.saveModelDir(target)
    assert.equal(saved.modelDir, target)
    assert.equal(saved.source, 'file')
    assert.equal(saved.canMigrate, true)
    assert.ok(saved.legacy.some((item) => item.key === 'modelscope' && item.entries > 0))
    const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'asr-model-dir.json'), 'utf8'))
    assert.equal(onDisk.modelDir, target)

    // The previous directory is remembered so a later migration knows where
    // the models are.
    const custom = path.join(root, 'models-2')
    const moved = await engine.saveModelDir(custom)
    assert.equal(moved.previous, target)
    assert.ok(moved.legacy.some((item) => item.origin === target))
  })
})

test('migrating moves the downloaded models and clears the previous directory', async () => {
  const root = makeRoot()
  await withDefaultCaches(root, async () => {
    seed(path.join(root, 'default', 'modelscope'), { 'hub/models/paraformer.bin': 2048 })
    seed(path.join(root, 'default', 'huggingface'), { 'hub/nano.bin': 512 })
    const engine = createAsrEngine({ store: { bootstrap: root } })
    const target = path.join(root, 'models')
    await engine.saveModelDir(target)

    const migrated = await engine.migrateModels({ modelDir: target })
    assert.equal(migrated.complete, true)
    assert.equal(migrated.to, target)
    assert.equal(migrated.from, null)
    assert.ok(migrated.moved.every((item) => item.failed.length === 0))
    assert.ok(fs.existsSync(path.join(target, 'modelscope', 'hub', 'models', 'paraformer.bin')))
    assert.ok(fs.existsSync(path.join(target, 'huggingface', 'hub', 'nano.bin')))
    assert.equal(fs.existsSync(path.join(root, 'default', 'modelscope')), false)
    assert.equal(migrated.canMigrate, false)
    assert.equal(migrated.previous, null)
    assert.equal(migrated.bytes, 2560)
  })
})

test('a relative model directory is rejected before anything is written', async () => {
  const root = makeRoot()
  const engine = createAsrEngine({ store: { bootstrap: root } })
  await assert.rejects(
    () => engine.saveModelDir('models'),
    (error) => error instanceof AsrError && error.code === 'asr-invalid-model-dir',
  )
  assert.equal(fs.existsSync(path.join(root, 'asr-model-dir.json')), false)
})

test('command mode hands the model directory to the bridge through env and the request', async () => {
  const root = makeRoot()
  const cliPath = path.join(root, 'fake-cli.cjs')
  fs.writeFileSync(cliPath, FAKE_CLI, 'utf8')
  const engine = createAsrEngine({
    store: { bootstrap: root },
    config: { asr: { mode: 'command', command: process.execPath, args: [cliPath], timeoutMs: 20000 } },
  })
  const target = path.join(root, 'models')
  await engine.saveModelDir(target)

  const status = await engine.status(true)
  assert.equal(status.modelDir, target)
  assert.equal(status.bridgeModelDir, target)
  assert.equal(status.modelDirSource, 'file')
})
