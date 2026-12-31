import { writeFile } from 'node:fs/promises'
import { setImmediate as yieldTurn, setTimeout as delay } from 'node:timers/promises'
import { complement, followVoice, room, silenceRests } from './studio-vocal.js'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { runLimited, probeMedia } from './media-codec.js'
import { localEnv, modelOutputs } from './local-runtime.js'
import { freeVram } from './gemma-memory.js'
import { fail } from './studio-assets.js'
import { bridge, engines, isReferenceEngine } from './studio-engines.js'

const flags = ['-nostdin', '-loglevel', 'error', '-threads', '2']
const input = file => ['-protocol_whitelist', 'file', '-format_whitelist', 'wav,mp3,mov,aac,ogg,flac,matroska,webm', '-i', file]
export const frames = (ms, rate) => Math.round(ms * rate / 1000)
const span = ({ startMs, endMs, rate, originMs = 0 }) =>
  frames(originMs + endMs, rate) - frames(originMs + startMs, rate)

async function ffmpeg(codec, args, output, signal) {
  await runLimited(codec.ffmpegCommand || 'ffmpeg', [...flags, ...args, '-map_metadata', '-1', '-c:a', 'pcm_s16le', '-f', 'wav', output],
    { limit: 1024, timeout: 600000, signal })
}

export async function encodeMp3(codec, source, output, signal) {
  await runLimited(codec.ffmpegCommand || 'ffmpeg', [...flags, ...input(source), '-map', '0:a:0', '-map_metadata', '-1',
    '-c:a', 'libmp3lame', '-b:a', '320k', '-f', 'mp3', output], { limit: 1024, timeout: 600000, signal })
}

// Import only the soundtrack, never video frames, cover images or metadata.
// Single-track audio files pass through byte-for-byte.
export async function soundtrack(codec, file, signal) {
  const info = await probeMedia(file, codec, signal)
  if (!info.tracks.some(t => t.type === 'video')) return { file, info }
  const tracks = info.tracks.filter(t => t.type === 'audio')
  const track = tracks[0]
  if (tracks.length !== 1 || !track.sampleRate || ![1, 2].includes(track.channels)) {
    fail('format', '请提供只含一条单声道或立体声音轨的视频。', 415)
  }
  const rate = track.sampleRate === 48000 ? 48000 : 44100
  const duration = track.durationMs || info.durationMs
  if (frames(duration, rate) * 4 + 1024 > codec.maxFileBytes) {
    fail('large', '视频提取后的音频过大，请先截取需要的片段。', 413)
  }
  const wav = file + '.wav'
  await ffmpeg(codec, [...input(file), '-map', '0:' + track.index, '-map_metadata', '-1', '-vn',
    '-ac', '2', '-ar', String(rate), '-t', String(duration / 1000)], wav, signal)
  return { file: wav }
}

// Limit the search to one sample per ms and three minutes per track. Level
// each half-second independently so a loud intro cannot dictate the offset.
async function alignmentTrack(codec, file, signal) {
  const { data } = await runLimited(codec.ffmpegCommand || 'ffmpeg', [...flags, ...input(file), '-map', '0:a:0',
    '-af', 'highpass=f=55,aresample=1000:cutoff=0.86', '-ac', '1', '-t', '180', '-f', 'f32le', '-'],
    { limit: 180001 * 4, signal, timeout: 120000 })
  const track = new Float32Array(data.buffer, data.byteOffset, data.length / 4)
  if (track.length < 6000) fail('alignment', '自动对齐需要至少 6 秒的歌曲和伴奏，可手动设置偏移。', 422)
  for (let t = 0; t < track.length; t += 500) {
    const end = Math.min(t + 500, track.length)
    let power = 0
    for (let i = t; i < end; i++) power += track[i] ** 2
    const level = Math.sqrt(power / (end - t) + 1e-4)
    for (let i = t; i < end; i++) track[i] /= level
  }
  return track
}

