import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createModelRegistry } from '../host/model-registry.js'
import { modelControls } from '../host/model-resources.js'
import { modelOutputs } from '../host/local-runtime.js'
import { createManagedModels } from '../host/managed-models.js'
import { discoverModels, resolveModel } from '../host/model-files.js'
import { createModelResources, recommendModels } from '../host/model-resources.js'
import { createLocalAudio } from '../host/local-audio.js'
import { listenToClip } from '../host/audio-understanding.js'
import { defaultProfile } from '../host/voice-profile.js'
import { pcmToWav } from '../host/speech.js'
import { createTtsService } from '../host/tts.js'
import { createAsrEngine } from '../host/asr-engine.js'

const wav = pcmToWav(Int16Array.from({ length: 32000 }, (_, i) => Math.sin(i * 0.1) * 5000))
const ample = { physicalMiB: 18000, commitMiB: 16000, reserveMiB: 1024 }
async function fixture(t, { memory = ample, free = 9000, references } = {}) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rv-models-'))
  const store = { bootstrap: root }
  const put = async name => {
    const file = path.join(root, name)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, 'fixture')
  }
  const asr = { python: 'bin/python', directory: 'asr' }
  const models = { zipformer: asr, 'qwen3-asr': { ...asr, directory: 'qwen' },
    piper: { ...asr, directory: 'tts', name: '测试' },
    indextts: { ...asr, source: 'index', directory: 'index/checkpoints' } }
  const files = ['bin/python', 'asr/model.int8.onnx', 'asr/tokens.txt', 'tts/tokens.txt', 'tts/model.onnx', 'tts/lexicon.txt',
    ...['conv_frontend.onnx', 'encoder.int8.onnx', 'decoder.int8.onnx', 'tokenizer/vocab.json', 'tokenizer/merges.txt',
      'tokenizer/tokenizer_config.json'].map(f => 'qwen/' + f), 'index/indextts/infer_v2_5.py',
    ...['config.yaml', 'gpt.pth', 's2mel.pth', 'codec.pth', 'wav2vec2bert_stats.pt', 'feat1.pt', 'feat2.pt',
      'hf_cache/campplus_cn_common.bin', 'hf_cache/w2v-bert-2.0/config.json', 'hf_cache/w2v-bert-2.0/preprocessor_config.json',
      'hf_cache/w2v-bert-2.0/model.safetensors', 'hf_cache/bigvgan/config.json', 'hf_cache/bigvgan/bigvgan_generator.pt']
      .map(f => 'index/checkpoints/' + f)]
  for (const id of ['lfm3', 'midasheng']) {
    models[id] = { server: id + '/server', model: id + '/text.gguf', projector: id + '/audio.gguf' }
    files.push(...Object.values(models[id]))
  }
  await Promise.all(files.map(put))
  const save = () => fs.writeFile(path.join(root, 'models-v1.json'), JSON.stringify({ version: 1, root, models }))
  await save()
  const children = [], requests = []
  function start(command, args, options) {
    assert.equal(options.shell, false)
    assert.equal(options.env.HF_HUB_OFFLINE, '1')
    assert.equal(options.env.HF_TOKEN, undefined)
    assert.equal(command, path.join(root, 'bin/python'))
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(),
      id: args.at(-2), kill() { this.killed = true } })
    children.push(child)
    child.stdin.on('data', async chunk => {
      const frame = JSON.parse(chunk)
      requests.push(frame)
      if (child.hold) return
      if (frame.op === 'synthesize') await fs.writeFile(frame.output, wav)
      child.stdout.write(JSON.stringify({ ok: true, device: args.at(-1), result: { text: '样例' } }) + '\n')
    })
    return child
  }
  store.resources = createModelResources(store, async () => memory)
  store.managed = createManagedModels(store, references, start, async () => free)
  t.after(async () => {
    store.managed.dispose()
    store.resources.dispose()
    await fs.rm(root, { recursive: true, force: true })
  })
  return { store, children, requests, models, save, root }
}

