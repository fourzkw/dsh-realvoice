import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { resolveRoots } from './storage.js'
import { VoiceError } from './voice-profile.js'
import { largeStartMiB } from './model-resources.js'

const TTL = 30 * 60 * 1000
const MAX_RETRIES = 2
const MAX_RELEASES = 2
import { extensionIds } from './model-catalog.js'
const labels = { scan: '整段扫描', transcription: '转写', tts: '语音合成', prepare: '模型预热', search: '声音检索', view: '原声分析' }
const stale = () => new VoiceError('recovery-stale', '恢复请求已失效。请检查原任务状态，勿重复提交。', 409)
export const memoryBlocked = error => ['system-memory', 'asr-memory', 'turbo-memory'].includes(error?.code)

export const recoveryGuide = '遇到内存保护时，按 recovery.next 用 audio_workbench_models 携带最新 recoveryId。可继续时直接 retry。需释放时仅在确定一个候选闲置模型后续不用时，指定该 model 调用 retry，系统会复查余量后继续原任务。用户已叫停、没有合适对象或次数已用尽时停止并说明。禁止切换云端或批量释放。'

// Match DSH's identified, immutable notice envelope. No user content, filename,
// tool arguments or path ever goes into the inbox or a system prompt.
function notice(entry) {
  const summary = 'RealVoice 的' + labels[entry.job.kind] + '遇到内存保护'
  const text = '【RealVoice 本机任务通知】' + summary + '。仅检查原任务，若用户已经取消或更改目标则忽略。'
    + '调用 audio_workbench_models，action=status，recoveryId=' + entry.id + '。' + recoveryGuide
  return Object.freeze({
    id: randomUUID(), role: 'user',
    source: Object.freeze({ kind: 'realvoice-recovery', form: 'notice', summary }),
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
  })
}

