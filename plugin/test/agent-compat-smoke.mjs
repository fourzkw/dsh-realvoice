// Offline acceptance with an actual Claude Code or DSH CLI. Run after
// codex-compat-smoke.mjs has corrected a synthetic recording in a test library.
// For a read/write round trip run claude --handoff, then dsh --handoff.
// Only the model endpoint is simulated. No real accounts or prompts are used.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { entry as defaultEntry, version } from '../mcp/home.js'
import { client } from '../mcp/runtime.js'

const { REALVOICE_TEST_ROOT: home, REALVOICE_TEST_ENTRY: entry = defaultEntry } = process.env
const kind = process.argv[2]
assert.ok(home && path.isAbsolute(home) && path.isAbsolute(entry), 'Set REALVOICE_TEST_ROOT to the disposable smoke test library')
assert.ok(['claude', 'dsh'].includes(kind), 'Expected claude or dsh')
const executable = process.env['REALVOICE_' + kind.toUpperCase() + '_BIN']
assert.ok(executable && path.isAbsolute(executable), 'Specify an absolute client executable path')
const query = client(home, version)
const library = await query('realvoice_library', { kind: 'recordings' }, AbortSignal.timeout(15000))
assert.equal(library.total, 1, 'Expected a single test recording')
const recordingId = library.items[0].id
const handoff = process.argv.includes('--handoff')
const markers = ['本机语音验收', '跨客户端校对验收']
if (handoff && kind === 'dsh') markers.reverse()
const [marker, next] = markers
const transcript = await query('realvoice_transcript', { recordingId }, AbortSignal.timeout(15000))
const segment = transcript.segments?.find(row => row.text === marker)
assert.ok(segment, 'Expected the previous test edit in the disposable library')
let received = false, corrected = false, turns = 0

// Require each ID to arrive through an actual tool result before using it.
// The optional edit must be read back through a fourth call.
function respond(data, res, anthropic) {
  const names = (data.tools || []).map(t => t.function?.name || t.name)
  const results = (data.messages || []).flatMap(row => row.role === 'tool' ? [row]
    : Array.isArray(row.content) ? row.content.filter(block => block.type === 'tool_result') : [])
  const seen = JSON.stringify(results)
  const stage = seen.includes(marker) ? 2 : seen.includes(recordingId) ? 1 : 0
  if (stage === 2 && seen.includes(recordingId) && (!handoff || corrected && seen.includes(next))) received = true
  const target = !received && names.find(n => n?.endsWith(stage ? 'realvoice_transcript' : 'realvoice_library'))
  const input = stage ? { recordingId } : { kind: 'recordings' }
  if (stage === 2 && handoff && !corrected && seen.includes(segment.id)) {
    Object.assign(input, { action: 'correct', expectedRevision: transcript.revision, segmentId: segment.id, text: next })
    corrected = true
  }
  const call = ++turns <= 6 && target && !results.some(r => r.is_error)
  const text = received ? 'RV_OK' : 'RV_STOP'
  const id = 'call_rvtest' + turns
  const model = data.model || 'local-model'
  const event = (type, value) => res.write((type ? 'event: ' + type + '\n' : '') + 'data: ' + JSON.stringify(value) + '\n\n')
  res.writeHead(200, { 'content-type': data.stream ? 'text/event-stream' : 'application/json' })
  if (anthropic) {
    const content = call ? { type: 'tool_use', id, name: target, input } : { type: 'text', text }
    const end = { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null }
    const message = { id: 'msg_rv' + turns, type: 'message', model, role: 'assistant', ...end,
      usage: { input_tokens: 120, output_tokens: 26 }, content: [content] }
    if (!data.stream) return res.end(JSON.stringify(message))
    event('message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } })
    event('content_block_start', { type: 'content_block_start', index: 0,
      content_block: call ? { ...content, input: {} } : { type: 'text', text: '' } })
    event('content_block_delta', { type: 'content_block_delta', index: 0,
      delta: call ? { type: 'input_json_delta', partial_json: JSON.stringify(input) } : { type: 'text_delta', text } })
    event('content_block_stop', { type: 'content_block_stop', index: 0 })
    event('message_delta', { type: 'message_delta', delta: end, usage: { output_tokens: 26 } })
    event('message_stop', { type: 'message_stop' })
    return res.end()
  }
  const command = { id, type: 'function', function: { name: target, arguments: JSON.stringify(input) } }
  const base = { id: 'chatcmpl-rv' + turns, model, created: Math.floor(Date.now() / 1000) }
  const finish_reason = call ? 'tool_calls' : 'stop'
  const usage = { prompt_tokens: 120, completion_tokens: 26, total_tokens: 146 }
  if (!data.stream) {
    const message = { role: 'assistant', ...call ? { tool_calls: [command], content: null } : { content: text } }
    return res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason }], usage }))
  }
  const chunk = (delta, reason = null) => ({ ...base, object: 'chat.completion.chunk',
    choices: [{ index: 0, delta, finish_reason: reason }] })
  event('', chunk({ role: 'assistant', content: '' }))
  event('', chunk(call ? { tool_calls: [{ ...command, index: 0 }] } : { content: text }))
  event('', { ...chunk({}, finish_reason), usage })
  res.end('data: [DONE]\n\n')
}

