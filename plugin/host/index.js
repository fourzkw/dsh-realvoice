/**
 * Host half of the audio workbench.
 *
 * - exact same-origin `/api/audio-workbench/*` routes (owner-only by Connection)
 * - each effective data directory is a recording library
 * - import accepts only canonical 16 kHz mono PCM16 WAV
 * - transcription reuses the official speech-to-text service with a private
 *   `audio-workbench-sensevoice` provider; paragraph timestamps come from an
 *   energy segmenter because the public Transcript type has none
 * - the main chat can read linked recordings and transcript pages
 * - exports render Markdown / TXT / SRT from the same persisted transcript
 * - synthesis history belongs to the library. Chat artifacts retain their origin.
 */
import { Readable } from 'node:stream'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { SAMPLE_RATE, BYTES_PER_SAMPLE } from './speech.js'
import { recordingWav } from './recording-wav.js'
import { renderMarkdown, renderSrt, renderTxt } from './export-formats.js'
import { createTtsService, TtsError } from './tts.js'
import { createNativeEngines } from './native-engines.js'
import { createMediaService } from './media-view.js'
import { createModelResources, modelControls } from './model-resources.js'
import { createVoiceProfile, VoiceError } from './voice-profile.js'
import { createOfficialSpeech, pickProviderId } from './official-speech.js'
import { registerVoiceRoutes } from './voice-routes.js'
import { createReferenceVoices } from './reference-voice.js'
import { TtsConfigError } from './tts-engine.js'
import { ASR_ENGINES, AsrError, createAsrEngine, describeAsrStatus } from './asr-engine.js'
import { createManagedModels } from './managed-models.js'
import { extensions, sherpaAsr } from './model-catalog.js'
import { createModelRegistry } from './model-registry.js'
import { ASR_IDS, LOCAL_ASR } from './engine-registry.js'
import { registerAudioWorkbenchTools } from './tools.js'
import { AUDIO_ATTACHMENT_ID, attachmentError, audioAttachments, isCanonicalWav, withCanonicalAttachment } from './attachment-audio.js'
import {
  RECORDING_RE, collectRecordings, createStore, ensureIgnored,
  patchTranscription, readMeta, readTranscript, recordingDir,
  resolveRoots, saveMeta, saveTranscript, validateDataDir, withRecordingLock, writeSettings,
} from './storage.js'

const MAX_IMPORT_BYTES = 500 * 1024 * 1024
const MAX_RECORDING_MS = 4 * 60 * 60 * 1000
const MAX_CANONICAL_BYTES = 44 + Math.ceil(MAX_RECORDING_MS / 1000) * SAMPLE_RATE * BYTES_PER_SAMPLE
const MAX_JSON_BYTES = 2 * 1024 * 1024
const SESSION_RE = /^[A-Za-z0-9_-]{1,100}$/

export const inject = ['connection']
export const IMPORT_LIMITS = Object.freeze({
  maxFileBytes: MAX_IMPORT_BYTES,
  maxDurationMs: MAX_RECORDING_MS,
  maxCanonicalBytes: MAX_CANONICAL_BYTES,
})

export function apply(ctx, config = {}) {
  return registerWorkbench(ctx, config)
}

// The plugin entry always uses the system probe. Tests with simulated engines
// can supply readings without changing the Host configuration or memory policy.
export function registerWorkbench(ctx, config, probe) {
  const store = createStore(config)
  store.resources = createModelResources(store, probe)
  store.registry = createModelRegistry(store)
  const tasks = new Map()
  const profile = createVoiceProfile(store, () => ctx.get?.('realVoiceIntegration')?.output?.())
  const speech = createOfficialSpeech(ctx, profile, store.resources)
  const references = createReferenceVoices(store)
  store.managed = createManagedModels(store, references)
  const media = createMediaService(ctx, { store, speech, profile, waitForProvider, config, limits: IMPORT_LIMITS })
  const tts = createTtsService({ store, config, speech, profile, references })
  const asr = createAsrEngine({ store, config, profile })
  const models = modelControls({ store, media, tts, asr, profile })
  const engines = createNativeEngines({ store, speech, tts, asr, profile, models, waitForProvider })
  ctx.provide?.('realVoiceEngines', engines)
  ctx.effect(() => () => {
    engines.warmups.dispose()
    store.resources.dispose()
    for (const task of tasks.values()) task.controller?.abort()
    media.dispose()
    tts.dispose()
    store.managed.dispose()
    references.dispose()
    asr.dispose()
  }, 'audio-workbench.jobs')

  ctx.effect(() => registerAudioWorkbenchTools(ctx, {
    store, tts, asr, speech, media, profile, models,
    importAttachment: (call, id, signal) => importSessionAttachment(ctx, call, id, signal, config.ffmpegCommand, store),
    start: (dataRoot, id, options, recovery) => requestTranscription(speech, dataRoot, tasks, asr, id, options, recovery),
    transcription: (dataRoot, id) => transcriptionState(dataRoot, tasks, id),
    cancel: (dataRoot, id) => cancelTranscription(dataRoot, tasks, id),
    correct: (dataRoot, id, input) => correctSegment(dataRoot, tasks, id, input),
  }), 'audio-workbench.tools')

  // The library is selected by the user, never by the foreground conversation.
  const rooted = (handler, extra) => async (request) => {
    const roots = await resolveRoots(store)
    return extra === undefined ? handler(ctx, roots.effective, request) : handler(ctx, roots.effective, extra, request)
  }

  ctx.effect(() => {
    const disposers = []
    const route = (path, methods, requestBody, handler) => {
      // DSH authenticates the connection. Validate an explicitly scoped request
      // before any handler can treat an invalid or closed session as the workbench.
      const fetch = async request => {
        const params = new URL(request.url).searchParams
        if (params.has('sessionId')) {
          const id = sessionOf(request)
          if (!id || params.getAll('sessionId').length !== 1 || !hasSession(ctx, id)) {
            return json({ error: 'unknown-session' }, 404)
          }
        }
        return handler(request)
      }
      disposers.push(ctx.connection.fetch.register({ path, methods, requestBody, fetch }))
    }
    try {
      route('/api/audio-workbench/health', ['GET'], 'buffered', async () => json({ ok: true, version: 7 }))
      registerVoiceRoutes({ ctx, store, route, profile, media, speech, tts, asr, models, references, json, readJson, sessionOf, waitForProvider })
      route('/api/audio-workbench/settings', ['GET', 'POST'], 'buffered', (request) => settingsRoute(ctx, store, tts, tasks, request))
      route('/api/audio-workbench/settings/picker', ['POST'], 'buffered', (request) => pickRoute(ctx, store, request))
      route('/api/audio-workbench/recordings', ['GET'], 'buffered', (request) => listRoute(ctx, store, request))
      route('/api/audio-workbench/recordings/import', ['POST'], 'streaming', rooted(importRoute))
      route('/api/audio-workbench/recordings/delete', ['POST'], 'buffered', rooted(deleteRoute, { tasks, media }))
      route('/api/audio-workbench/audio', ['GET', 'HEAD'], 'buffered', rooted(handleAudio))
      route('/api/audio-workbench/transcribe', ['POST'], 'buffered', rooted((context, dataRoot, taskMap, request) => transcribeRoute(context, dataRoot, taskMap, asr, speech, request), tasks))
      route('/api/audio-workbench/transcribe/cancel', ['POST'], 'buffered', rooted(cancelTranscribeRoute, tasks))
      route('/api/audio-workbench/transcript', ['GET'], 'buffered', rooted(transcriptRoute, tasks))
      route('/api/audio-workbench/segment', ['POST'], 'buffered', rooted(segmentRoute, tasks))
      route('/api/audio-workbench/export', ['GET'], 'buffered', rooted(exportRoute))
      route('/api/audio-workbench/speech', ['GET'], 'buffered', rooted((context, dataRoot, taskMap, request) => speechRoute(context, dataRoot, taskMap, asr, speech, request), tasks))
      route('/api/audio-workbench/speech/prepare', ['POST'], 'buffered', rooted(prepareSpeechRoute, speech))
      route('/api/audio-workbench/asr', ['GET'], 'buffered', (request) => asrStatusRoute(ctx, asr, request))
      route('/api/audio-workbench/asr/check', ['POST'], 'buffered', (request) => asrStatusRoute(ctx, asr, request, true))
      route('/api/audio-workbench/asr/warmup', ['POST'], 'buffered', (request) => asrWarmupRoute(ctx, asr, models, request))
      route('/api/audio-workbench/asr/config', ['POST'], 'buffered', (request) => asrConfigRoute(ctx, asr, request))
      route('/api/audio-workbench/asr/models', ['GET', 'POST'], 'buffered', (request) => asrModelsRoute(ctx, asr, tasks, request))
      route('/api/audio-workbench/session-audio', ['GET'], 'buffered', (request) => sessionAudioRoute(ctx, store, request))
      route('/api/audio-workbench/session-audio/file', ['GET'], 'buffered', (request) => sessionAudioFileRoute(ctx, request))
      route('/api/audio-workbench/tts', ['GET'], 'buffered', (request) => ttsStatusRoute(ctx, tts, request))
      route('/api/audio-workbench/tts/check', ['POST'], 'buffered', (request) => ttsCheckRoute(ctx, tts, request))
      route('/api/audio-workbench/tts/config', ['POST'], 'buffered', (request) => ttsConfigRoute(ctx, tts, request))
      route('/api/audio-workbench/tts/history', ['GET'], 'buffered', rooted(ttsHistoryRoute, tts))
      route('/api/audio-workbench/tts/synthesize', ['POST'], 'buffered', rooted(ttsSynthesizeRoute, tts))
      route('/api/audio-workbench/tts/cancel', ['POST'], 'buffered', rooted(ttsCancelRoute, tts))
      route('/api/audio-workbench/tts/delete', ['POST'], 'buffered', rooted(ttsDeleteRoute, tts))
      route('/api/audio-workbench/tts/audio', ['GET', 'HEAD'], 'buffered', rooted(ttsAudioRoute, tts))
      route('/api/audio-workbench/voices', ['GET'], 'buffered', (request) => voicesRoute(ctx, tts, request))
    } catch (error) {
      for (const dispose of disposers) void dispose()
      throw error
    }
    return () => Promise.all(disposers.map((dispose) => dispose())).then(() => undefined)
  }, 'audio-workbench.routes')
}

