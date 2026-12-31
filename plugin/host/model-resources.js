import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { availableParallelism, freemem } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { isFile, localEnv, runtimeFor, analysisRuntime, memoryReserve, memoryReserveValue, memoryReserveFor } from './local-runtime.js'
import { discoverModels } from './model-files.js'
import { extensionIds, extensions, idsFor } from './model-catalog.js'
import { freeVram } from './gemma-memory.js'
import { VoiceError } from './voice-profile.js'

const run = promisify(execFile)
const probeFile = fileURLToPath(new URL('../tools/media/memory.py', import.meta.url))
const mib = 1024 * 1024
// Legacy CPU workers need extra headroom during initialization.
export const largeStartMiB = reserveMiB => (memoryReserveValue(reserveMiB) ?? memoryReserve.default) + 4096
const message = '可用内存或系统提交余量不足。可按需释放闲置模型或稍后重试；低内存设备可在 realvoice.json 中调低 memoryReserveMiB。'
const deny = text => new VoiceError('system-memory', text || message, 503)

// The values are admission estimates, not measurements of individual processes.
// Auto device selection can end up on CPU, so budget for that before starting it.
const estimates = {
  ...Object.fromEntries(extensionIds.map(id => [id, extensions[id].ram])), 'qwen3-large': 4608,
  gemma: 4096, 'e4b-qat': 6144, nano: 4096, paraformer: 3072, v5turbo: 4096,
  sensevoice: 1024, scan: 1536, stems: 3072, sound: 512, clap: 768, events: 512,
  speakers: 768, semantic: 768, command: 3072, singing: 4096, inference: 256,
  htdemucs: 1792, harmony: 1536,
}
// CUDA workers need different amounts of resident RAM and system commit.
// Each pair is [physical, commit] in MiB, before the user's reserve.
const cudaStarts = {
  roformer: [3072, 5376], singer: [3072, 6656], seed: [3584, 7680], soulx: [4096, 9728],
}
const largeStarts = new Set(['gemma', 'e4b-qat', 'nano', 'paraformer', 'v5turbo', 'stems', 'command'])
const priorities = { realtime: 0, transcription: 1, background: 2 }

export function memoryPolicy({ physicalMiB, commitMiB, reserveMiB }, kind, extraMiB = 0) {
  const reserve = memoryReserveValue(reserveMiB) ?? memoryReserve.default
  const available = Math.min(physicalMiB, commitMiB ?? Infinity)
  const level = available < reserve ? 'critical' : available < reserve + 2048 ? 'low' : available < reserve + 4096 ? 'caution' : 'normal'
  const [cost, commit = cost] = Object.hasOwn(cudaStarts, kind) ? cudaStarts[kind] : [estimates[kind]]
  if (!Number.isFinite(cost) || !Number.isFinite(available) || !Number.isFinite(extraMiB) || extraMiB < 0) throw deny()
  // Report the counter with the smaller margin. A failed commit check must
  // never claim that a smaller amount of physical memory would suffice.
  const onCommit = commitMiB != null && commitMiB - commit < physicalMiB - cost
  const availableMiB = onCommit ? commitMiB : physicalMiB
  const start = (onCommit ? commit : cost) + Math.ceil(extraMiB)
  const requiredMiB = reserve + Math.max(largeStarts.has(kind) ? 4096 : 0, start)
  return { level, requiredMiB, availableMiB, onCommit, allowed: availableMiB >= requiredMiB }
}

async function windowsReader(store) {
  const local = await runtimeFor(store)
  const speakers = await analysisRuntime(store, 'speakers')
  const cfg = local?.config
  const candidates = [cfg?.acoustics, cfg?.tts, cfg?.asr?.paraformer, cfg?.asr?.nano]
    .map(c => [local, c]).concat([[speakers, speakers?.config.speakers]])
  for (const [runtime, section] of candidates) {
    const python = runtime?.locate(section?.python)
    if (await isFile(python)) return { command: python, args: ['-I', '-B', '-S', probeFile], root: runtime.root }
  }
  // A DSP-only installation does not require a Python runtime.
  const command = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
  return { command, root: store.bootstrap, args: ['-NoProfile', '-NonInteractive', '-Command',
    "$m=Get-CimInstance -ClassName Win32_PerfRawData_PerfOS_Memory -ErrorAction Stop; if($m.CommitLimit -gt 0){'{0} {1}' -f $m.AvailableBytes,([int64]$m.CommitLimit-[int64]$m.CommittedBytes)}"] }
}

