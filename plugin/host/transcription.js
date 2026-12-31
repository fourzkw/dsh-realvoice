import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { ASR_ENGINES, AsrError } from './asr-engine.js'
import { ASR_IDS, LOCAL_ASR } from './engine-registry.js'
import { extensions, sherpaAsr } from './model-catalog.js'
import { recordingWav } from './recording-wav.js'
import {
  readMeta, readTranscript, recordingDir, saveTranscript, saveTranscriptionStatus,
  transcriptionSummary, withRecordingLock,
} from './storage.js'
import { VoiceError } from './voice-profile.js'

const terminalPhases = ['done', 'failed', 'cancelled', 'interrupted']
const isActive = task => task && !terminalPhases.includes(task.phase)
const taskKey = (dataRoot, id) => path.join(dataRoot, id)

// One service per Host. Routes and chat tools share a job per library and recording.
export function createTranscriptionService({ speech, asr, changed, maxCanonicalBytes, messageOf }) {
  const tasks = new Map()

  function active(dataRoot, id) {
    if (id === undefined) return [...tasks.values()].find(task => task.dataRoot === dataRoot && isActive(task))
    const task = tasks.get(taskKey(dataRoot, id))
    return isActive(task) ? task : undefined
  }

  function retry(dataRoot, id, requestId) {
    const task = tasks.get(taskKey(dataRoot, id))
    if (task?.phase !== 'failed' || task.requestId !== requestId || task.engine === 'deepseek') {
      throw new VoiceError('recovery-stale', '原转写任务已变更，请刷新并重新选择。', 409)
    }
    return start(dataRoot, id, { engine: task.engine, language: task.language }, { requestId })
  }

  async function start(dataRoot, id, options, recovery) {
    const custom = await asr.custom(options?.engine)
    const engine = custom?.id || engineOf(options?.engine)
    if (!engine) throw new AsrError('bad-engine', '未知转写引擎。', 400)
    const meta = await readMeta(dataRoot, id)
    if (!meta) throw new AsrError('not-found', '当前录音库中没有找到这条录音。', 404)
    options?.signal?.throwIfAborted()

    const managed = custom?.managed || sherpaAsr.includes(engine)
    const local = engine === LOCAL_ASR.id || custom?.runtime === 'http'
    const language = engine === 'deepseek' || managed ? 'auto' : languageOf(options?.language)
    const controller = new AbortController()
    let recognizer
    if (managed) recognizer = await asr.managedRecognizer(engine, controller.signal)
    else if (local) recognizer = await asr.localRecognizer(controller.signal, custom)
    else if (engine === 'sensevoice' || engine === 'deepseek') recognizer = await speech.recognition(engine, controller.signal)
    options?.signal?.throwIfAborted()

    // Recheck after asynchronous setup. A competing request may have replaced
    // the failed task, or started a new one while the recognizer was loading.
    const key = taskKey(dataRoot, id)
    const existing = tasks.get(key)
    if (recovery?.requestId && (existing?.requestId !== recovery.requestId || existing.phase !== 'failed')) {
      throw new VoiceError('recovery-stale', '原转写任务已变更，请重新查询。', 409)
    }
    if (isActive(existing)) return { status: existing.phase, task: publicTask(existing) }
    if (existing) tasks.delete(key)
    const task = {
      requestId: randomUUID(), kind: 'transcribe', dataRoot, engine: recognizer?.engine || engine,
      language, recordingId: id, localOnly: options?.localOnly === true, controller, phase: 'preparing', progress: 0, startedAt: Date.now(),
    }
    const details = {
      providerId: recognizer ? recognizer.providerId : 'asr:' + engine,
      engineId: task.engine, engine: recognizer ? recognizer.name : custom?.name || engineLabel(engine), language,
    }
    tasks.set(key, task)
    void withRecordingLock(dataRoot, id, () => run(task, meta, details, recognizer, recovery))
    return { status: 'running', task: publicTask(task) }
  }

  async function run(task, meta, details, recognizer, recovery) {
    const { dataRoot, recordingId: id } = task
    // The recognizer signal also carries permission revocations and config changes.
    const signal = recognizer?.signal || task.controller.signal
    let transcript, file
    try {
      if (!(await readMeta(dataRoot, id))) throw new Error('当前录音库中没有找到这条录音。')
      const audioPath = path.join(recordingDir(dataRoot, id), 'audio.wav')
      // Validate the input before archiving a previously completed transcript.
      let wav, pieces
      if (recognizer) {
        signal.throwIfAborted()
        file = await fs.open(audioPath, 'r')
        wav = await recordingWav(file, maxCanonicalBytes)
        await recognizer.checkInput?.()
        pieces = await wav.segments(signal)
      } else {
        const stat = await fs.stat(audioPath).catch(() => undefined)
        if (!stat?.isFile()) throw new AsrError('asr-audio-missing', '找不到录音文件', 404)
      }
      transcript = await beginTranscript(dataRoot, id, details)
      if (recognizer) await transcribePieces(task, transcript, recognizer, wav, pieces)
      else await transcribeFile(task, transcript, asr, audioPath, meta.durationMs, task.localOnly || Boolean(recovery?.requestId))

      transcript.status = 'done'
      transcript.text = transcriptText(transcript)
      transcript.updatedAt = new Date().toISOString()
      await saveTranscript(dataRoot, id, transcript)
      task.phase = 'done'
      task.progress = 1
    } catch (error) {
      const status = signal.aborted ? 'cancelled' : 'failed'
      const detail = signal.aborted ? cancellationMessage(signal.reason) : messageOf(error)
      try {
        await saveFailure(task, transcript, details, status, detail)
      } catch (saveError) {
        console.error('[audio-workbench] transcription status save failed', saveError)
      }
      task.phase = status
      task.error = detail
      if (status === 'failed' && task.engine !== 'deepseek') recovery?.report?.(error, { requestId: task.requestId })
    } finally {
      changed?.()
      await file?.close()
    }
  }

  function cancel(dataRoot, id) {
    const task = active(dataRoot, id)
    if (!task) throw new AsrError('no-running-task', '没有正在运行的转写任务。', 409)
    task.controller.abort(new Error('cancelled'))
    return { ok: true, status: 'cancelling' }
  }

  async function state(dataRoot, id) {
    const meta = await readMeta(dataRoot, id)
    if (!meta) throw new AsrError('not-found', '当前录音库中没有找到这条录音。', 404)
    let transcript = await readTranscript(dataRoot, id)
    if (transcript?.status === 'running' && !active(dataRoot, id)) {
      transcript = await withRecordingLock(dataRoot, id, async () => {
        const current = await readTranscript(dataRoot, id)
        if (current?.status !== 'running' || active(dataRoot, id)) return current
        current.status = 'interrupted'
        current.error ||= '宿主重启，转写任务已中断，请重试。'
        current.updatedAt = new Date().toISOString()
        await saveTranscript(dataRoot, id, current)
        return current
      })
    }
    const status = transcript ? transcriptionSummary(transcript) : meta.transcription || { status: 'none' }
    return { transcript, status, task: publicTask(tasks.get(taskKey(dataRoot, id))) }
  }

  async function correct(dataRoot, id, input) {
    if (input?.segmentId === undefined || typeof input?.text !== 'string') throw new AsrError('bad-body', '请提供段落 ID 和校对文字。', 400)
    if (input.text.length > 8000) throw new AsrError('too-long', '校对文字超过 8000 字。', 413)
    if (active(dataRoot, id)) throw new AsrError('transcribe-busy', '录音正在转写。', 409)
    return withRecordingLock(dataRoot, id, async () => {
      input.signal?.throwIfAborted()
      if (active(dataRoot, id)) throw new AsrError('transcribe-busy', '录音正在转写。', 409)
      const meta = await readMeta(dataRoot, id)
      if (!meta) throw new AsrError('not-found', '当前录音库中没有找到这条录音。', 404)
      const transcript = await readTranscript(dataRoot, id)
      if (transcript?.status !== 'done') throw new AsrError('no-transcript', '请先完成转写。', 409)
      if (input.expectedRevision !== undefined && input.expectedRevision !== Number(transcript.revision || 1)) {
        throw new AsrError('transcript-conflict', '转写已更新，请刷新后重新校对。', 409)
      }
      const segment = transcript.segments.find((item) => item.id === String(input.segmentId))
      if (!segment) throw new AsrError('bad-segment', '没有找到这条段落。', 404)
      const text = input.text.trimEnd()
      segment.editedText = text.trim() === '' || text === segment.text ? null : text
      transcript.textRevision = Number(transcript.textRevision || transcript.revision || 1) + 1
      transcript.revision = Number(transcript.revision || 1) + 1
      transcript.text = transcriptText(transcript)
      transcript.updatedAt = new Date().toISOString()
      await saveTranscript(dataRoot, id, transcript)
      return transcript
    })
  }

  return {
    start, retry, cancel, state, correct,
    current: (dataRoot, id) => publicTask(active(dataRoot, id)),
    isBusy: roots => [...tasks.values()].some(task => isActive(task) && (!roots || roots.includes(task.dataRoot))),
    forget: (dataRoot, id) => tasks.delete(taskKey(dataRoot, id)),
    dispose() { for (const task of tasks.values()) task.controller.abort() },
  }
}