// Find one clear correlation peak, then verify it at full resolution across
// the overlap. Reject loops, different tempos and ambiguous versions.
export async function backingOffset(codec, source, accompaniment, signal) {
  const song = await alignmentTrack(codec, source, signal)
  const bed = await alignmentTrack(codec, accompaniment, signal)
  const first = -Math.min(60000, bed.length - 6000)
  const last = Math.min(60000, song.length - 6000)
  const start = lag => Math.max(0, lag)
  const end = lag => Math.min(song.length, bed.length + lag)
  function score(lag, from, until, hop = 1) {
    let xx = 0, yy = 0, xy = 0
    for (let i = from; i < until; i += hop) {
      const x = song[i], y = bed[i - lag]
      xx += x * x
      yy += y * y
      xy += x * y
    }
    return Math.abs(xy) / (Math.sqrt(xx * yy) + 1e-6)
  }
  const scores = new Float32Array(last - first + 1)
  let peak = first
  for (let lag = first; lag <= last; lag++) {
    if (lag % 4096 === 0) await yieldTurn(null, { signal })
    const hop = Math.max(1, Math.floor((end(lag) - start(lag)) / 1024))
    scores[lag - first] = score(lag, start(lag), end(lag), hop)
    if (scores[lag - first] > scores[peak - first]) peak = lag
  }
  const ambiguous = scores.some((r, i) => Math.abs(i + first - peak) > 6 && r >= scores[peak - first] - .06)
  let best = 0, offset = peak
  for (let lag = Math.max(first, peak - 3); lag <= Math.min(last, peak + 3); lag++) {
    const r = score(lag, start(lag), end(lag))
    if (r > best) { offset = lag; best = r }
  }
  const width = Math.floor((end(offset) - start(offset)) / 6)
  let matches = 0
  for (let i = 0; i < 6; i++) {
    const at = start(offset) + i * width
    if (score(offset, at, at + width) > .25) matches++
  }
  if (ambiguous || best < .26 || matches < 4) fail('alignment', '没找到稳定的同版伴奏，已保留原偏移。请试听后手动微调。', 422)
  return offset
}

// Always round both ends relative to the project origin. Padding is explicit:
// a positive offset delays the backing track, a negative one trims its start.
export async function clip(codec, file, output, range, signal, offset = 0) {
  const { startMs, rate, originMs = 0 } = range
  const length = span(range)
  const at = frames(originMs + startMs, rate) - frames(originMs, rate) - frames(offset, rate)
  const start = Math.max(0, at)
  const delay = Math.min(length, Math.max(0, -at))
  const filters = ['aresample=' + rate, 'atrim=start_sample=' + start + ':end_sample=' + (start + length),
    'asetpts=PTS-STARTPTS', 'adelay=' + delay + 'S:all=1', 'apad=whole_len=' + length, 'atrim=end_sample=' + length]
  await ffmpeg(codec, [...input(file), '-map', '0:a:0', '-vn', '-ac', '2', '-ar', String(rate), '-af', filters.join(',')], output, signal)
}

// A fixed attenuation preserves phrasing. Reserve true peak headroom even
// for solo tracks: sample peak limiting alone can still clip on playback.
async function headroom(codec, inputs, filters, balance, signal) {
  const { log } = await runLimited(codec.ffmpegCommand || 'ffmpeg', [...flags, '-hide_banner', '-nostats',
    '-loglevel', 'info', ...inputs, '-filter_complex', filters + ',ebur128=peak=true:framelog=verbose[meter]',
    '-map', '[meter]', '-f', 'null', '-'], { limit: 1024, diagnostic: true, signal, timeout: 600000 })
  const integrated = Number(/\bI:\s+([-\d.]+) LUFS/.exec(log)?.[1])
  const peak = Number(/Peak:\s+([-\d.]+) dBFS/.exec(log)?.[1])
  const loudness = balance && Number.isFinite(integrated) ? -14.5 - integrated : 0
  return Math.min(0, loudness, Number.isFinite(peak) ? -1.6 - peak : 0)
}

