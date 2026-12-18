import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { memoryArgs, memoryPlan } from '../host/gemma-memory.js'
import { createVoiceProfile, defaultProfile } from '../host/voice-profile.js'
import { localEnv } from '../host/local-runtime.js'
import { createLocalAudio } from '../host/local-audio.js'
import { audioStatus } from '../host/audio-understanding.js'
import { temporaryRoot } from '../host/storage.js'

test('the QAT selector requires a complete pair and only publishes labels and stable IDs', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'realvoice-pairs-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const store = { bootstrap: root }
  const audio = createLocalAudio(store)
  t.after(() => audio.dispose())
  for (const name of ['server', 'base', 'projection', 'two', 'four', 'four-audio']) {
    await fs.writeFile(path.join(root, name), 'fixture')
  }
  const gemma = { server: 'server', model: 'base', projector: 'projection', variants: {
    'e2b-qat': { model: 'two', projector: 'missing' },
    'e4b-qat': { model: 'four', projector: 'four-audio' },
  } }
  await fs.writeFile(path.join(root, 'realvoice.json'), JSON.stringify({ version: 1, root, gemma }))
  const profile = createVoiceProfile(store)
  const settings = await profile.update({ revision: 0, understanding: 'gemma', gemmaVariant: 'e4b-qat' })
  assert.equal(audioStatus(settings).model, 'Gemma 4 E4B QAT')
  const status = await audio.status(settings)
  assert.equal(status.gemma, true)
  assert.deepEqual(status.variants, [{ id: 'e2b', label: 'Gemma 4 E2B' }, { id: 'e4b-qat', label: 'Gemma 4 E4B QAT' }])
  assert.equal((await audio.status({ gemmaVariant: 'e2b-qat' })).gemma, false)
  await assert.rejects(profile.update({ revision: 1, gemmaVariant: '../fake.gguf' }), { code: 'invalid-voice-profile' })
})

test('physical VRAM limits Gemma even when CUDA reports the WDDM process budget', () => {
  const constrained = memoryPlan(defaultProfile, 2820, 6910)
  assert.equal(constrained.target, 1796)
  assert.equal(constrained.margin, 6910 - 1796 + 384)
  assert.deepEqual(memoryArgs(constrained), [
    '--no-mmproj-offload', '--device', 'CUDA0', '--fit', 'on', '--fit-target', String(constrained.margin),
  ])
  assert.equal(memoryPlan(defaultProfile, 7200, 7000).target, 3072)
  assert.equal(memoryPlan(defaultProfile, 7000, 2700).target, 1676)
  assert.equal(memoryPlan({ ...defaultProfile, gemmaVramMiB: 1536 }, 7000, 6910).target, 1536)
})

test('manual CPU, low memory, missing and ambiguous readings never request GPU offload', () => {
  for (const plan of [
    memoryPlan({ ...defaultProfile, gemmaVramMiB: 0 }, 7500, 6900),
    memoryPlan(defaultProfile, 2047, 6910), memoryPlan(defaultProfile, 3100, 1200),
    memoryPlan(defaultProfile, null, 6910), memoryPlan(defaultProfile, 3150, null),
    memoryPlan(defaultProfile, NaN, 6910), memoryPlan(defaultProfile, 3100, '7500\n7500'),
  ]) {
    assert.equal(plan.mode, 'cpu')
    assert.deepEqual(memoryArgs(plan), ['--no-mmproj-offload', '--device', 'none', '-ngl', '0', '--no-op-offload'])
  }
})

test('validated memory settings persist independently of the provider and local child caches stay under the runtime', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'realvoice-memory-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const store = { bootstrap: root }
  const profile = createVoiceProfile(store)
  for (const patch of [{ gemmaVramMiB: -1 }, { gemmaVramMiB: '3072' }, { gemmaReserveMiB: 0 }, { gemmaReserveMiB: 1e10 }]) {
    await assert.rejects(profile.update({ revision: 0, ...patch }), { code: 'invalid-voice-profile' })
  }
  const next = await profile.update({ revision: 0, gemmaVramMiB: 0, gemmaReserveMiB: 1536 })
  assert.equal(next.understanding, 'off')
  assert.deepEqual(await createVoiceProfile(store).get(), next)
  const env = localEnv(root, 1024)
  assert.equal(await temporaryRoot(store), path.join(await fs.realpath(root), 'tmp'))
  assert.equal(env.REALVOICE_CUDA_RESERVE_MIB, '1024')
  for (const key of ['TEMP', 'TMP', 'TMPDIR', 'TORCH_HOME', 'MODELSCOPE_CACHE', 'HF_HOME', 'XDG_CACHE_HOME',
    'CUDA_CACHE_PATH', 'TRITON_CACHE_DIR', 'TORCHINDUCTOR_CACHE_DIR']) {
    const cache = path.join(root, 'cache')
    assert.ok(env[key] === cache || env[key].startsWith(cache + path.sep), key)
  }
  assert.ok((await fs.stat(env.TEMP)).isDirectory())
})
