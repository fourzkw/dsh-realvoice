import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTurboEngine } from '../host/v5turbo.js'
import { pcmToWav } from '../host/speech.js'

test('V5 preflight requires all model resources and validates presets without starting Python', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'realvoice-model-'))
  const store = { bootstrap: root }
  const engine = createTurboEngine({ store, start: () => assert.fail('must not spawn') })
  t.after(async () => { engine.dispose(); await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }) })
  const write = async (name, bytes = 'fixture') => {
    const file = join(root, name)
    await fs.mkdir(join(file, '..'), { recursive: true })
    await fs.writeFile(file, bytes)
  }
  const audio = pcmToWav(new Int16Array(16000 * 4).fill(30))
  const preset = { id: 'sample', name: '示例', file: 'sample.wav', language: 'zh', prompt: '你好',
    sha256: createHash('sha256').update(audio).digest('hex'), authorized: true }
  const tts = { python: 'python', source: 'src', device: 'cpu', playback: 'semantic', voices: [
    { ...preset, authorized: false, id: 'no-consent' }, { ...preset, id: 'bad', sha256: '0'.repeat(64) },
    { ...preset, id: 'outside', file: '../sample.wav' }, preset, preset,
  ] }
  const save = () => write('realvoice.json', JSON.stringify({ version: 1, root, tts }))
  await save()
  await write('python')
  await write('sample.wav', audio)
  await write('src/tools/portable_runtime.py')
  await write('src/GPT_SoVITS/TTS_infer_pack/TTS.py')
  const models = 'src/GPT_SoVITS/pretrained_models/'
  for (const name of ['chinese-hubert-base/config.json', 'chinese-hubert-base/pytorch_model.bin',
    'chinese-hubert-base/preprocessor_config.json', 'chinese-roberta-wwm-ext-large/config.json',
    'chinese-roberta-wwm-ext-large/pytorch_model.bin', 'gsv-v5-pretrained/vocoder.pth',
    'gsv-v5-pretrained/s2Gv5turbo.pth', 's1v3.ckpt']) await write(models + name)
  assert.equal((await engine.status()).configured, false)
  await write('src/GPT_SoVITS/TTS_infer_pack/streaming.py')
  assert.equal((await engine.status()).configured, false)
  await write(models + 'chinese-roberta-wwm-ext-large/tokenizer.json')
  const status = await engine.status()
  assert.equal(status.available, true)
  assert.deepEqual(status.voices.map(v => v.id), ['sample'])
  assert.equal(status.remote, false)
  assert.equal(JSON.stringify(status).includes(preset.sha256), false)
  assert.equal(JSON.stringify(status).includes(preset.prompt), false)
  await write('sample.wav', pcmToWav(new Int16Array(64000)))
  assert.equal((await engine.status()).available, false)
  await write('sample.wav', audio)
  await fs.unlink(join(root, 'src/GPT_SoVITS/TTS_infer_pack/streaming.py'))
  assert.equal((await engine.status()).configured, false)
  tts.playback = 'sentence'
  await save()
  assert.equal((await engine.status()).configured, true)
  tts.python = '../python'
  await save()
  assert.equal((await engine.status()).configured, false)
  await write('realvoice.json', '{}')
  assert.equal((await engine.status()).configured, false)
})
