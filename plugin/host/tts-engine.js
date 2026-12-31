/**
 * Local text-to-speech adapter.
 *
 * Two modes are supported:
 *
 * - `command`: spawn a local bridge process. One JSON request line goes to
 *   stdin; the bridge replies with optional progress lines and one final JSON
 *   line on stdout. WAV output goes to the path named in the request.
 * - `http`: POST an OpenAI-compatible `/v1/audio/speech` request to a local
 *   or remote server and store the returned WAV bytes.
 *
 * Configuration is read from the plugin config (`tts`) first and then from
 * `<bootstrap>/tts-engine.json`. Without either, the adapter reports an
 * unconfigured state and the panel keeps synthesis disabled.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { startModel } from './model-resources.js'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { readJsonFile, writeJsonAtomic } from './storage.js'
import { inspectWav } from './speech.js'
export { createTurboEngine } from './v5turbo.js'

const PROBE_TTL_MS = 20_000
const PROBE_TIMEOUT_MS = 8_000
const MAX_WAV_BYTES = 60 * 1024 * 1024
const MAX_TEXT_DEFAULT = 5_000
const MAX_MODEL_LENGTH = 160
const DEFAULT_SPEEDS = [0.85, 1, 1.15]
// A saved local selection must not authorize sending future replies to a
// replacement HTTP service. Bind remote choices without storing the URL.
const endpointId = config => config.remote ? createHash('sha256').update(config.apiBaseUrl).digest('hex') : ''
const MAX_STDERR = 8_000

const DEFAULT_HINT = '在「模型管理 → 语音合成 → 接入合成引擎」填写服务地址或本地命令。'

export class TtsConfigError extends Error {
  constructor(message, code = 'tts-invalid-config', status = 400) {
    super(message)
    this.name = 'TtsConfigError'
    this.code = code
    this.status = status
  }
}

export function createTtsEngine({ store, config = {} }) {
  const configFile = path.join(store.bootstrap, 'tts-engine.json')
  let cached
  let cachedAt = 0
  let cachedKey = ''
  let configWrites = Promise.resolve()

  function displayName(raw, normalized, detected) {
    return cleanText(raw.label, 40) || detected?.engine || normalized.model || detected?.defaultModel
      || normalized.models[0] || detected?.models?.[0] || normalized.label
  }

  async function describe() {
    const { source, raw, normalized } = await readEngineConfig(configFile, config)
    if (!normalized) return null
    const known = cachedKey === JSON.stringify([source, raw]) ? cached : null
    return { name: known?.label || displayName(raw, normalized), remote: !!normalized.remote,
      endpointId: endpointId(normalized), mode: normalized.mode, speed: normalized.speeds?.some(speed => speed !== 1) }
  }


  async function status(force = false) {
    const { source, normalized, raw } = await readEngineConfig(configFile, config)
    const key = JSON.stringify([source, raw])
    if (!force && cached && cachedKey === key && Date.now() - cachedAt < PROBE_TTL_MS) return cached

    const base = { configFile, source, values: normalized ? editableValues(normalized, raw) : null }
    let result
    if (!normalized) {
      const invalid = source === 'invalid'
      result = {
        ...base,
        mode: 'none',
        configured: false,
        available: false,
        label: invalid ? '引擎配置无效' : '未配置合成引擎',
        message: invalid ? '现有配置无法读取，请在设置中重新填写。' : '还没有配置文本合成引擎。',
        hint: DEFAULT_HINT,
        maxTextLength: MAX_TEXT_DEFAULT,
        speeds: DEFAULT_SPEEDS,
        models: [],
        defaultModel: '',
        voices: [],
      }
    } else {
      const probe = normalized.mode === 'http'
        ? await probeHttp(normalized)
        : await probeCommand(normalized)
      const models = mergeModels(normalized.models, probe.models)
      const defaultModel = normalized.model || probe.defaultModel || models[0] || (normalized.mode === 'http' ? 'tts-1' : '')
      result = {
        ...base,
        mode: normalized.mode,
        configured: true,
        available: probe.available,
        label: displayName(raw, normalized, probe),
        message: probe.message || '',
        hint: probe.available ? '' : DEFAULT_HINT,
        engine: probe.engine,
        version: probe.version,
        voices: probe.voices,
        speeds: normalized.speeds,
        maxTextLength: normalized.maxTextLength,
        defaultModel,
        models: mergeModels(defaultModel, models),
        remote: normalized.remote === true,
        endpointId: endpointId(normalized),
        // Capture the engine used to validate a task, including its model and credentials.
        synthesize: request => normalized.mode === 'command'
          ? startModel(store, 'command', request.signal, () => synthesizeWithConfig(normalized, defaultModel, request),
            request.realtime ? 'realtime' : 'transcription')
          : synthesizeWithConfig(normalized, defaultModel, request),
      }
    }

    cached = result
    cachedAt = Date.now()
    cachedKey = key
    return result
  }

  function save(input) {
    const write = configWrites.then(async () => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new TtsConfigError('请提交有效的引擎配置。')
      }
      const loaded = await readEngineConfig(configFile, config)
      if (loaded.source === 'inline') {
        throw new TtsConfigError('当前引擎由插件内联配置管理。', 'tts-config-inline', 409)
      }
      if (input.reset === true) {
        await fs.rm(configFile, { force: true })
      } else {
        await writeJsonAtomic(configFile, applyConfigEdits(loaded, input), { mode: 0o600 })
      }
      return status(true)
    })
    configWrites = write.catch(() => {})
    return write
  }

  async function synthesize(request) {
    const current = await status()
    if (!current.synthesize) throw new Error('文本合成引擎尚未配置')
    return current.synthesize(request)
  }

  return { status, describe, save, synthesize }
}

async function readEngineConfig(file, config) {
  const inline = normalizeConfig(config.tts)
  if (inline) return { source: 'inline', normalized: inline, raw: config.tts }
  const raw = await readJsonFile(file)
  const normalized = normalizeConfig(raw)
  if (normalized) return { source: 'file', normalized, raw }
  const invalidInline = config.tts && typeof config.tts === 'object' && !Array.isArray(config.tts) && Object.keys(config.tts).length > 0
  const exists = raw !== undefined || await fs.stat(file).catch(() => undefined)
  return { source: exists || invalidInline ? 'invalid' : 'missing', normalized: null, raw }
}

function editableValues(config, raw) {
  const common = {
    mode: config.mode,
    label: cleanText(raw.label, 40),
    model: config.model,
    models: config.models,
    voiceIds: config.voices.map((voice) => voice.id),
  }
  if (config.mode === 'command') return { ...common, command: config.command, args: config.args }
  return {
    ...common, baseUrl: config.baseUrl, apiKeySet: Boolean(config.apiKey),
    healthPath: config.healthPath, skipProbe: config.skipProbe,
  }
}

function applyConfigEdits(loaded, input) {
  const mode = input.mode ?? loaded.normalized?.mode
  if (mode !== 'http' && mode !== 'command') throw new TtsConfigError('请选择引擎接入方式。')
  const previous = loaded.normalized?.mode === mode ? loaded.raw : {}
  const next = { ...previous, mode }
  if (input.label !== undefined) next.label = configText(input.label, '引擎名称', 40)
  if (input.model !== undefined) next.model = configText(input.model, '默认模型', MAX_MODEL_LENGTH)
  if (input.models !== undefined) {
    next.models = mergeModels(configList(input.models, '模型列表', 40).map((id) => configText(id, '模型 ID', MAX_MODEL_LENGTH)))
  }
  if (input.voiceIds !== undefined) {
    const ids = configList(input.voiceIds, '预置音色', 60).map((id) => configText(id, '音色 ID', 100))
    if (ids.some((id) => !id || /[\\/\s]/.test(id))) throw new TtsConfigError('音色 ID 不能包含空格或斜杠。')
    const existing = Array.isArray(previous.voices) ? previous.voices : []
    next.voices = [...new Set(ids)].map((id) => existing.find((voice) => cleanText(voice?.id, 100) === id) || { id })
  }

  if (mode === 'command') {
    if (input.command !== undefined) next.command = configText(input.command, '命令路径', 4096)
    if (!next.command) throw new TtsConfigError('请填写本地可执行文件或命令。')
    if (input.args !== undefined) next.args = configList(input.args, '命令参数', 40)
    return next
  }

  const base = parseBaseUrl(input.baseUrl ?? next.baseUrl)
  if (!base) throw new TtsConfigError('请填写有效的 HTTP 或 HTTPS 服务地址。')
  next.baseUrl = base.toString().replace(/\/+$/, '')
  if (input.apiKey !== undefined) {
    const apiKey = configText(input.apiKey, 'API Key', 500)
    if (apiKey) next.apiKey = apiKey
    else delete next.apiKey
  } else if (next.baseUrl !== loaded.normalized?.baseUrl) {
    delete next.apiKey
  }
  if (input.healthPath !== undefined) next.healthPath = configText(input.healthPath, '检测路径', 1024)
  if (input.skipProbe !== undefined) next.skipProbe = input.skipProbe === true
  return next
}

function configText(value, label, limit) {
  if (typeof value !== 'string' || value.trim().length > limit || /[\r\n\u0000]/.test(value)) {
    throw new TtsConfigError(`${label}格式无效或过长。`)
  }
  return value.trim()
}

function configList(value, label, limit) {
  if (!Array.isArray(value) || value.length > limit || value.some((item) => typeof item !== 'string' || item.includes('\u0000'))) {
    throw new TtsConfigError(`${label}应为字符串列表，最多 ${limit} 项。`)
  }
  return value
}

function parseBaseUrl(value) {
  if (typeof value !== 'string') return null
  try {
    const base = new URL(value.trim())
    if (base.protocol !== 'http:' && base.protocol !== 'https:') return null
    if (base.username || base.password || /[?#]/.test(base.href)) return null
    return base
  } catch {
    return null
  }
}

function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const mode = raw.mode === 'command' || raw.mode === 'http'
    ? raw.mode
    : raw.command ? 'command' : raw.baseUrl ? 'http' : 'none'
  const voices = normalizeVoices(raw.voices)
  const speeds = normalizeSpeeds(raw.speeds)
  const maxTextLength = clampInt(raw.maxTextLength, 100, MAX_TEXT_DEFAULT, MAX_TEXT_DEFAULT)
  const label = cleanText(raw.label, 40)
  const models = mergeModels(raw.models)
  const model = cleanModel(raw.model)

  if (mode === 'command') {
    const command = typeof raw.command === 'string' ? raw.command.trim() : ''
    if (!command) return null
    const args = Array.isArray(raw.args) ? raw.args.filter((item) => typeof item === 'string').slice(0, 40) : []
    const cwd = typeof raw.cwd === 'string' && raw.cwd.trim() ? path.resolve(raw.cwd) : undefined
    const env = raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env)
      ? Object.fromEntries(Object.entries(raw.env).filter(([, value]) => typeof value === 'string').slice(0, 30))
      : undefined
    return {
      mode, label: label || '本地命令行引擎', command, args, cwd, env, voices, speeds,
      maxTextLength, model, models,
    }
  }

  if (mode === 'http') {
    const base = parseBaseUrl(raw.baseUrl)
    if (!base) return null
    const baseUrl = base.toString().replace(/\/+$/, '')
    const apiBaseUrl = baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl}/v1`
    const healthPath = typeof raw.healthPath === 'string' ? raw.healthPath.trim().replace(/^\/+/, '') : ''
    return {
      mode,
      label: label || 'OpenAI 兼容语音服务',
      baseUrl,
      apiBaseUrl,
      apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.slice(0, 500) : '',
      model,
      models,
      healthPath: healthPath ? `/${healthPath}` : '',
      skipProbe: raw.skipProbe === true,
      remote: !isLoopback(base.hostname),
      voices,
      speeds,
      maxTextLength,
    }
  }

  return null
}

async function synthesizeWithConfig(config, defaultModel, { text, voice, voiceVersion, model, speed, outputPath, signal, onProgress }) {
  const value = String(text ?? '').trim()
  if (!value) throw new Error('合成文本为空')
  if (value.length > config.maxTextLength) throw new Error(`文本超过 ${config.maxTextLength} 字`)
  const voiceId = String(voice ?? '').trim()
  if (!voiceId) throw new Error('请选择音色')
  if (voiceId.length > 100) throw new Error('音色 ID 无效')
  const request = {
    text: value, voice: voiceId, model: cleanModel(model) || defaultModel || undefined,
    speed: clampNumber(speed, 0.5, 2, 1), outputPath, signal, onProgress,
  }
  if (config.mode === 'http') return synthesizeHttp(config, request)
  return synthesizeCommand(config, { ...request, voiceVersion: voiceVersion || undefined })
}

async function probeCommand(config) {
  try {
    const result = await runCommand(config, { action: 'probe' }, { timeoutMs: PROBE_TIMEOUT_MS })
    if (result?.ok === false) {
      return { available: false, message: cleanText(result.message || result.error, 300) || '引擎拒绝了探测请求。', voices: config.voices }
    }
    if (!result || (result.ok !== true && !Array.isArray(result.voices) && !result.engine)) {
      throw new Error('引擎没有返回可识别的探测结果')
    }
    return {
      available: true,
      message: '',
      engine: cleanText(result?.engine, 60) || undefined,
      version: cleanText(result?.version, 60) || undefined,
      voices: normalizeVoices(result?.voices).length > 0 ? normalizeVoices(result.voices) : config.voices,
      models: normalizeModels(result?.models),
      defaultModel: cleanModel(result?.defaultModel || result?.model),
    }
  } catch (error) {
    return { available: false, message: messageOf(error), voices: config.voices }
  }
}

async function probeHttp(config) {
  if (config.skipProbe) {
    return { available: true, message: '', voices: config.voices, models: config.models }
  }
  if (typeof fetch !== 'function') {
    return { available: false, message: '当前 Host 不支持 HTTP 引擎', voices: config.voices }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
  try {
    const url = config.healthPath ? `${config.baseUrl}${config.healthPath}` : `${config.apiBaseUrl}/models`
    const response = await fetch(url, {
      headers: authHeaders(config),
      redirect: config.remote ? 'follow' : 'error',
      signal: controller.signal,
    })
    if (!response.ok) {
      return { available: false, message: `语音服务返回 HTTP ${response.status}。`, voices: config.voices }
    }
    let models = []
    try {
      const body = await response.json()
      models = normalizeModels(
        Array.isArray(body?.data)
          ? body.data.map((item) => item?.id)
          : [],
      )
    } catch {
      // A health endpoint may return plain text; reachability is enough.
    }
    return { available: true, message: '', voices: config.voices, models }
  } catch (error) {
    const message = error?.name === 'AbortError' ? '连接语音服务超时。' : '无法连接语音服务，请检查服务地址和运行状态。'
    return { available: false, message, voices: config.voices }
  } finally {
    clearTimeout(timer)
  }
}

async function synthesizeCommand(config, request) {
  const timeoutMs = Math.min(10 * 60_000, 60_000 + request.text.length * 80)
  const result = await runCommand(config, {
    action: 'synthesize',
    text: request.text,
    voice: request.voice,
    voiceVersion: request.voiceVersion,
    model: request.model,
    speed: request.speed,
    format: 'wav',
    output: request.outputPath,
  }, {
    timeoutMs,
    signal: request.signal,
    onProgress: request.onProgress,
  })
  const stat = await fs.stat(request.outputPath).catch(() => undefined)
  if (!stat?.isFile()) throw new Error('引擎没有生成音频文件')
  if (stat.size > MAX_WAV_BYTES) throw new Error('合成音频超过 60 MiB')
  const buffer = await fs.readFile(request.outputPath)
  validateWav(buffer)
  return {
    bytes: buffer.length,
    info: inspectWav(buffer),
    engine: cleanText(result?.engine, 60) || undefined,
    version: cleanText(result?.version, 60) || undefined,
  }
}

async function synthesizeHttp(config, request) {
  if (typeof fetch !== 'function') throw new Error('当前 Host 不支持 HTTP 引擎')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.min(10 * 60_000, 60_000 + request.text.length * 80))
  const onAbort = () => controller.abort()
  if (request.signal?.aborted) controller.abort()
  else request.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    request.onProgress?.(0.15, 'synthesizing')
    const response = await fetch(`${config.apiBaseUrl}/audio/speech`, {
      method: 'POST', redirect: 'error',
      headers: { ...authHeaders(config), 'content-type': 'application/json' },
      body: JSON.stringify({
        model: request.model,
        input: request.text,
        voice: request.voice,
        speed: request.speed,
        response_format: 'wav',
      }),
      signal: controller.signal,
    })
    if (!response.ok) {
      if (!config.remote) {
        await response.body?.cancel()
        throw new Error('本机合成服务返回 HTTP ' + response.status + '，请检查接口、模型和音色。')
      }
      const detail = (await response.text().catch(() => '')).slice(0, 300)
      throw new Error(`合成服务返回 HTTP ${response.status}${detail ? `：${detail}` : ''}`)
    }
    const buffer = await readResponseCapped(response, MAX_WAV_BYTES)
    validateWav(buffer)
    request.onProgress?.(0.9, 'saving')
    await fs.mkdir(path.dirname(request.outputPath), { recursive: true })
    await fs.writeFile(request.outputPath, buffer)
    request.onProgress?.(1, 'done')
    return { bytes: buffer.length, info: inspectWav(buffer), engine: config.label }
  } finally {
    clearTimeout(timer)
    request.signal?.removeEventListener('abort', onAbort)
  }
}

function runCommand(config, request, options = {}) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(config.command, config.args || [], {
        cwd: config.cwd,
        env: { ...process.env, ...(config.env || {}) },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      reject(error)
      return
    }

    let settled = false
    let stdoutBuffer = ''
    let stderr = ''
    let last
    let stopError

    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      fn(value)
    }
    const fail = (error) => finish(reject, error)
    // Let the child exit (and release the output file) before the service
    // cleans up, but do not hang forever if it ignores the kill signal.
    const stop = (error) => {
      if (settled || stopError) return
      stopError = error
      try { child.kill() } catch { /* already gone */ }
      setTimeout(() => fail(error), 1500)
    }
    const onAbort = () => {
      const error = new Error('合成已取消')
      error.name = 'AbortError'
      stop(error)
    }
    const timer = setTimeout(() => stop(new Error('合成引擎超时')), options.timeoutMs || 60_000)

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort()
        return
      }
      options.signal.addEventListener('abort', onAbort, { once: true })
    }

    child.on('error', (error) => fail(error))
    child.stdin.on('error', (error) => fail(error))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk
      if (stdoutBuffer.length > 1_000_000) {
        stop(new Error('合成引擎输出过长'))
        return
      }
      let index = stdoutBuffer.indexOf('\n')
      while (index >= 0) {
        const line = stdoutBuffer.slice(0, index).trim()
        stdoutBuffer = stdoutBuffer.slice(index + 1)
        if (line) {
          const message = parseJsonLine(line)
          if (message) {
            last = message
            if (message.phase || message.progress !== undefined) {
              options.onProgress?.(clampNumber(message.progress, 0, 1, 0), message.phase)
            }
          }
        }
        index = stdoutBuffer.indexOf('\n')
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-MAX_STDERR)
    })
    child.on('close', (code) => {
      if (settled) return
      if (stopError) {
        fail(stopError)
        return
      }
      const tail = stdoutBuffer.trim()
      if (tail) {
        const message = parseJsonLine(tail)
        if (message) last = message
      }
      if (last?.ok === false) {
        fail(new Error(cleanText(last.message || last.error, 500) || '合成引擎执行失败'))
        return
      }
      if (code !== 0) {
        fail(new Error(stderr.trim() || `合成引擎退出码 ${code}`))
        return
      }
      finish(resolve, last)
    })

    try {
      child.stdin.write(`${JSON.stringify(request)}\n`)
      child.stdin.end()
    } catch (error) {
      fail(error)
    }
  })
}

