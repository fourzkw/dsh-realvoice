/**
 * RVC media, task and voice-version service.
 *
 * Original media is stored without the 16 kHz/mono conversion used by the
 * transcription path. One RVC heavy task may run per Host; outputs are kept
 * inside a per-session task directory and served through validated routes.
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRvcEngine, RvcError } from './rvc-engine.js'
import { inspectWav } from './speech.js'
import { readJsonFile, readVoiceLibrary, saveVoiceLibrary, writeJsonAtomic } from './storage.js'

const SESSION_RE = /^[A-Za-z0-9_-]{1,100}$/
const MEDIA_RE = /^[0-9a-f-]{36}$/
const MAX_MEDIA_BYTES = 500 * 1024 * 1024
const MAX_MEDIA_COUNT = 200
const MAX_TASK_COUNT = 60
const AUDIO_EXTENSIONS = new Set([
  '.wav', '.mp3', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.flac', '.wma', '.webm', '.mp4', '.mkv',
])

export function createRvcService({ store, config = {} }) {
  const engine = createRvcEngine({ store, config })
  const mediaLocks = new Map()
  const taskLocks = new Map()
  let startGate = Promise.resolve()
  let active = null

  async function status(force = false) {
    return engine.status(force)
  }

  async function saveConfig(input) {
    return engine.save(input)
  }

  async function saveModelDir(input) {
    const result = await engine.saveModelDir(input)
    if (result?.migration?.mapping?.length) await migrateVoicePaths(result.migration.mapping)
    return result
  }

  async function modelStorage() {
    return engine.storage()
  }

  async function media(dataRoot, sessionId) {
    const index = await readMediaIndex(dataRoot, sessionId)
    return index.records.map(publicMedia)
  }

  async function importMedia({ dataRoot, sessionId, body, filename, title, signal, attachmentId }) {
    assertSession(sessionId)
    const extension = safeExtension(filename)
    if (!extension) throw new RvcError('rvc-bad-media', '只支持常见音频格式：WAV、MP3、M4A、AAC、OGG、FLAC、WMA、WEBM。', 415)
    const id = randomUUID()
    const dir = path.join(mediaDir(dataRoot, sessionId), id)
    const relative = path.join('media', id, `source${extension}`).replaceAll('\\', '/')
    const target = path.join(rvcDir(dataRoot, sessionId), relative)
    await fs.mkdir(dir, { recursive: true })
    let bytes
    try {
      bytes = await writeStream(body, target, MAX_MEDIA_BYTES)
      if (bytes < 44) throw new RvcError('rvc-bad-media', '音频文件为空或过小。', 415)
      const record = {
        id,
        title: cleanTitle(title) || stripExtension(filename) || '未命名音频',
        name: cleanFilename(filename) || `audio${extension}`,
        file: relative,
        bytes,
        attachmentId: cleanText(attachmentId, 100) || undefined,
        createdAt: new Date().toISOString(),
      }
      await withMediaLock(sessionId, async () => {
        const index = await readMediaIndex(dataRoot, sessionId)
        if (index.records.length >= MAX_MEDIA_COUNT) {
          throw new RvcError('rvc-media-full', `当前会话最多保留 ${MAX_MEDIA_COUNT} 份素材，请先删除不用的素材。`, 409)
        }
        index.records = [record, ...index.records]
        await writeMediaIndex(dataRoot, sessionId, index.records)
      })
      return publicMedia(record)
    } catch (error) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
  }

  async function removeMedia(dataRoot, sessionId, id) {
    if (!MEDIA_RE.test(String(id))) throw new RvcError('bad-media-id', '素材 ID 无效。', 400)
    if (activeUsesMedia(sessionId, id)) throw new RvcError('rvc-busy', '素材正在被 RVC 任务使用，请等任务结束后再删除。', 409)
    await withMediaLock(sessionId, async () => {
      const index = await readMediaIndex(dataRoot, sessionId)
      const record = index.records.find((item) => item.id === id)
      if (!record) throw new RvcError('not-found', '素材不存在。', 404)
      index.records = index.records.filter((item) => item.id !== id)
      await writeMediaIndex(dataRoot, sessionId, index.records)
    })
    await fs.rm(path.join(mediaDir(dataRoot, sessionId), id), { recursive: true, force: true }).catch(() => undefined)
    return { ok: true, id }
  }

  async function mediaFile(dataRoot, sessionId, id) {
    if (!MEDIA_RE.test(String(id))) throw new RvcError('bad-media-id', '素材 ID 无效。', 400)
    const index = await readMediaIndex(dataRoot, sessionId)
    const record = index.records.find((item) => item.id === id)
    if (!record) return undefined
    const file = path.resolve(path.join(rvcDir(dataRoot, sessionId), record.file))
    if (!isInside(path.join(rvcDir(dataRoot, sessionId), 'media'), file)) return undefined
    const stat = await fs.stat(file).catch(() => undefined)
    return stat?.isFile() ? { file, record } : undefined
  }

  async function startSeparate({ dataRoot, sessionId, inputId, model, kind = 'separate' }) {
    return withStartLock(async () => {
      if (active) throw busyError(sessionId)
      const status = await requireEngine(await engine.status(), capabilityFor(kind))
      const source = await requireMedia(dataRoot, sessionId, inputId)
      const id = randomUUID()
      const taskDir = path.join(tasksDir(dataRoot, sessionId), id)
      await fs.mkdir(taskDir, { recursive: true })
      const record = {
        id,
        kind: kind === 'dereverb' ? 'dereverb' : 'separate',
        status: 'running',
        phase: 'queued',
        progress: 0,
        inputId,
        inputTitle: source.title,
        model: cleanText(model, 80) || (kind === 'dereverb' ? 'dereverb' : 'vocals'),
        outputs: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      await persistTask(dataRoot, sessionId, record)
      const controller = new AbortController()
      active = { sessionId, id, controller, record }
      void runSeparate({ dataRoot, sessionId, taskDir, source, record, status, controller })
      return publicTask(record)
    })
  }

  async function runSeparate({ dataRoot, sessionId, taskDir, source, record, status, controller }) {
    try {
      const result = await engine.run('separate', {
        input: path.join(rvcDir(dataRoot, sessionId), source.file),
        outputDir: taskDir,
        model: record.model,
      }, {
        signal: controller.signal,
        timeoutMs: status.timeoutMinutes * 60_000,
        onProgress: (event) => updateProgress(record, event),
      })
      controller.signal.throwIfAborted()
      const tracks = Array.isArray(result.tracks) ? result.tracks : []
      record.outputs = []
      for (const track of tracks) {
        const kind = cleanTrackKind(track.kind)
        if (!kind) continue
        const sourcePath = path.resolve(String(track.path || ''))
        if (!isInside(taskDir, sourcePath)) continue
        const target = path.join(taskDir, `${kind}.wav`)
        if (sourcePath !== target) {
          await fs.rename(sourcePath, target).catch(async () => {
            await fs.copyFile(sourcePath, target)
            await fs.rm(sourcePath, { force: true }).catch(() => undefined)
          })
        }
        const output = await outputRecord(taskDir, target, kind, trackLabel(kind))
        if (output) record.outputs.push(output)
      }
      if (record.outputs.length < 2) throw new RvcError('rvc-output-missing', 'RVC 没有生成完整的两条音轨。', 502)
      record.status = 'done'
      record.phase = 'done'
      record.progress = 1
    } catch (error) {
      const cancelled = controller.signal.aborted || error?.code === 'rvc-cancelled'
      record.status = cancelled ? 'cancelled' : 'failed'
      record.phase = record.status
      record.error = cancelled ? '已取消' : messageOf(error)
    } finally {
      record.updatedAt = new Date().toISOString()
      await persistTask(dataRoot, sessionId, record).catch(() => undefined)
      if (active?.id === record.id) active = null
    }
  }

  async function startCover({ dataRoot, sessionId, inputId, instrumentalId, voiceId, versionId, pitch, f0Method, indexRate, protect, rmsMixRate, vocalGain, instrumentalGain }) {
    return withStartLock(async () => {
      if (active) throw busyError(sessionId)
      const status = await requireEngine(await engine.status(), 'convert')
      const source = await requireMedia(dataRoot, sessionId, inputId)
      const instrumental = instrumentalId ? await requireMedia(dataRoot, sessionId, instrumentalId) : null
      const voice = await requireSingingVoice(voiceId, versionId)
      const modelPath = await resolveModelPath(status, voice.version.modelPath)
      const indexPath = await resolveIndexPath(status, voice.version.indexPath, modelPath)
      const id = randomUUID()
      const taskDir = path.join(tasksDir(dataRoot, sessionId), id)
      await fs.mkdir(taskDir, { recursive: true })
      const record = {
        id,
        kind: 'cover',
        status: 'running',
        phase: 'queued',
        progress: 0,
        inputId,
        inputTitle: source.title,
        instrumentalId: instrumental?.id || '',
        instrumentalTitle: instrumental?.title || '',
        voiceId: voice.voice.id,
        voiceName: voice.voice.name,
        voiceVersionId: voice.version.id,
        voiceVersionLabel: voice.version.label,
        params: {
          pitch: clampInt(pitch, -24, 24, 0),
          f0Method: f0Method === 'pm' ? 'pm' : 'rmvpe',
          indexRate: clampNumber(indexRate, 0, 1, 0.75),
          protect: clampNumber(protect, 0, 0.5, 0.33),
          rmsMixRate: clampNumber(rmsMixRate, 0, 1, 1),
          vocalGain: clampNumber(vocalGain, 0, 2, 1),
          instrumentalGain: clampNumber(instrumentalGain, 0, 2, 1),
        },
        outputs: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      await persistTask(dataRoot, sessionId, record)
      const controller = new AbortController()
      active = { sessionId, id, controller, record }
      void runCover({
        dataRoot, sessionId, taskDir, source, instrumental, record, status,
        modelPath, indexPath, controller,
      })
      return publicTask(record)
    })
  }

  async function runCover({ dataRoot, sessionId, taskDir, source, instrumental, record, status, modelPath, indexPath, controller }) {
    try {
      const result = await engine.run('cover', {
        vocal: path.join(rvcDir(dataRoot, sessionId), source.file),
        instrumental: instrumental ? path.join(rvcDir(dataRoot, sessionId), instrumental.file) : '',
        model: modelPath,
        index: indexPath || '',
        outputDir: taskDir,
        pitch: record.params.pitch,
        f0Method: record.params.f0Method,
        indexRate: record.params.indexRate,
        protect: record.params.protect,
        rmsMixRate: record.params.rmsMixRate,
        vocalGain: record.params.vocalGain,
        instrumentalGain: record.params.instrumentalGain,
      }, {
        signal: controller.signal,
        timeoutMs: status.timeoutMinutes * 60_000,
        onProgress: (event) => updateProgress(record, event),
      })
      controller.signal.throwIfAborted()
      const vocal = path.resolve(String(result.vocalPath || path.join(taskDir, 'vocal.wav')))
      if (!isInside(taskDir, vocal)) throw new RvcError('rvc-output-missing', 'RVC 返回了无效的输出路径。', 502)
      const vocalTarget = path.join(taskDir, 'vocal.wav')
      if (vocal !== vocalTarget) await fs.rename(vocal, vocalTarget).catch(() => undefined)
      const vocalOutput = await outputRecord(taskDir, vocalTarget, 'vocal', '转换人声')
      if (!vocalOutput) throw new RvcError('rvc-output-missing', 'RVC 没有生成转换后的人声。', 502)
      record.outputs = [vocalOutput]
      if (result.mixPath) {
        const mix = path.resolve(String(result.mixPath))
        if (!isInside(taskDir, mix)) throw new RvcError('rvc-output-missing', 'RVC 返回了无效的混音路径。', 502)
        const mixTarget = path.join(taskDir, 'cover.wav')
        if (mix !== mixTarget) await fs.rename(mix, mixTarget).catch(() => undefined)
        const mixOutput = await outputRecord(taskDir, mixTarget, 'cover', '翻唱混音')
        if (mixOutput) record.outputs.push(mixOutput)
      }
      record.status = 'done'
      record.phase = 'done'
      record.progress = 1
    } catch (error) {
      const cancelled = controller.signal.aborted || error?.code === 'rvc-cancelled'
      record.status = cancelled ? 'cancelled' : 'failed'
      record.phase = record.status
      record.error = cancelled ? '已取消' : messageOf(error)
    } finally {
      record.updatedAt = new Date().toISOString()
      await persistTask(dataRoot, sessionId, record).catch(() => undefined)
      if (active?.id === record.id) active = null
    }
  }

  async function startTrain({ dataRoot, sessionId, sampleIds, voiceId, voiceName, version, sampleRate, epochs, batchSize, saveEvery, f0Method, gpu, cpuThreads }) {
    return withStartLock(async () => {
      if (active) throw busyError(sessionId)
      const status = await requireEngine(await engine.status(), 'train')
      const ids = Array.isArray(sampleIds)
        ? [...new Set(sampleIds.map((item) => String(item || '')).filter((item) => MEDIA_RE.test(item)))].slice(0, 100)
        : []
      if (ids.length === 0) throw new RvcError('rvc-bad-media', '请选择至少一份训练素材。', 400)
      const samples = []
      for (const id of ids) samples.push(await requireMedia(dataRoot, sessionId, id))
      const normalizedVersion = version === 'v1' ? 'v1' : 'v2'
      const normalizedSampleRate = ['32k', '40k', '48k'].includes(sampleRate) ? sampleRate : '48k'
      if (normalizedVersion === 'v2' && normalizedSampleRate === '40k') {
        throw new RvcError('rvc-bad-training', 'RVC v2 只支持 32k 或 48k；40k 请选择 v1。', 400)
      }
      const id = randomUUID()
      const taskDir = path.join(tasksDir(dataRoot, sessionId), id)
      const sampleDir = path.join(taskDir, 'samples')
      await fs.mkdir(sampleDir, { recursive: true })
      for (let index = 0; index < samples.length; index += 1) {
        const item = samples[index]
        const source = path.join(rvcDir(dataRoot, sessionId), item.file)
        const extension = safeExtension(item.file) || '.wav'
        await fs.copyFile(source, path.join(sampleDir, `sample-${String(index + 1).padStart(3, '0')}${extension}`))
      }
      const record = {
        id,
        kind: 'train',
        status: 'running',
        phase: 'queued',
        progress: 0,
        sampleIds: ids,
        sampleTitles: samples.map((item) => item.title),
        voiceId: cleanText(voiceId, 100) || '',
        voiceName: cleanText(voiceName, 80) || '我的翻唱音色',
        params: {
          version: normalizedVersion,
          sampleRate: normalizedSampleRate,
          epochs: clampInt(epochs, 2, 1200, 100),
          batchSize: clampInt(batchSize, 1, 40, 4),
          saveEvery: clampInt(saveEvery, 1, 1200, 10),
          f0Method: f0Method === 'pm' ? 'pm' : 'rmvpe',
          gpu: cleanText(gpu, 40) || '',
          cpuThreads: clampInt(cpuThreads, 1, 64, 4),
        },
        outputs: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      await persistTask(dataRoot, sessionId, record)
      const controller = new AbortController()
      active = { sessionId, id, controller, record }
      void runTrain({ dataRoot, sessionId, taskDir, sampleDir, record, status, controller })
      return publicTask(record)
    })
  }

  async function runTrain({ dataRoot, sessionId, taskDir, sampleDir, record, status, controller }) {
    try {
      const result = await engine.run('train', {
        sampleDir,
        version: record.params.version,
        sampleRate: record.params.sampleRate,
        epochs: record.params.epochs,
        batchSize: record.params.batchSize,
        saveEvery: record.params.saveEvery,
        f0Method: record.params.f0Method,
        gpu: record.params.gpu,
        cpuThreads: record.params.cpuThreads,
        voiceName: record.voiceName,
      }, {
        signal: controller.signal,
        timeoutMs: Math.max(status.timeoutMinutes, 36 * 60) * 60_000,
        onProgress: (event) => updateProgress(record, event),
      })
      controller.signal.throwIfAborted()
      const modelSource = path.resolve(String(result.modelPath || ''))
      if (!modelSource || !(await fs.stat(modelSource).catch(() => undefined))?.isFile()) {
        throw new RvcError('rvc-output-missing', '训练结束但没有找到 RVC 模型文件。', 502)
      }
      const modelDir = path.resolve(status.modelDir)
      await fs.mkdir(modelDir, { recursive: true })
      const versionId = `rv-${Date.now()}-${randomUUID().slice(0, 8)}`
      const modelName = `${sanitizeFile(record.voiceName)}-${versionId}.pth`
      const modelTarget = path.join(modelDir, modelName)
      if (path.resolve(modelSource) !== path.resolve(modelTarget)) {
        await fs.copyFile(modelSource, modelTarget)
      }
      let indexTarget = ''
      if (result.indexPath) {
        const indexSource = path.resolve(String(result.indexPath))
        if ((await fs.stat(indexSource).catch(() => undefined))?.isFile()) {
          indexTarget = path.join(modelDir, `${path.basename(modelName, '.pth')}.index`)
          if (path.resolve(indexSource) !== path.resolve(indexTarget)) {
            await fs.copyFile(indexSource, indexTarget)
          }
        }
      }
      const metadata = result.metadata && typeof result.metadata === 'object' ? result.metadata : {}
      const versionRecord = {
        id: versionId,
        label: `${record.voiceName} · ${new Date().toLocaleDateString('zh-CN')}`,
        status: 'ready',
        engine: 'rvc',
        baseModel: cleanText(metadata.version, 20) || record.params.version,
        createdAt: new Date().toISOString(),
        capabilities: ['singing-vc'],
        modelPath: modelTarget,
        indexPath: indexTarget || undefined,
        sampleRate: Number(metadata.sampleRate) || sampleRateNumber(record.params.sampleRate),
        f0: metadata.f0 !== false,
        rvcVersion: cleanText(metadata.version, 20) || record.params.version,
        voiceId: Number.isFinite(Number(metadata.speakerCount)) ? 0 : undefined,
        description: `RVC ${record.params.version} · ${record.params.sampleRate} · ${record.params.epochs} 轮`,
      }
      const library = await readVoiceLibrary(store)
      let voice = record.voiceId ? library.voices.find((item) => item.id === record.voiceId) : null
      if (!voice) {
        const voiceId = makeVoiceId(record.voiceName, library.voices)
        voice = {
          id: voiceId,
          name: record.voiceName,
          language: 'zh',
          createdAt: new Date().toISOString(),
          currentVersions: {},
          versions: [],
        }
        library.voices.unshift(voice)
      }
      voice.versions.unshift(versionRecord)
      if (!voice.currentVersions?.['singing-vc']) {
        voice.currentVersions = { ...(voice.currentVersions || {}), 'singing-vc': versionId }
      }
      await saveVoiceLibrary(store, library)
      record.outputs = [{
        kind: 'model',
        label: '训练模型',
        file: '',
        modelName,
        indexName: indexTarget ? path.basename(indexTarget) : '',
        bytes: (await fs.stat(modelTarget).catch(() => undefined))?.size || 0,
      }]
      record.training = {
        voiceId: voice.id,
        versionId,
        modelName,
        indexName: indexTarget ? path.basename(indexTarget) : '',
        clipCount: Number(result.clipCount) || 0,
        warning: cleanText(result.warning, 500),
      }
      record.status = 'done'
      record.phase = 'done'
      record.progress = 1
    } catch (error) {
      const cancelled = controller.signal.aborted || error?.code === 'rvc-cancelled'
      record.status = cancelled ? 'cancelled' : 'failed'
      record.phase = record.status
      record.error = cancelled ? '已取消' : messageOf(error)
    } finally {
      record.updatedAt = new Date().toISOString()
      await persistTask(dataRoot, sessionId, record).catch(() => undefined)
      if (active?.id === record.id) active = null
    }
  }

  async function tasks(dataRoot, sessionId) {
    const index = await readTaskIndex(dataRoot, sessionId)
    let changed = false
    for (const record of index.records) {
      if (active?.sessionId === sessionId && active.id === record.id) {
        record.phase = active.record.phase
        record.progress = active.record.progress
        continue
      }
      if (record.status === 'running') {
        record.status = 'interrupted'
        record.phase = 'interrupted'
        record.error ||= '宿主重启，RVC 任务已中断。'
        record.updatedAt = new Date().toISOString()
        changed = true
      }
    }
    if (changed) await writeTaskIndex(dataRoot, sessionId, index.records)
    return index.records.map(publicTask)
  }

  async function cancel(dataRoot, sessionId, id) {
    if (!active || active.sessionId !== sessionId || active.id !== id) {
      throw new RvcError('no-running-task', '没有正在运行的 RVC 任务。', 409)
    }
    active.controller.abort(new Error('cancelled'))
    return { ok: true, status: 'cancelling' }
  }

  async function remove(dataRoot, sessionId, id) {
    if (active?.sessionId === sessionId && active.id === id) {
      throw new RvcError('rvc-busy', '任务仍在运行，请先取消再删除。', 409)
    }
    await withTaskLock(sessionId, async () => {
      const index = await readTaskIndex(dataRoot, sessionId)
      if (!index.records.some((item) => item.id === id)) throw new RvcError('not-found', 'RVC 任务不存在。', 404)
      index.records = index.records.filter((item) => item.id !== id)
      await writeTaskIndex(dataRoot, sessionId, index.records)
    })
    await fs.rm(path.join(tasksDir(dataRoot, sessionId), id), { recursive: true, force: true }).catch(() => undefined)
    return { ok: true, id }
  }

  async function audioFile(dataRoot, sessionId, taskId, kind) {
    if (!MEDIA_RE.test(String(taskId))) throw new RvcError('bad-task-id', '任务 ID 无效。', 400)
    const index = await readTaskIndex(dataRoot, sessionId)
    const task = index.records.find((item) => item.id === taskId)
    if (!task) return undefined
    const output = (task.outputs || []).find((item) => item.kind === kind && item.file)
    if (!output) return undefined
    const taskDir = path.join(tasksDir(dataRoot, sessionId), taskId)
    const file = path.resolve(path.join(taskDir, output.file))
    if (!isInside(taskDir, file)) return undefined
    const stat = await fs.stat(file).catch(() => undefined)
    return stat?.isFile() ? { file, task, output } : undefined
  }

  async function voices() {
    const library = await readVoiceLibrary(store)
    return {
      voices: library.voices.map((voice) => ({
        ...voice,
        currentVersions: { ...(voice.currentVersions || {}) },
        versions: voice.versions.map((version) => ({ ...version, capabilities: [...version.capabilities] })),
      })),
    }
  }

  async function selectVersion({ voiceId, capability, versionId }) {
    const cap = capability === 'tts' ? 'tts' : 'singing-vc'
    const library = await readVoiceLibrary(store)
    const voice = library.voices.find((item) => item.id === voiceId)
    if (!voice) throw new RvcError('rvc-bad-voice', '音色不存在。', 404)
    const version = voice.versions.find((item) =>
      item.id === versionId && item.status === 'ready' && item.capabilities.includes(cap))
    if (!version) throw new RvcError('rvc-bad-version', '这个版本不能用于所选能力。', 400)
    voice.currentVersions = { ...(voice.currentVersions || {}), [cap]: version.id }
    if (cap === 'tts') voice.currentVersionId = version.id
    await saveVoiceLibrary(store, library)
    return { voiceId, capability: cap, versionId: version.id }
  }

  async function migrateVoicePaths(mapping) {
    if (!Array.isArray(mapping) || mapping.length === 0) return
    const map = new Map(mapping.map((item) => [path.resolve(item.from), path.resolve(item.to)]))
    const library = await readVoiceLibrary(store)
    let changed = false
    for (const voice of library.voices) {
      for (const version of voice.versions) {
        if (version.modelPath && map.has(path.resolve(version.modelPath))) {
          version.modelPath = map.get(path.resolve(version.modelPath))
          changed = true
        }
        if (version.indexPath && map.has(path.resolve(version.indexPath))) {
          version.indexPath = map.get(path.resolve(version.indexPath))
          changed = true
        }
      }
    }
    if (changed) await saveVoiceLibrary(store, library)
  }

  async function migrateSessionData(fromRoots, toRoot, sessionId) {
    if (!SESSION_RE.test(sessionId)) return []
    const moved = []
    for (const from of Array.isArray(fromRoots) ? fromRoots : []) {
      if (!from || path.resolve(from) === path.resolve(toRoot)) continue
      const source = rvcDir(from, sessionId)
      const target = rvcDir(toRoot, sessionId)
      if (!(await fs.stat(source).catch(() => undefined))) continue
      await fs.mkdir(target, { recursive: true })
      const merge = await mergeRvcDirectory(source, target)
      if (merge.failed.length === 0) {
        await fs.rm(source, { recursive: true, force: true }).catch(() => undefined)
        moved.push({ from: source, to: target })
      }
    }
    return moved
  }

  function isBusy(sessionId) {
    return Boolean(active && (!sessionId || active.sessionId === sessionId))
  }

  async function requireEngine(engineStatus, capability) {
    if (!engineStatus.available) throw new RvcError('rvc-unavailable', engineStatus.message || 'RVC 尚未配置或不可用。', 409)
    if (!engineStatus.capabilities?.[capability]) {
      throw new RvcError('rvc-capability-missing', capabilityMessage(capability), 409)
    }
    return engineStatus
  }

  async function requireMedia(dataRoot, sessionId, id) {
    if (!MEDIA_RE.test(String(id))) throw new RvcError('bad-media-id', '素材 ID 无效。', 400)
    const index = await readMediaIndex(dataRoot, sessionId)
    const record = index.records.find((item) => item.id === id)
    if (!record) throw new RvcError('rvc-bad-media', '素材不存在，请重新上传。', 404)
    const file = path.join(rvcDir(dataRoot, sessionId), record.file)
    if (!(await fs.stat(file).catch(() => undefined))?.isFile()) throw new RvcError('rvc-bad-media', '素材文件不存在。', 404)
    return record
  }

  async function requireSingingVoice(voiceId, versionId) {
    const library = await readVoiceLibrary(store)
    const voice = library.voices.find((item) => item.id === voiceId)
    if (!voice) throw new RvcError('rvc-bad-voice', '请选择歌声音色。', 400)
    const requestedId = cleanText(versionId, 100)
    const current = voice.currentVersions?.['singing-vc']
    const findReady = (id) => voice.versions.find((item) =>
      item.id === id
      && item.status === 'ready'
      && item.capabilities.includes('singing-vc'))
    let version = requestedId ? findReady(requestedId) : findReady(current)
    if (!requestedId && !version) {
      version = voice.versions.find((item) => item.status === 'ready' && item.capabilities.includes('singing-vc'))
    }
    if (requestedId && !version) {
      throw new RvcError('rvc-bad-version', '指定的歌声音色版本不可用，请重新选择。', 409)
    }
    if (!version) throw new RvcError('rvc-bad-voice', '这个音色还没有可用的歌声音色版本，请先训练。', 409)
    return { voice, version }
  }

  async function resolveModelPath(status, value) {
    const candidate = cleanPath(value)
    if (!candidate) throw new RvcError('rvc-bad-model', '音色版本没有关联 RVC 模型。', 409)
    const allowed = [status.modelDir, status.previousModelDir, status.rvcRoot].filter(Boolean).map((item) => path.resolve(item))
    if (!allowed.some((root) => isInside(root, candidate))) {
      throw new RvcError('rvc-bad-model', '模型路径不在已配置的模型目录或 RVC 根目录内。', 403)
    }
    if (!(await fs.stat(candidate).catch(() => undefined))?.isFile()) {
      const fallback = path.join(status.modelDir, path.basename(candidate))
      if ((await fs.stat(fallback).catch(() => undefined))?.isFile()) return fallback
      throw new RvcError('rvc-bad-model', 'RVC 模型文件不存在，可能已被移动。', 404)
    }
    return candidate
  }

  async function resolveIndexPath(status, value, modelPath) {
    if (value) {
      const candidate = cleanPath(value)
      const allowed = [status.modelDir, status.previousModelDir, status.rvcRoot].filter(Boolean).map((item) => path.resolve(item))
      if (candidate && allowed.some((root) => isInside(root, candidate)) && (await fs.stat(candidate).catch(() => undefined))?.isFile()) {
        return candidate
      }
    }
    const stem = path.basename(modelPath, path.extname(modelPath))
    const local = path.join(path.dirname(modelPath), `${stem}.index`)
    return (await fs.stat(local).catch(() => undefined))?.isFile() ? local : ''
  }

  async function persistTask(dataRoot, sessionId, record) {
    record.updatedAt = new Date().toISOString()
    await withTaskLock(sessionId, async () => {
      const index = await readTaskIndex(dataRoot, sessionId)
      const next = [record, ...index.records.filter((item) => item.id !== record.id)]
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, MAX_TASK_COUNT)
      await writeTaskIndex(dataRoot, sessionId, next)
    })
  }

  function updateProgress(record, event) {
    if (!event) return
    if (event.phase) record.phase = cleanText(event.phase, 80) || record.phase
    if (Number.isFinite(Number(event.progress))) record.progress = Math.max(0, Math.min(1, Number(event.progress)))
  }

  function activeUsesMedia(sessionId, id) {
    if (!active || active.sessionId !== sessionId) return false
    return active.record.inputId === id
      || active.record.instrumentalId === id
      || (active.record.sampleIds || []).includes(id)
  }

  return {
    status,
    saveConfig,
    saveModelDir,
    modelStorage,
    media,
    importMedia,
    removeMedia,
    mediaFile,
    startSeparate,
    startCover,
    startTrain,
    tasks,
    cancel,
    remove,
    audioFile,
    voices,
    selectVersion,
    migrateVoicePaths,
    migrateSessionData,
    isBusy,
    engine,
  }

  async function withMediaLock(sessionId, action) {
    return withLock(mediaLocks, sessionId, action)
  }

  async function withTaskLock(sessionId, action) {
    return withLock(taskLocks, sessionId, action)
  }

  function withStartLock(action) {
    const run = startGate.then(action)
    startGate = run.then(() => undefined, () => undefined)
    return run
  }
}

function rvcDir(dataRoot, sessionId) {
  return path.join(dataRoot, 'sessions', sessionId, 'rvc')
}

function mediaDir(dataRoot, sessionId) {
  return path.join(rvcDir(dataRoot, sessionId), 'media')
}

function tasksDir(dataRoot, sessionId) {
  return path.join(rvcDir(dataRoot, sessionId), 'tasks')
}

async function readMediaIndex(dataRoot, sessionId) {
  const data = await readJsonFile(path.join(rvcDir(dataRoot, sessionId), 'media.json'))
  const records = Array.isArray(data?.records)
    ? data.records.filter((item) => item && MEDIA_RE.test(String(item.id)) && typeof item.file === 'string')
    : []
  return { schemaVersion: 1, records: records.slice(0, MAX_MEDIA_COUNT) }
}

async function writeMediaIndex(dataRoot, sessionId, records) {
  await writeJsonAtomic(path.join(rvcDir(dataRoot, sessionId), 'media.json'), {
    schemaVersion: 1,
    records: records.slice(0, MAX_MEDIA_COUNT),
  })
}

async function readTaskIndex(dataRoot, sessionId) {
  const data = await readJsonFile(path.join(rvcDir(dataRoot, sessionId), 'tasks.json'))
  const records = Array.isArray(data?.records)
    ? data.records.filter((item) => item && MEDIA_RE.test(String(item.id)))
    : []
  return { schemaVersion: 1, records: records.slice(0, MAX_TASK_COUNT) }
}

async function writeTaskIndex(dataRoot, sessionId, records) {
  await writeJsonAtomic(path.join(rvcDir(dataRoot, sessionId), 'tasks.json'), {
    schemaVersion: 1,
    records: records.slice(0, MAX_TASK_COUNT),
  })
}

function withLock(locks, key, action) {
  const previous = locks.get(key) || Promise.resolve()
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const queued = previous.then(() => gate)
  locks.set(key, queued)
  return previous.catch(() => undefined).then(async () => {
    try {
      return await action()
    } finally {
      release()
      if (locks.get(key) === queued) locks.delete(key)
    }
  })
}

async function writeStream(stream, target, maxBytes) {
  if (!stream) throw new RvcError('empty-body', '没有收到音频数据。', 400)
  const handle = await fs.open(target, 'wx')
  let total = 0
  try {
    if (typeof stream.getReader === 'function') {
      const reader = stream.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          total += value.byteLength
          if (total > maxBytes) throw new RvcError('too-large', '音频超过 500 MiB 上限。', 413)
          await handle.write(value)
        }
      } finally {
        await reader.cancel().catch(() => undefined)
        reader.releaseLock()
      }
    } else {
      for await (const chunk of stream) {
        const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        total += value.byteLength
        if (total > maxBytes) throw new RvcError('too-large', '音频超过 500 MiB 上限。', 413)
        await handle.write(value)
      }
    }
  } finally {
    await handle.close().catch(() => undefined)
  }
  return total
}

async function outputRecord(taskDir, file, kind, label) {
  const stat = await fs.stat(file).catch(() => undefined)
  if (!stat?.isFile()) return null
  let info
  try {
    info = inspectWav(await fs.readFile(file))
  } catch {
    info = undefined
  }
  return {
    kind,
    label,
    file: path.basename(file),
    bytes: stat.size,
    durationMs: info?.durationMs,
    sampleRate: info?.sampleRate,
    channels: info?.channels,
  }
}

function publicMedia(record) {
  return {
    id: record.id,
    title: record.title,
    name: record.name,
    bytes: record.bytes,
    createdAt: record.createdAt,
    extension: safeExtension(record.file),
  }
}

function publicTask(record) {
  if (!record) return null
  return {
    id: record.id,
    kind: record.kind,
    status: record.status,
    phase: record.phase,
    progress: Math.max(0, Math.min(1, Number(record.progress) || 0)),
    inputId: record.inputId,
    inputTitle: record.inputTitle,
    instrumentalId: record.instrumentalId || '',
    instrumentalTitle: record.instrumentalTitle || '',
    voiceId: record.voiceId,
    voiceName: record.voiceName,
    voiceVersionId: record.voiceVersionId,
    voiceVersionLabel: record.voiceVersionLabel,
    model: record.model,
    params: record.params || {},
    outputs: (record.outputs || []).map((item) => ({
      kind: item.kind,
      label: item.label,
      file: item.file,
      bytes: item.bytes,
      durationMs: item.durationMs,
      sampleRate: item.sampleRate,
      channels: item.channels,
      modelName: item.modelName,
      indexName: item.indexName,
    })),
    training: record.training || null,
    error: record.error,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

async function mergeRvcDirectory(source, target) {
  const sourceMedia = await readJsonFile(path.join(source, 'media.json'))
  const sourceTasks = await readJsonFile(path.join(source, 'tasks.json'))
  const targetMedia = await readJsonFile(path.join(target, 'media.json'))
  const targetTasks = await readJsonFile(path.join(target, 'tasks.json'))
  const media = {
    records: Array.isArray(sourceMedia?.records)
      ? sourceMedia.records.filter((item) => item && MEDIA_RE.test(String(item.id)) && typeof item.file === 'string')
      : [],
  }
  const tasks = {
    records: Array.isArray(sourceTasks?.records)
      ? sourceTasks.records.filter((item) => item && MEDIA_RE.test(String(item.id)))
      : [],
  }
  // Merge conservatively: copy each item whose id is not present.
  const knownMedia = new Set((targetMedia?.records || []).map((item) => item?.id))
  const knownTasks = new Set((targetTasks?.records || []).map((item) => item?.id))
  const copiedMedia = new Set()
  const copiedTasks = new Set()
  const failed = []
  for (const record of media.records) {
    if (knownMedia.has(record.id)) {
      copiedMedia.add(record.id)
      continue
    }
    try {
      await fs.cp(path.join(source, 'media', record.id), path.join(target, 'media', record.id), { recursive: true })
      copiedMedia.add(record.id)
      knownMedia.add(record.id)
    } catch (error) {
      failed.push({ kind: 'media', id: record.id, message: messageOf(error) })
    }
  }
  for (const record of tasks.records) {
    if (knownTasks.has(record.id)) {
      copiedTasks.add(record.id)
      continue
    }
    try {
      await fs.cp(path.join(source, 'tasks', record.id), path.join(target, 'tasks', record.id), { recursive: true })
      copiedTasks.add(record.id)
      knownTasks.add(record.id)
    } catch (error) {
      failed.push({ kind: 'task', id: record.id, message: messageOf(error) })
    }
  }
  await writeJsonAtomic(path.join(target, 'media.json'), {
    schemaVersion: 1,
    records: [
    ...(targetMedia?.records || []),
    ...media.records.filter((item) => copiedMedia.has(item.id)
      && !(targetMedia?.records || []).some((entry) => entry?.id === item.id)),
    ].slice(0, MAX_MEDIA_COUNT),
  })
  await writeJsonAtomic(path.join(target, 'tasks.json'), {
    schemaVersion: 1,
    records: [
    ...(targetTasks?.records || []),
    ...tasks.records.filter((item) => copiedTasks.has(item.id)
      && !(targetTasks?.records || []).some((entry) => entry?.id === item.id)),
    ].slice(0, MAX_TASK_COUNT),
  })
  return { failed }
}

function capabilityFor(kind) {
  return kind === 'dereverb' ? 'dereverb' : 'separate'
}

function capabilityMessage(capability) {
  if (capability === 'separate') return 'RVC 缺少人声/伴奏分离模型，请在 RVC 中安装 pymss 权重。'
  if (capability === 'dereverb') return 'RVC 缺少去混响模型，请在 RVC 中安装 pymss 权重。'
  if (capability === 'convert') return 'RVC 缺少 HuBERT 或 RMVPE 资产，无法翻唱。'
  if (capability === 'train') return 'RVC 缺少训练资产（HuBERT、RMVPE、预训练底模或 mute 样本）。'
  return 'RVC 能力不可用。'
}

function busyError(sessionId) {
  const same = active?.sessionId === sessionId
  return new RvcError('rvc-busy', same
    ? '已有一个 RVC 任务在运行，请等它完成或先取消。'
    : '另一个会话正在运行 RVC 任务，请稍后再试。', 409)
}

function cleanTrackKind(value) {
  const text = String(value || '').toLowerCase()
  if (['vocals', 'instrumental', 'noreverb', 'reverb', 'vocal', 'cover'].includes(text)) return text
  return ''
}

function trackLabel(kind) {
  return {
    vocals: '人声',
    instrumental: '伴奏',
    noreverb: '去混响',
    reverb: '混响',
    vocal: '转换人声',
    cover: '翻唱混音',
  }[kind] || kind
}

function sampleRateNumber(value) {
  return { '32k': 32000, '40k': 40000, '48k': 48000 }[value] || 0
}

function makeVoiceId(name, voices) {
  const base = String(name || 'rvc-voice').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'rvc-voice'
  let id = `${base}-${randomUUID().slice(0, 6)}`
  while (voices.some((item) => item.id === id)) id = `${base}-${randomUUID().slice(0, 6)}`
  return id
}

function sanitizeFile(value) {
  return String(value || 'rvc').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 60) || 'rvc'
}

function safeExtension(value) {
  const extension = path.extname(String(value || '')).toLowerCase()
  return AUDIO_EXTENSIONS.has(extension) ? extension : ''
}

function cleanFilename(value) {
  return typeof value === 'string' ? path.basename(value).replace(/[\u0000-\u001f]/g, '').slice(0, 180) : ''
}

function stripExtension(value) {
  return path.basename(String(value || '')).replace(/\.[^.]+$/, '').trim()
}

function cleanTitle(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 120) : ''
}

function cleanText(value, max) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

function cleanPath(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  return text && path.isAbsolute(text) ? path.resolve(text) : ''
}

function isInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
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
  return String(error?.message || error || '未知错误').slice(0, 800)
}

function assertSession(sessionId) {
  if (!SESSION_RE.test(String(sessionId))) throw new RvcError('bad-session', '会话 ID 无效。', 400)
}

export const __testing = {
  AUDIO_EXTENSIONS,
  MAX_MEDIA_BYTES,
  rvcDir,
  readMediaIndex,
  readTaskIndex,
}
