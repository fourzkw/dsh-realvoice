/**
 * Local RVC adapter.
 *
 * The plugin never ships RVC, PyTorch or model weights. It starts the small
 * bridge in `tools/rvc/rvc_bridge.py` inside the RVC checkout selected by the
 * user and exchanges NDJSON over stdin/stdout. The bridge owns the RVC
 * processes; this module owns configuration, probing and cancellation.
 */
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readJsonFile, writeJsonAtomic } from './storage.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BRIDGE = path.resolve(HERE, '..', 'tools', 'rvc', 'rvc_bridge.py')
const CONFIG_FILE = 'rvc-engine.json'
const MODEL_DIR_FILE = 'rvc-model-dir.json'
const PROBE_TTL_MS = 20_000
const PROBE_TIMEOUT_MS = 20_000
const DEFAULT_TIMEOUT_MINUTES = 45
const MAX_TIMEOUT_MINUTES = 24 * 60
const MAX_STDERR = 8_000
const MAX_LINE = 1_000_000

export class RvcConfigError extends Error {
  constructor(message, code = 'rvc-invalid-config', status = 400) {
    super(message)
    this.name = 'RvcConfigError'
    this.code = code
    this.status = status
  }
}

export class RvcError extends Error {
  constructor(code, message, status = 502) {
    super(message)
    this.name = 'RvcError'
    this.code = code
    this.status = status
  }
}