// ---------------------------------------------------------------------------
// Routes

async function listRoute(ctx, store, request) {
  try {
    const sessionId = sessionOf(request)
    const roots = await resolveRoots(store)
    const recordings = (await collectRecordings(roots.effective)).map((item) => publicRecording(item, sessionId))
    return json({
      recordings,
      root: {
        path: roots.effective,
        source: roots.source,
        custom: Boolean(roots.custom),
        defaultPath: roots.bootstrap,
      },
    })
  } catch (error) {
    console.error('[audio-workbench] list request failed', error)
    return json({ error: 'internal-error' }, 500)
  }
}

async function settingsRoute(ctx, store, tts, tasks, request) {
  try {
    const before = await resolveRoots(store)
    if (request.method === 'GET') return json(settingsPayload(ctx, before))
    const body = await readJson(request)
    if (typeof body?.dataDir !== 'string' || Object.keys(body).length !== 1) {
      return json({ error: 'invalid-directory' }, 400)
    }
    if (tts.isBusy()) {
      return json({ error: 'tts-busy', message: '有合成任务正在运行，请先取消或等它完成再切换目录。' }, 409)
    }

    const check = await validateDataDir(body?.dataDir)
    if (!check.ok) return json({ error: check.error }, 400)

    if (libraryIsTranscribing(tasks, [before.effective, check.value || before.bootstrap])) {
      return json({ error: 'transcribe-busy', message: '有录音正在转写，请等任务结束后再切换目录。' }, 409)
    }

    await writeSettings(store, check.value)
    const after = await resolveRoots(store)
    await ensureIgnored(after.effective)
    return json(settingsPayload(ctx, after))
  } catch (error) {
    console.error('[audio-workbench] settings failed', error)
    return json({ error: 'internal-error' }, 500)
  }
}

async function pickRoute(ctx, store, request) {
  try {
    const capability = pickerCapability(ctx)
    if (!capability) return json({ error: 'picker-unavailable' }, 404)
    if (capability.kind !== 'native') return json({ error: 'picker-deferred', kind: capability.kind }, 409)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5 * 60 * 1000)
    try {
      const picked = await capability.pick(controller.signal)
      if (picked === null || picked === undefined) return json({ ok: true, path: null })
      const value = String(picked)
      if (!path.isAbsolute(value)) return json({ error: 'path-not-absolute' }, 400)
      return json({ ok: true, path: path.resolve(value) })
    } finally {
      clearTimeout(timer)
    }
  } catch (error) {
    if (error?.name === 'AbortError') return json({ error: 'picker-timeout' }, 408)
    console.error('[audio-workbench] directory picker failed', error)
    return json({ error: 'picker-failed', message: messageOf(error) }, 500)
  }
}

async function importRoute(ctx, dataRoot, request) {
  try {
    const sessionId = sessionOf(request)
    const url = new URL(request.url)
    const attachmentId = url.searchParams.get('attachmentId') || ''
    const save = () => importRecording(dataRoot, sessionId, {
      body: request.body, signal: request.signal, headers: request.headers,
      title: url.searchParams.get('title'), attachmentId,
    })
    if (!attachmentId) return await save()
    if (!sessionId) return json({ error: 'unknown-session' }, 404)
    const session = ctx.get('sessions')?.get(sessionId)
    if (!AUDIO_ATTACHMENT_ID.test(attachmentId) || !audioAttachments(session, attachmentId).length) {
      return json({ error: 'attachment-not-found' }, 404)
    }
    return await withAttachmentImport(dataRoot, sessionId, attachmentId, async (existing) => {
      if (!existing) return save()
      void request.body?.cancel().catch(() => undefined)
      return json(publicRecording(existing, sessionId), 200)
    })
  } catch (error) {
    console.error('[audio-workbench] import request failed', error)
    return json({ error: 'internal-error' }, 500)
  }
}

