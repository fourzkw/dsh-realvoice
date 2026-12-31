// One local worker per dedicated MCP home. Short-lived stdio clients can
// disconnect after submitting a Studio job and poll it from a new session.
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import http from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { entry, resolveHome } from './home.js'

export const failure = (code, message) => ({ error: { code, message } })
// These releases use the same discovery and workbench request formats.
// Already connected clients can reopen the panel across a service upgrade.
const previousClients = new Set(['0.31.0-dev.5', '0.32.0-dev.0', '0.32.0-dev.1', '0.32.0-dev.2', '0.32.0-dev.3', '0.32.0-dev.4', '0.32.0-dev.5'])
const discovery = new Set(['realvoice_status', 'realvoice_open_workbench', 'realvoice_library', 'realvoice_models', 'realvoice_voices'])
const offline = () => failure('runtime', '本机 RealVoice 运行服务未就绪。请检查目录权限、Node 版本或重试。')

// Both the endpoint and its credential stay outside the import/export folder.
async function endpoint(home) {
  await fs.mkdir(home, { recursive: true, mode: 0o700 })
  home = resolveHome(await fs.realpath(home))
  const file = path.join(home, '.ipc')
  async function read() {
    const stat = await fs.lstat(file).catch(err => {
      if (err.code !== 'ENOENT') throw err
    })
    if (!stat) return
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64) throw Error('IPC')
    return fs.readFile(file, 'utf8')
  }
  let key = await read()
  if (!key) {
    await fs.writeFile(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
      .catch(err => { if (err.code !== 'EEXIST') throw err })
    for (let i = 0; i < 10 && !(key = await read()); i++) await delay(20)
  }
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error('IPC')
  const id = 'realvoice-' + createHash('sha256').update(key).update(home).digest('hex').slice(0, 32)
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\' + id :
    process.platform === 'linux' ? '\0' + id : path.join(home, '.socket')
  return { address, key }
}

function connect(address, signal) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: address, signal })
    socket.once('error', reject)
    socket.once('connect', () => resolve(socket))
  })
}

// The private endpoint is a named pipe (Unix socket on Unix), never an HTTP
// listener on a network port. HTTP framing gives native speech backpressure
// and cancellation without sending audio as base64 in JSON-RPC.
function exchange(socket, key, version, path, body, signal) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      createConnection: () => socket, method: 'POST', path, signal,
      headers: { 'x-realvoice-key': key, 'x-realvoice-version': version, connection: 'close' },
    }, res => {
      resolve(new Response(Readable.toWeb(res), { status: res.statusCode, headers: res.headers }))
    })
    req.on('error', reject)
    if (body?.pipe || body?.[Symbol.asyncIterator]) {
      void pipeline(Readable.from(body), req, { signal }).catch(reject)
    } else req.end(body)
  })
}

// Do not propagate an agent's auth tokens, Electron flags, injected Node
// options or unrelated credentials to a long-lived shared process.
export function workerEnv(home, input = process.env) {
  const keep = /^(?:path|pathext|systemroot|windir|systemdrive|comspec|programfiles(?:\(x86\))?|programdata|appdata|localappdata|userprofile|home|tmp|tmpdir|temp|lang|lc_all|tz|ld_library_path|cuda_path|cuda_visible_devices|realvoice_memory_reserve_mib)$/i
  const env = Object.fromEntries(Object.entries(input).filter(([key]) => keep.test(key)))
  return { ...env, REALVOICE_HOME: home }
}

export function client(home, version, executable = process.execPath) {
  let target, started = 0
  async function send(path, body, signal = AbortSignal.timeout(180_000), launch = true) {
    target ??= endpoint(home).catch(error => { target = undefined; throw error })
    const { address, key } = await target
    for (let attempt = 0; attempt < 80; attempt++) {
      signal.throwIfAborted()
      let socket
      try { socket = await connect(address, signal) }
      catch (err) {
        if (!['ENOENT', 'ECONNREFUSED', 'EBUSY'].includes(err.code)) throw err
        if (!launch && err.code !== 'EBUSY') return null
        if (launch && !attempt && Date.now() - started > 1000) {
          started = Date.now()
          const child = spawn(executable, [entry, '--worker'], {
            cwd: home, env: workerEnv(home),
            windowsHide: true, detached: true, stdio: 'ignore',
          })
          child.on('error', () => {})
          child.unref()
        }
        await delay(80, undefined, { signal })
        continue
      }
      // Once connected, never replay a request, even if the response is lost.
      try { return await exchange(socket, key, version, path, body, signal) }
      catch (err) { socket.destroy(); throw err }
    }
    throw Error('RealVoice offline')
  }
  async function call(name, args, signal) {
    try {
      const res = await send('/tools', JSON.stringify({ name, args }), signal)
      return await res.json()
    } catch { return signal?.aborted ? failure('cancelled', '本次调用已取消。') : offline() }
  }
  call.native = (operation, body, signal) => send('/native/' + operation, body, signal)
  // Lifecycle commands stay on the private pipe. A status check or a stop
  // must never launch a new worker, even when the library is brand new.
  call.service = async action => {
    if (!['start', 'stop', 'status'].includes(action)) throw Error('Invalid service command')
    if (action !== 'start') {
      try { await fs.access(path.join(home, '.ipc')) }
      catch (err) { if (err.code === 'ENOENT') return { running: false }; throw err }
    }
    const res = await send('/service/' + action, undefined, AbortSignal.timeout(20_000), action === 'start')
    return res ? res.json() : { running: false }
  }
  return call
}

