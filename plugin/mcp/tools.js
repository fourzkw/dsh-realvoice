import { promises as fs } from 'node:fs'
import { levelMeter } from '../host/audio-insights.js'
import { extractPcm, probeMedia, runLimited } from '../host/media-codec.js'
import { FUNASR_ENGINES, LOCAL_ASR } from '../host/engine-registry.js'
import { nativeAccess } from '../host/native-access.js'
import { createCore } from '../host/core.js'
import { createWeb } from '../web/server.js'
import { localAsr } from '../host/local-runtime.js'
import { importRecordingAsset, importStudioRecording } from '../host/recording-import.js'
import { collectRecordings } from '../host/storage.js'
import { read, inputFile, workspace, exportFile } from './files.js'
import { engines, publicEngines, studioModels } from '../host/studio-engines.js'
import { VoiceError } from '../host/voice-profile.js'
import { callableModel, createMcpSpeech } from './speech.js'
import { createMcpStudio } from './studio.js'

import { validate } from './catalog.js'
export { tools, validate } from './catalog.js'

async function analyze(core, studio, speech, args, signal) {
  const { recordingId, assetId, mode = 'levels', startMs = 0, endMs = startMs + 60000, query, method, cursor } = args
  if (recordingId) await speech.recording(recordingId)
  else if (mode !== 'levels') throw new VoiceError('recording', '请先用 import 将原始素材转为校对副本，再使用 recordingId。')
  const call = { sessionId: '', dataRoot: core.store.bootstrap, libraryOnly: true }
  if (mode === 'search') {
    const { sourceRef, ...result } = await core.media.search(call, {
      recordingId, query, method, cursor, startMs: args.startMs, endMs: args.endMs,
    }, signal)
    return { recordingId, ...result }
  }
  if (method !== undefined || cursor !== undefined || query !== undefined && mode !== 'listen') {
    throw new VoiceError('input', '仅检索使用 method、cursor。请在检索或原声提问时指定 query。')
  }
  if (endMs <= startMs || endMs - startMs > 60000) throw new VoiceError('range', '请指定不超过 60 秒的有效时段。')
  if (recordingId) {
    const modalities = ['measurements']
    if (mode !== 'levels') modalities.push(mode === 'listen' ? 'understanding' : mode)
    const revision = mode === 'listen' ? (await core.profile.get()).revision : undefined
    const { details } = await core.media.view(call, { recordingId, startMs, endMs, modalities,
      question: query, revision }, { signal })
    const { sourceRef, review, nextCursor, ...result } = details
    return { recordingId, ...result, ...(result.endMs < result.durationMs ? { nextStartMs: result.endMs } : {}) }
  }
  const { file } = await studio.audio(assetId, signal)
  const info = await probeMedia(file, {}, signal)
  const track = info.tracks.find(t => t.type === 'audio')
  const clip = track && await extractPcm(file, info, track, { startMs, endMs }, {}, signal)
  if (!clip) throw new VoiceError('range', '所选区间没有音频。')
  const meter = levelMeter()
  meter.push(clip.pcm)
  return { durationMs: info.durationMs, sampleRate: track.sampleRate, channels: track.channels,
    startMs: clip.startMs, endMs: clip.endMs, levels: meter.finish() }
}

async function library(core, studio, { kind = 'assets', offset = 0, limit = 20 }, signal) {
  const home = core.store.bootstrap
  let rows
  if (kind === 'recordings') {
    rows = (await collectRecordings(home)).filter(row => !row.sessionId && !row.attachmentSessionId)
      .map(({ id, title, durationMs, studioAssetId, transcription }) => ({ id, title, durationMs, studioAssetId, status: transcription?.status }))
  } else if (kind === 'syntheses') {
    rows = (await core.tts.history(home, '')).map(({ id, title, providerId, durationMs, status }) =>
      ({ id, title, provider: providerId, durationMs, status }))
  } else rows = await studio.list(kind, signal)
  return { kind, offset, total: rows.length, ...(offset + limit < rows.length ? { nextOffset: offset + limit } : {}),
    items: rows.slice(offset, offset + limit) }
}

