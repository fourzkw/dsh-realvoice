#!/usr/bin/env node
// Standalone so an Agent can use this with an older RealVoice installation.
// It only records choices. No model, runtime or client configuration is changed.
import { randomUUID } from 'node:crypto'
import { promises as fs, readFileSync } from 'node:fs'
import path from 'node:path'

const features = ['asr', 'tts', 'clone', 'understanding', 'search', 'cover', 'conversation']
const fields = ['version', 'features', 'priority', 'modelRoot', 'pinnedModels']
const object = value => value && typeof value === 'object' && !Array.isArray(value)
function absolute(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\x00-\x1f\x7f]/.test(value)) return false
  if (process.platform === 'win32' && path.parse(value).root.length < 2) return false
  const resolved = path.resolve(value)
  return resolved !== path.parse(resolved).root
}

function parse(text) {
  let data
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')) } catch { throw Error('偏好 JSON 无法解析。') }
  if (!object(data) || Object.keys(data).some(key => !fields.includes(key))) throw Error('偏好字段无效。')
  if ('pinnedModels' in data && (!object(data.pinnedModels) ||
    Object.entries(data.pinnedModels).some(([key, id]) => !features.includes(key) ||
      typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)))) throw Error('请按功能填写模型 ID。')
  return data
}

function validate(data) {
  const list = data.features
  if (data.version !== 1) throw Error('无法识别偏好版本。')
  if (!Array.isArray(list) || list.some(key => !features.includes(key)) ||
      new Set(list).size !== list.length) throw Error('请核对功能列表。')
  if ((list.length || 'priority' in data) && !['light', 'quality'].includes(data.priority)) {
    throw Error('请选择 light 或 quality。')
  }
  if ((list.length || 'modelRoot' in data) && !absolute(data.modelRoot)) throw Error('请指定模型目录的绝对路径。')
  return data
}

async function read(file) {
  try {
    if (!(await fs.lstat(file)).isFile()) throw Error('偏好文件须为普通文件。')
    return await fs.readFile(file, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

async function main([home, option, ...extra]) {
  if (!absolute(home) || extra.length || (option !== undefined && option !== '--save')) {
    throw Error('用法：node preferences.mjs <realvoice home 输出的绝对目录> [--save < changes.json]')
  }
  if (!(await fs.stat(home)).isDirectory()) throw Error('请先核对资料库。')
  const file = path.join(home, 'setup-preferences.json')
  const original = await read(file)
  const previous = original === null ? null : validate(parse(original))
  if (!option) return previous

  const changes = parse(readFileSync(0, 'utf8'))
  const next = { version: 1, ...previous, ...changes }
  if (changes.pinnedModels) next.pinnedModels = { ...previous?.pinnedModels, ...changes.pinnedModels }
  validate(next)
  if (JSON.stringify(next) === JSON.stringify(previous)) return previous

  // Exclusive staging also prevents two Agents from replacing the same snapshot.
  const tmp = file + '.tmp'
  const content = JSON.stringify(next, null, 2) + '\n'
  const handle = await fs.open(tmp, 'wx', 0o600)
  try {
    try { await handle.writeFile(content) } finally { await handle.close() }
    if (await read(file) !== original) throw Error('偏好已被其他进程更新，请重新读取。')
    if (original !== null) await fs.writeFile(file + '.' + randomUUID() + '.bak', original, { mode: 0o600, flag: 'wx' })
    await fs.rename(tmp, file)
  } catch (error) {
    await fs.rm(tmp, { force: true })
    throw error
  }
  if (await read(file) !== content) throw Error('偏好写入后核对失败。')
  return next
}

main(process.argv.slice(2)).then(data => console.log(JSON.stringify(data, null, 2))).catch(error => {
  console.error(error.code ? '无法读写资料库偏好：' + error.code : error.message)
  process.exitCode = 1
})
