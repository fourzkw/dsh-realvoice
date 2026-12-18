import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { analysisRuntime, runtimeFor, isFile, localEnv } from './local-runtime.js'
import { attachmentError } from './attachment-audio.js'

const bridge = fileURLToPath(new URL('../tools/media/acoustics.py', import.meta.url))
const failed = () => attachmentError('acoustics-failed', '本机音频分析失败或超时，请检查分析组件、模型与依赖。已提交的窗口可继续使用。', 503)
export const invalid = message => attachmentError('archive-query', message, 400)
export const dimensions = { sound: 1024, clap: 512 }

// Never accept a model path, Python command or environment from a tool argument.
export async function acousticRuntime(store) {
  const [base, tags, diarization] = await Promise.all([
    analysisRuntime(store, 'acoustics'), runtimeFor(store), analysisRuntime(store, 'speakers'),
  ])
  const cfg = base?.config.acoustics
  const python = base?.locate(cfg?.python), dir = base?.locate(cfg?.directory)
  const eventDir = tags?.locate(tags.config.events?.directory)
  const speakerDir = diarization?.locate(diarization.config.speakers?.directory)
  const ready = !!dir && await isFile(python)
  const versions = {}
  async function files(kind, folder, ...names) {
    if (!ready || !folder) return false
    const stats = await Promise.all(names.map(f => fs.stat(path.join(folder, f)).catch(() => null)))
    if (stats.some(s => !s?.isFile() || !s.size)) return false
    versions[kind] = createHash('sha256').update(JSON.stringify([cfg.version, folder,
      stats.map(s => [s.size, s.mtimeMs])])).digest('base64url')
    return true
  }
  const available = {
    sound: await files('sound', dir, 'yamnet.onnx'),
    clap: await files('clap', dir, 'clap/audio.onnx', 'clap/text.onnx', 'clap/tokenizer.json', 'clap/preprocessor_config.json'),
    events: await files('events', eventDir, 'model.int8.onnx', 'class_labels_indices.csv'),
    speakers: await files('speakers', speakerDir, 'model.onnx', 'embedding.onnx'),
    music: ready,
    stems: await files('stems', dir, 'htdemucs.onnx'),
  }
  return { available, versions, python, root: base?.root, dir, eventDir, speakerDir,
    packages: base?.locate(cfg?.packages) }
}

export function scanOptions(available, requested = {}) {
  if (!requested || typeof requested !== 'object' || Array.isArray(requested)
    || Object.keys(requested).some(k => !Object.hasOwn(available, k) || typeof requested[k] !== 'boolean')) {
    throw invalid('无效的扫描选项。')
  }
  return Object.fromEntries(Object.keys(available).map(k => {
    const enabled = requested[k] ?? (k !== 'stems' && available[k])
    if (enabled && !available[k]) throw invalid('缺少所选本机组件 ' + k + '，请检查配置或取消该选项。')
    return [k, enabled]
  }))
}

// A single bounded request is in flight. Model sessions survive consecutive windows
// of the same job and exit on pause, disposal, timeout or normal completion.
export function openAcoustics(runtime, signal) {
  signal.throwIfAborted()
  const { root, python, dir, eventDir, speakerDir, packages } = runtime
  const child = spawn(python, ['-I', '-B', '-u', '-X', 'utf8', bridge, dir, eventDir || '', speakerDir || '',
    ...(packages ? [packages] : [])], {
    cwd: root, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'],
    env: { ...localEnv(root), CUDA_VISIBLE_DEVICES: '-1', OMP_NUM_THREADS: '3', OPENBLAS_NUM_THREADS: '2',
      NUMBA_CACHE_DIR: path.join(root, 'cache', 'numba'), TOKENIZERS_PARALLELISM: 'false' },
  })
  let pending, closed = false, line = ''
  function close() {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', close)
    clearTimeout(pending?.timer)
    pending?.reject(signal.aborted ? signal.reason : failed())
    pending = null
    child.kill()
  }
  child.on('error', close).once('close', close)
  child.stdin.on('error', close)
  child.stdout.on('error', close).setEncoding('utf8').on('data', data => {
    line += data
    if (!pending || line.length > 4 * 1024 * 1024) return close()
    if (!line.endsWith('\n')) return
    try {
      const value = JSON.parse(line)
      if (value.failed) return close()
      clearTimeout(pending.timer)
      pending.resolve(value)
      pending = null
      line = ''
    } catch { close() }
  })
  signal.addEventListener('abort', close, { once: true })
  return {
    close,
    request(args, pcm) {
      if (closed || pending) throw failed()
      return new Promise((resolve, reject) => {
        pending = { resolve, reject, timer: setTimeout(close, 180000) }
        child.stdin.write(JSON.stringify({ ...args, pcm: pcm?.toString('base64') }) + '\n')
      })
    },
  }
}

export function floats(data, length) {
  const buf = Buffer.from(data || '', 'base64')
  if (!buf.length || buf.length % 4 || buf.length > 16384 || (length && buf.length !== length * 4)) throw failed()
  const result = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length))
  if (!result.every(Number.isFinite)) throw failed()
  return result
}

export function similarity(a, b) {
  if (a.length !== b.length) throw failed()
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return Math.max(-1, Math.min(1, sum))
}

// The unfused text encoder is English. Expand familiar sound descriptions
// locally and show the exact prompt used so that unmatched terms are visible.
export function clapPrompt(query) {
  if (!/[\u3400-\u9fff]/.test(query)) return /\s/.test(query) ? query : 'the sound of ' + query
  const phrases = [
    [/门铃/, 'doorbell ringing'], [/狗叫|犬吠/, 'dog barking'], [/猫叫/, 'cat meowing'],
    [/提示音|哔|蜂鸣|滴声|电子音/, 'electronic beeping tone'], [/警报|报警/, 'alarm siren'],
    [/电话|铃声/, 'phone ringing'], [/掌声|鼓掌/, 'applause'], [/笑声|大笑/, 'laughter'],
    [/敲门/, 'knocking on a door'], [/关门/, 'door closing'], [/脚步/, 'footsteps'],
    [/爆炸/, 'explosion'], [/敲击|撞击/, 'impact sound'], [/键盘/, 'typing on a keyboard'],
    [/汽车|车辆/, 'car traffic'], [/喇叭/, 'horn honking'], [/风声/, 'wind blowing'],
    [/下雨|雨声/, 'rain'], [/雷声/, 'thunder'], [/水声/, 'running water'], [/鸟叫|鸟鸣/, 'birds chirping'],
    [/鼓点|鼓声/, 'drums'], [/唱歌|歌声/, 'singing'], [/钢琴/, 'piano'], [/吉他/, 'guitar'],
    [/音乐|伴奏|节拍/, 'music'], [/说话|讲话|人声|交谈|对白|对话/, 'human speech'],
    [/咳嗽/, 'coughing'], [/呼吸/, 'breathing'], [/噪音|噪声/, 'background noise'],
  ]
  const hits = phrases.filter(([re]) => re.test(query)).map(([, text]) => text)
  if (!hits.length) throw invalid('没有匹配的本地中文声音词，请尝试英文声音描述。')
  const phrase = hits.slice(0, 6).join(' and ')
  return /\s/.test(phrase) ? phrase : 'the sound of ' + phrase
}
