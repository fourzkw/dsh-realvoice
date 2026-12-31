// One instance owns all queues, model leases, libraries and Studio jobs.
// Neither MCP nor the browser creates its own audio engines.
import { IMPORT_LIMITS } from './recording-import.js'
import { createTtsService } from './tts.js'
import { createNativeEngines } from './native-engines.js'
import { createMediaService } from './media-view.js'
import { createStudio } from './studio-projects.js'
import { createModelResources, modelControls } from './model-resources.js'
import { createVoiceProfile } from './voice-profile.js'
import { createOfficialSpeech } from './official-speech.js'
import { createRetention } from './model-retention.js'
import { createReferenceVoices } from './reference-voice.js'
import { createAsrEngine } from './asr-engine.js'
import { createManagedModels } from './managed-models.js'
import { createModelRegistry } from './model-registry.js'
import { createTranscriptionService, waitForProvider } from './transcription.js'
import { createStore } from './storage.js'

export function messageOf(error) {
  return String(error?.message || error || '未知错误').slice(0, 500)
}

export function createCore(config, ctx = {}, probe) {
  // One cheap invalidation counter for all clients. A queued job bumps it
  // again when its result has been committed, even if the submitter has left.
  let revision = 0
  function changed() { revision++ }
  const store = createStore(config)
  if (config.shared) Object.assign(store, { fixed: true, useGlobalModels: false, changed })
  store.resources = createModelResources(store, probe)
  if (store.fixed) store.resources.retention = createRetention(store)
  store.registry = createModelRegistry(store)
  const profile = createVoiceProfile(store, () => ctx.get?.('realVoiceIntegration')?.output?.())
  const speech = createOfficialSpeech(ctx, profile, store.resources)
  const references = createReferenceVoices(store)
  store.managed = createManagedModels(store, references)
  const media = createMediaService(ctx, { store, speech, profile, waitForProvider, config, limits: IMPORT_LIMITS })
  const studio = createStudio(ctx, store, config, IMPORT_LIMITS, references)
  const tts = createTtsService({ store, config, speech, profile, references })
  const asr = createAsrEngine({ store, config, profile })
  const transcriptions = createTranscriptionService({ speech, asr, changed: store.changed, maxCanonicalBytes: IMPORT_LIMITS.maxCanonicalBytes, messageOf })
  const models = modelControls({ store, media, tts, asr, profile })
  const engines = createNativeEngines({ store, speech, tts, asr, profile, models, waitForProvider })
  let stopping
  const cleanup = []
  function dispose() {
    return stopping ??= Promise.resolve().then(async () => {
      for (const close of cleanup.splice(0)) await close()
      engines.warmups.dispose()
      await store.resources.retention?.dispose()
      store.resources.dispose()
      transcriptions.dispose()
      media.dispose()
      tts.dispose()
      store.managed.dispose()
      references.dispose()
      asr.dispose()
      return studio.dispose()
    })
  }
  return { config, store, profile, speech, references, media, studio, tts, asr, transcriptions, models, engines,
    onDispose: close => cleanup.push(close), dispose,
    get revision() { return revision }, changed,
    isBusy: () => studio.isBusy() || tts.isBusy() || transcriptions.isBusy() || media.isBusy() ||
      ['loading', 'speaking'].includes(tts.turboState().phase) }
}
