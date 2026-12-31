// Web API independent of the HTTP transport. Session routes require a host.
import { Readable } from 'node:stream'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import {
  IMPORT_LIMITS, RecordingImportError, importRecording, importUpload, publicRecording, withAttachmentImport,
} from './recording-import.js'
import { recordingWav } from './recording-wav.js'
import { renderMarkdown, renderSrt, renderTxt } from './export-formats.js'
import { registerTtsRoutes } from './tts-routes.js'
import { registerStudioRoutes } from './studio-routes.js'
import { pickProviderId } from './official-speech.js'
import { registerVoiceRoutes } from './voice-routes.js'
import { AsrError, describeAsrStatus } from './asr-engine.js'
import { sherpaAsr } from './model-catalog.js'
import { engineOf, waitForProvider } from './transcription.js'
import { VoiceError } from './voice-profile.js'
import { messageOf } from './core.js'
import { AUDIO_ATTACHMENT_ID, audioAttachments } from './attachment-audio.js'
import {
  RECORDING_RE, collectRecordings, ensureIgnored,
  readMeta, readTranscript, recordingDir, resolveRoots, validateDataDir, withRecordingLock, writeSettings,
} from './storage.js'

const MAX_JSON_BYTES = 2 * 1024 * 1024
const SESSION_RE = /^[A-Za-z0-9_-]{1,100}$/

export function mountRoutes(core, register, ctx = {}) {
  const { store, tts, asr, profile, models, studio, references, media, speech, transcriptions, onDispose } = core
  // The library is selected by the user, never by the foreground conversation.
  const rooted = (handler, extra) => async (request) => {
    const roots = await resolveRoots(store)
    return extra === undefined ? handler(ctx, roots.effective, request) : handler(ctx, roots.effective, extra, request)
  }

  const disposers = []
  function route(path, methods, requestBody, handler) {
    if (core.config.shared && /^\/api\/audio-workbench\/(?:session-audio(?:\/file)?|studio\/attachment|voice\/(?:native|call|review|listen|say)|settings\/picker|speech\/prepare)$/.test(path)) return
    async function fetch(request) {
      const params = new URL(request.url).searchParams
      if (params.has('sessionId')) {
        const id = sessionOf(request)
        if (!id || params.getAll('sessionId').length !== 1 || !hasSession(ctx, id)) {
          return json({ error: 'unknown-session' }, 404)
        }
      }
      const result = await handler(request)
      if (core.config.shared && request.method === 'POST' && result.ok &&
          /\/(?:studio|recordings|tts|asr)\/|\/(?:segment|transcribe|transcribe\/cancel|voice\/(?:profile|references|registry))$/.test(path)) core.changed()
      return result
    }
    const dispose = register({ path, methods, requestBody, fetch })
    if (dispose) disposers.push(dispose)
  }
  try {
    route('/api/audio-workbench/health', ['GET'], 'buffered', async () => json({ ok: true, version: 7, ...(core.config.shared ? { revision: core.revision } : {}) }))
    registerVoiceRoutes({ ctx, onDispose, store, route, profile, media, speech, tts, asr, models, references, studio, nativeEngines: core.engines, json, readJson, sessionOf, waitForProvider })
    registerStudioRoutes({ ctx, store, studio, tts, route, sessionOf, readJson, json, serveFile })
    route('/api/audio-workbench/settings', ['GET', 'POST'], 'buffered', (request) => settingsRoute(ctx, store, tts, transcriptions, request, studio, core.config.shared))
    route('/api/audio-workbench/settings/picker', ['POST'], 'buffered', (request) => pickRoute(ctx, store, request))
    route('/api/audio-workbench/recordings', ['GET'], 'buffered', (request) => listRoute(ctx, store, request))
    route('/api/audio-workbench/recordings/import', ['POST'], 'streaming', rooted(importRoute, { shared: core.config.shared }))
    route('/api/audio-workbench/recordings/delete', ['POST'], 'buffered', rooted(deleteRoute, { transcriptions, media }))
    route('/api/audio-workbench/audio', ['GET', 'HEAD'], 'buffered', rooted(handleAudio))
    route('/api/audio-workbench/transcribe', ['POST'], 'buffered', rooted(transcribeRoute, transcriptions))
    route('/api/audio-workbench/transcribe/cancel', ['POST'], 'buffered', rooted(cancelTranscribeRoute, transcriptions))
    route('/api/audio-workbench/transcript', ['GET'], 'buffered', rooted(transcriptRoute, transcriptions))
    route('/api/audio-workbench/segment', ['POST'], 'buffered', rooted(segmentRoute, transcriptions))
    route('/api/audio-workbench/export', ['GET'], 'buffered', rooted(exportRoute))
    route('/api/audio-workbench/speech', ['GET'], 'buffered', rooted(speechRoute, { transcriptions, asr, speech: core.config.shared ? null : speech }))
    route('/api/audio-workbench/speech/prepare', ['POST'], 'buffered', rooted(prepareSpeechRoute, speech))
    route('/api/audio-workbench/asr', ['GET'], 'buffered', (request) => asrStatusRoute(ctx, asr, request))
    route('/api/audio-workbench/asr/check', ['POST'], 'buffered', (request) => asrStatusRoute(ctx, asr, request, true))
    route('/api/audio-workbench/asr/warmup', ['POST'], 'buffered', (request) => asrWarmupRoute(ctx, asr, models, request))
    route('/api/audio-workbench/asr/config', ['POST'], 'buffered', (request) => asrConfigRoute(ctx, asr, request))
    route('/api/audio-workbench/asr/models', ['GET', 'POST'], 'buffered', (request) => asrModelsRoute(ctx, asr, transcriptions, request))
    route('/api/audio-workbench/session-audio', ['GET'], 'buffered', (request) => sessionAudioRoute(ctx, store, request))
    route('/api/audio-workbench/session-audio/file', ['GET'], 'buffered', (request) => sessionAudioFileRoute(ctx, request))
    registerTtsRoutes({ tts, route, rooted, sessionOf, json, readJson, serveFile, sanitizeFilename, messageOf })
  } catch (error) {
    for (const dispose of disposers) void dispose()
    throw error
  }
  return async () => { await Promise.all(disposers.map(close => close())) }
}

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