// Strict overcommit is rare, and sandboxes such as Android proot deny the
// mode file while /proc/meminfo stays readable. Only a confirmed strict kernel
// exposes a CommitLimit budget; otherwise MemAvailable is the single counter.
export async function linuxReading(readFile = fs.readFile) {
  const info = await readFile('/proc/meminfo', 'utf8')
  const kb = name => Number(info.match(new RegExp('^' + name + ':\\s+(\\d+)', 'm'))?.[1])
  let strict = false
  try { strict = (await readFile('/proc/sys/vm/overcommit_memory', 'utf8')).trim() === '2' }
  catch { /* EACCES/ENOENT: treat like a non-strict Linux host and use MemAvailable alone. */ }
  return { physicalMiB: Math.floor(kb('MemAvailable') / 1024),
    commitMiB: strict ? Math.max(0, Math.floor((kb('CommitLimit') - kb('Committed_AS')) / 1024)) : null }
}

export function systemProbe(store, io = {}) {
  const platform = io.platform ?? process.platform
  const readFile = io.readFile ?? fs.readFile
  const free = io.freemem ?? freemem
  let reader
  return async () => {
    const reserveMiB = io.reserveMiB === undefined
      ? await memoryReserveFor(store, io.capacityMiB)
      : memoryReserveValue(io.reserveMiB) ?? memoryReserve.default
    if (platform === 'linux') return { ...await linuxReading(readFile), reserveMiB }
    const physicalMiB = Math.floor(free() / mib)
    if (platform !== 'win32') return { physicalMiB, commitMiB: null, reserveMiB }
    // Avoid starting any helper if the machine is already critically low.
    if (physicalMiB < reserveMiB) return { physicalMiB, commitMiB: null, reserveMiB }
    reader ||= await windowsReader(store)
    try {
      const { stdout } = await run(reader.command, reader.args, {
        cwd: reader.root, env: localEnv(reader.root), windowsHide: true, timeout: 4500, maxBuffer: 2048,
      })
      const match = /^(\d+)\s+(\d+)$/.exec(stdout.trim())
      if (!match) throw deny()
      return { physicalMiB: Math.min(physicalMiB, Math.floor(Number(match[1]) / mib)),
        commitMiB: Math.floor(Number(match[2]) / mib), reserveMiB }
    } catch (error) {
      reader = undefined
      throw error
    }
  }
}

