import { VoiceError } from './voice-profile.js'
import { extensionIds, managedAudio } from './model-catalog.js'
import { resolveModel } from './model-files.js'
import { TTS_IDS, referenceLanguages } from './engine-registry.js'
import { turboConfigured } from './v5turbo.js'
import { TtsError } from './tts.js'
import { parseCanonicalWav, SAMPLE_RATE } from './speech.js'
import { pickProviderId } from './official-speech.js'
import { resolveRoots } from './storage.js'
import { analyzeRecording } from './audio-insights.js'
import { createCallControl } from './voice-call.js'
import { engines, publicEngines, studioModels } from './studio-engines.js'
import { setupPrompts } from './engine-setup.js'
import { liveCues } from './audio-understanding.js'

const maxWave = 44 + 60 * SAMPLE_RATE * 2
const noStore = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const fail = (code, message, status) => { throw new VoiceError(code, message, status) }

async function boundedAudio(request) {
  if (!request.body || Number(request.headers.get('content-length')) > maxWave) fail('bad-audio', '单句录音最多 60 秒。', 413)
  let length = 0
  const chunks = []
  for await (const chunk of request.body) {
    length += chunk.byteLength
    if (length > maxWave) fail('bad-audio', '单句录音最多 60 秒。', 413)
    chunks.push(Buffer.from(chunk))
  }
  const bytes = Buffer.concat(chunks, length)
  try {
    if (length % 2 || bytes.readUInt32LE(4) !== length - 8 || !parseCanonicalWav(bytes).length) throw new Error()
  } catch { fail('bad-audio', '需要 16 kHz 单声道 PCM16 WAV。') }
  return bytes
}

