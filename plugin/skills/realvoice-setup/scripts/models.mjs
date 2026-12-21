#!/usr/bin/env node
// Explicit, user-invoked provisioning. The Host never calls this script.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { extensions, extensionIds } from '../../../host/model-catalog.js'
import { isFile, localEnv, runtimeFromConfig } from '../../../host/local-runtime.js'
import { resolveModel } from '../../../host/model-files.js'

const win = process.platform === 'win32'
const python = win ? 'Scripts/python.exe' : 'bin/python'
const archives = {
  zipformer: ['sherpa-onnx-streaming-zipformer-small-ctc-zh-int8-2025-04-01', 'b3b309f7ce4a737195fcc6963ea19b0653a7d3401580af5ae0d3e284cbb71f0b'],
  piper: ['vits-piper-zh_CN-xiao_ya-medium', '9396a3dffbb95b037acaa18094500f58d0db9a7c4f2689554e2539717cf0db65'],
  'qwen3-asr': ['sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25', '393f8a14e2f5fb96746aaab342997a40641001fbd5bf9592a080a8329178ee96'],
}
const pairs = {
  midasheng: ['mispeech/midashenglm-0.6b-gguf', 'backbone-Q4_K_M.gguf', 'mmproj-f32.gguf'],
  lfm3: ['LiquidAI/LFM3-Audio-2B-GGUF', 'LFM3-Audio-2B-Q4_K_M.gguf', 'mmproj-LFM3-Audio-2B-Q4_K_M.gguf'],
}

function defaults(id) {
  if (archives[id]) return { python: 'sherpa/' + python, directory: archives[id][0],
    ...(id === 'piper' ? { model: 'zh_CN-xiao_ya-medium.onnx', language: 'zh', name: '小雅' } : {}) }
  if (id === 'indextts') return { python: 'index-tts/.venv/' + python, source: 'index-tts', directory: 'index-tts/checkpoints', device: 'cuda' }
  const [, model, projector] = pairs[id]
  return { server: id + '/bin/llama-server' + (win ? '.exe' : ''), model: id + '/' + model, projector: id + '/' + projector }
}

function fail(reason) { throw new Error(reason) }
function run(cwd, program, args, env) {
  try {
    return execFileSync(program, args, { cwd, shell: false, windowsHide: true, encoding: 'utf8',
      stdio: env ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'], env, timeout: env ? 120000 : 0 })
  } catch { fail('运行 ' + path.basename(program) + ' 失败，请检查依赖、版本与网络。') }
}

async function install(root, id, archive) {
  const local = (program, ...args) => run(root, program, args)
  const download = (repo, dir, ...files) => local('uvx', '--from', 'huggingface-hub', 'hf', 'download', repo, ...files, '--local-dir', dir)
  if (archives[id]) {
    const [name, sha256] = archives[id]
    const py = path.join(root, 'sherpa', python)
    if (!await isFile(py)) local('uv', 'venv', '--python', '3.10', 'sherpa')
    local('uv', 'pip', 'install', '--python', py, 'sherpa-onnx==2.0.4', 'numpy==2.2.6')
    const file = archive || path.join(root, name + '.tar.bz2')
    if (!archive && !await isFile(file)) {
      const tag = id === 'piper' ? 'tts-models' : 'asr-models'
      local(win ? 'curl.exe' : 'curl', '-fL', '--retry', '3', '--output', file + '.part',
        'https://github.com/k2-fsa/sherpa-onnx/releases/download/' + tag + '/' + name + '.tar.bz2')
      await fs.rename(file + '.part', file)
    }
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file)) hash.update(chunk)
    if (hash.digest('hex') !== sha256) fail('发布包校验失败，未解压。请重新获取官方完整文件。')
    local('tar', '-xjf', file)
    return
  }
  if (id === 'indextts') {
    const dir = path.join(root, 'index-tts')
    if (!await isFile(path.join(dir, 'pyproject.toml'))) {
      local('git', 'clone', '--depth', '1', 'https://github.com/index-tts/index-tts.git', 'index-tts')
    }
    run(dir, 'uv', ['sync', '--python', '3.10'])
    download('IndexTeam/IndexTTS-2.5', 'index-tts/checkpoints')
    run(dir, path.join(dir, '.venv', python), ['-B', '-c',
      "from indextts.utils.model_download import ensure_models_available; ensure_models_available('checkpoints')"])
    return
  }
  if (!await isFile(path.join(root, defaults(id).server))) fail('请先按手册准备对应的 llama-server。')
  const [repo, model, projector] = pairs[id]
  download(repo, id, model, projector)
}

