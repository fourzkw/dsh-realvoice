import { createInterface } from 'node:readline'
import { tools, validate } from './catalog.js'
import { failure } from './runtime.js'

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
export async function serve(version, call, { input = process.stdin, output = process.stdout, sidebar = false } = {}) {
  const running = new Map()
  let initialized = false, ready = false
  const send = data => {
    if (!output.destroyed) output.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n')
  }
  const error = (id, code, message) => send({ id, error: { code, message } })
  const resultOf = result => ({ content: [{ type: 'text', text: JSON.stringify(result) }],
    structuredContent: result, isError: !!result.error && !result.status })
  async function handle(line) {
    let msg
    try { msg = JSON.parse(line) } catch { return error(null, -32700, 'Parse error') }
    if (msg?.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(null, -32600, 'Invalid request')
    const { method, id, params } = msg
    if (id === undefined) {
      if (initialized && method === 'notifications/initialized') ready = true
      if (method === 'notifications/cancelled') running.get(params?.requestId)?.abort()
      return
    }
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return error(null, -32600, 'Invalid id')
    if (running.has(id)) return error(id, -32600, 'Duplicate request')
    const reply = result => send({ id, result })
    if (method === 'ping') return reply({})
    if (method === 'initialize' && !initialized && typeof params?.protocolVersion === 'string') {
      initialized = true
      return reply({
        protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
        capabilities: { tools: {} }, serverInfo: { name: 'realvoice', title: 'RealVoice', version },
        instructions: '用 realvoice_open_workbench 打开面板。有侧栏按钮时提示点击，返回 url 时只交给本机浏览器。先用 realvoice_status 查看交换目录，realvoice_library 查看已有素材与工程。仅复制用户选定的媒体到该目录，后续操作使用素材 ID。整段转写用 transcribe 的 save=true，校对按 transcript 中的段落 ID 和修订号提交。分离和翻唱返回任务 ID，用 realvoice_task 查询，再用 realvoice_export 导出。使用用户选定的素材和音色，试听可选。',
      })
    }
    if (!ready) return error(id, -32002, 'Not initialized')
    if (method === 'tools/list') return reply({ tools })
    if (method !== 'tools/call') return error(id, -32601, 'Method not found')
    const { name, arguments: args = {} } = params || {}
    try { validate(name, args) } catch (err) { return error(id, -32602, err.message) }
    // Embedded clients redeem a fresh link only after a user clicks. Do not
    // mint a short-lived URL for the conversation or send it to the model.
    if (sidebar && name === 'realvoice_open_workbench') {
      const target = Object.keys(args).length ? args : { page: 'studio' }
      return reply(resultOf({ target, action: '请点击工具结果中的「在侧栏打开 RealVoice」。' }))
    }
    const stop = new AbortController()
    running.set(id, stop)
    try {
      let result
      try { result = await call(name, args, stop.signal) }
      catch { result = failure('runtime', '本地服务不可用，请运行 realvoice doctor。') }
      if (!stop.signal.aborted) reply(resultOf(result))
    } finally { running.delete(id) }
  }
  const lines = createInterface({ input, crlfDelay: Infinity })
  // Clients may close stdout before stdin when a conversation is closed.
  output.once('error', () => lines.close())
  try {
    for await (const line of lines) {
      if (line.length > 65536) error(null, -32600, 'Message too large')
      else void handle(line)
    }
  } finally { for (const stop of running.values()) stop.abort() }
}
