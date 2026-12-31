import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promises as fs } from 'node:fs'
import { acousticRuntime } from './acoustics.js'
import { isFile } from './local-runtime.js'
import { readJsonFile } from './storage.js'
import { hash } from './studio-assets.js'

export const bridge = name => fileURLToPath(new URL('../tools/studio/' + name + '.py', import.meta.url))
const stamp = async file => {
  const s = await fs.stat(file).catch(() => null)
  return s?.isFile() && s.size ? [s.size, s.mtimeMs] : null
}

// Seed-VC v1 loads the F0 model, pitch extractor and speaker encoder from
// checkpoints, and the vocoder and Whisper from the nested HF Hub cache.
// A partial download can have the final filename. Check known weight sizes
// without loading gigabytes of data while the user browses their projects.
const seedFiles = [
  ['Plachta/Seed-VC', ['config_dit_mel_seed_uvit_whisper_base_f0_44k.yml'],
    [['DiT_seed_v2_uvit_whisper_base_f0_44k_bigvgan_pruned_ft_ema_v2.pth', 820865494]]],
  ['lj1995/VoiceConversionWebUI', [], [['rmvpe.pt', 181184272]]],
  ['funasr/campplus', [], [['campplus_cn_common.bin', 28036335]]],
  ['nvidia/bigvgan_v2_44khz_128band_512x', ['config.json'], [['bigvgan_generator.pt', 489041291]], 'hf_cache'],
  ['openai/whisper-small', ['config.json', 'preprocessor_config.json'],
    [['model.safetensors', 966995080], ['pytorch_model.bin', 967092419]], 'hf_cache'],
]
const soulxFiles = [
  ['openai/whisper-base', ['config.json', 'preprocessor_config.json'],
    [['model.safetensors', 290403936], ['pytorch_model.bin', 290453207]], 'hf_cache'],
]

// Reference engines can reuse a sample, but never share a
// runtime or an inference cache key. Only these SVC checkpoints are supported.
const referenceEngines = {
  soulx: {
    label: 'SoulX-Singer-SVC', script: 'cli/inference_svc.py', steps: 32,
    cache: 'pretrained_models', repos: soulxFiles,
    files: [
      ['soulxsinger/config/soulxsinger.yaml'],
      ['soulxsinger/models/soulxsinger_svc.py'],
      ['preprocess/tools/f0_extraction.py'],
      ['pretrained_models/SoulX-Singer/model-svc.pt', 2793965154],
      ['pretrained_models/SoulX-Singer-Preprocess/rmvpe/rmvpe.pt', 181184272],
    ],
  },
  seed: {
    label: 'Seed-VC', script: 'inference.py', steps: 30,
    cache: 'checkpoints', repos: seedFiles, files: [['hf_utils.py'], ['modules/commons.py']],
  },
}
export const referenceEngineIds = Object.freeze(Object.keys(referenceEngines))
export const isReferenceEngine = id => typeof id === 'string' && Object.hasOwn(referenceEngines, id)

async function modelSnapshot(directory, spec) {
  const hub = await Promise.all(spec.repos.map(async ([repo, configs, weights, cache = '']) => {
    const root = path.join(directory, spec.cache, cache, 'models--' + repo.replace('/', '--'))
    const rev = (await fs.readFile(path.join(root, 'refs', 'main'), 'utf8').catch(() => '')).trim()
    if (!/^[a-f0-9]{40}$/.test(rev)) return null
    const entry = file => stamp(path.join(root, 'snapshots', rev, file))
    const config = await Promise.all(configs.map(entry))
    if (!config.every(Boolean)) return null
    for (const [name, size] of weights) {
      const stat = await entry(name)
      if (stat) return stat[0] === size ? [rev, config, name, stat] : null
    }
    return null
  }))
  const missing = spec.repos.filter((_, i) => !hub[i]).map(([repo]) => repo.split('/')[1])
  const files = await Promise.all(spec.files.map(async ([name, bytes]) => {
    const stat = await stamp(path.join(directory, name))
    return stat && (!bytes || stat[0] === bytes) ? stat : null
  }))
  for (const [i, [name]] of spec.files.entries()) if (!files[i]) missing.push(path.basename(name))
  return { missing, hub, files }
}

async function localModel(item) {
  const { python, directory, device = 'cpu' } = item
  const packages = Array.isArray(item.packages) ? item.packages : item.packages ? [item.packages] : []
  if (!['cpu', 'cuda'].includes(device) || packages.length > 4 ||
      ![python, directory, ...packages].every(v => typeof v === 'string' && path.isAbsolute(v))) return
  for (const folder of packages) if (!(await fs.stat(folder).catch(() => null))?.isDirectory()) return
  return { python, directory, packages, device }
}

