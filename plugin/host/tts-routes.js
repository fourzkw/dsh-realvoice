import { RECORDING_RE } from './storage.js'
import { TtsError } from './tts.js'
import { TtsConfigError } from './tts-engine.js'
import { VoiceError } from './voice-profile.js'

export function registerTtsRoutes({ tts, route, rooted, sessionOf, json, readJson, serveFile, sanitizeFilename, messageOf }) {
  function internalError(error, label) {
    console.error(`[audio-workbench] ${label} failed`, error)
    return json({ error: 'internal-error', message: messageOf(error) }, 500)
  }

  function failure(error, label) {
    if (error instanceof TtsError || error instanceof VoiceError) {
      return json({ error: error.code, message: error.message }, error.status)
    }
    return internalError(error, label)
  }

  // Engine settings and the voice catalog are independent of the selected library.
  function catalog(label, load, force = false) {
    return async request => {
      try {
        const params = new URL(request.url).searchParams
        const result = await load(force || params.get('refresh') === '1', params.get('provider') || 'configured')
        return json({ ok: true, ...result })
      } catch (error) {
        return failure(error, label)
      }
    }
  }

  route('/api/audio-workbench/tts', ['GET'], 'buffered', catalog('tts status', tts.status))
  route('/api/audio-workbench/tts/check', ['POST'], 'buffered', catalog('tts check', tts.status, true))
  route('/api/audio-workbench/tts/config', ['POST'], 'buffered', async request => {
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
  })

  // route validates explicit sessions before rooted resolves the current library.
  function library(name, methods, run, onError = failure) {
    route('/api/audio-workbench/tts/' + name, methods, 'buffered', rooted(async (_ctx, dataRoot, request) => {
      try {
        return await run(dataRoot, sessionOf(request), request)
      } catch (error) {
        return onError(error, 'tts ' + name)
      }
    }))
  }

  library('history', ['GET'], async (dataRoot, sessionId) =>
    json({ ok: true, records: await tts.history(dataRoot, sessionId) }), internalError)
  library('synthesize', ['POST'], async (dataRoot, sessionId, request) => {
    const input = await readJson(request)
    const record = await tts.synthesize({ dataRoot, sessionId, input })
    return json({ record }, 202)
  })
  for (const [name, action] of [['cancel', tts.cancel], ['delete', tts.remove]]) {
    library(name, ['POST'], async (dataRoot, sessionId, request) => {
      const body = await readJson(request)
      const id = String(body?.id || '')
      if (!RECORDING_RE.test(id)) return json({ error: 'bad-tts-id' }, 400)
      return json(await action(dataRoot, sessionId, id))
    })
  }
  library('audio', ['GET', 'HEAD'], async (dataRoot, sessionId, request) => {
    const params = new URL(request.url).searchParams
    const id = params.get('id') || ''
    if (!RECORDING_RE.test(id)) return json({ error: 'bad-tts-id' }, 400)
    const found = await tts.audioFile(dataRoot, sessionId, id)
    if (!found) return json({ error: 'not-found' }, 404)
    const filename = params.get('download') === '1' ? `${sanitizeFilename(found.record.title)}.wav` : undefined
    return serveFile(request, found.file, 'audio/wav', filename)
  }, internalError)

  route('/api/audio-workbench/voices', ['GET'], 'buffered',
    catalog('voices', (refresh, provider) => tts.voices(provider, refresh)))
}
