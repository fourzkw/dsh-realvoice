import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createStore, recordingDir, saveMeta } from '../host/storage.js'
import { registerAudioWorkbenchTools } from '../host/tools.js'
import { createModelResources, modelControls } from '../host/model-resources.js'
import { createRecovery } from '../host/task-recovery.js'
import { createMediaService } from '../host/media-view.js'
import { createTtsService } from '../host/tts.js'
import { pcmToWav } from '../host/speech.js'

const stale = { code: 'recovery-stale' }
const decode = result => JSON.parse(result.details)
async function until(read) {
  for (let i = 0; i < 150; i++) {
    const result = await read()
    if (result) return result
    await delay(25)
  }
  assert.fail('timed out waiting for fixture')
}

async function fixture(t, extra = {}) {
  const root = await fs.mkdtemp(join(tmpdir(), 'rv-recovery-'))
  await fs.writeFile(join(root, 'realvoice.json'), '{}')
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const store = createStore({ dataRoot: root })
  const memory = { physicalMiB: 14000, commitMiB: 12000 }
  store.resources = createModelResources(store, () => ({ ...memory }))
  const phases = { gemma: 'cold', v5turbo: 'cold', paraformer: 'cold', nano: 'cold' }
  const sessions = { a: { id: 'a' }, b: { id: 'b' } }
  const notices = []
  const agent = { session: sessions.a, followup: msg => notices.push(msg) }
  const tools = new Map(), events = new Map()
  const providers = {
    sessions: { get: id => sessions[id] },
    agents: { get: id => id === 'a' ? agent : undefined },
    tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
  }
  const ctx = { get: name => providers[name], on(name, fn) { events.set(name, fn); return () => events.delete(name) } }
  const released = [], starts = []
  function unload(id) {
    released.push(id)
    phases[id] = 'cold'
    memory.commitMiB += 3800
  }
  const warm = (id, signal) => store.resources.cold(id, signal, () => {
    starts.push(id)
    phases[id] = 'ready'
  })
  const profile = { get: async () => ({ understanding: 'gemma', gemmaVariant: 'e2b', revision: 1 }) }
  const media = createMediaService(ctx, { store, profile, speech: { snapshot: () => ({ providers: [] }) },
    config: {}, limits: { maxDurationMs: 120000, maxCanonicalBytes: 2000000 } })
  const controls = {
    store, profile,
    media: { localAudio: {
      phase: () => phases.gemma, release: () => unload('gemma'),
      async use(signal, fn, settings) { assert.equal(settings.gemmaVariant, 'e2b'); await warm('gemma', signal); fn() },
    } },
    tts: {
      turboState: () => ({ phase: phases.v5turbo }), releaseTurbo: () => unload('v5turbo'),
      prepareTurbo({ signal, wait }) { assert.ok(wait); return warm('v5turbo', signal) },
    },
    asr: {
      phase: id => phases[id], release: unload,
      warmup(id, { signal, localOnly, managedOnly }) { assert.ok(localOnly && managedOnly); return warm(id, signal) },
    },
  }
  const models = modelControls(controls)
  const services = { store, profile, media, models, ...(typeof extra === 'function' ? await extra(store) : extra) }
  const stop = registerAudioWorkbenchTools(ctx, services)
  t.after(() => { stop(); store.resources.dispose(); media.dispose() })
  await until(() => tools.has('audio_workbench_models'))
  const raw = (name, params, id = 'a') => tools.get('audio_workbench_' + name).execute(params, {
    agent: id === 'a' ? agent : { session: sessions[id] }, signal: new AbortController().signal,
  })
  const run = (...args) => raw(...args).then(decode)
  const manage = (action, model, recoveryId, session) => run('models', { action, model, recoveryId }, session)
  return { ctx, root, store, profile, phases, starts, released, notices, agent, sessions, providers, events, memory,
    models, tools, services, media, run, raw, manage, stop }
}