export function createRvcEngine({ store, config = {} }) {
  const configFile = path.join(store.bootstrap, CONFIG_FILE)
  const modelDirFile = path.join(store.bootstrap, MODEL_DIR_FILE)
  const defaultModelDir = path.join(store.bootstrap, 'rvc-models')
  let cached
  let cachedAt = 0
  let cachedKey = ''
  let resolvedPython = ''
  let writes = Promise.resolve()

  async function status(force = false) {
    const loaded = await readEngineConfig(configFile, modelDirFile, config, defaultModelDir)
    const key = JSON.stringify([loaded.source, loaded.raw, loaded.modelRaw, defaultModelDir])
    if (!force && cached && cachedKey === key && Date.now() - cachedAt < PROBE_TTL_MS) return cached

    if (!loaded.normalized) {
      const result = {
        ...baseStatus(loaded, configFile, modelDirFile, defaultModelDir),
        values: null,
      }
      cached = result
      cachedAt = Date.now()
      cachedKey = key
      return result
    }

    const normalized = loaded.normalized
    await fs.mkdir(normalized.modelDir, { recursive: true }).catch(() => undefined)
    let probe
    let python = resolvedPython
    try {
      const attempt = await probeWithCandidates(normalized, 0)
      probe = attempt.result
      python = attempt.python
      resolvedPython = python
    } catch (error) {
      probe = { ok: false, message: messageOf(error) }
    }

    const capabilities = normalizeCapabilities(probe.capabilities)
    const available = probe.ok === true
    const models = await mergeModelLists(normalized.modelDir, probe.models)
    const result = {
      mode: 'command',
      configured: true,
      available,
      label: available ? '本地 RVC' : 'RVC 已配置但不可用',
      message: available ? '' : (probe.message || '无法启动 RVC 桥，请检查 RVC 根目录和 Python。'),
      hint: available ? '' : '请确认 RVC 目录、Python 环境和依赖已安装；模型资产缺失时对应能力会单独显示。',
      configFile,
      modelDirFile,
      source: loaded.source,
      values: editableValues(normalized, defaultModelDir),
      python: python || normalized.python || '',
      rvcRoot: normalized.rvcRoot,
      modelDir: normalized.modelDir,
      defaultModelDir,
      previousModelDir: normalized.previousModelDir || '',
      device: normalized.device,
      timeoutMinutes: normalized.timeoutMinutes,
      capabilities,
      assets: Array.isArray(probe.assets) ? probe.assets : [],
      missing: Array.isArray(probe.missing) ? probe.missing : [],
      trainingProfiles: Array.isArray(probe.trainingProfiles) ? probe.trainingProfiles : [],
      models,
      indices: Array.isArray(probe.indices) ? probe.indices : [],
      pythonVersion: cleanText(probe.pythonVersion, 40),
      torchVersion: cleanText(probe.torchVersion, 40),
      cudaAvailable: probe.cudaAvailable === true,
      deviceName: cleanText(probe.deviceName, 120),
      pymssAvailable: probe.pymssAvailable === true,
      probe: publicProbe(probe),
    }
    cached = result
    cachedAt = Date.now()
    cachedKey = key
    return result
  }

  function save(input) {
    const write = writes.then(async () => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new RvcConfigError('请提交有效的 RVC 配置。')
      }
      const loaded = await readEngineConfig(configFile, modelDirFile, config, defaultModelDir)
      if (loaded.source === 'inline') {
        throw new RvcConfigError('当前 RVC 由插件内联配置管理。', 'rvc-config-inline', 409)
      }
      if (input.reset === true) {
        if (!(await fs.stat(modelDirFile).catch(() => undefined))
          && loaded.normalized?.modelDir && loaded.normalized.modelDir !== defaultModelDir) {
          await writeJsonAtomic(modelDirFile, {
            modelDir: loaded.normalized.modelDir,
            previousModelDir: loaded.normalized.previousModelDir || '',
          }, { mode: 0o600 })
        }
        await fs.rm(configFile, { force: true })
        cached = undefined
        cachedAt = 0
        cachedKey = ''
        return status(true)
      }

      const previous = loaded.normalized
      const next = mergeConfig(previous, input, defaultModelDir)
      const payload = {
        rvcRoot: next.rvcRoot,
        python: next.python,
        device: next.device,
        timeoutMinutes: next.timeoutMinutes,
      }
      if (next.bridge) payload.bridge = next.bridge
      await writeJsonAtomic(configFile, payload, { mode: 0o600 })
      // Preserve a legacy modelDir from rvc-engine.json without making the
      // engine file the owner of that setting going forward.
      if (!(await fs.stat(modelDirFile).catch(() => undefined)) && next.modelDir !== defaultModelDir) {
        await writeJsonAtomic(modelDirFile, {
          modelDir: next.modelDir,
          previousModelDir: next.previousModelDir || '',
        }, { mode: 0o600 })
      }
      cached = undefined
      cachedAt = 0
      cachedKey = ''
      return status(true)
    })
    writes = write.catch(() => undefined)
    return write
  }

  function saveModelDir(input) {
    const write = writes.then(async () => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new RvcConfigError('请提交有效的 RVC 模型目录。')
      }
      const loaded = await readEngineConfig(configFile, modelDirFile, config, defaultModelDir)
      const currentDir = loaded.modelDir || loaded.normalized?.modelDir || defaultModelDir
      let nextDir = currentDir
      if (input.modelDir !== undefined) {
        if (typeof input.modelDir !== 'string') {
          throw new RvcConfigError('模型目录必须是绝对路径。')
        }
        const text = input.modelDir.trim()
        nextDir = text ? cleanPath(text) : defaultModelDir
        if (!nextDir) throw new RvcConfigError('模型目录必须是绝对路径。')
      }
      const previousDir = loaded.previousModelDir || loaded.normalized?.previousModelDir || ''
      let migration = null
      let migrationSource = ''
      if (input.migrate === true) {
        if (currentDir !== nextDir) migrationSource = currentDir
        else if (previousDir && previousDir !== nextDir) migrationSource = previousDir
      }
      if (migrationSource) {
        migration = await migrateModelDir(migrationSource, nextDir)
      }
      let previousModelDir
      if (currentDir !== nextDir) {
        previousModelDir = currentDir
      } else if (migrationSource === previousDir) {
        previousModelDir = migration?.complete ? '' : previousDir
      } else {
        previousModelDir = previousDir
      }
      await writeJsonAtomic(modelDirFile, {
        modelDir: nextDir,
        previousModelDir,
      }, { mode: 0o600 })
      cached = undefined
      cachedAt = 0
      cachedKey = ''
      const current = await status(true)
      return migration ? { ...current, migration } : current
    })
    writes = write.catch(() => undefined)
    return write
  }

  async function storage() {
    const loaded = await readEngineConfig(configFile, modelDirFile, config, defaultModelDir)
    const modelDir = loaded.modelDir || loaded.normalized?.modelDir || defaultModelDir
    const previous = loaded.previousModelDir || loaded.normalized?.previousModelDir || ''
    const roots = []
    const seen = new Set()
    for (const [key, label, dir] of [
      ['current', '当前模型目录', modelDir],
      ['default', '默认模型目录', defaultModelDir],
      ['previous', '上次模型目录', previous],
    ]) {
      if (!dir) continue
      const resolved = path.resolve(dir)
      if (seen.has(resolved)) continue
      seen.add(resolved)
      roots.push(await describeModelRoot(key, label, resolved))
    }
    return {
      modelDir,
      defaultModelDir,
      previousModelDir: previous,
      file: modelDirFile,
      engineFile: configFile,
      roots,
      legacy: roots.filter((item) => item.key !== 'current' && item.entries > 0),
    }
  }

  async function run(action, payload, options = {}) {
    const loaded = await readEngineConfig(configFile, modelDirFile, config, defaultModelDir)
    if (!loaded.normalized) {
      throw new RvcError('rvc-unavailable', '还没有配置 RVC，请先在「设置 → 翻唱」填写 RVC 根目录和 Python。', 409)
    }
    const normalized = loaded.normalized
    const timeoutMs = options.timeoutMs || normalized.timeoutMinutes * 60_000
    const python = await ensurePython(normalized)
    return runBridge(normalized, python, action, payload, {
      signal: options.signal,
      onProgress: options.onProgress,
      timeoutMs,
    })
  }

  async function inspect(modelPath, indexPath) {
    return run('inspect', { model: modelPath, index: indexPath || '' }, { timeoutMs: 60_000 })
  }

  async function models() {
    return (await status()).models || []
  }

  async function probeWithCandidates(normalized, maxAttempts = 1) {
    const candidates = pythonCandidates(normalized.python)
    let lastError
    const attempts = maxAttempts > 0 ? candidates.slice(0, maxAttempts) : candidates
    for (const candidate of attempts) {
      try {
        const result = await runBridge(normalized, candidate, 'probe', {}, {
          timeoutMs: PROBE_TIMEOUT_MS,
        })
        if (result?.ok === true) return { result, python: formatCandidate(candidate) }
        lastError = new RvcError('rvc-probe-failed', cleanText(result?.message, 500) || 'RVC 桥拒绝探测请求。')
      } catch (error) {
        lastError = error
      }
    }
    throw lastError || new Error('无法找到可用的 Python')
  }

  async function ensurePython(normalized) {
    if (resolvedPython) {
      const parsed = parseCommand(resolvedPython)
      if (parsed) return parsed
    }
    const current = await status(false)
    if (!current.available) throw new RvcError('rvc-unavailable', current.message || 'RVC 不可用。', 409)
    const parsed = parseCommand(resolvedPython)
    if (!parsed) throw new RvcError('rvc-python-missing', '找不到可用的 Python 解释器。', 503)
    return parsed
  }

  return { status, save, saveModelDir, storage, run, inspect, models, configFile, modelDirFile, defaultModelDir }
}