// A failure produces an expiring, session-bound continuation. The plugin can
// report or wake, but only an explicit tool call can release a model or retry.
export function createRecovery(ctx, store, models) {
  const pending = new Map()
  const cancelled = new WeakMap()
  let disposed = false
  const generation = session => cancelled.get(session) || 0
  const live = e => !disposed && ctx.get('sessions')?.get(e.sessionId) === e.session &&
    e.generation === generation(e.session) && pending.get(e.id) === e
  const remove = e => {
    clearTimeout(e.timer)
    pending.delete(e.id)
  }
  const off = ctx.on?.('session/event', (session, event) => {
    if (event.type !== 'turn/end' || event.data?.reason?.kind !== 'aborted') return
    cancelled.set(session, generation(session) + 1)
    for (const entry of pending.values()) if (entry.session === session) remove(entry)
  })
  async function check(e, call, signal) {
    signal?.throwIfAborted()
    if (!e || !live(e) || e.session !== call.session || e.sessionId !== call.sessionId || e.dataRoot !== call.dataRoot) throw stale()
    if (store.file && (await resolveRoots(store)).effective !== e.dataRoot) throw stale()
    if (e.marker && e.job.valid) {
      try { if (!await e.job.valid(call, e.marker, signal)) throw stale() }
      catch { signal?.throwIfAborted(); throw stale() }
    }
    signal?.throwIfAborted()
    if (!live(e)) throw stale()
  }
  async function notify(e) {
    // A foreground response carries its own recovery instructions. A late
    // failure can wake only the same still-live owner. Never steer or cancel.
    try {
      const agent = e.agent
      if (!agent?.followup || agent.session !== e.session || e.session.header?.origin === 'subagent') return
      await check(e, e)
      if (e.delivered || e.busy || ctx.get('agents')?.get(e.sessionId) !== agent) return
      e.delivered = true
      await agent.followup(notice(e))
    } catch { /* A closed or replaced session must not be reopened. */ }
  }
  function plan(e, state) {
    const { memory, models: phases } = state
    const remaining = Math.min(memory.physicalMiB, memory.commitMiB ?? Infinity)
    const candidates = Object.keys(phases).filter(id =>
      phases[id] === 'ready' && id !== e.job.model && !e.released.includes(id))
    const retriesLeft = MAX_RETRIES - e.retries
    const releasesLeft = MAX_RELEASES - e.released.length
    const enough = e.requiredMiB ? remaining >= e.requiredMiB
      : remaining >= largeStartMiB(memory.reserveMiB) && e.released.length > e.before
    const next = !retriesLeft || memory.level === 'unknown' || e.probeFailed ? 'stop' :
      enough ? 'resume' : candidates.length && releasesLeft ? 'release' : 'stop'
    return { recoveryId: e.id, task: e.job.kind, model: e.job.model, requiredMiB: e.requiredMiB,
      reason: e.probeFailed ? 'probe-failed' : e.requiredMiB ? 'system-memory' : 'worker-memory',
      retriesLeft, releasesLeft, candidates: next === 'release' ? candidates : [], next }
  }
  function describe(e, state) {
    const recovery = plan(e, state)
    const hint = recovery.next === 'stop' ? '当前无法安全继续，请保留进度并说明原因。' :
      recovery.next === 'resume' ? '携带 recoveryId 调用 retry 即可继续。' :
        '如确定某个候选模型后续用不到，携带 recoveryId 和该 model 调用 retry。'
    return { summary: labels[e.job.kind] + '遇到内存保护。' + hint + ' 使用 audio_workbench_models 并携带最新 recoveryId。', details: JSON.stringify({ ...state, recovery }) }
  }

  async function run(call, job, signal, context, prior) {
    const entry = {
      session: call.session, sessionId: call.sessionId, dataRoot: call.dataRoot,
      agent: ctx.get('agents')?.get(call.sessionId), generation: generation(call.session),
      id: randomUUID(), job, retries: prior ? prior.retries + 1 : 0,
      released: prior?.released || [], before: prior?.released.length || 0,
    }
    let returned = false, blocked = false, closed = false
    function report(error, marker) {
      if (blocked || closed || disposed || !memoryBlocked(error) || entry.generation !== generation(entry.session)) return
      blocked = true
      entry.marker = marker || prior?.marker
      if (entry.marker?.provider) job.model = entry.marker.provider
      if (!job.model?.startsWith('user-')) {
        if (extensionIds.includes(error.resource)) job.model = error.resource
        if (error.resource === 'qwen3-large') job.model = 'qwen3-asr'
      }
      if (error.resource === 'gemma' || error.resource === 'e4b-qat') job.model = 'gemma'
      entry.requiredMiB = error.requiredMiB
      entry.probeFailed = error.probeFailed
      if (pending.size >= 32) remove(pending.values().next().value)
      pending.set(entry.id, entry)
      entry.timer = setTimeout(() => remove(entry), TTL).unref()
      if (returned) void notify(entry)
    }
    let result
    try {
      result = await job.perform(call, signal, report, prior?.marker, context)
    } catch (error) {
      if (!memoryBlocked(error) || signal?.aborted) {
        closed = true
        if (blocked) remove(entry)
        throw error
      }
      report(error)
      if (!blocked) throw error
    }
    returned = true
    if (!blocked) return result
    entry.delivered = true
    return attach(entry, result, signal)
  }

  async function attach(entry, result, signal) {
    const response = describe(entry, await models('status', undefined, signal, { inventory: false }))
    if (!result) return response
    return { ...result, summary: response.summary,
      details: JSON.stringify({ ...JSON.parse(result.details), ...JSON.parse(response.details) }) }
  }

  // Polling also works on hosts where the originating Agent cannot be woken.
  async function poll(call, kind, key, result, signal) {
    for (const entry of [...pending.values()].reverse()) {
      if (entry.session !== call.session || entry.dataRoot !== call.dataRoot || entry.job.kind !== kind ||
        (kind === 'tts' ? entry.marker?.id : entry.job.key) !== key) continue
      try { await check(entry, call, signal) } catch { signal?.throwIfAborted(); continue }
      entry.delivered = true
      return attach(entry, result, signal)
    }
    return result
  }

  async function act(call, args, signal, exec) {
    const entry = pending.get(args.recoveryId)
    await check(entry, call, signal)
    if (entry.busy) throw new VoiceError('recovery-busy', '恢复请求处理中，请勿重复操作。', 409)
    entry.busy = true
    try {
      entry.delivered = true
      const state = await models('status', undefined, signal, { inventory: false })
      await check(entry, call, signal)
      const { next, candidates } = plan(entry, state)
      if (args.action === 'status') return describe(entry, state)
      const retry = args.action === 'retry'
      if (args.action === 'release' || (retry && next === 'release')) {
        if (next !== 'release' || (retry && !args.model)) return describe(entry, state)
        if (!candidates.includes(args.model)) throw new VoiceError('recovery-model', '只能选择当前任务不需要的单个闲置候选模型。')
        const result = await models('release', args.model, signal)
        entry.released.push(...result.released)
        // Process termination is asynchronous on Windows. Give the accounting
        // counters time to catch up before recommending another release.
        for (const ms of [250, 650]) {
          if (!result.released.length || plan(entry, result).next === 'resume' || !live(entry)) break
          await delay(ms, undefined, { signal })
          const current = await models('status', undefined, signal, { inventory: false })
          result.memory = current.memory
          result.models = current.models
        }
        await check(entry, call, signal)
        if (!retry || plan(entry, result).next !== 'resume') return describe(entry, result)
      } else {
        if (!retry && args.action !== 'resume') throw new VoiceError('recovery-action', '请选择 retry、status、release 或 resume。')
        if (next !== 'resume') return describe(entry, state)
      }
      remove(entry)
      return await run(call, entry.job, signal, exec, entry)
    } finally { entry.busy = false }
  }

  return { run, act, poll, dispose() {
    disposed = true
    if (typeof off === 'function') off()
    for (const entry of pending.values()) remove(entry)
  } }
}
