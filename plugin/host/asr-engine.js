/**
 * FunASR engine adapter.
 *
 * The bundled SenseVoice provider stays the default. This module adds the two
 * higher-accuracy local engines evaluated for this project:
 *
 *   paraformer  SeACo-Paraformer-large + fsmn-vad + ct-punc
 *   nano        Fun-ASR-Nano-2512
 *
 * Both run inside a local Python process that the user configures in
 * `asr-engine.json` at the bootstrap root (same pattern as `tts-engine.json`):
 * either one-shot command mode or a long-lived HTTP bridge. Model weights and
 * interpreter paths live in that file, never in this bundle.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { temporaryRoot } from './storage.js'
import { startModel } from './model-resources.js'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MODEL_CACHES,
  MODEL_DIR_ENV,
  MODEL_DIR_FILE,
  describeCacheRoot,
  ensureModelDir,
  moveCacheRoot,
  normalizeModelDir,
  resolveCacheRoots,
  sameCacheRoot,
} from './model-dir.js'

import { FUNASR_ENGINES as ASR_ENGINES, engineFeatures, recognitionCatalog } from './engine-registry.js'
import { localAsr } from './local-runtime.js'
import { sherpaAsr } from './model-catalog.js'
import { discoverModels, resolveModel } from './model-files.js'
import { createAsrWorkers } from './managed-asr.js'
import { localAsrStatus, localRecognizer } from './local-asr.js'
export { ASR_ENGINES }

const CONFIG_FILE = 'asr-engine.json'
const PROBE_TTL_MS = 20_000
const PROBE_TIMEOUT_MS = 20_000
const DEFAULT_TIMEOUT_MS = 45 * 60 * 1000
const MAX_SEGMENTS = 20_000
const MAX_SEGMENT_TEXT = 4_000
const MAX_STDOUT_LINE = 512 * 1024
const MAX_STDERR = 8_000
const BUNDLED_CLI = fileURLToPath(new URL('../tools/asr/funasr_cli.py', import.meta.url))

// Check the final endpoints as well as the base. Configured bridge paths
// are appended verbatim, so they must not change the origin.
export function localAsrHttp(value) {
  if (!value?.baseUrl) return false
  try {
    const base = new URL(value.baseUrl)
    return ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)
      && [value.healthPath, value.transcribePath].every(suffix =>
        !suffix || new URL(value.baseUrl + suffix).origin === base.origin)
  } catch { return false }
}

const MODEL_DIR_ERRORS = {
  'path-too-long': '模型目录路径过长',
  'path-not-absolute': '模型目录需要填写绝对路径，例如 D:\\models',
  'not-a-directory': '模型目录已存在，但不是文件夹',
  'cannot-create': '无法创建模型目录，请检查权限',
  'not-writable': '模型目录不可写，请换一个位置',
  overlap: '新的模型目录不能位于旧目录内部，反之亦然',
}

export class AsrError extends Error {
  constructor(code, message, status = 502) {
    super(message)
    this.name = 'AsrError'
    this.code = code
    this.status = status
  }
}

export function createAsrEngine({ store, config = {}, profile } = {}) {
  const workers = createAsrWorkers(undefined, store?.resources)
  const configFile = path.join(store?.bootstrap || process.cwd(), CONFIG_FILE)
  const modelDirFile = path.join(store?.bootstrap || process.cwd(), MODEL_DIR_FILE)
  let cached = { key: '', at: 0, value: null }
  let probing = null

  // The model directory lives in its own file so it can be set before any
  // engine bridge is configured, and so a hand-written asr-engine.json keeps
  // working unchanged.
  const loadModelDir = async () => {
    const raw = await readJsonFile(modelDirFile)
    if (raw === undefined) return { modelDir: '', previous: '', source: 'missing' }
    const check = normalizeModelDir(raw && typeof raw === 'object' ? raw.modelDir : raw)
    const previous = normalizeModelDir(raw && typeof raw === 'object' ? raw.previous : '')
    if (!check.ok || !previous.ok) return { modelDir: '', previous: '', source: 'invalid' }
    return { modelDir: check.value, previous: previous.value, source: 'file' }
  }

  const resetProbe = () => {
    cached = { key: '', at: 0, value: null }
    probing = null
  }

  const loadConfig = async () => {
    const inline = normalizeConfig(config.asr)
    if (inline.ok) return { config: inline.value, source: 'inline' }
    const raw = await readJsonFile(configFile)
    if (raw === undefined) return { config: null, source: 'missing' }
    const fileConfig = normalizeConfig(raw)
    if (!fileConfig.ok) return { config: null, source: 'invalid', error: fileConfig.error }
    return { config: fileConfig.value, source: 'file' }
  }

  // The panel edits this config in place, so the status also carries the
  // redacted values (never the token itself) the form needs to prefill.
  const decorate = (value, loaded, modelDir) => ({
    ...value,
    source: loaded.source,
    configFile: loaded.source === 'file' ? configFile : null,
    values: loaded.config ? publicValues(loaded.config) : null,
    bundledCli: BUNDLED_CLI,
    modelDir: modelDir?.modelDir || null,
    modelDirFile,
    modelDirSource: modelDir?.source || 'missing',
  })

  const externalStatus = async (force = false, signal = undefined, check = true, localOnly = false) => {
    const loaded = await loadConfig()
    const modelDir = await loadModelDir()
    if (!loaded.config || (localOnly && loaded.config.mode === 'http' && !localAsrHttp(loaded.config))) {
      return decorate(baseStatus(loaded, loaded.config), loaded, modelDir)
    }
    const key = JSON.stringify(loaded.config)
    if (!force && cached.value && cached.key === key && Date.now() - cached.at < PROBE_TTL_MS) {
      return decorate(cached.value, loaded, modelDir)
    }
    if (!check) {
      const status = baseStatus(loaded, loaded.config)
      status.message = '已配置，选择引擎时检查。'
      status.hint = null
      status.engines = status.engines.map(row => ({ ...row, configured: true, unchecked: true, reason: status.message }))
      return decorate(status, loaded, modelDir)
    }
    if (probing && !force) return probing
    const job = (async () => {
      const value = await probe(loaded.config, signal, modelDir.modelDir)
      cached = { key, at: Date.now(), value }
      return decorate(value, loaded, modelDir)
    })()
    probing = job
    try {
      return await job
    } finally {
      probing = null
    }
  }

  const canWarmupLocally = async id => {
    if (sherpaAsr.includes(id)) return Boolean(store.managed && (await resolveModel(store, id)).available)
    if (!ASR_ENGINES.some(row => row.id === id)) return false
    const record = await localAsr(store, id)
    return record ? !record.broken : localAsrHttp((await loadConfig()).config)
  }
  const managed = () => Promise.all(ASR_ENGINES.map(row => localAsr(store, row.id)))
  async function catalog() {
    const { config: value } = await loadConfig()
    const records = await managed()
    const remote = value?.mode === 'http' && !localAsrHttp(value)
    const base = recognitionCatalog({ configured: !!value, remote }).map(row => {
      const current = records.find(item => item?.id === row.id)
      return current ? { ...row, ...engineFeatures('asr', row.id), configured: true, remote: false, managed: true } : row
    })
    return base.concat(await store.registry?.catalog('asr') || [])
  }

  async function status(force = false, signal, options) {
    const result = await funasrStatus(force, signal, options)
    if (!store.managed || options?.localOnly) return result
    const extra = await discoverModels(store, sherpaAsr)
    const custom = store.registry ? await store.registry.describe(await store.registry.list('asr')) : []
    return { ...result, engines: [...result.engines, ...extra, ...custom.map(row => ({ ...row, loaded: store.managed.phase(row.id) === 'ready' }))] }
  }

  async function funasrStatus(force, signal, { probe = true, selected, localOnly } = {}) {
    const records = await managed()
    const check = probe && (!selected || (ASR_ENGINES.some(row => row.id === selected) && !records.some(row => row?.id === selected)))
    if (!records.some(Boolean)) return externalStatus(force, signal, check, localOnly)
    const original = records.every(Boolean) ? baseStatus({ source: 'missing' }, null) : await externalStatus(force, signal, check, localOnly)
    const engines = ASR_ENGINES.map((row, index) => {
      const entry = records[index]
      if (!entry) return original.engines[index]
      return { ...row, managed: true, available: !entry.broken, loaded: workers.loaded(row.id),
        device: workers.device(row.id) || entry.device, reason: entry.broken ? '本机模型配置不完整，请在模型管理复制配置提示词。' : null }
    })
    const available = engines.some(row => row.available)
    const external = original.configured && records.some(item => !item)
    return { ...original, mode: external ? original.mode : 'managed', configured: true, available,
      engine: 'FunASR', engines, message: available ? null : '本机模型配置不完整，请在模型管理复制配置提示词。', hint: null }
  }

  async function managedEntry(id) {
    if (!ASR_ENGINES.some(row => row.id === id)) return null
    const entry = await localAsr(store, id)
    if (entry?.broken) throw new AsrError('asr-setup', '本机模型配置不完整，请在模型管理复制配置提示词。', 409)
    return entry
  }

  const warmup = async (engine, { localOnly = false, managedOnly = false, signal } = {}) => {
    if (sherpaAsr.includes(engine) && store.managed) return store.managed.prepare(engine, signal)
    if (!ASR_ENGINES.some(row => row.id === engine)) throw new AsrError('bad-engine', '此引擎不支持预热。', 400)
    const entry = await managedEntry(engine)
    if (entry) return workers.run(entry, { signal })
    if (managedOnly) throw new AsrError('asr-unconfigured', '未配置指定的托管识别模型。', 409)
    const loaded = await loadConfig()
    if (!loaded.config) throw new AsrError('asr-unconfigured', '尚未配置 ASR 引擎', 503)
    const configValue = loaded.config
    if (localOnly && !localAsrHttp(configValue)) {
      throw new AsrError('local-only', '启动预热仅支持本机常驻识别服务。', 409)
    }
    const modelDir = (await loadModelDir()).modelDir
    if (configValue.mode === 'http') {
      signal?.throwIfAborted()
      const result = await postJson(configValue, '/warmup', { engine, modelDir: modelDir || undefined }, signal, localOnly)
      if (result?.ok === false) throw new AsrError('asr-warmup-failed', '识别引擎预热失败。')
      resetProbe()
      return result
    }
    return { ok: true, skipped: true }
  }

  const transcribe = async (request) => {
    if (request.engine?.startsWith('user-')) {
      const row = await store.registry?.get(request.engine, 'asr')
      if (row?.runtime !== 'command') throw new AsrError('bad-engine', '所选命令转写模型不可用。', 409)
      const config = normalizeConfig({ ...row, mode: 'command' }).value
      config.args = row.args
      const result = await startModel(store, 'command', request.signal, () => transcribeCommand(config, request, store),
        request.realtime ? 'realtime' : 'transcription')
      return normalizeResult(result, request.engine)
    }
    const entry = await managedEntry(request.engine)
    if (entry) {
      if (!request.audioPath || !fs.existsSync(request.audioPath)) throw new AsrError('asr-audio-missing', '找不到待转写的音频文件', 400)
      return normalizeResult(await workers.run(entry, request), request.engine)
    }
    const loaded = await loadConfig()
    if (!loaded.config) {
      throw new AsrError(
        'asr-unconfigured',
        loaded.error || '请先在「模型管理 → 语音识别」配置识别模型。',
        503,
      )
    }
    const configValue = loaded.config
    if (request.localOnly && configValue.mode === 'http' && !localAsrHttp(configValue)) {
      throw new AsrError('local-only', '请配置本机识别服务。', 409)
    }
    const engine = ASR_ENGINES.some((item) => item.id === request.engine) ? request.engine : null
    if (!engine) throw new AsrError('asr-bad-engine', `不支持的转写引擎：${request.engine}`, 400)
    if (!request.audioPath || !fs.existsSync(request.audioPath)) {
      throw new AsrError('asr-audio-missing', '找不到待转写的音频文件', 400)
    }
    const modelDir = (await loadModelDir()).modelDir
    const payload =
      configValue.mode === 'http'
        ? await transcribeHttp(configValue, { ...request, engine, modelDir })
        : await startModel(store, 'command', request.signal, () =>
          transcribeCommand(configValue, { ...request, engine, modelDir }, store),
        request.realtime ? 'realtime' : 'transcription')
    return normalizeResult(payload, engine)
  }

  // Persist a panel edit into `asr-engine.json`. Inline `config.asr` always
  // wins over the file, so saving while source === 'inline' writes the file but
  // the running configuration stays the inline one (the panel says so).
  const save = async (input = {}) => {
    const patch = input && typeof input === 'object' ? input : {}
    if (patch.reset === true) {
      await fs.promises.rm(configFile, { force: true })
      resetProbe()
      return status(true)
    }
    const loaded = await loadConfig()
    const merged = mergeConfig(loaded.config, patch)
    const normalized = normalizeConfig(merged)
    if (!normalized.ok) {
      throw new AsrError('asr-invalid-config', CONFIG_ERRORS[normalized.error] || '配置无效', 400)
    }
    await fs.promises.mkdir(path.dirname(configFile), { recursive: true })
    const payload = toFileConfig(normalized.value)
    await fs.promises.writeFile(configFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    resetProbe()
    return status(true)
  }

  // ---- Model directory ----------------------------------------------------

  const modelStorage = async () => {
    const dir = await loadModelDir()
    const roots = resolveCacheRoots(dir.modelDir)
    const described = await Promise.all(MODEL_CACHES.map((item) => describeCacheRoot(item.key, roots[item.key])))
    // Places that may still hold models: the user cache when a custom
    // directory is active, plus the directory that was replaced last time.
    const candidates = []
    if (dir.modelDir) candidates.push({ origin: '', originLabel: '默认缓存目录' })
    if (dir.previous && dir.previous !== dir.modelDir) {
      candidates.push({ origin: dir.previous, originLabel: '上次使用的目录' })
    }
    const legacy = []
    for (const candidate of candidates) {
      const candidateRoots = resolveCacheRoots(candidate.origin)
      const items = await Promise.all(
        MODEL_CACHES.map((item) => describeCacheRoot(item.key, candidateRoots[item.key])),
      )
      for (const item of items) {
        if (item.exists && await sameCacheRoot(item.path, roots[item.key]).catch(() => false)) continue
        legacy.push({ ...item, origin: candidate.origin, originLabel: candidate.originLabel })
      }
    }
    const sum = (items) => items.reduce((total, item) => total + (Number(item.bytes) || 0), 0)
    return {
      ok: true,
      modelDir: dir.modelDir || null,
      previous: dir.previous || null,
      source: dir.source,
      file: modelDirFile,
      roots: described,
      legacy,
      bytes: sum(described),
      legacyBytes: sum(legacy),
      canMigrate: legacy.some((item) => item.exists && item.entries > 0),
    }
  }

  const writeModelDir = async (modelDir, previous = '') => {
    if (!modelDir) {
      await fs.promises.rm(modelDirFile, { force: true })
    } else {
      await fs.promises.mkdir(path.dirname(modelDirFile), { recursive: true })
      const payload = { modelDir }
      if (previous && previous !== modelDir) payload.previous = previous
      await fs.promises.writeFile(modelDirFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    }
    resetProbe()
  }

  const resolveTarget = async (value) => {
    const check = normalizeModelDir(value)
    if (!check.ok) {
      throw new AsrError('asr-invalid-model-dir', MODEL_DIR_ERRORS[check.error] || '模型目录无效', 400)
    }
    if (check.value) {
      const usable = await ensureModelDir(check.value)
      if (!usable.ok) {
        throw new AsrError('asr-invalid-model-dir', MODEL_DIR_ERRORS[usable.error] || '模型目录无效', 400)
      }
    }
    return check.value
  }

  /** Point the bridge caches at `modelDir` (empty string restores the default). */
  const saveModelDir = async (value) => {
    const before = await loadModelDir()
    const target = await resolveTarget(value)
    // Remember where the models are right now so the panel can offer to move
    // them after the directory changed.
    await writeModelDir(target, before.modelDir)
    return modelStorage()
  }

  /**
   * Move already downloaded models from the current location to `modelDir`
   * and remember the new location. Entries that already exist at the
   * destination are kept, so a repeated migration is safe.
   */
  const migrateModels = async (input = {}) => {
    const before = await loadModelDir()
    const target = await resolveTarget(input.modelDir === undefined ? before.modelDir : input.modelDir)
    let source = before.modelDir !== target ? before.modelDir : before.previous
    if (input.from !== undefined) {
      const check = normalizeModelDir(input.from)
      if (!check.ok) {
        throw new AsrError('asr-invalid-model-dir', MODEL_DIR_ERRORS[check.error] || '模型目录无效', 400)
      }
      source = check.value
    }
    const from = resolveCacheRoots(source)
    const to = resolveCacheRoots(target)
    const moved = []
    for (const item of MODEL_CACHES) {
      const result = await moveCacheRoot(item.key, from[item.key], to[item.key])
      if (result.error === 'overlap') {
        throw new AsrError('asr-invalid-model-dir', MODEL_DIR_ERRORS.overlap, 400)
      }
      moved.push(result)
    }
    const incomplete = moved.some((item) => item.failed.length > 0)
    await writeModelDir(target, incomplete ? source : '')
    const storage = await modelStorage()
    return { ...storage, moved, from: source || null, to: target || null, complete: !incomplete }
  }

  return { status, catalog, warmup, canWarmupLocally, isManaged: async id => Boolean(await managedEntry(id)), release: workers.release, phase: workers.phase, loaded: workers.loaded,
    managedRecognizer: (id, signal, realtime) => store.managed.recognizer(id, signal, realtime),
    custom: id => store.registry?.get(id, 'asr'),
    localStatus: () => localAsrStatus(profile), localRecognizer: (signal, row) => localRecognizer(profile, signal, row),
    dispose: workers.dispose, transcribe, save, configFile, modelStorage, saveModelDir, migrateModels, modelDirFile }
}