function baseStatus(loaded, configFile, modelDirFile, defaultModelDir) {
  const invalid = loaded.source === 'invalid'
  return {
    mode: 'none',
    configured: false,
    available: false,
    label: invalid ? 'RVC 配置无效' : '未配置 RVC',
    message: invalid ? '现有 rvc-engine.json 无法识别，请重新填写。' : '还没有配置 RVC。',
    hint: '在「设置 → 翻唱」填写 RVC 根目录和 Python；不需要把 RVC 或模型打包进插件。',
    configFile,
    modelDirFile,
    source: loaded.source,
    rvcRoot: '',
    modelDir: loaded.modelDir || defaultModelDir,
    defaultModelDir,
    previousModelDir: loaded.previousModelDir || '',
    device: 'auto',
    timeoutMinutes: DEFAULT_TIMEOUT_MINUTES,
    capabilities: normalizeCapabilities(),
    assets: [],
    missing: [],
    models: [],
    indices: [],
    pythonVersion: '',
    torchVersion: '',
    cudaAvailable: false,
    deviceName: '',
    pymssAvailable: false,
    probe: null,
  }
}

async function readEngineConfig(file, modelDirFile, config, defaultModelDir) {
  const modelRaw = await readJsonFile(modelDirFile)
  const modelState = normalizeModelDirConfig(modelRaw)
  const inline = normalizeConfig(config.rvc, defaultModelDir)
  if (inline) {
    const normalized = applyModelDir(inline, modelState, defaultModelDir)
    return {
      source: 'inline',
      normalized,
      raw: config.rvc,
      modelRaw,
      modelDir: normalized.modelDir,
      previousModelDir: normalized.previousModelDir,
    }
  }
  const raw = await readJsonFile(file)
  const normalizedBase = normalizeConfig(raw, defaultModelDir)
  const exists = raw !== undefined || await fs.stat(file).catch(() => undefined)
  if (normalizedBase) {
    const normalized = applyModelDir(normalizedBase, modelState, defaultModelDir)
    return {
      source: 'file',
      normalized,
      raw,
      modelRaw,
      modelDir: normalized.modelDir,
      previousModelDir: normalized.previousModelDir,
    }
  }
  return {
    source: exists ? 'invalid' : 'missing',
    normalized: null,
    raw,
    modelRaw,
    modelDir: modelState.modelDir || defaultModelDir,
    previousModelDir: modelState.previousModelDir || '',
  }
}

function normalizeModelDirConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { modelDir: '', previousModelDir: '' }
  }
  return {
    modelDir: cleanPath(raw.modelDir),
    previousModelDir: cleanPath(raw.previousModelDir),
  }
}

function applyModelDir(config, modelState, defaultModelDir) {
  return {
    ...config,
    modelDir: modelState.modelDir || config.modelDir || defaultModelDir,
    previousModelDir: modelState.previousModelDir || config.previousModelDir || '',
  }
}

function normalizeConfig(raw, defaultModelDir) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rvcRoot = cleanPath(raw.rvcRoot || raw.root)
  if (!rvcRoot) return null
  const modelDir = cleanPath(raw.modelDir) || defaultModelDir
  const python = cleanCommand(raw.python)
  let device
  try {
    device = cleanDevice(raw.device)
  } catch {
    return null
  }
  const timeoutMinutes = clampInt(raw.timeoutMinutes, 1, MAX_TIMEOUT_MINUTES, DEFAULT_TIMEOUT_MINUTES)
  return {
    rvcRoot,
    python,
    device,
    modelDir,
    bridge: cleanPath(raw.bridge),
    previousModelDir: cleanPath(raw.previousModelDir) || '',
    timeoutMinutes,
  }
}

function editableValues(config, defaultModelDir) {
  return {
    rvcRoot: config.rvcRoot,
    python: config.python,
    device: config.device,
    modelDir: config.modelDir === defaultModelDir ? '' : config.modelDir,
    defaultModelDir,
    timeoutMinutes: config.timeoutMinutes,
    previousModelDir: config.previousModelDir || '',
  }
}

function mergeConfig(previous, input, defaultModelDir) {
  const rvcRoot = input.rvcRoot === undefined ? previous?.rvcRoot : cleanPath(input.rvcRoot)
  if (!rvcRoot) throw new RvcConfigError('请填写 RVC 根目录的绝对路径。')
  const python = input.python === undefined ? (previous?.python || '') : cleanCommand(input.python)
  const device = input.device === undefined ? (previous?.device || 'auto') : cleanDevice(input.device)
  const timeoutMinutes = input.timeoutMinutes === undefined
    ? (previous?.timeoutMinutes || DEFAULT_TIMEOUT_MINUTES)
    : clampInt(input.timeoutMinutes, 1, MAX_TIMEOUT_MINUTES, DEFAULT_TIMEOUT_MINUTES)
  return {
    rvcRoot,
    python,
    device,
    modelDir: previous?.modelDir || defaultModelDir,
    bridge: previous?.bridge || '',
    previousModelDir: previous?.previousModelDir || '',
    timeoutMinutes,
  }
}