test('AI prewarms each configured model without input, reuses it and skips a busy worker', async t => {
  const f = await fixture(t)
  assert.ok(f.tools.get('audio_workbench_models').parameters.properties.action.enum.includes('prepare'))
  for (const model of Object.keys(f.phases)) {
    assert.equal((await f.manage('prepare', model)).prepared, true)
    assert.equal((await f.manage('prepare', model)).models[model], 'ready')
  }
  assert.equal(f.starts.length, 4)
  f.phases.nano = 'busy'
  assert.deepEqual((await f.manage('prepare', 'nano')).skipped, ['nano'])
  for (const invalid of [undefined, 'idle', 'sensevoice', '__proto__', ['gemma']]) {
    await assert.rejects(f.manage('prepare', invalid), { code: 'model-action' })
  }
  assert.equal(f.released.length, 0)
  await f.manage('release', 'gemma')
  f.profile.get = async () => ({ understanding: 'off' })
  await assert.rejects(f.manage('prepare', 'gemma'), { code: 'model-disabled' })
  assert.equal(f.starts.length, 4)
})

test('a foreground failure gives the AI a scoped plan, only explicit release can evict, then resume once', async t => {
  const f = await fixture(t)
  Object.assign(f.phases, { v5turbo: 'ready', nano: 'busy', paraformer: 'loading' })
  f.memory.commitMiB = 6000
  const state = await f.manage('prepare', 'gemma')
  const { recoveryId: id, requiredMiB, next, candidates } = state.recovery
  assert.equal(requiredMiB, 8192)
  assert.equal(next, 'release')
  assert.deepEqual(candidates, ['v5turbo'])
  assert.equal(f.starts.length + f.released.length + f.notices.length, 0)
  await assert.rejects(f.manage('release', 'v5turbo', id, 'b'), stale)
  for (const bad of ['gemma', 'nano', 'idle', 'paraformer']) {
    await assert.rejects(f.manage('release', bad, id), { code: 'recovery-model' })
  }
  assert.equal((await f.manage('resume', undefined, id)).recovery.next, 'release')
  assert.equal(f.released.length, 0)
  const released = await f.manage('release', 'v5turbo', id)
  assert.equal(released.recovery.next, 'resume')
  assert.deepEqual(f.released, ['v5turbo'])
  assert.equal(f.starts.length, 0)
  const attempts = await Promise.allSettled([f.manage('resume', undefined, id), f.manage('resume', undefined, id)])
  assert.equal(attempts.filter(x => x.status === 'fulfilled' && x.value.prepared).length, 1)
  assert.deepEqual(f.starts, ['gemma'])
  await assert.rejects(f.manage('resume', undefined, id), stale)
})

test('retry rechecks, releases only an explicitly named idle candidate and continues exactly once', async t => {
  const f = await fixture(t)
  f.memory.commitMiB = 6000
  f.phases.v5turbo = 'ready'
  const { recoveryId: id } = (await f.manage('prepare', 'gemma')).recovery
  assert.equal((await f.manage('retry', undefined, id)).recovery.next, 'release')
  await assert.rejects(f.manage('retry', 'idle', id), { code: 'recovery-model' })
  await assert.rejects(f.manage('retry', 'v5turbo', id, 'b'), stale)
  assert.deepEqual(f.released, [])
  assert.equal((await f.manage('retry', 'v5turbo', id)).prepared, true)
  assert.deepEqual(f.released, ['v5turbo'])
  assert.deepEqual(f.starts, ['gemma'])
  await assert.rejects(f.manage('retry', undefined, id), stale)
})

test('memory restoration needs no release and an unreadable counter never recommends an eviction', async t => {
  const f = await fixture(t)
  f.memory.commitMiB = NaN
  f.phases.nano = 'ready'
  const invalid = (await f.manage('prepare', 'paraformer')).recovery
  assert.equal(invalid.next, 'stop')
  assert.equal(invalid.reason, 'probe-failed')
  f.memory.commitMiB = 5000
  const { recoveryId } = (await f.manage('prepare', 'paraformer')).recovery
  f.memory.commitMiB = 12000
  assert.equal((await f.manage('release', 'nano', recoveryId)).recovery.next, 'resume')
  assert.equal((await f.manage('resume', undefined, recoveryId)).prepared, true)
  assert.equal(f.released.length, 0)
})

