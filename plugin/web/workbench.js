// Stable per-library origin. The local key signs time-limited browser grants.
// It is independent of the private pipe and never sent to a client.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { writeJsonAtomic } from '../host/storage.js'
import { VoiceError } from '../host/voice-profile.js'

export const key = () => randomBytes(32).toString('base64url')
const token = /^[\w-]{43}$/
const lifetime = 30 * 24 * 60 * 60_000

export async function bindWorkbench(server, home, preferred = 17863) {
  const file = path.join(home, '.workbench.json')
  let config
  try {
    const stat = await lstat(file)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024) throw Error('Invalid workbench settings')
    config = JSON.parse(await readFile(file, 'utf8'))
    if (!Number.isInteger(config.port) || config.port < 1024 || config.port > 65535 ||
        typeof config.secret !== 'string' || !token.test(config.secret)) throw Error('Invalid workbench settings')
  } catch (err) {
    if (err.code !== 'ENOENT') throw new VoiceError('workbench-config', '请检查资料库中 .workbench.json 的格式和读取权限。', 503)
  }
  function bind(port) {
    return new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
        server.off('error', reject)
        resolve(server.address().port)
      })
    })
  }
  try {
    await bind(config?.port ?? preferred)
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err
    if (config) throw new VoiceError('workbench-port', '工作台固定端口 ' + config.port + ' 已被占用，请释放该端口后重试。', 409)
    // Only the very first launch may choose a different port.
    await bind(0)
  }
  if (!config) {
    config = { port: server.address().port, secret: key() }
    try { await writeJsonAtomic(file, config, { mode: 0o600 }) }
    catch (err) { server.close(); throw err }
  }
  return config
}

export function browserGrants(secret, now) {
  const sign = value => createHmac('sha256', secret).update(value).digest('base64url')
  function issue(id = key()) {
    const value = id + '.' + (now() + lifetime)
    return { access: sign('api:' + id), media: sign('media:' + id), resume: value + '.' + sign('resume:' + value) }
  }
  function renew(grant) {
    if (typeof grant !== 'string') return
    const parts = grant.split('.')
    const [id, until, mac] = parts
    if (parts.length !== 3 || !token.test(id) || !/^\d{1,15}$/.test(until) || Number(until) <= now() || !token.test(mac)) return
    const expected = sign('resume:' + id + '.' + until)
    if (timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return issue(id)
  }
  return { issue, renew }
}
