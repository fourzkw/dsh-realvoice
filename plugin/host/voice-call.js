import { VoiceError } from './voice-profile.js'

// Only a complete imperative qualifies. Never search arbitrary prose for "停".
// Preserve the original ASR text for ordinary messages and the redirect payload.
export function classifySpeech(text) {
  const line = text.trim().replace(/[。.!！]+$/u, '').trim()
  const ordinary = { kind: 'send', mode: 'steer' }
  if (/^(?:请|麻烦)?(?:停止朗读|停止播放|暂停朗读|别读了|别念了|停播|stop reading)$/iu.test(line)) return { kind: 'silence' }
  if (/^(?:请)?(?:挂断(?:电话|通话)?|结束(?:语音对话|通话)|hang up)$/iu.test(line)) return { kind: 'hangup' }
  if (/^(?:请)?(?:停止|取消|终止)(?:独立)?后台(?:任务|转写|合成)/u.test(line)) return { kind: 'background' }
  if (/^(?:等(?:你)?(?:做完|忙完|完成|处理完|说完|回答完|这轮结束|本轮结束)|(?:这轮|当前任务|本轮)(?:结束|完成)后|做完后|完成后|之后再|稍后再|下一轮|下个任务|请?排(?:到后面|队)|(?:after (?:this|you finish)|queue this|next turn)\b)/iu.test(line)) {
    return { kind: 'send', mode: 'queue' }
  }
  if (/[“”‘’「」『』《》"'？?]|(?:这句话|这几个字|这个指令|的意思|怎么说|如果|不(?:要|用)?停|别停|不(?:要)?取消|别取消|不是真的)/u.test(line)) return ordinary
  const stop = /^(?:请|麻烦你)?先?(?:停止|取消|终止|停掉)(?:(?:当前|这|本)(?:一?轮(?:次|的)?(?:任务|回答|回复|生成|操作)?|任务|操作|回答|回复|生成|回合)|生成|回答|回复|执行|这个任务|任务)$|^(?:please )?(?:stop generating|cancel (?:the |this )?(?:current )?turn)$/iu
  if (stop.test(line)) return { kind: 'stop', redirect: '' }
  const redirect = line.match(/^(.{1,32}?)[，,。！!；;\s]*(?:请)?(改为|改成|改做|换成|改用|改写成|换做|instead\b)(.+)$/iu)
  if (redirect && (stop.test(redirect[1]) || /^(?:请)?先?(?:停下|停一下|停|停止|stop)$/iu.test(redirect[1]))
    && /[\p{L}\p{N}]/u.test(redirect[3])) {
    const offset = line.length - redirect[2].length - redirect[3].length
    return { kind: 'stop', redirect: text.trim().slice(offset) }
  }
  return ordinary
}

const leaseMs = 10000
const reject = message => { throw new VoiceError('voice-call', message, 409) }
const protectedInbox = () => ({ kind: 'protected' })

export function createCallControl(ctx, profile) {
  const calls = new Map()
  const turns = new WeakMap()
  // Observe live boundaries only. Never infer an active turn from a persisted
  // transcript, a generic "running" flag, or an earlier Session with the same id.
  ctx.on?.('session/event', (session, event) => {
    if (event.type === 'turn/start') turns.set(session, { number: event.data.turn })
    const turn = turns.get(session)
    if (!turn) return
    if (event.type === 'turn/end' && turn.number === event.data.turn) turn.end = event.data.reason
    if (turn.stopping && event.type === 'agent/inbox/spliced') turn.changed = true
  })
  const live = call => call && call.until > Date.now() && calls.get(call.id) === call && ctx.get('sessions')?.get(call.id) === call.session
  function drop(call) {
    clearTimeout(call.timer)
    if (calls.get(call.id) === call) calls.delete(call.id)
  }
  function renew(call) {
    clearTimeout(call.timer)
    call.until = Date.now() + leaseMs
    call.timer = setTimeout(() => drop(call), leaseMs).unref()
  }
  ctx.effect(() => () => {
    for (const call of calls.values()) drop(call)
  }, 'realvoice.calls')
  // DSH assembles a fresh, additive section for the next model step. Empty
  // text withdraws prior instructions through DSH's own supersession notice.
  let prompts
  ctx.inject?.(['systemPrompt'], (scope = ctx) => {
    prompts = scope.get?.('systemPrompt')
    if (!prompts) return
    scope.effect(() => () => {
      prompts = null
      for (const call of calls.values()) drop(call)
    }, 'realvoice.prompt')
    prompts.section({
      name: 'realvoice-call', order: 850, interpolate: false,
      text({ session }) {
        const call = calls.get(session?.id)
        return live(call) && call.session === session && call.prompt
          ? '仅在本次语音通话期间采用以下表达偏好。保留当前人设、工具和权限规则。\n' + call.prompt : ''
      },
    })
  })
  async function stop(call, expected, redirect, signal) {
    const { id, session } = call
    const turn = turns.get(session)
    const agent = ctx.get?.('agents')?.get(id)
    if (!turn || !Number.isSafeInteger(expected) || turn.number !== expected || turn.end || turn.stopping
      || session.header?.origin === 'subagent' || agent?.session !== session || agent.status !== 'running') {
      return { kind: 'stale' }
    }
    const pending = () => agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0
    const retained = pending()
    // ISession.cancel() on rc.3 has no turn argument. Compare and cancel in
    // ONE synchronous Host section, keeping the same Inbox policy as DSH.
    turn.stopping = true
    agent.cancel({ kind: 'user' }, { keepInbox: true })
    let timer
    try {
      const idle = await Promise.race([
        agent.whenIdle().then(() => true),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), 8000).unref() }),
      ])
      await profile.get(call.revision)
      signal.throwIfAborted()
      if (!idle || !live(call) || turn !== turns.get(session) || turn.end?.kind !== 'aborted'
        || turn.end.reason?.kind !== 'user' || agent.status !== 'idle' || ctx.get('agents').get(id) !== agent
        || retained || turn.changed || pending()) return protectedInbox()
      return { kind: 'stopped', redirect }
    } finally { clearTimeout(timer) }
  }
  return async function control(id, data, signal) {
    const key = data?.requestId
    if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{8,90}$/.test(key)) reject('无效的通话标识。')
    let call = calls.get(id)
    if (data.action === 'close') {
      if (call?.key === key) drop(call)
      return { ok: true }
    }
    if (!Number.isSafeInteger(data.revision)) reject('缺少通话设置版本。')
    if (data.action === 'open') {
      if (live(call)) reject('此会话已有通话，请先在原窗口挂断。')
      const session = ctx.get('sessions')?.get(id)
      if (!session) reject('通话所属会话已关闭。')
      call = { id, key, session, revision: data.revision }
      calls.set(id, call)
      renew(call)
      try {
        const settings = await profile.get(data.revision)
        signal.throwIfAborted()
        if (!live(call)) reject('通话已结束。')
        if (!prompts && settings.callPrompt.trim()) reject('宿主未提供通话提示词接口。')
        call.prompt = settings.callPrompt.trim()
        return { ok: true }
      } catch (error) { drop(call); throw error }
    }
    if (!call || call.key !== key || call.revision !== data.revision) reject('通话已失效，请重新开麦。')
    const settings = await profile.get(data.revision)
    signal.throwIfAborted()
    if (!live(call)) reject('通话已失效，请重新开麦。')
    if (data.action === 'ping') { renew(call); return { ok: true } }
    if (data.action !== 'route' || typeof data.text !== 'string' || !data.text.trim() || data.text.length > 8000) reject('语音输入无效或过长。')
    const intent = classifySpeech(data.text)
    if (intent.kind !== 'stop') return intent
    if (!settings.voiceStop) return { kind: 'disabled' }
    return stop(call, data.turn, intent.redirect, signal)
  }
}
