import { extensions } from './model-catalog.js'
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
  const location = '沿用已有环境的根目录。新环境先核对本库 setup-preferences.json 中的 modelRoot，按用户确认的目录安装。' +
    (folder ? '未指定位置时可选「' + display(folder) + '」。' : '')
  const version = (await readJsonFile(manifest))?.version
  const engines = [...FUNASR_ENGINES, { id: 'v5turbo', name: 'GPT-SoVITS V5 Turbo' }]
  const prompts = Object.fromEntries(engines.map(({ id, name }) => {
    const tts = id === 'v5turbo'
    const section = tts ? 'tts' : 'asr.' + id
    const goal = tts ? '用已授权的测试音色生成一段非静音 48 kHz 单声道 WAV' : '用合成的测试录音得到非空文本和有效时间戳'
    return [id, [
      '请在这台电脑上为 RealVoice ' + version + ' 配置 ' + (tts ? '' : 'FunASR 的 ') + name + '（' + id + '），并完成本机验证。',
      '请先读取当前版本附带的接入规范「' + display(guide) + '」，按其中的 ' + id + ' 步骤执行。如果无法读取，请向我索取同版本的规范，先不要猜测接口。',
      '本次 RealVoice 配置文件位置为「' + display(path.join(store.bootstrap, 'realvoice.json')) + '」。请核对 realvoice home 与上面的目录，保留其他模型、音色和设置，仅合并 ' + section + ' 配置。',
      location,
      '请检查现有环境、磁盘和显卡。缺少 Python 时准备独立环境，优先使用可用的 GPU，也要考虑仅有 CPU 的情况。不要修改系统驱动、清理其他环境或上传我的音频。',
      '请运行随包提供的 check.mjs 验证 ' + id + '，' + goal + '。反馈实际设备、检测结果、工作台入口和未完成项。只安装依赖不能视为接入成功。',
    ].filter(Boolean).join('\n')]
  }))
  const manual = display(fileURLToPath(new URL('../docs/model-runtimes.md', import.meta.url)))
  const script = display(fileURLToPath(new URL('../skills/realvoice-setup/scripts/models.mjs', import.meta.url)))
  for (const [id, model] of Object.entries(extensions)) {
    prompts[id] = [
      '请仅为这台电脑配置 RealVoice ' + version + ' 的 ' + model.name + '（' + id + '），使用 ' + model.framework + '。',
      '先读本版本「' + manual + '」，检查硬件、磁盘和已有环境，按需准备该模型。请不要上传录音、修改驱动或切换默认引擎。',
      '使用「' + script + '」检查后合并到「' + display(path.join(store.bootstrap, 'models-v1.json')) + '」，保留其他模型和音色。',
      location,
      '请在模型管理里预热，使用合成样例' + (id === 'indextts' ? '或兼容的参考音色' : '') +
        '验证实际推理并释放，报告设备、结果和未完成项。不要仅凭文件存在报告推理成功。',
    ].filter(Boolean).join('\n')
  }
  return prompts
}
