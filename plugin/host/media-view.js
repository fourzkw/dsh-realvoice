import { createHash } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { attachmentError, audioAttachments, AUDIO_ATTACHMENT_ID, withAttachmentSource } from './attachment-audio.js'
import { readMeta, readTranscript, recordingDir, RECORDING_RE, resolveRoots } from './storage.js'
import { pickProviderId } from './official-speech.js'
import { extractFrames, extractPcm, probeMedia, videoPreview } from './media-codec.js'
import { measure, eventEngine, transcriptOf } from './media-evidence.js'
import { pcmToWav } from './speech.js'
import { idsFor, managedAudio } from './model-catalog.js'
import { audioStatus, listenToClip } from './audio-understanding.js'
import { createMediaIndex, diarize, indexStatus } from './media-index.js'
import { VoiceError } from './voice-profile.js'
import { createLocalAudio } from './local-audio.js'
import { buildScene } from './media-scene.js'
import { createArchive } from './media-archive.js'
import { acousticRuntime } from './acoustics.js'
import { dynamicFrames } from './media-motion.js'

const modes = ['frames', 'measurements', 'transcript', 'events', 'audio', 'scene', 'understanding', 'speakers']
const bad = message => attachmentError('bad-media-query', message, 400)
const stale = () => attachmentError('stale-media', '来源不属于当前会话、已变化或失效，请重新查询 metadata。', 409)
const hash = (...elements) => createHash('sha256').update(JSON.stringify(elements)).digest('base64url')
const encode = item => Buffer.from(JSON.stringify(item)).toString('base64url')
function decode(value) {
  try { return JSON.parse(Buffer.from(value, 'base64url').toString()) } catch { throw stale() }
}

function sourceOf(args) {
  if (args.sourceRef !== undefined) {
    if (typeof args.sourceRef !== 'string' || args.sourceRef.length > 600 || !/^rv1\.[\w-]+\.[\w-]{43}$/.test(args.sourceRef)) throw stale()
    const result = decode(args.sourceRef.split('.')[1])
    if (!Array.isArray(result) || result.length !== 2 || !['attachment', 'recording'].includes(result[0])) throw stale()
    return result
  }
  if (Boolean(args.attachmentId) === Boolean(args.recordingId)) throw bad('请指定当前会话的一个附件 ID 或录音库中的一个录音 ID。')
  return args.attachmentId ? ['attachment', args.attachmentId] : ['recording', args.recordingId]
}

function bounds(value, min, max, fallback, integer = true) {
  if (value == null && fallback !== undefined) return fallback
  if (!Number.isFinite(value) || (integer && !Number.isSafeInteger(value)) || value < min || value > max) {
    throw bad('请检查毫秒范围、抽帧频率、轨道和分辨率。')
  }
  return value
}

function chooseTrack(tracks, type, id) {
  const selected = tracks.find(t => t.type === type && (id === undefined || id === t.index))
  if (!selected && id !== undefined) throw bad('未找到指定轨道，请使用 metadata 的轨道 index。')
  return selected
}

