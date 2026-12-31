// One immutable clip per sample. Only the Host resolves and verifies sample paths.
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { readJsonFile, writeJsonAtomic } from './storage.js'
import { referenceClip } from './audio-insights.js'
import { referenceLanguages } from './engine-registry.js'
import { VoiceError } from './voice-profile.js'

const idPattern = /^ref-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const isProfileId = value => typeof value === 'string' && (idPattern.test(value) || /^v5-[a-f0-9]{32}$/.test(value))
const phrases = new Map([
  ['zh', '这是我的声音。今天，我们一起做点什么？'],
  ['en', 'This is my voice. What shall we work on today?'],
  ['ja', 'こんにちは。今日は何をしましょうか。'],
  ['es', 'Esta es mi voz. ¿Qué hacemos hoy?'],
  ['ar', 'هذا صوتي. ماذا سنفعل اليوم؟'],
  ['fr', 'Voici ma voix. Que faisons-nous aujourd’hui ?'],
  ['de', 'Das ist meine Stimme. Was machen wir heute?'],
  ['it', 'Questa è la mia voce. Cosa facciamo oggi?'],
  ['pt', 'Esta é a minha voz. O que vamos fazer hoje?'],
  ['ru', 'Это мой голос. Чем займёмся сегодня?'],
  ['ko', '안녕하세요. 오늘은 무엇을 할까요?'],
  ['yue', '你好，今日我哋一齊做啲乜嘢？'],
])
export function previewPhrase(language) {
  const code = String(language || '').toLowerCase().split(/[-_]/)[0]
  return phrases.get(code) || phrases.get('zh')
}

const allows = (engine, language) => referenceLanguages.get(engine)?.includes(language)
const compatible = language => [...referenceLanguages.keys()].filter(id => allows(id, language))
const engineError = () => new VoiceError('reference-engine', '请选择支持该语种的本机参考音色引擎。')
const enabledFor = item => item.enabledEngines ?? (item.enabled ? [item.engine] : [])
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const missing = () => new VoiceError('missing-reference', '找不到所选参考音色，请重新选择。', 404)
const broken = () => new VoiceError('reference-changed', '参考片段与创建时不一致，请删除并重新建立音色。', 409)

function label(value, max) {
  if (typeof value !== 'string') return ''
  const clean = value.replace(/\s+/gu, ' ').trim()
  return clean.length <= max && !/[\x00-\x1f]/.test(clean) ? clean : ''
}

function describe(record) {
  const { id, name, language, createdAt, startMs, endMs, quality } = record
  return { id, profileId: record.profileId || id, name, language, createdAt, startMs, endMs, quality,
    enabledEngines: enabledFor(record), previewText: previewPhrase(language),
    ...(record.version === 1 ? { engine: record.engine, enabled: record.enabled } : {}) }
}