function withAttachmentImport(dataRoot, sessionId, attachmentId, use) {
  return withRecordingLock(dataRoot, `attachment:${sessionId}:${attachmentId}`, async () => {
    const existing = (await collectRecordings(dataRoot)).find((item) =>
      item.attachmentId === attachmentId && item.attachmentSessionId === sessionId)
    return use(existing)
  })
}

async function importSessionAttachment(ctx, { dataRoot, session, sessionId }, id, signal, ffmpeg, store) {
  if (!AUDIO_ATTACHMENT_ID.test(id)) throw attachmentError('bad-attachment-id', '附件 ID 无效。', 400)
  const ref = audioAttachments(session, id)[0]
  if (!ref) throw attachmentError('attachment-not-found', '当前会话没有找到这份音频附件。', 404)
  return withAttachmentImport(dataRoot, sessionId, id, async (existing) => {
    signal?.throwIfAborted()
    if (existing) return publicRecording(existing, sessionId)
    return withCanonicalAttachment({ store, attachments: ctx.get('attachments'), ref, signal, limits: IMPORT_LIMITS, ffmpeg }, async (body, bytes) => {
      const response = await importRecording(dataRoot, sessionId, {
        body, signal, headers: new Headers({ 'content-length': String(bytes) }), title: ref.name, attachmentId: id,
      })
      const result = await response.json()
      if (!response.ok) throw attachmentError(result.error, '无法将附件导入录音库。', response.status)
      return result
    })
  })
}

async function deleteRoute(ctx, dataRoot, { tasks, media }, request) {
  try {
    const body = await readJson(request)
    const id = String(body?.id || '')
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-recording-id' }, 400)
    if (activeTranscription(tasks, dataRoot, id)) return json({ error: 'transcribe-busy', message: '请先停止这条录音的转写。' }, 409)
    return await withRecordingLock(dataRoot, id, async () => {
      if (!(await readMeta(dataRoot, id))) return json({ error: 'not-found' }, 404)
      media.forget(dataRoot, id)
      await fs.rm(recordingDir(dataRoot, id), { recursive: true, force: true })
      tasks.delete(transcriptionKey(dataRoot, id))
      return json({ ok: true, id })
    })
  } catch (error) {
    console.error('[audio-workbench] delete failed', error)
    return json({ error: 'internal-error' }, 500)
  }
}

async function handleAudio(ctx, dataRoot, request) {
  try {
    const url = new URL(request.url)
    const id = url.searchParams.get('id') || ''
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-recording-id' }, 400)
    if (!(await readMeta(dataRoot, id))) return json({ error: 'not-found' }, 404)
    const file = path.join(recordingDir(dataRoot, id), 'audio.wav')
    const stat = await fs.stat(file).catch(() => undefined)
    if (!stat || !stat.isFile()) return json({ error: 'not-found' }, 404)

    // Segment playback returns a self-contained WAV so the audio element can
    // seek to a paragraph without downloading the whole recording.
    const fromMs = Number(url.searchParams.get('fromMs') || '0')
    const toMs = Number(url.searchParams.get('toMs') || '0')
    if (Number.isFinite(fromMs) && Number.isFinite(toMs) && toMs > fromMs && fromMs >= 0) {
      const handle = await fs.open(file, 'r')
      const head = request.method === 'HEAD'
      let clip
      try {
        const wav = await recordingWav(handle, MAX_CANONICAL_BYTES)
        clip = await wav.slice(fromMs, toMs, head)
      } finally { await handle.close() }
      if (!clip) return json({ error: 'bad-range' }, 400)
      return new Response(head ? null : clip, {
        status: 200,
        headers: {
          'content-type': 'audio/wav',
          'cache-control': 'private, max-age=0, must-revalidate',
          'content-length': String(clip.length),
        },
      })
    }

    return serveFile(request, file, 'audio/wav')
  } catch (error) {
    console.error('[audio-workbench] audio request failed', error)
    return json({ error: 'internal-error' }, 500)
  }
}

async function transcribeRoute(ctx, dataRoot, tasks, asr, speech, request) {
  try {
    const body = await readJson(request)
    const id = String(body?.id || '')
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-recording-id' }, 400)
    if (body.retryId !== undefined) {
      const task = tasks.get(transcriptionKey(dataRoot, id))
      if (!task || task.phase !== 'failed' || task.requestId !== body.retryId || task.engine === 'deepseek') {
        throw new VoiceError('recovery-stale', '原转写任务已变更，请刷新并重新选择。', 409)
      }
      return json(await requestTranscription(speech, dataRoot, tasks, asr, id,
        { engine: task.engine, language: task.language }, { requestId: task.requestId }), 202)
    }
    return json(await requestTranscription(speech, dataRoot, tasks, asr, id, body), 202)
  } catch (error) {
    if (error instanceof AsrError || error instanceof VoiceError) return json({ error: error.code, message: error.message }, error.status)
    console.error('[audio-workbench] transcribe start failed', error)
    return json({ error: 'transcribe-failed', message: messageOf(error) }, 500)
  }
}

async function requestTranscription(speech, dataRoot, tasks, asr, id, options, recovery) {
  const language = languageOf(options?.language)
  const custom = await asr.custom(options?.engine)
  const engine = custom?.id || engineOf(options?.engine)
  if (!engine) throw new AsrError('bad-engine', '未知转写引擎。', 400)
  const meta = await readMeta(dataRoot, id)
  if (!meta) throw new AsrError('not-found', '当前录音库中没有找到这条录音。', 404)
  options?.signal?.throwIfAborted()
  const managed = custom?.managed || sherpaAsr.includes(engine)
  const local = engine === LOCAL_ASR.id || custom?.runtime === 'http'
  if (engine === 'sensevoice' || engine === 'deepseek' || local || managed) {
    const controller = new AbortController()
    const recognizer = managed ? await asr.managedRecognizer(engine, controller.signal)
      : local ? await asr.localRecognizer(controller.signal, custom)
      : await speech.recognition(engine, controller.signal)
    options?.signal?.throwIfAborted()
    return startTranscription(dataRoot, tasks, meta, engine === 'deepseek' || managed ? 'auto' : language, recognizer, controller, recovery)
  }
  return startExternalTranscription(asr, dataRoot, tasks, meta, { engine, language, name: custom?.name }, recovery)
}

async function cancelTranscribeRoute(ctx, dataRoot, tasks, request) {
  try {
    const body = await readJson(request)
    const id = String(body?.id || '')
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-recording-id' }, 400)
    return json(cancelTranscription(dataRoot, tasks, id))
  } catch (error) {
    if (error instanceof AsrError) return json({ error: error.code, message: error.message }, error.status)
    return json({ error: 'internal-error', message: messageOf(error) }, 500)
  }
}

function cancelTranscription(dataRoot, tasks, id) {
  const task = activeTranscription(tasks, dataRoot, id)
  if (!task) throw new AsrError('no-running-task', '没有正在运行的转写任务。', 409)
  task.controller.abort(new Error('cancelled'))
  return { ok: true, status: 'cancelling' }
}