async function inventory(core, signal) {
  const { store } = core
  const [models, settings, analysis, singing, voices] = await Promise.all([
    core.models('status', undefined, signal), core.profile.get(), core.media.status(), engines(store), core.tts.voices('v5turbo'),
  ])
  // Pick public fields only. Locators, prompts and commands stay on the worker.
  const rows = models.choices.map(row => {
    const { id, name, kind, available, reason, device, phase, recommended, fit, custom } = row
    return { id, name, kind, available, reason, device, phase, recommended, fit,
      ...(custom ? { custom: true, mcp: callableModel(row) } : {}) }
  })
  const speech = rows.filter(row => row.kind !== 'understanding')
  for (const { id, shortName: name } of FUNASR_ENGINES) {
    const cfg = await localAsr(store, id)
    speech.push({ id, name, kind: 'asr', available: !!cfg && !cfg.broken, device: cfg?.device, phase: models.models[id] })
  }
  speech.push({ id: LOCAL_ASR.id, kind: 'asr', configured: !!settings.localAsrModel, type: 'loopback' },
    { id: 'v5turbo', kind: 'tts', available: voices.engine.available, phase: models.models.v5turbo },
    { id: 'system', kind: 'tts', available: process.platform === 'win32' })
  const { provider, configured, speakers, semantic, archive } = analysis
  const studio = publicEngines(singing)
  const understanding = rows.filter(row => row.kind === 'understanding')
  understanding.push({ id: 'gemma', kind: 'understanding', available: !!analysis.gemma, phase: models.models.gemma })
  for (const row of [...speech, ...understanding]) {
    if (!row.available && ['nano', 'paraformer'].includes(row.id)) continue
    if (row.phase && row.phase !== 'external' && Number.isInteger(models.idleMinutes?.[row.id])) {
      row.idleMinutes = models.idleMinutes[row.id]
    }
  }
  return { hardware: models.hardware, speech, analysis: { provider, configured, speakers, semantic, archive,
    models: understanding }, studio, studioModels: studioModels(studio) }
}

export async function createRuntime(home, version) {
  await fs.mkdir(home, { recursive: true, mode: 0o700 })
  home = await fs.realpath(home)
  const core = createCore({ dataRoot: home, shared: true })
  const { store } = core
  const studio = createMcpStudio(store, core.studio)
  const speech = createMcpSpeech(core)
  const web = createWeb(core, version)
  const available = async (cmd, signal) => runLimited(cmd, ['-version'], { limit: 65536, timeout: 5000, signal })
    .then(() => true, () => false)
  async function execute(name, args, signal) {
    const result = await dispatch(name, args, signal)
    if (['realvoice_import', 'realvoice_cover', 'realvoice_separate', 'realvoice_synthesize'].includes(name)
        || name === 'realvoice_task' && args.cancel || name === 'realvoice_transcript' && args.action === 'correct'
        || name === 'realvoice_transcribe' && (args.save || args.recordingId)) core.changed()
    return result
  }
  async function dispatch(name, args, signal) {
    validate(name, args)
    signal.throwIfAborted()
    const source = () => studio.audio(args.assetId, signal)
    switch (name) {
      case 'realvoice_status': {
        const [ffmpeg, ffprobe] = await Promise.all(['ffmpeg', 'ffprobe'].map(cmd => available(cmd, signal)))
        return { version, workspace: await workspace(home), ffmpeg, ffprobe,
          sqlite: !!process.getBuiltinModule?.('node:sqlite')?.DatabaseSync, busy: core.isBusy() }
      }
      case 'realvoice_open_workbench': {
        if (args.recordingId) await speech.recording(args.recordingId)
        if (args.projectId !== undefined) await studio.checkProject(args.projectId, signal)
        return web.open(args)
      }
      case 'realvoice_library': return library(core, studio, args, signal)
      case 'realvoice_align': return studio.align(args, signal)
      case 'realvoice_models': return inventory(core, signal)
      case 'realvoice_model_retention': return core.models('retention', args.model, signal, { idleMinutes: args.idleMinutes })
      case 'realvoice_voices': return { speaking: await speech.voices(args.provider), singing: await studio.voices(signal) }
      case 'realvoice_import': {
        if (args.assetId) {
          const { id, title, durationMs, sampleRate } = await importStudioRecording(store, core.studio, args.assetId, signal)
          return { recordingId: id, title, durationMs, sampleRate, assetId: args.assetId }
        }
        if (args.synthesisId) return studio.importSynthesis(await speech.synthesis(args.synthesisId), signal)
        if (args.recordingId) return importRecordingAsset(store, core.studio, args.recordingId, signal)
        const file = await inputFile(home, args.name)
        return studio.importAudio({ name: args.name, body: read(file) }, signal)
      }
      case 'realvoice_analyze': return analyze(core, studio, speech, args, signal)
      case 'realvoice_transcribe':
        if (args.save || args.recordingId) return speech.start(args, signal)
        return speech.transcribe((await source()).file, args, signal)
      case 'realvoice_transcript': return speech.transcript(args, signal)
      case 'realvoice_synthesize': {
        const item = await speech.synthesize(args, signal)
        if (item.status !== 'done' || args.background) return item
        const asset = await studio.importSynthesis(await speech.synthesis(item.id), signal)
        return { ...item, assetId: asset.id }
      }
      case 'realvoice_separate': return studio.start({ ...args, mode: 'separate' }, signal)
      case 'realvoice_cover': return studio.start(args, signal)
      case 'realvoice_task': return args.kind && args.kind !== 'studio' ? speech.task(args)
        : studio.task(args.id, args.cancel === true, signal)
      case 'realvoice_export': return exportFile(home, args, speech, studio, signal)
    }
  }
  return { execute, native: nativeAccess(core), listen: web.listen,
    isBusy: () => core.isBusy() || web.isBusy(), async dispose() {
    await web.dispose()
    await core.dispose()
  } }
}
