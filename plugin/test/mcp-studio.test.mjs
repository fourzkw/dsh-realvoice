import test from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { pcmToWav } from '../host/speech.js'
import { createStore } from '../host/storage.js'
import { createStudio } from '../host/studio-projects.js'
import { IMPORT_LIMITS } from '../host/recording-import.js'
import { exportFile } from '../mcp/files.js'
import { uid } from '../host/studio-assets.js'
import { engines } from '../host/studio-engines.js'
import { changeVoice, registerVoice } from '../host/studio-voices.js'
import { validate } from '../mcp/catalog.js'
import { createMcpStudio, studioTools } from '../mcp/studio.js'

test('MCP Studio accepts one asset or one saved project and no private host fields', () => {
  const [separate, cover] = studioTools.map(tool => tool.inputSchema)
  assert.deepEqual(cover.required, ['mode'])
  for (const { name } of studioTools) {
    const args = { projectId: uid(), revision: 2, ...(name.endsWith('_cover') ? { mode: 'full' } : {}) }
    validate(name, args)
    assert.throws(() => validate(name, { ...args, sourceId: uid() }), { code: 'invalid-arguments' })
    assert.throws(() => validate(name, { ...args, revision: 0 }), { code: 'invalid-arguments' })
    assert.throws(() => validate(name, {}), { code: 'invalid-arguments' })
  }
  assert.deepEqual(cover.properties.mode.enum, ['preview', 'full'])
  assert.equal(separate.properties.voiceId, undefined)
  for (const schema of [separate, cover]) {
    assert.equal(schema.additionalProperties, false)
    for (const key of ['path', 'authorized', 'sessionId', 'retryId']) assert.equal(schema.properties[key], undefined)
  }
})