// One admission queue per Host. Only cold initialization holds the slot. An
// aborted waiter is removed immediately and never starts a model later.
export function createModelResources(store, probe = systemProbe(store)) {
  const queue = []
  const lifetime = new AbortController()
  let owner, inFlight, cached, sampled = 0, epoch = 0
  async function snapshot(fresh = false) {
    if (!fresh && cached && Date.now() - sampled < 1000) return cached
    if (!inFlight) {
      const generation = epoch
      inFlight = Promise.resolve().then(probe).then(result => {
        if (![result.physicalMiB, ...(result.commitMiB === null ? [] : [result.commitMiB])]
          .every(n => Number.isSafeInteger(n) && n >= 0)) throw deny()
        if (generation === epoch) {
          sampled = Date.now()
          cached = result
        }
        return result
      }).catch(() => {
        cached = undefined
        throw deny('无法确认本机内存余量，已暂缓模型任务。请检查本机运行环境后重试。')
      }).finally(() => { if (generation === epoch) inFlight = undefined })
    }
    return inFlight
  }
  async function check(kind, signal, extraMiB = 0, fresh = false) {
    lifetime.signal.throwIfAborted()
    signal?.throwIfAborted()
    let reading
    try { reading = await snapshot(fresh) }
    catch (error) {
      signal?.throwIfAborted()
      lifetime.signal.throwIfAborted()
      throw Object.assign(deny(error.message), { resource: kind, probeFailed: true })
    }
    signal?.throwIfAborted()
    lifetime.signal.throwIfAborted()
    const policy = memoryPolicy(reading, kind, extraMiB)
    if (!policy.allowed) throw Object.assign(deny(), { resource: kind, requiredMiB: policy.requiredMiB,
      availableMiB: Math.floor(policy.availableMiB), onCommit: policy.onCommit })
    return policy
  }
  function advance() {
    if (owner || lifetime.signal.aborted) return
    const ticket = queue.shift()
    if (!ticket) return
    owner = ticket
    ticket.signal.removeEventListener('abort', ticket.cancel)
    ticket.resolve()
  }
  async function enter(kind, signal, priority = 'background') {
    const stop = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
    stop.throwIfAborted()
    const ticket = { kind, signal: stop, rank: priorities[priority] }
    await new Promise((resolve, reject) => {
      ticket.resolve = resolve
      ticket.cancel = () => {
        const at = queue.indexOf(ticket)
        if (at !== -1) queue.splice(at, 1)
        reject(stop.reason)
      }
      // Preserve FIFO order within each class. Never preempt the current owner.
      const before = queue.findIndex(waiter => waiter.rank > ticket.rank)
      if (before === -1) queue.push(ticket)
      else queue.splice(before, 0, ticket)
      stop.addEventListener('abort', ticket.cancel, { once: true })
      advance()
    })
    const leave = () => {
      if (ticket !== owner) return
      epoch++
      cached = inFlight = owner = undefined
      advance()
    }
    try {
      await check(kind, stop, 0, true)
      return leave
    } catch (error) { leave(); throw error }
  }
  async function cold(kind, signal, fn, priority) {
    const leave = await enter(kind, signal, priority)
    try {
      signal?.throwIfAborted()
      lifetime.signal.throwIfAborted()
      return await fn()
    } finally { leave() }
  }
  async function status(fresh = false) {
    const running = { starting: owner?.kind || null, waiting: queue.length }
    try {
      const reading = await snapshot(fresh)
      const reserveMiB = memoryReserveValue(reading.reserveMiB) ?? memoryReserve.default
      return { ...running, ...reading, reserveMiB, level: memoryPolicy({ ...reading, reserveMiB }, 'inference').level }
    } catch { return { ...running, level: 'unknown' } }
  }
  return { status, check, enter, cold, dispose: () => lifetime.abort() }
}

// Short-lived analysis processes share startup admission. They still end with
// their operation; a resident engine is never selected here for eviction.
export function startModel(store, kind, signal, fn, priority) {
  return store?.resources ? store.resources.cold(kind, signal, fn, priority) : fn()
}

export function recommendModels(rows, memory, vramMiB, threads) {
  const free = Math.min(memory.physicalMiB, memory.commitMiB ?? Infinity)
  const known = Number.isFinite(free) && Number.isFinite(memory.reserveMiB)
  const choices = rows.map(row => {
    if (row.custom && !row.managed && !row.budget) return { ...row, recommended: false }
    const requiredMiB = known ? memoryPolicy(memory, row.loaded ? 'inference' : row.budget).requiredMiB : null
    const gpu = row.cuda && row.device !== 'cpu' && !row.loaded ? row.cuda + (row.reserveGpu || 1024) : 0
    const reason = !known ? '内存余量未知' : free < requiredMiB ? '内存余量不足'
      : gpu && vramMiB == null ? '无法确认显存' : gpu > vramMiB ? '显存余量不足' : ''
    return { ...row, requiredMiB, requiredVramMiB: gpu, fit: !reason, fitReason: reason, recommended: false }
  })
  for (const kind of ['asr', 'tts', 'understanding']) {
    const viable = choices.filter(row => row.kind === kind && row.fit && (!row.custom || (row.managed && row.available)))
    // Prefer already loaded and usable models. Never start one during discovery.
    const rank = row => (row.loaded ? 16 : 0) + (row.available ? 8 : 0) +
      (row.id === 'piper' ? 2 : ['lfm3', 'qwen3-asr'].includes(row.id) && threads >= 4 ? 2 : 0)
    const best = viable.sort((a, b) => rank(b) - rank(a))[0]
    if (best) best.recommended = true
  }
  return { hardware: { platform: process.platform, arch: process.arch, threads, vramMiB,
    availableMiB: known ? free : null, reserveMiB: memory.reserveMiB }, choices }
}