// ---------------------------------------------------------------------------
// Config

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    if (error && error.code === 'ENOENT') return undefined
    return undefined
  }
}

function normalizeConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'invalid' }
  }
  const mode = typeof input.mode === 'string' ? input.mode.trim().toLowerCase() : ''
  if (mode === 'command' || (!mode && typeof input.command === 'string' && input.command.trim())) {
    const command = String(input.command || '').trim()
    if (!command) return { ok: false, error: 'missing-command' }
    const args =
      Array.isArray(input.args) && input.args.length > 0
        ? input.args.map((item) => String(item))
        : [BUNDLED_CLI]
    return {
      ok: true,
      value: {
        mode: 'command',
        command,
        args: args.slice(0, 40),
        cwd: typeof input.cwd === 'string' && input.cwd.trim() ? path.resolve(input.cwd.trim()) : undefined,
        env: sanitizeEnv(input.env),
        device: typeof input.device === 'string' ? input.device.trim() : '',
        timeoutMs: clampInt(input.timeoutMs, DEFAULT_TIMEOUT_MS, 60_000, 90 * 60 * 1000),
      },
    }
  }
  if (mode === 'http' || (!mode && typeof input.baseUrl === 'string' && input.baseUrl.trim())) {
    const raw = String(input.baseUrl || '').trim()
    let url
    try {
      url = new URL(raw)
    } catch {
      return { ok: false, error: 'bad-url' }
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, error: 'bad-url' }
    return {
      ok: true,
      value: {
        mode: 'http',
        baseUrl: raw.replace(/\/+$/, ''),
        token: typeof input.token === 'string' ? input.token : '',
        healthPath: typeof input.healthPath === 'string' && input.healthPath.trim() ? input.healthPath.trim() : '/health',
        transcribePath:
          typeof input.transcribePath === 'string' && input.transcribePath.trim()
            ? input.transcribePath.trim()
            : '/transcribe',
        device: typeof input.device === 'string' ? input.device.trim() : '',
        timeoutMs: clampInt(input.timeoutMs, DEFAULT_TIMEOUT_MS, 60_000, 90 * 60 * 1000),
        skipProbe: input.skipProbe === true,
      },
    }
  }
  return { ok: false, error: 'unknown-mode' }
}