// FFmpeg 6 uses gtype. Newer builds may still list it but only honor irnorm.
export function afirNormalization(help) {
  if (/^\s*irnorm\s+</m.test(help)) return 'irnorm=-1'
  if (/^\s*gtype\s+</m.test(help)) return 'gtype=-1'
  fail('reverb', '当前 FFmpeg 不支持所需的 afir 混响参数，请更新 FFmpeg 或关闭空间混响。', 503)
}

const afirOptions = new Map()
async function roomNormalization(codec, signal) {
  const command = codec.ffmpegCommand || 'ffmpeg'
  if (!afirOptions.has(command)) {
    const { data } = await runLimited(command, ['-hide_banner', '-h', 'filter=afir'],
      { limit: 65536, timeout: 5000, signal })
    afirOptions.set(command, afirNormalization(data.toString('utf8')))
  }
  return afirOptions.get(command)
}

export async function mix(codec, vocal, bed, output, settings, range, signal, secondary, guide) {
  const { rate, startMs, endMs } = range
  const length = span(range)
  const natural = !!(settings.natural && guide)
  const raw = file => ['-f', 'f32le', '-ar', String(rate), '-ac', '2', '-i', file]
  const processed = output + '.vocal.f32'
  if (natural) await followVoice(guide, vocal, processed, rate, endMs - startMs, signal)
  const args = natural ? raw(processed) : input(vocal)
  let filters = '[0:a:0]' + (natural ? 'highpass=f=63,' : '') + 'volume=' + settings.vocalDb + 'dB'
  const tracks = []
  if (secondary) tracks.push([secondary, settings.singerId ? settings.othersDb : settings.harmonyDb])
  if (bed) tracks.push([bed, settings.bedDb])
  if (settings.reverb) {
    const normalization = await roomNormalization(codec, signal)
    const ir = output + '.room.f32'
    await writeFile(ir, room(rate), { signal })
    args.push(...raw(ir))
    filters += ',asplit=2[direct][send];[send][1:a:0]afir=' + normalization + ':minp=512:maxp=4096,' +
      'volume=' + (settings.reverb / 100) + '[room];[direct][room]amix=inputs=2:normalize=0:duration=first'
  }
  if (tracks.length) {
    filters += '[v]'
    let labels = '[v]'
    tracks.forEach(([file, db], i) => {
      args.push(...input(file))
      filters += ';[' + (i + (settings.reverb ? 2 : 1)) + ':a:0]volume=' + db + 'dB[a' + i + ']'
      labels += '[a' + i + ']'
    })
    filters += ';' + labels + 'amix=inputs=' + (tracks.length + 1) + ':normalize=0:duration=first'
  }
  const balance = natural && tracks.length > 0
  const limiter = ',alimiter=limit=' + (natural || settings.reverb ? '0.92' : '0.97') + ':level=0:latency=1'
  // Balance a natural mix before limiting to avoid pumping. In manual and
  // solo mode keep the requested gain, then measure the limited waveform.
  if (!balance) filters += limiter
  filters += ',volume=' + await headroom(codec, args, filters, balance, signal) + 'dB'
  if (balance) filters += limiter
  filters += ',apad=whole_len=' + length + ',atrim=end_sample=' + length + '[out]'
  await ffmpeg(codec, [...args, '-filter_complex', filters, '-map', '[out]', '-ar', String(rate), '-ac', '2'], output, signal)
}

// Never store Python diagnostics, file paths, exception details or model names
// from stderr. Only report one of these fixed messages for a failed worker.
function diagnostic(chunk) {
  if (/CUDA out of memory|CUBLAS_STATUS_ALLOC_FAILED|CUDA error: out of memory/i.test(chunk)) {
    return '推理时显存不足，请释放闲置模型后重试。'
  }
  if (/WinError 1455|MemoryError|not enough memory|paging file is too small/i.test(chunk)) {
    return '推理时内存或系统提交余量不足，请释放闲置模型后重试。'
  }
  if (/ENOSPC|No space left on device|WinError 112/i.test(chunk)) return '资料库磁盘空间不足，请腾出空间后重试。'
  if (/ModuleNotFoundError|No module named|DLL load failed/i.test(chunk)) return '当前引擎缺少本机依赖，请检查 Python 环境与依赖目录。'
}

