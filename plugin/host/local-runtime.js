// Trusted local configuration only. The caller cannot pick an executable,
// a reference file, the weights or an environment via a tool or an RPC.
import { mkdirSync, promises as fs } from 'node:fs'
import { homedir, totalmem } from 'node:os'
import path from 'node:path'
import { readJsonFile } from './storage.js'

// The memory reserve is the headroom admission keeps free for everything
// else on the machine. It is read even when realvoice.json holds no usable
// model runtime yet, so a low-memory device can admit small models without
// configuring a large one first.
export const memoryReserve = { min: 512, max: 65536, default: 4096 }

export function memoryReserveValue(value) {
  const number = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value
  return Number.isSafeInteger(number) && number >= memoryReserve.min && number <= memoryReserve.max ? number : null
}

async function configFile(store) {
  const home = path.join(homedir(), '.realvoice', 'runtime.json')
  if (!store?.bootstrap) return home
  const override = path.join(store.bootstrap, 'realvoice.json')
  if (store.useGlobalModels === false) return override
  return fs.stat(override).then(() => override, () => home)
}

// The environment variable overrides the preferred config file for one
// process, including when realvoice.json keeps a different model setup.
// Keep the reserve stable as jobs come and go. Use the lower capacity when
// the OS reports a container limit. Round to 256 MiB for predictable settings.
export function automaticReserve(totalMiB, limitMiB = 0) {
  const capacity = limitMiB > 0 ? Math.min(totalMiB, limitMiB) : totalMiB
  if (!Number.isFinite(capacity) || capacity <= 0) return memoryReserve.default
  return Math.max(768, Math.min(memoryReserve.default, Math.round(capacity / 2048) * 256))
}

export async function memoryReserveFor(store, capacityMiB) {
  const fromEnv = memoryReserveValue(process.env.REALVOICE_MEMORY_RESERVE_MIB)
  if (fromEnv != null) return fromEnv
  const config = await readJsonFile(await configFile(store))
  if (config && Object.hasOwn(config, 'memoryReserveMiB') && config.memoryReserveMiB !== 'auto') {
    return memoryReserveValue(config.memoryReserveMiB) ?? memoryReserve.default
  }
  return capacityMiB === undefined
    ? automaticReserve(totalmem() / 2 ** 20, (process.constrainedMemory?.() || 0) / 2 ** 20)
    : automaticReserve(capacityMiB)
}

export async function localAsr(store, id) {
  if (!store?.bootstrap || !['paraformer', 'nano'].includes(id)) return null
  const runtime = await runtimeFor(store)
  const config = runtime?.config.asr?.[id]
  if (config == null) return null
  const python = runtime.locate(config.python)
  const root = runtime.locate(config.directory)
  const { device } = config
  const parts = id === 'paraformer' ? ['vad', 'punc', id] : ['vad', id]
  if (!python || !root || !['cpu', 'cuda', 'auto'].includes(device)
    || !(await Promise.all([python, ...parts.map(part => path.join(root, 'models', part, 'model.pt'))].map(isFile))).every(Boolean)) {
    return { id, broken: true }
  }
  return { id, python, root, device, cudaReserveMiB: runtime.config.cudaReserveMiB,
    memoryReserveMiB: await memoryReserveFor(store) }
}

export async function runtimeFor(store) {
  const local = await loadRuntime(await configFile(store))
  // A worker can be started by an Agent with a temporary HOME. Use only the
  // selected account file, and re-read it for every grant check.
  const link = local?.config.userTts
  if (!link || Object.hasOwn(local.config, 'tts') || !Array.isArray(link.voices) ||
      typeof link.file !== 'string' || !path.isAbsolute(link.file) ||
      !path.normalize(link.file).endsWith(path.sep + path.join('.realvoice', 'runtime.json'))) return local
  const shared = await loadRuntime(link.file)
  const tts = shared?.config.tts
  if (!Array.isArray(tts?.voices) || path.relative(local.root, shared.root)) return local
  const voices = tts.voices.filter(row => row && (row.authorized === undefined || row.authorized === true) && link.voices.includes(row.id))
  return runtimeFromConfig({ ...local.config, tts: { ...tts, voices } })
}