test('extension inventory exposes six models without starting inference or revealing paths', async t => {
  const { store, children, models, save, root } = await fixture(t)
  const rows = await discoverModels(store)
  assert.equal(rows.length, 6)
  assert.ok(rows.every(row => row.available && row.phase === 'cold' && row.managed))
  assert.equal(JSON.stringify(rows).includes(root.replaceAll('\\', '\\\\')), false)
  assert.doesNotMatch(JSON.stringify(rows), /python|\.onnx|\.gguf|projector/)
  const best = (mem, free, count) => recommendModels(rows, mem, free, count).choices.filter(r => r.recommended).map(r => r.id)
  assert.deepEqual(best({ ...ample, commitMiB: 1600 }, null, 2), ['zipformer', 'piper'])
  assert.deepEqual(best(ample, 9000, 8), ['qwen3-asr', 'piper', 'lfm3'])
  assert.deepEqual(best({ level: 'unknown' }, 9000, 8), [])
  assert.deepEqual(best(ample, null, 2), ['zipformer', 'piper', 'midasheng'])
  assert.equal(recommendModels(rows, ample, 7000, 8).choices.find(r => r.id === 'indextts').fit, false)
  models.zipformer.python = '../outside'
  models.piper.model = '../outside.onnx'
  models['qwen3-asr'].variant = '1.7b'
  models.lfm3.projector = '/tmp/unsafe'
  await save()
  for (const id of ['zipformer', 'piper', 'lfm3']) assert.equal((await resolveModel(store, id)).available, false)
  assert.equal((await resolveModel(store, 'qwen3-asr')).budget, 'qwen3-large')
  await assert.rejects(store.managed.prepare('zipformer'), { code: 'model-unavailable' })
  assert.equal(children.length, 0)
})

test('additional sherpa models have independent worker identities and inherit framework budgets', async t => {
  const { store, models, save, children } = await fixture(t)
  store.registry = createModelRegistry(store)
  models['user-north'] = { ...models.zipformer, name: 'North', runtime: 'zipformer', kind: 'asr' }
  models['user-voice'] = { ...models.piper, name: 'Voice', runtime: 'piper', kind: 'tts' }
  await save()
  const signal = new AbortController().signal
  const idle = () => 'cold'
  const control = modelControls({ store, media: { localAudio: { phase: idle } }, asr: { phase: idle },
    tts: { turboState: () => ({ phase: 'cold' }) } })
  const status = await control('status')
  const custom = status.choices.find(row => row.id === 'user-north')
  assert.equal(custom.name, 'North')
  assert.equal(custom.requiredMiB, 1024 + 384)
  assert.equal(children.length, 0)
  assert.equal((await control('prepare', 'user-north', signal)).prepared, true)
  const recognize = await store.managed.recognizer('user-north', signal)
  assert.equal((await recognize.transcribe(wav)).text, '样例')
  assert.equal(children[0].id, 'zipformer')
  await control('prepare', 'zipformer', signal)
  await control('prepare', 'user-voice', signal)
  assert.equal(children[2].id, 'piper')
  assert.equal((await store.managed.synthesis('user-voice')).label, 'Voice')
  delete models['user-north']
  await save()
  assert.deepEqual((await control('release', 'user-north')).released, ['user-north'])
  assert.equal(store.managed.phase('zipformer'), 'ready')
  assert.equal(store.managed.phase('user-voice'), 'ready')
})

test('ASR first use, reuse, isolated release, config changes and cancellation share a startup queue', async t => {
  const { store, children, requests, models, save } = await fixture(t)
  const asr = createAsrEngine({ store })
  t.after(() => asr.dispose())
  const controller = new AbortController()
  const read = await asr.managedRecognizer('zipformer', controller.signal)
  assert.equal(children.length, 0)
  assert.equal((await read.transcribe(wav)).text, '样例')
  await read.transcribe(wav)
  assert.deepEqual(requests.map(f => f.op), ['prepare', 'recognize', 'recognize'])
  assert.equal(requests[1].wav, wav.toString('base64'))
  const qwen = await asr.managedRecognizer('qwen3-asr', controller.signal)
  assert.equal((await qwen.transcribe(wav)).text, '样例')
  store.managed.release('qwen3-asr')
  assert.equal(children[1].killed, true)
  assert.equal(store.managed.phase('zipformer'), 'ready')
  models.zipformer.threads = 4
  await save()
  await asr.warmup('zipformer')
  assert.equal(children[0].killed, true)
  assert.equal(requests.at(-1).config.threads, 4)
  children[2].hold = true
  const pending = (await asr.managedRecognizer('zipformer', controller.signal)).transcribe(wav)
  assert.throws(() => store.managed.release('zipformer'), { code: 'asr-busy' })
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(children[2].killed, true)
})

