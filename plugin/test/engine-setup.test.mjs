import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { createAsrWorkers } from '../host/managed-asr.js'
import { createAsrEngine } from '../host/asr-engine.js'
import { setupPrompts } from '../host/engine-setup.js'

async function fixture(t) {
  const bootstrap = await fs.mkdtemp(path.join(tmpdir(), 'rv-setup-'))
  t.after(() => fs.rm(bootstrap, { force: true, recursive: true }))
  const save = data => fs.writeFile(path.join(bootstrap, 'realvoice.json'), JSON.stringify(data))
  return { store: { bootstrap }, save }
}

test('setup prompts target just the selected model, current profile and bundled instructions', async t => {
  const { store, save } = await fixture(t)
  await save({ version: 1, root: store.bootstrap, tts: { voices: [{ prompt: 'never-copy-me' }] } })
  await fs.writeFile(path.join(store.bootstrap, 'asr-model-dir.json'), JSON.stringify({ modelDir: store.bootstrap }))
  const prompts = await setupPrompts(store)
  assert.deepEqual(Object.keys(prompts), ['paraformer', 'nano', 'v5turbo', 'zipformer', 'qwen3-asr', 'piper', 'indextts', 'midasheng', 'lfm3'])
  for (const [id, text] of Object.entries(prompts)) {
    assert.ok(text.includes('（' + id + '）'))
    assert.ok(text.includes(path.basename(store.bootstrap)))
    const legacy = ['paraformer', 'nano', 'v5turbo'].includes(id)
    assert.ok(text.includes(legacy ? 'realvoice.json' : 'models-v1.json'))
    assert.ok(text.includes(legacy ? 'SKILL.md' : 'model-runtimes.md'))
    assert.ok(text.includes(legacy ? 'check.mjs' : 'models.mjs'))
    assert.match(text, /setup-preferences\.json.*modelRoot/)
    assert.ok(text.includes(path.join(path.basename(store.bootstrap), 'RealVoice')))
    assert.ok(!text.includes('never-copy-me'))
    assert.ok(!text.includes(id === 'v5turbo' ? 'FunASR' : 'V5 Turbo'))
  }
  await Promise.all(['SKILL.md', 'references/funasr.md', 'references/v5turbo.md', 'scripts/check.mjs', 'scripts/models.mjs', '../../docs/model-runtimes.md']
    .map(file => fs.access(new URL('../skills/realvoice-setup/' + file, import.meta.url))))
})

test('local recognition refreshes per model, retains its label and rejects incomplete or escaping paths', async t => {
  const { store, save } = await fixture(t)
  const engine = createAsrEngine({ store })
  t.after(() => engine.dispose())
  const config = { version: 1, root: store.bootstrap, asr: {} }
  await save(config)
  const names = (await engine.catalog()).map(row => row.name)
  const entry = { python: 'bin/python', device: 'cpu', directory: 'asr' }
  for (const sub of ['bin/python', ...['vad','paraformer','nano'].map(id => 'asr/models/' + id + '/model.pt')]) {
    const file = path.join(store.bootstrap, sub)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, 'fixture')
  }
  config.asr = { paraformer: entry, nano: entry }
  await save(config)
  assert.deepEqual((await engine.status()).engines.map(row => row.available), [false, true])
  assert.deepEqual((await engine.catalog()).map(row => row.name), names)
  await assert.rejects(engine.warmup('paraformer'), { code: 'asr-setup' })
  await fs.mkdir(path.join(store.bootstrap, 'asr/models/punc'))
  await fs.writeFile(path.join(store.bootstrap, 'asr/models/punc/model.pt'), 'fixture')
  assert.equal(await engine.canWarmupLocally('paraformer'), true)
  config.asr.nano = { ...entry, python: '../other/python' }
  await save(config)
  assert.deepEqual((await engine.status()).engines.map(row => row.available), [true, false])
  assert.equal(await engine.canWarmupLocally('nano'), false)
})

test('managed ASR keeps the warmed process, reports progress and stops on release and cancellation', async () => {
  const children = []
  const workers = createAsrWorkers(() => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() { this.killed = true } })
    children.push(child)
    return child
  })
  const entry = { id: 'nano', root: tmpdir(), python: 'mock', device: 'cpu' }
  const warmup = workers.run(entry)
  children[0].stdout.write('{"ok":true,"device":"cpu"}\n')
  await warmup
  assert.equal(workers.device('nano'), 'cpu')
  await workers.run(entry)
  const messages = []
  const output = workers.run(entry, { audioPath: 'demo', onProgress: (...args) => messages.push(args) })
  assert.throws(() => workers.release('nano'), { code: 'asr-busy' })
  children[0].stdout.write('{"phase":"decode","progress":0.5}\n{"ok":true,"result":{"segments":[]}}\n')
  assert.deepEqual(await output, { segments: [] })
  assert.deepEqual(messages, [['decode', 0.5]])
  assert.equal(children.length, 1)
  workers.release('nano')
  assert.equal(children[0].killed, true)
  const control = new AbortController()
  const cancelled = workers.run(entry, { signal: control.signal })
  control.abort()
  await assert.rejects(cancelled, { name: 'AbortError' })
  assert.equal(children[1].killed, true)
  const low = workers.run({ ...entry, device: 'cuda', cudaReserveMiB: 1024 })
  children[2].stdout.write('{"error":"memory"}\n')
  await assert.rejects(low, { code: 'asr-memory' })
  assert.equal(children[2].killed, true)
  workers.dispose()
})