function workerMessage(kind, runtime, code) {
  if (runtime.duet && code !== 3) return '双人叠唱处理失败，请检查 UNMIXX、歌手模型和可用内存，或关闭叠唱增强。'
  if (kind === 'singing' && code === 3 && isReferenceEngine(runtime.engine)) return '歌声音色参考过轻或无声，请换一段清晰的独唱。'
  if (kind === 'singing') return '歌声转换失败，请检查引擎依赖、离线模型、设备与可用内存。'
  if (runtime.engine === 'singer') return code === 3 ? '参考片段人声太弱，请改选清晰的独唱。' :
    '歌手提取失败，请检查 ACappellaSet K6 模型、推理依赖和可用内存。'
  if (runtime.engine === 'roformer' || runtime.engine === 'dereverb') {
    return (runtime.engine === 'roformer' ? '提取人声' : '去混响') + '失败，请检查 RoFormer 权重版本、依赖和可用内存。'
  }
  return runtime.model ? '主唱与和声分离失败，请检查 UVR-MDX Karaoke 2 模型、NumPy 和 ONNX Runtime。' :
    '分离失败，请检查本机 HTDemucs 和 Python 依赖。'
}

// The last worker or the importer can still be releasing memory. Each
// refused admission releases its queue position before the next fresh probe.
async function reserveWorker(store, kind, signal, progress) {
  const waits = [1000, 3000, 6000]
  for (let i = 0; ; i++) {
    try {
      return await store.resources?.enter(kind, signal, 'background')
    } catch (err) {
      const gap = err.requiredMiB - err.availableMiB
      if (err.code !== 'system-memory' || !(gap > 0 && gap <= 1024) || i === waits.length) throw err
      progress?.(null)
      await delay(waits[i], null, { signal })
    }
  }
}

function workerBudget(kind, { engine, device }) {
  if (engine === 'stems') return 'htdemucs'
  if (engine === 'harmony') return 'harmony'
  if (device !== 'cuda' || engine === 'rvc') return kind
  return engine === 'dereverb' ? 'roformer' : engine
}

async function worker(store, kind, runtime, args, signal, progress) {
  const root = runtime.directory || runtime.root
  const env = { ...localEnv(root), OMP_NUM_THREADS: '4', OPENBLAS_NUM_THREADS: '2', TOKENIZERS_PARALLELISM: 'false' }
  if (runtime.device !== 'cuda') env.CUDA_VISIBLE_DEVICES = '-1'
  const leave = await reserveWorker(store, workerBudget(kind, runtime), signal, progress)
  let released = false
  const release = () => { if (!released) { released = true; leave?.() } }
  try {
    signal.throwIfAborted()
    progress?.(0)
    if (runtime.device === 'cuda') {
      const available = await freeVram(root, signal)
      if (available == null) fail('gpu', '无法确认可用显存，请检查显卡驱动和本机配置。', 409)
      if (available < 3072) fail('gpu', '可用显存仅 ' + Math.floor(available) + ' MiB，启动此步骤至少需要 3072 MiB。请先释放闲置模型。', 409)
    }
    await new Promise((resolve, reject) => {
      signal.throwIfAborted()
      const child = spawn(runtime.python, ['-I', '-B', '-u', '-X', 'utf8', ...args], {
        cwd: root, windowsHide: true, shell: false, env, stdio: ['ignore', progress ? 'pipe' : 'ignore', 'pipe'],
      })
      let stopped = false
      const stop = () => { stopped = true; child.kill('SIGKILL') }
      const timeout = setTimeout(stop, 60 * 60 * 1000)
      const cold = setTimeout(release, 30000)
      signal.addEventListener('abort', stop, { once: true })
      let tail = ''
      let reason
      child.stderr?.setEncoding('utf8').on('data', chunk => { reason = diagnostic(chunk) || reason })
      child.stdout?.setEncoding('utf8').on('data', chunk => {
        const lines = (tail + chunk).split('\n')
        tail = lines.pop().slice(-64)
        for (const line of lines) {
          const value = Number(line)
          if (value > 0 && value <= 1) { release(); progress(value) }
        }
      })
      const done = code => {
        clearTimeout(timeout)
        clearTimeout(cold)
        signal.removeEventListener('abort', stop)
        if (signal.aborted) reject(signal.reason)
        else if (code === 0 && !stopped) resolve()
        else reject(Object.assign(new Error(stopped ? '处理超时，请缩短区间。' : reason || workerMessage(kind, runtime, code)),
          { code: 'studio-worker', status: 502 }))
      }
      child.on('error', () => done(-1)).once('close', done)
    })
  } finally { release() }
}

