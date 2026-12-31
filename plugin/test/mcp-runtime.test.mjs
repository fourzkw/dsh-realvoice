import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import http from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { runtimeFor } from '../host/local-runtime.js'
import { pcmToWav } from '../host/speech.js'
import { client, runWorker, workerEnv } from '../mcp/runtime.js'
import { resolveHome } from '../mcp/home.js'

const audio = ['ffmpeg', 'ffprobe'].every(bin => spawnSync(bin, ['-version'], { windowsHide: true }).status === 0)
async function library(t) {
  const home = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rv-ipc-')))
  const workers = []
  const start = async options => {
    const worker = await runWorker(home, 'test', options)
    if (worker) workers.push(worker)
    return worker
  }
  t.after(async () => {
    await Promise.all(workers.map(w => w.close()))
    await fs.rm(home, { recursive: true, force: true, maxRetries: 5 })
  })
  return { home, start, connect: (version = 'test') => client(home, version, path.join(home, 'do-not-spawn')) }
}

test('workers inherit only local runtime settings and do not reuse the private DSH directory', () => {
  const env = workerEnv('selected', { Path: 'bin', REALVOICE_HOME: 'wrong', NODE_OPTIONS: 'wrong',
    ELECTRON_RUN_AS_NODE: '1', CLIENT_CREDENTIAL: 'wrong', TEMP: 'tmp', CUDA_VISIBLE_DEVICES: '0' })
  assert.deepEqual(env, { Path: 'bin', TEMP: 'tmp', CUDA_VISIBLE_DEVICES: '0', REALVOICE_HOME: 'selected' })
  assert.throws(() => resolveHome(path.join(homedir(), '.dsh', 'audio-workbench')), /private/)
})

test('custom DSH homes and their aliases are kept separate from the shared library', async t => {
  const { home } = await library(t)
  const previous = process.env.DSH_HOME
  t.after(() => { if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous })
  process.env.DSH_HOME = home
  const dir = path.join(home, 'audio-workbench')
  const alias = path.join(home, 'alias')
  assert.throws(() => resolveHome(dir), /private/)
  await fs.mkdir(dir)
  await fs.symlink(dir, alias, process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => resolveHome(alias), /private/)
  assert.throws(() => resolveHome(home, home), /private/)
  assert.equal(resolveHome(path.join(home, 'shared'), alias), path.join(home, 'shared'))
})

test('concurrent launch uses one local worker, negotiates versions and opens one Web origin', async t => {
  const { start, connect } = await library(t)
  const contenders = await Promise.all([start(), start()])
  assert.equal(contenders.filter(Boolean).length, 1)
  const [first, second] = [connect(), connect()]
  const both = await Promise.all([first('realvoice_open_workbench', {}), second('realvoice_open_workbench', { page: 'models' })])
  const [a, b] = both.map(link => { assert.equal(link.error, undefined); return new URL(link.url) })
  assert.equal(a.origin, b.origin)
  assert.ok(a.hash !== b.hash)
  assert.equal((await connect('old')('realvoice_status', {})).error.code, 'version')
  assert.equal((await first('realvoice_status', {}, AbortSignal.abort())).error.code, 'cancelled')
  const invalid = await second('realvoice_library', { sessionId: 'private' })
  assert.equal(invalid.error.code, 'invalid-arguments')
  const api = await first.native('asr')
  assert.ok((await api.json()).some(item => item.id === 'zipformer'))
  const wrong = await second.native('not-supported')
  assert.equal(wrong.status, 404)
})

test('DSH streams an attachment to the same worker as agents, and a new process sees committed data', { skip: !audio }, async t => {
  const { start, connect } = await library(t)
  const worker = await start()
  const [harness, agent] = [connect(), connect()]
  const wav = pcmToWav(Int16Array.from({ length: 20000 }, (_, i) => Math.sin(i / 11) * 3100))
  const upload = await harness.native('import?name=fixture.wav', Readable.from([wav.subarray(0, 34), wav.subarray(34)]))
  assert.equal(upload.status, 200)
  const { id } = await upload.json()
  assert.equal((await agent('realvoice_library', {})).items[0].id, id)
  const review = await agent('realvoice_import', { assetId: id })
  assert.ok(review.recordingId)
  await worker.close()
  await start()
  const rows = await connect()('realvoice_library', { kind: 'recordings' })
  assert.equal(rows.items[0].id, review.recordingId)
  assert.equal(rows.items[0].studioAssetId, id)
})

test('the resident worker stops explicitly and rejects linked credential files', { timeout: 9000 }, async t => {
  const { home, start, connect } = await library(t)
  const call = connect()
  assert.deepEqual(await call.service('status'), { running: false })
  const worker = await start()
  const status = await call.service('status')
  assert.ok(status.running && !status.busy)
  assert.match(status.workbench, /^http:\/\/127\.0\.0\.1:\d+\/$/)
  assert.deepEqual(await call.service('stop'), { running: false })
  await worker.closed
  assert.deepEqual(await call.service('status'), { running: false })
  const key = path.join(home, '.ipc')
  await fs.link(key, path.join(home, 'linked'))
  await assert.rejects(start(), /IPC/)
})

