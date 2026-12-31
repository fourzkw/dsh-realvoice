import path from 'node:path'
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import { customModelId, extensions, namedRuntimes } from './model-catalog.js'
import { resolveModel } from './model-files.js'
import { modelConfigFile, runtimeFromConfig } from './local-runtime.js'
import { writeJsonAtomic } from './storage.js'
import { VoiceError } from './voice-profile.js'
import { engineFeatures } from './engine-registry.js'

const invalid = message => { throw new VoiceError('model-config', message || '请检查模型 ID、名称、用途和本机服务配置。') }
const publicFields = ['id', 'name', 'kind', 'runtime', 'port', 'model', 'voices']
const object = value => value && typeof value === 'object' && !Array.isArray(value)

// Limit the panel to fixed loopback protocols. Commands, interpreters and paths
// are accepted exclusively from a configuration file on the Host.
function parse(id, entry, panel = false) {
  if (!customModelId(id) || !object(entry)) invalid()
  const { name, kind, runtime, port, model, voices } = entry
  if (typeof name !== 'string' || !name.trim() || name.length > 48 || /[\u0000-\u001f]/.test(name)
      || !['asr', 'tts', 'understanding'].includes(kind)) invalid()
  const row = { id, name: name.trim(), kind, runtime, custom: true, configured: true, ...engineFeatures(kind, runtime) }
  if (runtime === 'http') {
    if (Object.keys(entry).some(key => !publicFields.includes(key)) ||
      !Number.isInteger(port) || port < 1 || port > 65535 || typeof model !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(model)) invalid()
    if (kind === 'tts' && (!Array.isArray(voices) || !voices.length || voices.length > 60 ||
      voices.some(v => typeof v !== 'string' || !v || v.length > 100 || /[\s\\/\u0000-\u001f]/.test(v)))) {
      invalid('请填写至少一个有效音色 ID，多个音色用逗号分隔。')
    }
    return { ...row, port, model, ...(kind === 'tts' ? { voices: [...new Set(voices)] } : {}) }
  }
  if (panel) invalid('面板仅可登记本机 HTTP 服务。')
  if (runtime === 'command' && kind !== 'understanding' && typeof entry.command === 'string' &&
      path.isAbsolute(entry.command) && (!entry.args || (Array.isArray(entry.args) && entry.args.every(arg => typeof arg === 'string')))) {
    return { ...row, command: entry.command, args: entry.args || [], model: entry.model, voices: entry.voices }
  }
  if (namedRuntimes.includes(runtime) && extensions[runtime].kind === kind) return { ...row, managed: true }
  invalid()
}

function fields(row) {
  return Object.fromEntries(publicFields.filter(key => key in row).map(key => [key, row[key]]))
}

export function createModelRegistry(store) {
  let writes = Promise.resolve()
  async function read() {
    const file = await modelConfigFile(store)
    let data
    try { data = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '')) }
    catch (err) {
      if (err.code !== 'ENOENT') invalid('模型配置无法读取，请先检查本机配置文件。')
      data = { version: 1, models: {} }
    }
    if (data?.version !== 1 || !object(data.models) || ('root' in data && !runtimeFromConfig(data))) invalid('模型配置版本或目录不正确，未写入。')
    const revision = createHash('sha256').update(JSON.stringify([file, data.root, data.models])).digest('hex')
    const rows = [], warnings = []
    for (const [id, entry] of Object.entries(data.models)) {
      if (!id.startsWith('user-')) continue
      if (!data.root && namedRuntimes.includes(entry?.runtime)) { warnings.push('缺少模型根目录'); continue }
      try { rows.push(parse(id, entry)) } catch { warnings.push(customModelId(id) ? id : '无效 ID') }
    }
    return { file, revision, data, rows, warnings }
  }

  // A bad optional entry must not block the bundled engines or hide the
  // problem on the model page. Writes always use the strict reader above.
  async function snapshot() {
    try { return await read() }
    catch { return { rows: [], warnings: ['模型配置文件无法读取'] } }
  }
  async function list(kind) {
    const { rows } = await snapshot()
    return kind ? rows.filter(row => row.kind === kind) : rows
  }
  async function get(id, kind) {
    if (!customModelId(id)) return
    return (await list(kind)).find(row => row.id === id)
  }

  // Public metadata never carries command arguments, server addresses or paths.
  async function describe(rows) {
    return Promise.all(rows.map(async ({ id, name, kind, uses, capabilities, managed, runtime }) => {
      const row = { id, name, kind, uses, capabilities, custom: true, managed: !!managed, configured: true, runtime }
      if (!managed) return { ...row, framework: runtime === 'http' ? '本机 HTTP' : '本机命令',
        available: true, description: runtime === 'http' ? '使用时连接，服务由用户启动。' : '任务开始时运行命令。',
        ...(runtime === 'command' ? { budget: 'command' } : {}) }
      const entry = await resolveModel(store, id)
      return { ...extensions[runtime], ...row, available: entry.available, device: entry.device,
        reason: entry.reason, budget: entry.budget || runtime }
    }))
  }
  async function catalog(kind) {
    return (await list(kind)).map(({ id, name, uses, capabilities, runtime, managed }) =>
      ({ id, name, uses, capabilities, runtime, managed: !!managed, custom: true, configured: true }))
  }

  async function settings() {
    const { revision, rows, warnings } = await read()
    return { revision, items: rows.filter(row => row.runtime === 'http').map(fields), warnings }
  }
  function update(change) {
    const save = writes.then(async () => {
      const { file, revision, data, rows } = await read()
      if (revision !== change?.revision) throw new VoiceError('model-conflict', '其他窗口已更改模型，请刷新后再保存。', 409)
      const { id, action, item } = change
      const previous = rows.find(row => row.id === id)
      if (!customModelId(id)) invalid()
      if (action === 'add') {
        if (Object.hasOwn(data.models, id)) invalid('该 ID 已存在，请使用其他 ID。')
      } else if (!['edit', 'remove'].includes(action) || previous?.runtime !== 'http') invalid()
      if (action === 'remove') delete data.models[id]
      else {
        const row = parse(id, item, true)
        if (previous && previous.kind !== row.kind) invalid('已登记模型不能更改用途。')
        const saved = fields(row)
        delete saved.id
        data.models[id] = saved
      }
      await writeJsonAtomic(file, data, { mode: 0o600 })
      return settings()
    })
    writes = save.catch(() => {})
    return save
  }
  return { list, get, describe, catalog, settings, update, snapshot }
}