function stemArgs(runtime, source, lead, other, enrollment) {
  const { engine, model, packages, device } = runtime
  if (engine === 'stems') return [bridge('separate'), path.join(runtime.dir, 'htdemucs.onnx'), source, lead, other, packages || '']
  if (engine === 'harmony') return [bridge(engine), model, source, lead, other, packages || '']
  if (engine === 'singer') return [bridge(engine), model, source, lead, other, enrollment, device,
    ...(runtime.duet ? ['--duet', runtime.duet] : []), ...packages]
  return [bridge('roformer'), engine === 'dereverb' ? 'dry' : 'vocals', model, source, lead, other || '', device, ...packages]
}

// All separators use 44.1 kHz PCM. A 48 kHz session keeps the original
// timeline and recovers the complementary track before publishing the pair.
export async function processStems(store, codec, runtime, source, lead, other, local, signal, progress, enrollment) {
  const native = local.rate === 44100
  const input = native ? source : lead + '.input.wav'
  const a = native ? lead : lead + '.44100.wav'
  const b = native || !other ? other : other + '.44100.wav'
  if (!native) await clip(codec, source, input, { ...local, rate: 44100 }, signal)
  await modelOutputs(runtime.directory || runtime.root, [a, b], signal, (one, two) =>
    worker(store, 'stems', runtime, stemArgs(runtime, input, one, two, enrollment), signal, progress))
  if (!native) {
    // Karaoke estimates the backing vocals. All other models estimate the lead.
    const backing = runtime.engine === 'harmony'
    const output = backing ? other : lead
    await clip(codec, backing ? b : a, output, local, signal)
    if (other) await complement(source, output, backing ? lead : other, local.rate, signal)
  }
  const key = runtime.duet ? 'duet' : runtime.engine
  if ((await engines(store))[key]?.fingerprint !== runtime.fingerprint) {
    fail('stale-engine', '人声处理模型已改变，请重试。', 409)
  }
}

export async function convert(store, codec, runtime, vocal, reference, pitch, output, range, signal, progress) {
  const raw = output + '.raw.wav'
  const args = [bridge('convert'), runtime.engine, '--device', runtime.device,
    '--input', vocal, '--pitch', String(pitch)]
  if (runtime.packages) args.push('--packages', runtime.packages)
  if (isReferenceEngine(runtime.engine)) args.push('--reference', reference, '--steps', String(runtime.steps))
  else if (runtime.engine === 'rvc') {
    args.push('--model', runtime.model)
    if (runtime.index) args.push('--index', runtime.index)
  } else fail('engine', '不支持此歌声引擎。', 409)
  await modelOutputs(runtime.directory || runtime.root, [raw], signal, destination =>
    worker(store, 'singing', runtime, [...args, '--output', destination], signal, progress))
  const info = await probeMedia(raw, codec, signal)
  if (Math.abs(info.durationMs - (range.endMs - range.startMs)) > 150) fail('length', '换声结果长度异常，未提交混音。', 422)
  await clip(codec, raw, output, range, signal)
  await silenceRests(vocal, output, range.rate, signal)
}
