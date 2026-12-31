import { importRecordingAsset, importStudioRecording } from './recording-import.js'
import { readTtsHistory, resolveRoots } from './storage.js'
import { fail, titleOf, validId } from './studio-assets.js'

export function registerStudioRoutes({ ctx, store, studio, tts, route, sessionOf, readJson, json, serveFile }) {
  function endpoint(name, methods, run, streaming = false) {
    route('/api/audio-workbench/studio/' + name, methods, streaming ? 'streaming' : 'buffered', async request => {
      try {
        const params = new URL(request.url).searchParams
        const sessionId = sessionOf(request)
        const session = sessionId && ctx.get('sessions')?.get(sessionId)
        if (sessionId && !session) fail('session', '请重新打开会话。', 404)
        const call = { sessionId, session, dataRoot: (await resolveRoots(store)).effective }
        const data = request.method === 'POST' && !streaming ? await readJson(request) : {}
        if (!data || typeof data !== 'object' || Array.isArray(data)) fail('input', '请求无效。')
        const result = await run(call, data, request, params)
        return result instanceof Response ? result : json(result, name === 'render' ? 202 : 200)
      } catch (err) {
        if (Number.isInteger(err.status) && err.status >= 400 && err.status < 600) {
          return json({ error: err.code, message: err.message }, err.status)
        }
        return json({ error: 'studio-failed', message: '无法完成操作，请检查资料库、音频格式和本机配置。' }, 500)
      }
    })
  }
  endpoint('state', ['GET'], (c, _, r) => studio.state(c, r.signal))
  endpoint('upload', ['POST'], (c, _, r, q) => studio.upload(c, { name: q.get('name'), body: r.body }, r.signal), true)
  endpoint('attachment', ['POST'], (c, d, r) => studio.upload(c, { attachmentId: d.attachmentId }, r.signal))
  endpoint('synthesis', ['GET', 'POST'], async (call, data, request) => {
    // The regular TTS library can show all sessions. Studio imports always
    // require an exact match, even for projects with no active session.
    const visible = row => row?.status === 'done' && (row.sessionId || '') === call.sessionId
    if (request.method === 'GET') {
      const rows = await readTtsHistory(call.dataRoot)
      return { items: rows.filter(visible).map(row => ({
        id: row.id, title: titleOf(row.title), durationMs: row.durationMs, createdAt: row.createdAt,
      })) }
    }
    const found = validId(data.id) && await tts.audioFile(call.dataRoot, call.sessionId, data.id)
    if (!visible(found?.record)) fail('synthesis', '当前范围没有这份配音。', 404)
    return studio.upload(call, { synthesis: found }, request.signal)
  })
  if (store.fixed) {
    endpoint('recording', ['POST'], async (_, data, request) => {
      if (data.assetId && !data.recordingId) return importStudioRecording(store, studio, data.assetId, request.signal)
      if (data.recordingId && !data.assetId) return importRecordingAsset(store, studio, data.recordingId, request.signal)
      fail('input', '请指定原始素材或录音其中一项。')
    })
  }
  endpoint('remove', ['POST'], (c, d, r) => studio.remove(c, d.id, r.signal))
  endpoint('align', ['POST'], (c, d, r) => studio.align(c, d, r.signal))
  endpoint('voice', ['POST'], (c, d, r) => studio.voice(c, d, r.signal))
  endpoint('save', ['POST'], (c, d, r) => studio.save(c, d, r.signal))
  endpoint('render', ['POST'], (c, d, r) => studio.start(c, d, r.signal, true))
  endpoint('cancel', ['POST'], (c, d, r) => studio.task(c, d.id, true, r.signal))
  endpoint('tracks', ['GET', 'HEAD'], async (c, _, r, q) => {
    const { body, bytes, name } = await studio.tracks(c, q.get('id'), r.signal, r.method === 'HEAD')
    return new Response(body, { headers: {
      'content-type': 'application/zip', 'cache-control': 'private, no-store', 'content-length': String(bytes),
      'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name.toWellFormed()),
    } })
  }, true)
  endpoint('audio', ['GET', 'HEAD'], async (c, _, r, q) => {
    const download = q.get('download') === '1'
    const format = q.get('format')
    if (format && (!download || format !== 'mp3')) fail('format', '仅混音下载支持指定 MP3 格式。')
    const track = await studio.audio(c, q.get('id'), r.signal, format)
    const filename = track.kind === 'source' ? track.title : track.title + (format === 'mp3' ? '.mp3' : '.wav')
    return serveFile(r, track.file, track.mime, download ? filename : undefined)
  })
}
