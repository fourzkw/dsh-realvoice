import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { createModelResources, largeStartMiB, linuxReading, memoryPolicy, modelControls, systemProbe } from '../host/model-resources.js'
import { automaticReserve, memoryReserve, memoryReserveFor, memoryReserveValue } from '../host/local-runtime.js'
import { createRetention } from '../host/model-retention.js'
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
    for (const [kind, min] of Object.entries({ inference: 4352, sensevoice: 5120, scan: 5632,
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

test('studio workers check physical memory and commit independently of the reserve', () => {
  for (const [kind, ram, commit] of [
    ['htdemucs', 1792, 1792],
    ['harmony', 1536, 1536], ['roformer', 3072, 5376], ['singer', 3072, 6656],
    ['seed', 3584, 7680], ['soulx', 4096, 9728],
  ]) {
    const reserveMiB = 768
    const measure = (a, b) => memoryPolicy({ physicalMiB: ram + reserveMiB + a,
      commitMiB: b === null ? null : commit + reserveMiB + b, reserveMiB }, kind)
    assert.equal(measure(0, 0).allowed, true)
    assert.equal(measure(0, null).allowed, true)
    for (const [a, b, need] of [[-1, 50, ram], [50, -1, commit]]) {
      const result = measure(a, b)
      assert.equal(result.allowed, false)
      assert.equal(result.requiredMiB, need + reserveMiB)
      assert.equal(result.availableMiB, result.requiredMiB - 1)
      assert.equal(result.onCommit, b < 0)
    }
  }
})

test('memory reserve shifts pressure levels and admission thresholds', () => {
  assert.deepEqual(memoryReserve, { min: 512, max: 65536, default: 4096 })
  assert.equal(memoryReserveValue('2048'), 2048)
  for (const invalid of [null, undefined, '', '0x400', 511, 65537, 1.5, NaN, Infinity, '1024MiB']) {
    assert.equal(memoryReserveValue(invalid), null, String(invalid))
  }
  assert.equal(largeStartMiB(1024), 5120)
  assert.equal(largeStartMiB(undefined), 8192)
  assert.equal(largeStartMiB(999999), 8192)
  const reserve = 1024
  const minimum = { inference: 1280, sensevoice: 2048, scan: 2560, gemma: 5120, 'e4b-qat': 7168,
    nano: 5120, paraformer: 5120, stems: 5120, v5turbo: 5120, command: 5120, sound: 1536, clap: 1792,
    events: 1536, speakers: 1792, semantic: 1792 }
  for (const sample of [n => free(n), n => free(high, n)]) {
    for (const [kind, min] of Object.entries(minimum)) {
      assert.equal(memoryPolicy({ ...sample(min - 1), reserveMiB: reserve }, kind).allowed, false, kind)
      assert.equal(memoryPolicy({ ...sample(min), reserveMiB: reserve }, kind).allowed, true, kind)
    }
  }
  assert.equal(memoryPolicy({ ...free(1023), reserveMiB: reserve }, 'inference').level, 'critical')
  assert.equal(memoryPolicy({ ...free(1024), reserveMiB: reserve }, 'scan').level, 'low')
  assert.equal(memoryPolicy({ ...free(3071), reserveMiB: reserve }, 'scan').level, 'low')
  assert.equal(memoryPolicy({ ...free(3072), reserveMiB: reserve }, 'scan').level, 'caution')
  assert.equal(memoryPolicy({ ...free(5119), reserveMiB: reserve }, 'scan').level, 'caution')
  assert.equal(memoryPolicy({ ...free(5120), reserveMiB: reserve }, 'scan').level, 'normal')
  const sized = memoryPolicy({ ...free(3500), reserveMiB: reserve }, 'sensevoice', 1500)
  assert.equal(sized.allowed, false)
  assert.equal(sized.requiredMiB, 3548)
  assert.equal(memoryPolicy({ ...free(3548), reserveMiB: reserve }, 'sensevoice', 1500).allowed, true)
  // Invalid reserves fall back to the safe default rather than disabling protection.
  for (const bad of [0, 511, 65537, 'x', NaN, null]) {
    assert.equal(memoryPolicy({ ...free(6143), reserveMiB: bad }, 'scan').requiredMiB, 5632, String(bad))
  }
})

test('memory reserve reads realvoice.json without a model runtime and env overrides it', async t => {
  const root = await fixture(t)
  const store = { bootstrap: root }
  const previous = process.env.REALVOICE_MEMORY_RESERVE_MIB
  t.after(() => {
    if (previous === undefined) delete process.env.REALVOICE_MEMORY_RESERVE_MIB
    else process.env.REALVOICE_MEMORY_RESERVE_MIB = previous
  })
  delete process.env.REALVOICE_MEMORY_RESERVE_MIB
  assert.equal(await memoryReserveFor(store, 8192), 1024)
  assert.equal(await memoryReserveFor(store, 16384), 2048)
  assert.equal(automaticReserve(2048), 768)
  assert.equal(automaticReserve(131072), 4096)
  assert.equal(automaticReserve(65536, 8192), 1024)
  assert.equal(automaticReserve(NaN), 4096)
  await fs.writeFile(join(root, 'realvoice.json'), JSON.stringify({ memoryReserveMiB: 1024 }))
  assert.equal(await memoryReserveFor(store), 1024)
  await fs.writeFile(join(root, 'realvoice.json'), JSON.stringify({ memoryReserveMiB: '2048' }))
  assert.equal(await memoryReserveFor(store), 2048)
  for (const bad of [511, 65537, 1.5, 'lots', null]) {
    await fs.writeFile(join(root, 'realvoice.json'), JSON.stringify({ memoryReserveMiB: bad }))
    assert.equal(await memoryReserveFor(store), 4096, String(bad))
  }
  await fs.writeFile(join(root, 'realvoice.json'), JSON.stringify({ memoryReserveMiB: 1024 }))
  process.env.REALVOICE_MEMORY_RESERVE_MIB = '3072'
  assert.equal(await memoryReserveFor(store), 3072)
  assert.equal(await memoryReserveFor(undefined), 3072)
  process.env.REALVOICE_MEMORY_RESERVE_MIB = '999999'
  assert.equal(await memoryReserveFor(store), 1024)
})

test('Linux overcommit-mode denial falls back to MemAvailable while unreadable counters stay closed', async () => {
  const eacces = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
  const meminfo = 'MemTotal: 8000000 kB\nMemFree: 200000 kB\nMemAvailable: 4300800 kB\n'
    + 'CommitLimit: 5000000 kB\nCommitted_AS: 1000000 kB\n'
  const reading = mode => linuxReading(async file => {
    if (file === '/proc/meminfo') return meminfo
    if (file === '/proc/sys/vm/overcommit_memory') {
      if (mode === 'denied') throw eacces
      return mode
    }
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  })
  assert.deepEqual(await reading('denied'), { physicalMiB: 4200, commitMiB: null })
  assert.deepEqual(await reading('0\n'), { physicalMiB: 4200, commitMiB: null })
  assert.deepEqual(await reading('2\n'), { physicalMiB: 4200, commitMiB: 3906 })
  await assert.rejects(linuxReading(async file => {
    if (file === '/proc/meminfo') throw eacces
    return '0'
  }), { code: 'EACCES' })
  const missing = await linuxReading(async () => 'MemTotal: 8000000 kB\n')
  assert.ok(Number.isNaN(missing.physicalMiB))
})

test('Linux sandbox without overcommit_memory admits small models under a lower reserve and fails closed without meminfo', async t => {
  const root = await fixture(t)
  const store = { bootstrap: root }
  const eacces = Object.assign(new Error('EACCES'), { code: 'EACCES' })
  let meminfo = 'MemAvailable: 4300800 kB\nCommitLimit: 5000000 kB\nCommitted_AS: 1000000 kB\n'
  const io = { capacityMiB: 32768, platform: 'linux', freemem: () => { throw eacces }, readFile: async file => {
    if (file === '/proc/meminfo') return meminfo
    if (file === '/proc/sys/vm/overcommit_memory') throw eacces
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  } }
  const previous = process.env.REALVOICE_MEMORY_RESERVE_MIB
  t.after(() => {
    if (previous === undefined) delete process.env.REALVOICE_MEMORY_RESERVE_MIB
    else process.env.REALVOICE_MEMORY_RESERVE_MIB = previous
  })
  delete process.env.REALVOICE_MEMORY_RESERVE_MIB
  // Default reserve: 4.2 GiB is measurable, but a 1024 MiB model still needs reserve + 1 GiB.
  const strict = createModelResources(store, systemProbe(store, io))
  const deniedNote = await strict.check('sensevoice').catch(error => error)
  assert.equal(deniedNote.code, 'system-memory')
  assert.equal(deniedNote.probeFailed, undefined)
  assert.equal(deniedNote.requiredMiB, 5120)
  assert.equal(deniedNote.availableMiB, 4200)
  const before = await strict.status(true)
  assert.deepEqual({ physicalMiB: before.physicalMiB, commitMiB: before.commitMiB, reserveMiB: before.reserveMiB, level: before.level },
    { physicalMiB: 4200, commitMiB: null, reserveMiB: 4096, level: 'low' })
  strict.dispose()

  // Lowering the reserve to 1 GiB through realvoice.json admits SenseVoice, not Gemma.
  await fs.writeFile(join(root, 'realvoice.json'), JSON.stringify({ memoryReserveMiB: 1024 }))
  const relaxed = createModelResources(store, systemProbe(store, io))
  t.after(() => relaxed.dispose())
  const policy = await relaxed.check('sensevoice')
  assert.equal(policy.requiredMiB, 2048)
  assert.equal(policy.level, 'caution')
  assert.equal(policy.allowed, true)
  const gemma = await relaxed.check('gemma').catch(error => error)
  assert.equal(gemma.code, 'system-memory')
  assert.equal(gemma.requiredMiB, 5120)
  assert.equal((await relaxed.status(true)).reserveMiB, 1024)

  // The environment variable overrides the file for this process.
  process.env.REALVOICE_MEMORY_RESERVE_MIB = '3584'
  assert.equal((await relaxed.status(true)).reserveMiB, 3584)
  const envDenied = await relaxed.check('sensevoice').catch(error => error)
  assert.equal(envDenied.requiredMiB, 4608)
  assert.equal(envDenied.probeFailed, undefined)
  delete process.env.REALVOICE_MEMORY_RESERVE_MIB

  // A truly unreadable counter is still a probe failure, never a fake reading.
  meminfo = undefined
  const unreadable = await relaxed.check('sensevoice', undefined, 0, true).catch(error => error)
  assert.equal(unreadable.code, 'system-memory')
  assert.equal(unreadable.probeFailed, true)
  assert.equal((await relaxed.status(true)).level, 'unknown')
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

test('managed ASR keeps the configured CPU start budget and restarts when the reserve changes', async t => {
  const resources = createModelResources({}, free)
  const envs = []
  const workers = createAsrWorkers((exe, args, options) => {
    envs.push(options.env)
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} })
    child.stdin.on('data', () => child.stdout.write('{"ok":true,"device":"cpu"}\n'))
    return child
  }, resources)
  t.after(() => workers.dispose())
  const entry = { id: 'nano', root: tmpdir(), python: 'fixture', device: 'cpu', memoryReserveMiB: 1024 }
  await workers.run(entry)
  await workers.run(entry)
  assert.equal(envs.length, 1)
  if (process.platform === 'win32') assert.equal(envs[0].REALVOICE_CPU_START_MIB, '5120')
  await workers.run({ ...entry, memoryReserveMiB: 2048 })
  assert.equal(envs.length, 2)
  if (process.platform === 'win32') assert.equal(envs[1].REALVOICE_CPU_START_MIB, '6144')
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

test('per-model timers follow last use, reschedule at the original idle boundary and persist consecutive edits', async t => {
  const bootstrap = await fixture(t)
  const policy = createRetention({ bootstrap })
  t.after(() => policy.dispose())
  const released = []
  const ready = id => policy.ready(id, () => released.push(id))
  assert.equal(policy.minutes('v5turbo'), 10)
  await Promise.all([policy.save('v5turbo', 0), policy.save('nano', 2), policy.save('user-small', 1)])
  const copy = createRetention({ bootstrap })
  assert.deepEqual(['v5turbo', 'nano', 'user-small'].map(copy.minutes), [0, 2, 1])
  await copy.dispose()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  for (const id of ['v5turbo', 'nano', 'user-small']) ready(id)
  t.mock.timers.tick(59000)
  policy.cancel('user-small')
  t.mock.timers.tick(2000)
  assert.deepEqual(released, [])
  ready('user-small')
  await policy.save('nano', 1)
  t.mock.timers.tick(1)
  assert.deepEqual(released, ['nano'])
  t.mock.timers.tick(59999)
  assert.deepEqual(released, ['nano', 'user-small'])
  t.mock.timers.tick(24 * 3600000)
  assert.equal(released.length, 2)
  await policy.save('v5turbo', 10)
  t.mock.timers.tick(1)
  assert.equal(released.at(-1), 'v5turbo')
  ready('nano')
  await policy.dispose()
  t.mock.timers.tick(60000)
  assert.equal(released.length, 3)
})

test('a managed recognizer cancels its timer throughout inference and rearms after the result', async t => {
  const resources = createModelResources({}, () => free())
  resources.retention = createRetention({ bootstrap: await fixture(t) })
  await resources.retention.save('nano', 1)
  const input = Promise.withResolvers()
  let killed = 0
  const workers = createAsrWorkers(() => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() { killed++ } })
    child.stdin.on('data', line => {
      const finish = () => child.stdout.write('{"ok":true,"device":"cpu"}\n')
      if (JSON.parse(line).op === 'prepare') finish()
      else input.resolve(finish)
    })
    return child
  }, resources)
  t.after(async () => { workers.dispose(); await resources.retention.dispose(); resources.dispose() })
  const entry = { id: 'nano', root: tmpdir(), python: 'fixture', device: 'cpu' }
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  await workers.run(entry)
  t.mock.timers.tick(59000)
  const job = workers.run(entry, { audioPath: 'fixture.wav' })
  const finish = await input.promise
  t.mock.timers.tick(80000)
  assert.equal(workers.phase('nano'), 'busy')
  assert.equal(killed, 0)
  finish()
  await job
  t.mock.timers.tick(59999)
  assert.equal(workers.phase('nano'), 'ready')
  t.mock.timers.tick(1)
  assert.equal(workers.phase('nano'), 'cold')
  assert.equal(killed, 1)
})
