// Private host calls on the local pipe. This surface is deliberately absent
// from MCP tools/list and from the browser, including the attachment handoff.
import { Readable } from 'node:stream'
import { VoiceError } from './voice-profile.js'
import { SAMPLE_RATE } from './speech.js'

async function bytes(body, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of body) {
    if ((size += chunk.length) > limit) throw new VoiceError('too-large', '请求过大。', 413)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export function nativeAccess(core) {
  const { store, engines, tts, asr, studio, models } = core
  return async (operation, body, signal) => {
    const { pathname, searchParams } = new URL('/' + operation, 'http://local')
    if (pathname === '/import') {
      const call = { sessionId: '', dataRoot: store.bootstrap }
      const saved = await studio.upload(call, { name: searchParams.get('name'), body }, signal)
      core.changed()
      return saved
    }
    if (pathname === '/listen') {
      const audio = await bytes(body, 44 + 600 * SAMPLE_RATE * 2)
      return engines.listen(searchParams.get('id'), { audio, language: searchParams.get('language') || 'auto' }, signal)
    }
    const args = JSON.parse((await bytes(body, 64 * 1024)).toString('utf8') || '{}')
    switch (pathname) {
      case '/check':
        await engines.check(args.id, args.kind)
        return { ok: true }
      case '/asr': return asr.catalog()
      case '/tts': return tts.catalog()
      case '/voices': return tts.voices(args.provider)
      case '/turbo': return tts.turboState()
      case '/warmup':
        if (args.action === 'supported') return asr.canWarmupLocally(args.id)
        if (args.action === 'prepare' && ['nano', 'paraformer'].includes(args.id) && !await asr.isManaged(args.id)) {
          return asr.warmup(args.id, { signal, localOnly: true })
        }
        return models(args.action, args.id, signal, {
          inventory: false, wait: args.wait !== false, cancelWarmup: args.cancelWarmup === true,
        })
      case '/speak': {
        const output = await tts.speak(null, args, signal)
        if (output.audio) return new Response(output.audio, { headers: { 'content-type': 'audio/wav' } })
        const stream = Readable.from(output.stream, { objectMode: false })
        return new Response(Readable.toWeb(stream), { headers: { 'x-sample-rate': String(output.sampleRate) } })
      }
      default: throw new VoiceError('unknown', '不支持此宿主操作。', 404)
    }
  }
}
