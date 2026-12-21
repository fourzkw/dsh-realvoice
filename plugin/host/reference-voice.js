/** Engine-scoped reference clips for local synthesis workers.
 * Only the Host resolves and verifies sample paths.
 */
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { readJsonFile, writeJsonAtomic } from './storage.js'
import { referenceClip } from './audio-insights.js'
import { VoiceError } from './voice-profile.js'

const idPattern = /^ref-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const phrases = new Map([
  ['zh', '这是我的声音。今天，我们一起做点什么？'],
  ['en', 'This is my voice. What shall we work on today?'],
  ['ja', 'こんにちは。今日は何をしましょうか。'],
  ['es', 'Esta es mi voz. ¿Qué hacemos hoy?'],
  ['ar', 'هذا صوتي. ماذا سنفعل اليوم؟'],
  ['ko', '안녕하세요. 오늘은 무엇을 할까요?'],
  ['yue', '你好，今日我哋一齊做啲乜嘢？'],
])
const allows = (engine, language) => engine === 'indextts' ? ['zh', 'en', 'ja', 'es', 'ar'].includes(language)
  : engine === 'v5turbo' && ['zh', 'en', 'ja', 'ko', 'yue'].includes(language)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const missing = () => new VoiceError('missing-reference', '找不到所选参考音色，请重新选择。', 404)
const broken = () => new VoiceError('reference-changed', '参考片段与创建时不一致，请删除并重新建立音色。', 409)

function label(value, max) {
  if (typeof value !== 'string') return ''
  const clean = value.replace(/\s+/gu, ' ').trim()
  return clean.length <= max && !/[\x00-\x1f]/.test(clean) ? clean : ''
}

function describe(record) {
  const { id, name, engine, language, createdAt, enabled, startMs, endMs, quality } = record
  return { id, name, engine, language, createdAt, enabled, startMs, endMs, quality }
}

export function createReferenceVoices(store) {
  const directory = path.join(store.bootstrap, 'references')
  const proofs = new Map()
  const life = new AbortController()
  let rendering
  let writes = Promise.resolve()
  function serialized(fn) {
    const next = writes.then(fn)
    writes = next.catch(() => {})
    return next
  }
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
    if (!['v5turbo', 'indextts'].includes(item?.engine)) throw missing()
    if (item.id !== id || item.version !== 1 || !item.authorizedAt
      || !allows(item.engine, item.language) || !label(item.prompt, 300) || !label(item.name, 40)
      || typeof item.enabled !== 'boolean') throw broken()
    return item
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
  async function add(root, data, signal) {
    if (data?.authorized !== true) throw new VoiceError('need-consent', '请确认你有权使用这段声音。')
    if (!['v5turbo', 'indextts'].includes(data.engine) || Object.hasOwn(data, 'port')) {
      throw new VoiceError('reference-engine', '参考音色仅支持本机 V5 Turbo 和 IndexTTS，请刷新后重新添加。')
    }
    const { language, recordingId, startMs, endMs } = data
    const name = label(data.name, 40)
    const prompt = label(data.prompt, 300)
    if (!allows(data.engine, language) || !name || !prompt) {
      throw new VoiceError('bad-reference', '请填写音色名称、语种和准确的原话。')
    }
    const { audio, report } = await referenceClip(root, recordingId, startMs, endMs)
    signal?.throwIfAborted()
    const id = 'ref-' + randomUUID()
    const createdAt = new Date().toISOString()
    const item = {
      version: 1, id, name, engine: data.engine, language, recordingId, startMs, endMs, prompt,
      createdAt, authorizedAt: createdAt, enabled: false, digest: hash(audio),
      quality: { rmsDb: report.rmsDb, quietPercent: report.quietPercent, nearClipPercent: report.nearClipPercent },
    }
    await fs.mkdir(directory, { recursive: true, mode: 0o700 })
    const temp = await fs.mkdtemp(path.join(directory, '.creating-'))
    try {
      await fs.writeFile(path.join(temp, 'sample.wav'), audio, { mode: 0o600, flag: 'wx', signal })
      await writeJsonAtomic(path.join(temp, 'reference.json'), item, { mode: 0o600 })
      signal?.throwIfAborted()
      await fs.rename(temp, location(id))
      return describe(item)
    } catch (error) {
      await fs.rm(temp, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  }
  async function verifiedSample(item) {
    const file = sampleFile(item.id)
    const stat = await fs.lstat(file).catch(() => null)
    if (!stat?.isFile() || stat.size > 320044) throw broken()
    const audio = await fs.readFile(file)
    if (hash(audio) !== item.digest) throw broken()
    return audio
  }
  // Preview and playback share the same verification and cancellation path.
  async function acquire(id, { preview = false, version, engine }) {
    if (rendering) throw new VoiceError('reference-busy', '上一次参考音色合成仍在进行。', 409)
    const controller = new AbortController()
    rendering = { id, controller }
    const release = () => { if (rendering?.controller === controller) rendering = null }
    try {
      await writes
      const item = await get(id)
      if (!preview && item.engine !== engine) throw missing()
      if (!preview && (!item.enabled || version !== id)) {
        throw new VoiceError('reference-disabled', '请先在音色库中试听并启用参考音色。', 409)
      }
      await verifiedSample(item)
      const signal = AbortSignal.any([controller.signal, life.signal])
      signal.throwIfAborted()
      return {
        engine: item.engine, voice: { reference: sampleFile(id), prompt: item.prompt, language: item.language },
        signal, release,
      }
    } catch (error) { release(); throw error }
  }

  async function preview(id, requestSignal, previewTurbo, previewIndex) {
    const grant = await acquire(id, { preview: true })
    try {
      const signal = AbortSignal.any([grant.signal, AbortSignal.timeout(120000), requestSignal].filter(Boolean))
      signal.throwIfAborted()
      const input = { text: phrases.get(grant.voice.language), speed: 1, signal }
      const audio = await (grant.engine === 'indextts' ? previewIndex : previewTurbo)(input, grant.voice)
      signal.throwIfAborted()
      const proof = randomUUID()
      proofs.set(id, { proof, until: Date.now() + 15 * 60_000 })
      return { audio, proof }
    } finally { grant.release() }
  }

  function change(data) {
    return serialized(async () => {
      const { id, action, proof } = data
      const item = await get(id)
      if (action === 'remove') {
        if (rendering?.id === id) rendering.controller.abort()
        proofs.delete(id)
        await fs.rm(location(id), { recursive: true, force: true, maxRetries: 3 })
        return { removed: true }
      }
      if (action === 'enable') {
        const expected = proofs.get(id)
        if (!expected || expected.proof !== proof || expected.until <= Date.now()) {
          throw new VoiceError('preview-required', '请重新试听生成的声音，再确认启用。', 409)
        }
        await verifiedSample(item)
        item.enabled = true
      } else if (action === 'disable') {
        if (rendering?.id === id) rendering.controller.abort()
        item.enabled = false
      } else throw new VoiceError('bad-action', '未知的音色操作。')
      proofs.delete(id)
      await writeJsonAtomic(infoFile(id), item, { mode: 0o600 })
      return describe(item)
    })
  }

  return {
    list, add, change, preview,
    sample: async id => verifiedSample(await get(id)),
    pinTurbo: (id, version) => acquire(id, { version, engine: 'v5turbo' }),
    pinIndex: (id, version) => acquire(id, { version, engine: 'indextts' }),
    dispose() { life.abort(); proofs.clear() },
  }
}
