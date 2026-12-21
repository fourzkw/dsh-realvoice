import { setTimeout as delay } from 'node:timers/promises'
import { extensions, sherpaAsr } from './model-catalog.js'
import { ASR_ENGINES } from './asr-engine.js'
import { VoiceError } from './voice-profile.js'

// Only locally registered adapters can run at startup. An engine ID from a
// settings file or the browser is never an executable, a URL or a provider.
export function localWarmups({ tts, speech, asr, models }) {
  return [
    {
      kind: 'tts', engine: 'v5turbo', name: 'V5 Turbo', onSelect: true,
      prepare: signal => models ? models('prepare', 'v5turbo', signal, { wait: false }) : tts.prepareTurbo(),
    },
    {
      kind: 'asr', engine: 'sensevoice', name: 'SenseVoice',
      hint: '只唤醒已缓存的模型，不下载文件。',
      async prepare(signal) {
        // DSH can still be registering the local provider or checking its cache.
        for (let attempt = 0; attempt < 60; attempt++) {
          signal.throwIfAborted()
          const local = speech.localPreparation()?.preparation
          const phase = local?.snapshot().phase
          if (phase === 'standby') return local.prepare()
          if (phase && phase !== 'checking') return
          await delay(250, undefined, { signal, ref: false })
        }
      },
    },
    ...(asr?.canWarmupLocally ? [...ASR_ENGINES, ...sherpaAsr.map(id => ({ id, name: extensions[id].name }))] : []).map(({ id, name }) => ({
      kind: 'asr', engine: id, name,
      hint: '启动时加载选中的识别模型。手动接入的本机服务需提前启动。',
      supported: () => asr.canWarmupLocally(id),
      prepare: async signal => models && (sherpaAsr.includes(id) || await asr.isManaged(id))
        ? models('prepare', id, signal) : asr.warmup(id, { localOnly: true, signal }),
    })),
  ]
}

export function createModelWarmups(adapters, profile) {
  const models = new Map(adapters.map(item => [item.kind + ':' + item.engine, item]))
  const lifetime = new AbortController()
  const errors = new Map()
  let pending

  function read(value) {
    return Array.isArray(value) ? [...models.keys()].filter(id => value.includes(id)) : []
  }

  async function list(enabled) {
    const rows = []
    for (const [id, model] of models) {
      const selected = enabled.includes(id)
      const supported = !model.supported || await model.supported()
      if (!supported && !selected) continue
      const { kind, engine, name, hint } = model
      rows.push({ id, kind, engine, name, enabled: selected, hint,
        message: supported ? errors.get(id) : '当前配置不支持启动预热，已跳过。' })
    }
    return rows
  }

  async function change(current, id, enabled) {
    const model = models.get(id)
    if (!model || typeof enabled !== 'boolean' || (enabled && model.supported && !await model.supported())) {
      throw new VoiceError('invalid-warmup', '请选择支持启动预热的本机引擎。')
    }
    const next = new Set(current)
    if (enabled) next.add(id)
    else next.delete(id)
    return [...next]
  }

  async function prepare(id) {
    const model = models.get(id)
    if (!model || lifetime.signal.aborted) return
    try {
      if (model.supported && !await model.supported()) return
      lifetime.signal.throwIfAborted()
      await model.prepare(lifetime.signal)
      errors.delete(id)
    } catch (error) {
      if (!lifetime.signal.aborted) errors.set(id, error?.code === 'system-memory' ? error.message : '预热失败，请检查本机引擎。')
    }
  }

  function restore(kind, engine) {
    const id = kind + ':' + engine
    // Consume before awaiting. Restoring both native and sidebar preferences,
    // remounting a service or releasing a model must never schedule it again.
    if (pending?.delete(id)) void prepare(id)
  }

  function start(enabled) {
    if (pending) return
    pending = new Set(enabled)
    if (!pending.size) return
    void profile.get().then(({ provider, inputEngine }) => {
      restore('tts', provider)
      restore('asr', inputEngine)
    }).catch(() => {}) // Unreadable preferences cannot opt in any engine.
  }

  async function select(kind, engine) {
    const id = kind + ':' + engine
    const model = models.get(id)
    if (!model?.onSelect || lifetime.signal.aborted) return
    pending?.delete(id)
    await prepare(id)
  }

  function updated(id) {
    // Edits apply on the next start, including when a service mounts late.
    pending?.delete(id)
    errors.delete(id)
  }

  return { read, list, change, start, restore, select, updated, dispose: () => lifetime.abort() }
}