test('shared libraries can opt into user TTS without cloning settings, hiding revocation or inheriting other sections', async t => {
  const { home: user } = await library(t)
  const store = { bootstrap: path.join(user, 'shared'), useGlobalModels: false }
  const dir = path.join(user, '.realvoice')
  const root = path.join(user, 'models')
  // This profile deliberately differs from the process that started the worker.
  assert.notEqual(path.relative(homedir(), user), '')
  const userTts = { file: path.join(dir, 'runtime.json'), voices: ['known'] }
  await Promise.all([dir, store.bootstrap].map(folder => fs.mkdir(folder, { recursive: true })))
  const write = (folder, file, data) => fs.writeFile(path.join(folder, file), JSON.stringify({ version: 1, root, ...data }))
  const prefs = data => write(dir, 'runtime.json', data)
  const link = data => write(store.bootstrap, 'realvoice.json', data)
  const tts = { voices: [{ id: 'known', authorized: true }] }
  await prefs({ tts, asr: { nano: {} } })
  assert.equal(await runtimeFor(store), null)
  await link({})
  assert.equal((await runtimeFor(store)).config.tts, undefined)
  for (const invalid of [{ voices: ['known'] }, { ...userTts, file: '.realvoice/runtime.json' },
    { ...userTts, file: path.join(dir, 'other.json') }, { ...userTts, voices: true }]) {
    await link({ userTts: invalid })
    assert.equal((await runtimeFor(store)).config.tts, undefined)
  }
  await link({ userTts })
  const config = (await runtimeFor(store)).config
  assert.deepEqual(config.tts, tts)
  assert.equal(config.asr, undefined)
  await prefs({ tts: { voices: [...tts.voices, { id: 'future', authorized: true }] } })
  assert.deepEqual((await runtimeFor(store)).config.tts, tts)
  await prefs({ tts: { voices: [{ id: 'known', authorized: false }, { id: 'future', authorized: true }] } })
  assert.deepEqual((await runtimeFor(store)).config.tts.voices, [])
  await link({ userTts: { ...userTts, voices: [] } })
  await prefs({ tts })
  assert.deepEqual((await runtimeFor(store)).config.tts.voices, [])
  await link({ userTts })
  await prefs({ tts: { voices: [] } })
  assert.deepEqual((await runtimeFor(store)).config.tts.voices, [])
  await prefs({ tts, root: path.join(user, 'different') })
  assert.equal((await runtimeFor(store)).config.tts, undefined)
  await prefs({ tts })
  await link({ userTts, tts: null })
  assert.equal((await runtimeFor(store)).config.tts, null)
})

test('a web transfer blocks shutdown but a connected, idle page can reconnect to a replacement worker', async t => {
  const { start, connect } = await library(t)
  const service = connect()
  const worker = await start()
  const { origin, hash } = new URL((await service('realvoice_open_workbench', {})).url)
  const grant = await fetch(origin + '/session', { method: 'POST', headers: { origin, 'x-realvoice-ticket': hash.slice(1) } })
  const { access, resume } = await grant.json()
  const pending = http.request(origin + '/api/audio-workbench/voice/models', {
    method: 'POST', headers: { origin, authorization: 'Bearer ' + access, 'content-type': 'application/json' },
  })
  const done = new Promise((resolve, reject) => {
    pending.on('response', res => { res.resume(); resolve(res.statusCode) })
    pending.on('error', reject)
  })
  pending.write('{')
  let state
  for (let i = 0; i < 50; i++) {
    state = await service.service('status')
    if (state.busy) break
    await delay(10)
  }
  const stopped = await service.service('stop')
  pending.end('}')
  assert.equal(await done, 400)
  assert.equal(state.busy, true)
  assert.equal(stopped.error.code, 'busy')
  assert.deepEqual(await service.service('stop'), { running: false })
  await worker.closed
  await start()
  assert.equal((await service.service('status')).workbench, origin + '/')
  const reconnect = await fetch(origin + '/resume', { method: 'POST', headers: { origin, 'x-realvoice-resume': resume } })
  assert.equal(reconnect.status, 200)
  assert.equal((await reconnect.json()).access, access)
})

test('connected pre-upgrade clients can reopen the panel without gaining version-mismatched write access', async t => {
  const { start, connect } = await library(t)
  await start()
  const current = connect()
  const { workbench } = await current.service('status')
  for (const version of ['0.31.0-dev.5', '0.32.0-dev.0', '0.32.0-dev.1', '0.32.0-dev.2', '0.32.0-dev.3', '0.32.0-dev.4', '0.32.0-dev.5']) {
    const old = connect(version)
    const link = await old('realvoice_open_workbench', { page: 'models' })
    assert.equal(new URL(link.url).origin + '/', workbench)
    assert.equal((await old('realvoice_status', {})).version, 'test')
    assert.equal((await old('realvoice_open_workbench', { page: 'invalid' })).error.code, 'invalid-arguments')
    for (const [name, args] of [['realvoice_model_retention', { model: 'piper', idleMinutes: 0 }],
      ['realvoice_import', { name: 'fixture.wav' }], ['realvoice_task', { id: 'test', cancel: true }]]) {
      assert.equal((await old(name, args)).error.code, 'version')
    }
    assert.equal((await old.native('speak', '{}')).status, 409)
  }
  assert.equal((await connect('unknown')('realvoice_open_workbench', {})).error.code, 'version')
})