async function parameters(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if ((size += chunk.length) > 131072) throw Error('Too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
function reply(res, data, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

export async function runWorker(home, version) {
  const { address, key } = await endpoint(home)
  let runtime, stopping = false, active = 0
  const load = async () => {
    const { createRuntime } = await import('./tools.js')
    return createRuntime(home, version)
  }
  function ready() {
    return runtime ??= load().catch(err => { runtime = undefined; throw err })
  }
  async function dispatch(req, res, signal) {
    if (req.method !== 'POST' || req.headers['x-realvoice-key'] !== key) {
      return reply(res, failure('forbidden', '无效的本机连接。'), 403)
    }
    if (stopping) return reply(res, failure('stopping', 'RealVoice 正在停止，请稍后重试。'), 503)
    const incoming = req.headers['x-realvoice-version']
    const mismatch = incoming !== version
    const rejectVersion = () => reply(res, failure('version', '连接与服务版本不同，请重新连接客户端。更新本机服务可运行 realvoice restart。'), 409)
    if (mismatch && !['/service/status', '/service/stop'].includes(req.url) &&
        !(req.url === '/tools' && previousClients.has(incoming))) return rejectVersion()
    const app = await ready()
    if (req.url === '/service/stop') {
      if (active > 1 || app.isBusy()) return reply(res, failure('busy', '仍有请求或任务运行，完成后再试。'), 409)
      stopping = true
      try { await app.dispose() } finally { server.close() }
      return reply(res, { running: false })
    }
    if (req.url === '/service/start' || req.url === '/service/status') {
      return reply(res, { running: true, version, workbench: await app.listen(), busy: app.isBusy() })
    }
    if (req.url === '/tools') {
      const { name, args } = await parameters(req)
      if (mismatch && !discovery.has(name)) return rejectVersion()
      return reply(res, await app.execute(name, args, signal))
    }
    if (!req.url.startsWith('/native/')) return reply(res, failure('unknown', '未知操作。'), 404)
    const result = await app.native(req.url.slice(8), req, signal)
    if (!(result instanceof Response)) return reply(res, result)
    res.writeHead(result.status, Object.fromEntries(result.headers))
    await pipeline(Readable.fromWeb(result.body), res, { signal })
  }
  const server = http.createServer({ maxHeaderSize: 8192 }, (req, res) => {
    active++
    const stop = new AbortController()
    res.once('close', () => { if (!res.writableFinished) stop.abort() })
    dispatch(req, res, stop.signal).catch(err => {
      if (res.headersSent || res.destroyed) return res.destroy()
      const expected = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 && typeof err.code === 'string'
      reply(res, expected ? failure(err.code, err.message)
        : failure('execution', '本地操作失败，请检查媒体文件、模型或目录权限。'), expected ? err.status : 500)
    }).finally(() => { active-- })
  })
  server.headersTimeout = 8000
  const closed = new Promise(resolve => server.once('close', async () => {
    try { if (!stopping) await (await runtime)?.dispose() }
    catch { process.exitCode = 1 }
    finally { resolve() }
  }))
  const bound = await new Promise((resolve, reject) => {
    const failed = error => {
      // Competing clients may start together. Only the process which binds
      // the private endpoint can initialize a core.
      if (error.code === 'EADDRINUSE') resolve(false)
      else reject(error)
    }
    server.once('error', failed)
    server.listen(address, () => {
      server.off('error', failed)
      resolve(true)
    })
  })
  if (!bound) return
  // Keep the loopback entry point available without loading model weights.
  // A blocked Web port must not take down speech, MCP or the stop command.
  try { await (await ready()).listen() }
  catch (err) {
    if (!runtime) { server.close(); await closed; throw err }
  }
  return {
    closed,
    close() {
      if (server.listening) server.close()
      return closed
    },
  }
}
