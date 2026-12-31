/**
 * Text-to-speech service.
 *
 * Owns the synthesis task list, the shared workbench history and the user-level
 * voice library. The actual engine is behind `tts-engine.js`, so the panel can
 * show an honest disabled state until a local engine is configured.
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createTtsEngine, createTurboEngine } from './tts-engine.js'
import { createSystemVoice } from './system-voice.js'
import { previewPhrase } from './reference-voice.js'
import { renderTemporary, renderDialogue, validateLines } from './dialogue.js'
import { inspectWav } from './speech.js'
import { readTtsHistory, saveTtsHistory, readVoiceLibrary, ttsDir, withHistoryLock } from './storage.js'
import { localSynthesis } from './model-catalog.js'
import { synthesisCatalog } from './engine-registry.js'

const MAX_TITLE = 80
const MAX_TEXT = 5_000
const MAX_AUDIO_BYTES = 60 * 1024 * 1024

export class TtsError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'TtsError'
    this.code = code
    this.status = status
  }
}

export function createTtsService({ store, config = {}, speech, profile, references }) {
  const engine = createTtsEngine({ store, config })
  const system = createSystemVoice()
  const turbo = createTurboEngine({ store, references })
  const tasks = new Map()
  const lifetime = new AbortController()

  const adapters = new Map([
    ['v5turbo', () => turbo.status()],
    ...localSynthesis.map(id => [id, store.managed && (() => store.managed.synthesis(id))]),
    ['system', refresh => system.status(refresh)],
    ['configured', refresh => engine.status(refresh)],
    ['deepseek', speech && (() => speech.synthesisStatus())],
  ])

  async function catalog() {
    const custom = await engine.describe()
    return synthesisCatalog({ custom }).filter(item => adapters.get(item.id)).concat(await store.registry?.catalog('tts') || [])
  }

  async function engineFor(provider = 'configured', refresh = false) {
    const resolve = adapters.get(provider)
    if (resolve) return resolve(refresh)
    const row = await store.registry?.get(provider, 'tts')
    if (!row) throw new TtsError('tts-bad-provider', '所选合成引擎不存在。')
    if (row.managed) return { ...await store.managed.synthesis(row.id), custom: true }
    const tts = { mode: row.runtime, label: row.name, model: row.model,
      speeds: [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2],
      ...(row.runtime === 'http'
        ? { baseUrl: 'http://127.0.0.1:' + row.port, skipProbe: true, voices: row.voices.map(id => ({ id })) }
        : { command: row.command, args: row.args, voices: row.voices }) }
    const status = await createTtsEngine({ store, config: { tts } }).status(refresh)
    return { ...status, source: 'registry', values: undefined, configFile: undefined, custom: true }
  }

  async function status(force = false, provider = 'configured') {
    return statusWithVoices(await engineFor(provider, force))
  }

  async function saveConfig(input) {
    return statusWithVoices(await engine.save(input))
  }

  async function statusWithVoices(engineStatus) {
    const voices = await collectVoices(engineStatus)
    const preset = engineStatus.mode === 'v5turbo' && await profile?.get()
    return {
      ...(preset ? { readingPreset: { id: preset.turboVoiceId, speed: preset.turboSpeed } } : {}),
      engine: { ...publicEngine(engineStatus), source: engineStatus.source, values: engineStatus.values },
      voices: voices.available,
      presets: voices.presets,
      mine: voices.mine,
    }
  }

  async function voices(provider = 'configured', refresh = false) {
    const engineStatus = await engineFor(provider, refresh)
    const data = await collectVoices(engineStatus)
    return { engine: publicEngine(engineStatus), presets: data.presets, mine: data.mine, voices: data.available }
  }

  async function history(dataRoot, sessionId) {
    return withHistoryLock(dataRoot, async () => {
      const records = await readTtsHistory(dataRoot)
      let changed = false
      for (const record of records) {
        const active = tasks.get(taskKey(dataRoot, record.id))
        if (record.status === 'running' && active) {
          record.phase = active.phase || record.phase
          record.progress = active.progress || record.progress || 0
          continue
        }
        if (record.status !== 'running') continue

        // A Host restart can happen after the WAV was renamed into place but
        // before the final history write. Recover that complete file instead
        // of throwing it away.
        const target = path.join(ttsDir(dataRoot), `${record.id}.wav`)
        const buffer = await fs.readFile(target).catch(() => undefined)
        const info = buffer ? inspectWav(buffer) : undefined
        if (buffer && info) {
          record.status = 'done'
          record.phase = 'done'
          record.progress = 1
          record.sizeBytes = buffer.length
          record.durationMs = info.durationMs
          record.sampleRate = info.sampleRate
          record.channels = info.channels
          record.error = undefined
          record.updatedAt = new Date().toISOString()
        } else {
          record.status = 'interrupted'
          record.phase = 'interrupted'
          record.error = '宿主重启，合成任务已中断。'
          record.updatedAt = new Date().toISOString()
          await removeAudioFiles(dataRoot, record.id)
        }
        changed = true
      }
      if (changed) await saveTtsHistory(dataRoot, records)
      return records.filter(row => store.fixed ? !row.sessionId : !sessionId || row.sessionId === sessionId).map(row => {
        const result = publicRecord(row)
        if ((row.sessionId || '') !== sessionId) result.retryable = false
        return result
      })
    })
  }

  async function resolveVoice(input, { live = false, preview = false } = {}) {
    const provider = input?.provider || 'configured'
    const engineStatus = await engineFor(provider)
    if (input?.localOnly && (engineStatus.remote || provider === 'deepseek')) {
      throw new TtsError('local-only', '原生朗读仅支持本机引擎。', 409)
    }
    if (provider === 'configured' && input?.expectedEndpoint !== undefined && engineStatus.remote
      && engineStatus.endpointId !== input.expectedEndpoint) {
      throw new TtsError('tts-changed', '远程合成服务已更改，请在「DSH 语音」中重新选择对话引擎。', 409)
    }
    if (!engineStatus.available) {
      throw new TtsError('tts-unavailable', engineStatus.message || '文本合成引擎尚未配置。', 409)
    }
    const maxText = normalizeMaxText(engineStatus.maxTextLength)
    const voiceData = await collectVoices(engineStatus)
    const lines = !live && input?.lines !== undefined ? validateLines(input.lines, voiceData.available, maxText) : undefined
    const useDefault = !preview && (live || engineStatus.custom || provider === 'v5turbo' || localSynthesis.includes(provider)) && !input.voiceId
    const voiceId = lines?.[0].voiceId ?? (useDefault ? voiceData.available[0]?.id : cleanId(input?.voiceId))
    const voice = voiceData.available.find((item) => item.id === voiceId)
    const text = preview ? previewPhrase(voice?.language)
      : lines ? lines.map(l => l.role + '：' + l.text).join('\n') : String(input?.text ?? '').trim()
    if (!text) throw new TtsError('tts-empty', '请输入要合成的文本。', 400)
    if (!lines && text.length > maxText) throw new TtsError('tts-too-long', `文本超过 ${maxText} 字，请缩短后再试。`, 413)
    if (!voice || (voice.kind === 'custom' && !voice.versionId) || (preview && voice.kind === 'reference')) {
      throw new TtsError('tts-bad-voice', '所选音色不存在或还没有可用版本，请重新选择。', 400)
    }
    const models = normalizeModels(engineStatus.models)
    const defaultModel = cleanModel(engineStatus.defaultModel) || models[0] || ''
    const requestedModel = cleanModel(input?.modelId ?? input?.model)
    if (requestedModel && !models.includes(requestedModel)) {
      throw new TtsError('tts-bad-model', '所选模型不在当前引擎的可用模型列表中。', 400)
    }
    const speed = clampNumber(input?.speed, 0.5, 2, 1)
    if (speed !== 1 && provider === 'deepseek') throw new TtsError('tts-speed', 'DeepSeek 语音合成仅支持原速。')
    return { engineStatus, text, voice, modelId: requestedModel || defaultModel, speed, lines, provider }
  }

  // Transient speech never enters the persistent creation queue or history.
  // Its own cancellation token is bound to the calling session by the route.
  async function speak(sessionId, input, signal, { preview = false } = {}) {
    const { engineStatus, text, voice, modelId, speed } = await resolveVoice(input, { live: true, preview })
    signal.throwIfAborted()
    const request = { text, voice: voice.id, voiceVersion: voice.versionId || undefined, model: modelId || undefined, speed, signal }
    if (!preview && engineStatus.stream) return { stream: engineStatus.stream(request), sampleRate: engineStatus.sampleRate }
    const key = 'live:' + (input.provider || 'configured')
    if (tasks.has(key) || [...tasks.values()].some(t => t.provider === input.provider)) {
      throw new TtsError('tts-busy', '引擎正在合成，请稍后重试。', 409)
    }
    tasks.set(key, { kind: 'live', sessionId, provider: input.provider })
    try {
      if (!preview) request.realtime = true
      const audio = await renderTemporary(engineStatus, request, store)
      signal.throwIfAborted()
      return { audio }
    } finally { tasks.delete(key) }
  }

  async function synthesize({ dataRoot, sessionId, input, signal, recovery, waitForResult = false }) {
    if (input?.retryId !== undefined) {
      const saved = await withHistoryLock(dataRoot, () => readTtsHistory(dataRoot))
      const previous = saved.find(item => item.id === input.retryId && (item.sessionId || '') === sessionId)
      if (!previous || !['failed', 'interrupted'].includes(previous.status)) {
        throw new TtsError('recovery-stale', '找不到可重试的原任务，请刷新合成历史。', 409)
      }
      // Do not accept replacement text, an engine override or a permission on retry.
      recovery = { ...recovery, previous }
      input = { provider: previous.providerId || 'configured', text: previous.lines ? undefined : previous.text,
        lines: previous.lines, voiceId: previous.voiceId, modelId: previous.modelId, title: previous.title,
        speed: previous.params?.speed, gapMs: previous.params?.gapMs }
    }
    if (!input?.provider && !input?.voiceId && !input?.lines) input = { ...input, provider: 'v5turbo' }
    if (input?.provider === 'v5turbo' && !input.voiceId && !input.lines) {
      const preset = await profile?.get()
      if (preset) input = { ...input, voiceId: preset.turboVoiceId, speed: input.speed ?? preset.turboSpeed }
    }
    const persona = input?.provider === 'persona'
    if (persona) {
      const chosen = await profile.get()
      if (!chosen.provider) throw new TtsError('tts-unavailable', '无法沿用当前朗读设置，请检查朗读服务或单独选择对话声音。', 409)
      input = { ...input, ...chosen, speed: chosen.provider === 'deepseek' ? 1 : chosen.speed }
      if (input.lines) throw new TtsError('bad-lines', '多角色配音请显式选择合成引擎。')
    }
    const { engineStatus, text, voice, modelId, speed, lines, provider } = await resolveVoice(input, { live: persona })
    if (recovery?.previous && (provider !== (recovery.previous.providerId || 'configured') ||
      engineStatus.remote || provider === 'deepseek' || modelId !== (recovery.previous.modelId || '') ||
      (voice.versionId || '') !== (recovery.previous.voiceVersionId || '') ||
      JSON.stringify(lines) !== JSON.stringify(recovery.previous.lines))) {
      throw new TtsError('recovery-stale', '原合成引擎或音色已变化，已停止恢复。', 409)
    }
    signal?.throwIfAborted()
    lifetime.signal.throwIfAborted()

    // One engine task at a time across the whole Host: two sessions must not
    // race for the same local GPU. Register the task before any await so a
    // second request cannot pass the check while history is being written.
    const running = Array.from(tasks.values()).find((task) => task.kind === 'tts' || task.provider === provider)
    if (running) {
      throw new TtsError('tts-busy', '已有一条语音任务在运行，请等它完成或先取消。', 409)
    }

    const pinnedVersion = ['command', 'v5turbo', ...localSynthesis].includes(engineStatus.mode) ? (voice.versionId || '') : ''
    const id = randomUUID()
    const controller = new AbortController()
    const task = {
      key: taskKey(dataRoot, id),
      kind: 'tts', provider,
      sessionId,
      id,
      controller,
      phase: 'queued',
      progress: 0,
      startedAt: Date.now(),
    }
    tasks.set(task.key, task)

    const record = {
      id,
      ...(sessionId ? { sessionId } : {}),
      title: cleanTitle(input?.title) || firstLine(text),
      text,
      voiceId: voice.id,
      voiceName: lines ? [...new Set(lines.map(item => item.role))].join('、') : voice.name,
      voiceVersionId: pinnedVersion,
      voiceVersionLabel: pinnedVersion ? (voice.versionLabel || '') : '',
      modelId,
      params: { speed, ...(lines ? { gapMs: Math.round(clampNumber(input?.gapMs, 0, 3000, 360)) } : {}) },
      lines, providerId: provider, retryable: provider !== 'deepseek' && !engineStatus.remote,
      provider: engineStatus.label || 'local-tts',
      status: 'running',
      phase: 'queued',
      progress: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }

    try {
      await withHistoryLock(dataRoot, async () => {
        const current = await readTtsHistory(dataRoot)
        await saveTtsHistory(dataRoot, [record, ...current])
      })
    } catch (error) {
      tasks.delete(task.key)
      throw error
    }

    const done = runSynthesis({ dataRoot, record, engineStatus, voice, modelId, text, speed, task, recovery })
    if (waitForResult) {
      const cancel = () => controller.abort()
      signal?.addEventListener('abort', cancel, { once: true })
      if (signal?.aborted) cancel()
      try { await done } finally { signal?.removeEventListener('abort', cancel) }
    }
    return publicRecord(record)
  }

  async function cancel(dataRoot, sessionId, id) {
    const task = tasks.get(taskKey(dataRoot, id))
    if (!task || (sessionId && task.sessionId !== sessionId)) throw new TtsError('no-running-task', '没有正在运行的合成任务。', 409)
    task.controller.abort(new Error('cancelled'))
    return { ok: true }
  }

  async function remove(dataRoot, sessionId, id) {
    if (tasks.has(taskKey(dataRoot, id))) {
      throw new TtsError('tts-busy', '任务仍在运行，请先取消再删除。', 409)
    }
    return withHistoryLock(dataRoot, async () => {
      const records = await readTtsHistory(dataRoot)
      const record = records.find(item => item.id === id && (store.fixed ? !item.sessionId : !sessionId || item.sessionId === sessionId))
      if (!record) throw new TtsError('not-found', '合成记录不存在。', 404)
      await removeAudioFiles(dataRoot, id)
      await saveTtsHistory(dataRoot, records.filter((item) => item.id !== id))
      return { ok: true }
    })
  }

  async function audioFile(dataRoot, sessionId, id) {
    const records = await readTtsHistory(dataRoot)
    const record = records.find(item => item.id === id && (store.fixed ? !item.sessionId : !sessionId || item.sessionId === sessionId))
    if (!record || record.status !== 'done') return undefined
    const file = path.join(ttsDir(dataRoot), `${id}.wav`)
    const stat = await fs.stat(file).catch(() => undefined)
    return stat?.isFile() ? { file, record } : undefined
  }

  function isBusy() {
    return Array.from(tasks.values()).some((task) => task.kind === 'tts')
  }

  async function runSynthesis({ dataRoot, record, engineStatus, voice, modelId, text, speed, task, recovery }) {
    const temporary = path.join(ttsDir(dataRoot), `${record.id}.part.wav`)
    const target = path.join(ttsDir(dataRoot), `${record.id}.wav`)
    let failed
    try {
      await fs.mkdir(ttsDir(dataRoot), { recursive: true })
      task.phase = 'synthesizing'
      record.phase = 'synthesizing'
      const request = {
        text,
        voice: voice.id,
        voiceVersion: voice.versionId || undefined,
        model: modelId || undefined,
        speed,
        outputPath: temporary,
        signal: task.controller.signal,
        onProgress: (progress, phase) => {
          task.progress = clampNumber(progress, 0, 1, task.progress)
          task.phase = phase || 'synthesizing'
          record.progress = task.progress
          record.phase = task.phase
        },
      }
      const result = record.lines
        ? await renderDialogue(engineStatus, request, record.lines, record.params.gapMs, store)
        : await engineStatus.synthesize(request)
      if (task.controller.signal.aborted) throw abortError()
      const stat = await fs.stat(temporary).catch(() => undefined)
      if (!stat?.isFile()) throw new Error('引擎没有生成音频文件')
      if (stat.size > MAX_AUDIO_BYTES) throw new Error('合成音频超过 60 MiB')
      const buffer = await fs.readFile(temporary)
      const info = result.info || inspectWav(buffer)
      await fs.rename(temporary, target)
      if (task.controller.signal.aborted) throw abortError()
      record.status = 'done'
      record.phase = 'done'
      record.progress = 1
      record.sizeBytes = result.bytes || buffer.length
      record.durationMs = info?.durationMs
      record.sampleRate = info?.sampleRate
      record.channels = info?.channels
      record.engine = result.engine || engineStatus.label
      record.updatedAt = new Date().toISOString()
    } catch (error) {
      const cancelled = task.controller.signal.aborted || error?.name === 'AbortError'
      record.status = cancelled ? 'cancelled' : 'failed'
      record.phase = record.status
      record.error = cancelled ? '已取消' : messageOf(error)
      if (!cancelled && ['command', 'v5turbo', ...localSynthesis].includes(engineStatus.mode) && !engineStatus.remote) failed = error
      record.updatedAt = new Date().toISOString()
      await removeAudioFiles(dataRoot, record.id)
    } finally {
      task.phase = record.status
      task.progress = record.status === 'done' ? 1 : task.progress
      try {
        await withHistoryLock(dataRoot, async () => {
          const current = await readTtsHistory(dataRoot)
          const next = [record, ...current.filter((item) => item.id !== record.id)]
          await saveTtsHistory(dataRoot, next)
        })
      } catch (error) {
        failed = undefined
        console.error('[audio-workbench] tts history save failed', error)
      }
      tasks.delete(task.key)
      store.changed?.()
      if (failed) recovery?.report(failed, { id: record.id, provider: record.providerId })
    }
  }

  async function collectVoices(engineStatus) {
    const presets = (Array.isArray(engineStatus.voices) ? engineStatus.voices : []).map((voice) => ({
      id: voice.id,
      name: voice.name,
      language: voice.language,
      kind: voice.kind === 'reference' ? 'reference' : 'preset',
      ...(voice.profileId && (voice.kind === 'reference' || engineStatus.mode === 'v5turbo') && { profileId: voice.profileId }),
      description: voice.description || '',
      versionId: voice.versionId || '',
      versionLabel: '',
      status: 'ready',
      versions: [],
    }))
    const library = engineStatus.custom || ['system', 'deepseek', 'v5turbo', ...localSynthesis].includes(engineStatus.mode) ? { voices: [] } : await readVoiceLibrary(store)
    const mine = library.voices.flatMap((voice) => {
      const versions = voice.versions.filter((item) => item.capabilities.includes('tts'))
      // Keep empty speech profiles, but do not list entries exclusive to other capabilities.
      if (voice.versions.length && !versions.length) return []
      const currentId = voice.currentVersions?.tts || voice.currentVersionId
      const current = versions.find((item) => item.id === currentId)
        || versions.find((item) => item.status === 'ready')
        || null
      return {
        id: voice.id,
        name: voice.name,
        language: voice.language,
        kind: 'custom',
        description: '',
        versionId: current?.id || '',
        versionLabel: current?.label || '',
        status: current?.status || 'none',
        versions: versions.map(({ id, status, label, capabilities }) => ({ id, status, label, capabilities })),
        createdAt: voice.createdAt,
      }
    })
    const available = [...presets, ...mine.filter((voice) => voice.versionId && voice.status === 'ready')]
    return { presets, mine, available }
  }

  async function removeAudioFiles(dataRoot, id) {
    const dir = ttsDir(dataRoot)
    const options = { force: true, maxRetries: 3, retryDelay: 60 }
    await Promise.all([
      fs.rm(path.join(dir, `${id}.wav`), options).catch(() => undefined),
      fs.rm(path.join(dir, `${id}.part.wav`), options).catch(() => undefined),
    ])
  }


  function dispose() {
    lifetime.abort()
    for (const task of tasks.values()) task.controller?.abort()
    system.dispose()
    turbo.dispose()
  }
  return { status, catalog, prepareTurbo: turbo.prepare, turboState: turbo.state, releaseTurbo: turbo.release, previewTurbo: turbo.preview, saveConfig, voices, history, synthesize, speak, cancel, remove, audioFile, isBusy, dispose }
}

function publicEngine(status) {
  return {
    mode: status.mode || 'none',
    configured: Boolean(status.configured),
    available: Boolean(status.available),
    label: status.label || '未配置本地引擎',
    message: status.message || '',
    hint: status.hint || '',
    configFile: status.configFile || '',
    maxTextLength: normalizeMaxText(status.maxTextLength),
    speeds: Array.isArray(status.speeds) && status.speeds.length > 0 ? status.speeds : [1],
    engine: status.engine,
    version: status.version,
    models: Array.isArray(status.models) ? status.models.slice(0, 40) : [],
    defaultModel: cleanModel(status.defaultModel) || '',
    remote: Boolean(status.remote),
  }
}

function publicRecord(record) {
  return {
    id: record.id,
    title: record.title,
    text: record.text,
    voiceId: record.voiceId,
    voiceName: record.voiceName,
    voiceVersionId: record.voiceVersionId,
    voiceVersionLabel: record.voiceVersionLabel,
    modelId: record.modelId || '',
    params: record.params || {},
    providerId: record.providerId || 'configured',
    lines: record.lines,
    provider: record.provider,
    status: record.status,
    phase: record.phase,
    progress: record.progress || 0,
    error: record.error,
    durationMs: record.durationMs,
    sizeBytes: record.sizeBytes,
    sampleRate: record.sampleRate,
    channels: record.channels,
    engine: record.engine,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    hasAudio: record.status === 'done',
    retryable: record.retryable === true && ['failed', 'interrupted'].includes(record.status),
  }
}

function abortError() {
  const error = new Error('合成已取消')
  error.name = 'AbortError'
  return error
}

function normalizeMaxText(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return MAX_TEXT
  return Math.max(100, Math.min(MAX_TEXT, Math.round(number)))
}

function cleanId(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > 100) return ''
  if (/[\\/\s]/.test(text)) return ''
  return text
}

function cleanModel(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 160) : ''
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

function cleanTitle(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) : ''
}

function firstLine(text) {
  const line = String(text).split(/\r?\n/).find((item) => item.trim()) || '合成语音'
  return line.trim().slice(0, 40)
}

function taskKey(dataRoot, id) {
  return `tts:${dataRoot}:${id}`
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, number))
}

function messageOf(error) {
  return error?.message || String(error)
}
