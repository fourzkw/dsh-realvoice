// A sibling of the isolated workbench. Only this entry can see DSH's own
// registries. Never persist a provider id into a profile that can outlive us.
import { createHash } from 'node:crypto'
import path from 'node:path'
import { readJsonFile, writeJsonAtomic } from './storage.js'
import { VoiceError } from './voice-profile.js'
import { observeSpeech } from './speech-observer.js'
import { extensions } from './model-catalog.js'
import { nativeChoices } from './engine-registry.js'

const channels = {
  input: { kind: 'asr', service: 'speechToText', id: 'speech-to-text', name: '@deepseek-ai/dsh-experimental-speech-to-text',
    choices: nativeChoices('dictate') },
  output: { kind: 'tts', service: 'textToSpeech', id: 'text-to-speech', name: '@deepseek-ai/dsh-text-to-speech',
    choices: nativeChoices('read') },
}
const idOf = engine => 'realvoice-' + engine
const keys = Object.keys(channels)
const invalid = () => new VoiceError('native-selection', '请选择可用的语音入口和引擎。')
const unavailable = () => new VoiceError('native-missing', '请先在 DSH 插件中启用对应的语音输入或朗读功能。', 409)

function createProvider(channel, engine, engines) {
  const info = { id: idOf(engine), name: 'RealVoice · ' + channels[channel].choices[engine], location: 'host-local' }
  if (channel === 'input') {
    const local = engine === 'sensevoice' && engines.localPreparation?.()
    return {
      info: {
        ...info, languages: local?.languages || extensions[engine]?.languages || (engine === 'sensevoice' ? ['auto', 'zh', 'en', 'yue', 'ja', 'ko'] : ['auto', 'zh', 'en']),
        ...(local?.setupEstimate ? { setupEstimate: local.setupEstimate } : {}),
        ...(local?.downloadSources ? { downloadSources: local.downloadSources } : {}),
      },
      ...(local?.preparation ? { preparation: local.preparation } : {}),
      transcribe: (input, signal) => engines.listen(engine, input, signal),
    }
  }
  return {
    info: { ...info, audio: { encoding: 'pcm-s16le', sampleRate: 48000 }, maxCharacters: 1200, voices: ['RealVoice'] },
    synthesize: ({ text }, signal) => engines.speak(text, signal),
  }
}

function selection(key, service) {
  const snap = service?.snapshot()
  if (!snap) return {}
  const selected = key === 'output' ? snap.selected : snap.selection?.providerId
  const provider = snap.providers?.find(p => p.id === selected)
  return {
    selected, name: provider?.name, automatic: snap.selection?.mode === 'auto',
    ...(key === 'output' && selected === 'deepseek-tts' && provider?.location === 'cloud'
      ? { voice: provider.voice || provider.voices?.[0] } : {}),
  }
}