function sanitizeEnv(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const result = {}
  for (const [key, item] of Object.entries(value).slice(0, 30)) {
    if (typeof key !== 'string' || typeof item !== 'string' || item.length > 4_000) continue
    result[key] = item
  }
  return Object.keys(result).length > 0 ? result : undefined
}

// ---------------------------------------------------------------------------
// Panel editing helpers

const CONFIG_ERRORS = {
  invalid: '配置必须是对象',
  'missing-command': 'command 模式需要填写 Python 解释器或可执行文件路径',
  'bad-url': 'baseUrl 不是有效的 http(s) 地址',
  'unknown-mode': '需要选择 http 或 command 模式',
}

function splitArgs(text) {
  const raw = String(text || '')
  const result = []
  let current = ''
  let quote = ''
  for (const char of raw) {
    if (quote) {
      if (char === quote) quote = ''
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (/\s/.test(char)) {
      if (current) {
        result.push(current)
        current = ''
      }
      continue
    }
    current += char
  }
  if (current) result.push(current)
  return result
}

function joinArgs(args) {
  return (Array.isArray(args) ? args : [])
    .map((item) => {
      const text = String(item)
      return /\s/.test(text) ? `"${text}"` : text
    })
    .join(' ')
}

function publicValues(config) {
  if (!config) return null
  const common = {
    device: config.device || '',
    timeoutMinutes: Math.round((config.timeoutMs || DEFAULT_TIMEOUT_MS) / 60_000),
  }
  if (config.mode === 'http') {
    return {
      mode: 'http',
      ...common,
      baseUrl: config.baseUrl,
      tokenSet: Boolean(config.token),
      healthPath: config.healthPath || '/health',
      transcribePath: config.transcribePath || '/transcribe',
      skipProbe: Boolean(config.skipProbe),
    }
  }
  const args = Array.isArray(config.args) ? config.args : []
  const isBundled = args.length === 1 && args[0] === BUNDLED_CLI
  return {
    mode: 'command',
    ...common,
    command: config.command,
    argsText: isBundled ? '' : joinArgs(args),
    cwd: config.cwd || '',
  }
}

function mergeConfig(previous, patch) {
  const mode = typeof patch.mode === 'string' && patch.mode.trim()
    ? patch.mode.trim().toLowerCase()
    : previous?.mode
  const base = {
    mode,
    device: patch.device === undefined ? previous?.device : String(patch.device || '').trim(),
    timeoutMs:
      patch.timeoutMinutes === undefined || patch.timeoutMinutes === null || patch.timeoutMinutes === ''
        ? previous?.timeoutMs
        : clampInt(Number(patch.timeoutMinutes) * 60_000, DEFAULT_TIMEOUT_MS, 60_000, 90 * 60 * 1000),
  }
  if (mode === 'command') {
    return {
      ...base,
      command: patch.command === undefined ? previous?.command : String(patch.command || '').trim(),
      args: patch.argsText === undefined ? previous?.args : splitArgs(patch.argsText),
      cwd: patch.cwd === undefined ? previous?.cwd : String(patch.cwd || '').trim(),
      env: previous?.env,
    }
  }
  const token =
    patch.token === undefined || patch.token === null ? previous?.token : String(patch.token)
  return {
    ...base,
    baseUrl: patch.baseUrl === undefined ? previous?.baseUrl : String(patch.baseUrl || '').trim(),
    token: token || '',
    healthPath: previous?.healthPath,
    transcribePath: previous?.transcribePath,
    skipProbe: patch.skipProbe === undefined ? previous?.skipProbe : patch.skipProbe === true,
  }
}

function toFileConfig(config) {
  const payload = { mode: config.mode }
  if (config.device) payload.device = config.device
  if (config.timeoutMs && config.timeoutMs !== DEFAULT_TIMEOUT_MS) payload.timeoutMs = config.timeoutMs
  if (config.mode === 'http') {
    payload.baseUrl = config.baseUrl
    if (config.token) payload.token = config.token
    if (config.healthPath && config.healthPath !== '/health') payload.healthPath = config.healthPath
    if (config.transcribePath && config.transcribePath !== '/transcribe') payload.transcribePath = config.transcribePath
    if (config.skipProbe) payload.skipProbe = true
    return payload
  }
  payload.command = config.command
  const args = Array.isArray(config.args) ? config.args : []
  if (!(args.length === 1 && args[0] === BUNDLED_CLI)) payload.args = args
  if (config.cwd) payload.cwd = config.cwd
  if (config.env) payload.env = config.env
  return payload
}

// ---------------------------------------------------------------------------
// Status shape

function baseStatus(loaded, config) {
  const configured = Boolean(config)
  return {
    mode: configured ? config.mode : null,
    configured,
    available: false,
    configFile: undefined,
    engine: 'funasr',
    version: null,
    message: loaded.source === 'invalid' ? 'asr-engine.json 格式无法识别' : '尚未配置外部 ASR 引擎',
    hint:
      loaded.source === 'invalid'
        ? '检查 asr-engine.json 的 mode / command / baseUrl。'
        : '在「模型管理 → 语音识别」配置所选识别模型。',
    device: config?.device || null,
    deviceName: null,
    cuda: null,
    funasr: null,
    engines: ASR_ENGINES.map((engine) => ({
      ...engine,
      available: false,
      reason: configured ? '已接入的引擎未就绪' : '尚未配置此识别模型',
      loaded: false,
    })),
  }
}

async function probe(config, signal, modelDir = '') {
  try {
    const info = config.mode === 'http'
      ? await probeHttp(config, signal)
      : await probeCommand(config, signal, modelDir)
    const available = info.ok !== false
    const engines = ASR_ENGINES.map((engine) => {
      const remote = (info.engines || []).find((item) => item.id === engine.id)
      return {
        ...engine,
        available: available && remote ? remote.available !== false : available,
        reason: available ? (remote?.reason || null) : info.error || info.message || '引擎桥不可用',
        loaded: Boolean(remote?.loaded),
      }
    })
    return {
      mode: config.mode,
      configured: true,
      available,
      configFile: undefined,
      engine: info.engine || 'funasr',
      version: info.version || info.bridge || info.funasr || null,
      message: available ? null : info.error || info.message || '引擎桥不可用',
      hint: available ? null : '确认 Python 环境已安装 funasr，或确认 asr_server.py 正在运行。',
      device: info.device || config.device || null,
      deviceName: info.deviceName || null,
      cuda: typeof info.cuda === 'boolean' ? info.cuda : null,
      funasr: info.funasr || null,
      bridgeModelDir: info.modelDir || null,
      eager: info.eager === true,
      engines,
    }
  } catch (error) {
    const message = messageOf(error)
    return {
      ...baseStatus({ source: 'file' }, config),
      message,
      hint: config.mode === 'http' ? '确认 asr_server.py 已启动且端口一致。' : '确认 command 指向可用的 Python 解释器。',
      engines: ASR_ENGINES.map((engine) => ({
        ...engine,
        available: false,
        reason: message,
        loaded: false,
      })),
    }
  }
}

async function probeCommand(config, signal, modelDir = '') {
  const result = await runCommand(
    config,
    { action: 'probe', modelDir: modelDir || undefined },
    { signal, timeoutMs: PROBE_TIMEOUT_MS, probe: true },
  )
  return result.probe || {}
}

async function probeHttp(config, signal) {
  if (config.skipProbe) return { ok: true, engines: ASR_ENGINES.map((item) => ({ id: item.id })), message: null }
  const response = await fetchWithTimeout(config.baseUrl + config.healthPath, {
    headers: authHeaders(config),
    redirect: localAsrHttp(config) ? 'error' : 'follow',
    signal,
    timeoutMs: PROBE_TIMEOUT_MS,
  })
  if (!response.ok) throw new AsrError('asr-probe-failed', `引擎桥返回 ${response.status}`, response.status)
  const body = await response.json()
  return { ...body, ok: body.ok !== false }
}

// ---------------------------------------------------------------------------
// Command mode

function runCommand(config, request, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(config.command, config.args, {
      cwd: config.cwd,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        ...(config.env || {}),
        // The bridge reads this before it imports FunASR, so the very first
        // model download already lands in the configured directory.
        ...(request.modelDir ? { [MODEL_DIR_ENV]: request.modelDir } : {}),
      },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const stdoutLines = []
    let buffer = ''
    let stderr = ''
    let settled = false
    let timer = null

    const finish = (error, value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (error) reject(error)
      else resolve(value)
    }

    const stop = (reason) => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      finish(new AsrError('asr-cancelled', reason || '已取消', 499))
    }

    if (options.signal) {
      if (options.signal.aborted) return stop('已取消')
      options.signal.addEventListener('abort', () => stop('已取消'), { once: true })
    }
    timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      finish(new AsrError('asr-timeout', '转写超时，已终止引擎进程', 504))
    }, options.timeoutMs || config.timeoutMs)

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      buffer += chunk
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line) handleLine(line)
        index = buffer.indexOf('\n')
      }
      if (buffer.length > MAX_STDOUT_LINE) stop('引擎输出过长')
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-MAX_STDERR)
    })

    const handleLine = (line) => {
      let message
      try {
        message = JSON.parse(line)
      } catch {
        return
      }
      if (message.ok === false) {
        finish(new AsrError(message.code || 'asr-failed', String(message.message || '引擎执行失败'), 502))
        return
      }
      if (message.ok === true) {
        if (options.probe) {
          finish(null, { probe: message })
          return
        }
        const payload = message.output ? readJsonFile(message.output) : message
        if (!payload) {
          finish(new AsrError('asr-result-missing', '引擎没有写出结果文件', 502))
          return
        }
        finish(null, { ...payload, summary: message })
        return
      }
      if (message.phase && typeof options.onProgress === 'function') {
        options.onProgress(message.phase, typeof message.progress === 'number' ? message.progress : undefined)
      }
      stdoutLines.push(message)
    }

    child.on('error', (error) => {
      finish(new AsrError('asr-spawn-failed', `无法启动引擎进程：${error.message}`, 503))
    })
    child.on('close', (code) => {
      if (settled) return
      if (buffer.trim()) handleLine(buffer.trim())
      if (settled) return
      const tail = stderr.trim().split('\n').slice(-3).join(' ')
      finish(new AsrError('asr-exit', `引擎进程退出（code=${code}）${tail ? `：${tail}` : ''}`, 502))
    })

    try {
      child.stdin.write(JSON.stringify(request) + '\n')
      child.stdin.end()
    } catch (error) {
      finish(new AsrError('asr-write-failed', messageOf(error), 502))
    }
  })
}