// Providers without timestamps use the Host's energy segmenter. An empty
// recording still produces a successful, empty version without timing fields.
async function transcribePieces(task, transcript, recognizer, wav, pieces) {
  const { service, providerId, signal } = recognizer
  if (service) await waitForProvider(service, providerId, signal, task)
  if (pieces.length === 0) return
  for (const [index, piece] of pieces.entries()) {
    signal.throwIfAborted()
    task.phase = `transcribing ${index + 1}/${pieces.length}`
    task.progress = index / pieces.length
    const result = await recognizer.transcribe(await wav.slice(piece.startMs, piece.endMs), task.language)
    transcript.segments.push({
      id: `seg-${index + 1}`, index, startMs: piece.startMs, endMs: piece.endMs,
      text: String(result?.text || '').trim(), editedText: null,
    })
  }
  signal.throwIfAborted()
  transcript.audioSeconds = Number(wav.seconds.toFixed(2))
  transcript.inferenceSeconds = Number(((Date.now() - task.startedAt) / 1000).toFixed(2))
}

// External engines return sentence timestamps for the whole file. Bound each
// segment to the recording duration even if the bridge decoded a longer clip.
async function transcribeFile(task, transcript, asr, audioPath, duration, localOnly) {
  task.phase = 'loading'
  const { signal } = task.controller
  const result = await asr.transcribe({
    audioPath, engine: task.engine, language: task.language, localOnly, signal,
    onProgress: (phase, progress) => {
      if (typeof phase === 'string' && phase) task.phase = phase
      if (Number.isFinite(progress)) task.progress = Math.max(0, Math.min(1, progress))
    },
  })
  signal.throwIfAborted()
  const durationMs = Number(duration) || 0
  transcript.segments = result.segments
    .map((segment, index) => ({
      id: `seg-${index + 1}`,
      index,
      startMs: Math.max(0, Math.round(segment.startMs)),
      endMs: durationMs > 0 ? Math.min(Math.round(segment.endMs), durationMs) : Math.round(segment.endMs),
      text: segment.text,
      editedText: null,
    }))
    .filter((segment) => segment.endMs > segment.startMs + 80)
  transcript.engine = result.model || transcript.engine
  transcript.audioSeconds = result.audioSeconds ?? null
  transcript.inferenceSeconds = result.inferenceSeconds ?? null
  transcript.device = result.deviceName || null
}