// An explicit section (even null) wins. Independent analysis models can
// live next to an existing ASR/TTS installation without rewriting its root.
export async function analysisRuntime(store, section) {
  const runtime = await runtimeFor(store)
  if (runtime && Object.hasOwn(runtime.config, section)) return runtime
  if (store.useGlobalModels === false) return null
  if (!runtime && await fs.stat(path.join(store.bootstrap, 'realvoice.json')).catch(() => null)) return null
  return loadRuntime(path.join(homedir(), '.realvoice', 'analysis-v1', 'runtime.json'))
}

// Use the existing config in place. Never create a new file that would hide
// a legacy models section and its relative paths.
export async function modelConfigFile(store) {
  const file = path.join(store.bootstrap, 'models-v1.json')
  if (await fs.stat(file).catch(() => null)) return file
  const legacy = await configFile(store)
  return (await readJsonFile(legacy))?.models ? legacy : file
}

export async function extensionRuntime(store) {
  if (!store?.bootstrap) return null
  return loadRuntime(await modelConfigFile(store))
}

async function loadRuntime(file) {
  return runtimeFromConfig(await readJsonFile(file))
}

export function runtimeFromConfig(config) {
  if (!config || config.version !== 1 || typeof config.root !== 'string' || !path.isAbsolute(config.root)) return null
  const root = path.normalize(config.root)
  return {
    config, root,
    locate(relative) {
      if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || relative.includes('\0')) return null
      const absolute = path.resolve(root, relative)
      const delta = path.relative(root, absolute)
      return delta && !delta.startsWith('..') && !path.isAbsolute(delta) ? absolute : null
    },
  }
}

export async function isFile(file) {
  return Boolean(file && await fs.stat(file).then(s => s.isFile() && s.size > 0, () => false))
}

// Python may be allowed to write its model cache but not the user's
// library. Let the worker produce files in an isolated, per-request folder.
// The host alone writes into the library, even across drives.
export async function modelOutputs(root, targets, signal, run, maxBytes = 2 ** 32 - 1) {
  signal?.throwIfAborted()
  const dir = await fs.mkdtemp(path.join(localEnv(root).TEMP, 'render-'))
  const files = targets.map((target, i) => target && path.join(dir, i + '.wav'))
  const copied = []
  try {
    await run(...files)
    for (const [i, source] of files.entries()) {
      if (!source) continue
      signal?.throwIfAborted()
      const stat = await fs.lstat(source)
      if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > maxBytes) throw Error('Invalid model output')
      await fs.copyFile(source, targets[i], fs.constants.COPYFILE_EXCL)
      copied.push(targets[i])
    }
    signal?.throwIfAborted()
  } catch (error) {
    // Even a late cancellation or failed second stem must leave no partial pair.
    await Promise.allSettled(copied.map(file => fs.unlink(file)))
    throw error
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 4 })
  }
}

// Python's isolated mode also skips site packages installed by the user.
// Keep the parent Harness process's credentials out of child environments.
export function localEnv(root, cudaReserveMiB) {
  const cache = path.join(root, 'cache')
  const temp = path.join(cache, 'tmp')
  mkdirSync(temp, { recursive: true })
  const allow = /^(path|systemroot|windir|lang|localappdata|appdata|userprofile|home|ld_library_path|cuda_path|cuda_visible_devices|comspec|pathext|systemdrive|programfiles|programdata)$/i
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => allow.test(name))),
    TMPDIR: temp, TEMP: temp, TMP: temp,
    ...(cudaReserveMiB == null ? {} : { REALVOICE_CUDA_RESERVE_MIB: String(cudaReserveMiB) }),
    NLTK_DATA: path.join(root, 'nltk_data'), HF_HOME: path.join(cache, 'huggingface'),
    MODELSCOPE_CACHE: path.join(cache, 'modelscope'), TORCH_HOME: path.join(cache, 'torch'),
    XDG_CACHE_HOME: cache, CUDA_CACHE_PATH: path.join(cache, 'cuda'),
    TORCHINDUCTOR_CACHE_DIR: path.join(cache, 'torchinductor'), TRITON_CACHE_DIR: path.join(cache, 'triton'),
    HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_IMPLICIT_TOKEN: '1', HF_HUB_DISABLE_TELEMETRY: '1',
    TRANSFORMERS_OFFLINE: '1', GRADIO_ANALYTICS_ENABLED: 'False',
  }
}