async function transcriptRoute(ctx, dataRoot, tasks, request) {
  try {
    const url = new URL(request.url)
    const id = url.searchParams.get('id') || ''
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-recording-id' }, 400)
    return json(await transcriptionState(dataRoot, tasks, id))
  } catch (error) {
    if (error instanceof AsrError) return json({ error: error.code, message: error.message }, error.status)
    console.error('[audio-workbench] transcript read failed', error)
    return json({ error: 'internal-error' }, 500)
  }
}

async function transcriptionState(dataRoot, tasks, id) {
  const meta = await readMeta(dataRoot, id)
  if (!meta) throw new AsrError('not-found', '当前录音库中没有找到这条录音。', 404)
  let transcript = await readTranscript(dataRoot, id)
  if (transcript?.status === 'running' && !activeTranscription(tasks, dataRoot, id)) {
    transcript = await withRecordingLock(dataRoot, id, async () => {
      const current = await readTranscript(dataRoot, id)
      if (current?.status !== 'running' || activeTranscription(tasks, dataRoot, id)) return current
      current.status = 'interrupted'
      current.error ||= '宿主重启，转写任务已中断，请重试。'
      current.updatedAt = new Date().toISOString()
      await saveTranscript(dataRoot, id, current)
      await patchTranscription(dataRoot, id, { status: current.status, error: current.error, updatedAt: current.updatedAt })
      return current
    })
  }
  const status = transcript?.status === 'interrupted'
    ? { ...meta.transcription, status: transcript.status, error: transcript.error }
    : meta.transcription || { status: 'none' }
  return { transcript, status, task: publicTask(tasks.get(transcriptionKey(dataRoot, id))) }
}

async function segmentRoute(ctx, dataRoot, tasks, request) {
  try {
    const sessionId = sessionOf(request)
    const body = await readJson(request)
    if (body?.sessionId !== undefined && body.sessionId !== sessionId) return json({ error: 'bad-session' }, 400)
    const id = String(body?.recordingId || body?.id || '')
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-recording-id' }, 400)
    return json({ transcript: await correctSegment(dataRoot, tasks, id, body) })
  } catch (error) {
    if (error instanceof AsrError) return json({ error: error.code, message: error.message }, error.status)
    console.error('[audio-workbench] segment edit failed', error)
    return json({ error: 'internal-error', message: messageOf(error) }, 500)
  }
}

async function correctSegment(dataRoot, tasks, id, input) {
  if (input?.segmentId === undefined || typeof input?.text !== 'string') throw new AsrError('bad-body', '请提供段落 ID 和校对文字。', 400)
  if (input.text.length > 8000) throw new AsrError('too-long', '校对文字超过 8000 字。', 413)
  if (activeTranscription(tasks, dataRoot, id)) throw new AsrError('transcribe-busy', '录音正在转写。', 409)
  return withRecordingLock(dataRoot, id, async () => {
    input.signal?.throwIfAborted()
    if (activeTranscription(tasks, dataRoot, id)) throw new AsrError('transcribe-busy', '录音正在转写。', 409)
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
    meta.transcription = { ...meta.transcription, textRevision: transcript.textRevision, updatedAt: transcript.updatedAt }
    await saveMeta(dataRoot, id, meta)
    return transcript
  })
}

async function exportRoute(ctx, dataRoot, request) {
  try {
    const url = new URL(request.url)
    const id = url.searchParams.get('id') || ''
    const format = (url.searchParams.get('format') || 'md').toLowerCase()
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-recording-id' }, 400)
    if (!['md', 'txt', 'srt'].includes(format)) return json({ error: 'bad-format' }, 400)
    const meta = await readMeta(dataRoot, id)
    if (!meta) return json({ error: 'not-found' }, 404)
    const transcript = await readTranscript(dataRoot, id)
    if (transcript?.status !== 'done') return json({ error: 'no-transcript' }, 409)
    const text = format === 'srt' ? renderSrt(transcript) : format === 'md' ? renderMarkdown(meta, transcript) : renderTxt(meta, transcript)
    const extension = format
    const base = sanitizeFilename(meta.title || 'recording')
    return new Response(text, {
      status: 200,
      headers: {
        'content-type': format === 'srt' ? 'application/x-subrip; charset=utf-8' : 'text/plain; charset=utf-8',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${base}.${extension}`)}`,
        'cache-control': 'no-store',
      },
    })
  } catch (error) {
    console.error('[audio-workbench] export failed', error)
    return json({ error: 'internal-error', message: messageOf(error) }, 500)
  }
}

async function speechRoute(ctx, dataRoot, tasks, asr, speech, request) {
  try {
    const snapshot = speech.snapshot()
    const providerId = pickProviderId(snapshot)
    const selected = new URL(request.url).searchParams.get('engine')
    const [external, local, cloud] = await Promise.all([asr.status(false, request.signal, { selected }), asr.localStatus(), speech.recognitionStatus()])
    const providers = snapshot
      ? snapshot.providers.map((provider) => ({
        id: provider.id,
        name: provider.name,
        location: provider.location,
        languages: provider.languages,
        preparation: provider.preparation,
      }))
      : []
    const builtin = providers.find((provider) => provider.id === providerId)
    const engines = [
      {
        id: 'sensevoice',
        name: builtin?.name || 'SenseVoiceSmall',
        variant: 'builtin',
        description: '内置 SenseVoiceSmall：最快、完全离线，术语和英文专名较弱。',
        languages: builtin?.languages || ['auto', 'zh', 'en', 'ja', 'ko', 'yue'],
        available: Boolean(providerId),
        builtin: true,
        reason: providerId ? null : '内置语音服务未加载',
        loaded: Boolean(providerId),
      },
      ...external.engines.map((engine) => ({ ...engine, builtin: false })),
      local,
      ...(cloud ? [cloud] : []),
    ]
    return json({
      available: engines.some(item => item.available),
      providerId,
      providers,
      engines,
      selection: snapshot?.selection ?? null,
      asr: {
        configured: external.configured,
        available: external.available,
        mode: external.mode,
        message: external.message,
        hint: external.hint,
        device: external.device,
        deviceName: external.deviceName,
        summary: describeAsrStatus(external),
      },
      task: publicTask([...tasks.values()].find((item) => item.dataRoot === dataRoot && !TERMINAL_TRANSCRIBE_PHASES.includes(item.phase))),
    })
  } catch (error) {
    console.error('[audio-workbench] speech status failed', error)
    return json({ available: false, providers: [], engines: [], error: messageOf(error) })
  }
}

async function asrStatusRoute(ctx, asr, request, force = false) {
  try {
    const status = await asr.status(force, request.signal, { probe: force || new URL(request.url).searchParams.get('probe') !== '0' })
    return json({ ok: true, ...status })
  } catch (error) {
    console.error('[audio-workbench] asr status failed', error)
    return json({ ok: false, error: 'asr-status-failed', message: messageOf(error) }, 500)
  }
}