test('admission uses actual available memory and refuses unsafe CUDA initialization', async t => {
  const { store, children } = await fixture(t, { memory: { ...ample, physicalMiB: 1500 } })
  await store.managed.prepare('zipformer')
  await assert.rejects(store.managed.prepare('piper'), { code: 'system-memory', requiredMiB: 1536 })
  await assert.rejects(store.managed.prepare('qwen3-asr'), { code: 'system-memory', requiredMiB: 3584 })
  assert.deepEqual(children.map(c => c.id), ['zipformer'])
  const gpu = await fixture(t, { free: 7000 })
  await assert.rejects(gpu.store.managed.prepare('indextts'), { code: 'model-vram' })
  assert.equal(gpu.children.length, 0)
})

test('IndexTTS auditions a shared sample before its first grant, independent of Piper and V5', async t => {
  const voice = { id: 'shared', name: '样例', enabledEngines: ['v5turbo'], language: 'zh' }
  const references = { list: async () => [voice] }
  const { store, children, requests } = await fixture(t, { references })
  const index = () => store.managed.synthesis('indextts')
  assert.equal((await index()).available, false)
  assert.equal(children.length, 0)
  const response = await store.managed.preview({ text: '试听', speed: 1, signal: AbortSignal.timeout(4000) },
    { reference: 'sample.wav', language: voice.language })
  assert.deepEqual(response, wav)
  assert.equal(requests.at(-1).reference, 'sample.wav')
  assert.deepEqual((await index()).voices, [])
  voice.enabledEngines.push('indextts')
  assert.deepEqual((await index()).voices.map(row => row.id), [voice.id])
  assert.deepEqual((await store.managed.synthesis('piper')).voices.map(row => row.id), ['piper'])
  voice.enabledEngines.pop()
  assert.deepEqual((await index()).voices, [])
})

test('a live Piper response has realtime startup priority and returns transient WAV audio', async t => {
  const { store, requests } = await fixture(t)
  const cold = store.resources.cold
  const priorities = []
  store.resources.cold = (kind, signal, prepare, priority) => {
    priorities.push([kind, priority])
    return cold(kind, signal, prepare, priority)
  }
  const tts = createTtsService({ store })
  t.after(() => tts.dispose())
  const result = await tts.speak('session', { provider: 'piper', text: '对话测试。', speed: 1.25 }, AbortSignal.timeout(4000))
  assert.deepEqual(priorities, [['piper', 'realtime']])
  assert.equal(requests.at(-1).speed, 1.25)
  assert.deepEqual(result.audio, wav)
  assert.deepEqual(await tts.history(store.bootstrap, 'session'), [])
})

