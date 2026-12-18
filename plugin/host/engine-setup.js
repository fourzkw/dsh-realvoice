import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readJsonFile } from './storage.js'
import { MODEL_DIR_FILE } from './model-dir.js'
import { FUNASR_ENGINES } from './engine-registry.js'

const manifest = fileURLToPath(new URL('../package.json', import.meta.url))
const guide = fileURLToPath(new URL('../skills/realvoice-setup/SKILL.md', import.meta.url))

// These paths refer to the Host, which may be different from the browser.
// Keep account names out of copied text for files below the home directory.
function display(file) {
  const rel = path.relative(homedir(), file)
  const home = process.platform === 'win32' ? '%USERPROFILE%' : '$HOME'
  const value = rel.startsWith('..') || path.isAbsolute(rel) ? file : path.join(home, rel)
  return value.replace(/[\x00-\x1f\x7f]/g, '')
}

export async function setupPrompts(store) {
  const saved = await readJsonFile(path.join(store.bootstrap, MODEL_DIR_FILE))
  const modelDir = typeof saved === 'string' ? saved : saved?.modelDir
  const folder = typeof modelDir === 'string' && path.isAbsolute(modelDir) ? path.join(modelDir, 'RealVoice') : null
  const version = (await readJsonFile(manifest))?.version
  const engines = [...FUNASR_ENGINES, { id: 'v5turbo', name: 'GPT-SoVITS V5 Turbo' }]
  return Object.fromEntries(engines.map(({ id, name }) => {
    const tts = id === 'v5turbo'
    const section = tts ? 'tts' : 'asr.' + id
    const goal = tts ? '用已授权的测试音色生成一段非静音 48 kHz 单声道 WAV' : '用合成的测试录音得到非空文本和有效时间戳'
    return [id, [
      '请在运行 DeepSeek Harness 的这台电脑上，为 RealVoice ' + version + ' 配置 ' + (tts ? '' : 'FunASR 的 ') + name + '（' + id + '），并完成本机验证。',
      '请先读取当前插件附带的接入规范「' + display(guide) + '」，按其中的 ' + id + ' 步骤执行。如果无法读取，请向我索取同版本的规范，先不要猜测接口。',
      '本次 DSH 配置文件位置为「' + display(path.join(store.bootstrap, 'realvoice.json')) + '」。请按规范检查用户级配置，保留其他模型、音色和设置，仅合并 ' + section + ' 配置。',
      folder ? '新建环境时优先使用模型目录「' + display(folder) + '」。' : '',
      '请检查现有环境、磁盘和显卡。缺少 Python 时准备独立环境，优先使用可用的 GPU，也要考虑仅有 CPU 的情况。不要修改系统驱动、清理其他环境或上传我的音频。',
      '请运行随插件提供的 check.mjs 验证 ' + id + '，' + goal + '。反馈实际设备、检测结果、插件中的使用入口和未完成项。只安装依赖不能视为接入成功。',
    ].filter(Boolean).join('\n')]
  }))
}
