import { fileURLToPath } from 'node:url'
import { promises as fs } from 'node:fs'
import { extensions, sherpaAsr } from './model-catalog.js'
import { requireModel, resolveModel } from './model-files.js'
import { modelOutputs } from './local-runtime.js'
import { createAsrWorkers } from './managed-asr.js'
import { VoiceError } from './voice-profile.js'
import { inspectWav } from './speech.js'
import { renderTemporary } from './dialogue.js'
import { enabledReferences } from './reference-voice.js'
import { freeVram } from './gemma-memory.js'

const script = fileURLToPath(new URL('../tools/asr/model_worker.py', import.meta.url))
const failed = code => new VoiceError('model-worker', code === 'environment'
  ? '推理环境不完整，请检查模型文件和所选框架的依赖版本。'
  : '本机模型推理失败，请检查环境、输入和剩余内存。', 502)

export function createManagedModels(store, references, start, probe = freeVram) {
  async function checkDevice(entry, signal) {
    if (entry.device === 'cuda') {
      const free = await probe(entry.root, signal || new AbortController().signal)
      if (free == null || free < extensions[entry.id].cuda + entry.cudaReserveMiB) {
        throw new VoiceError('model-vram', '可用显存不足或无法确认，请释放其他模型后重试。', 503)
      }
    }
  }
  const pool = createAsrWorkers(start, store.resources, { script, failure: failed, checkDevice })
  function run(entry, signal, frame, realtime = false) {
    return pool.run(entry, { signal, frame, realtime })
  }

  async function recognizer(id, signal, realtime = false) {
    const entry = await requireModel(store, id)
    if (!sherpaAsr.includes(entry.runtime)) throw failed()
    return { engine: id, providerId: 'asr:' + id, name: entry.name, signal,
      async transcribe(wav) {
        const result = await run(entry, signal, { op: 'recognize', wav: Buffer.from(wav).toString('base64') }, realtime)
        if (typeof result.text !== 'string' || result.text.length > 40000) throw failed()
        return { text: result.text.trim() }
      } }
  }

  async function synthesis(id, preview) {
    const entry = await resolveModel(store, id)
    if (extensions[entry.runtime || id]?.kind !== 'tts') throw failed()
    const voices = !entry.available ? [] : entry.voice ? [entry.voice] : await enabledReferences(references, id)
    return {
      mode: entry.runtime || id, engine: id, label: entry.name || extensions[id]?.name || id, source: 'local', configured: entry.configured,
      available: entry.available && voices.length > 0, remote: false, voices, maxTextLength: 1200,
      message: entry.reason || (voices.length ? '' : '请在音色库用 IndexTTS 试听并启用一个参考音色。'),
      speeds: [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2],
      async synthesize({ text, signal, outputPath, speed, voice, voiceVersion, realtime = false }) {
        if (!entry.available) throw new VoiceError('model-unavailable', entry.reason, 409)
        const grant = id === 'indextts' && !preview ? await references.pinIndex(voice, voiceVersion) : null
        try {
          const ref = preview || grant?.voice
          const stop = grant ? AbortSignal.any([grant.signal, signal].filter(Boolean)) : signal
          await modelOutputs(entry.root, [outputPath], stop, output =>
            run(entry, stop, { op: 'synthesize', text, speed, output, reference: ref?.reference, language: ref?.language }, realtime), 60 * 1024 * 1024)
          const stat = await fs.lstat(outputPath).catch(() => null)
          if (!stat?.isFile() || stat.size > 60 * 1024 * 1024) throw failed()
          const info = inspectWav(await fs.readFile(outputPath, { signal: stop }).catch(() => {
            stop?.throwIfAborted()
            throw failed()
          }))
          if (info?.audioFormat !== 1 || info.bitsPerSample !== 16 || !info.dataBytes) throw failed()
          return { info, bytes: stat.size }
        } finally { grant?.release() }
      },
    }
  }
  return { recognizer, synthesis, phase: pool.phase, activeIds: pool.activeIds, device: pool.device, release: pool.release, dispose: pool.dispose,
    async prepare(id, signal) {
      if (extensions[id]?.kind === 'understanding') throw failed()
      return run(await requireModel(store, id), signal)
    },
    async preview(request, reference) {
      return renderTemporary(await synthesis('indextts', reference), request, store)
    },
  }
}
