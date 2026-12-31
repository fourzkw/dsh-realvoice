import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../skills/realvoice-setup/scripts/preferences.mjs', import.meta.url))

async function library(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'rv-preferences-'))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }))
  const run = patch => {
    const args = patch === undefined ? [script, home] : [script, home, '--save']
    const result = spawnSync(process.execPath, args, {
      cwd: home, encoding: 'utf8', input: JSON.stringify(patch), windowsHide: true, timeout: 12000,
    })
    assert.ifError(result.error)
    return result
  }
  function preferences(patch) {
    const { status, stdout, stderr } = run(patch)
    assert.equal(status, 0, stderr)
    return JSON.parse(stdout)
  }
  return { home, file: path.join(home, 'setup-preferences.json'), run, preferences }
}

test('model preferences keep the exact root and merge pins while replacing the feature list', async t => {
  const { home, preferences } = await library(t)
  const modelRoot = path.join(home, '我的 模型')
  await mkdir(modelRoot)
  const light = { version: 1, features: ['asr', 'tts', 'conversation'], priority: 'light', modelRoot, pinnedModels: { asr: 'qwen3-asr' } }
  assert.deepEqual(preferences(light), light)
  assert.deepEqual(preferences(), light)
  assert.deepEqual(preferences({ priority: 'quality' }), { ...light, priority: 'quality' })
  const features = ['asr', 'cover', 'conversation']
  const updated = { ...light, features, priority: 'quality', pinnedModels: { asr: 'qwen3-asr', cover: 'soulx' } }
  assert.deepEqual(preferences({ features, pinnedModels: { cover: 'soulx' } }), updated)
  assert.deepEqual(preferences(), updated)
})

test('an explicit opt-out is distinct from an untouched library', async t => {
  const first = await library(t)
  const other = await library(t)
  const skip = { version: 1, features: [] }
  assert.deepEqual(first.preferences(skip), skip)
  assert.equal(other.preferences(), null)
  assert.deepEqual(await readdir(other.home), [])
  assert.deepEqual(first.preferences(), skip)
})

test('a repeat upgrade is read-only and an overlapping update preserves both files', async t => {
  const { file, home, preferences, run } = await library(t)
  const saved = preferences({ features: ['asr'], priority: 'light', modelRoot: path.join(home, 'models') })
  assert.deepEqual(preferences({ priority: 'light' }), saved)
  assert.deepEqual(await readdir(home), ['setup-preferences.json'])
  await writeFile(file + '.tmp', 'another writer')
  assert.ok(run({ priority: 'quality' }).status > 0)
  assert.equal(await readFile(file + '.tmp', 'utf8'), 'another writer')
  assert.deepEqual(preferences(), saved)
})

test('invalid patches and unreadable or future preferences leave the original bytes intact', async t => {
  const { home, file, run } = await library(t)
  const saved = { version: 1, features: ['tts'], priority: 'light', modelRoot: path.join(home, 'models') }
  const original = JSON.stringify(saved, null, 2)
  await writeFile(file, original)
  for (const patch of [{ priority: 'balanced' }, { modelRoot: 'relative' }, { allowDownload: true }]) {
    assert.ok(run(patch).status > 0)
    assert.equal(await readFile(file, 'utf8'), original)
  }
  for (const invalid of ['{', JSON.stringify({ ...saved, version: 2 })]) {
    await writeFile(file, invalid)
    assert.ok(run().status > 0)
    assert.ok(run(saved).status > 0)
    assert.equal(await readFile(file, 'utf8'), invalid)
  }
})