const server = createServer(async (req, res) => {
  try {
    if (req.url.includes('/messages/count_tokens')) return res.end('{"input_tokens":80}')
    const url = new URL(req.url, 'http://localhost').pathname
    if (!/\/(messages|chat\/completions)$/.test(url)) return res.writeHead(404).end()
    const parts = []
    for await (const data of req) parts.push(data)
    respond(JSON.parse(Buffer.concat(parts)), res, url.endsWith('/messages'))
  } catch { res.destroy() }
})

// Use the public CLI and exported configuration, with a fresh profile per run.
async function exercise(dir) {
  const base = 'http://127.0.0.1:' + server.address().port
  const keep = /^(path|pathext|systemroot|windir|systemdrive|comspec|programfiles(\(x86\))?|programdata|temp|tmp)$/i
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => keep.test(key))),
    USERPROFILE: dir, HOME: dir, APPDATA: path.join(dir, 'roaming'), LOCALAPPDATA: path.join(dir, 'local'),
    CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), DSH_HOME: path.join(dir, 'dsh'), REALVOICE_HOME: home,
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost',
    DSH_TELEMETRY_OTLP_URL: base + '/test', DO_NOT_TRACK: '1', DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ENABLE_TOOL_SEARCH: 'false', API_TIMEOUT_MS: '18000', MAX_RETRIES: '0',
  }
  const args = [entry, 'config', kind]
  if (kind === 'dsh') args.push('--patch')
  const config = JSON.parse(execFileSync(process.execPath, args, { cwd: dir, env, windowsHide: true }))
  const file = path.join(dir, kind + (kind === 'dsh' ? '.yml' : '.json'))
  const prompt = 'Verify local RealVoice sample.'
  let bin = executable, argv
  if (kind === 'dsh') {
    env.QA_GATEWAY_TEST = 'offline-fixture'
    config.push({ id: 'agent-default-model', config: { provider: 'realvoice-fixture', model: 'offline-fixture' } },
      { insert: [{ id: 'qa-provider', name: '@deepseek-ai/dsh-llm-pi-ai/provider', config: {
        provider: 'realvoice-fixture', apiKeyEnv: 'QA_GATEWAY_TEST', api: 'openai-completions',
        baseURL: base + '/v1', models: [{ id: 'offline-fixture', contextWindow: 131072 }],
      } }] })
    argv = ['--profile', 'headless', '--patch', file, '--approval-policy', 'never', prompt]
  } else {
    env.ANTHROPIC_BASE_URL = base
    env.ANTHROPIC_API_KEY = 'offline-fixture'
    argv = ['--print', '--output-format', 'json', '--no-session-persistence', '--model', 'claude-sonnet-4-6',
      '--strict-mcp-config', '--mcp-config', file, '--tools', '', '--allowedTools',
      'mcp__realvoice__realvoice_library,mcp__realvoice__realvoice_transcript', '--max-turns', '7', '--', prompt]
  }
  await writeFile(file, JSON.stringify(config), { mode: 0o600, flag: 'wx' })
  const opts = { cwd: dir, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 55000 }
  if (process.platform === 'win32' && /\.cmd$/i.test(bin)) {
    const parts = [bin, ...argv]
    assert.ok(!parts.some(arg => /[%"!\r\n\0]/.test(arg)), 'Unsafe path')
    argv = ['/d', '/s', '/v:off', '/c', '"' + parts.map(part => '"' + part + '"').join(' ') + '"']
    bin = process.env.ComSpec || 'cmd.exe'
    opts.windowsVerbatimArguments = true
  }
  const proc = spawn(bin, argv, opts)
  let out = '', err = ''
  proc.stdout.on('data', chunk => { out += chunk })
  proc.stderr.on('data', chunk => { err += chunk })
  const code = await new Promise((resolve, reject) => { proc.once('close', resolve); proc.once('error', reject) })
  if (code !== 0 || !received || !out.includes('RV_OK')) {
    const flags = ['authentication', 'permission', 'connection', 'invalid', 'not found', 'unknown option']
      .filter(f => (out + err).toLowerCase().includes(f))
    throw Error(kind + ' failed with exit ' + code + ', model calls ' + turns + ', symptoms ' + flags.join(', '))
  }
  if (handoff) {
    const updated = await query('realvoice_transcript', { recordingId }, AbortSignal.timeout(15000))
    assert.ok(updated.revision > transcript.revision)
    assert.ok(updated.segments.some(row => row.id === segment.id && row.text === next))
  }
  console.log('PASS', kind, handoff ? 'MCP read, correct and read back shared segment' : 'read Codex sample and edit via MCP')
}

const dir = await mkdtemp(path.join(tmpdir(), 'realvoice-client-'))
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  await exercise(dir)
} finally {
  server.closeAllConnections()
  server.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 3 })
}