async function asrWarmupRoute(ctx, asr, models, request) {
  try {
    const body = await readJson(request).catch(() => ({}))
    const engine = engineOf(body?.engine)
    if (!engine || engine === 'sensevoice') return json({ error: 'bad-engine' }, 400)
    const result = sherpaAsr.includes(engine) || await asr.isManaged(engine)
      ? await models('prepare', engine, request.signal)
      : await asr.warmup(engine, { signal: request.signal })
    return json({ ok: true, ...result })
  } catch (error) {
    if (error instanceof AsrError || error instanceof VoiceError) return json({ error: error.code, message: error.message }, error.status)
    console.error('[audio-workbench] asr warmup failed', error)
    return json({ error: 'asr-warmup-failed', message: messageOf(error) }, 500)
  }
}

async function asrConfigRoute(ctx, asr, request) {
  try {
    const body = await readJson(request).catch(() => ({}))
    const status = await asr.save(body && typeof body === 'object' ? body : {})
    return json({ ok: true, ...status })
  } catch (error) {
    if (error instanceof AsrError) return json({ error: error.code, message: error.message }, error.status)
    console.error('[audio-workbench] asr config failed', error)
    return json({ error: 'asr-config-failed', message: messageOf(error) }, 500)
  }
}

/**
 * Model directory for the external FunASR bridge: read where the weights
 * live, point them somewhere else, and move the already downloaded models.
 */
async function asrModelsRoute(ctx, asr, tasks, request) {
  try {
    if (request.method === 'GET') return json({ ok: true, ...(await asr.modelStorage()) })

    const body = await readJson(request).catch(() => ({}))
    const patch = body && typeof body === 'object' ? body : {}
    if (patch.migrate !== true) return json({ ok: true, ...(await asr.saveModelDir(patch.modelDir ?? '')) })

    if ([...tasks.values()].some((task) => !TERMINAL_TRANSCRIBE_PHASES.includes(task.phase))) {
      return json({ error: 'transcribe-busy', message: '有转写任务正在运行，请等任务结束后再迁移模型。' }, 409)
    }
    const status = await asr.status(false)
    if (status.mode === 'http' && (status.engines || []).some((item) => !item.managed && item.loaded)) {
      return json({
        error: 'asr-bridge-loaded',
        message: 'HTTP 常驻服务已把模型加载进内存，请先停止该服务再迁移，避免文件被占用。',
      }, 409)
    }
    const result = await asr.migrateModels({
      modelDir: patch.modelDir,
      from: patch.from === undefined ? undefined : patch.from,
    })
    return json({ ok: true, ...result })
  } catch (error) {
    if (error instanceof AsrError) return json({ error: error.code, message: error.message }, error.status)
    console.error('[audio-workbench] asr models failed', error)
    return json({ error: 'asr-models-failed', message: messageOf(error) }, 500)
  }
}

async function prepareSpeechRoute(ctx, dataRoot, speech, request) {
  try {
    const service = ctx.get('speechToText')
    if (!service) return json({ error: 'speech-unavailable' }, 503)
    const body = await readJson(request)
    const snapshot = service.snapshot()
    const providerId = pickProviderId(snapshot)
    if (!providerId || (body?.providerId && body.providerId !== providerId)) return json({ error: 'no-provider' }, 409)
    // An open microphone can wake a verified, cached worker. Only an explicit
    // preparation request may start a download or retry a failed installation.
    if (body?.warmOnly === true && snapshot.providers.find(p => p.id === providerId)?.preparation?.phase !== 'standby') {
      return json({ ok: true, providerId, skipped: true })
    }
    request.signal.throwIfAborted()
    await speech.prepare(service, providerId, request.signal)
    return json({ ok: true, providerId }, 202)
  } catch (error) {
    if (error instanceof VoiceError) return json({ error: error.code, message: error.message }, error.status)
    return json({ error: 'prepare-failed', message: messageOf(error) }, 500)
  }
}

// ---------------------------------------------------------------------------
// Text-to-speech and voices

async function ttsStatusRoute(ctx, tts, request) {
  try {
    const url = new URL(request.url)
    return json({ ok: true, ...(await tts.status(url.searchParams.get('refresh') === '1', url.searchParams.get('provider') || 'configured')) })
  } catch (error) {
    return ttsFailure(error, 'tts status')
  }
}

async function ttsCheckRoute(ctx, tts, request) {
  try {
    return json({ ok: true, ...(await tts.status(true, new URL(request.url).searchParams.get('provider') || 'configured')) })
  } catch (error) {
    return ttsFailure(error, 'tts check')
  }
}

async function ttsConfigRoute(ctx, tts, request) {
  let body
  try {
    body = await readJson(request)
  } catch (error) {
    return json({ error: 'tts-invalid-config', message: messageOf(error) }, 400)
  }
  try {
    return json({ ok: true, ...(await tts.saveConfig(body)) })
  } catch (error) {
    if (error instanceof TtsConfigError) return json({ error: error.code, message: error.message }, error.status)
    console.error('[audio-workbench] tts config write failed', error?.code || error?.name)
    return json({ error: 'tts-config-failed', message: '无法写入文本合成引擎配置，请检查数据目录权限。' }, 500)
  }
}

async function voicesRoute(ctx, tts, request) {
  try {
    const params = new URL(request.url).searchParams
    return json({ ok: true, ...(await tts.voices(params.get('provider') || 'configured', params.get('refresh') === '1')) })
  } catch (error) {
    return ttsFailure(error, 'voices')
  }
}

async function ttsHistoryRoute(ctx, dataRoot, tts, request) {
  try {
    const sessionId = new URL(request.url).searchParams.get('sessionId') || ''
    return json({ ok: true, records: await tts.history(dataRoot, sessionId) })
  } catch (error) {
    console.error('[audio-workbench] tts history failed', error)
    return json({ error: 'internal-error', message: messageOf(error) }, 500)
  }
}

async function ttsSynthesizeRoute(ctx, dataRoot, tts, request) {
  try {
    const sessionId = new URL(request.url).searchParams.get('sessionId') || ''
    const body = await readJson(request)
    const record = await tts.synthesize({ dataRoot, sessionId, input: body })
    return json({ record }, 202)
  } catch (error) {
    return ttsFailure(error, 'tts synthesize')
  }
}

async function ttsCancelRoute(ctx, dataRoot, tts, request) {
  try {
    const sessionId = sessionOf(request)
    const body = await readJson(request)
    const id = String(body?.id || '')
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-tts-id' }, 400)
    return json(await tts.cancel(dataRoot, sessionId, id))
  } catch (error) {
    return ttsFailure(error, 'tts cancel')
  }
}

async function ttsDeleteRoute(ctx, dataRoot, tts, request) {
  try {
    const sessionId = sessionOf(request)
    const body = await readJson(request)
    const id = String(body?.id || '')
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-tts-id' }, 400)
    return json(await tts.remove(dataRoot, sessionId, id))
  } catch (error) {
    return ttsFailure(error, 'tts delete')
  }
}

async function ttsAudioRoute(ctx, dataRoot, tts, request) {
  try {
    const url = new URL(request.url)
    const sessionId = url.searchParams.get('sessionId') || ''
    const id = url.searchParams.get('id') || ''
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-tts-id' }, 400)
    const found = await tts.audioFile(dataRoot, sessionId, id)
    if (!found) return json({ error: 'not-found' }, 404)
    const filename = url.searchParams.get('download') === '1' ? `${sanitizeFilename(found.record.title)}.wav` : undefined
    return serveFile(request, found.file, 'audio/wav', filename)
  } catch (error) {
    console.error('[audio-workbench] tts audio failed', error)
    return json({ error: 'internal-error', message: messageOf(error) }, 500)
  }
}

