import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { isFile, localEnv, runtimeFor, memoryReserveFor } from './local-runtime.js'
import { inspectWav, pcmToWav } from './speech.js'
import { enabledReferences } from './reference-voice.js'
import { largeStartMiB } from './model-resources.js'

const bridge = fileURLToPath(new URL('../tools/tts/v5turbo.py', import.meta.url))
const label = 'GPT-SoVITS V5 Turbo'
const model = 'v5turbo'
const rate = 48000
const limit = 60 * 1024 * 1024 - 44
const problems = {
  dependency: '本地 V5 Turbo 环境缺少依赖，请检查 Python 安装。',
  device: '选定的 V5 Turbo 推理设备不可用，请检查 CUDA 或改用 CPU 配置。',
  memory: '运行 V5 Turbo 的可用内存或显存不足，请释放资源后重试。',
  version: '当前权重或采样率不是 V5 Turbo 的 48 kHz 输出。',
  format: 'V5 Turbo 未返回有效的单声道 PCM16 音频。',
  inference: 'V5 Turbo 合成失败，请检查本地模型和参考样本。',
}
const missing = '请在「模型管理 → 语音合成」配置 V5 Turbo，或在音色库启用参考音色。'
const failure = code => code === 'memory'
  ? Object.assign(new Error(problems.memory), { code: 'turbo-memory' })
  : new Error(problems[code] || problems.inference)

async function turboModel(store) {
  const runtime = await runtimeFor(store)
  if (!runtime?.config.tts) return null
  const { tts } = runtime.config
  const python = runtime.locate(tts.python)
  const source = runtime.locate(tts.source)
  if (!source || !python || !['cuda', 'cpu', 'auto'].includes(tts.device) || !Array.isArray(tts.voices)) return null
  const playback = tts.playback ?? 'sentence'
  if (!['sentence', 'semantic'].includes(playback)) return null
  const files = ['s1v3.ckpt', 'gsv-v5-pretrained/s2Gv5turbo.pth', 'gsv-v5-pretrained/vocoder.pth',
    'chinese-hubert-base/config.json', 'chinese-hubert-base/preprocessor_config.json', 'chinese-hubert-base/pytorch_model.bin',
    'chinese-roberta-wwm-ext-large/config.json', 'chinese-roberta-wwm-ext-large/tokenizer.json',
    'chinese-roberta-wwm-ext-large/pytorch_model.bin']
  const required = [python, path.join(source, 'tools/portable_runtime.py'), path.join(source, 'GPT_SoVITS/TTS_infer_pack/TTS.py'),
    ...files.map(file => path.join(source, 'GPT_SoVITS/pretrained_models', file))]
  if (playback === 'semantic') required.push(path.join(source, 'GPT_SoVITS/TTS_infer_pack/streaming.py'))
  if (!(await Promise.all(required.map(isFile))).every(Boolean)) return null
  return { runtime, source, python, playback }
}

async function settings(store) {
  const model = await turboModel(store)
  if (!model) return null
  const { runtime, source, python, playback } = model
  const { tts } = runtime.config
  const voices = []
  for (const row of tts.voices.slice(0, 40)) {
    const reference = runtime.locate(row?.file)
    if (!row || (row.authorized !== undefined && row.authorized !== true) || !/^[a-zA-Z0-9_-]{1,60}$/.test(row.id || '') || voices.some(v => v.id === row.id)
      || !['zh', 'en', 'ja', 'yue', 'ko'].includes(row.language) || !/^[a-f0-9]{64}$/.test(row.sha256)
      || typeof row.prompt !== 'string' || !row.prompt.trim() || row.prompt.length > 400 || !await isFile(reference)) continue
    const stat = await fs.stat(reference)
    if (stat.size > 4000000) continue
    const sample = await fs.readFile(reference)
    const info = inspectWav(sample)
    if (!info || info.durationMs < 3000 || info.durationMs > 10000
      || createHash('sha256').update(sample).digest('hex') !== row.sha256) continue
    // A replacement recording starts a distinct profile.
    const profileId = 'v5-' + createHash('sha256').update(row.id + ':' + row.sha256).digest('hex').slice(0, 32)
    voices.push({ id: row.id, name: String(row.name || row.id).slice(0, 60), language: row.language, profileId, durationMs: info.durationMs,
      reference, prompt: row.prompt, digest: row.sha256 })
  }
  return { root: runtime.root, source, python, device: tts.device, playback, voices, cudaReserveMiB: runtime.config.cudaReserveMiB,
    memoryReserveMiB: await memoryReserveFor(store), warmupVoice: tts.warmupVoice, warmupEnglish: tts.warmupEnglish === true }
}