test('worker-memory recovery uses the configured reserve for its headroom threshold', async t => {
  const f = await fixture(t)
  const rec = createRecovery(f.ctx, f.store, f.models)
  t.after(() => rec.dispose())
  const call = { session: f.sessions.a, sessionId: 'a', dataRoot: await fs.realpath(f.root) }
  let attempts = 0
  const job = { kind: 'prepare', model: 'gemma', async perform() {
    attempts++
    if (attempts === 1) throw Object.assign(new Error('fixture'), { code: 'asr-memory' })
    return { summary: 'ok', details: '{}' }
  } }
  f.memory.reserveMiB = 1024
  f.memory.commitMiB = 3000
  f.phases.v5turbo = 'ready'
  let plan = decode(await rec.run(call, job)).recovery
  assert.equal(plan.reason, 'worker-memory')
  assert.equal(plan.next, 'release')
  assert.deepEqual(plan.candidates, ['v5turbo'])
  let released = decode(await rec.act(call, { action: 'release', model: 'v5turbo', recoveryId: plan.recoveryId }))
  assert.equal(released.recovery.next, 'resume')
  assert.equal(released.recovery.requiredMiB, undefined)
  assert.equal(f.released.length, 1)
  assert.equal((await rec.act(call, { action: 'resume', recoveryId: released.recovery.recoveryId })).summary, 'ok')
  assert.equal(attempts, 2)

  // The default 4 GiB reserve still needs 8 GiB for a large-model worker retry.
  delete f.memory.reserveMiB
  f.memory.commitMiB = 3000
  f.phases.v5turbo = 'ready'
  attempts = 0
  plan = decode(await rec.run(call, job)).recovery
  assert.equal(plan.next, 'release')
  released = decode(await rec.act(call, { action: 'release', model: 'v5turbo', recoveryId: plan.recoveryId }))
  assert.equal(released.recovery.next, 'stop')
})

async function scanFixture(t) {
  const f = await fixture(t)
  const id = randomUUID()
  const dir = recordingDir(f.root, id)
  await fs.mkdir(dir, { recursive: true })
  const pcm = new Int16Array(32 * 16000)
  for (let n = 27 * 16000; n < 31 * 16000; n++) pcm[n] = 7000 * Math.sin(2 * Math.PI * 880 * n / 16000)
  await fs.writeFile(join(dir, 'audio.wav'), pcmToWav(pcm))
  await saveMeta(f.root, id, { id })
  const { sourceRef } = await f.run('read', { action: 'metadata', recordingId: id })
  f.phases.gemma = 'ready'
  const check = f.store.resources.check
  let windows = 0
  f.store.resources.check = (kind, signal, extra, fresh) => {
    if (kind === 'scan' && !fresh && ++windows === 2) f.memory.commitMiB = 5000
    return check(kind, signal, extra, true)
  }
  const archive = operation => f.run('read', { action: 'archive', sourceRef, operation })
  return { ...f, archive, sourceRef }
}

test('a late scan pause wakes only the original agent once, then resumes the actual saved window', async t => {
  const f = await scanFixture(t)
  assert.equal((await f.archive('scan')).status, 'running')
  const msg = await until(() => f.notices[0])
  assert.equal(msg.source.kind, 'realvoice-recovery')
  assert.ok(Object.isFrozen(msg))
  assert.ok(!JSON.stringify(msg).includes(f.sourceRef))
  assert.ok(!JSON.stringify(msg).includes(f.root))
  const paused = await f.archive('progress')
  assert.equal(paused.status, 'paused')
  assert.equal(paused.coveredMs, 28500)
  const { recoveryId } = paused.recovery
  assert.ok(msg.content[0].text.includes(recoveryId))
  assert.equal(f.released.length, 0)
  assert.equal((await f.manage('status', undefined, recoveryId)).recovery.next, 'release')
  assert.equal((await f.manage('release', 'gemma', recoveryId)).recovery.next, 'resume')
  const continued = await f.manage('resume', undefined, recoveryId)
  assert.equal(continued.completed, 1)
  const done = await until(async () => {
    const info = await f.archive('progress')
    return info.status === 'done' && info
  })
  assert.equal(done.coveredMs, 32000)
  assert.equal(f.notices.length, 1)
  assert.deepEqual(f.released, ['gemma'])
})

test('a stopped scan invalidates queued recovery, with a polling fallback if agents are unavailable', async t => {
  const f = await scanFixture(t)
  f.providers.agents = undefined
  await f.archive('scan')
  const plan = await until(async () => (await f.archive('progress')).recovery)
  assert.equal(f.notices.length, 0)
  assert.equal((await f.archive('cancel')).status, 'cancelled')
  await assert.rejects(f.manage('release', 'gemma', plan.recoveryId), stale)
  assert.equal(f.released.length, 0)
})

