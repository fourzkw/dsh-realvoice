import path from 'node:path'
import { promises as fs } from 'node:fs'
import { extensionRuntime, isFile } from './local-runtime.js'
import { customModelId, extensionIds, extensions, namedRuntimes } from './model-catalog.js'
import { VoiceError } from './voice-profile.js'

const directory = async file => !!file && fs.stat(file).then(s => s.isDirectory(), () => false)
const fields = {
  zipformer: ['tokens.txt', 'model.int8.onnx'],
  'qwen3-asr': ['conv_frontend.onnx', 'encoder.int8.onnx', 'decoder.int8.onnx', 'tokenizer/vocab.json', 'tokenizer/merges.txt', 'tokenizer/tokenizer_config.json'],
  indextts: ['config.yaml', 'gpt.pth', 'codec.pth', 's2mel.pth', 'wav2vec2bert_stats.pt',
    'feat1.pt', 'feat2.pt', 'hf_cache/campplus_cn_common.bin', 'hf_cache/w2v-bert-2.0/config.json', 'hf_cache/w2v-bert-2.0/model.safetensors',
    'hf_cache/w2v-bert-2.0/preprocessor_config.json', 'hf_cache/bigvgan/config.json', 'hf_cache/bigvgan/bigvgan_generator.pt'],
}
const incomplete = '缺少模型、配套文件或运行环境，请按配置提示检查。'

// Only paths resolved from the Host's allowlisted section can enter a worker.
// Public discovery returns an explicit projection, never this launch record.
export async function resolveModel(store, id, runtime) {
  if (runtime === undefined) runtime = await extensionRuntime(store)
  const config = runtime?.config.models?.[id]
  const base = extensionIds.includes(id) ? id : config?.runtime
  if (!extensionIds.includes(id) && !(customModelId(id)
      && namedRuntimes.includes(base) && extensions[base].kind === config.kind)) {
    throw new VoiceError('model-id', '未知本机模型。')
  }
  const missing = { id, ...(id !== base ? { runtime: base } : {}), configured: !!config, available: false, reason: config ? incomplete : '尚未配置此模型。' }
  if (!config || typeof config !== 'object') return missing
  const { root, locate } = runtime
  const ready = { id, root, runtime: base, configured: true, available: true, budget: base,
    name: id === base ? extensions[base].name : config.name }
  if (extensions[base].kind === 'understanding') {
    const [server, model, projector] = [config.server, config.model, config.projector].map(locate)
    if (!(await Promise.all([server, model, projector].map(isFile))).every(Boolean)) return missing
    return { ...ready, server, model, projector, device: 'auto' }
  }
  const python = locate(config.python)
  const dir = locate(config.directory)
  if (!await isFile(python) || !await directory(dir)) return missing
  const options = { directory: dir, threads: Number.isInteger(config.threads) ? Math.max(1, Math.min(8, config.threads)) : 2 }
  const files = (fields[base] || []).map(name => path.join(dir, name))
  const device = config.device ?? (id === 'indextts' ? 'cuda' : 'cpu')
  if (id === 'indextts') {
    if (!['cuda', 'cpu'].includes(device)) return missing
    options.source = locate(config.source)
    if (!options.source) return missing
    files.push(path.join(options.source, 'indextts', 'infer_v2_5.py'))
    ready.cudaReserveMiB = runtime.config.cudaReserveMiB ?? 1024
    if (!Number.isInteger(ready.cudaReserveMiB) || ready.cudaReserveMiB < 512 || ready.cudaReserveMiB > 65536) return missing
  } else if (device !== 'cpu') return missing
  if (base === 'piper') {
    const filename = config.model || 'model.onnx'
    if (typeof filename !== 'string' || !/^[a-zA-Z0-9_.-]+\.onnx$/.test(filename)) return missing
    options.model = path.join(dir, filename)
    files.push(options.model, path.join(dir, 'tokens.txt'))
    const lexicon = path.join(dir, 'lexicon.txt')
    const data = path.join(dir, 'espeak-ng-data')
    if (await isFile(lexicon)) options.lexicon = lexicon
    else if (await directory(data)) options.data = data
    else return missing
    ready.voice = { id: 'piper', name: String(config.name || 'Piper').slice(0, 40),
      language: /^[a-z]{2,3}$/.test(config.language) ? config.language : 'zh' }
  }
  if (!(await Promise.all(files.map(isFile))).every(Boolean)) return missing
  if (base === 'qwen3-asr' && !['0.6b', '1.7b'].includes(config.variant ?? '0.6b')) return missing
  if (base === 'qwen3-asr' && config.variant === '1.7b') ready.budget = 'qwen3-large'
  return { ...ready, python, options, device, signature: JSON.stringify([base, options]) }
}

export async function requireModel(store, id) {
  const entry = await resolveModel(store, id)
  if (!entry.available) throw new VoiceError('model-unavailable', (extensions[id]?.name || id) + ' · ' + entry.reason, 409)
  return entry
}

export async function discoverModels(store, ids = extensionIds) {
  const runtime = await extensionRuntime(store)
  return Promise.all(ids.map(async id => {
    const { available, configured, device, reason, budget, cudaReserveMiB } = await resolveModel(store, id, runtime)
    const phase = store.managed?.phase(id) || 'cold'
    return { id, extension: true, ...extensions[id], available, configured, reason, managed: true, phase, loaded: phase === 'ready',
      device: store.managed?.device(id) || device, reserveGpu: cudaReserveMiB, budget: budget || id }
  }))
}