function ttsFailure(error, label) {
  if (error instanceof TtsError || error instanceof VoiceError) return json({ error: error.code, message: error.message }, error.status)
  console.error(`[audio-workbench] ${label} failed`, error)
  return json({ error: 'internal-error', message: messageOf(error) }, 500)
}

// ---------------------------------------------------------------------------
// Transcription

function checkTranscriptionRetry(existing, recovery) {
  if (recovery?.requestId && (existing?.requestId !== recovery.requestId || existing.phase !== 'failed')) {
    throw new VoiceError('recovery-stale', '原转写任务已变更，请重新查询。', 409)
  }
}

function startTranscription(dataRoot, tasks, meta, language, recognizer, controller, recovery) {
  const key = transcriptionKey(dataRoot, meta.id)
  const existing = tasks.get(key)
  checkTranscriptionRetry(existing, recovery)
  if (existing && !['done', 'failed', 'cancelled', 'interrupted'].includes(existing.phase)) {
    return { status: existing.phase, task: publicTask(existing) }
  }
  if (existing) tasks.delete(key)
  const { engine, name, providerId, service, signal } = recognizer
  const task = { key, requestId: randomUUID(), kind: 'transcribe', engine, language, dataRoot, recordingId: meta.id, controller, phase: 'preparing', progress: 0, startedAt: Date.now() }
  tasks.set(key, task)
  void withRecordingLock(dataRoot, meta.id, async () => {
    let transcript, file
    try {
      if (!(await readMeta(dataRoot, meta.id))) throw new Error('当前录音库中没有找到这条录音。')
      signal.throwIfAborted()
      const dir = recordingDir(dataRoot, meta.id)
      file = await fs.open(path.join(dir, 'audio.wav'), 'r')
      const wav = await recordingWav(file, MAX_CANONICAL_BYTES)
      await recognizer.checkInput?.()
      const pieces = await wav.segments(signal)
      transcript = await beginTranscript(dataRoot, meta.id, {
        providerId, language, engine: name, engineId: engine,
      })
      await patchTranscription(dataRoot, meta.id, { status: 'running', providerId, engine: name, engineId: engine, language, startedAt: new Date().toISOString() })

      if (service) await waitForProvider(service, providerId, signal, task)
      if (pieces.length === 0) {
        transcript.status = 'done'
        transcript.text = ''
        transcript.updatedAt = new Date().toISOString()
        await saveTranscript(dataRoot, meta.id, transcript)
        await patchTranscription(dataRoot, meta.id, { status: 'done', providerId, language, segmentCount: 0, updatedAt: transcript.updatedAt })
        task.phase = 'done'
        task.progress = 1
        return
      }

      for (let index = 0; index < pieces.length; index += 1) {
        signal.throwIfAborted()
        const piece = pieces[index]
        task.phase = `transcribing ${index + 1}/${pieces.length}`
        task.progress = index / pieces.length
        const result = await recognizer.transcribe(await wav.slice(piece.startMs, piece.endMs), language)
        transcript.segments.push({
          id: `seg-${index + 1}`,
          index,
          startMs: piece.startMs,
          endMs: piece.endMs,
          text: String(result?.text || '').trim(),
          editedText: null,
        })
        transcript.updatedAt = new Date().toISOString()
      }
      signal.throwIfAborted()
      transcript.status = 'done'
      transcript.text = transcriptText(transcript)
      transcript.audioSeconds = Number(wav.seconds.toFixed(2))
      transcript.inferenceSeconds = Number(((Date.now() - task.startedAt) / 1000).toFixed(2))
      transcript.updatedAt = new Date().toISOString()
      await saveTranscript(dataRoot, meta.id, transcript)
      await patchTranscription(dataRoot, meta.id, {
        status: 'done', providerId, language, segmentCount: transcript.segments.length,
        textRevision: transcript.textRevision, updatedAt: transcript.updatedAt,
      })
      task.phase = 'done'
      task.progress = 1
    } catch (error) {
      const cancelled = signal.aborted
      const detail = cancelled
        ? signal.reason?.code === 'cloud-disabled' ? '已撤销音频发送确认，转写已取消。'
          : signal.reason?.code === 'local-asr-changed' ? signal.reason.message : '已取消'
        : messageOf(error)
      try {
        await patchTranscription(dataRoot, meta.id, {
          status: cancelled ? 'cancelled' : 'failed',
          error: detail,
          updatedAt: new Date().toISOString(),
        })
        if (transcript) {
          transcript.status = cancelled ? 'cancelled' : 'failed'
          transcript.error = detail
          transcript.updatedAt = new Date().toISOString()
          await saveTranscript(dataRoot, meta.id, transcript)
        }
      } catch (saveError) {
        console.error('[audio-workbench] transcription status save failed', saveError)
      }
      task.phase = cancelled ? 'cancelled' : 'failed'
      task.error = detail
      if (!cancelled && engine !== 'deepseek') recovery?.report?.(error, { requestId: task.requestId })
    } finally { await file?.close() }
  })
  return { status: 'running', task: publicTask(task) }
}

async function waitForProvider(service, providerId, signal, task) {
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
    await sleep(500, signal)
  }
}

// ---------------------------------------------------------------------------
// External FunASR engines (SeACo-Paraformer / Fun-ASR-Nano)
//
// The bundled SenseVoice provider stays the default and keeps its energy
// segmenter. External engines return their own sentence segments with
// timestamps, so the Host only has to persist them.