// A model has one owner. All callers observe that owner's phase and only
// the owner may start or stop a process. External services have no owner here.
export function modelControls({ store, media, tts, asr, profile }) {
  const controls = new Map()
  for (const id of ['gemma', ...idsFor('understanding')]) {
    const service = id === 'gemma' ? media.localAudio : media.audioModels?.[id]
    if (!service) continue
    controls.set(id, {
      phase: service.phase, release: service.release,
      async prepare(signal) {
        const settings = await profile.get()
        if (settings.understanding !== id) throw new VoiceError('model-disabled', '请先在原声理解设置中选用此模型。', 409)
        await service.use(signal, () => {}, settings)
      },
    })
  }
  controls.set('v5turbo', {
    phase: () => tts.turboState().phase, release: tts.releaseTurbo,
    prepare: (signal, wait) => tts.prepareTurbo({ signal, wait }),
  })
  for (const id of ['paraformer', 'nano']) controls.set(id, {
    phase: () => asr.phase(id), release: () => asr.release(id),
    prepare: signal => asr.warmup(id, { managedOnly: true, localOnly: true, signal }),
  })
  const worker = id => ({
    phase: () => store.managed.phase(id), release: () => store.managed.release(id),
    prepare: signal => store.managed.prepare(id, signal), revalidate: true,
  })
  if (store.managed) {
    for (const id of [...idsFor('asr'), ...idsFor('tts')]) controls.set(id, worker(id))
  }

  return async function models(action, target, signal = new AbortController().signal, { inventory = true, wait = true, cancelWarmup = false, idleMinutes } = {}) {
    signal?.throwIfAborted()
    const handlers = new Map(controls)
    // A removed file entry must still be releasable until its worker exits.
    const { rows: custom = [], warnings = [] } = await store.registry?.snapshot() || {}
    signal?.throwIfAborted()
    for (const row of custom) if (row.managed) handlers.set(row.id, worker(row.id))
    for (const id of store.managed?.activeIds?.() || []) if (!handlers.has(id)) handlers.set(id, worker(id))
    const specific = handlers.get(target)
    const retention = store.resources.retention
    if (action === 'retention' && retention && specific) {
      if (['nano', 'paraformer'].includes(target) && !await asr.isManaged(target)) {
        throw new VoiceError('model-external', '外部服务的释放时间由服务自行管理。')
      }
      return retention.save(target, idleMinutes)
    }
    if (!['status', 'release', 'prepare'].includes(action) ||
        (action === 'release' && target !== 'idle' && !specific) || (action === 'prepare' && !specific)) {
      throw new VoiceError('model-action', '请选择支持的本机模型。')
    }
    const released = [], skipped = []
    if (action === 'prepare') {
      const state = specific.phase()
      if (state === 'cold' || (state === 'ready' && specific.revalidate)) {
        await specific.prepare(signal, wait)
        signal?.throwIfAborted()
        if (wait && specific.phase() !== 'ready') throw new VoiceError('model-not-ready', '预热未完成，请查询状态并检查模型配置。', 409)
      } else if (state !== 'ready') skipped.push(target)
    }
    if (action === 'release') {
      for (const [name, handler] of handlers) {
        if (target !== 'idle' && target !== name) continue
        const current = handler.phase()
        const cancel = cancelWarmup && target === 'v5turbo' && current === 'loading'
        if ((current === 'ready' || cancel) && handler.release() !== false) released.push(name)
        else if (current !== 'cold') skipped.push(name)
      }
    }
    if (released.length || action === 'prepare') store.changed?.()
    const memory = await store.resources.status(true)
    const models = Object.fromEntries(Array.from(handlers, ([id, handler]) => [id, handler.phase()]))
    let discovery
    if (store.managed && action === 'status' && inventory) {
      const [rows, vram] = await Promise.all([discoverModels(store), freeVram(store.bootstrap, signal)])
      if (custom.length) rows.push(...await store.registry.describe(custom))
      for (const row of rows) {
        row.phase = models[row.id] || 'external'
        row.loaded = row.phase === 'ready'
        const plan = media.audioModels?.[row.id]?.memory()
        if (plan) row.device = plan.mode === 'auto' ? 'cuda' : 'cpu'
      }
      discovery = { ...recommendModels(rows, memory, vram, availableParallelism()), warnings }
    }
    const policies = retention && Object.fromEntries([...handlers.keys()].map(id => [id, retention.minutes(id)]))
    return { memory, models, ...discovery, ...(policies && { idleMinutes: policies }), released, skipped, ...(action === 'prepare' ? { prepared: models[target] === 'ready' && !skipped.length } : {}) }
  }
}
