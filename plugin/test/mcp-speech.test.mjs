import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { parseCanonicalWav, pcmToWav } from '../host/speech.js'
import { createCore } from '../host/core.js'
import { createMcpSpeech } from '../mcp/speech.js'

async function fixture(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'realvoice-mcp-speech-'))
  t.after(() => fs.rm(root, { force: true, recursive: true }))
  return root
}

test('MCP speech rejects cloud requests, invalid windows, invalid text and missing local models', async t => {
  const root = await fixture(t)
  await fs.writeFile(join(root, 'models-v1.json'), '{}')
  const core = createCore({ dataRoot: root, shared: true })
  const speech = createMcpSpeech(core)
  t.after(core.dispose)
  await assert.rejects(speech.transcribe('', { engine: 'deepseek' }), { code: 'engine' })
  await assert.rejects(speech.transcribe('', { endMs: 60001 }), { code: 'range' })
  await assert.rejects(speech.transcribe('', { startMs: 1.5 }), { code: 'range' })
  await assert.rejects(speech.transcribe('', {}), { code: 'model-unavailable' })
  await assert.rejects(speech.synthesize({ text: ' ' }), { code: 'input' })
  await assert.rejects(speech.synthesize({ text: '文', speed: 4 }), { code: 'input' })
  await assert.rejects(speech.synthesize({ text: '文' }), { code: 'model-unavailable' })
})

test('MCP speech round trip uses bounded audio windows with timestamps relative to the asset', async t => {
  if (['ffmpeg', 'ffprobe'].some(cmd => spawnSync(cmd, ['-version']).status !== 0)) return t.skip('requires FFmpeg')
  const core = createCore({ dataRoot: await fixture(t), shared: true })
  t.after(core.dispose)
  const managed = {
    async synthesis(id) {
      assert.equal(id, 'piper')
      return { available: true, mode: 'piper', label: 'Test', voices: [{ id: 'test', name: 'Test' }],
        async synthesize({ outputPath, speed, text }) {
        assert.equal(text, '示例')
        assert.equal(speed, 1)
        await fs.writeFile(outputPath, pcmToWav(new Int16Array(32000).fill(8500)))
        return { info: { durationMs: 2000, sampleRate: 16000 } }
      } }
    },
    async recognizer(id) {
      assert.equal(id, 'zipformer')
      return { async transcribe(wav) {
        assert.equal(parseCanonicalWav(wav).length, 16000)
        return { text: '示例' }
      } }
    },
  }
  Object.assign(core.store.managed, managed)
  const speech = createMcpSpeech(core)
  const { durationMs, id } = await speech.synthesize({ text: ' 示例 ' })
  const { file, record } = await speech.synthesis(id)
  assert.equal(record.status, 'done')
  assert.equal((await core.tts.history(core.store.bootstrap, ''))[0].id, id)
  assert.equal(durationMs, 2000)
  assert.equal(core.revision, 1, 'finishing speech invalidates the shared history')
  const lines = ['甲', '乙'].map(role => ({ role, text: '示例', voiceId: 'test' }))
  await assert.rejects(speech.synthesize({ lines, voiceId: 'test' }), { code: 'input' })
  await assert.rejects(speech.synthesize({ text: '示例', gapMs: 500 }), { code: 'input' })
  const dialogue = await speech.synthesize({ lines, gapMs: 500 })
  assert.equal(dialogue.durationMs, 4500)
  const persisted = await speech.synthesis(dialogue.id)
  assert.deepEqual(persisted.record.lines.map(l => l.role), ['甲', '乙'])
  const result = await speech.transcribe(file, { startMs: 500, endMs: 1500 })
  assert.deepEqual(result.segments, [{ startMs: 500, endMs: 1500, text: '示例' }])
  assert.equal(result.nextStartMs, 1500)
  await assert.rejects(speech.transcribe(file, { startMs: 2001 }), { code: 'range' })
})