function startExternalTranscription(asr, dataRoot, tasks, meta, options = {}, recovery) {
  const key = transcriptionKey(dataRoot, meta.id)
  const existing = tasks.get(key)
  checkTranscriptionRetry(existing, recovery)
  if (existing && !TERMINAL_TRANSCRIBE_PHASES.includes(existing.phase)) {
    return { status: existing.phase, task: publicTask(existing) }
  }
  if (existing) tasks.delete(key)
  const engine = options.engine
  const language = options.language || 'auto'
  const controller = new AbortController()
  const task = {
    key, requestId: randomUUID(), kind: 'transcribe', dataRoot, engine, language, recordingId: meta.id, controller,
    phase: 'preparing', progress: 0, startedAt: Date.now(),
  }
  tasks.set(key, task)
  void withRecordingLock(dataRoot, meta.id, async () => {
    let transcript
    try {
      if (!(await readMeta(dataRoot, meta.id))) throw new Error('当前录音库中没有找到这条录音。')
      const dir = recordingDir(dataRoot, meta.id)
      const audioPath = path.join(dir, 'audio.wav')
      const stat = await fs.stat(audioPath).catch(() => undefined)
      if (!stat || !stat.isFile()) throw new AsrError('asr-audio-missing', '找不到录音文件', 404)
      transcript = await beginTranscript(dataRoot, meta.id, {
        providerId: 'asr:' + engine, engineId: engine, engine: options.name || engineLabel(engine), language,
      })
      await patchTranscription(dataRoot, meta.id, {
        status: 'running',
        providerId: transcript.providerId,
        engine: transcript.engine,
        language,
        startedAt: new Date().toISOString(),
      })

      task.phase = 'loading'
      const result = await asr.transcribe({
        audioPath,
        engine,
        language,
        localOnly: Boolean(recovery?.requestId),
        signal: controller.signal,
        onProgress: (phase, progress) => {
          if (typeof phase === 'string' && phase) task.phase = phase
          if (typeof progress === 'number' && Number.isFinite(progress)) task.progress = Math.max(0, Math.min(1, progress))
        },
      })
      controller.signal.throwIfAborted()
      // The bridge clamps against its own decode length; also clamp against the
      // recording duration this plugin recorded, so a stale bridge cannot emit
      // segments past the audio the user is looking at.
      const durationMs = Number(meta.durationMs) || 0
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
      transcript.status = 'done'
      transcript.text = transcriptText(transcript)
      transcript.engine = result.model || transcript.engine
      transcript.audioSeconds = result.audioSeconds ?? null
      transcript.inferenceSeconds = result.inferenceSeconds ?? null
      transcript.device = result.deviceName || null
      transcript.updatedAt = new Date().toISOString()
      await saveTranscript(dataRoot, meta.id, transcript)
      await patchTranscription(dataRoot, meta.id, {
        status: 'done',
        providerId: transcript.providerId,
        engine: transcript.engine,
        language,
        segmentCount: transcript.segments.length,
        textRevision: transcript.textRevision,
        updatedAt: transcript.updatedAt,
      })
      task.phase = 'done'
      task.progress = 1
    } catch (error) {
      const cancelled = controller.signal.aborted
      const message = cancelled ? '已取消' : messageOf(error)
      try {
        await patchTranscription(dataRoot, meta.id, {
          status: cancelled ? 'cancelled' : 'failed',
          providerId: `asr:${engine}`,
          engine: engineLabel(engine),
          error: message,
          updatedAt: new Date().toISOString(),
        })
        if (transcript) {
          transcript.status = cancelled ? 'cancelled' : 'failed'
          transcript.error = message
          transcript.updatedAt = new Date().toISOString()
          await saveTranscript(dataRoot, meta.id, transcript)
        }
      } catch (saveError) {
        console.error('[audio-workbench] external transcription status save failed', saveError)
      }
      task.phase = cancelled ? 'cancelled' : 'failed'
      task.error = message
      if (!cancelled) recovery?.report?.(error, { requestId: task.requestId })
    }
  })
  return { status: 'running', task: publicTask(task) }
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

const TERMINAL_TRANSCRIBE_PHASES = ['done', 'failed', 'cancelled', 'interrupted']

// ---------------------------------------------------------------------------
// Data directory and recording import

function settingsPayload(ctx, roots) {
  const capability = pickerCapability(ctx)
  return {
    ok: true,
    version: 6,
    bootstrap: roots.bootstrap,
    defaultPath: roots.bootstrap,
    custom: roots.custom || null,
    effective: { path: roots.effective, source: roots.source, custom: Boolean(roots.custom) },
    picker: capability ? capability.kind : null,
    menu: capability?.menu === true,
  }
}

function pickerCapability(ctx) {
  try {
    const picker = ctx.get('directoryPicker')
    const capability = picker?.capability?.()
    return capability && typeof capability === 'object' ? capability : null
  } catch {
    return null
  }
}

async function importRecording(dataRoot, sessionId, { body, signal, headers, title: rawTitle, attachmentId }) {
  const title = cleanTitle(rawTitle)
  const id = randomUUID()
  const dir = recordingDir(dataRoot, id)
  const declared = Number(headers.get('content-length') || '0')
  const declaredLimit = limitResponse(declared)
  if (declaredLimit) return declaredLimit
  if (!body) return json({ error: 'empty-body' }, 400)

  try {
    await ensureIgnored(dataRoot)
    await fs.mkdir(dir, { recursive: true })
  } catch (error) {
    console.error('[audio-workbench] cannot use data directory', dataRoot, error)
    return json({ error: 'data-dir-unwritable', message: `无法写入数据目录：${dataRoot}` }, 507)
  }

  const partial = path.join(dir, '.audio.part')
  const reader = body.getReader()
  let total = 0
  let handle
  try {
    handle = await fs.open(partial, 'wx')
    while (true) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      const streamedLimit = limitResponse(total)
      if (streamedLimit) {
        await handle.close()
        handle = undefined
        await fs.rm(dir, { recursive: true, force: true })
        return streamedLimit
      }
      await handle.write(value)
    }
    await handle.close()
    handle = undefined

    const header = Buffer.alloc(44)
    const probe = await fs.open(partial, 'r')
    try {
      const { bytesRead } = await probe.read(header, 0, 44, 0)
      if (bytesRead < 44) {
        await fs.rm(dir, { recursive: true, force: true })
        return json({ error: 'invalid-wav' }, 415)
      }
    } finally {
      await probe.close()
    }
    const dataBytes = total - 44
    if (!isCanonicalWav(header, dataBytes)) {
      await fs.rm(dir, { recursive: true, force: true })
      return json({ error: 'invalid-wav' }, 415)
    }

    const frames = dataBytes / BYTES_PER_SAMPLE
    const durationMs = Math.round((frames / SAMPLE_RATE) * 1000)
    if (durationMs > MAX_RECORDING_MS) {
      await fs.rm(dir, { recursive: true, force: true })
      return json({ error: 'audio-too-long' }, 413)
    }
    await fs.rename(partial, path.join(dir, 'audio.wav'))
    let peaks = parsePeaks(headers.get('x-audio-peaks'))
    if (peaks.length === 0) {
      const file = await fs.open(path.join(dir, 'audio.wav'), 'r')
      try {
        const wav = await recordingWav(file, MAX_CANONICAL_BYTES)
        peaks = await wav.peaks(signal)
      } finally { await file.close() }
    }
    const meta = {
      schemaVersion: 3,
      id,
      title,
      durationMs,
      sampleRate: SAMPLE_RATE,
      channels: 1,
      bitsPerSample: 16,
      sizeBytes: total,
      peaks,
      attachmentId: attachmentId || undefined,
      attachmentSessionId: attachmentId ? sessionId : undefined,
      transcription: { status: 'none' },
      createdAt: new Date().toISOString(),
      revision: 1,
    }
    signal?.throwIfAborted()
    await fs.writeFile(path.join(dir, 'recording.json'), JSON.stringify(meta, null, 2), { flag: 'wx' })
    return json(publicRecording(meta, sessionId), 201)
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined)
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

function transcriptText(transcript) {
  return transcript.segments.map((segment) => (segment.editedText == null ? segment.text : segment.editedText)).join('\n')
}

// ---------------------------------------------------------------------------
// Utilities

function transcriptionKey(dataRoot, id) {
  return path.join(dataRoot, id)
}

function activeTranscription(tasks, dataRoot, id) {
  const task = tasks.get(transcriptionKey(dataRoot, id))
  return task && !TERMINAL_TRANSCRIBE_PHASES.includes(task.phase) ? task : undefined
}

function libraryIsTranscribing(tasks, roots) {
  return [...tasks.values()].some((task) => roots.includes(task.dataRoot) && !TERMINAL_TRANSCRIBE_PHASES.includes(task.phase))
}

function publicRecording(recording, sessionId) {
  const { sessionId: _sessionId, attachmentSessionId, attachmentId, ...data } = recording
  return sessionId && attachmentId && attachmentSessionId === sessionId ? { ...data, attachmentId } : data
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

function engineOf(value) {
  const engine = String(value || 'sensevoice').trim().toLowerCase()
  if (engine === 'builtin') return 'sensevoice'
  return ASR_IDS.includes(engine) ? engine : null
}

function engineLabel(engine) {
  if (!engine || engine === 'sensevoice') return 'SenseVoiceSmall'
  if (engine === 'deepseek') return 'DeepSeek ASR'
  return extensions[engine]?.name || ASR_ENGINES.find((item) => item.id === engine)?.name || engine
}

function sessionOf(request) {
  const value = new URL(request.url).searchParams.get('sessionId') || ''
  return SESSION_RE.test(value) ? value : ''
}

function languageOf(value) {
  const language = String(value || 'auto')
  return ['auto', 'zh', 'en', 'ja', 'ko', 'yue'].includes(language) ? language : 'auto'
}

async function sessionAudioRoute(ctx, store, request) {
  try {
    const sessionId = sessionOf(request)
    if (!sessionId || !hasSession(ctx, sessionId)) return json({ error: 'unknown-session' }, 404)
    const session = ctx.get('sessions')?.get(sessionId)
    const { effective } = await resolveRoots(store)
    const links = new Map()
    for (const row of await collectRecordings(effective)) {
      if (row.attachmentId && row.attachmentSessionId === sessionId) links.set(row.attachmentId, row.id)
    }
    return json({ items: audioAttachments(session).map(({ attachmentId, name, bytes }) => ({
      attachmentId, name, bytes, recordingId: links.get(attachmentId),
    })) })
  } catch (error) {
    console.error('[audio-workbench] session-audio list failed', error)
    return json({ error: 'internal-error' }, 500)
  }
}

async function sessionAudioFileRoute(ctx, request) {
  try {
    const url = new URL(request.url)
    const sessionId = url.searchParams.get('sessionId') || ''
    const attachmentId = url.searchParams.get('attachmentId') || ''
    if (!SESSION_RE.test(sessionId) || !hasSession(ctx, sessionId)) return json({ error: 'unknown-session' }, 404)
    if (!AUDIO_ATTACHMENT_ID.test(attachmentId)) return json({ error: 'bad-attachment-id' }, 400)
    const session = ctx.get('sessions')?.get(sessionId)
    const ref = audioAttachments(session, attachmentId)[0]
    if (!ref) return json({ error: 'not-found' }, 404)
    const attachments = ctx.get('attachments')
    if (!attachments) return json({ error: 'attachment-store-unavailable' }, 503)
    const headers = {
      'content-type': audioContentType(ref.name),
      'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(ref.name)}`,
      'cache-control': 'private, max-age=3600',
    }
    const filePath = typeof attachments.fileHostPath === 'function' ? attachments.fileHostPath(ref) : undefined
    if (filePath) {
      const stat = await fs.stat(filePath).catch(() => undefined)
      if (!stat || !stat.isFile()) return json({ error: 'not-found' }, 404)
      headers['content-length'] = String(stat.size)
      return new Response(Readable.toWeb(createReadStream(filePath)), { status: 200, headers })
    }
    if (typeof attachments.readFileStream === 'function') {
      if (Number.isSafeInteger(ref.bytes) && ref.bytes >= 0) headers['content-length'] = String(ref.bytes)
      return new Response(Readable.toWeb(Readable.from(attachments.readFileStream(ref, request.signal))), { status: 200, headers })
    }
    return json({ error: 'attachment-unavailable' }, 501)
  } catch (error) {
    console.error('[audio-workbench] session-audio file failed', error)
    return json({ error: 'internal-error' }, 500)
  }
}

function audioContentType(name) {
  const extension = String(name).toLowerCase().split('.').pop()
  return {
    wav: 'audio/wav',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    ogg: 'audio/ogg',
    oga: 'audio/ogg',
    flac: 'audio/flac',
    webm: 'audio/webm',
    mp4: 'audio/mp4',
  }[extension] || 'application/octet-stream'
}

function hasSession(ctx, sessionId) {
  try {
    return Boolean(ctx.get('sessions')?.get(sessionId))
  } catch {
    return false
  }
}

function limitResponse(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return undefined
  if (bytes > MAX_IMPORT_BYTES) return json({ error: 'too-large' }, 413)
  if (bytes > MAX_CANONICAL_BYTES) return json({ error: 'audio-too-long' }, 413)
  return undefined
}

function parsePeaks(raw) {
  if (!raw || raw.length > 20000) return []
  try {
    const values = JSON.parse(raw)
    if (!Array.isArray(values)) return []
    return values.slice(0, 512).map((value) => {
      const number = Number(value)
      return Number.isFinite(number) ? Math.min(1, Math.max(0, Math.round(number * 1000) / 1000)) : 0
    })
  } catch {
    return []
  }
}

function cleanTitle(raw) {
  const value = String(raw || '').replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return value.slice(0, 120) || '未命名录音'
}

async function serveFile(request, file, contentType, filename) {
  const stat = await fs.stat(file).catch(() => undefined)
  if (!stat || !stat.isFile()) return json({ error: 'not-found' }, 404)
  const headers = {
    'content-type': contentType,
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=0, must-revalidate',
  }
  if (filename) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
  const range = request.headers.get('range')
  if (!range) {
    headers['content-length'] = String(stat.size)
    const body = request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file))
    return new Response(body, { status: 200, headers })
  }
  const parsed = parseRange(range, stat.size)
  if (!parsed) {
    headers['content-range'] = `bytes */${stat.size}`
    return new Response(null, { status: 416, headers })
  }
  headers['content-range'] = `bytes ${parsed.start}-${parsed.end}/${stat.size}`
  headers['content-length'] = String(parsed.end - parsed.start + 1)
  const body = request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file, parsed))
  return new Response(body, { status: 206, headers })
}

function parseRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim())
  if (!match) return undefined
  const [, rawStart, rawEnd] = match
  if (rawStart === '' && rawEnd === '') return undefined
  let start
  let end
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return undefined
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(rawStart)
    end = rawEnd === '' ? size - 1 : Number(rawEnd)
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return undefined
  if (start < 0 || start >= size || end < start) return undefined
  return { start, end: Math.min(end, size - 1) }
}

async function readJson(request) {
  const declared = Number(request.headers.get('content-length') || '0')
  if (Number.isFinite(declared) && declared > MAX_JSON_BYTES) throw new Error('请求体过大')
  const text = await request.text()
  if (text.length > MAX_JSON_BYTES) throw new Error('请求体过大')
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('请求体不是合法 JSON')
  }
}

function sanitizeFilename(value) {
  return String(value || 'recording').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 100) || 'recording'
}

function messageOf(error) {
  return String(error?.message || error || '未知错误').slice(0, 500)
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new Error('aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason || new Error('aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}