function cleanPath(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > 4096 || /[\u0000\r\n]/.test(text) || !path.isAbsolute(text)) return ''
  return path.resolve(text)
}

function cleanCommand(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > 4096 || /[\u0000\r\n]/.test(text)) return ''
  return text
}

function cleanDevice(value) {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : 'auto'
  if (!text || text === 'auto') return 'auto'
  if (text === 'cpu' || text === 'cuda' || text === 'dml' || text === 'directml') return text
  if (/^cuda:\d{1,2}$/.test(text)) return text
  throw new RvcConfigError('设备只支持 auto、cpu、cuda、cuda:0、dml。')
}

function clampInt(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, Math.round(number)))
}

function pythonCandidates(configured) {
  if (configured) {
    const parsed = parseCommand(configured)
    return parsed ? [parsed] : []
  }
  if (process.platform === 'win32') {
    return [
      { command: 'py', args: ['-3.12'] },
      { command: 'py', args: ['-3.11'] },
      { command: 'py', args: ['-3.10'] },
      { command: 'py', args: ['-3'] },
      { command: 'python', args: [] },
      { command: 'python3', args: [] },
    ]
  }
  return [
    { command: 'python3', args: [] },
    { command: 'python', args: [] },
  ]
}

function parseCommand(value) {
  const text = String(value || '').trim()
  if (!text) return null
  const parts = []
  let current = ''
  let quote = ''
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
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
        parts.push(current)
        current = ''
      }
      continue
    }
    current += char
  }
  if (quote || !current) return null
  parts.push(current)
  return { command: parts[0], args: parts.slice(1) }
}

function formatCandidate(candidate) {
  return [candidate.command, ...(candidate.args || [])]
    .map((part) => /\s/.test(String(part)) ? `"${String(part).replaceAll('"', '')}"` : String(part))
    .join(' ')
}

function bridgeArgs(normalized, python) {
  return [
    ...(python.args || []),
    normalized.bridge || BRIDGE,
    '--rvc-root', normalized.rvcRoot,
    '--device', normalized.device,
    '--model-dir', normalized.modelDir,
  ]
}

