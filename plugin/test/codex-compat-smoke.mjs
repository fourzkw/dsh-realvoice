// Optional integration check. Starts a local Codex app-server and calls
// RealVoice by MCP without sending a prompt. Use a disposable CODEX_HOME.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { version } from '../mcp/home.js'
import { tools } from '../mcp/catalog.js'

const bin = process.env.CODEX_EXE
const root = process.env.REALVOICE_TEST_ROOT
const readOnly = process.argv.includes('--read-only')
assert.ok(bin && root, 'Specify CODEX_EXE and REALVOICE_TEST_ROOT')
const proc = spawn(bin, ['app-server', '--listen', 'stdio://'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
const pending = new Map()
let nextId = 1
const send = msg => proc.stdin.write(JSON.stringify(msg) + '\n')
const request = (method, params) => new Promise((resolve, reject) => {
  const id = nextId++
  pending.set(id, msg => msg.error ? reject(Error(method + ' failed: ' + msg.error.code)) : resolve(msg.result))
  send({ method, id, params })
})
createInterface({ input: proc.stdout }).on('line', line => {
  const msg = JSON.parse(line)
  if (msg.id == null) return
  if (msg.method) return send({ id: msg.id, error: { code: -32601, message: 'not supported' } })
  pending.get(msg.id)?.(msg)
  pending.delete(msg.id)
})
proc.once('exit', () => {
  for (const done of pending.values()) done({ error: { code: 'app-server exited' } })
})
const timeout = setTimeout(() => { proc.kill(); process.exitCode = 1 }, 300_000)
try {
  await request('initialize', { clientInfo: { name: 'realvoice_smoke', title: 'RealVoice QA', version },
    capabilities: { experimentalApi: true, requestAttestation: false } })
  send({ method: 'initialized' })
  const res = await request('thread/start', { cwd: process.cwd(), ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only' })
  const threadId = res.thread.id
  const state = await request('mcpServerStatus/list', { threadId, serverName: 'realvoice' })
  const rv = state.data?.find(s => s.name === 'realvoice')
  assert.deepEqual(Object.keys(rv?.tools || {}).sort(), tools.map(t => t.name).sort())
  const call = async (tool, args = {}) => {
    const result = await request('mcpServer/tool/call', { threadId, server: 'realvoice', tool: 'realvoice_' + tool, arguments: args })
    const data = result.structuredContent ?? JSON.parse(result.content[0].text)
    if (result.isError) throw Error(tool + ' failed: ' + data.error?.code)
    return data
  }
  const status = await call('status')
  assert.equal(status.version, version)
  assert.ok(status.sqlite && status.ffmpeg && status.ffprobe)
  assert.ok(resolve(status.workspace) === resolve(root, 'workspace'), 'Unexpected RealVoice library, refusing mutation')
  const models = await call('models')
  console.log('PASS Codex', version, tools.length, 'tools, speech models', models.speech.filter(t => t.available).length,
    'studio', models.studioModels.filter(row => row.available).length)
  const voices = await call('voices')
  console.log('PASS local catalog, Piper voices', voices.speaking.length)
  if (!readOnly) {
    assert.equal((await call('library', { kind: 'recordings' })).total, 0, 'Use a disposable library')
    const s = await call('synthesize', { text: '欢迎使用语音工作台。现在正在测试本地语音合成和语音识别。' })
    assert.equal(s.status, 'done')
    assert.ok(s.durationMs > 500 && s.assetId)
    assert.ok((await call('library', { kind: 'syntheses' })).items.some(row => row.id === s.id))
    assert.equal((await call('import', { synthesisId: s.id })).id, s.assetId)
    const levels = await call('analyze', { assetId: s.assetId })
    const quick = await call('transcribe', { assetId: s.assetId })
    assert.ok(quick.text.includes('语音'))
    console.log('PASS Piper and Zipformer', s.durationMs, 'ms,', quick.segments.length, 'segments, peak', levels.levels.peakDb)
    const file = await call('export', { assetId: s.assetId })
    const wav = await readFile(join(status.workspace, file.name))
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
    const uploaded = await call('import', { name: file.name })
    assert.equal(uploaded.id, s.assetId)
    const poll = async (id, kind) => {
      for (let i = 0; i < 200; i++) {
        const job = await call('task', { id, kind })
        if (job.status !== 'running') return job
        await wait(800)
      }
      throw Error('Task did not finish')
    }
    const { recordingId } = await call('transcribe', { assetId: s.assetId, save: true })
    assert.equal((await poll(recordingId, 'transcribe')).status, 'done')
    const transcript = await call('transcript', { recordingId })
    assert.ok(transcript.segments.length)
    await call('transcript', { recordingId, action: 'correct', expectedRevision: transcript.revision,
      segmentId: transcript.segments[0].id, text: '本机语音验收' })
    const captions = await call('export', { recordingId, format: 'srt' })
    assert.ok((await readFile(join(status.workspace, captions.name), 'utf8')).includes('本机语音验收'))
    const hits = await call('analyze', { recordingId, mode: 'search', query: '验收' })
    assert.ok(hits.hits.length)
    const { origin, hash } = new URL((await call('open_workbench', { recordingId })).url)
    const session = await fetch(origin + '/session', { method: 'POST', headers: { origin, 'x-realvoice-ticket': hash.slice(1) } })
    const page = await session.json()
    assert.equal(page.page, 'review')
    assert.equal(page.recordingId, recordingId)
    console.log('PASS full transcription, review, edit, search and export')
    if (process.argv.includes('--separate')) {
      const started = await call('separate', { sourceId: s.assetId, separator: 'htdemucs', splitHarmony: false })
      const job = await poll(started.id, 'studio')
      if (job.status !== 'done') console.log('Separation failed', String(job.error).replace(/[^\u4e00-\u9fa5 \d]/g, '').slice(0, 85))
      assert.equal(job.status, 'done')
      assert.ok(job.outputs.original && job.outputs.instrumental)
      const zip = await call('export', { taskId: job.id })
      assert.equal((await readFile(join(status.workspace, zip.name))).readUInt32LE(0), 0x04034b50)
      console.log('PASS HTDemucs and ZIP tracks')
    }
  }
} finally {
  clearTimeout(timeout)
  proc.stdin.end()
  setTimeout(() => proc.kill(), 3000).unref()
}
