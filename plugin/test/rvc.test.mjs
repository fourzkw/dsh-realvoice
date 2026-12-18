import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

import { createRvcEngine } from '../host/rvc-engine.js'
import { createRvcService } from '../host/rvc.js'

const FAKE_BRIDGE = String.raw`
import { promises as fs } from 'node:fs'
import path from 'node:path'

let raw = ''
for await (const chunk of process.stdin) raw += chunk
const request = JSON.parse(raw.trim())

function wav(rate = 16000, seconds = 0.2) {
  const frames = Math.max(1, Math.round(rate * seconds))
  const buffer = Buffer.alloc(44 + frames * 2)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + frames * 2, 4)
  buffer.write('WAVE', 8, 'ascii')
  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(rate, 24)
  buffer.writeUInt32LE(rate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(frames * 2, 40)
  return buffer
}

if (request.action === 'probe') {
  process.stdout.write(JSON.stringify({
    ok: true,
    pythonVersion: '3.10',
    torchVersion: '2.0',
    cudaAvailable: false,
    deviceName: 'CPU',
    capabilities: { separate: true, dereverb: true, convert: true, train: true },
    assets: [],
    missing: [],
    models: [],
    indices: [],
    trainingProfiles: [
      { version: 'v2', sampleRate: '48k', ready: true, missing: [] },
    ],
  }) + '\n')
}

else if (request.action === 'separate') {
  const outputDir = request.outputDir
  const stem = path.basename(request.input, path.extname(request.input))
  const vocals = path.join(outputDir, stem + '_vocals.wav')
  const instrumental = path.join(outputDir, stem + '_instrumental.wav')
  await fs.mkdir(outputDir, { recursive: true })
  await fs.writeFile(vocals, wav())
  await fs.writeFile(instrumental, wav())
  process.stdout.write(JSON.stringify({
    ok: true,
    tracks: [
      { kind: 'vocals', path: vocals },
      { kind: 'instrumental', path: instrumental },
    ],
  }) + '\n')
}

else if (request.action === 'cover') {
  const outputDir = request.outputDir
  await fs.mkdir(outputDir, { recursive: true })
  const vocal = path.join(outputDir, 'vocal.wav')
  const mix = path.join(outputDir, 'cover.wav')
  await fs.writeFile(vocal, wav())
  const mixPath = request.instrumental ? mix : ''
  if (mixPath) await fs.writeFile(mix, wav())
  process.stdout.write(JSON.stringify({ ok: true, vocalPath: vocal, mixPath }) + '\n')
}

else if (request.action === 'train') {
  const model = path.join(request.sampleDir, '..', 'fake-model.pth')
  const index = path.join(request.sampleDir, '..', 'fake-model.index')
  await fs.writeFile(model, 'model')
  await fs.writeFile(index, 'index')
  process.stdout.write(JSON.stringify({
    ok: true,
    modelPath: path.resolve(model),
    indexPath: path.resolve(index),
    clipCount: 3,
    epochs: request.epochs,
    metadata: { sampleRate: 48000, version: 'v2', f0: true, speakerCount: 1 },
  }) + '\n')
}

else {
  process.stdout.write(JSON.stringify({ ok: false, message: 'unknown action ' + String(request.action) }) + '\n')
}
`

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aw-rvc-'))
  const rvcRoot = path.join(root, 'rvc')
  const bridge = path.join(root, 'fake-bridge.mjs')
  const dataRoot = path.join(root, 'data')
  await fs.mkdir(rvcRoot, { recursive: true })
  await fs.writeFile(bridge, FAKE_BRIDGE, 'utf8')
  const config = {
    rvc: {
      rvcRoot,
      python: `"${process.execPath}"`,
      bridge,
      device: 'cpu',
    },
  }
  return { root, rvcRoot, bridge, dataRoot, config }
}

async function importedMedia(rvc, dataRoot, sessionId, title = 'song.wav') {
  const bytes = Buffer.alloc(44 + 3200)
  bytes.write('RIFF', 0, 'ascii')
  bytes.writeUInt32LE(36 + 3200, 4)
  bytes.write('WAVE', 8, 'ascii')
  bytes.write('fmt ', 12, 'ascii')
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(16000, 24)
  bytes.writeUInt32LE(32000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36, 'ascii')
  bytes.writeUInt32LE(3200, 40)
  return rvc.importMedia({
    dataRoot,
    sessionId,
    body: Readable.from([bytes]),
    filename: title,
    title,
  })
}

