import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { once } from 'node:events'
import { test } from 'node:test'
import { pcmToWav } from '../host/speech.js'
import { serve } from '../mcp/server.js'
import { createRuntime, tools, validate } from '../mcp/tools.js'

test('MCP handshake, discovery and input checks do not start workers', async () => {
  const input = new PassThrough(), output = new PassThrough()
  let calls = 0
  const done = serve('test', async (name, args, signal) => {
    calls++
    if (name === 'realvoice_models') await once(signal, 'abort')
    return { ok: true }
  }, { input, output })
  const send = (method, params, id) => input.write(JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n')
  const query = async (method, params) => {
    const response = once(output, 'data')
    send(method, params, 'q')
    return JSON.parse((await response)[0])
  }
  assert.equal((await query('tools/list')).error.code, -32002)
  assert.equal((await query('initialize', { protocolVersion: '2025-06-18' })).result.protocolVersion, '2025-06-18')
  send('notifications/initialized')
  const items = (await query('tools/list')).result.tools
  assert.equal(items.length, new Set(tools.map(t => t.name)).size)
  assert.ok(items.some(t => t.name === 'realvoice_synthesize'))
  for (const params of [
    { name: 'realvoice_status', arguments: { sessionId: 'external' } },
    { name: 'realvoice_separate', arguments: { sourceId: 'x', mode: 'full' } },
    { name: 'realvoice_task', arguments: {} },
    { name: 'realvoice_transcribe', arguments: { assetId: 'x', engine: 'remote' } },
    { name: 'realvoice_cover', arguments: { sourceId: 'x', voiceId: 'y', mode: 'full', pitch: 99 } },
    { name: 'realvoice_synthesize', arguments: { text: 'text', speed: -1 } },
    { name: 'realvoice_run' },
  ]) assert.equal((await query('tools/call', params)).error.code, -32602)
  assert.throws(() => validate('realvoice_models', JSON.parse('{"__proto__":{}}')))
  assert.equal(calls, 0)
  const result = (await query('tools/call', { name: 'realvoice_status' })).result
  assert.equal(result.isError, false)
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
  send('tools/call', { name: 'realvoice_models' }, 12)
  send('notifications/cancelled', { requestId: 12 })
  assert.deepEqual((await query('ping')).result, {})
  assert.equal(calls, 2)
  input.end()
  await done
})

test('embedded workbench links keep browser credentials out of tool results', async () => {
  const input = new PassThrough(), output = new PassThrough()
  const done = serve('test', () => { throw Error('unexpected access to the worker') }, { input, output, sidebar: true })
  const send = (method, params, id) => input.write(JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n')
  send('initialize', { protocolVersion: '2025-11-25' }, 1)
  await once(output, 'data')
  send('notifications/initialized')
  const name = 'realvoice_open_workbench'
  for (const args of [{}, { page: 'models' }, { projectId: '01aa474e-6566-4712-b11c-87dd6497343c' }]) {
    send('tools/call', { name, arguments: args }, 2)
    const { result } = JSON.parse((await once(output, 'data'))[0])
    assert.deepEqual(result.structuredContent.target, Object.keys(args).length ? args : { page: 'studio' })
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
    assert.doesNotMatch(JSON.stringify(result), /https?:|ticket|url/i)
  }
  assert.throws(() => validate(name, { page: 'studio', url: 'http://localhost' }))
  assert.throws(() => validate(name, { projectId: 'a', recordingId: 'b' }))
  input.end()
  await done
})

const media = ['ffmpeg', 'ffprobe'].every(bin => spawnSync(bin, ['-version'], { windowsHide: true }).status === 0)
test('private library only accepts plain local files and never overwrites exports', { skip: !media }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rv-mcp-'))
  const home = path.join(root, 'agent')
  const runtime = await createRuntime(home, 'test')
  t.after(async () => { await runtime.dispose(); await fs.rm(root, { recursive: true, force: true }) })
  const call = (id, args = {}) => runtime.execute('realvoice_' + id, args, AbortSignal.timeout(15000))
  const { workspace } = await call('status')
  const wav = pcmToWav(Int16Array.from({ length: 32000 }, (_, i) => i < 16000 ? 0 : Math.sin(i / 7) * 8000))
  const source = path.join(workspace, '试音.wav')
  await fs.writeFile(source, wav)
  const outside = path.join(root, 'private.wav')
  await fs.writeFile(outside, wav)
  await fs.link(outside, path.join(workspace, 'linked.wav'))
  for (const name of ['../private.wav', '..\\private.wav', outside, 'linked.wav', 'nul.wav', 'file:secret.wav', '.ipc']) {
    await assert.rejects(call('import', { name }), e => ['name', 'file'].includes(e.code))
  }
  const { id } = await call('import', { name: path.basename(source) })
  const { levels } = await call('analyze', { assetId: id })
  assert.equal(levels.quietMs, 1000)
  assert.equal(levels.durationMs, 2000)
  const a = await call('export', { assetId: id })
  const b = await call('export', { assetId: id })
  assert.notEqual(a.name, b.name)
  assert.deepEqual(await fs.readFile(path.join(workspace, a.name)), wav)
  const other = await createRuntime(path.join(root, 'other'), 'test')
  try {
    await assert.rejects(other.execute('realvoice_export', { assetId: id }, AbortSignal.timeout(3000)), { code: 'studio-asset' })
  } finally { await other.dispose() }
  await assert.rejects(call('analyze', { assetId: id, startMs: 10, endMs: 1 }), { code: 'range' })
  const inventory = await call('models')
  assert.equal(inventory.speech.some(t => t.id !== 'system' && t.available), false)
  assert.equal(inventory.speech.find(t => t.id === 'system').available, process.platform === 'win32')
})

test('multi-role synthesis requires known, bounded fields and no competing single-text input', () => {
  const name = 'realvoice_synthesize'
  const lines = ['甲', '乙'].map(role => ({ role, text: '一句话', voiceId: 'demo' }))
  validate(name, { lines, gapMs: 0 })
  for (const bad of [{}, { lines, text: '重复输入' }, { lines: lines.slice(0, 1) }, { lines: [lines[0], null] },
    { lines: [lines[0], { ...lines[1], authorized: true }] }, { lines: [lines[0], { ...lines[1], text: '歌'.repeat(1201) }] },
    { lines: Array.from({ length: 41 }, () => lines[0]) }, { lines, gapMs: 3001 }]) {
    assert.throws(() => validate(name, bad), { code: 'invalid-arguments' })
  }
})