async function read(file) {
  try { return JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '')) }
  catch (error) { if (error.code !== 'ENOENT') fail('配置不可读，已保留原文件。') }
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    root: { type: 'string' }, bootstrap: { type: 'string' }, install: { type: 'boolean' },
    archive: { type: 'string' }, commit: { type: 'boolean' }, help: { type: 'boolean' },
  } })
  const [id] = positionals
  const { root, bootstrap, archive } = values
  if (values.help) {
    console.log('node models.mjs <' + extensionIds.join('|') + '> --root <absolute> --bootstrap <absolute> [--install [--archive <absolute>]] [--commit]')
    return
  }
  if (positionals.length !== 1 || !extensionIds.includes(id) || !root || !bootstrap || !path.isAbsolute(root) || !path.isAbsolute(bootstrap)
    || (archive != null && (!values.install || !archives[id] || !path.isAbsolute(archive)))) fail('参数无效，使用 --help 查看用法。')
  const file = path.join(bootstrap, 'models-v1.json')
  const previous = await read(file)
  const legacy = previous === undefined ? await read(path.join(bootstrap, 'realvoice.json')) : null
  if (legacy?.models) fail('realvoice.json 已有 models 部分，请先将该部分连同 version 和 root 复制到 models-v1.json，以保留现有项目。')
  const config = previous === undefined ? { version: 1, root, models: {} } : structuredClone(previous)
  // A service-only registry has no model root until the first installation.
  if (config?.version === 1 && config.root === undefined && config.models &&
      Object.keys(config.models).every(key => key.startsWith('user-') && ['http', 'command'].includes(config.models[key]?.runtime))) config.root = root
  const runtime = runtimeFromConfig(config)
  if (!runtime || path.relative(runtime.root, root) || !config.models || typeof config.models !== 'object'
    || Array.isArray(config.models)) fail('原配置格式或根目录不一致，未写入。')
  if (!Object.hasOwn(config.models, id)) config.models[id] = defaults(id)
  if (values.install) {
    const entry = config.models[id]
    if (Object.entries(defaults(id)).some(([key, value]) => !['device', 'name', 'language'].includes(key) && entry?.[key] !== value)) {
      fail('已有自定义目录，请手动准备文件并去掉 --install 再验证。')
    }
    await fs.mkdir(root, { recursive: true })
    await install(root, id, archive)
  }
  const entry = await resolveModel({}, id, runtime)
  if (!entry.available) fail(entry.reason)
  const env = localEnv(root, entry.cudaReserveMiB)
  if (archives[id]) Object.assign(env, { OPENBLAS_NUM_THREADS: '1', MKL_NUM_THREADS: '1', OMP_NUM_THREADS: '1' })
  if (entry.python) {
    const code = id === 'indextts'
      ? 'import sys,torch; sys.path.insert(0,sys.argv[1]); from indextts.infer_v2_5 import IndexTTS2' +
        (entry.device === 'cuda' ? '; assert torch.cuda.is_available()' : '')
      : 'import numpy, sherpa_onnx as s; assert ' + ({
        zipformer: 's.OnlineRecognizer.from_zipformer2_ctc', piper: 's.OfflineTtsVitsModelConfig',
        'qwen3-asr': 's.OfflineRecognizer.from_qwen3_asr' })[id]
    run(entry.options.source || root, entry.python, ['-I', '-B', '-X', 'utf8', '-c', code, entry.options.source || ''], env)
  } else {
    const result = spawnSync(entry.server, ['--help'], { cwd: root, env, windowsHide: true, encoding: 'utf8', timeout: 30000 })
    if (result.status !== 0) fail('无法启动本机服务端，请检查二进制版本和依赖库。')
    const help = result.stdout + result.stderr
    for (const flag of ['--alias', '--offline', '--mmproj', '--no-mmproj-offload', '--no-op-offload', '--reasoning',
      id === 'midasheng' ? '--no-webui' : '--no-ui']) {
      if (!help.includes(flag)) fail('服务端缺少 ' + flag + '，请检查构建版本。')
    }
  }
  if (values.commit) {
    await fs.mkdir(bootstrap, { recursive: true })
    const temp = file + '.' + randomUUID() + '.tmp'
    try {
      await fs.writeFile(temp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
      if (JSON.stringify(await read(file)) !== JSON.stringify(previous)) fail('配置已被其他进程更新，请重试。')
      await fs.rename(temp, file)
    } finally { await fs.rm(temp, { force: true }) }
  }
  console.log(extensions[id].name + ' · 文件和运行时检查通过，' + (values.commit ? '已合并配置' : '未写入配置') + '。请在工作台验证实际推理。')
}
main().catch(error => { console.error(error.code ? '运行失败，错误码 ' + error.code : error.message); process.exitCode = 1 })