async function readResponseCapped(response, maxBytes) {
  const declared = Number(response.headers.get('content-length') || '0')
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('合成音频超过 60 MiB')
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error('合成音频超过 60 MiB')
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

function validateWav(buffer) {
  if (buffer.length < 44) throw new Error('合成结果不是有效的 WAV')
  if (buffer.length > MAX_WAV_BYTES) throw new Error('合成音频超过 60 MiB')
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('合成服务没有返回 WAV')
  }
}

function authHeaders(config) {
  return config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}
}

function isLoopback(hostname) {
  const value = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '')
  return value === 'localhost' || value === '127.0.0.1' || value === '::1' || value.startsWith('127.')
}

function normalizeVoices(input) {
  if (!Array.isArray(input)) return []
  const voices = []
  const seen = new Set()
  for (const item of input.slice(0, 60)) {
    if (!item || typeof item !== 'object') continue
    const id = cleanText(item.id, 100)
    if (!id || seen.has(id) || /[\\/\s]/.test(id)) continue
    seen.add(id)
    voices.push({
      id,
      name: cleanText(item.name, 60) || id,
      language: cleanText(item.language, 20) || 'zh',
      kind: item.kind === 'custom' ? 'custom' : 'preset',
      versionId: cleanText(item.versionId, 100) || undefined,
      description: cleanText(item.description, 120),
    })
  }
  return voices
}

function normalizeModels(input) {
  if (!Array.isArray(input)) return []
  const models = []
  const seen = new Set()
  for (const item of input.slice(0, 40)) {
    const id = cleanModel(typeof item === 'string' ? item : item?.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    models.push(id)
  }
  return models
}

function mergeModels(...inputs) {
  const models = []
  const seen = new Set()
  for (const input of inputs.flat()) {
    const id = cleanModel(typeof input === 'string' ? input : input?.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    models.push(id)
    if (models.length >= 40) break
  }
  return models
}

function normalizeSpeeds(input) {
  const values = Array.isArray(input)
    ? input.map((value) => Number(value)).filter((value) => Number.isFinite(value) && value >= 0.5 && value <= 2)
    : []
  const unique = Array.from(new Set([1, ...values])).sort((a, b) => a - b)
  return unique.slice(0, 8)
}

function parseJsonLine(line) {
  try {
    const value = JSON.parse(line)
    return value && typeof value === 'object' ? value : undefined
  } catch {
    return undefined
  }
}

function cleanText(value, max) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

function cleanModel(value) {
  return cleanText(value, MAX_MODEL_LENGTH)
}

function clampInt(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, Math.round(number)))
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, number))
}

function messageOf(error) {
  return error?.message || String(error)
}