async function transcribeCommand(config, request, store) {
  // Windows consoles mangle CJK on stdout, so the CLI writes the transcript to
  // a UTF-8 file and only prints progress plus the file path.
  const outputPath = request.outputPath || path.join(await temporaryRoot(store), `dsh-aw-asr-${randomUUID()}.json`)
  try {
    return await runCommand(
      config,
      {
        action: 'transcribe',
        audio: request.audioPath,
        engine: request.engine,
        language: request.language || 'auto',
        device: config.device || request.device || undefined,
        modelDir: request.modelDir || undefined,
        output: outputPath,
      },
      { signal: request.signal, timeoutMs: config.timeoutMs, onProgress: request.onProgress },
    )
  } finally {
    if (!request.outputPath) await fs.promises.rm(outputPath, { force: true }).catch(() => undefined)
  }
}

// ---------------------------------------------------------------------------
// HTTP mode

async function transcribeHttp(config, request) {
  const controller = new AbortController()
  const onAbort = () => controller.abort(new Error('cancelled'))
  if (request.signal) {
    if (request.signal.aborted) throw new AsrError('asr-cancelled', '已取消', 499)
    request.signal.addEventListener('abort', onAbort, { once: true })
  }
  const timer = setTimeout(() => controller.abort(new Error('timeout')), config.timeoutMs)
  try {
    const response = await fetch(config.baseUrl + config.transcribePath, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', ...authHeaders(config) },
      body: JSON.stringify({
        audio: request.audioPath,
        engine: request.engine,
        language: request.language || 'auto',
        device: config.device || request.device || undefined,
        modelDir: request.modelDir || undefined,
      }),
      signal: controller.signal,
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new AsrError('asr-http-failed', `引擎桥返回 ${response.status}${detail ? `：${detail.slice(0, 300)}` : ''}`, 502)
    }
    let result = null
    for await (const line of iterateLines(response.body)) {
      if (!line.trim()) continue
      let message
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      if (message.ok === true) {
        result = message
        continue
      }
      if (message.ok === false) {
        throw new AsrError(message.code || 'asr-failed', String(message.message || '引擎执行失败'), 502)
      }
      if (message.phase && typeof request.onProgress === 'function') {
        request.onProgress(message.phase, typeof message.progress === 'number' ? message.progress : undefined)
      }
    }
    if (!result) throw new AsrError('asr-result-missing', '引擎桥没有返回结果', 502)
    return result
  } finally {
    clearTimeout(timer)
    if (request.signal) request.signal.removeEventListener('abort', onAbort)
  }
}