function cancellationMessage(reason) {
  if (reason?.code === 'local-asr-changed') return reason.message
  return '已取消'
}

async function saveFailure(task, transcript, details, status, error) {
  const { dataRoot, recordingId: id } = task
  const result = { status, error, updatedAt: new Date().toISOString() }
  if (transcript) return saveTranscript(dataRoot, id, Object.assign(transcript, result))
  // If validation failed before starting a new version, the task reports
  // the failure while the current transcript and its summary stay intact.
  if (await readTranscript(dataRoot, id)) return
  return saveTranscriptionStatus(dataRoot, id, { ...details, createdAt: new Date(task.startedAt).toISOString(), ...result })
}

async function beginTranscript(dataRoot, id, details) {
  const previous = await readTranscript(dataRoot, id)
  if (previous?.status === 'done') {
    const dir = recordingDir(dataRoot, id)
    await fs.writeFile(path.join(dir, 'transcript-' + Date.now() + '-' + randomUUID() + '.json'), JSON.stringify(previous, null, 2))
  }
  const now = new Date().toISOString()
  const transcript = {
    schemaVersion: 1, recordingId: id, ...details,
    revision: Number(previous?.revision || 0) + 1,
    textRevision: Number(previous?.textRevision || previous?.revision || 0) + 1,
    status: 'running', segments: [], text: '', createdAt: now, updatedAt: now,
  }
  await saveTranscript(dataRoot, id, transcript)
  return transcript
}