/** Workbench configuration and previews share the Host with live chat I/O. */
export function registerVoiceRoutes({ ctx, onDispose, store, references, studio, route, profile, media, speech, tts, asr, models, nativeEngines, json, readJson, sessionOf, waitForProvider }) {
  const control = ctx.effect && createCallControl(ctx, profile)
  const active = new Map()
  onDispose(() => {
    for (const op of active.values()) op.abort()
    active.clear()
  })

  function endpoint(path, methods, action, mode = 'buffered') {
    route('/api/audio-workbench/voice/' + path, methods, mode, async request => {
      const sessionId = sessionOf(request)
      try {
        const params = new URL(request.url).searchParams
        const data = request.method === 'POST' && mode !== 'streaming' ? await readJson(request).catch(() => fail('bad-input', '无法读取请求。')) : {}
        const needsChat = ['review', 'call', 'listen'].includes(path) || (path === 'say' && data?.preview !== true)
        if (needsChat && !sessionId) return json({ error: 'unknown-session' }, 404)
        return await action({ sessionId, request, params, data })
      } catch (error) {
        if (error instanceof VoiceError || error instanceof TtsError || error?.code?.startsWith?.('studio-')) {
          return json({ error: error.code, message: error.message }, error.status)
        }
        if (request.signal.aborted || error?.name === 'AbortError') return json({ error: 'cancelled', message: '已停止。' }, 409)
        return json({ error: 'voice-failed', message: '语音处理失败，请检查所选引擎和声音设置。' }, 502)
      }
    })
  }

  function begin({ request, sessionId, params }) {
    request.signal.throwIfAborted()
    const id = params.get('requestId') || ''
    if (!/^[a-zA-Z0-9_-]{8,90}$/.test(id)) fail('bad-request-id', '请使用有效的语音请求标识。')
    const key = sessionId + ':' + id
    if (active.has(key) || active.size >= 8) fail('voice-busy', '正在处理其他语音请求。', 409)
    const controller = new AbortController()
    active.set(key, controller)
    const timer = setTimeout(() => controller.abort(), 180_000).unref()
    const signal = AbortSignal.any([controller.signal, request.signal])
    const finish = () => {
      signal.removeEventListener('abort', finish)
      clearTimeout(timer)
      if (active.get(key) === controller) active.delete(key)
    }
    signal.addEventListener('abort', finish, { once: true })
    return { signal, finish, abort: () => controller.abort() }
  }

  function localState() {
    const snap = speech.snapshot()
    const id = pickProviderId(snap)
    const local = id && snap.providers.find(p => p.id === id)
    const { phase, completedBytes, totalBytes } = local?.preparation || {}
    return {
      available: Boolean(local), phase: phase || (local ? 'ready' : 'unavailable'),
      ...(phase === 'downloading' ? { completedBytes, totalBytes } : {}),
    }
  }
  // Only report the current built-in model. Polling does not probe external
  // engines, load recordings or start any downloads.
  endpoint('local', ['GET'], () => json(localState()))
  endpoint('models', ['GET', 'POST'], async ({ request, data }) =>
    json(await models(request.method === 'GET' ? 'status' : data?.action, data?.model, request.signal, { idleMinutes: data?.idleMinutes })))
  endpoint('registry', ['GET', 'POST'], async ({ request, data }) => {
    if (request.method === 'GET') return json(await store.registry.settings())
    if (data?.action !== 'add' && data?.id === (await profile.get()).understanding) {
      fail('model-in-use', '请先在原声理解中切换或关闭该服务，再修改登记。', 409)
    }
    return json(await store.registry.update(data))
  })
  endpoint('engines', ['GET'], async () => {
    const [synthesis, recognition] = await Promise.all([tts.catalog(), asr.catalog()])
    if (!store.fixed) return json({ tts: synthesis, asr: recognition })
    // Built-in SenseVoice and DeepSeek are supplied by the DSH host only.
    const local = rows => rows.filter(item => !item.cloud && item.id !== 'sensevoice')
      .map(row => ({ ...row, supportedUses: row.uses, uses: row.uses.filter(use => ['create', 'transcribe'].includes(use)) }))
    // Pick a starting tab without running a synthesizer. Never change a
    // selection already made by the user, even if its model is offline.
    const preferred = (await resolveModel(store, 'piper')).available ? 'piper'
      : (await tts.voices('v5turbo')).engine.available ? 'v5turbo'
      : synthesis.some(row => row.id === 'system') ? 'system' : 'piper'
    return json({ tts: local(synthesis), asr: local(recognition), defaults: { tts: preferred } })
  })
  endpoint('setup', ['GET', 'POST'], async ({ request, data }) => {
    if (request.method === 'POST') {
      if (!['prepare', 'release'].includes(data?.action) || ![...extensionIds, 'nano', 'paraformer'].includes(data.id)) {
        fail('setup-action', '请选择可预热或释放的本机模型。', 400)
      }
      const result = await models(data.action, data.id, request.signal)
      return json(data.action === 'release' && !extensionIds.includes(data.id) ? { released: !result.skipped.length } : result)
    }
    const { hardware, choices, warnings, models: phases, idleMinutes } = await models('status', undefined, request.signal)
    const studio = store.fixed ? studioModels(publicEngines(await engines(store))) : undefined
    return json({ hardware, choices, warnings, phases, idleMinutes, studio, prompts: await setupPrompts(store), turbo: tts.turboState(),
      v5Available: (await tts.voices('v5turbo')).engine.available })
  })
  endpoint('call', ['POST'], async ({ sessionId, request, data }) => json(await control(sessionId, data, request.signal)))
  endpoint('check-input', ['GET'], async ({ sessionId, params }) => {
    if (!sessionId) fail('unknown-session', '请先进入会话。', 404)
    const revision = Number(params.get('revision'))
    if (!params.has('revision') || !Number.isSafeInteger(revision)) fail('bad-revision', '缺少有效的声音设置版本。')
    const current = await profile.get(revision)
    if (!['deepseek', 'sensevoice'].includes(current.inputEngine)) await nativeEngines.check(current.inputEngine, 'asr')
    return json({ ok: true })
  })
  endpoint('native', ['GET', 'POST'], async ({ request, data }) => {
    const bridge = ctx.get?.('realVoiceIntegration')
    if (!bridge) fail('native-unavailable', '此版本 DSH 未提供原生语音切换服务。', 409)
    return json(await (request.method === 'POST' ? bridge.change(data) : bridge.snapshot()))
  })

  endpoint('turbo', ['GET', 'POST'], async ({ request, data }) => {
    if (request.method === 'GET') return json(await tts.turboState())
    if (!['prepare', 'release'].includes(data.action)) fail('turbo-action', '请选择预热或释放本地模型。', 400)
    await models(data.action, 'v5turbo', request.signal, { wait: false, cancelWarmup: true })
    return json(await tts.turboState())
  })

  endpoint('review', ['POST'], async ({ sessionId, data, request }) => {
    if (!data?.sourceRef || !Number.isSafeInteger(data.startMs) || !Number.isSafeInteger(data.endMs)) {
      fail('bad-media-query', '缺少片段来源或范围。', 400)
    }
    const { effective } = await resolveRoots(store)
    try {
      const clip = await media.review({ sessionId, dataRoot: effective }, data, request.signal)
      return new Response(clip.data, { headers: { ...noStore, 'content-type': clip.type } })
    } catch (error) {
      if (Number.isInteger(error?.status)) fail(error.code, error.message, error.status)
      throw error
    }
  })

  const sharedSettings = new Set(['revision', 'turboVoiceId', 'turboSpeed', 'understanding', 'gemmaVariant',
    'gemmaVramMiB', 'gemmaReserveMiB', 'localAudioPort', 'localAudioModel', 'localAsrPort', 'localAsrModel'])
  endpoint('profile', ['GET', 'POST'], async ({ request, data }) => {
    if (store.fixed && request.method === 'POST' && Object.keys(data || {}).some(k => !sharedSettings.has(k))) {
      fail('host-setting', '请在对应的客户端管理宿主语音设置。')
    }
    const previous = await profile.get()
    const endpointId = data?.conversationEngine === 'configured'
      ? (await tts.catalog()).find(row => row.id === 'configured')?.endpointId : undefined
    const settings = request.method === 'POST' ? await profile.update(data, { endpointId }) : previous
    if (managedAudio.includes(previous.understanding) && ['understanding', 'gemmaVariant', 'gemmaVramMiB', 'gemmaReserveMiB']
      .some(key => settings[key] !== previous[key])) (media.audioModels?.[previous.understanding] || media.localAudio).release()
    if (store.fixed) return json({
      settings: Object.fromEntries(Object.entries(settings).filter(([k]) => sharedSettings.has(k))),
      local: localState(), system: process.platform === 'win32',
    })
    const cloud = await speech.recognitionStatus()
    const synthesis = await speech.synthesisStatus()
    return json({
      settings,
      local: localState(),
      cloud: {
        asr: { available: Boolean(cloud?.available), reason: cloud?.reason || (cloud ? '' : '未加载 DeepSeek 云端识别服务。') },
        tts: { available: synthesis.available, reason: synthesis.message },
      },
      system: process.platform === 'win32',
    })
  })
  endpoint('analysis', ['GET'], async ({ params, request }) => {
    const { effective } = await resolveRoots(store)
    return json(await analyzeRecording(effective, params.get('id'), request.signal))
  })
  endpoint('understanding', ['GET', 'POST'], async ({ sessionId, data, request }) => {
    if (request.method === 'GET') return json({ analysis: await media.status() })
    if (data?.action === 'release') {
      const settings = await profile.get()
      const selected = managedAudio.includes(settings.understanding) ? settings.understanding : 'gemma'
      const result = await models('release', selected, request.signal)
      if (result.skipped.length) fail('gemma-busy', '模型正在加载或分析，请稍后再释放。', 409)
      return json({ analysis: await media.status() })
    }
    if (!data?.recordingId || !['search', 'view', 'archive', 'stems'].includes(data.action)) fail('bad-query', '请先选择录音和分析方式。')
    const { effective } = await resolveRoots(store)
    // The standalone workbench can open a library recording, never chat attachments.
    const call = { sessionId, dataRoot: effective, libraryOnly: true }
    const { recordingId, query, method, cursor, startMs, endMs, question, relisten, revision } = data
    try {
      if (data.action === 'archive') {
        const { operation, options, kind, rebuild } = data
        return json(await media.archive(call, { recordingId, operation, options, kind, rebuild: rebuild === true,
          query, cursor, startMs, endMs }, request.signal))
      }
      if (data.action === 'stems') return json(await media.stems(call, { recordingId, startMs, endMs }, request.signal))
      if (data.action === 'search') return json(await media.search(call, { recordingId, query, method, cursor, startMs, endMs }, request.signal))
      const modalities = ['measurements']
      if (data.scene === true) modalities.push('scene')
      if (data.speakers === true) modalities.push('speakers')
      if (data.listen === true) modalities.push('understanding')
      if (modalities.length === 1) fail('bad-query', '请选择原声理解或说话人分段。')
      const { details } = await media.view(call, { recordingId, startMs, endMs, modalities, question, relisten, revision },
        { signal: request.signal })
      return json(details)
    } catch (error) {
      if (Number.isInteger(error?.status)) fail(error.code, error.message, error.status)
      throw error
    }
  })

  endpoint('references', ['GET', 'POST'], async ({ request, params, data }) => {
    if (request.method === 'GET') {
      const items = await references.list()
      if (!params.has('engines')) return json({ items })
      const rows = (await tts.catalog()).filter(row => referenceLanguages.has(row.id))
      const engines = await Promise.all(rows.map(async ({ id, name }) => {
        const model = id === 'v5turbo' ? { available: await turboConfigured(store) } : await resolveModel(store, id)
        return { id, name, languages: referenceLanguages.get(id), ready: model.available, reason: model.reason }
      }))
      const library = params.has('profiles') ? await studio.library(items) : {}
      return json({ items, engines, ...library })
    }
    if (data?.action === 'create') {
      const { effective } = await resolveRoots(store)
      const profile = data.profileId && (await studio.library()).profiles.find(p => p.id === data.profileId)
      return json({ item: await references.add(effective, data, request.signal, profile) }, 201)
    }
    return json(await references.change(data || {}, studio?.removeSpeech))
  })

  endpoint('reference-audio', ['GET'], async ({ params, request }) => {
    const audio = params.get('kind') === 'singing'
      ? await studio.sample(params.get('id'), request.signal) : await references.sample(params.get('id'))
    return new Response(audio, { headers: { ...noStore, 'content-type': 'audio/wav' } })
  })

  // The shared workbench can audition a selected voice, but cannot send
  // arbitrary text to the host's conversational speech endpoint.
  endpoint('engine-preview', ['POST'], async args => {
    const { provider, voiceId } = args.data || {}
    if (!provider || typeof provider !== 'string' || provider === 'deepseek' || !voiceId || typeof voiceId !== 'string') {
      fail('bad-voice', '请选择可试听的引擎和音色。')
    }
    const op = begin(args)
    try {
      const { audio } = await tts.speak(args.sessionId, { provider, voiceId }, op.signal, { preview: true })
      return new Response(audio, { headers: { ...noStore, 'content-type': 'audio/wav' } })
    } finally { op.finish() }
  })

  endpoint('reference-preview', ['POST'], async args => {
    const op = begin(args)
    try {
      const { audio } = await references.preview(args.data || {}, op.signal, {
        v5turbo: tts.previewTurbo, indextts: store.managed?.preview,
      })
      return new Response(audio, { headers: { ...noStore, 'content-type': 'audio/wav' } })
    } finally { op.finish() }
  })

  endpoint('cancel', ['POST'], async ({ sessionId, data }) => {
    const op = active.get(sessionId + ':' + data?.requestId)
    op?.abort()
    return json({ ok: true, stopped: Boolean(op) })
  })

  endpoint('listen', ['POST'], async args => {
    const op = begin(args)
    try {
      const { params, request } = args
      const revision = params.get('revision')
      if (!/^(?:0|[1-9]\d{0,15})$/.test(revision) || !Number.isSafeInteger(Number(revision))) {
        fail('bad-revision', '缺少有效的声音设置版本。')
      }
      const audio = await boundedAudio(request)
      const current = await profile.get(Number(revision))
      const engine = current.inputEngine
      let result
      // Only the two official providers belong to Harness. Every other ID
      // must resolve on the same local worker as dictation and transcription.
      if (engine === 'sensevoice' || engine === 'deepseek') {
        const reader = await speech.recognition(engine, op.signal, 'realtime')
        if (reader.service) await waitForProvider(reader.service, reader.providerId, reader.signal, {})
        result = await reader.transcribe(audio)
      } else {
        result = await nativeEngines.listen(engine, { audio, language: 'auto' }, op.signal)
      }
      const text = result?.text?.trim() || ''
      op.signal.throwIfAborted()
      const extra = current.liveSounds && text ? await liveCues(profile, current, audio, op.signal, media.audioModels?.[current.understanding] || media.localAudio) : {}
      op.signal.throwIfAborted()
      await profile.get(current.revision)
      return json({ text, engine, ...extra })
    } finally { op.finish() }
  }, 'streaming')

  endpoint('say', ['POST'], async args => {
    const { sessionId, data } = args
    if (!Number.isSafeInteger(data?.revision)) fail('bad-revision', '缺少声音设置版本。')
    const current = await profile.get(data.revision)
    const selected = data.preview === true ? data : current
    if (data.preview !== true && Object.hasOwn(data, 'expectedProvider')
      && (current.conversationEngine !== 'follow' || data.expectedProvider !== current.provider || data.expectedVoice !== current.voiceId)) {
      fail('voice-profile-changed', '朗读设置已更改，请重新开始语音对话。', 409)
    }
    if (data.preview !== true && !current.provider) {
      fail('tts-unavailable', '无法沿用当前朗读设置，请检查朗读服务或单独选择对话声音。', 409)
    }
    const text = typeof data.text === 'string' && data.text.trim()
    if (!text || text.length > 1600) fail('bad-text', '单次朗读需为 1 至 1600 字。')
    if (!TTS_IDS.includes(selected.provider) && !await store.registry.get(selected.provider, 'tts')) fail('bad-voice', '请选择有效的合成引擎。')
    const op = begin(args)
    let streaming = false
    try {
      const result = await tts.speak(sessionId, {
        text, provider: selected.provider, voiceId: selected.voiceId, modelId: selected.modelId,
        localOnly: data.preview === true ? data.localOnly === true
          : current.conversationEngine === 'follow' && selected.provider !== 'deepseek',
        ...(data.preview !== true && selected.provider === 'configured' && { expectedEndpoint: current.endpointId || '' }),
        speed: selected.provider === 'deepseek' ? 1 : selected.speed,
      }, op.signal)
      op.signal.throwIfAborted()
      if (result.audio) return new Response(result.audio, { headers: { ...noStore, 'content-type': 'audio/wav' } })
      // Check the first provider result before returning 200. Network boundaries
      // need not align with PCM16 samples. The player carries an odd byte over.
      const iterator = result.stream[Symbol.asyncIterator]()
      const first = await iterator.next()
      if (first.done) fail('no-audio', '没有收到可播放的语音。', 502)
      const body = new ReadableStream({
        start(controller) { controller.enqueue(first.value) },
        async pull(controller) {
          try {
            const next = await iterator.next()
            if (next.done) { controller.close(); op.finish() }
            else controller.enqueue(next.value)
          } catch {
            op.finish()
            controller.error(new Error('Audio stream interrupted'))
          }
        },
        async cancel() { op.abort(); await iterator.return?.() },
      })
      streaming = true
      return new Response(body, { headers: {
        ...noStore, 'content-type': 'audio/pcm', 'x-sample-rate': String(result.sampleRate),
      } })
    } finally { if (!streaming) op.finish() }
  })
}
