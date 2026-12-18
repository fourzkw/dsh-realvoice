import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { createModelResources, memoryPolicy, modelControls } from '../host/model-resources.js'
import { createLocalAudio } from '../host/local-audio.js'
import { createAsrWorkers } from '../host/managed-asr.js'
import { createMediaService } from '../host/media-view.js'
import { recordingDir, saveMeta } from '../host/storage.js'
import { pcmToWav } from '../host/speech.js'

const high = 12288
const free = (physicalMiB = high, commitMiB = high) => ({ physicalMiB, commitMiB })
const denied = { code: 'system-memory' }
async function fixture(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'realvoice-guard-'))
  t.after(() => fs.rm(root, { force: true, recursive: true, maxRetries: 3 }))
  await fs.writeFile(join(root, 'realvoice.json'), '{}')
  return root
}

test('admission uses the lower system counter, startup estimates and input size', () => {
  for (const sample of [n => free(n), n => free(high, n)]) {
    for (const [kind, min] of Object.entries({ inference: 4352, sensevoice: 6144, scan: 6144,
      gemma: 8192, 'e4b-qat': 10240, paraformer: 8192, nano: 8192, stems: 8192, v5turbo: 8192 })) {
      assert.equal(memoryPolicy(sample(min - 1), kind).allowed, false, kind)
      assert.equal(memoryPolicy(sample(min), kind).allowed, true, kind)
    }
    assert.equal(memoryPolicy(sample(4095), 'inference').level, 'critical')
    assert.equal(memoryPolicy(sample(4096), 'scan').level, 'low')
    assert.equal(memoryPolicy(sample(6144), 'scan').level, 'caution')
    assert.equal(memoryPolicy(sample(8192), 'scan').level, 'normal')
    assert.equal(memoryPolicy(sample(4400), 'inference', 48.1).allowed, false)
  }
})

test('unreadable counters fail closed and never leak a queued start or a stale success', async () => {
  let next = free()
  const r = createModelResources({}, () => next)
  await r.check('gemma')
  for (next of [undefined, free(NaN), free(high, -1), { physicalMiB: high }]) {
    await assert.rejects(r.cold('gemma', null, () => assert.fail()), denied)
    assert.equal((await r.status()).level, 'unknown')
    await assert.rejects(r.check('inference'), denied)
  }
  next = free()
  assert.equal(await r.cold('scan', null, () => 1), 1)
})

test('cold starts prioritize live work then transcription then analysis, FIFO within a class', async () => {
  const r = createModelResources({}, free)
  const log = []
  const occupied = await r.enter('gemma')
  const enqueue = (kind, priority, signal) => r.cold(kind, signal, () => { log.push(kind) }, priority)
  const abort = new AbortController()
  const jobs = [enqueue('scan'), enqueue('paraformer', 'transcription'), enqueue('clap'),
    enqueue('nano', 'transcription'), enqueue('v5turbo', 'realtime')]
  const cancelled = assert.rejects(enqueue('events', 'realtime', abort.signal), { name: 'AbortError' })
  abort.abort()
  await cancelled
  const waiting = await r.status()
  assert.equal(waiting.waiting, 5)
  assert.equal(waiting.starting, 'gemma')
  assert.equal(log.length, 0)
  occupied()
  occupied()
  await Promise.all(jobs)
  assert.deepEqual(log, ['v5turbo', 'paraformer', 'nano', 'scan', 'clap'])
  assert.equal((await r.status()).starting, null)
})

test('each dequeued start uses fresh headroom even after a failure and disposal cancels waiters', async () => {
  let sample = free()
  const r = createModelResources({}, () => sample)
  const failed = r.cold('scan', null, () => { sample = free(7000); throw new Error('load') })
  const waiting = r.cold('gemma', null, () => assert.fail())
  await Promise.all([assert.rejects(failed, /load/), assert.rejects(waiting, denied)])
  const leave = await r.enter('scan')
  const stopped = assert.rejects(r.enter('scan'), { name: 'AbortError' })
  r.dispose()
  leave()
  await stopped
  await assert.rejects(r.enter('scan'), { name: 'AbortError' })
})

test('only explicit releases unload idle managed models, never busy or loading workers', async () => {
  const states = { gemma: 'busy', v5turbo: 'loading', nano: 'cold', paraformer: 'ready' }
  const release = id => { states[id] = 'cold' }
  const models = modelControls({
    store: { resources: createModelResources({}, () => free(high, 3000)) },
    media: { localAudio: { phase: () => states.gemma, release: () => release('gemma') } },
    tts: { turboState: () => ({ phase: states.v5turbo }), releaseTurbo: () => release('v5turbo') },
    asr: { phase: id => states[id], release },
  })
  assert.equal((await models('status')).models.paraformer, 'ready')
  for (const bad of [undefined, 'sensevoice', '__proto__', ['gemma'], 1234]) {
    await assert.rejects(models('release', bad), { code: 'model-action' })
  }
  const result = await models('release', 'idle')
  assert.deepEqual(result.skipped, ['gemma', 'v5turbo'])
  assert.deepEqual(result.released, ['paraformer'])
  states.gemma = states.v5turbo = 'ready'
  assert.deepEqual((await models('release', 'gemma')).released, ['gemma'])
  assert.equal(states.v5turbo, 'ready')
})