async function settingsRoute(ctx, store, tts, transcriptions, request, studio, shared) {
  try {
    const before = await resolveRoots(store)
    if (request.method === 'GET') return json({ ...settingsPayload(ctx, before), ...(shared ? { fixed: true } : {}) })
    if (shared) return json({ error: 'fixed-library', message: '共享资料库由 REALVOICE_HOME 决定。' }, 403)
    const body = await readJson(request)
    if (typeof body?.dataDir !== 'string' || Object.keys(body).length !== 1) {
      return json({ error: 'invalid-directory' }, 400)
    }
    if (studio.isBusy()) return json({ error: 'studio-busy', message: '请先等待素材导入或制作任务完成。' }, 409)
    if (tts.isBusy()) {
      return json({ error: 'tts-busy', message: '有合成任务正在运行，请先取消或等它完成再切换目录。' }, 409)
    }

    const check = await validateDataDir(body?.dataDir)
    if (!check.ok) return json({ error: check.error }, 400)

    if (transcriptions.isBusy([before.effective, check.value || before.bootstrap])) {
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

async function importRoute(ctx, dataRoot, { shared }, request) {
  try {
    const sessionId = sessionOf(request)
    const url = new URL(request.url)
    const attachmentId = url.searchParams.get('attachmentId') || ''
    if (shared && !attachmentId) {
      const recording = await importUpload(dataRoot, { body: request.body, signal: request.signal,
        bytes: Number(request.headers.get('content-length')), title: url.searchParams.get('title') })
      return json(recording, 201)
    }
    const save = async () => json(await importRecording(dataRoot, sessionId, {
      body: request.body, signal: request.signal, bytes: Number(request.headers.get('content-length')),
      peaks: request.headers.get('x-audio-peaks'), title: url.searchParams.get('title'), attachmentId,
    }), 201)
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
    if (error instanceof RecordingImportError || (Number.isInteger(error.status) && typeof error.code === 'string')) {
      return json({ error: error.code, ...(error.message ? { message: error.message } : {}) }, error.status)
    }
    if (request.signal.aborted) return json({ error: 'cancelled' }, 499)
    return json({ error: 'internal-error' }, 500)
  }
}

async function deleteRoute(ctx, dataRoot, { transcriptions, media }, request) {
  try {
    const body = await readJson(request)
    const id = String(body?.id || '')
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-recording-id' }, 400)
    if (transcriptions.current(dataRoot, id)) return json({ error: 'transcribe-busy', message: '请先停止这条录音的转写。' }, 409)
    return await withRecordingLock(dataRoot, id, async () => {
      if (!(await readMeta(dataRoot, id))) return json({ error: 'not-found' }, 404)
      media.forget(dataRoot, id)
      await fs.rm(recordingDir(dataRoot, id), { recursive: true, force: true })
      transcriptions.forget(dataRoot, id)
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
        const wav = await recordingWav(handle, IMPORT_LIMITS.maxCanonicalBytes)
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

async function transcribeRoute(ctx, dataRoot, transcriptions, request) {
  try {
    const body = await readJson(request)
    const id = String(body?.id || '')
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-recording-id' }, 400)
    const result = body.retryId !== undefined
      ? await transcriptions.retry(dataRoot, id, body.retryId)
      : await transcriptions.start(dataRoot, id, body)
    return json(result, 202)
  } catch (error) {
    if (error instanceof AsrError || error instanceof VoiceError) return json({ error: error.code, message: error.message }, error.status)
    console.error('[audio-workbench] transcribe start failed', error)
    return json({ error: 'transcribe-failed', message: messageOf(error) }, 500)
  }
}

async function cancelTranscribeRoute(ctx, dataRoot, transcriptions, request) {
  try {
    const body = await readJson(request)
    const id = String(body?.id || '')
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-recording-id' }, 400)
    return json(transcriptions.cancel(dataRoot, id))
  } catch (error) {
    if (error instanceof AsrError) return json({ error: error.code, message: error.message }, error.status)
    return json({ error: 'internal-error', message: messageOf(error) }, 500)
  }
}

async function transcriptRoute(ctx, dataRoot, transcriptions, request) {
  try {
    const url = new URL(request.url)
    const id = url.searchParams.get('id') || ''
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-recording-id' }, 400)
    return json(await transcriptions.state(dataRoot, id))
  } catch (error) {
    if (error instanceof AsrError) return json({ error: error.code, message: error.message }, error.status)
    console.error('[audio-workbench] transcript read failed', error)
    return json({ error: 'internal-error' }, 500)
  }
}

async function segmentRoute(ctx, dataRoot, transcriptions, request) {
  try {
    const sessionId = sessionOf(request)
    const body = await readJson(request)
    if (body?.sessionId !== undefined && body.sessionId !== sessionId) return json({ error: 'bad-session' }, 400)
    const id = String(body?.recordingId || body?.id || '')
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-recording-id' }, 400)
    return json({ transcript: await transcriptions.correct(dataRoot, id, body) })
  } catch (error) {
    if (error instanceof AsrError) return json({ error: error.code, message: error.message }, error.status)
    console.error('[audio-workbench] segment edit failed', error)
    return json({ error: 'internal-error', message: messageOf(error) }, 500)
  }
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

async function speechRoute(ctx, dataRoot, { transcriptions, asr, speech }, request) {
  try {
    const snapshot = speech?.snapshot()
    const providerId = pickProviderId(snapshot)
    const selected = new URL(request.url).searchParams.get('engine')
    const [external, local, cloud] = await Promise.all([asr.status(false, request.signal, { selected }), asr.localStatus(), speech?.recognitionStatus()])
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
      ...(speech ? [{
        id: 'sensevoice',
        name: builtin?.name || 'SenseVoiceSmall',
        variant: 'builtin',
        description: '内置 SenseVoiceSmall：最快、完全离线，术语和英文专名较弱。',
        languages: builtin?.languages || ['auto', 'zh', 'en', 'ja', 'ko', 'yue'],
        available: Boolean(providerId),
        builtin: true,
        reason: providerId ? null : '内置语音服务未加载',
        loaded: Boolean(providerId),
      }] : []),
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
      task: transcriptions.current(dataRoot),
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
async function asrModelsRoute(ctx, asr, transcriptions, request) {
  try {
    if (request.method === 'GET') return json({ ok: true, ...(await asr.modelStorage()) })

    const body = await readJson(request).catch(() => ({}))
    const patch = body && typeof body === 'object' ? body : {}
    if (patch.migrate !== true) return json({ ok: true, ...(await asr.saveModelDir(patch.modelDir ?? '')) })

    if (transcriptions.isBusy()) {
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
    const service = ctx.get?.('speechToText')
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
// Data directory settings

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
    const picker = ctx.get?.('directoryPicker')
    const capability = picker?.capability?.()
    return capability && typeof capability === 'object' ? capability : null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Utilities

export function sessionOf(request) {
  const value = new URL(request.url).searchParams.get('sessionId') || ''
  return SESSION_RE.test(value) ? value : ''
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

export async function readJson(request) {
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

export function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}
