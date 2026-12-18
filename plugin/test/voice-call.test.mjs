import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { classifySpeech, createCallControl } from '../host/voice-call.js'
import { createVoiceProfile, defaultProfile } from '../host/voice-profile.js'

test('a strict local command grammar separates play, hangup, stop, follow-up and ordinary speech', () => {
  for (const text of [
    '我说停止当前任务', '不要停止当前任务', '“停止当前任务”', '停止当前任务是什么意思',
    '停止当前任务吗', '能不能停下', '停', '先等等', '别停', '如果停止生成会怎样',
    '他说“停止当前任务，改为画图”。', '请解释停止当前任务', '停止生成？', '停止当前任务，改为',
    '停止当前任务，改为画图这句话', '不停，改为摘要', '请不要取消本轮', '加上日期',
  ]) assert.deepEqual(classifySpeech(text), { kind: 'send', mode: 'steer' }, text)
  for (const text of ['做完后再查资料', '等你说完，再改稿', '下一轮去检查', '排队执行这个', 'after this add a table']) {
    assert.deepEqual(classifySpeech(text), { kind: 'send', mode: 'queue' })
  }
  assert.equal(classifySpeech('停止朗读。').kind, 'silence')
  assert.equal(classifySpeech('结束语音对话').kind, 'hangup')
  assert.equal(classifySpeech('取消后台任务').kind, 'background')
  for (const text of ['停止当前轮次', '请停止当前任务。', '取消这一轮', '停止生成', 'cancel this turn']) {
    assert.deepEqual(classifySpeech(text), { kind: 'stop', redirect: '' }, text)
  }
  for (const text of ['停止当前任务，改为写诗。', '请先停一下，改为写诗。', '取消本轮。改为写诗。']) {
    assert.deepEqual(classifySpeech(text), { kind: 'stop', redirect: '改为写诗。' })
  }
})

test('voice preferences use safe call defaults, bounded controls and revocable literal prompts', async t => {
  const bootstrap = await mkdtemp(path.join(tmpdir(), 'rv-call-'))
  t.after(() => rm(bootstrap, { force: true, recursive: true }))
  await writeFile(path.join(bootstrap, 'voice-profile.json'), JSON.stringify({ schemaVersion: 1, revision: 5, conversationEngine: 'v5turbo', interrupt: false }))
  const prefs = createVoiceProfile({ bootstrap })
  const p = await prefs.get(5)
  assert.equal(p.interrupt, false)
  assert.equal(p.voiceStop, false)
  assert.equal(p.voiceMode, 'smart')
  assert.equal(p.mergeSpeech, true)
  assert.equal(p.silenceMs, 500)
  assert.equal(p.submitMs, 1200)
  for (const invalid of [{ voiceMode: 'cancel' }, { sensitivity: 'unsafe' }, { silenceMs: -1 }, { submitMs: 70 },
    { voiceStop: 1 }, { callPrompt: 'a'.repeat(801) }, { callPrompt: '\0' }]) {
    await assert.rejects(prefs.update({ revision: 5, ...invalid }), { code: 'invalid-voice-profile' })
  }
  await prefs.update({ revision: 5, voiceMode: 'queue', voiceStop: true, callPrompt: '', sensitivity: 'low' })
  assert.equal((await createVoiceProfile({ bootstrap }).get(6)).callPrompt, '')
})