async function* iterateLines(stream) {
  if (!stream) return
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true })
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      yield buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      index = buffer.indexOf('\n')
    }
  }
  if (buffer) yield buffer
}

async function postJson(config, endpoint, body, signal, localOnly) {
  const response = await fetchWithTimeout(config.baseUrl + endpoint, {
    method: 'POST',
    redirect: localOnly ? 'error' : 'follow',
    headers: { 'content-type': 'application/json', ...authHeaders(config) },
    body: JSON.stringify(body || {}),
    signal,
    timeoutMs: 10 * 60 * 1000,
  })
  if (!response.ok) throw new AsrError('asr-http-failed', `引擎桥返回 ${response.status}`, response.status)
  return response.json()
}

function authHeaders(config) {
  return config.token ? { authorization: `Bearer ${config.token}` } : {}
}

async function fetchWithTimeout(url, options) {
  const { timeoutMs = PROBE_TIMEOUT_MS, signal, ...rest } = options
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs)
  const onAbort = () => controller.abort(new Error('cancelled'))
  if (signal) signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await fetch(url, { ...rest, signal: controller.signal })
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onAbort)
  }
}

// ---------------------------------------------------------------------------
// Result normalization

function normalizeResult(payload, engine) {
  const segments = []
  const durationMs = Number(payload?.audioSeconds || 0) * 1000
  for (const item of Array.isArray(payload?.segments) ? payload.segments : []) {
    const text = String(item?.text || '').trim().slice(0, MAX_SEGMENT_TEXT)
    const startMs = Math.max(0, Math.round(Number(item?.startMs) || 0))
    const endMs = Math.round(Number(item?.endMs) || 0)
    if (!text || endMs <= startMs + 80) continue
    segments.push({
      startMs,
      endMs: durationMs > 0 ? Math.min(endMs, Math.round(durationMs)) : endMs,
      text,
    })
    if (segments.length >= MAX_SEGMENTS) break
  }
  if (segments.length === 0) {
    throw new AsrError('asr-empty', '引擎没有识别出任何语音段落，请确认音频不是静音', 422)
  }
  return {
    engine,
    model: payload?.model || ASR_ENGINES.find((item) => item.id === engine)?.name,
    device: payload?.device || null,
    deviceName: payload?.deviceName || null,
    text: String(payload?.text || ''),
    audioSeconds: Number(payload?.audioSeconds) || null,
    inferenceSeconds: Number(payload?.inferenceSeconds) || null,
    segments,
  }
}

// ---------------------------------------------------------------------------
// Helpers

function clampInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

function messageOf(error) {
  if (!error) return '未知错误'
  if (error.name === 'AbortError') return '已取消'
  return error.message || String(error)
}

export function describeAsrStatus(status) {
  if (!status || !status.configured) return '未配置外部转写引擎'
  if (!status.available) return status.message || '外部转写引擎不可用'
  return [status.engine, status.deviceName].filter(Boolean).join(' · ')
}

export const __testing = {
  normalizeConfig,
  normalizeResult,
  mergeConfig,
  toFileConfig,
  splitArgs,
  publicValues,
  ASR_ENGINES,
  bundledCli: BUNDLED_CLI,
}