test('Piper and IndexTTS use separate voices, audio output and grants', async t => {
  let release = 0
  const references = {
    async list() {
      return [{ engine: 'indextts', id: 'index', language: 'zh', enabled: true, name: '样例' },
        { engine: 'indextts', id: 'off', enabled: false }, { engine: 'v5turbo', id: 'v5', enabled: true }]
    },
    async pinIndex(id, version) {
      assert.equal(id, 'index')
      assert.equal(id, version)
      return { voice: { reference: 'approved.wav', language: 'zh' }, release() { release++ } }
    },
  }
  const { store, children, requests, root } = await fixture(t, { references })
  const tts = createTtsService({ store, references })
  t.after(() => tts.dispose())
  const status = await tts.status(false, 'indextts')
  assert.deepEqual(status.voices.map(v => v.id), ['index'])
  assert.deepEqual((await tts.status(false, 'piper')).voices.map(v => v.id), ['piper'])
  assert.equal(children.length, 0)
  for (const id of ['piper', 'indextts']) {
    const engine = await store.managed.synthesis(id)
    const audio = await engine.synthesize({ voice: id === 'piper' ? 'piper' : 'index', voiceVersion: 'index',
      text: '测试', outputPath: path.join(root, id + '.wav'), speed: 1, signal: AbortSignal.timeout(4000) })
    assert.equal(audio.info.durationMs, 2000)
    assert.equal(requests.at(-1).reference, id === 'piper' ? undefined : 'approved.wav')
  }
  assert.equal(release, 1)
  assert.deepEqual(children.map(c => c.id), ['piper', 'indextts'])
})

test('GGUF services use matching projectors, provider-specific response formats and independent lifetimes', async t => {
  const { store, root } = await fixture(t)
  const signal = AbortSignal.timeout(5000)
  for (const id of ['midasheng', 'lfm3']) {
    const settings = { ...defaultProfile, understanding: id, gemmaVramMiB: 0 }
    const profile = { get: async () => settings }
    let starts = 0
    const launch = async (current, files) => {
      starts++
      assert.equal(files.server, path.join(root, id, 'server'))
      assert.equal(files.projector, path.join(root, id, 'audio.gguf'))
      assert.equal(current.plan.mode, 'cpu')
      return async (url, options) => {
        assert.equal(url, 'managed:' + id)
        const body = JSON.parse(options.body)
        assert.equal(body.messages[0].content[0].type, 'input_audio')
        if (id === 'lfm3') {
          assert.equal(body.response_format, undefined)
          return Response.json({ choices: [{ message: { content: '一段持续的音调。' } }] })
        }
        assert.equal(body.response_format.type, 'json_schema')
        return Response.json({ choices: [{ message: { content: JSON.stringify({ summary: '测试', observations: [], relisten: null }) } }] })
      }
    }
    const service = createLocalAudio(store, undefined, undefined, launch, id)
    t.after(() => service.dispose())
    assert.equal((await service.status(settings)).loaded, false)
    assert.equal(starts, 0)
    const clip = { startMs: 0, endMs: 2000, pcm: wav.subarray(44) }
    const describe = send => listenToClip(profile, settings, clip, {}, signal, send)
    for (let i = 0; i < 2; i++) assert.equal((await service.use(signal, describe, settings)).provider, id)
    assert.equal(starts, 1)
    assert.equal(service.release(), true)
    assert.equal(service.phase(), 'cold')
  }
})

test('model outputs stage in the cache, reject invalid files and never replace existing work', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rv-model-render-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const cache = path.join(root, 'cache', 'tmp')
  const a = path.join(root, 'a.wav'), b = path.join(root, 'b.wav')
  await fs.writeFile(b, 'keep')
  await assert.rejects(modelOutputs(root, [a, b], null, async (first, second) => {
    assert.equal(path.dirname(path.dirname(first)), cache)
    await fs.writeFile(first, wav)
    await fs.writeFile(second, wav)
  }), { code: 'EEXIST' })
  await assert.rejects(fs.stat(a), { code: 'ENOENT' })
  assert.equal(await fs.readFile(b, 'utf8'), 'keep')
  await assert.rejects(modelOutputs(root, [a], null, out => fs.writeFile(out, wav), 8), /Invalid model output/)
  await assert.rejects(modelOutputs(root, [a], null, out => fs.link(b, out)), /Invalid model output/)
  const stop = new AbortController()
  await assert.rejects(modelOutputs(root, [a], stop.signal, async out => {
    await fs.writeFile(out, wav)
    stop.abort()
  }), { name: 'AbortError' })
  await modelOutputs(root, [a, undefined], null, (out, other) => {
    assert.equal(other, undefined)
    return fs.writeFile(out, wav)
  })
  assert.deepEqual(await fs.readFile(a), wav)
  assert.deepEqual(await fs.readdir(cache), [])
})
