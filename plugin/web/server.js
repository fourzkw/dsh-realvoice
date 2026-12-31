// One-use links authorize the browser. Read-only media and API keys remain
// separate, and reloading the page never requires replaying a ticket.
import { key, bindWorkbench, browserGrants } from './workbench.js'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { mountRoutes } from '../host/routes.js'

const root = '/api/audio-workbench'
const loopback = '127.0.0.1'
const ticketMs = 90_000
const sessionMs = 30 * 60_000
const mediaPaths = new Set(['/audio', '/export', '/tts/audio', '/studio/audio', '/studio/tracks', '/voice/reference-audio'])
const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/icon.svg', ['../icon.svg', 'image/svg+xml']],
  ...['app', 'vendor/react', 'vendor/react-dom'].map(name => ['/' + name + '.js', [name + '.js', 'text/javascript']]),
])
const security = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'permissions-policy': 'camera=(), geolocation=(), microphone=(self)',
  // DSH Desktop uses a privileged custom scheme. Embedding does not grant
  // the parent access to /session, /resume, media or the workbench API.
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; media-src 'self' blob:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' http://127.0.0.1:* http://localhost:* dsh-app://app",
}

function resource(path) {
  if (/^\/client\/client\.(?:ui|workbench|recordings|review|settings|models|media|studio|voices|tts)\.js$/.test(path)) return ['..' + path, 'text/javascript']
  return files.get(path)
}

function json(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

async function requestBody(req, streaming) {
  if (req.method !== 'POST') return undefined
  if (streaming) return Readable.toWeb(req)
  const max = 2 * 1024 * 1024
  if (Number(req.headers['content-length']) > max) return null
  const chunks = []
  let size = 0
  for await (const bytes of req.iterator({ destroyOnReturn: false })) {
    if ((size += bytes.length) > max) return null
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}

export function createWeb(core, version, now = Date.now, preferredPort) {
  let host, grants, starting, closed = false, pending = 0
  const tickets = new Map(), sessions = new Map(), routes = new Map()
  function prune() {
    for (const map of [tickets, sessions]) {
      for (const [id, entry] of map) if (entry.until <= now()) map.delete(id)
    }
  }
  function session(req, path) {
    const media = /^\/media\/([A-Za-z0-9_-]{43})(\/.*)$/.exec(path)
    if (media && (req.method === 'GET' || req.method === 'HEAD') && mediaPaths.has(media[2])) {
      for (const entry of sessions.values()) if (entry.media === media[1]) return [entry, media[2]]
    }
    if (!path.startsWith(root + '/')) return []
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '')
    return [token && sessions.get(token[1]), path.slice(root.length)]
  }
  async function handle(req, res, stop) {
    const origin = 'http://' + host
    if (closed || req.headers.host !== host || !req.url.startsWith('/') || req.url.startsWith('//') ||
        req.url.includes('\\') || req.socket.remoteAddress !== loopback) return json(res, 403, { error: 'host' })
    const url = new URL(req.url, origin)
    const file = resource(url.pathname)
    if (file && req.method === 'GET') {
      const bytes = await readFile(new URL(file[0], import.meta.url)).catch(() => null)
      if (!bytes) return json(res, 404, { error: 'not-found' })
      res.writeHead(200, { 'content-type': file[1] + '; charset=utf-8', 'content-length': bytes.length })
      return res.end(bytes)
    }
    if ((req.method === 'POST' || req.headers.origin) && req.headers.origin !== origin ||
        req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') {
      return json(res, 403, { error: 'origin' })
    }
    prune()
    if (req.method === 'POST' && (url.pathname === '/session' || url.pathname === '/resume')) {
      let grant, target
      if (url.pathname === '/session') {
        const id = req.headers['x-realvoice-ticket']
        target = tickets.get(id)
        if (target) {
          tickets.delete(id)
          grant = grants.issue()
        }
      } else grant = grants.renew(req.headers['x-realvoice-resume'])
      if (!grant) return json(res, 401, { error: 'expired' })
      const { access, media } = grant
      sessions.delete(access)
      if (sessions.size >= 32) sessions.delete(sessions.keys().next().value)
      sessions.set(access, { media, until: now() + sessionMs })
      const { page, projectId, recordingId } = target || {}
      return json(res, 200, { ...grant, page, projectId, recordingId, version })
    }
    const [auth, path] = session(req, url.pathname)
    if (!auth) return json(res, 401, { error: 'expired' })
    const route = routes.get(root + path)
    if (!route || url.searchParams.has('sessionId')) return json(res, 404, { error: 'not-found' })
    if (!route.methods.includes(req.method)) return json(res, 405, { error: 'method' })
    auth.until = now() + sessionMs
    const body = await requestBody(req, route.requestBody === 'streaming')
    if (body === null) return json(res, 413, { error: 'too-large' })
    const headers = new Headers()
    for (const h of ['range', 'content-type', 'content-length', 'x-audio-peaks']) {
      if (req.headers[h]) headers.set(h, req.headers[h])
    }
    const request = new Request(origin + root + path + url.search, {
      method: req.method, headers, signal: stop.signal, body, duplex: 'half',
    })
    const result = await route.fetch(request)
    if (res.destroyed) return result.body?.cancel()
    res.writeHead(result.status, Object.fromEntries(result.headers))
    if (!result.body) return res.end()
    await pipeline(Readable.fromWeb(result.body), res, { signal: stop.signal })
  }
  const server = createServer({ maxHeaderSize: 16 * 1024 }, (req, res) => {
    pending++
    const stop = new AbortController()
    res.once('close', () => { if (!res.writableFinished) stop.abort() })
    for (const [name, value] of Object.entries(security)) res.setHeader(name, value)
    handle(req, res, stop).catch(() => {
      if (res.headersSent || res.destroyed) res.destroy()
      else json(res, 500, { error: 'web-request' })
    }).finally(() => { pending-- })
  })
  server.headersTimeout = 10_000

  async function start() {
    const { port, secret } = await bindWorkbench(server, core.store.bootstrap, preferredPort)
    grants = browserGrants(secret, now)
    host = loopback + ':' + port
    const unmount = mountRoutes(core, route => { routes.set(route.path, route) })
    core.onDispose(unmount)
    return 'http://' + host + '/'
  }
  async function listen() {
    if (closed) throw Error('Closed')
    return starting ??= start().catch(err => { starting = undefined; throw err })
  }
  async function open({ page = 'studio', projectId, recordingId } = {}) {
    const origin = await listen()
    prune()
    if (tickets.size >= 32) tickets.delete(tickets.keys().next().value)
    const ticket = key()
    tickets.set(ticket, { until: now() + ticketMs, page: projectId ? 'studio' : recordingId ? 'review' : page, projectId, recordingId })
    // A host can open the same target later with a fresh ticket. Never put
    // the original link or access key in a persistent sidebar destination.
    const target = projectId ? { projectId } : recordingId ? { recordingId } : { page }
    return { url: origin + '#' + ticket, expiresInSeconds: ticketMs / 1000, target }
  }
  async function dispose() {
    closed = true
    await starting?.catch(() => {})
    tickets.clear()
    sessions.clear()
    if (server.listening) await new Promise(resolve => {
      server.close(resolve)
      server.closeAllConnections()
    })
  }
  return { open, listen, isBusy: () => pending > 0, dispose }
}