const skip = ['ffmpeg', 'ffprobe'].some(cmd => childProcess.spawnSync(cmd, ['-version']).status !== 0)
test('MCP Studio streams local audio, separates, cancels, enforces grants and exports a mix', { skip }, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rv-mcp-studio-')))
  const store = createStore({ dataRoot: root })
  const service = createStudio({}, store, {}, IMPORT_LIMITS)
  const studio = createMcpStudio(store, service)
  const write = args => exportFile(root, args, null, studio, AbortSignal.timeout(6000))
  const output = async args => {
    const { name } = await write(args)
    return fs.readFile(path.join(root, 'workspace', name))
  }
  t.after(async () => {
    await service.dispose()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 4 })
  })
  const file = name => path.join(root, name)
  await fs.mkdir(file('infer'))
  for (const name of ['worker', 'infer/htdemucs.onnx', 'infer/cli.py', 'voice.pth']) await fs.writeFile(file(name), 'test')
  await fs.writeFile(file('realvoice.json'), JSON.stringify({ version: 1, root, speakers: null,
    acoustics: { python: 'worker', directory: 'infer' } }))
  await fs.writeFile(file('studio-engine.json'), JSON.stringify({ rvc: { python: file('worker'), directory: root,
    models: [{ id: 'test', model: file('voice.pth') }] } }))
  // Substitute only the Python workers. Exercise the real stream, FFmpeg, SQLite and permission checks.
  const spawn = childProcess.spawn
  const mock = t.mock.method(childProcess, 'spawn', (command, args, options) => {
    if (command !== file('worker')) return spawn(command, args, options)
    const paths = args.includes('--input') ? [args[args.indexOf('--input') + 1], args[args.indexOf('--output') + 1]] : args.slice(7, 10)
    return spawn(process.execPath, ['-e',
      'for (const dest of process.argv.slice(2)) require("node:fs").copyFileSync(process.argv[1], dest)', ...paths], options)
  })
  syncBuiltinESMExports()
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports() })
  const wait = async id => {
    for (let i = 0; i < 200; i++) {
      const job = await studio.task(id, false)
      if (job.status !== 'running') return job
      await delay(50)
    }
    assert.fail('Studio task timed out')
  }
  const wav = pcmToWav(Int16Array.from({ length: 16000 }, (_, i) => Math.sin(i / 9) * 3000))
  const asset = await studio.importAudio({ name: 'sample.wav', body: Readable.from([wav.subarray(0, 30), wav.subarray(30)]) })
  assert.deepEqual(await fs.readFile((await studio.audio(asset.id)).file), wav)
  const separate = { mode: 'separate', sourceId: asset.id, requestId: uid() }
  const aborted = await studio.start({ ...separate, requestId: uid() })
  await studio.task(aborted.id, true)
  assert.equal((await wait(aborted.id)).status, 'cancelled')
  const job = await studio.start(separate)
  assert.equal((await studio.start(separate)).id, job.id)
  const split = await wait(job.id)
  assert.equal(split.status, 'done', split.error)
  assert.ok(split.outputs.original && split.outputs.instrumental)
  assert.equal(split.fingerprint, undefined)
  const saved = { projectId: split.projectId, revision: split.revision, mode: 'separate' }
  await assert.rejects(studio.start({ ...saved, separator: 'htdemucs' }), { code: 'studio-project' })
  await assert.rejects(studio.start({ ...saved, mode: 'full' }), { code: 'studio-version' })
  await assert.rejects(studio.start({ ...saved, revision: split.revision + 1 }), { code: 'studio-conflict' })
  const repeated = await wait((await studio.start(saved)).id)
  assert.equal(repeated.status, 'done')
  assert.equal(repeated.projectId, split.projectId)
  assert.equal(repeated.revision, split.revision)
  const packed = await output({ taskId: split.id })
  assert.equal(packed.readUInt32LE(0), 0x04034b50)
  assert.equal(packed.readUInt32LE(packed.length - 22), 0x06054b50)
  assert.ok(packed.readUInt16LE(packed.length - 12) >= 2)
  const dry = await studio.start({ mode: 'separate', sourceId: split.outputs.original, input: 'vocal', dereverb: true })
  assert.match((await wait(dry.id)).error, /去混响/)

  const scope = { voiceRoot: file('studio'), verify: async () => {} }
  const catalog = await engines(store)
  const { id, profileId } = await registerVoice(scope, { engine: 'rvc', modelId: 'test', name: 'fixture' }, catalog)
  const cover = { mode: 'preview', sourceId: asset.id, voiceId: id }
  assert.equal((await studio.voices())[0].id, id)
  await assert.rejects(studio.start({ ...cover, voiceId: '' }), { code: 'studio-version' })
  const direct = await wait((await studio.start({ ...cover, voiceId: profileId, mode: 'full' })).id)
  assert.equal(direct.status, 'done', direct.error)
  assert.ok(direct.outputs.mix && direct.outputs.vocal)
  const web = { dataRoot: root, sessionId: '' }
  const trial = await service.start(web, { draft: { sourceId: asset.id, voiceId: id, input: 'song', expectedRevision: 0 },
    mode: 'preview', requestId: uid() }, undefined, true)
  const visible = await wait(trial.id)
  assert.equal(visible.status, 'done', visible.error)
  assert.ok(visible.outputs.vocal && visible.outputs.mix)
  const fromWeb = { mode: 'preview', projectId: trial.project.id, revision: trial.project.revision }
  await assert.rejects(studio.start({ ...fromWeb, pitch: 0 }), { code: 'studio-project' })
  const { outputs } = await service.task(web, trial.id, false)
  assert.ok(outputs.mix && outputs.vocal)
  await changeVoice(scope, { id, action: 'disable' }, catalog, undefined, () => {})
  assert.deepEqual(await studio.voices(), [])
  await assert.rejects(studio.start(cover), { code: 'studio-disabled' })
  await assert.rejects(studio.start({ ...cover, voiceId: profileId }), { code: 'studio-version' })
  await assert.rejects(studio.start(fromWeb), { code: 'studio-disabled' })
  await assert.rejects(studio.audio(outputs.mix), { code: 'studio-disabled' })
  await assert.rejects(write({ taskId: trial.id }), { code: 'studio-disabled' })
  await assert.rejects(write({ assetId: outputs.mix, format: 'mp3' }), { code: 'studio-disabled' })
  await changeVoice(scope, { id, action: 'enable' }, catalog)
  assert.equal((await studio.voices())[0].id, id)
  assert.equal((await studio.voices())[0].preferred, true)
  const byProfile = { ...cover, voiceId: profileId, requestId: uid() }
  const automatic = await wait((await studio.start(byProfile)).id)
  assert.equal(automatic.status, 'done')
  assert.equal((await service.task(web, automatic.id, false)).project.voiceId, id)
  const rendered = await wait((await studio.start(fromWeb)).id)
  assert.equal(rendered.status, 'done', rendered.error)
  assert.ok(rendered.outputs.mix)
  assert.equal(rendered.projectId, fromWeb.projectId)
  assert.equal(rendered.revision, fromWeb.revision)
  const preview = await wait((await studio.start(cover)).id)
  assert.equal(preview.status, 'done', preview.error)
  assert.equal((await studio.audio(preview.outputs.mix)).mime, 'audio/wav')
  const mp3 = await output({ assetId: preview.outputs.mix, format: 'mp3' })
  assert.ok(mp3.byteLength > 1000)
  await assert.rejects(write({ assetId: asset.id, format: 'mp3' }), { code: 'studio-format' })
  await changeVoice(scope, { id, action: 'revoke' }, catalog, undefined, () => {})
  assert.equal((await studio.start(byProfile)).id, automatic.id)
  await assert.rejects(studio.start({ ...byProfile, requestId: uid() }), { code: 'studio-version' })
  await assert.rejects(studio.start(fromWeb))
  await assert.rejects(studio.audio(preview.outputs.mix), { code: 'studio-disabled' })
  assert.equal((await studio.task(preview.id)).outputs.mix, undefined)
  await assert.rejects(write({ assetId: preview.outputs.mix, format: 'mp3' }), { code: 'studio-disabled' })
  await assert.rejects(write({ taskId: preview.id }), { code: 'studio-disabled' })
})