function transcriptText(transcript) {
  return transcript.segments.map((segment) => (segment.editedText == null ? segment.text : segment.editedText)).join('\n')
}

function publicTask(task) {
  if (!task) return null
  return {
    kind: task.kind,
    requestId: task.requestId,
    engine: task.engine || null,
    language: task.language || 'auto',
    phase: task.phase,
    progress: Math.max(0, Math.min(1, task.progress || 0)),
    error: task.error,
    startedAt: task.startedAt,
  }
}

export function engineOf(value) {
  const engine = String(value || 'sensevoice').trim().toLowerCase()
  if (engine === 'builtin') return 'sensevoice'
  return ASR_IDS.includes(engine) ? engine : null
}

function engineLabel(engine) {
  if (!engine || engine === 'sensevoice') return 'SenseVoiceSmall'
  if (engine === 'deepseek') return 'DeepSeek ASR'
  return extensions[engine]?.name || ASR_ENGINES.find((item) => item.id === engine)?.name || engine
}

function languageOf(value) {
  const language = String(value || 'auto')
  return ['auto', 'zh', 'en', 'ja', 'ko', 'yue'].includes(language) ? language : 'auto'
}

export async function waitForProvider(service, providerId, signal, task) {
  const deadline = Date.now() + 45 * 60 * 1000
  let attempted = false
  while (true) {
    signal.throwIfAborted()
    const provider = service.snapshot().providers.find((item) => item.id === providerId)
    if (!provider) throw new Error('语音识别服务已停用')
    const preparation = provider.preparation || { phase: 'ready' }
    if (preparation.phase === 'unavailable') throw new Error('识别服务暂不可用，请检查声音设置。')
    task.phase = preparation.phase
    if (preparation.phase === 'ready' || preparation.phase === 'standby') return
    if (providerId === 'deepseek-asr') throw new Error('DeepSeek 识别服务暂不可用。')
    if (['unprepared', 'cancelled', 'failed'].includes(preparation.phase)) {
      if (attempted && preparation.phase === 'failed') throw new Error('语音模型准备失败，请检查网络后重试。')
      if (attempted && preparation.phase === 'cancelled') throw new Error('语音模型准备已取消')
      attempted = true
      await service.prepare(providerId)
    } else if (preparation.phase === 'downloading' && preparation.totalBytes) {
      task.progress = Math.min(0.99, (preparation.completedBytes || 0) / preparation.totalBytes)
    }
    if (Date.now() > deadline) throw new Error('语音模型准备超时')
    await sleep(500, undefined, { signal }).catch(error => {
      signal.throwIfAborted()
      throw error
    })
  }
}
