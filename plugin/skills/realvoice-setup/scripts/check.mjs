import path from 'node:path'
import { promises as fs } from 'node:fs'
import { resolveHome } from '../../../mcp/home.js'
import { createAsrEngine } from '../../../host/asr-engine.js'
import { createTurboEngine } from '../../../host/v5turbo.js'
import { runtimeFor, localAsr } from '../../../host/local-runtime.js'
import { parseCanonicalWav } from '../../../host/speech.js'

const [id, first, last, extra] = process.argv.slice(2)
let phase = 'arguments'
let worker
try {
  const sample = last ?? first
  if (!['paraformer', 'nano', 'v5turbo'].includes(id) || !sample || extra !== undefined || last && !first) {
    throw Error('Usage: node check.mjs <paraformer|nano|v5turbo> [absolute-library-directory] <test.wav|voice-id>')
  }
  const store = { bootstrap: resolveHome(last ? first : undefined), useGlobalModels: false }
  phase = 'configuration'
  const runtime = await runtimeFor(store)
  if (!runtime) throw Error('No effective RealVoice version 1 configuration')
  const signal = AbortSignal.timeout(600000)
  const report = { engine: id }
  if (id === 'v5turbo') {
    worker = createTurboEngine({ store })
    const engine = await worker.status()
    if (!engine.available || !engine.voices.some(row => row.id === sample)) throw Error('Check V5 files, voice ID, preset status and WAV hash')
    phase = 'synthesis'
    const wav = await engine.render({ voice: sample, text: '这是一段本机语音测试。', speed: 1, signal })
    report.device = worker.state().device || runtime.config.tts.device
    phase = 'waveform'
    if (wav.length < 9600 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.readUInt16LE(22) !== 1 ||
      wav.readUInt32LE(24) !== 48000 || wav.readUInt16LE(34) !== 16) throw Error('Unexpected WAV format')
    const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2)
    if (!pcm.some(value => Math.abs(value) > 32)) throw Error('Silent result')
    Object.assign(report, { rate: 48000, channels: 1, samples: pcm.length })
  } else {
    const local = await localAsr(store, id)
    if (!local || local.broken) throw Error('Check asr.' + id + ' paths, device and required model files')
    phase = 'test-wav'
    if ((await fs.stat(sample)).size > 60 * 32000 + 4096) throw Error('Use a short test sample')
    const audio = parseCanonicalWav(await fs.readFile(sample))
    if (!audio?.length) throw Error('Use a 16 kHz mono PCM16 WAV')
    phase = 'transcription'
    worker = createAsrEngine({ store })
    const result = await worker.transcribe({ engine: id, audioPath: path.resolve(sample), signal, localOnly: true })
    report.device = (await worker.status()).engines.find(row => row.id === id)?.device || local.device
    phase = 'timestamps'
    if (!result.segments.length || result.segments.some(row => !row.text.trim() || !Number.isInteger(row.startMs) ||
      !Number.isInteger(row.endMs) || row.startMs < 0 || row.endMs <= row.startMs)) throw Error('Missing text or invalid timestamps')
    report.segments = result.segments.length
  }
  console.log(JSON.stringify({ ok: true, ...report }))
} catch (error) {
  const message = error.code && !String(error.code).startsWith('asr-') ? 'Check input files and permissions' : error.message
  console.error(JSON.stringify({ ok: false, phase, message }))
  process.exitCode = 1
} finally {
  worker?.dispose()
}