function windowOf(sourceRef, info, args, maxFrames) {
  if (args.cursor !== undefined) {
    if (typeof args.cursor !== 'string' || args.cursor.length > 5200) throw stale()
    const [payload, tag, extra] = args.cursor.split('.')
    if (extra !== undefined || tag !== hash(sourceRef, payload)) throw stale()
    args = decode(payload)
    if (!args || typeof args !== 'object') throw stale()
  }
  const { durationMs, tracks } = info
  const { question = '', relisten = true, dynamic = false } = args
  if (typeof question !== 'string' || question.length > 500 || typeof relisten !== 'boolean' || typeof dynamic !== 'boolean') {
    throw bad('请检查分析问题和复听选项。')
  }
  const startMs = bounds(args.startMs, 0, durationMs - 1, 0)
  const requestedEndMs = Math.min(durationMs, bounds(args.endMs, startMs + 1, 86400000, durationMs))
  const audio = chooseTrack(tracks, 'audio', args.audioTrack)
  const video = chooseTrack(tracks, 'video', args.videoTrack)
  const selected = args.modalities ?? [...(video ? ['frames'] : []), ...(audio ? ['transcript', 'measurements', 'events'] : [])]
  if (!Array.isArray(selected) || !selected.length || selected.length > modes.length || selected.some(s => !modes.includes(s))) {
    throw bad('请选择至少一种有效的媒体内容。')
  }
  // The DSH model channel carries text and images. "audio" requests all
  // local audio evidence plus the user's separate review controls.
  const modalities = [...new Set(selected.includes('audio')
    ? [...selected, 'transcript', 'measurements', 'events'] : selected)]
  const fps = bounds(args.fps, 0.05, 8, 1, false)
  const resolution = bounds(args.resolution, 144, 1280, 640)
  const frameLimit = Math.min(12, maxFrames)
  const adaptive = dynamic && audio && video && frameLimit > 0 && modalities.includes('frames')
  if (adaptive && !modalities.includes('measurements')) modalities.push('measurements')
  const duration = !adaptive && modalities.includes('frames') && video && frameLimit
    ? Math.min(60000, Math.floor(1000 * frameLimit / fps)) : 60000
  const endMs = Math.min(requestedEndMs, startMs + duration)
  let nextCursor
  if (endMs < requestedEndMs) {
    const payload = encode({ startMs: endMs, endMs: requestedEndMs, modalities, fps, resolution,
      audioTrack: audio?.index, videoTrack: video?.index, question, relisten, dynamic })
    nextCursor = payload + '.' + hash(sourceRef, payload)
  }
  return { startMs, endMs, requestedEndMs, fps, resolution, audio, video, frameLimit, modalities, nextCursor,
    question, relisten, dynamic: !!adaptive }
}

// Link sounds to actual sampled PTS. The surrounding frames are evidence
// for a later, denser read, not an assertion about what caused the sound.
export function alignSounds(details) {
  const frames = details.frames?.map(frame => frame.timeMs)
  if (!frames?.length) return
  const points = [
    ...(details.measurements?.tones || []).map(r => ({ kind: 'tone', timeMs: r.startMs })),
    ...(details.measurements?.bursts || []).map(r => ({ kind: 'burst', timeMs: r.peakAtMs })),
    ...(details.understanding?.observations || []).map(r => ({ kind: r.kind, timeMs: r.startMs })),
    ...(details.understanding?.reviews || []).flatMap(r => r.observations || []).map(r => ({ kind: r.kind, timeMs: r.startMs })),
    ...(details.speakers?.overlaps || []).map(r => ({ kind: 'overlap', timeMs: r.startMs })),
    ...(details.motion || []).map(r => ({ kind: r.kind, timeMs: r.timeMs })),
  ].sort((a, b) => a.timeMs - b.timeMs).filter((r, i, all) =>
    all.findIndex(p => p.kind === r.kind && p.timeMs === r.timeMs) === i)
  return points.slice(0, 48).map(({ kind, timeMs }) => ({
    kind, timeMs, beforeMs: frames.findLast(ms => ms <= timeMs), afterMs: frames.find(ms => ms >= timeMs),
  }))
}

async function imageSupport(ctx, exec) {
  const attachments = ctx.get?.('attachments')
  const limits = attachments?.imageLimits
  if (!limits?.mediaTypes?.includes('image/jpeg') || !attachments.saveImage || !limits.maxImagesPerMessage) return null
  try {
    const agent = exec.agent
    const routed = agent.session.requestHeader?.()?.config
    const provider = routed?.provider ?? agent.options?.provider
    const model = routed?.model ?? agent.options?.model
    if (provider == null || model == null) return null
    const active = await ctx.get?.('llm')?.resolveModelInfo(provider, model, exec.signal)
    if (active?.inputModalities?.includes('image')) return { attachments, limits }
  } catch { exec.signal?.throwIfAborted() }
  return null
}

async function saveFrames(route, frames, signal) {
  const out = []
  for (const { data, timeMs } of frames) {
    signal.throwIfAborted()
    if (data.length > route.limits.maxImageBytes) throw bad('画面超过宿主限制，请降低分辨率。')
    const ref = await route.attachments.saveImage({ data, mediaType: 'image/jpeg', name: 'frame-' + timeMs + '.jpg' })
    const { attachmentId, mediaType, bytes, width, height, name, originalDimensions } = ref
    out.push({ timeMs, attachment: { attachmentId, mediaType, bytes, width, height, name, originalDimensions } })
  }
  return out
}