// The same local Mel-Band RoFormer code can run either checkpoint. A user
// can install just one. Neither weights nor executable paths reach the client.
async function setupRoformer(result, item) {
  const runtime = await localModel(item)
  const code = runtime && await Promise.all([
    bridge('roformer'), bridge('stem_io'), runtime.python,
    ...['mel_band_roformer', 'attend'].map(name => path.join(runtime.directory, 'models', 'bs_roformer', name + '.py')),
  ].map(stamp))
  for (const [engine, filename, size] of [
    ['roformer', 'MelBandRoformer.ckpt', 913106900],
    ['dereverb', 'dereverb_mel_band_roformer_anvuew_sdr_19.1729.ckpt', 913107578],
  ]) {
    const model = runtime && path.join(runtime.directory, filename)
    const weight = model && await stamp(model)
    if (weight?.[0] === size && code.every(Boolean)) {
      result[engine] = { ...runtime, engine, model, fingerprint: hash(engine, runtime, item.version, code, weight) }
    } else {
      result[engine + 'Issue'] = (engine === 'roformer' ? '人声分离' : '去混响') +
        '配置不完整，请检查 Mel-Band RoFormer 依赖和对应权重。'
    }
  }
}

// ACappellaSet's conditioned loader also validates the registered hashes.
async function singerRuntime(item) {
  const runtime = await localModel(item)
  const { model } = item
  if (!runtime || typeof model !== 'string' || !path.isAbsolute(model)) return
  const { directory, python } = runtime
  const required = ['models/conditioned.py', 'models/conditioned_core.py', 'models/conditioned_encoder.py',
    'models/registry.py', 'models/windowing.py', 'models/vendor/demucs/htdemucs.py', 'models/vendor/wespeaker/redimnet2.py',
    'manifests/models.json', 'manifests/conditioned.json', 'configs/conditioned/Singer_conditioned_htdemucs_SK_full_remix.json',
    'configs/conditioned/redimnet2.yaml']
  const files = await Promise.all([model, python, bridge('singer'), bridge('stem_io'), ...required.map(f => path.join(directory, f))].map(stamp))
  if (files[0]?.[0] !== 161878741 || !files.every(Boolean)) return
  const config = { ...runtime, engine: 'singer', model }
  return { ...config, fingerprint: hash('acappella-k6-v1', config, item.version, files) }
}