test('session replacement, user cancellation and disposal each suppress late notifications', async t => {
  const f = await fixture(t)
  const rec = createRecovery(f.ctx, f.store, f.models)
  const session = f.sessions.a
  const call = { session, sessionId: 'a', dataRoot: await fs.realpath(f.root) }
  const error = { code: 'system-memory', requiredMiB: 6144 }
  for (const mode of ['cancel', 'replace', 'dispose']) {
    let late
    await rec.run(call, { kind: 'scan', perform(_owner, _stop, report) { late = report; return { summary: '', details: '{}' } } })
    if (mode === 'cancel') f.events.get('session/event')(session, { type: 'turn/end', data: { reason: { kind: 'aborted' } } })
    if (mode === 'replace') f.sessions.a = { id: 'a' }
    if (mode === 'dispose') rec.dispose()
    late(error)
    await delay(20)
    f.sessions.a = session
  }
  assert.equal(f.notices.length, 0)
  assert.equal(f.released.length, 0)
})

test('retry IDs rotate, stop after two retries, and never release on their own', async t => {
  const f = await fixture(t)
  const rec = createRecovery(f.ctx, f.store, f.models)
  t.after(() => rec.dispose())
  const call = { session: f.sessions.a, sessionId: 'a', dataRoot: await fs.realpath(f.root) }
  let attempts = 0
  const job = { kind: 'prepare', model: 'gemma', async perform() {
    attempts++
    throw Object.assign(new Error('fixture'), { code: 'system-memory', requiredMiB: 8192 })
  } }
  let plan = decode(await rec.run(call, job)).recovery
  for (const left of [1, 0]) {
    const id = plan.recoveryId
    plan = decode(await rec.act(call, { action: 'resume', recoveryId: id })).recovery
    assert.equal(plan.retriesLeft, left)
    assert.notEqual(plan.recoveryId, id)
    await assert.rejects(rec.act(call, { action: 'resume', recoveryId: id }), stale)
  }
  assert.equal(plan.next, 'stop')
  await rec.act(call, { action: 'resume', recoveryId: plan.recoveryId })
  assert.equal(attempts, 3)
  assert.equal(f.released.length, 0)
})

test('two explicit releases are the limit even when physical headroom never rises', async t => {
  const f = await fixture(t)
  Object.assign(f.phases, { nano: 'ready', v5turbo: 'ready', paraformer: 'ready' })
  f.memory.physicalMiB = 4100
  const id = (await f.manage('prepare', 'gemma')).recovery.recoveryId
  const first = await f.manage('release', 'nano', id)
  assert.equal(first.recovery.releasesLeft, 1)
  const second = await f.manage('release', 'paraformer', id)
  assert.equal(second.recovery.next, 'stop')
  assert.equal(second.recovery.releasesLeft, 0)
  await f.manage('release', 'v5turbo', id)
  assert.deepEqual(f.released, ['nano', 'paraformer'])
  assert.equal(f.phases.v5turbo, 'ready')
  assert.equal(f.starts.length, 0)
})

test('memory protection reports expire, a delayed release cannot use an old request', async t => {
  const f = await fixture(t)
  f.phases.nano = 'ready'
  f.memory.commitMiB = 4100
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const id = (await f.manage('prepare', 'gemma')).recovery.recoveryId
  t.mock.timers.tick(31 * 60 * 1000)
  await assert.rejects(f.manage('release', 'nano', id), stale)
  assert.equal(f.released.length, 0)
})

test('a partially successful view retains evidence, protects its own model and can return images on retry', async t => {
  const f = await fixture(t)
  f.memory.commitMiB = 4000
  f.phases.gemma = f.phases.nano = 'ready'
  f.media.view = async (call, args, exec) => {
    assert.equal(exec.agent.session.id, call.sessionId)
    let pressure
    try { await f.store.resources.check('inference', exec.signal, 0, true) } catch (error) { pressure = error }
    return { details: { startMs: 0, endMs: 800, audioState: 'decoded', measured: true },
      images: [{ timeMs: 400, attachment: { attachmentId: 'fixture' } }], pressure }
  }
  const partial = await f.run('view', { sourceRef: 'fixture', modalities: ['understanding'] })
  assert.equal(partial.measured, true)
  assert.deepEqual(partial.recovery.candidates, ['nano'])
  const { recoveryId } = partial.recovery
  await f.manage('release', 'nano', recoveryId)
  const output = await f.raw('models', { action: 'resume', recoveryId })
  assert.equal(decode(output).measured, true)
  assert.equal(decode(output).recovery, undefined)
  assert.equal(f.tools.get('audio_workbench_models').output.render({}, output).at(-1).type, 'image')
})