async function waitTask(rvc, dataRoot, id) {
  const until = Date.now() + 5000
  while (Date.now() < until) {
    const task = (await rvc.tasks(dataRoot, 'session-rvc')).find((item) => item.id === id)
    if (task && ['done', 'failed', 'cancelled', 'interrupted'].includes(task.status)) return task
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  throw new Error('RVC task did not finish')
}

test('RVC model directory is independent from rvc-engine.json and migrates safely', async () => {
  const { root, dataRoot, config } = await setup()
  const engine = createRvcEngine({ store: { bootstrap: dataRoot }, config })
  await assert.rejects(
    () => engine.saveModelDir({ modelDir: 'relative-models' }),
    (error) => error.code === 'rvc-invalid-config',
  )
  assert.equal(await fs.stat(path.join(dataRoot, 'rvc-model-dir.json')).catch(() => null), null)

  const before = await engine.status(true)
  assert.equal(before.available, true)
  assert.equal(before.modelDir, path.join(dataRoot, 'rvc-models'))
  assert.equal(await fs.stat(path.join(dataRoot, 'rvc-engine.json')).catch(() => null), null)

  const custom = path.join(root, 'custom-models')
  await fs.writeFile(path.join(dataRoot, 'rvc-models', 'a.pth'), 'a')
  await fs.mkdir(custom, { recursive: true })
  await fs.writeFile(path.join(custom, 'a.pth'), 'existing')
  const migrated = await engine.saveModelDir({ modelDir: custom, migrate: true })
  assert.equal(migrated.modelDir, custom)
  assert.equal(migrated.migration.complete, false)
  assert.deepEqual(migrated.migration.skipped, ['a.pth'])
  assert.equal(await fs.readFile(path.join(custom, 'a.pth'), 'utf8'), 'existing')
  assert.equal(await fs.readFile(path.join(dataRoot, 'rvc-models', 'a.pth'), 'utf8'), 'a')
  const modelDirConfig = JSON.parse(await fs.readFile(path.join(dataRoot, 'rvc-model-dir.json'), 'utf8'))
  assert.equal(modelDirConfig.modelDir, custom)
  assert.equal(modelDirConfig.previousModelDir, path.join(dataRoot, 'rvc-models'))

  await fs.rm(path.join(custom, 'a.pth'))
  const retried = await engine.saveModelDir({ modelDir: custom, migrate: true })
  assert.equal(retried.migration.complete, true)
  assert.equal(await fs.readFile(path.join(custom, 'a.pth'), 'utf8'), 'a')
  assert.equal(await fs.stat(path.join(dataRoot, 'rvc-models')).catch(() => null), null)
  assert.equal(retried.previousModelDir, '')

  await fs.rm(root, { recursive: true, force: true })
})

test('RVC separation, cover and training create task outputs and a singing-vc version', async () => {
  const { root, dataRoot, config } = await setup()
  const rvc = createRvcService({ store: { bootstrap: dataRoot }, config })
  const sessionId = 'session-rvc'
  const source = await importedMedia(rvc, dataRoot, sessionId)

  const separate = await rvc.startSeparate({ dataRoot, sessionId, inputId: source.id, kind: 'separate' })
  const separateDone = await waitTask(rvc, dataRoot, separate.id)
  assert.equal(separateDone.status, 'done', separateDone.error)
  assert.deepEqual(separateDone.outputs.map((item) => item.kind).sort(), ['instrumental', 'vocals'])

  const modelDir = path.join(dataRoot, 'rvc-models')
  await fs.mkdir(modelDir, { recursive: true })
  await fs.writeFile(path.join(modelDir, 'voice.pth'), 'model')
  await fs.writeFile(path.join(dataRoot, 'voices.json'), JSON.stringify({
    schemaVersion: 2,
    voices: [{
      id: 'voice-one',
      name: '测试歌声',
      language: 'zh',
      currentVersions: { 'singing-vc': 'voice-one-v1' },
      versions: [{
        id: 'voice-one-v1',
        label: '测试歌声 v1',
        status: 'ready',
        engine: 'rvc',
        capabilities: ['singing-vc'],
        modelPath: path.join(modelDir, 'voice.pth'),
      }],
    }],
  }))

  const cover = await rvc.startCover({
    dataRoot,
    sessionId,
    inputId: source.id,
    voiceId: 'voice-one',
    pitch: 0,
  })
  const coverDone = await waitTask(rvc, dataRoot, cover.id)
  assert.equal(coverDone.status, 'done', coverDone.error)
  assert.deepEqual(coverDone.outputs.map((item) => item.kind).sort(), ['vocal'])

  const taskCount = (await rvc.tasks(dataRoot, sessionId)).length
  await assert.rejects(
    () => rvc.startCover({
      dataRoot,
      sessionId,
      inputId: source.id,
      voiceId: 'voice-one',
      versionId: 'missing-version',
    }),
    (error) => error.code === 'rvc-bad-version',
  )
  assert.equal((await rvc.tasks(dataRoot, sessionId)).length, taskCount)
  await assert.rejects(
    () => rvc.startTrain({
      dataRoot,
      sessionId,
      sampleIds: [source.id],
      voiceName: '错误参数',
      version: 'v2',
      sampleRate: '40k',
    }),
    (error) => error.code === 'rvc-bad-training',
  )
  assert.equal((await rvc.tasks(dataRoot, sessionId)).length, taskCount)

  const training = await rvc.startTrain({
    dataRoot,
    sessionId,
    sampleIds: [source.id],
    voiceName: '训练歌声',
    version: 'v2',
    sampleRate: '48k',
    epochs: 100,
  })
  const trainingDone = await waitTask(rvc, dataRoot, training.id)
  assert.equal(trainingDone.status, 'done', trainingDone.error)
  assert.equal(trainingDone.training.clipCount, 3)
  const library = JSON.parse(await fs.readFile(path.join(dataRoot, 'voices.json'), 'utf8'))
  const trained = library.voices.find((voice) => voice.id === trainingDone.training.voiceId)
  assert.ok(trained)
  assert.equal(trained.versions[0].capabilities.includes('singing-vc'), true)
  assert.equal(trained.versions[0].capabilities.includes('tts'), false)

  await fs.rm(root, { recursive: true, force: true })
})