function runBridge(normalized, python, action, payload, options = {}) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(python.command, bridgeArgs(normalized, python), {
        cwd: normalized.rvcRoot,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUTF8: '1',
          PYTHONUNBUFFERED: '1',
        },
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      reject(new RvcError('rvc-spawn-failed', `无法启动 RVC 桥：${messageOf(error)}`, 503))
      return
    }

    let settled = false
    let stdout = ''
    let stderr = ''
    let final
    let stopReason = ''
    let timer

    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve(value)
    }
    const stop = (reason) => {
      if (settled || stopReason) return
      stopReason = reason
      killTree(child)
      setTimeout(() => {
        if (stopReason === 'timeout') finish(new RvcError('rvc-timeout', 'RVC 任务超时，已终止进程。', 504))
        else finish(new RvcError('rvc-cancelled', '已取消', 499))
      }, 1200)
    }
    const onAbort = () => stop('cancelled')
    if (options.signal) {
      if (options.signal.aborted) {
        stop('cancelled')
        return
      }
      options.signal.addEventListener('abort', onAbort, { once: true })
    }
    timer = setTimeout(() => stop('timeout'), options.timeoutMs || DEFAULT_TIMEOUT_MINUTES * 60_000)

    child.on('error', (error) => {
      finish(new RvcError('rvc-spawn-failed', `无法启动 RVC 桥：${messageOf(error)}`, 503))
    })
    child.stdin.on('error', (error) => {
      finish(new RvcError('rvc-stdin-failed', `无法向 RVC 桥写入请求：${messageOf(error)}`, 502))
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-MAX_STDERR)
    })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      if (stdout.length > MAX_LINE * 4) {
        stop('output-too-long')
        return
      }
      let index = stdout.indexOf('\n')
      while (index >= 0) {
        const line = stdout.slice(0, index).trim()
        stdout = stdout.slice(index + 1)
        if (line) handleLine(line)
        index = stdout.indexOf('\n')
      }
    })
    child.on('close', (code) => {
      if (settled) return
      if (stdout.trim()) handleLine(stdout.trim())
      if (settled) return
      if (stopReason) {
        finish(stopReason === 'timeout'
          ? new RvcError('rvc-timeout', 'RVC 任务超时，已终止进程。', 504)
          : new RvcError('rvc-cancelled', '已取消', 499))
        return
      }
      if (final?.ok === true) {
        finish(null, final)
        return
      }
      const message = cleanText(final?.message, 500) || cleanText(stderr.trim().split(/\r?\n/).slice(-3).join(' '), 500)
      finish(new RvcError('rvc-failed', message || `RVC 桥退出（code=${code}）`, 502))
    })

    function handleLine(line) {
      let message
      try {
        message = JSON.parse(line)
      } catch {
        return
      }
      if (!message || typeof message !== 'object') return
      if (message.ok === true) {
        final = message
        return
      }
      if (message.ok === false) {
        final = message
        return
      }
      if (message.event === 'progress' || message.phase) {
        options.onProgress?.({
          phase: cleanText(message.phase, 80) || 'working',
          progress: Number.isFinite(Number(message.progress)) ? Math.max(0, Math.min(1, Number(message.progress))) : undefined,
          message: cleanText(message.message, 300),
        })
      }
    }

    try {
      child.stdin.write(`${JSON.stringify({ action, ...(payload || {}) })}\n`)
      child.stdin.end()
    } catch (error) {
      finish(new RvcError('rvc-write-failed', messageOf(error), 502))
    }
  })
}

function killTree(child) {
  if (!child || child.killed) return
  try {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      })
      killer.on('error', () => {
        try { child.kill() } catch { /* ignore */ }
      })
    } else {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
  } catch {
    try { child.kill() } catch { /* ignore */ }
  }
}

async function mergeModelLists(modelDir, remote) {
  const byPath = new Map()
  for (const item of Array.isArray(remote) ? remote : []) {
    if (!item?.path) continue
    const resolved = path.resolve(String(item.path))
    byPath.set(resolved, {
      name: cleanText(item.name, 120) || path.basename(resolved, path.extname(resolved)),
      path: resolved,
      indexPath: cleanText(item.indexPath, 4096),
      sizeBytes: Number(item.sizeBytes) || 0,
      updatedAt: Number(item.updatedAt) || 0,
      source: item.source === 'plugin' ? 'plugin' : 'rvc',
    })
  }
  for (const item of await scanModels(modelDir)) {
    if (!byPath.has(item.path)) byPath.set(item.path, item)
  }
  return [...byPath.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 300)
}

async function scanModels(modelDir) {
  const result = []
  const stack = [{ dir: modelDir, depth: 0 }]
  while (stack.length > 0 && result.length < 300) {
    const { dir, depth } = stack.pop()
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 6) stack.push({ dir: full, depth: depth + 1 })
        continue
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.pth')) continue
      const stat = await fs.stat(full).catch(() => undefined)
      if (!stat) continue
      const stem = path.basename(entry.name, path.extname(entry.name))
      const indices = await fs.readdir(dir).catch(() => [])
      const indexName = indices.find((name) => name.toLowerCase().endsWith('.index') && (name.includes(stem) || name.startsWith(`${stem}_`)))
      result.push({
        name: stem,
        path: path.resolve(full),
        indexPath: indexName ? path.resolve(path.join(dir, indexName)) : '',
        sizeBytes: stat.size,
        updatedAt: stat.mtimeMs,
        source: 'plugin',
      })
      if (result.length >= 300) break
    }
  }
  return result
}