function fixture(t, settings = {}) {
  const session = { id: 'A', header: {} }, other = { id: 'B', header: {} }
  const events = [], stopped = []
  const state = { ...defaultProfile, voiceStop: true, callPrompt: 'custom {{model}}', ...settings }
  const profile = { async get(revision) { assert.equal(revision, state.revision); return state } }
  const agent = {
    session, status: 'running', inbox: { nextTurn: [], nextStep: [] },
    cancel(cause, options) { stopped.push({ cause, options }) },
    async whenIdle() { end() },
  }
  const services = { agents: { get: () => agent }, systemPrompt: { section(s) { fx.section = s } } }
  const ctx = {
    sessions: { get: id => id === 'A' ? session : other },
    get: key => key === 'sessions' ? ctx.sessions : services[key], on(name, fn) { assert.equal(name, 'session/event'); events.push(fn) },
    effect(fn) { t.after(fn()) }, inject(_, fn) { fn(ctx) },
  }
  const emit = (type, data) => events.forEach(fn => fn(session, { type, data }))
  function end(kind = 'user') {
    emit('turn/end', { turn: 7, reason: { kind: 'aborted', reason: { kind } } })
    agent.status = 'idle'
  }
  const call = (action, extra = {}, id = 'A') => control(id, { action, revision: 0, requestId: 'unique-call', ...extra }, new AbortController().signal)
  const route = (turn = 7) => call('route', { turn, text: '请停止当前任务，改为写诗。' })
  const fx = { state, session, other, stopped, agent, call, route, emit, end }
  const control = createCallControl(ctx, profile)
  emit('turn/start', { turn: 7 })
  return fx
}

test('call prompt is session-scoped, never complete or interpolated, and expires without a heartbeat', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const f = fixture(t)
  const section = f.section
  assert.ok(!section.complete)
  assert.equal(section.interpolate, false)
  const read = session => section.text({ session })
  assert.equal(read(f.session), '')
  await f.call('open')
  assert.match(read(f.session), /custom \{\{model\}\}/)
  assert.equal(read(f.other), '')
  assert.equal(read({ ...f.session }), '')
  await assert.rejects(f.call('open', { requestId: 'another-id' }))
  await f.call('close', { requestId: 'another-id' })
  await f.call('close', {}, 'B')
  t.mock.timers.tick(5000)
  await f.call('ping')
  t.mock.timers.tick(6000)
  assert.ok(read(f.session))
  t.mock.timers.tick(4001)
  assert.equal(read(f.session), '')
  await assert.rejects(f.call('ping'))
  await f.call('open')
  await f.call('close')
  assert.equal(read(f.session), '')
  await assert.rejects(f.route())
})

test('disabled voice stop, stale target, subagent and ordinary quotation never cancel', async t => {
  const f = fixture(t, { voiceStop: false })
  await f.call('open')
  assert.equal((await f.route()).kind, 'disabled')
  f.state.voiceStop = true
  assert.equal((await f.route(6)).kind, 'stale')
  assert.equal((await f.call('route', { text: '不要停止当前任务', turn: 7 })).kind, 'send')
  f.session.header.origin = 'subagent'
  assert.equal((await f.route()).kind, 'stale')
  assert.equal(f.stopped.length, 0)
})

test('only one compare-and-cancel can win; only the matching user abort can release a redirect', async t => {
  const f = fixture(t)
  await f.call('open')
  const [a, b] = await Promise.all([f.route(), f.route()])
  assert.deepEqual(a, { kind: 'stopped', redirect: '改为写诗。' })
  assert.equal(b.kind, 'stale')
  assert.deepEqual(f.stopped, [{ cause: { kind: 'user' }, options: { keepInbox: true } }])
})

test('retained, returned, changed or replaced work always blocks automatic redirection', async t => {
  for (const scenario of ['queue', 'steer', 'returned', 'changed', 'foreign', 'notEnded', 'newTurn']) {
    const f = fixture(t)
    const keep = { id: 'keep' }
    await f.call('open')
    if (scenario === 'queue') f.agent.inbox.nextTurn.push(keep)
    if (scenario === 'steer') f.agent.inbox.nextStep.push(keep)
    f.agent.whenIdle = async () => {
      if (scenario === 'returned') f.agent.inbox.nextStep.push(keep)
      if (scenario === 'changed') f.emit('agent/inbox/spliced', {})
      if (scenario !== 'notEnded') f.end(scenario === 'foreign' ? 'hook' : 'user')
      if (scenario === 'newTurn') f.emit('turn/start', { turn: 8 })
    }
    assert.equal((await f.route()).kind, 'protected', scenario)
    assert.equal(f.stopped.length, 1)
    if (['queue', 'steer', 'returned'].includes(scenario)) assert.ok([...f.agent.inbox.nextTurn, ...f.agent.inbox.nextStep].includes(keep))
  }
})
