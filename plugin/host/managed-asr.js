import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { localEnv } from './local-runtime.js'
import { VoiceError } from './voice-profile.js'
import { largeStartMiB } from './model-resources.js'

const script = fileURLToPath(new URL('../tools/asr/managed_asr.py', import.meta.url))
const failure = () => new VoiceError('asr-worker', '本机 FunASR 运行失败，请检查内存和模型配置。', 502)

// Separate workers let each model be warmed or released without affecting the other.
export function createAsrWorkers(start = spawn, resources, adapter = {}) {
  const failed = adapter.failure || failure
  const busy = () => new VoiceError('asr-busy', '模型正在使用，请稍后重试。', 409)
  const workers = new Map()
  const claims = new Set()
  let disposed = false
  function close(worker, error = failed()) {
    if (workers.get(worker.id) !== worker) return
    resources?.retention?.cancel(worker.id)
    workers.delete(worker.id)
    worker.lines.close()
    worker.child.kill()
    worker.pending?.finish(error)
  }
  const same = (worker, entry) => Boolean(worker) && worker.root === entry.root && worker.python === entry.python
    && worker.signature === entry.signature && worker.device === entry.device && worker.cudaReserveMiB === entry.cudaReserveMiB
    && worker.cpuStartMiB === largeStartMiB(entry.memoryReserveMiB)
  function launch(entry) {
    const { id, python, device, root, cudaReserveMiB } = entry
    const env = localEnv(root, cudaReserveMiB)
    const cpuStartMiB = largeStartMiB(entry.memoryReserveMiB)
    if (resources && process.platform === 'win32') env.REALVOICE_CPU_START_MIB = String(cpuStartMiB)
    const child = start(python, ['-I', '-B', '-X', 'utf8', '-u', adapter.script || script, entry.runtime || id, device], {
      shell: false, cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env,
    })
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    const worker = { child, lines, id, root, python, signature: entry.signature, device, cudaReserveMiB, cpuStartMiB, loaded: false }
    workers.set(id, worker)
    for (const emitter of [child, child.stdin, child.stdout]) emitter.on('error', () => close(worker))
    child.on('exit', () => close(worker))
    lines.on('line', line => {
      const pending = worker.pending
      if (!pending) return
      try {
        const frame = JSON.parse(line)
        if (frame.error === 'memory') close(worker, new VoiceError('asr-memory', '模型可用内存或显存不足或无法确认，请释放其他模型后重试。', 503))
        else if (frame.error) close(worker, failed(frame.error))
        else if (frame.phase) pending.onProgress?.(frame.phase, frame.progress)
        else if (frame.ok) {
          worker.loaded = true
          if (['cpu', 'cuda'].includes(frame.device)) worker.actualDevice = frame.device
          pending.finish(null, frame.result || { ok: true })
        }
      } catch { close(worker) }
    })
    return worker
  }
  async function request(entry, { signal, audioPath, frame, onProgress } = {}) {
    if (disposed) throw failed()
    signal?.throwIfAborted()
    let worker = workers.get(entry.id)
    if (worker?.pending) throw busy()
    if (worker && !same(worker, entry)) { close(worker); worker = null }
    if (!worker) worker = launch(entry)
    if (!frame && !audioPath && worker.loaded) return { ok: true }
    return new Promise((resolve, reject) => {
      const abort = () => close(worker, signal.reason)
      const timeout = setTimeout(() => close(worker), (audioPath || frame ? 45 : 10) * 60000).unref()
      signal?.addEventListener('abort', abort, { once: true })
      worker.pending = { onProgress, finish(error, value) {
        signal?.removeEventListener('abort', abort)
        clearTimeout(timeout)
        worker.pending = null
        if (error) reject(error)
        else resolve(value)
      } }
      worker.child.stdin.write(JSON.stringify(frame ?? (audioPath ? { op: 'transcribe', audio: audioPath } : { op: 'prepare', config: entry.options })) + '\n')
    })
  }
  async function run(entry, options = {}) {
    if (!resources && !adapter.script) return request(entry, options)
    if (claims.has(entry.id)) throw busy()
    claims.add(entry.id)
    resources?.retention?.cancel(entry.id)
    try {
      const w = workers.get(entry.id)
      if (!w?.loaded || !same(w, entry)) {
        // The prepare acknowledgement marks the end of initialization. Do not
        // keep the other models waiting for the whole recording to finish.
        const prepare = async () => {
          await adapter.checkDevice?.(entry, options.signal)
          return request(entry, { signal: options.signal })
        }
        if (!resources) await prepare()
        else await resources.cold(entry.budget || entry.id, options.signal, prepare,
          options.realtime ? 'realtime' : 'transcription')
      }
      if (!options.frame && !options.audioPath) return { ok: true }
      await resources?.check('inference', options.signal)
      if (!workers.get(entry.id)?.loaded) throw failed()
      return await request(entry, options)
    } finally {
      claims.delete(entry.id)
      const worker = workers.get(entry.id)
      if (worker?.loaded && !worker.pending) resources?.retention?.ready(entry.id, () => close(worker))
    }
  }
  return {
    run,
    activeIds: () => [...workers.keys()],
    phase: id => claims.has(id) || workers.get(id)?.pending ? 'busy' : workers.get(id)?.loaded ? 'ready' : 'cold',
    loaded: id => Boolean(workers.get(id)?.loaded),
    device: id => workers.get(id)?.actualDevice,
    release(id) {
      const worker = workers.get(id)
      if (worker?.pending || claims.has(id)) throw busy()
      if (worker) close(worker)
    },
    dispose() {
      disposed = true
      for (const worker of workers.values()) close(worker)
    },
  }
}