test('transcription recovery reuses the imported recording, original engine and language, never a newer job', async t => {
  let task, imports = 0, attempts = 0
  const id = randomUUID()
  const f = await fixture(t, store => ({
    importAttachment: async () => { imports++; return { id } },
    transcription: async () => ({ task, transcript: task?.phase === 'done' ? { status: 'done', segments: [] } : null }),
    async start(root, recording, options, recovery) {
      assert.equal(id, recording)
      assert.equal(options.engine, 'nano')
      assert.equal(options.language, 'zh')
      if (attempts) assert.equal(recovery.requestId, task.requestId)
      task = { requestId: randomUUID(), phase: 'preparing' }
      attempts++
      try { await store.resources.check('nano', options.signal, 0, true); task.phase = 'done' }
      catch (error) { task.phase = 'failed'; recovery.report(error, { requestId: task.requestId }) }
    },
  }))
  f.phases.gemma = 'ready'
  f.memory.commitMiB = 6200
  const failed = await f.run('transcribe', { attachmentId: 'sample', engine: 'nano', language: 'zh' })
  const { recoveryId } = failed.recovery
  assert.equal(failed.status, 'failed')
  assert.equal(f.notices.length, 0)
  assert.equal((await f.manage('release', 'gemma', recoveryId)).recovery.next, 'resume')
  const completed = await f.manage('resume', undefined, recoveryId)
  assert.equal(completed.status, 'done')
  assert.equal(completed.recordingId, id)
  assert.equal(attempts, 2)
  assert.equal(imports, 1)
  attempts = 0
  f.memory.commitMiB = 6000
  const blocked = await f.run('transcribe', { recordingId: id, force: true, engine: 'nano', language: 'zh' })
  task = { phase: 'failed', requestId: randomUUID() }
  await assert.rejects(f.manage('status', undefined, blocked.recovery.recoveryId), stale)
})

test('a late local TTS memory refusal sends no text and resumes from the same session’s history', async t => {
  const f = await fixture(t, async store => {
    const path = join(store.bootstrap, 'voice.mjs')
    const tone = join(store.bootstrap, 'tone.wav')
    await fs.writeFile(tone, pcmToWav(new Int16Array(8000).fill(165)))
    await fs.writeFile(path, [
      "import { copyFile } from 'node:fs/promises'",
      "let raw = ''; for await (const chunk of process.stdin) raw += chunk",
      'const job = JSON.parse(raw)',
      "if (job.action === 'synthesize') await copyFile(process.argv[2],job.output)",
      "console.log(JSON.stringify({ok:true, voices:[{id:'narrator',name:'demo'}]}))",
    ].join('\n'))
    const tts = createTtsService({ store, config: { tts: {
      mode: 'command', command: process.execPath, args: [path, tone], model: 'demo',
      voices: [{ id: 'narrator', name: 'demo' }], maxTextLength: 100,
    } } })
    t.after(() => tts.dispose())
    return { tts }
  })
  const text = '只供虚拟桥接进程使用的测试文本'
  f.memory.commitMiB = 6400
  f.phases.nano = 'ready'
  const first = await f.run('tts', { text, provider: 'configured', voiceId: 'narrator', wait: false })
  const msg = await until(() => f.notices[0])
  assert.ok(!JSON.stringify(msg).includes(text))
  assert.equal(f.released.length, 0)
  const status = await f.run('task', { action: 'status', kind: 'tts', id: first.id })
  const { recoveryId } = status.recovery
  await assert.rejects(f.manage('release', 'nano', recoveryId, 'b'), stale)
  await f.manage('release', 'nano', recoveryId)
  const retried = await f.manage('resume', undefined, recoveryId)
  assert.notEqual(first.id, retried.id)
  const done = await f.run('task', { action: 'status', kind: 'tts', id: retried.id, wait: true })
  assert.equal(done.status, 'done')
  const history = await f.services.tts.history(f.root, 'a')
  assert.equal(history.length, 2)
  assert.ok(history.every(row => row.text === text && row.voiceId === 'narrator'))
  assert.equal((await f.services.tts.history(f.root, 'b')).length, 0)
  assert.equal(f.notices.length, 1)
})