test('Gemma stays resident through idle time, critical pressure and denied inference', async t => {
  const root = await fixture(t)
  const gemma = { server: 'server', model: 'base', projector: 'projection' }
  for (const file of Object.values(gemma)) await fs.writeFile(join(root, file), 'fixture')
  await fs.writeFile(join(root, 'realvoice.json'), JSON.stringify({ version: 1, root, gemma }))
  let sample = free(), starts = 0, kills = 0
  const resources = createModelResources({}, () => sample)
  const store = { bootstrap: root, resources }
  const serve = current => {
    starts++
    current.child = { kill() { kills++ } }
    return () => {}
  }
  const audio = createLocalAudio(store, () => null, () => null, serve)
  t.after(() => audio.dispose())
  const { signal } = new AbortController()
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  await audio.use(signal, () => {
    assert.equal(audio.phase(), 'busy')
    assert.equal(audio.release(), false)
  })
  sample = free(high, 3000)
  await resources.status(true)
  t.mock.timers.tick(3600000)
  await assert.rejects(audio.use(signal, () => assert.fail()), denied)
  assert.equal(audio.phase(), 'ready')
  assert.equal(kills, 0)
  assert.equal(audio.release(), true)
  assert.equal(kills, 1)
  await assert.rejects(audio.use(signal, () => assert.fail()), denied)
  assert.equal(starts, 1)
  assert.equal(audio.phase(), 'cold')
  // VRAM falls after warmup. A CPU retry must not bypass a new commit shortage.
  sample = free()
  let probes = 0
  const gpu = createLocalAudio(store, () => {
    if (!probes++) return 6200
    sample = free(high, 6400)
    return 800
  }, () => 6000, serve)
  t.after(() => gpu.dispose())
  await assert.rejects(gpu.use(signal, () => assert.fail()), denied)
  assert.equal(starts, 2)
  assert.equal(kills, 2)
  assert.equal(gpu.phase(), 'cold')
})

test('managed ASR protects pending requests and keeps its warm model on low memory', async t => {
  let sample = free(), kills = 0
  const resources = createModelResources({}, () => sample)
  const ops = []
  const workers = createAsrWorkers(() => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() { kills++ } })
    child.stdin.on('data', line => {
      ops.push(JSON.parse(line).op)
      child.stdout.write('{"ok":true,"device":"cpu"}\n')
    })
    return child
  }, resources)
  t.after(() => workers.dispose())
  const entry = { id: 'nano', root: tmpdir(), python: 'fixture', device: 'cpu' }
  const task = workers.run(entry, { audioPath: 'input.wav' })
  assert.throws(() => workers.release('nano'), { code: 'asr-busy' })
  await task
  assert.deepEqual(ops, ['prepare', 'transcribe'])
  assert.equal(workers.phase('nano'), 'ready')
  sample = free(4000)
  await resources.status(true)
  await assert.rejects(workers.run(entry, { audioPath: 'input.wav' }), denied)
  assert.equal(kills, 0)
  assert.equal(workers.phase('nano'), 'ready')
  workers.release('nano')
  assert.equal(kills, 1)
  assert.equal(workers.phase('nano'), 'cold')
})

test('low commit pauses after the first window and manual resume merges a boundary event', async t => {
  const root = await fixture(t)
  const id = randomUUID()
  const dir = recordingDir(root, id)
  await fs.mkdir(dir, { recursive: true })
  const samples = new Int16Array(16000 * 32)
  for (let i = 27 * 16000; i < 31 * 16000; i++) samples[i] = 9000 * Math.sin(2 * Math.PI * 900 * i / 16000)
  await fs.writeFile(join(dir, 'audio.wav'), pcmToWav(samples))
  await saveMeta(root, id, { id })
  let sample = free(), windows = 0
  const resources = createModelResources({}, () => sample)
  const check = resources.check
  resources.check = (kind, signal, extra, fresh) => {
    if (kind === 'scan' && !fresh && ++windows === 2) sample = free(high, 5100)
    return check(kind, signal, extra, true)
  }
  const media = createMediaService({}, { store: { bootstrap: root, resources }, config: {},
    limits: { maxDurationMs: 120000, maxCanonicalBytes: 2000000 } })
  t.after(() => media.dispose())
  const archive = (operation, args) => media.archive({ libraryOnly: true, dataRoot: root }, { operation, recordingId: id, ...args })
  async function finish(operation) {
    let state = await archive(operation)
    for (let i = 0; state.status === 'running' && i < 100; i++) {
      await delay(30)
      state = await archive('progress')
    }
    return state
  }
  const paused = await finish('scan')
  assert.equal(paused.status, 'paused')
  assert.match(paused.message, /内存保护/)
  assert.equal(paused.completed, 1)
  assert.equal(paused.coveredMs, 28500)
  await assert.rejects(archive('scan', { rebuild: true }), denied)
  assert.equal((await archive('progress')).completed, 1)
  sample = free()
  assert.equal((await archive('progress')).status, 'paused')
  const done = await finish('resume')
  assert.equal(done.status, 'done')
  assert.equal(done.coveredMs, 32000)
  const { hits } = await archive('timeline', { kind: 'tone' })
  assert.equal(hits.length, 1)
  assert.equal(hits[0].startMs, 27000)
  assert.equal(hits[0].endMs, 31000)
})
