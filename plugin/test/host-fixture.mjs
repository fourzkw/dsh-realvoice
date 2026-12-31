import { createCore } from '../host/core.js'
import { mountRoutes } from '../host/routes.js'
import { registerAudioWorkbenchTools } from '../host/tools.js'
import { importSessionAttachment } from '../host/recording-import.js'

// Old tool contract fixtures also exercise the native services and session boundary.
export function registerTestWorkbench(ctx, config, reading = {}) {
  const core = registerWorkbench(ctx, config, async () => ({
    physicalMiB: 16384, commitMiB: 16384, reserveMiB: 4096, ...reading,
  }))
  const { store, transcriptions } = core
  ctx.effect(() => registerAudioWorkbenchTools(ctx, {
    ...core,
    importAttachment: (call, id, signal) => importSessionAttachment(ctx, call, id, signal, config.ffmpegCommand, store),
    start: transcriptions.start, transcription: transcriptions.state,
    cancel: transcriptions.cancel, correct: transcriptions.correct,
  }), 'audio-workbench.tools')
  return core
}

function registerWorkbench(ctx, config, probe) {
  const core = createCore(config, ctx, probe)
  ctx.provide?.('realVoiceEngines', core.engines)
  ctx.effect(() => core.dispose, 'audio-workbench.jobs')
  ctx.effect(() => mountRoutes(core, route => ctx.connection.fetch.register(route), ctx), 'audio-workbench.routes')
  return core
}