async function describeModelRoot(key, label, dir) {
  const stat = await fs.stat(dir).catch(() => undefined)
  if (!stat || !stat.isDirectory()) {
    return { key, label, path: dir, exists: false, entries: 0, bytes: 0 }
  }
  let entries = 0
  let bytes = 0
  const stack = [dir]
  while (stack.length > 0 && entries < 20_000) {
    const current = stack.pop()
    const items = await fs.readdir(current, { withFileTypes: true }).catch(() => [])
    for (const item of items) {
      if (entries >= 20_000) break
      entries += 1
      const full = path.join(current, item.name)
      if (item.isDirectory()) stack.push(full)
      else if (item.isFile()) {
        const info = await fs.stat(full).catch(() => undefined)
        if (info) bytes += info.size
      }
    }
  }
  return { key, label, path: dir, exists: true, entries, bytes, truncated: entries >= 20_000 }
}

async function migrateModelDir(from, to) {
  const source = path.resolve(from)
  const target = path.resolve(to)
  if (source === target) {
    return { from: source, to: target, complete: true, moved: [], skipped: [], failed: [], mapping: [] }
  }
  if (isInside(source, target) || isInside(target, source)) {
    throw new RvcConfigError('新旧模型目录不能互相包含。', 'rvc-model-dir-overlap', 400)
  }
  const sourceStat = await fs.stat(source).catch(() => undefined)
  if (!sourceStat?.isDirectory()) {
    await fs.mkdir(target, { recursive: true })
    return { from: source, to: target, complete: true, missing: true, moved: [], skipped: [], failed: [], mapping: [] }
  }
  await fs.mkdir(target, { recursive: true })
  const moved = []
  const skipped = []
  const failed = []
  const mapping = []
  await mergeDirectory(source, target, '', { moved, skipped, failed, mapping, source, target })
  const complete = skipped.length === 0 && failed.length === 0
  if (complete) await fs.rm(source, { recursive: true, force: true }).catch(() => undefined)
  return { from: source, to: target, complete, moved, skipped, failed, mapping }
}

async function mergeDirectory(source, target, prefix, state) {
  const entries = await fs.readdir(source, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    const from = path.join(source, entry.name)
    const to = path.join(target, entry.name)
    const existing = await fs.stat(to).catch(() => undefined)
    if (existing) {
      if (existing.isDirectory() && entry.isDirectory()) {
        await mergeDirectory(from, to, relative, state)
      } else {
        state.skipped.push(relative)
      }
      continue
    }
    try {
      await fs.rename(from, to)
      state.moved.push(relative)
      if (entry.isFile()) state.mapping.push({ from: path.resolve(from), to: path.resolve(to) })
    } catch {
      try {
        await fs.cp(from, to, { recursive: true, errorOnExist: true, force: false })
      } catch (error) {
        await fs.rm(to, { recursive: true, force: true }).catch(() => undefined)
        state.failed.push({ name: relative, message: messageOf(error) })
        continue
      }
      try {
        await fs.rm(from, { recursive: true, force: true })
        state.moved.push(relative)
        if (entry.isFile()) state.mapping.push({ from: path.resolve(from), to: path.resolve(to) })
      } catch (error) {
        state.failed.push({
          name: relative,
          message: `已复制到新目录，但未能删除源文件：${messageOf(error)}`,
        })
      }
    }
  }
}

function isInside(parent, child) {
  const relative = path.relative(parent, child)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function normalizeCapabilities(input) {
  const value = input && typeof input === 'object' ? input : {}
  return {
    separate: value.separate === true,
    dereverb: value.dereverb === true,
    convert: value.convert === true,
    train: value.train === true,
  }
}

function publicProbe(probe) {
  if (!probe || typeof probe !== 'object') return null
  return {
    pythonVersion: cleanText(probe.pythonVersion, 40),
    torchVersion: cleanText(probe.torchVersion, 40),
    cudaAvailable: probe.cudaAvailable === true,
    deviceName: cleanText(probe.deviceName, 120),
    pymssAvailable: probe.pymssAvailable === true,
  }
}

function cleanText(value, max) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

function messageOf(error) {
  return String(error?.message || error || '未知错误').slice(0, 800)
}

export const __testing = {
  BRIDGE,
  CONFIG_FILE,
  pythonCandidates,
  parseCommand,
  migrateModelDir,
}
