// Session state and the official speech providers belong to Harness. All
// shared local inference, warmup and streaming run on the RealVoice worker.
import { createStore } from '../host/storage.js'
import { createModelResources } from '../host/model-resources.js'
import { createModelRegistry } from '../host/model-registry.js'
import { createVoiceProfile, VoiceError } from '../host/voice-profile.js'
import { createOfficialSpeech } from '../host/official-speech.js'
import { createNativeEngines } from '../host/native-engines.js'
import { createMediaService } from '../host/media-view.js'
import { createTtsService } from '../host/tts.js'
import { createStudio } from '../host/studio-projects.js'
import { IMPORT_LIMITS } from '../host/recording-import.js'
import { waitForProvider } from '../host/transcription.js'

export async function native(call, action, input, signal) {
  const res = await call.native(action, input, signal)
  if (res.ok) return res
  const { error } = await res.json()
  throw new VoiceError(error.code, error.message, res.status)
}

export function createHostServices(ctx, config, home, call) {
  const store = createStore(config)
  store.registry = createModelRegistry({ bootstrap: home })
  store.resources = createModelResources(store)
  const profile = createVoiceProfile(store, () => ctx.get('realVoiceIntegration')?.output?.())
  const speech = createOfficialSpeech(ctx, profile, store.resources)
  const ask = async (action, args, signal) => (await native(call, action, JSON.stringify(args), signal)).json()
  const models = (action, id, signal, options) => ask('warmup', { action, id, ...options }, signal)
  async function listen(id, { audio, language = 'auto' }, signal) {
    const query = new URLSearchParams({ id, language })
    return (await native(call, 'listen?' + query, audio, signal)).json()
  }
  const asr = {
    catalog: () => ask('asr'),
    canWarmupLocally: id => models('supported', id),
    isManaged: async () => true,
    managedRecognizer: (engine, signal) => ({
      engine, transcribe: (audio, language) => listen(engine, { audio, language }, signal),
    }),
  }
  // Only Harness can use its own cloud voice or play a historical
  // session artifact. Never pass its provider credentials to the worker.
  const local = createTtsService({ store, config, speech, profile })
  const voices = provider => provider === 'deepseek' ? local.voices(provider) : ask('voices', { provider })
  const tts = {
    catalog: () => ask('tts'),
    async status(refresh, provider) {
      if (provider === 'deepseek') return local.status(refresh, provider)
      const result = await voices(provider)
      return { ...result, voices: result.presets }
    },
    voices,
    turboState: () => ask('turbo'),
    audioFile: local.audioFile,
    history: local.history,
    async speak(sessionId, input, signal) {
      if (input.provider === 'deepseek') return local.speak(sessionId, input, signal)
      const res = await native(call, 'speak', JSON.stringify(input), signal)
      const sampleRate = Number(res.headers.get('x-sample-rate'))
      return sampleRate ? { stream: res.body, sampleRate } : { audio: Buffer.from(await res.arrayBuffer()) }
    },
  }
  const base = createNativeEngines({ store, speech, tts, asr, profile, models, waitForProvider })
  const engines = {
    ...base,
    check: id => ['sensevoice', 'v5turbo'].includes(id) ? base.check(id) : ask('check', { id }),
    listen: (id, input, signal) => id === 'sensevoice' ? base.listen(id, input, signal) : listen(id, input, signal),
  }
  const media = createMediaService(ctx, { store, speech, profile, waitForProvider, config, limits: IMPORT_LIMITS })
  // Only opened for pre-MCP DSH history links. A new job cannot be started here.
  let archive
  const studio = {
    audio: (...args) => (archive ??= createStudio(ctx, store, config, IMPORT_LIMITS)).audio(...args),
  }
  const cleanup = []
  return { config, store, profile, speech, engines, media, tts, asr, models, studio,
    onDispose: close => cleanup.push(close),
    async dispose() {
      for (const close of cleanup.splice(0)) await close()
      engines.warmups.dispose()
      local.dispose()
      media.dispose()
      store.resources.dispose()
      await archive?.dispose()
    },
  }
}