export function createNativeController({ entries, engines, file }) {
  const states = { input: {}, output: {} }
  const { warmups } = engines
  let prefs = { input: 'official', output: 'official', revision: 0, autoWarmup: [] }
  let disposed = false
  let work = Promise.resolve()
  function serial(run) {
    const op = work.then(run)
    work = op.catch(() => {})
    return op
  }
  function entryOf(key) {
    const { id, name } = channels[key]
    return entries().find(e => e.options.id === id && e.options.name === name)
  }
  async function snapshot() {
    const result = { revision: prefs.revision, warmups: await warmups?.list(prefs.autoWarmup) || [] }
    for (const key of keys) {
      const state = states[key]
      const current = selection(key, state.service)
      const available = Boolean(state.service && entryOf(key)?.fiber?.update)
      const active = available && prefs[key] !== 'official' && current.selected === idOf(prefs[key])
      let message = state.message || ''
      if (active) {
        try { await engines.check(prefs[key]) }
        catch (error) { message = error instanceof VoiceError ? error.message : '本机引擎暂不可用，请检查配置。' }
      }
      result[key] = { ...current, available, choice: prefs[key], active, message }
    }
    return result
  }
  async function unregister(state) {
    const registration = state.registration
    state.registration = undefined
    await registration?.close()
  }
  function register(key, engine) {
    const state = states[key]
    if (disposed || engine === 'official' || !state.service || state.registration?.engine === engine) return
    const close = state.service.register(createProvider(key, engine, engines))
    state.registration = { engine, close }
  }

  async function set(key, engine) {
    const state = states[key]
    const row = entryOf(key)
    const fiber = row?.fiber
    if (engine !== 'official' && (!fiber?.update || !state.service)) throw unavailable()
    const managed = state.managed
    const config = fiber?.rawConfig ?? fiber?.config
    if (engine === 'official') {
      // Respect any later preference change made in the host.
      if (managed && managed.fiber === fiber && config?.defaultProvider === managed.id) {
        await fiber.update({ ...config, defaultProvider: managed.previous }, true)
      }
      state.managed = undefined
      await unregister(state)
      return
    }
    if (!config?.defaultProvider) throw unavailable()
    const id = idOf(engine)
    if (state.registration?.engine !== engine) await unregister(state)
    register(key, engine)
    const previous = managed?.fiber === fiber && managed.id === config.defaultProvider
      ? managed.previous : config.defaultProvider
    state.managed = { fiber, id, previous }
    if (config.defaultProvider !== id) {
      // Cordis update(config, noSave). TTS is non-volatile and will remount
      // its service. The injection below attaches again to the new instance.
      await fiber.update({ ...config, defaultProvider: id }, true)
    }
    if (state.service && selection(key, state.service).selected !== id) {
      throw new VoiceError('native-not-selected', 'DSH 未接受这次切换，已保留原设置。', 409)
    }
  }
  function mount(key, service) {
    const state = states[key]
    state.service = service
    const { managed } = state
    const fiber = entryOf(key)?.fiber
    if (managed && !disposed) {
      const { selected, automatic } = selection(key, service)
      const restored = (automatic ? 'auto' : selected) === managed.previous
      // Re-enabling the official bundle creates a fresh instance with its
      // persisted selection. Reapply the saved choice before observing the
      // initial snapshot. A change in the running service still wins.
      if (fiber !== managed.fiber && restored) {
        state.managed = undefined
      } else {
        if (fiber && selected === managed.id) managed.fiber = fiber
        register(key, managed.id.slice('realvoice-'.length))
      }
    }
    const changed = () => {
      if (disposed || !state.managed) return
      void serial(async () => {
        if (!state.managed || disposed || service !== state.service) return
        const { selected } = selection(key, service)
        if (selected && selected !== state.managed.id) {
          state.managed = undefined
          state.message = ''
          await unregister(state)
          prefs = { ...prefs, [key]: 'official', revision: prefs.revision + 1 }
          await writeJsonAtomic(file, prefs, { mode: 0o600 })
        }
      })
    }
    void serial(async () => {
      if (disposed || service !== state.service || prefs[key] === 'official' || state.managed) return
      try {
        // A previously selected local engine must stay local if its runtime
        // disappears. Report the problem and let the user choose to restore
        // the official provider. A new selection is still checked up front.
        await set(key, prefs[key])
        state.message = ''
        if (!disposed) warmups?.restore(channels[key].kind, prefs[key])
      } catch (error) {
        await set(key, 'official').catch(() => {})
        state.message = error instanceof VoiceError ? error.message : '未能恢复上次选择，请重新选择引擎。'
      }
    })
    const unsubscribe = observeSpeech(service, changed)
    changed()
    return async () => {
      unsubscribe?.()
      if (state.service !== service) return
      state.service = undefined
      await unregister(state)
    }
  }
  function load() {
    return serial(async () => {
      const saved = await readJsonFile(file).catch(() => null)
      if (saved && keys.every(k => saved[k] === 'official' || Object.hasOwn(channels[k].choices, saved[k]))
        && Number.isSafeInteger(saved.revision) && saved.revision >= 0) {
        prefs = { input: saved.input, output: saved.output, revision: saved.revision,
          autoWarmup: warmups?.read(saved.autoWarmup) || [] }
      }
      if (!disposed) warmups?.start(prefs.autoWarmup)
    })
  }
  function change(patch) {
    return serial(async () => {
      const { channel: key, engine, revision } = patch || {}
      if (disposed) throw unavailable()
      if (revision !== prefs.revision) throw new VoiceError('native-conflict', '其他窗口已修改设置，请刷新后重试。', 409)
      if (key === 'warmup' && warmups) {
        const autoWarmup = await warmups.change(prefs.autoWarmup, engine, patch.enabled)
        if (disposed) throw unavailable()
        const next = { ...prefs, autoWarmup, revision: prefs.revision + 1 }
        await writeJsonAtomic(file, next, { mode: 0o600 })
        prefs = next
        warmups.updated(engine)
        return snapshot()
      }
      if (!keys.includes(key) || (engine !== 'official' && !Object.hasOwn(channels[key].choices, engine))) throw invalid()
      if (engine !== 'official') await engines.check(engine)
      const next = { ...prefs, [key]: engine, revision: prefs.revision + 1 }
      try {
        await set(key, engine)
        if (disposed) throw unavailable()
        await writeJsonAtomic(file, next, { mode: 0o600 })
        prefs = next
        states[key].message = ''
        if (engine !== 'official') await warmups?.select(channels[key].kind, engine)
        return snapshot()
      } catch (error) {
        await set(key, prefs[key]).catch(() => {})
        throw error
      }
    })
  }
  function dispose() {
    disposed = true
    return serial(async () => {
      await Promise.allSettled(keys.map(key => set(key, 'official')))
    })
  }
  // Do not call snapshot() here. Its engine checks read the voice profile.
  const output = () => ({ choice: prefs.output, ...selection('output', states.output.service) })
  return { mount, change, dispose, load, output, snapshot: () => serial(snapshot) }
}

export const inject = ['configEditor']
export function apply(ctx) {
  // The host selects a single workbench if the legacy bundle is also
  // present. Remain inert when that bundle owns the shared data routes.
  ctx.inject(['realVoiceEngines'], connect)
}

function connect(ctx) {
  const engines = ctx.realVoiceEngines
  const hash = createHash('sha256').update(ctx.configEditor.documentPath).digest('hex').slice(0, 24)
  const file = path.join(engines.bootstrap, 'native', hash + '.json')
  const control = createNativeController({ entries: () => ctx.configEditor.entries(), engines, file })
  void control.load()
  ctx.provide('realVoiceIntegration', { change: control.change, snapshot: control.snapshot, output: control.output })
  ctx.effect(() => control.dispose, 'realvoice.native')
  for (const key of keys) {
    const service = channels[key].service
    ctx.inject([service], child => {
      child.effect(() => control.mount(key, child.get(service)), 'realvoice.' + key)
    })
  }
}