// Only these local presets have a verified source recording. Never infer a
// reference from the display name or synthesize one from a system voice.
export async function turboSamples(store) {
  if (!store.fixed) return []
  return (await settings(store).catch(() => null))?.voices || []
}

// A model can audition a first clip even before any voice has been enabled.
export async function turboConfigured(store) {
  return Boolean(await turboModel(store).catch(() => null))
}

function textLanguage(text, language) {
  if (/[\u3040-\u30ff]/u.test(text)) return 'ja'
  if (/[\uac00-\ud7af]/u.test(text)) return 'ko'
  if (/[\u3400-\u9fff]/u.test(text)) return language === 'yue' ? 'yue' : 'zh'
  return /[a-zA-Z]/.test(text) ? 'en' : language
}

export function createTurboEngine({ store, references, start = spawn, readSettings = settings }) {
  const retention = store?.resources?.retention
  let active, admission
  let busy = false
  let disposed = false
  let message = ''

  function close(instance = active) {
    if (!instance || active !== instance) return
    retention?.cancel(model)
    active = undefined
    instance.input.close()
    instance.child.stdin.destroy()
    instance.child.kill()
  }

  function modelKey(config) {
    return JSON.stringify([config.root, config.source, config.python, config.device, config.playback, config.cudaReserveMiB,
      config.memoryReserveMiB, config.voices.map(v => v.digest)])
  }

  function acquire(config) {
    const key = modelKey(config)
    if (active?.key === key && active.child.exitCode === null && !active.child.killed) return active
    close()
    const env = localEnv(config.root, config.cudaReserveMiB)
    if (store?.resources && process.platform === 'win32') env.REALVOICE_CPU_START_MIB = String(largeStartMiB(config.memoryReserveMiB))
    const child = start(config.python, ['-I', '-B', '-X', 'utf8', '-u', bridge], {
      shell: false, windowsHide: true, cwd: config.source, env,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const input = createInterface({ input: child.stdout, crlfDelay: Infinity })
    const instance = { child, input, lines: input[Symbol.asyncIterator](), key, playback: config.playback }
    active = instance
    const stop = () => close(instance)
    child.once('error', stop)
    child.once('exit', stop)
    child.stdin.on('error', stop)
    child.stdout.on('error', stop)
    return instance
  }

  async function read(instance) {
    const { value, done } = await instance.lines.next()
    if (done || value.length > 100000) throw failure()
    let frame
    try { frame = JSON.parse(value) } catch { throw failure('format') }
    if (frame?.error) throw failure(frame.error)
    return frame
  }

  function handshake(instance, frame) {
    if (frame?.version !== model || frame.rate !== rate) throw failure('version')
    if (frame.pull !== true) throw failure('format')
    instance.loaded = true
    if (['cuda', 'cpu'].includes(frame.device)) instance.device = frame.device
    message = ''
  }

  function state() {
    const phase = admission || active?.preparing ? 'loading' : busy ? 'speaking' : active?.loaded ? 'ready' : 'cold'
    return { phase, message, playback: active?.playback, ...(active?.device ? { device: active.device } : {}) }
  }

  function onIdle() {
    if (state().phase === 'ready') retention?.ready(model, release)
  }

  async function prepare({ signal, wait = false } = {}) {
    signal?.throwIfAborted()
    const config = await readSettings(store).catch(() => null)
    signal?.throwIfAborted()
    if (disposed || busy || admission || active?.preparing) return state()
    if (!config) {
      message = missing
      return state()
    }
    if (active?.loaded && active.key === modelKey(config)) { onIdle(); return state() }
    retention?.cancel(model)
    const controller = admission = new AbortController()
    let leave, loading
    try {
      const stop = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
      leave = await store?.resources?.enter('v5turbo', stop)
      if (disposed || stop.aborted) { leave?.(); signal?.throwIfAborted(); return state() }
      loading = warm(config, leave)
    } catch (error) {
      leave?.()
      if (!controller.signal.aborted) {
        message = error.code === 'system-memory' ? error.message : problems.inference
        throw error
      }
    } finally { admission = undefined; onIdle() }
    // Panel warmups still return immediately. A tool waits for the handshake,
    // and cancelling its wait must not evict a worker shared with a caller.
    if (wait && loading) {
      let abort
      try {
        const cancelled = new Promise((_, reject) => {
          abort = () => reject(signal.reason)
          signal?.addEventListener('abort', abort, { once: true })
        })
        const error = await Promise.race([loading, cancelled])
        if (error) throw error
      } finally { signal?.removeEventListener('abort', abort) }
    }
    return state()
  }

  function warm(config, leave) {
    const instance = acquire(config)
    message = ''
    // Only a preset explicitly designated by the local runtime may be used
    // for warm-up. Never use a user's saved reference or conversation text.
    const preset = config.voices.find(item => item.id === config.warmupVoice)
    const job = { op: 'prepare', device: config.device, playback: config.playback }
    if (preset) Object.assign(job, {
      reference: preset.reference, prompt: preset.prompt, promptLang: preset.language,
      // Trigger the optional English frontend before the first mixed reply.
      language: 'zh', text: config.warmupEnglish ? 'RealVoice 准备好了。' : '准备好了。', speed: 1, live: true,
    })
    const deadline = setTimeout(() => close(instance), 180000).unref()
    instance.child.stdin.write(JSON.stringify(job) + '\n')
    instance.preparing = read(instance).then(frame => handshake(instance, frame)).catch(error => {
      if (active === instance) {
        message = Object.values(problems).includes(error?.message) ? error.message : problems.inference
        close(instance)
      }
      return error
    }).finally(() => {
      clearTimeout(deadline)
      instance.preparing = undefined
      leave?.()
      if (instance === active) onIdle()
    })
    return instance.preparing
  }

  function release() {
    if (!busy) {
      admission?.abort()
      message = ''
      close()
    }
    return state()
  }

  async function *pcm(request, live, preview) {
    if (disposed) throw failure()
    if (busy) throw new Error('V5 Turbo 正在合成，请稍后再试。')
    if (admission) throw new Error('V5 Turbo 正在等待加载，请稍后再试。')
    busy = true
    retention?.cancel(model)
    const timeout = AbortSignal.timeout(300000)
    let signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout
    let grant, leave
    let instance, ok = false, total = 0, ready = false, yielding = false
    let interrupt
    const stopped = new Promise(resolve => { interrupt = resolve })
    const keepWarm = () => live && ready && !disposed && !grant?.signal.aborted && !timeout.aborted
    const abort = () => {
      interrupt()
      if (instance && !keepWarm()) close(instance)
    }
    try {
      signal.throwIfAborted()
      const config = await readSettings(store)
      if (!config || disposed) throw failure()
      const preset = config.voices.find(v => v.id === request.voice)
      if (!preview && !preset && request.voice?.startsWith('ref-') && references) {
        grant = await references.pinTurbo(request.voice, request.voiceVersion)
        signal = AbortSignal.any([signal, grant.signal])
      }
      const voice = preview || preset || grant?.voice
      if (!voice || disposed) throw failure()
      signal.throwIfAborted()
      if (store?.resources) {
        if (active?.key === modelKey(config) && (active.loaded || active.preparing)) {
          const current = active
          await store.resources.check('inference', signal)
          if (active !== current) throw failure()
        } else {
          leave = await store.resources.enter('v5turbo', signal, live ? 'realtime' : 'background')
        }
      }
      signal.throwIfAborted()
      if (disposed) throw failure()
      instance = acquire(config)
      signal.addEventListener('abort', abort, { once: true })
      if (instance.preparing) await Promise.race([instance.preparing, stopped])
      signal.throwIfAborted()
      if (active !== instance) throw failure()
      const job = {
        text: request.text, language: textLanguage(request.text, voice.language),
        prompt: voice.prompt, promptLang: voice.language, reference: voice.reference,
        device: config.device, playback: config.playback, speed: request.speed ?? 1, live,
      }
      instance.child.stdin.write(JSON.stringify(job) + '\n')
      const response = await Promise.race([read(instance), stopped])
      signal.throwIfAborted()
      handshake(instance, response)
      leave?.()
      leave = undefined
      ready = true
      let audible = false
      while (true) {
        // Exactly one read for every pull. If interrupted, the pending read
        // drains the old reply before the next job can receive any data.
        instance.child.stdin.write('{"op":"pull"}\n')
        const message = await Promise.race([read(instance), stopped])
        signal.throwIfAborted()
        if (message?.done === true) {
          if (!audible || total < 1920) throw failure('format')
          ok = true
          break
        }
        if (typeof message?.pcm !== 'string') throw failure('format')
        const bytes = Buffer.from(message.pcm, 'base64')
        total += bytes.length
        if (total > limit || !bytes.length || bytes.length % 2) throw failure('format')
        if (!audible) for (let i = 0; i < bytes.length; i += 2) {
          if (Math.abs(bytes.readInt16LE(i)) > 20) { audible = true; break }
        }
        yielding = true
        yield bytes
        signal.throwIfAborted()
        yielding = false
      }
    } catch (error) {
      if (request.signal?.aborted) request.signal.throwIfAborted()
      if (timeout.aborted) throw new Error('V5 Turbo 合成超时。')
      if (grant?.signal.aborted) throw new Error('参考音色已停用，合成已停止。')
      if (error?.code === 'system-memory' || Object.values(problems).includes(error?.message)) throw error
      throw failure()
    } finally {
      signal.removeEventListener('abort', abort)
      grant?.release()
      leave?.()
      busy = false
      if (!ok && instance && active === instance) {
        if (keepWarm() && (yielding || signal.aborted)) {
          instance.child.stdin.write('{"op":"cancel"}\n')
        } else close(instance)
      }
      onIdle()
    }
  }

  async function render(request, preview) {
    const chunks = []
    for await (const bytes of pcm(request, false, preview)) chunks.push(bytes)
    const data = Buffer.concat(chunks)
    return pcmToWav(new Int16Array(data.buffer, data.byteOffset, data.length / 2), rate)
  }

  async function status() {
    const config = await readSettings(store).catch(() => null)
    const voices = (config?.voices || []).map(({ id, name, language, profileId }) =>
      ({ id, name, language, description: label, ...(store.fixed && profileId && { profileId }) }))
    if (config && references) {
      for (const item of await enabledReferences(references, model)) {
        if (!voices.some(row => row.id === item.id)) voices.push({ ...item, description: '本机 V5 Turbo 参考音色' })
      }
    }
    return {
      mode: model, label, engine: model, configured: !!config, available: voices.length > 0 && !disposed,
      message: voices.length ? '' : missing, source: 'local', remote: false, version: 'V5 Turbo',
      maxTextLength: 1200, voices, models: [model], defaultModel: model, speeds: [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2],
      sampleRate: rate, render,
      stream: request => pcm(request, true),
      async synthesize(request) {
        const wav = await render(request)
        await fs.writeFile(request.outputPath, wav, { mode: 0o600, signal: request.signal })
        return { info: inspectWav(wav), bytes: wav.length }
      },
    }
  }
  return { status, state, prepare, release, preview: render, dispose() { disposed = true; admission?.abort(); close() } }
}
