import { connection, resolveHome, version } from '../mcp/home.js'
import { client } from '../mcp/runtime.js'
import { validate } from '../mcp/catalog.js'
import { mountRoutes, json, readJson } from '../host/routes.js'
import { createHostServices } from './services.js'
import { share } from './share.js'

export const inject = ['connection']
const prefix = '/api/audio-workbench/'
// No DSH route can start a general production job, edit the model registry or
// impersonate the shared library. Existing chat links remain read-only.
const hostRoutes = new Set([
  'health', 'voice/profile', 'voice/native', 'voice/engines', 'voice/turbo', 'voice/local',
  'voice/call', 'voice/say', 'voice/cancel', 'voice/listen', 'voice/check-input', 'voice/review', 'speech/prepare',
  'session-audio', 'tts', 'voices', 'recordings', 'audio', 'export', 'tts/audio', 'tts/history', 'studio/audio',
])

export function registerMcp(ctx, spec) {
  let manager, owner = 'missing'
  ctx.inject(['mcpManager'], scope => {
    manager = scope.mcpManager
    scope.effect(() => {
      let remove
      try {
        if (manager.list().some(entry => entry.name === 'realvoice')) owner = 'existing'
        else {
          remove = manager.register('realvoice', { ...spec, args: [...spec.args, '--sidebar'], toolCallTimeoutMs: 180_000 })
          owner = 'plugin'
        }
      } catch { owner = 'unavailable' }
      return () => { manager = undefined; owner = 'missing'; return remove?.() }
    }, 'realvoice.mcp')
  })
  return () => {
    const status = manager?.list().find(row => row.name === 'realvoice')?.status
    return { owner, state: status?.state || 'unavailable', toolCount: status?.toolCount }
  }
}

export function apply(ctx, config = {}) {
  const home = resolveHome(config.realvoiceHome, config.dataRoot)
  const spec = connection(home, config.node)
  const mcp = registerMcp(ctx, spec)
  const call = client(home, version, spec.command)
  const host = createHostServices(ctx, config, home, call)
  ctx.provide('realVoiceEngines', host.engines)
  ctx.effect(() => host.dispose, 'realvoice.voice')
  ctx.effect(() => mountRoutes(host, route => {
    if (hostRoutes.has(route.path.slice(prefix.length))) return ctx.connection.fetch.register(route)
  }, ctx), 'realvoice.host')
  for (const action of ['open', 'integration', 'share']) {
    ctx.effect(() => ctx.connection.fetch.register({
      path: prefix + action, requestBody: 'buffered',
      methods: [action === 'integration' ? 'GET' : 'POST'],
      async fetch(request) {
        try {
          if (action === 'integration') return json({ version, mcp: mcp() })
          if (action === 'share') return await share(ctx, host, call, request)
          const args = await readJson(request)
          validate('realvoice_open_workbench', args)
          const link = await call('realvoice_open_workbench', args, request.signal)
          if (link.error) return json({ error: link.error.code, message: link.error.message }, 503)
          return json({ ...link, mcp: mcp() })
        } catch (error) {
          return Number.isInteger(error.status) ? json({ error: error.code, message: error.message }, error.status)
            : json({ error: 'integration', message: '请检查本机 RealVoice 服务与当前会话。' }, 503)
        }
      },
    }), 'realvoice.' + action)
  }
}
