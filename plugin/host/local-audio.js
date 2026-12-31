import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { analysisRuntime, isFile, localEnv } from './local-runtime.js'
import { defaultProfile, gemmaModels, VoiceError } from './voice-profile.js'
import { freeVram, serverVram, memoryArgs, memoryPlan } from './gemma-memory.js'
import { resolveModel } from './model-files.js'
import { extensions } from './model-catalog.js'
import { startModel } from './model-resources.js'



async function modelFiles(runtime, variant) {
  const config = runtime?.config.gemma
  if (!config || !Object.hasOwn(gemmaModels, variant)) return null
  const pair = variant === 'e2b' ? config : config.variants?.[variant]
  if (!pair) return null
  const [server, model, projector] = [config.server, pair.model, pair.projector].map(runtime.locate)
  if (!(await Promise.all([server, model, projector].map(isFile))).every(Boolean)) return null
  return { server, model, projector, root: runtime.root }
}

async function availablePort() {
  const server = createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return port
}

// Start only on explicit use. Keep the random credential out of argv, logs,
// tool results and user settings. Verify our model alias before sending audio.
export function createLocalAudio(store, probe = freeVram, device = serverVram, startServer, id = 'gemma') {
  const name = extensions[id]?.name || 'Gemma 4'
  const unavailable = () => new VoiceError('local-start', name + ' 未能启动，请检查本机服务器版本、模型、音频投影和可用内存。', 503)
  const kindFor = settings => id === 'gemma' && settings.gemmaVariant === 'e4b-qat' ? 'e4b-qat' : id
  let worker, disposed = false
  function stop(current = worker) {
    if (!current || current !== worker) return
    store.resources?.retention?.cancel(id)
    worker = undefined
    current.cancel.abort(unavailable())
    current.child?.kill()
  }
  async function start(current, settings, extension) {
    const { signal } = current.cancel
    const files = id === 'gemma' ? await modelFiles(await analysisRuntime(store, 'gemma'), settings.gemmaVariant)
      : extension
    if (!files || files.available === false) throw unavailable()
    const free = settings.gemmaVramMiB ? await probe(files.root, signal) : null
    const cudaFree = free >= settings.gemmaReserveMiB + 1024 ? await device(files, signal) : null
    current.plan = memoryPlan(settings, free, cudaFree)
    const memoryKind = kindFor(settings)
    if (current.plan.mode === 'cpu') await store.resources?.check(memoryKind, signal, 0, true)
    const serve = startServer || launch
    const send = await serve(current, files)
    if (current.plan.mode === 'cpu') return send
    // Check again after warmup, before handing any audio to the server.
    const underPressure = async () => {
      const remaining = await probe(files.root, signal)
      signal.throwIfAborted()
      return remaining == null || remaining < settings.gemmaReserveMiB || free - remaining > settings.gemmaVramMiB
    }
    if (await underPressure()) {
      const previous = current.child
      current.child = undefined
      previous.kill()
      current.plan = { mode: 'cpu', reason: 'pressure', free, target: 0 }
      await store.resources?.check(memoryKind, signal, 0, true)
      return serve(current, files)
    }
    return send
  }
  async function launch(current, files) {
    const { signal } = current.cancel
    const port = await availablePort()
    signal.throwIfAborted()
    const alias = 'rv-' + randomUUID()
    const secret = randomUUID()
    const env = { ...localEnv(files.root), LLAMA_API_KEY: secret }
    if (current.plan.mode === 'cpu') env.CUDA_VISIBLE_DEVICES = '-1'
    const child = current.child = spawn(files.server, [
      '-m', files.model, '--mmproj', files.projector, '--alias', alias, id === 'midasheng' ? '--no-webui' : '--no-ui', '--offline',
      '--host', '127.0.0.1', '--port', String(port), '--log-disable',
      '--reasoning', 'off', '-c', id === 'gemma' ? '4096' : '8192', '-np', '1', '-t', '5',
      ...memoryArgs(current.plan),
    ], { windowsHide: true, stdio: 'ignore', cwd: files.root, env })
    const exited = () => { if (current.child === child) stop(current) }
    child.once('error', exited)
    child.once('exit', exited)
    const headers = { authorization: 'Bearer ' + secret }
    const base = 'http://127.0.0.1:' + port + '/v1/'
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(45000)])
    while (!deadline.aborted) {
      try {
        const response = await fetch(base + 'models', { headers, redirect: 'error', signal: deadline })
        if (response.ok && (await response.json()).data?.some(row => row.id === alias)) {
          return async (url, options) => {
            signal.throwIfAborted()
            const body = JSON.parse(options.body)
            body.model = alias
            return fetch(base + 'chat/completions', { ...options, headers: { ...options.headers, ...headers },
              body: JSON.stringify(body), signal: AbortSignal.any([signal, options.signal]) })
          }
        }
        if (!response.bodyUsed) await response.body?.cancel()
      } catch { /* The loopback socket may not be listening yet. */ }
      await delay(180, null, { signal: deadline })
    }
    throw unavailable()
  }
  async function use(signal, action, settings = defaultProfile, priority) {
    signal.throwIfAborted()
    if (disposed) throw unavailable()
    const extension = id === 'gemma' ? null : await resolveModel(store, id)
    signal.throwIfAborted()
    if (disposed || extension?.available === false) throw unavailable()
    const key = JSON.stringify([extension || settings.gemmaVariant, settings.gemmaVramMiB, settings.gemmaReserveMiB])
    if (worker && worker.key !== key) {
      if (phase() !== 'ready') throw new VoiceError('gemma-busy', name + ' 正在加载或分析，请稍后再切换。', 409)
      stop()
    }
    if (!worker) {
      const current = worker = { key, cancel: new AbortController(), users: 0 }
      const kind = kindFor(settings)
      current.ready = startModel(store, kind, current.cancel.signal, () => start(current, settings, extension), priority)
        .then(send => { current.loaded = true; return send })
        .catch(error => { stop(current); throw error instanceof VoiceError ? error : unavailable() })
    }
    const current = worker
    store.resources?.retention?.cancel(id)
    current.users++
    let abort
    try {
      const cancelled = new Promise((_, reject) => {
        abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
      })
      const send = await Promise.race([current.ready, cancelled])
      signal.throwIfAborted()
      await store.resources?.check('inference', signal)
      return await action(send)
    } finally {
      signal.removeEventListener('abort', abort)
      if (--current.users === 0 && current === worker) {
        if (current.loaded) store.resources?.retention?.ready(id, release)
        else if (signal.aborted) stop(current)
      }
    }
  }
  function phase() { return !worker ? 'cold' : !worker.loaded ? 'loading' : worker.users ? 'busy' : 'ready' }
  function release() {
    if (worker && phase() !== 'ready') return false
    stop()
    return true
  }
  return {
    use, phase, release, dispose() { disposed = true; stop() },
    memory: () => worker?.plan,
    async status(settings = defaultProfile) {
      if (id !== 'gemma') {
        const { available, reason } = await resolveModel(store, id)
        return { configured: available, reason, loaded: !!worker, phase: phase(), memory: worker?.plan }
      }
      const runtime = await analysisRuntime(store, 'gemma')
      const models = await Promise.all(Object.entries(gemmaModels).map(async ([id, label]) =>
        await modelFiles(runtime, id) ? { id, label } : null))
      const variants = models.filter(Boolean)
      return { gemma: variants.some(row => row.id === settings.gemmaVariant), variants, loaded: !!worker, phase: phase(), memory: worker?.plan }
    },
  }
}