export function createMediaService(ctx, { store, speech, profile, waitForProvider, config, limits }) {
  const index = createMediaIndex(store)
  const localAudio = createLocalAudio(store)
  const audioModels = { gemma: localAudio, ...Object.fromEntries(idsFor('understanding').map(id =>
    [id, createLocalAudio(store, undefined, undefined, undefined, id)])) }
  async function status() {
    const settings = await profile.get()
    const result = { ...audioStatus(settings), revision: settings.revision, ...await indexStatus(store), ...await localAudio.status(settings) }
    if (idsFor('understanding').includes(result.provider)) Object.assign(result, await audioModels[result.provider].status(settings))
    result.archive = (await acousticRuntime(store)).available
    if (result.provider === 'gemma' && !result.gemma) {
      result.configured = false
      result.reason = '未找到所选 Gemma 4 模型及其配套音频组件。'
    }
    return result
  }
  const codec = { ffmpegCommand: config.ffmpegCommand, ffprobeCommand: config.ffprobeCommand, maxDurationMs: limits.maxDurationMs }
  const lifetime = new AbortController()
  const memory = createArchive(store, codec, withSource, chooseTrack)
  let busy = 0
  async function withSource(call, args, provided, use, background = false) {
    const signal = AbortSignal.any([lifetime.signal, provided, !background && AbortSignal.timeout(180000)].filter(Boolean))
    signal.throwIfAborted()
    if (busy >= 3) throw attachmentError('media-busy', '正在查看其他片段，请稍后重试。', 429)
    const [kind, id] = sourceOf(args)
    if (typeof id !== 'string' || !(kind === 'recording' ? RECORDING_RE : AUDIO_ATTACHMENT_ID).test(id)) throw bad('无效的媒体标识。')
    const { sessionId, dataRoot } = call
    const library = call.libraryOnly === true && kind === 'recording' && !sessionId
    const session = !library && ctx.get('sessions')?.get(sessionId)
    if (!library && !session) throw stale()
    // A reference is a locator and version check, never an access grant.
    // Re-open the current session/library and hash the bytes on every use.
    async function open(file, bytes, version, stat) {
      const sourceRef = 'rv1.' + encode([kind, id]) + '.' + hash(sessionId, kind === 'recording' ? dataRoot : '', kind, id, version)
      if (args.sourceRef !== undefined && sourceRef !== args.sourceRef) throw stale()
      const info = await probeMedia(file, codec, signal)
      const saved = kind === 'recording' ? await readTranscript(dataRoot, id) : undefined
      async function current(operation = signal) {
        lifetime.signal.throwIfAborted()
        operation.throwIfAborted()
        if (!library && ctx.get('sessions')?.get(sessionId) !== session) throw stale()
        if (kind === 'attachment') {
          if (!audioAttachments(session, id).length) throw stale()
        } else {
          const now = await fs.lstat(file)
          if (!now.isFile() || now.size !== bytes || now.mtimeMs !== stat.mtimeMs || now.ino !== stat.ino ||
            store.file && (await resolveRoots(store)).effective !== dataRoot) throw stale()
        }
        operation.throwIfAborted()
      }
      const result = await use({ info, sourceRef, file, bytes, saved, signal, current, kind, id, version })
      signal.throwIfAborted()
      if (!library && ctx.get('sessions')?.get(sessionId) !== session) throw stale()
      return result
    }
    busy++
    try {
      if (kind === 'attachment') {
        const ref = audioAttachments(session, id)[0]
        if (!ref) throw attachmentError('attachment-not-found', '当前会话不存在这个音频或视频附件。', 404)
        return await withAttachmentSource({ store, attachments: ctx.get?.('attachments'), ref, signal, limits }, open)
      }
      const meta = await readMeta(dataRoot, id)
      if (!meta || meta.id !== id) throw attachmentError('not-found', '当前录音库中没有这条录音。', 404)
      const dir = recordingDir(dataRoot, id)
      const file = path.join(dir, 'audio.wav')
      const stat = await fs.lstat(file)
      if (!(await fs.lstat(dir)).isDirectory() || !stat.isFile() || stat.size > limits.maxCanonicalBytes) throw stale()
      const digest = createHash('sha256')
      for await (const chunk of createReadStream(file, { signal })) digest.update(chunk)
      return await open(file, stat.size, digest.digest('base64url'), stat)
    } catch (error) {
      if (provided?.aborted) throw provided.reason
      if (signal.aborted) throw attachmentError('media-cancelled', '查看片段已取消或超时。', 409)
      if (error?.status && typeof error.code === 'string') throw error
      throw attachmentError('media-failed', '媒体不可读或处理失败，请重新获取元数据。', 422)
    } finally { busy-- }
  }

  async function metadata(call, args, exec) {
    return withSource(call, args, exec.signal, async ({ info, sourceRef, bytes, saved }) => {
      const hasVideo = info.tracks.some(t => t.type === 'video')
      const hasAudio = info.tracks.some(t => t.type === 'audio')
      const route = hasVideo && await imageSupport(ctx, exec)
      return {
        sourceRef, ...info, bytes, hasVideo, hasAudio,
        capabilities: {
          frames: !!route, maxFrames: route ? Math.min(12, route.limits.maxImagesPerMessage) : 0,
          transcript: hasAudio && (saved?.status === 'done' || Boolean(pickProviderId(speech.snapshot()))),
          savedTranscript: saved?.status === 'done', measurements: hasAudio,
          events: hasAudio && !!await eventEngine(store), audioToModel: false, review: true,
          ...(hasAudio ? { analysis: await status() } : {}),
        },
      }
    })
  }

  async function view(call, args, exec) {
    if (!args.sourceRef && !call.libraryOnly) throw stale()
    return withSource(call, args, exec.signal, async ({ info, sourceRef, file, saved, signal }) => {
      const route = info.tracks.some(t => t.type === 'video') ? await imageSupport(ctx, exec) : null
      const window = windowOf(sourceRef, info, args, route?.limits.maxImagesPerMessage || 0)
      const { startMs, endMs, requestedEndMs, audio, video, fps, resolution, nextCursor, modalities } = window
      const details = { sourceRef, startMs, endMs, requestedEndMs, durationMs: info.durationMs, nextCursor,
        audioTrack: audio?.index, videoTrack: video?.index, audioToModel: false, notes: [] }
      let pressure
      const blocked = error => {
        if (error.code === 'system-memory' && (!pressure || error.probeFailed ||
          error.requiredMiB > pressure.requiredMiB)) pressure = error
      }
      const wants = mode => modalities.includes(mode)
      const scene = wants('scene') || wants('understanding')
      const images = []
      async function readFrames() {
        if (!video) details.notes.push('媒体没有画面轨道。')
        else if (!route) details.notes.push('当前模型或宿主不接收图片，未提供画面。')
        else {
          try {
            const budget = Math.min(12 * 1024 * 1024, route.limits.maxMessageImageBytes)
            const frames = window.dynamic ? await dynamicFrames(file, info, window, details, codec, signal, budget)
              : await extractFrames(file, info, video, window, codec, signal, budget)
            images.push(...await saveFrames(route, frames, signal))
            details.frames = images.map(({ timeMs, attachment }) => ({ timeMs, width: attachment.width, height: attachment.height }))
            details.sampling ||= { fps, resolution }
            if (!images.length) details.notes.push('该时段没有可用画面。')
          } catch {
            signal.throwIfAborted()
            details.notes.push('画面提取或提交失败，请缩短时间范围或降低分辨率。')
          }
        }
      }
      if (!audio) details.audioState = 'no-track'
      else if (!modalities.some(k => k !== 'frames')) details.audioState = 'not-requested'
      else {
        let clip
        try { clip = await extractPcm(file, info, audio, window, codec, signal) }
        catch { signal.throwIfAborted(); details.audioState = 'decode-failed' }
        if (!clip) details.audioState ||= 'outside-track'
        else {
          const report = measure(clip)
          details.audioRange = { startMs: clip.startMs, endMs: clip.endMs }
          details.audioState = report.peakDb === null ? 'silent' : 'decoded'
          if (wants('measurements') || scene) details.measurements = report
          if (wants('transcript') || scene) {
            try {
              details.transcript = await transcriptOf(clip, saved, speech, waitForProvider, signal)
              if (details.transcript.truncated) details.notes.push('校对文本过长，已截断。请缩短区间或用 read 的 transcript 分页。')
            } catch (error) {
              signal.throwIfAborted()
              blocked(error)
              details.notes.push(error.code === 'system-memory' ? error.message : '本地转写不可用，不能据此判断有无对白。')
            }
          }
          if (wants('events') || scene) {
            try {
              const classify = await eventEngine(store)
              if (classify) details.events = { source: 'CED-mini', windows: await classify(clip, signal) }
              else details.notes.push('未配置声音事件模型，无法识别声音类别。')
            } catch (error) {
              signal.throwIfAborted()
              blocked(error)
              details.notes.push(error.code === 'system-memory' ? error.message : '声音事件分类失败。')
            }
          }
          if (wants('speakers') || scene) {
            try {
              details.speakers = await diarize(store, clip, details.transcript?.segments, signal)
              details.notes.push('说话人编号仅在本片段有效，时间重叠不代表打断。')
            } catch (error) {
              signal.throwIfAborted()
              blocked(error)
              details.notes.push(['no-speakers', 'system-memory'].includes(error.code) ? error.message : '本机说话人分段失败，请检查模型和 Python 依赖。')
            }
          }
          if (wants('understanding') && details.audioState === 'silent') {
            details.notes.push('所选片段为数字静音，未调用原声模型。')
          } else if (wants('understanding')) {
            const settings = await profile.get()
            try {
              if (call.libraryOnly && settings.revision !== args.revision) {
                throw new VoiceError('profile-changed', '声音设置已更改，请重新打开分析面板。')
              }
              const read = send => listenToClip(profile, settings, clip, { ...window, evidence: details }, signal, send)
              details.understanding = managedAudio.includes(settings.understanding) ? await audioModels[settings.understanding].use(signal, read, settings) : await read()
              if (audioModels[settings.understanding]?.memory()?.mode === 'cpu' && settings.gemmaVramMiB) {
                details.notes.push('显存余量不足或无法确认，本次原声理解使用 CPU。')
              }
              if (details.understanding.reviews.some(r => r.failed)) details.notes.push('部分复听失败，已保留初次分析和本机测量。')
              details.notes.push('原声分析是候选描述，时间为估计值。请用测量和回听核实。')
            } catch (error) {
              signal.throwIfAborted()
              blocked(error)
              details.notes.push(error instanceof VoiceError ? error.message : '原声理解失败，请检查服务或重试。')
            }
          }
          if (scene) details.scene = buildScene(clip, details)
          if (!call.libraryOnly && (wants('audio') || scene)) details.notes.push('会话模型仅收到分析结果，未收到原声。可在对话中复听。')
          signal.throwIfAborted()
          index.remember(details, saved)
        }
      }
      if (wants('frames')) await readFrames()
      const aligned = alignSounds(details)
      if (aligned?.length) details.soundFrames = aligned
      if (audio && details.audioRange || video) {
        details.review = { sourceRef, startMs, endMs, audioTrack: audio?.index, videoTrack: video?.index }
      }
      return { details, images, pressure }
    })
  }

  async function search(call, args, signal) {
    if (!args.sourceRef && !call.libraryOnly) throw stale()
    return withSource(call, args, signal, async source => {
      const audio = chooseTrack(source.info.tracks, 'audio', args.audioTrack)
      if (!audio) throw bad('媒体没有可检索的音轨。')
      if (['sound', 'clap', 'events'].includes(args.method)) return memory.search(call, args, source)
      return index.search(source, audio.index, args)
    })
  }

  async function review(call, args, signal) {
    if (!args.sourceRef) throw stale()
    return withSource(call, args, signal, async ({ info, file, signal }) => {
      const window = windowOf(args.sourceRef, info, { ...args, modalities: ['audio'] }, 0)
      if (window.requestedEndMs !== window.endMs) throw bad('单次预览最多 60 秒。')
      if (args.video && window.video) return { type: 'video/mp4', data: await videoPreview(file, info, window, codec, signal) }
      if (!window.audio) throw bad('没有可回听的音轨。')
      const clip = await extractPcm(file, info, window.audio, window, codec, signal)
      if (!clip) throw bad('该范围内没有音频。')
      const data = new Int16Array((window.endMs - window.startMs) * 16)
      data.set(new Int16Array(clip.pcm.buffer, clip.pcm.byteOffset, clip.pcm.length / 2), (clip.startMs - window.startMs) * 16)
      return { type: 'audio/wav', data: pcmToWav(data) }
    })
  }

  return { metadata, view, search, status, review, localAudio, archive: memory.archive, stems: memory.preview,
    isBusy: () => busy > 0 || memory.isBusy(),
    audioModels, forget: memory.forget, dispose() { lifetime.abort(); index.clear(); for (const model of Object.values(audioModels)) model.dispose() } }
}