// The optional runtime is configured on the Host only. Discovering an entry
// must never import Python modules, open checkpoints or download weights.
export async function engines(store) {
  const runtime = await acousticRuntime(store)
  const result = { rvc: [] }
  if (runtime.available.stems) {
    result.stems = { ...runtime, engine: 'stems', fingerprint: hash('htdemucs-v2', runtime.versions.stems,
      await stamp(bridge('separate')), await stamp(bridge('stem_io'))) }
  }
  // Karaoke works on an isolated vocal even without the HTDemucs checkpoint.
  if (runtime.available.music) {
    const model = path.join(runtime.dir, 'UVR_MDXNET_KARA_2.onnx')
    const stat = await stamp(model)
    if (stat?.[0] === 52786726) {
      result.harmony = { ...runtime, engine: 'harmony', model, fingerprint: hash('karaoke2-v1', model, stat, runtime.packages,
        runtime.python, await stamp(runtime.python), await stamp(bridge('harmony'))) }
    } else if (stat) result.harmonyIssue = 'UVR-MDX Karaoke 2 模型大小不符，请检查文件是否完整。'
  }
  const cfg = await readJsonFile(path.join(store.bootstrap, 'studio-engine.json'))
  if (cfg?.roformer) await setupRoformer(result, cfg.roformer)
  if (cfg?.singer) {
    result.singer = await singerRuntime(cfg.singer)
    if (!result.singer) result.singerIssue = '歌手提取配置不完整，请核对 ACappellaSet 目录、K6 权重与 Python 环境。'
    const folder = cfg.singer.duetDirectory
    if (result.singer && folder) {
      const files = typeof folder === 'string' && path.isAbsolute(folder) && await Promise.all([
        'ckpt/best.ckpt', 'look2hear/models/unmixx_model.py', 'look2hear/models/base_model.py',
        'look2hear/models/layers/activations.py', 'look2hear/models/layers/normalizations.py',
      ].map(f => stamp(path.join(folder, f))))
      if (files[0]?.[0] === 4100183 && files.every(Boolean)) {
        result.duet = { ...result.singer, duet: folder,
          fingerprint: hash('unmixx-v2', result.singer.fingerprint, folder, files, await stamp(bridge('duet'))) }
      } else result.duetIssue = '双人叠唱增强未就绪，请检查 UNMIXX 目录和权重。'
    }
  }
  for (const engine of [...referenceEngineIds, 'rvc']) {
    const item = cfg?.[engine]
    const spec = referenceEngines[engine]
    if (item && spec) result[engine + 'Issue'] = spec.label + ' 入口或运行配置无效，请检查本机配置。'
    if (!item || !['python', 'directory'].every(key => typeof item[key] === 'string' && path.isAbsolute(item[key]))) continue
    const { python, directory, packages = '', device = 'cpu', steps = spec?.steps ?? 30 } = item
    const script = path.join(directory, spec?.script ?? 'infer/cli.py')
    if (!['cpu', 'cuda'].includes(device) || typeof packages !== 'string' || packages && !path.isAbsolute(packages)
        || packages && !(await fs.stat(packages).catch(() => null))?.isDirectory()
        || !Number.isInteger(steps) || steps < 1 || steps > 100 || !await isFile(python) || !await isFile(script)) continue
    const config = { engine, python, directory, packages, device, steps }
    const version = hash(config, item.version, await stamp(script), await stamp(python))
    if (spec) {
      const { missing, hub, files } = await modelSnapshot(directory, spec)
      if (missing.length) result[engine + 'Issue'] = spec.label + ' 离线模型缺失或不完整（' + missing.join('、') + '）。'
      else {
        delete result[engine + 'Issue']
        result[engine] = { ...config, fingerprint: hash(version, hub, files) }
      }
    } else for (const model of Array.isArray(item.models) ? item.models.slice(0, 100) : []) {
      if (!model || !/^[a-z0-9_-]{1,64}$/i.test(model.id) || typeof model.id !== 'string' ||
          result.rvc.some(row => row.id === model.id) || typeof model.model !== 'string' ||
          !path.isAbsolute(model.model) || !/\.pth$/i.test(model.model) || !await isFile(model.model)) continue
      const index = model.index || ''
      if (index && (typeof index !== 'string' || !path.isAbsolute(index) || !/\.index$/i.test(index) || !await isFile(index))) continue
      result.rvc.push({ ...config, id: model.id, model: model.model, index,
        name: typeof model.name === 'string' ? model.name.slice(0, 60) : model.id,
        fingerprint: hash(version, model.id, model.model, await stamp(model.model), index, index && await stamp(index)) })
    }
  }
  return result
}

export const publicEngines = e => ({ separation: !!(e.stems || e.roformer),
  htdemucs: !!e.stems, roformer: !!e.roformer, roformerIssue: e.roformerIssue,
  dereverb: !!e.dereverb, dereverbIssue: e.dereverbIssue,
  seed: !!e.seed, seedIssue: e.seedIssue,
  harmony: !!e.harmony, harmonyIssue: e.harmonyIssue,
  singer: !!e.singer, singerIssue: e.singerIssue,
  duet: !!e.duet, duetIssue: e.duetIssue,
  soulx: !!e.soulx, soulxIssue: e.soulxIssue,
  references: Object.entries(referenceEngines).map(([id, { label }]) => ({
    id, label, available: !!e[id], issue: e[id + 'Issue'],
  })),
  rvc: e.rvc.map(({ name, id }) => ({ name, id })) })

// Display the same checks in model management and in the agent inventory.
// "Configured" means the local assets passed inspection, not a warm model.
export function studioModels(catalog) {
  const rows = [
    ['htdemucs', 'HTDemucs', '人声与伴奏'],
    ['roformer', 'Mel-Band RoFormer', '人声与伴奏'],
    ['harmony', 'UVR-MDX Karaoke 2', '主唱与和声'],
    ['singer', 'ACappellaSet', '按歌手提取'],
    ['duet', 'UNMIXX', '双人叠唱增强'],
    ['dereverb', 'RoFormer De-Reverb', '去除原混响'],
    ...catalog.references.map(row => [row.id, row.label, '免训练歌声转换']),
  ]
  return rows.map(([id, name, use]) => ({ id, name, use, available: catalog[id], issue: catalog[id + 'Issue'] }))
    .concat({ id: 'rvc', name: 'RVC', use: '专属歌声音色', available: !!catalog.rvc.length, count: catalog.rvc.length })
}