// All synthesis entry points see the same per-engine projection. The worker
// verifies the file and current engine selection at synthesis time.
export async function enabledReferences(references, engine) {
  const groups = new Map()
  for (const item of await references.list()) {
    const key = item.profileId || item.id
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  return [...groups.values()].flatMap(group => group.flatMap(({ id, name, language, profileId, ...record }, index) =>
    enabledFor(record).includes(engine) ? [{
      id, profileId, language, kind: 'reference', versionId: id,
      name: group.length > 1 ? name + ' · 朗读 ' + (index + 1) : name,
    }] : []))
}

// Both new and migrated clips use the same checks and atomic publication.
export function referenceFiles(bootstrap) {
  const directory = path.join(bootstrap, 'references')
  function location(id) {
    if (typeof id !== 'string' || !idPattern.test(id)) throw missing()
    return path.join(directory, id)
  }
  const sampleFile = id => path.join(location(id), 'sample.wav')
  const infoFile = id => path.join(location(id), 'reference.json')
  async function get(id) {
    const stat = await fs.lstat(location(id)).catch(() => null)
    if (!stat?.isDirectory()) throw missing()
    const item = await readJsonFile(infoFile(id))
    if (!item || typeof item !== 'object' || 'port' in item || ![1, 2].includes(item.version)) throw missing()
    if (item.version === 1) {
      if (!referenceLanguages.has(item.engine)) throw missing()
      if (!allows(item.engine, item.language) || typeof item.enabled !== 'boolean' || 'enabledEngines' in item) throw broken()
    } else {
      const targets = compatible(item.language)
      const grants = item.enabledEngines
      if ('engine' in item || 'enabled' in item || !targets.length || !Array.isArray(grants)
        || grants.length > targets.length || new Set(grants).size !== grants.length
        || grants.some(id => !targets.includes(id))) throw broken()
    }
    if (item.id !== id || item.profileId !== undefined && !isProfileId(item.profileId) ||
        typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt)) || !label(item.prompt, 300) || !label(item.name, item.profileId ? 60 : 40)) throw broken()
    return item
  }
  async function verifiedSample(item) {
    const file = sampleFile(item.id)
    const stat = await fs.lstat(file).catch(() => null)
    if (!stat?.isFile() || stat.size > 320044) throw broken()
    const audio = await fs.readFile(file)
    if (hash(audio) !== item.digest) throw broken()
    return audio
  }
  async function save(item, audio, signal) {
    const target = location(item.id)
    await fs.mkdir(directory, { recursive: true, mode: 0o700 })
    const temp = await fs.mkdtemp(path.join(directory, '.creating-'))
    try {
      await fs.writeFile(path.join(temp, 'sample.wav'), audio, { mode: 0o600, flag: 'wx', signal })
      await writeJsonAtomic(path.join(temp, 'reference.json'), item, { mode: 0o600 })
      signal?.throwIfAborted()
      await fs.rename(temp, target)
      return describe(item)
    } catch (error) {
      await fs.rm(temp, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  }
  return { directory, location, sampleFile, infoFile, get, verifiedSample, save }
}

export function createReferenceVoices(store) {
  const { directory, location, sampleFile, infoFile, get, verifiedSample, save } = referenceFiles(store.bootstrap)
  const life = new AbortController()
  let rendering
  let writes = Promise.resolve()
  function serialized(fn) {
    const next = writes.then(fn)
    writes = next.catch(() => {})
    return next
  }
  async function list() {
    const all = await fs.readdir(directory, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    const items = []
    for (const entry of all) {
      if (!entry.isDirectory() || !idPattern.test(entry.name)) continue
      const item = await get(entry.name).catch(() => null)
      if (item) items.push(describe(item))
    }
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }
  async function add(root, data, signal, profile) {
    if (data.profileId && profile?.id !== data.profileId) throw missing()
    // Legacy clients requested a specific engine and expect a v1 response.
    const legacy = Object.hasOwn(data, 'engine')
    if (Object.hasOwn(data, 'port') || (legacy && !referenceLanguages.has(data.engine))) throw engineError()
    const { language, recordingId, startMs, endMs } = data
    const name = label(profile?.name || data.name, profile ? 60 : 40)
    const prompt = label(data.prompt, 300)
    if (!compatible(language).length || (legacy && !allows(data.engine, language)) || !name || !prompt) {
      throw new VoiceError('bad-reference', '请填写音色名称、语种和准确的原话。')
    }
    const { audio, report } = await referenceClip(root, recordingId, startMs, endMs)
    signal?.throwIfAborted()
    const id = 'ref-' + randomUUID()
    const createdAt = new Date().toISOString()
    const item = {
      ...(legacy ? { version: 1, engine: data.engine, enabled: true } : { version: 2, enabledEngines: compatible(language) }),
      id, ...(profile && { profileId: profile.id }), name, language, recordingId, startMs, endMs, prompt, createdAt, digest: hash(audio),
      quality: { rmsDb: report.rmsDb, quietPercent: report.quietPercent, nearClipPercent: report.nearClipPercent },
    }
    return save(item, audio, signal)
  }
  // Preview and playback share the same verification and cancellation path.
  async function acquire(id, { preview = false, version, engine }) {
    if (rendering) throw new VoiceError('reference-busy', '上一次参考音色合成仍在进行。', 409)
    const controller = new AbortController()
    rendering = { id, engine, controller }
    const release = () => { if (rendering?.controller === controller) rendering = null }
    try {
      await writes
      const item = await get(id)
      if (engine === undefined) engine = item.engine
      if (!preview && item.version === 1 && item.engine !== engine) throw missing()
      if (!allows(engine, item.language)) throw engineError()
      if (!preview && (!enabledFor(item).includes(engine) || version !== id)) {
        throw new VoiceError('reference-disabled', '该引擎下的音色已停用，请在音色库中恢复。', 409)
      }
      await verifiedSample(item)
      const signal = AbortSignal.any([controller.signal, life.signal])
      signal.throwIfAborted()
      return {
        engine, voice: { reference: sampleFile(id), prompt: item.prompt, language: item.language },
        signal, release,
      }
    } catch (error) { release(); throw error }
  }

  async function preview({ id, engine }, requestSignal, renderers) {
    const grant = await acquire(id, { preview: true, engine })
    try {
      const signal = AbortSignal.any([grant.signal, AbortSignal.timeout(120000), requestSignal].filter(Boolean))
      signal.throwIfAborted()
      const input = { text: previewPhrase(grant.voice.language), speed: 1, signal }
      const render = renderers[grant.engine]
      if (!render) throw engineError()
      const audio = await render(input, grant.voice)
      signal.throwIfAborted()
      return { audio }
    } finally { grant.release() }
  }

  function change(data, beforeRemove) {
    return serialized(async () => {
      const { id, action } = data
      const item = await get(id)
      if (action === 'remove') {
        await beforeRemove?.(id)
        if (rendering?.id === id) rendering.controller.abort()
        await fs.rm(location(id), { recursive: true, force: true, maxRetries: 3 })
        return { removed: true }
      }
      const engine = data.engine === undefined ? item.engine : data.engine
      if (!allows(engine, item.language)) throw engineError()
      const enabled = new Set(enabledFor(item))
      if (action === 'enable') {
        await verifiedSample(item)
        enabled.add(engine)
      } else if (action === 'disable') {
        if (rendering?.id === id && (rendering.engine ?? item.engine) === engine) rendering.controller.abort()
        enabled.delete(engine)
      } else throw new VoiceError('bad-action', '未知的音色操作。')
      // Keep a legacy single-engine entry until another engine is selected.
      if (item.version === 1 && (engine === item.engine || action === 'disable')) {
        item.enabled = enabled.has(item.engine)
      } else {
        item.version = 2
        item.enabledEngines = [...enabled]
        delete item.engine
        delete item.enabled
      }
      await writeJsonAtomic(infoFile(id), item, { mode: 0o600 })
      return describe(item)
    })
  }

  return {
    list, add, change, preview,
    sample: async id => verifiedSample(await get(id)),
    // Serialize binding with removal so no version can outlive its sample.
    bindSpeech: serialized,
    async singingSource(id) {
      const item = await get(id)
      await verifiedSample(item)
      return { file: sampleFile(id), digest: item.digest, profileId: item.profileId || id }
    },
    pinTurbo: (id, version) => acquire(id, { version, engine: 'v5turbo' }),
    pinIndex: (id, version) => acquire(id, { version, engine: 'indextts' }),
    dispose() { life.abort() },
  }
}
