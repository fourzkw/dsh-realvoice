import test from 'node:test'
import childProcess, { spawnSync } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { registerTestWorkbench } from './host-fixture.mjs'
import { transaction, parse } from '../host/studio-assets.js'
import { afirNormalization, mix } from '../host/studio-audio.js'
import { complement, followVoice, requireSignal, silenceRests } from '../host/studio-vocal.js'
import { saveTtsHistory } from '../host/storage.js'
import { changeVoice, pinVoice, registerVoice } from '../host/studio-voices.js'

const needsMedia = { skip: ['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0) }
const python = process.platform === 'win32'
  ? spawnSync('py', ['-3', '-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout?.trim()
  : spawnSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout?.trim()
const signal = new AbortController().signal

function stereo(seconds = 1, rate = 48000) {
  const n = Math.round(rate * seconds)
  const buf = Buffer.alloc(44 + 4 * n)
  buf.write('RIFF'); buf.writeUInt32LE(buf.length - 8, 4); buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22)
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 4, 28); buf.writeUInt16LE(4, 32)
  buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(4 * n, 40)
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.round(Math.sin(i / 11) * 5000), 44 + 4 * i)
    buf.writeInt16LE(Math.round(Math.cos(i / 7) * 3000), 46 + 4 * i)
  }
  return buf
}

async function setup(t, memory) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rv-studio-'))
  const tools = new Map(), routes = new Map(), dispose = []
  const content = stereo()
  const ref = { name: 'test.wav', attachmentId: 'fixture', bytes: content.length }
  const sessions = new Map([['one', { snapshotEvents: () => [{ type: 'user/message', data: { content: [{ type: 'file', attachment: ref }] } }] }],
    ['two', { snapshotEvents: () => [] }]])
  const services = { sessions, tools: { register(tool) { tools.set(tool.name, tool) } },
    attachments: { async *readFileStream(item) { assert.equal(item, ref); yield content } } }
  registerTestWorkbench({
    get(key) { return services[key] },
    inject(_, fn) { fn() }, effect(fn) { dispose.push(fn()) },
    connection: { fetch: { register(spec) { routes.set(spec.path, spec.fetch); return () => {} } } },
  }, { dataRoot: root }, memory)
  t.after(async () => {
    for (const fn of dispose.reverse()) await fn?.()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  for (let n = 0; n < 100 && !tools.has('audio_workbench_cover'); n++) await delay(25)
  const invoke = async (name, data, session = 'one', params = {}, headers = {}) => {
    const url = new URL('http://localhost/api/audio-workbench/studio/' + name)
    if (session) url.searchParams.set('sessionId', session)
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
    return routes.get(url.pathname)(new Request(url, { method: data ? 'POST' : 'GET', headers,
      body: data ? Buffer.isBuffer(data) ? data : JSON.stringify(data) : undefined }))
  }
  const json = async (...args) => {
    const res = await invoke(...args)
    const result = await res.json()
    assert.ok(res.ok, JSON.stringify(result))
    return result
  }
  const upload = (buf = content, session) => json('upload', buf, session, { name: 'D:\\private\\test.wav' })
  const save = (a, extra = {}) => json('save', { sourceId: a.id, input: 'vocal', expectedRevision: 0, ...extra })
  const request = (p, mode = 'preview') => ({ projectId: p.id, revision: p.revision, requestId: randomUUID(), mode })
  const wait = async id => {
    for (let n = 0; n < 250; n++) {
      const job = (await json('state')).jobs.find(j => j.id === id)
      if (job?.status !== 'running') return job
      await delay(70)
    }
    assert.fail('Studio render timed out')
  }
  const tool = (name, args, sessionId = 'one') => tools.get('audio_workbench_' + name)
    .execute(args, { agent: { session: { id: sessionId } }, signal }).then(r => JSON.parse(r.details))
  return { root, invoke, json, upload, save, request, wait, tool, sessions }
}

test('native 48 kHz residual preserves full-scale samples on both sides of a block boundary', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rv-stereo-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const file = key => path.join(root, key + '.wav')
  const song = stereo(2.071), estimate = stereo(2.071)
  for (const frame of [0, 95999, 96000, 96001, 99407]) {
    const at = 44 + 4 * frame
    song.writeInt16LE(32767, at)
    song.writeInt16LE(-32768, at + 2)
    estimate.writeInt16LE(-32768, at)
    estimate.writeInt16LE(32767, at + 2)
  }
  await fs.writeFile(file('song'), song)
  await fs.writeFile(file('lead'), estimate)
  await complement(file('song'), file('lead'), file('other'), 48000, signal)
  const a = await fs.readFile(file('lead')), b = await fs.readFile(file('other'))
  assert.equal(b.length, song.length)
  for (let i = 44; i < song.length; i += 2) {
    assert.equal(a.readInt16LE(i) + b.readInt16LE(i), song.readInt16LE(i))
  }
  assert.deepEqual(await fs.readFile(file('song')), song)
  await fs.writeFile(file('lead'), stereo(1))
  await assert.rejects(complement(file('song'), file('lead'), file('wrong'), 48000, signal), { code: 'studio-alignment' })
})

test('room response disables normalization on both generations of FFmpeg afir', () => {
  const legacy = '   gtype             <int>        ..F.A.....P set IR auto gain type'
  const modern = '   irnorm            <float>      ..F.A...... set IR norm'
  assert.equal(afirNormalization(legacy), 'gtype=-1')
  assert.equal(afirNormalization(legacy + '\r\n' + modern), 'irnorm=-1')
  assert.equal(afirNormalization(modern), 'irnorm=-1')
  assert.throws(() => afirNormalization("Unknown filter 'afir'."), { code: 'studio-reverb' })
})

test('room is delayed, stereo and proportional, without shifting the dry vocal', needsMedia, async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rv-room-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const signal = new AbortController().signal
  const input = path.join(root, 'impulse.wav')
  const buf = stereo(1, 44100).fill(0, 44)
  const pos = 4410
  for (const c of [0, 2]) buf.writeInt16LE(24000, 44 + 4 * pos + c)
  await fs.writeFile(input, buf)
  const play = async reverb => {
    const file = path.join(root, reverb + '.wav')
    await mix({}, input, null, file, { reverb, vocalDb: 0 }, { rate: 44100, startMs: 0, endMs: 1000 }, signal)
    const wav = await fs.readFile(file)
    const pcm = wav.subarray(wav.indexOf('data') + 8)
    assert.equal(pcm.length, 44100 * 4)
    assert.equal(pcm.readInt16LE(pos * 4), 24000)
    return pcm
  }
  const dry = await play(0), quiet = await play(10), loud = await play(20)
  assert.deepEqual(dry, buf.subarray(44))
  assert.deepEqual(loud.subarray(0, (pos + 880) * 4), dry.subarray(0, (pos + 880) * 4))
  const first = 4 * (pos + Math.round(.022 * 44100))
  assert.ok(quiet.readInt16LE(first) > 200)
  assert.equal(quiet.readInt16LE(first + 2), 0)
  assert.ok(Math.abs(loud.readInt16LE(first) - 2 * quiet.readInt16LE(first)) <= 1)
})

test('solo and manual masters reserve headroom for inter-sample peaks at high gain', needsMedia, async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rv-peaks-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const input = path.join(root, 'high.wav')
  const data = stereo(1, 44100)
  // A quarter-rate signal peaks between samples, well above its PCM values.
  for (let i = 44; i < data.length; i += 2) data.writeInt16LE((i - 44) & 8 ? 21000 : -21000, i)
  await fs.writeFile(input, data)
  for (const natural of [false, true]) {
    const out = path.join(root, natural + '.wav')
    await mix({}, input, null, out, { natural, reverb: natural ? 30 : 0, vocalDb: 12 },
      { rate: 44100, startMs: 0, endMs: 1000 }, signal, null, natural && input)
    const audio = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', out, '-ar', '176400', '-f', 'f32le', '-'],
      { maxBuffer: 2000000 })
    assert.equal(audio.status, 0)
    assert.equal(audio.stdout.length, 176400 * 8)
    let peak = 0
    for (let p = 0; p < audio.stdout.length; p += 4) peak = Math.max(peak, Math.abs(audio.stdout.readFloatLE(p)))
    assert.ok(peak > .72 && peak < .90, '4× peak ' + peak)
  }
})

test('converted stems fade to silence in long rests only, including partial and cross-block gaps', async t => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'rv-rests-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  for (const rate of [44100, 48000]) {
    const guide = path.join(dir, 'guide.wav'), vocal = path.join(dir, 'vocal.wav')
    const raw = stereo(4.55, rate), src = Buffer.from(raw)
    const at = ms => 44 + 4 * Math.round(ms * rate / 1000)
    for (const [a, b] of [[0, 600], [900, 1200], [1600, 2600], [2900, 3300], [3700, 4550]]) {
      src.fill(0, at(a), at(b))
    }
    for (let i = 44; i < raw.length; i += 4) {
      raw.writeInt16LE(10000, i)
      raw.writeInt16LE(-5000, i + 2)
    }
    await fs.writeFile(guide, src)
    await fs.writeFile(vocal, raw)
    await silenceRests(guide, vocal, rate, signal)
    const clean = await fs.readFile(vocal)
    assert.equal(clean.length, raw.length)
    assert.ok(clean.subarray(0, 44).equals(raw.subarray(0, 44)))
    assert.ok((await fs.readFile(guide)).equals(src))
    for (const [a, b] of [[0, 450], [1750, 2450], [3050, 3150], [3850, 4550]]) {
      assert.equal(clean.subarray(at(a), at(b)).some(Boolean), false)
    }
    for (const [a, b] of [[500, 1700], [2500, 3000], [3200, 3800]]) {
      assert.ok(clean.subarray(at(a), at(b)).equals(raw.subarray(at(a), at(b))))
    }
    for (const ms of [1725, 2475]) {
      assert.ok(Math.abs(clean.readInt16LE(at(ms)) - 5000) < 12)
      assert.ok(Math.abs(clean.readInt16LE(at(ms) + 2) + 2500) < 6)
    }
    // Four 100 ms bins with a partial final bin do not make a 400 ms rest.
    const short = stereo(.399, rate)
    await fs.writeFile(guide, Buffer.from(short).fill(0, 44))
    await fs.writeFile(vocal, short)
    await silenceRests(guide, vocal, rate, signal)
    assert.ok((await fs.readFile(vocal)).equals(short))
  }
})

test('natural vocal keeps active levels and silences residual noise across block boundaries', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rv-natural-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const [guide, voice, out] = ['guide.wav', 'voice.wav', 'out.f32'].map(f => path.join(root, f))
  const rate = 48000
  const source = stereo(3, rate), converted = Buffer.from(source)
  source.fill(0, 44 + 4 * (rate * 1.5), 44 + 4 * (rate * 2.5))
  for (let i = 44; i < converted.length; i += 2) converted.writeInt16LE(Math.round(converted.readInt16LE(i) / 2), i)
  await fs.writeFile(guide, source)
  await fs.writeFile(voice, converted)
  await followVoice(guide, voice, out, rate, 3000, new AbortController().signal)
  const data = await fs.readFile(out)
  assert.equal(data.length, rate * 3 * 8)
  for (const i of [1000, rate, rate * 3 - 1]) {
    assert.ok(Math.abs(data.readFloatLE(8 * i) * 32768 - source.readInt16LE(44 + 4 * i)) < 4)
  }
  for (let i = rate * 1.8; i < rate * 2.2; i++) assert.ok(data.readFloatLE(8 * i) === 0)
})

test('only matching songs and backing tracks suggest an offset, without editing or rendering a project', needsMedia, async t => {
  const { upload, json, invoke, tool } = await setup(t)
  const rate = 48000, song = stereo(11), bed = stereo(11), late = stereo(12), early = stereo(10)
  // Filtered deterministic noise, overlaid with a different signal in the song.
  let seed = 15, sample = 0
  for (let i = 44; i < song.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    sample = .96 * sample + (seed / 2 ** 32 - .5) * 1900
    const sum = Math.round(sample + 1200 * Math.sin(i * .008))
    for (const k of [i, i + 2]) {
      bed.writeInt16LE(Math.round(sample), k)
      song.writeInt16LE(sum, k)
    }
  }
  late.fill(0, 44)
  bed.copy(late, 44 + 387 * rate / 1000 * 4)
  bed.copy(early, 44, 44 + 710 * rate / 1000 * 4)
  const sourceId = (await upload(song)).id
  const pair = { sourceId, bedId: (await upload(late)).id }
  assert.deepEqual(await json('align', pair), { offsetMs: -387 })
  assert.deepEqual(await tool('cover', { action: 'align', ...pair }), { offsetMs: -387 })
  await assert.rejects(tool('cover', { action: 'align', ...pair }, 'two'), { code: 'studio-asset' })
  await assert.rejects(tool('cover', { action: 'align', sourceId, bedId: sourceId }), { code: 'studio-input' })
  assert.deepEqual(await json('align', { sourceId, bedId: (await upload(early)).id }), { offsetMs: 710 })
  assert.equal((await invoke('align', pair, 'two')).status, 404)
  assert.equal((await invoke('align', { sourceId, bedId: sourceId })).status, 400)
  for (const candidate of [stereo(4), stereo(10), stereo(10).fill(0, 44)]) {
    assert.equal((await invoke('align', { sourceId, bedId: (await upload(candidate)).id })).status, 422)
  }
  const state = await json('state')
  assert.deepEqual(state.jobs, [])
  assert.deepEqual(state.projects, [])
})

test('odd millisecond previews keep sample alignment, hide intermediates and reuse only aligned backing tracks', needsMedia, async t => {
  const { json, invoke, upload, save, request, wait } = await setup(t)
  const vocal = await upload(stereo(2, 44100)), bed = await upload(stereo(3, 44100))
  const p = await save(vocal, { bedId: bed.id, offsetMs: 6 })
  const render = async project => {
    const job = await wait((await json('render', { ...request(project), startMs: 4, endMs: 205 })).id)
    assert.equal(job.status, 'done', job.error)
    return job.outputs
  }
  const clips = await render(p)
  for (const id of Object.values(clips)) {
    const data = Buffer.from(await (await invoke('audio', null, 'one', { id })).arrayBuffer())
    assert.equal(data.length - data.indexOf('data') - 8, (Math.round(205 * 44.1) - Math.round(4 * 44.1)) * 4)
  }
  assert.equal((await json('state')).assets.length, 2)
  const p2 = await save(vocal, { ...p, expectedRevision: p.revision, bedDb: -4, reverb: 6 })
  const again = await render(p2)
  assert.equal(again.bed, clips.bed)
  assert.equal(again.original, clips.original)
  assert.notEqual(again.mix, clips.mix)
  const moved = await render(await save(vocal, { ...p2, expectedRevision: p2.revision, offsetMs: -6 }))
  assert.notEqual(moved.bed, clips.bed)
  assert.equal(moved.original, clips.original)
})

test('a muted backing keeps the stem and yields the same processed solo as a voice-only project', needsMedia, async t => {
  const { json, invoke, upload, save, request, wait, tool } = await setup(t)
  const lead = await upload(stereo(2)), bed = await upload(stereo(3, 44100))
  const settings = { bedId: bed.id, vocalDb: -2, bedDb: -6, reverb: 12, offsetMs: -55 }
  const raw = await save(lead, settings)
  assert.equal(raw.muteBed, false)
  assert.equal(raw.title, 'test')
  const mix = await wait((await json('render', request(raw, 'full'))).id)
  const muted = await tool('cover', { action: 'full', projectId: raw.id, expectedRevision: 1, muteBed: true })
  const solo = await wait(muted.taskId)
  assert.equal(solo.status, 'done', solo.error)
  assert.equal(solo.outputs.bed, mix.outputs.bed)
  assert.equal(solo.project.reverb, 12)
  assert.equal(solo.project.bedDb, -6)
  const list = await tool('cover', { action: 'list' })
  assert.equal(list.projects[0].muteBed, true)
  assert.equal(list.projects[0].offsetMs, -55)
  const vocal = await save(lead, { vocalDb: -2, reverb: 12 })
  const plain = await wait((await json('render', request(vocal, 'full'))).id)
  const data = async job => Buffer.from(await (await invoke('audio', null, 'one', { id: job.outputs.mix })).arrayBuffer())
  assert.notDeepEqual(await data(mix), await data(solo))
  assert.deepEqual(await data(plain), await data(solo))
  assert.equal((await invoke('save', { ...raw, muteBed: 1, expectedRevision: 2 })).status, 400)
})

test('cover signals must survive mono downmix but may start after a long pause', async t => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'rv-input-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'take.wav')
  const raw = stereo(2.2)
  for (let i = 44; i < raw.length; i += 4) raw.writeInt16LE(-raw.readInt16LE(i), i + 2)
  await fs.writeFile(file, raw)
  await assert.rejects(requireSignal(file, 48000, signal), { code: 'studio-silent', message: /待换声/ })
  await assert.rejects(requireSignal(file, 48000, signal, true), { code: 'studio-silent', message: /换声结果/ })
  raw.fill(0, 44 + 48000 * 4 * 2)
  stereo(.1).copy(raw, raw.length - 19200, 44)
  await fs.writeFile(file, raw)
  await requireSignal(file, 48000, signal)
})

test('track ZIP verifies scoped files, preserves every aligned WAV byte and rejects tampering', needsMedia, async t => {
  const { root, json, invoke, upload, save, request, wait } = await setup(t)
  const vocal = await upload(stereo(1.45, 44100)), bed = await upload(stereo(2))
  const p = await save(vocal, { title: '目录/作品', bedId: bed.id, offsetMs: 37, reverb: 9 })
  const job = await wait((await json('render', { ...request(p), startMs: 4, endMs: 542 })).id)
  assert.equal(job.status, 'done', job.error)
  const bundle = (session = 'one', id = job.id) => invoke('tracks', null, session, { id })
  assert.equal((await bundle('two')).status, 404)
  assert.equal((await bundle('', job.id)).status, 404)
  assert.equal((await bundle('one', vocal.id)).status, 404)
  const res = await bundle()
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/zip')
  assert.match(decodeURIComponent(res.headers.get('content-disposition')), /作品-v1-分轨\.zip/)
  const zip = Buffer.from(await res.arrayBuffer())
  assert.equal(zip.length, Number(res.headers.get('content-length')))
  const tracks = ['mix', 'bed', 'original']
  assert.equal(zip.readUInt16LE(zip.length - 12), tracks.length)
  for (const k of tracks) {
    const wav = await fs.readFile(path.join(root, 'studio', 'assets', job.outputs[k]))
    assert.ok(zip.includes(wav))
    assert.equal(wav.length - wav.indexOf('data') - 8, (Math.round(542 * 44.1) - Math.round(4 * 44.1)) * 4)
  }
  if (python) {
    const read = spawnSync(python, ['-I', '-B', '-X', 'utf8', '-c',
      'import io,sys,zipfile,json;z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()));assert z.testzip() is None;print(json.dumps(z.namelist()))'],
    { input: zip, encoding: 'utf8' })
    assert.equal(read.status, 0, read.stderr)
    assert.deepEqual(JSON.parse(read.stdout), ['01-混音.wav', '02-对齐伴奏.wav', '03-原人声.wav'])
  }
  const file = path.join(root, 'studio', 'assets', job.outputs.bed)
  const changed = await fs.readFile(file)
  changed[111] ^= 1
  await fs.writeFile(file, changed)
  assert.equal((await bundle()).status, 409)
})

test('RoFormer and de-reverb cache work independently and a missing model cannot change a saved take', needsMedia, async t => {
  const { root, invoke, json, upload, save, request, wait, tool } = await setup(t)
  const source = await upload(stereo(4))
  const disabled = await save(source, { input: 'song' })
  assert.equal(disabled.separator, 'htdemucs')
  for (const patch of [{ separator: 'unknown' }, { dereverb: 1 }, { reverb: -1 }, { reverb: 31 },
    { natural: 'yes' }, { reverb: .5 }]) {
    assert.equal((await invoke('save', { input: 'song', sourceId: source.id, expectedRevision: 0, ...patch })).status, 400)
  }
  const exe = path.join(root, 'python')
  const vocals = path.join(root, 'MelBandRoformer.ckpt')
  const dry = path.join(root, 'dereverb_mel_band_roformer_anvuew_sdr_19.1729.ckpt')
  const code = path.join(root, 'models', 'bs_roformer')
  await fs.mkdir(code, { recursive: true })
  for (const f of [exe, vocals, dry, path.join(code, 'attend.py'), path.join(code, 'mel_band_roformer.py')]) {
    await fs.writeFile(f, 'fixture')
  }
  await fs.writeFile(path.join(root, 'studio-engine.json'), JSON.stringify({ roformer: { directory: root, python: exe } }))
  const stat = fs.stat
  t.mock.method(fs, 'stat', async (file, ...args) => {
    const s = await stat(file, ...args)
    if (file === vocals) s.size = 913106900
    if (file === dry) s.size = 913107578
    return s
  })
  let fault = false
  const calls = []
  const spawn = childProcess.spawn
  const mock = t.mock.method(childProcess, 'spawn', (cmd, args, options) => {
    if (cmd !== exe) return spawn(cmd, args, options)
    assert.equal(path.basename(args[5]), 'roformer.py')
    calls.push(args[6])
    if (fault && args[6] === 'dry') return spawn(process.execPath, ['-e',
      'console.error("CUDA out of memory. private-path/to/local.ckpt"); process.exitCode = 1'], options)
    return spawn(process.execPath, ['-e', `
      const fs = require('node:fs')
      const [input, out, bed, op] = process.argv.slice(1)
      const data = fs.readFileSync(input)
      for (let i=data.indexOf('data')+8; i<data.length; i+=2) data.writeInt16LE(Math.round(data.readInt16LE(i)/2), i)
      fs.writeFileSync(out, data)
      if (op === 'vocals') fs.writeFileSync(bed, data)
      console.log(1)
    `, ...args.slice(8, 11), args[6]], options)
  })
  syncBuiltinESMExports()
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports() })
  const state = await json('state')
  assert.equal(state.engines.roformer, true)
  assert.equal(state.engines.dereverb, true)
  assert.equal(state.engines.htdemucs, false)
  assert.ok(!JSON.stringify(state).includes('ckpt'))
  const old = await save(source, { ...disabled, expectedRevision: disabled.revision })
  assert.equal(old.separator, 'htdemucs')
  const p = await save(source, { input: 'song', dereverb: true })
  assert.equal(p.separator, 'roformer')
  const run = async (project, mode, opts = {}) => wait((await json('render', { ...request(project, mode), ...opts })).id)
  const separated = await run(p, 'separate')
  assert.equal(separated.status, 'done', separated.error)
  assert.deepEqual(calls, ['vocals', 'dry'])
  assert.deepEqual(Object.keys(separated.outputs).sort(), ['clean', 'instrumental', 'original'])
  const preview = await run(p, 'preview', { startMs: 701, endMs: 3057 })
  assert.deepEqual(preview.reused, ['stems', 'dereverb'])
  const read = async (id, session) => Buffer.from(await (await invoke('audio', null, session, { id })).arrayBuffer())
  const pcm = wav => wav.subarray(wav.indexOf('data') + 8)
  const original = pcm(await read(source.id))
  const vocals48 = pcm(await read(separated.outputs.original))
  const bed48 = pcm(await read(separated.outputs.instrumental))
  assert.equal(vocals48.length, original.length)
  assert.equal(bed48.length, original.length)
  for (let i = 0; i < original.length; i += 2) {
    assert.equal(vocals48.readInt16LE(i) + bed48.readInt16LE(i), original.readInt16LE(i))
  }
  for (const id of Object.values(preview.outputs)) {
    const data = await read(id)
    assert.equal(data.readUInt32LE(data.indexOf('data') + 4), 2356 * 48 * 4)
  }
  assert.equal((await invoke('audio', null, 'two', { id: separated.outputs.clean })).status, 404)
  assert.notDeepEqual(await read(separated.outputs.clean), await read(separated.outputs.original))
  const wet = await run(await save(source, { ...p, expectedRevision: p.revision, reverb: 14 }), 'full')
  assert.deepEqual(wet.reused, ['stems', 'dereverb'])
  assert.deepEqual(calls, ['vocals', 'dry'])
  const lone = await tool('cover', { action: 'separate', input: 'vocal', sourceId: source.id, dereverb: true })
  const result = await wait(lone.taskId)
  assert.ok(result.outputs.clean && !result.outputs.instrumental)
  assert.deepEqual(calls, ['vocals', 'dry', 'dry'])
  const extra = await save(await upload(stereo(2)), { input: 'song', dereverb: true })
  fault = true
  const stopped = await run(extra, 'separate')
  assert.equal(stopped.status, 'failed')
  assert.match(stopped.error, /显存不足/)
  assert.doesNotMatch(JSON.stringify(stopped), /private-path|local\.ckpt/)
  fault = false
  const retry = await wait((await json('render', { requestId: randomUUID(), retryId: stopped.id })).id)
  assert.equal(retry.status, 'done', retry.error)
  assert.deepEqual(retry.reused, ['stems'])
  assert.deepEqual(calls.slice(3), ['vocals', 'dry', 'dry'])
  await fs.rm(dry)
  const failed = await run(result.project, 'full')
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /去混响/)
  assert.ok((await read(result.outputs.clean)).length > 100)
  assert.equal((await json('state')).engines.roformer, true)
})

test('studio imports a video soundtrack, rejects ambiguous tracks and only exports authorized mixes as MP3', needsMedia, async t => {
  const { invoke, json, save, request, wait } = await setup(t)
  function video(inputs) {
    const run = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=32x32:rate=10:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=400:sample_rate=44100:duration=1', '-map', '0:v',
      ...Array.from({ length: inputs }, () => ['-map', '1:a']).flat(),
      '-c:v', 'mpeg4', '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'])
    assert.equal(run.status, 0, run.stderr.toString())
    return run.stdout
  }
  for (const n of [0, 2]) assert.equal((await invoke('upload', video(n), 'one', { name: 'clip.mp4' })).status, 415)
  const item = await json('upload', video(1), 'one', { name: 'clip.mp4' })
  assert.equal(item.title, 'clip.wav')
  const response = await invoke('audio', null, 'one', { id: item.id })
  assert.equal(response.headers.get('content-type'), 'audio/wav')
  assert.equal(Buffer.from(await response.arrayBuffer()).toString('ascii', 0, 4), 'RIFF')
  const p = await save(item, { reverb: 10 })
  const full = await wait((await json('render', request(p, 'full'))).id)
  assert.equal(full.status, 'done', full.error)
  const options = { id: full.outputs.mix, format: 'mp3', download: '1' }
  const download = () => invoke('audio', null, 'one', options)
  const first = await download()
  assert.equal(first.status, 200)
  assert.equal(first.headers.get('content-type'), 'audio/mpeg')
  assert.match(first.headers.get('content-disposition'), /\.mp3$/)
  const bytes = Buffer.from(await first.arrayBuffer())
  assert.ok(bytes.length > 25000)
  assert.deepEqual(Buffer.from(await (await download()).arrayBuffer()), bytes)
  const range = await invoke('audio', null, 'one', options, { range: 'bytes=100-199' })
  assert.equal(range.status, 206)
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(100, 200))
  assert.equal((await invoke('audio', null, 'one', { ...options, id: item.id })).status, 400)
  assert.equal((await invoke('audio', null, 'two', options)).status, 404)
  assert.equal((await invoke('audio', null, 'one', { ...options, format: 'unknown' })).status, 400)
})

test('studio routes only the lead into SVC, preserves the harmony and reuses aligned stems', needsMedia, async t => {
  const { root, json, invoke, upload, save, request, wait, tool } = await setup(t)
  const models = path.join(root, 'weights')
  await fs.mkdir(models)
  const model = path.join(models, 'UVR_MDXNET_KARA_2.onnx')
  const exe = path.join(root, 'worker')
  await fs.mkdir(path.join(root, 'infer'))
  for (const f of [exe, model, path.join(models, 'htdemucs.onnx'), path.join(root, 'model.pth'), path.join(root, 'infer', 'cli.py')]) {
    await fs.writeFile(f, 'fixture')
  }
  // Resolve paths relative to a trusted runtime, like a real installation.
  const runtime = { version: 1, root, acoustics: { python: 'worker', directory: 'weights' } }
  await fs.writeFile(path.join(root, 'realvoice.json'), JSON.stringify(runtime))
  await fs.writeFile(path.join(root, 'studio-engine.json'), JSON.stringify({ rvc: {
    directory: root, python: exe, models: [{ id: 'fake', model: path.join(root, 'model.pth') }],
  } }))
  const source = await upload(stereo(2))
  const previous = await save(source, { input: 'song' })
  assert.equal(previous.splitHarmony, false)
  assert.equal((await json('state')).engines.harmony, false)
  assert.equal((await invoke('save', { sourceId: source.id, input: 'song', expectedRevision: 0, splitHarmony: 'false' })).status, 400)
  assert.equal((await invoke('save', { sourceId: source.id, input: 'song', expectedRevision: 0, harmonyDb: -99 })).status, 400)
  const broken = await save(source, { splitHarmony: true })
  const failed = await wait((await json('render', request(broken, 'separate'))).id)
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /Karaoke/)
  assert.equal(failed.outputs, undefined)
  const stat = fs.stat
  t.mock.method(fs, 'stat', async (f, ...args) => {
    const s = await stat(f, ...args)
    if (f === model) s.size = 52786726
    return s
  })
  // Exercise real WAV clipping/mixing, with lightweight deterministic substitutes for the three Python workers.
  const calls = []
  const spawn = childProcess.spawn
  const processMock = t.mock.method(childProcess, 'spawn', (command, args, options) => {
    if (command !== exe) return spawn(command, args, options)
    const which = path.basename(args[5], '.py')
    calls.push(which)
    if (which === 'convert') return spawn(process.execPath, ['-e', 'require("node:fs").copyFileSync(process.argv[1], process.argv[2])',
      args[args.indexOf('--input') + 1], args[args.indexOf('--output') + 1]], options)
    assert.ok(['separate', 'harmony'].includes(which))
    return spawn(process.execPath, ['-e', `
      const fs = require('node:fs')
      const [source, first, second, op] = process.argv.slice(1), data = fs.readFileSync(source)
      const start = data.indexOf('data') + 8
      const a = Buffer.from(data), b = Buffer.from(data)
      for (let i = start; i < data.length; i += 2) {
        const f = data.readInt16LE(i), value = op === 'separate' ? f : Math.round(f * .75)
        a.writeInt16LE(value,i); b.writeInt16LE(f - value,i)
      }
      fs.writeFileSync(first,a); fs.writeFileSync(second,b); console.log(1)
    `, ...args.slice(7, 10), which], options)
  })
  syncBuiltinESMExports()
  t.after(() => { processMock.mock.restore(); syncBuiltinESMExports() })
  assert.equal((await tool('cover', { action: 'list' })).harmony, true)
  const song = await save(source, { input: 'song' })
  assert.equal(song.splitHarmony, true)
  assert.equal((await save(source, { input: 'vocal' })).splitHarmony, false)
  const run = async (project, mode, args = {}) => {
    const job = await wait((await json('render', { ...request(project, mode), ...args })).id)
    assert.equal(job.status, 'done', job.error)
    return job
  }
  const split = await run(song, 'separate')
  assert.deepEqual(Object.keys(split.outputs).sort(), ['harmony', 'instrumental', 'lead', 'original'])
  assert.deepEqual(calls, ['separate', 'harmony'])
  const old = await run(previous, 'separate')
  assert.equal(old.outputs.lead, undefined)
  assert.equal(old.outputs.original, split.outputs.original)
  assert.equal((await invoke('audio', null, 'two', { id: split.outputs.harmony })).status, 404)
  const listen = async id => {
    const res = await invoke('audio', null, 'one', { id })
    const buf = Buffer.from(await res.arrayBuffer())
    return buf.subarray(buf.indexOf('data') + 8)
  }
  const v = await json('voice', { action: 'add', engine: 'rvc', modelId: 'fake', name: 'Lead test' })
  const p = await save(source, { input: 'song', voiceId: v.id })
  const preview = await run(p, 'preview', { startMs: 123, endMs: 879 })
  assert.deepEqual(preview.reused, ['stems', 'harmony'])
  const packageBytes = Buffer.from(await (await invoke('tracks', null, 'one', { id: preview.id })).arrayBuffer())
  assert.equal(packageBytes.readUInt16LE(packageBytes.length - 12), 6, 'shared instrumental and bed appear once')
  const lead = await listen(preview.outputs.lead)
  assert.equal(lead.length, 756 * 48 * 4)
  assert.deepEqual(await listen(preview.outputs.vocal), lead)
  assert.notDeepEqual(await listen(preview.outputs.original), lead)
  const muted = await save(source, { ...p, expectedRevision: p.revision, muteHarmony: true })
  const edit = await run(muted, 'preview', { startMs: 123, endMs: 879 })
  assert.deepEqual(edit.reused, ['stems', 'harmony', 'vocal'])
  assert.equal(edit.outputs.harmony, preview.outputs.harmony)
  assert.notDeepEqual(await listen(edit.outputs.mix), await listen(preview.outputs.mix))
  assert.deepEqual(calls, ['separate', 'harmony', 'convert'])
  const dry = await tool('cover', { action: 'separate', sourceId: source.id, input: 'vocal', splitHarmony: true, harmonyDb: -4 })
  const done = await wait(dry.taskId)
  assert.equal(done.status, 'done', done.error)
  assert.equal(done.project.harmonyDb, -4)
  assert.ok(done.outputs.lead && done.outputs.harmony && !done.outputs.instrumental)
  assert.equal((await listen(done.outputs.harmony)).length, 48000 * 2 * 4)
  const quieter = await run(done.project, 'full')
  const solo = await run(done.project, 'preview', { startMs: 301, endMs: 822 })
  assert.deepEqual(solo.reused, ['harmony', 'mix'])
  const same = await run(done.project, 'full')
  assert.equal(same.outputs.mix, quieter.outputs.mix)
  assert.deepEqual(await listen(solo.outputs.mix), (await listen(quieter.outputs.mix)).subarray(301 * 192, 822 * 192))
  assert.equal((await listen(solo.outputs.harmony)).length, 521 * 48 * 4)
  assert.equal(quieter.outputs.harmony, done.outputs.harmony)
  const louder = await save(source, { ...done.project, expectedRevision: done.project.revision, harmonyDb: 5 })
  const louderMix = await run(louder, 'full')
  assert.deepEqual(louderMix.reused, ['harmony'])
  assert.notDeepEqual(await listen(louderMix.outputs.mix), await listen(quieter.outputs.mix))
  const past = await fs.stat(model)
  await fs.utimes(model, past.atime, new Date(past.mtimeMs + 30000))
  const refreshed = await run(louder, 'separate')
  assert.notEqual(refreshed.outputs.lead, done.outputs.lead)
  assert.notEqual(refreshed.outputs.harmony, done.outputs.harmony)
  await fs.unlink(model)
  const unavailable = await wait((await json('render', request(louder))).id)
  assert.equal(unavailable.status, 'failed')
  assert.match(unavailable.error, /Karaoke/)
  assert.equal((await listen(louderMix.outputs.harmony)).length, 48000 * 2 * 4)
})

test('singer extraction scopes references, isolates the selected singer and reuses both tracks', needsMedia, async t => {
  const { root, json, invoke, upload, save, request, wait, tool } = await setup(t)
  const song = await upload(stereo(6))
  const solo = await upload(stereo(4, 44100))
  const foreign = await upload(stereo(5), 'two')
  const draft = { sourceId: song.id, input: 'song', expectedRevision: 0, singerId: solo.id }
  for (const change of [{ singerStartMs: 1001 }, { singerStartMs: -1 }, { splitHarmony: true },
    { othersDb: -37 }, { muteOthers: 1 }, { duet: 1 }, { bedId: solo.id }]) {
    assert.equal((await invoke('save', { ...draft, ...change })).status, 400)
  }
  assert.equal((await invoke('save', { ...draft, singerId: foreign.id })).status, 404)
  const project = await save(song, draft)
  assert.equal((await invoke('remove', { id: solo.id })).status, 409)
  const failed = await wait((await json('render', request(project, 'separate'))).id)
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /ACappellaSet/)
  assert.equal(failed.outputs, undefined)
  const exe = path.join(root, 'worker')
  const model = path.join(root, 'singer.pt')
  for (const name of ['worker', 'singer.pt', 'weights/htdemucs.onnx', 'infer/cli.py', 'model.pth',
    'models/conditioned.py', 'models/conditioned_core.py', 'models/conditioned_encoder.py', 'models/registry.py',
    'models/windowing.py', 'models/vendor/demucs/htdemucs.py', 'models/vendor/wespeaker/redimnet2.py',
    'manifests/models.json', 'manifests/conditioned.json', 'configs/conditioned/Singer_conditioned_htdemucs_SK_full_remix.json',
    'configs/conditioned/redimnet2.yaml']) {
    const f = path.join(root, name)
    await fs.mkdir(path.dirname(f), { recursive: true })
    await fs.writeFile(f, 'fixture')
  }
  await fs.writeFile(path.join(root, 'realvoice.json'), JSON.stringify({
    version: 1, root, acoustics: { python: 'worker', directory: 'weights' },
  }))
  await fs.writeFile(path.join(root, 'studio-engine.json'), JSON.stringify({
    singer: { directory: root, python: exe, model, duetDirectory: root },
    rvc: { directory: root, python: exe, models: [{ id: 'fake', model: path.join(root, 'model.pth') }] },
  }))
  const stat = fs.stat
  t.mock.method(fs, 'stat', async (file, ...args) => {
    const s = await stat(file, ...args)
    if (file === model) s.size = 161878741
    if (file === path.join(root, 'ckpt/best.ckpt')) s.size = 4100183
    return s
  })
  const calls = []
  const spawn = childProcess.spawn
  const mock = t.mock.method(childProcess, 'spawn', (command, args, options) => {
    if (command !== exe) return spawn(command, args, options)
    const op = path.basename(args[5], '.py')
    calls.push(op)
    if (op === 'convert') return spawn(process.execPath, ['-e', 'require("node:fs").copyFileSync(process.argv[1], process.argv[2])',
      args[args.indexOf('--input') + 1], args[args.indexOf('--output') + 1]], options)
    assert.ok(['separate', 'singer'].includes(op))
    if (args.includes('--duet')) {
      assert.equal(op, 'singer')
      assert.equal(args[args.indexOf('--duet') + 1], root)
    }
    return spawn(process.execPath, ['-e', `
      const fs = require('node:fs')
      const [source, first, second, enroll, op] = process.argv.slice(1), data = fs.readFileSync(source)
      if (op === 'singer' && fs.statSync(enroll).size < 3 * 44100 * 4) process.exit(3)
      const a = Buffer.from(data), b = Buffer.from(data)
      for (let i = data.indexOf('data') + 8; i < data.length; i += 2) {
        const f = data.readInt16LE(i), value = op === 'separate' ? f : Math.round(f * .6)
        a.writeInt16LE(value, i); b.writeInt16LE(f - value, i)
      }
      fs.writeFileSync(first, a); fs.writeFileSync(second, b)
    `, ...args.slice(7, 11), op], options)
  })
  syncBuiltinESMExports()
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports() })
  const list = await tool('cover', { action: 'list' })
  assert.equal(list.singer, true)
  assert.equal(list.duet, false)
  assert.match(list.duetIssue, /UNMIXX/)
  assert.ok(!JSON.stringify(list).includes('singer.pt'))
  const run = async (p, mode, opts = {}) => {
    const j = await wait((await json('render', { ...request(p, mode), ...opts })).id)
    assert.equal(j.status, 'done', j.error)
    return j
  }
  const v = await json('voice', { action: 'add', engine: 'rvc', modelId: 'fake', name: 'Other voice' })
  const p = await save(song, { ...draft, singerId: song.id, singerStartMs: 2500, voiceId: v.id })
  const part = { startMs: 120, endMs: 920 }
  const cold = await run(p, 'preview', part)
  // The source fits in one analysis window, including the enrollment.
  assert.deepEqual(calls, ['separate', 'singer', 'convert'])
  const longer = await upload(stereo(18, 48000))
  const other = await save(longer, { input: 'song', singerId: longer.id, singerStartMs: 12000, voiceId: v.id })
  calls.length = 0
  const short = await run(other, 'preview', { startMs: 4137, endMs: 4237 })
  // This enrollment is outside the first 10 s window and needs its own pass.
  assert.deepEqual(calls, ['separate', 'separate', 'singer', 'convert'])
  const near = await run(other, 'preview', { startMs: 4301, endMs: 5312 })
  assert.deepEqual(near.reused, ['stems', 'singer', 'vocal'])
  assert.notEqual(near.outputs.singer, short.outputs.singer)
  assert.equal(calls.length, 4)
  for (const id of new Set(Object.values(short.outputs))) {
    const data = Buffer.from(await (await invoke('audio', null, 'one', { id })).arrayBuffer())
    assert.equal(data.length - data.indexOf('data') - 8, 4800 * 4)
  }
  calls.length = 0
  await run(other, 'preview', { startMs: 5500, endMs: 15500 })
  assert.deepEqual(calls, ['separate', 'singer', 'convert'], 'reuse the out-of-range enrollment on another preview')
  assert.ok((await json('state')).assets.every(a => a.kind === 'source'))
  const internal = await save(longer, { input: 'song', singerId: longer.id, singerStartMs: 4500 })
  calls.length = 0
  await run(internal, 'preview', { startMs: 3111, endMs: 15999 })
  assert.deepEqual(calls, ['separate', 'singer'], 'the preview already contains the whole enrollment')
  const stems = await run(p, 'separate')
  assert.deepEqual(Object.keys(stems.outputs).sort(), ['instrumental', 'original', 'others', 'singer'])
  const listen = async id => {
    const buf = Buffer.from(await (await invoke('audio', null, 'one', { id })).arrayBuffer())
    return buf.subarray(buf.indexOf('data') + 8)
  }
  assert.equal((await invoke('audio', null, 'two', { id: stems.outputs.others })).status, 404)
  const preview = await run(p, 'preview', { startMs: 370, endMs: 1070 })
  assert.deepEqual(preview.reused, ['stems', 'singer'])
  const fromFull = await run(p, 'preview', part)
  assert.deepEqual(fromFull.reused, ['stems', 'singer', 'vocal'])
  assert.notEqual(fromFull.outputs.singer, cold.outputs.singer, 'a newer full separation supersedes the earlier preview')
  const selected = await listen(preview.outputs.singer)
  assert.equal(selected.length, 700 * 48 * 4)
  assert.deepEqual(await listen(preview.outputs.vocal), selected)
  assert.notDeepEqual(await listen(preview.outputs.original), selected)
  const muted = await save(song, { ...p, expectedRevision: p.revision, muteOthers: true })
  const edit = await run(muted, 'preview', { startMs: 370, endMs: 1070 })
  assert.deepEqual(edit.reused, ['stems', 'singer', 'vocal'])
  assert.equal(edit.outputs.others, preview.outputs.others)
  assert.notDeepEqual(await listen(edit.outputs.mix), await listen(preview.outputs.mix))
  const moved = await run(await save(song, { ...draft, singerId: song.id, singerStartMs: 2000 }), 'separate')
  assert.deepEqual(moved.reused, ['stems'])
  assert.notEqual(moved.outputs.singer, stems.outputs.singer)
  const task = await tool('cover', { action: 'separate', input: 'vocal', sourceId: song.id, singerId: solo.id, othersDb: -5 })
  const dry = await wait(task.taskId)
  assert.equal(dry.status, 'done', dry.error)
  assert.equal(dry.project.othersDb, -5)
  assert.ok(dry.outputs.others && dry.outputs.singer && !dry.outputs.instrumental)
  for (const filename of ['ckpt/best.ckpt', 'look2hear/models/unmixx_model.py', 'look2hear/models/base_model.py',
    'look2hear/models/layers/activations.py', 'look2hear/models/layers/normalizations.py']) {
    const f = path.join(root, filename)
    await fs.mkdir(path.dirname(f), { recursive: true })
    await fs.writeFile(f, 'fixture')
  }
  assert.equal((await tool('cover', { action: 'list' })).duet, true)
  const enhanced = await save(song, { ...draft, singerId: song.id, singerStartMs: 2500 })
  assert.equal(enhanced.duet, true)
  const result = await run(enhanced, 'separate')
  assert.deepEqual(result.reused, ['stems'])
  assert.notEqual(result.outputs.singer, stems.outputs.singer)
  assert.ok(mock.mock.calls.some(c => c.arguments[1]?.includes('--duet')))
  const again = await run(muted, 'separate')
  assert.equal(again.outputs.singer, stems.outputs.singer)
  await fs.unlink(path.join(root, 'ckpt/best.ckpt'))
  const missing = await wait((await json('render', request(enhanced, 'separate'))).id)
  assert.equal(missing.status, 'failed')
  assert.match(missing.error, /UNMIXX/)
  assert.equal((await listen(result.outputs.others)).length, 6 * 48000 * 4)
  await fs.unlink(model)
  const bad = await wait((await json('render', request(muted))).id)
  assert.equal(bad.status, 'failed')
  assert.match(bad.error, /ACappellaSet/)
  assert.equal((await listen(stems.outputs.singer)).length, 6 * 48000 * 4)
})

test('studio retains original stereo bytes, scopes every operation and validates source attachment IDs', needsMedia, async t => {
  const { invoke, json, upload, tool } = await setup(t)
  const buf = stereo()
  const a = await upload(buf)
  assert.equal(a.title, 'test.wav')
  assert.deepEqual([a.channels, a.sampleRate, a.durationMs], [2, 48000, 1000])
  assert.equal((await upload()).id, a.id)
  assert.equal((await invoke('state', null, 'closed')).status, 404)
  assert.equal((await invoke('state', null, '../invalid')).status, 404)
  for (const session of ['', 'two']) {
    assert.equal((await json('state', null, session)).assets.length, 0)
    assert.equal((await invoke('audio', null, session, { id: a.id })).status, 404)
    assert.equal((await invoke('save', { sourceId: a.id, input: 'vocal', expectedRevision: 0 }, session)).status, 404)
    assert.equal((await invoke('remove', { id: a.id }, session)).status, 404)
  }
  assert.deepEqual(Buffer.from(await (await invoke('audio', null, 'one', { id: a.id })).arrayBuffer()), buf)
  const part = await invoke('audio', null, 'one', { id: a.id }, { range: 'bytes=49-83' })
  assert.equal(part.status, 206)
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), buf.subarray(49, 84))
  assert.equal((await invoke('audio', null, 'one', { id: '../test' })).status, 404)
  assert.equal((await tool('cover', { action: 'import', attachmentId: 'fixture' })).id, a.id)
  await assert.rejects(tool('cover', { action: 'import', attachmentId: 'fixture' }, 'two'), { code: 'studio-attachment' })
  assert.equal((await invoke('upload', Buffer.from('no'))).status, 400)
  await json('remove', { id: a.id })
  assert.equal((await json('state')).assets.length, 0)
})

test('an altered file cannot be reused or silently overwrite an older studio revision', needsMedia, async t => {
  const { root, json, upload, save, request, wait } = await setup(t)
  const source = await upload()
  const p = await save(source)
  const bad = stereo()
  bad[99] ^= 1
  await fs.writeFile(path.join(root, 'studio', 'assets', source.id), bad)
  const job = await wait((await json('render', request(p))).id)
  assert.equal(job.status, 'failed')
  assert.match(job.error, /重新导入/)
  const fresh = await upload()
  assert.notEqual(fresh.id, source.id)
  assert.equal((await upload()).id, fresh.id)
  assert.equal((await json('state')).projects[0].sourceId, source.id)
})

test('copying a finished TTS recording is scoped and survives removal of the TTS audio', needsMedia, async t => {
  const { root, invoke, json } = await setup(t)
  const rows = ['one', 'two', '', 'one'].map((sessionId, i) => ({
    id: randomUUID(), sessionId, status: i === 3 ? 'cancelled' : 'done', title: 'clip-' + i, text: 'private text',
  }))
  await fs.mkdir(path.join(root, 'tts'), { recursive: true })
  await saveTtsHistory(root, rows)
  const file = path.join(root, 'tts', rows[0].id + '.wav')
  await fs.writeFile(file, stereo())
  for (const [i, scope] of ['one', 'two', ''].entries()) {
    const list = await json('synthesis', null, scope)
    assert.deepEqual(list.items, [{ id: rows[i].id, title: rows[i].title }])
    if (scope !== 'one') assert.equal((await invoke('synthesis', { id: rows[0].id }, scope)).status, 404)
  }
  assert.equal((await invoke('synthesis', { id: '../test' })).status, 404)
  const asset = await json('synthesis', { id: rows[0].id })
  await fs.rm(file)
  assert.deepEqual(Buffer.from(await (await invoke('audio', null, 'one', { id: asset.id })).arrayBuffer()), stereo())
})

test('reference suggestions skip long intros, stay scoped and reject silence or cancelling stereo before saving', needsMedia, async t => {
  const { root, json, invoke, upload } = await setup(t)
  const song = stereo(12, 44100)
  song.fill(0, 44, 44 + 44100 * 4 * 5)
  song.fill(0, 44 + 44100 * 4 * 10)
  const sample = await upload(song)
  const ask = { action: 'suggest', durationMs: 4000, sourceId: sample.id }
  const hint = await json('voice', ask)
  assert.ok(hint.startMs >= 5000 && hint.endMs <= 10000)
  assert.equal(hint.endMs - hint.startMs, 4000)
  assert.equal((await invoke('voice', ask, 'two')).status, 404)
  assert.equal((await invoke('voice', { ...ask, durationMs: 2000 })).status, 400)
  const other = stereo(4, 44100)
  for (let i = 44; i < other.length; i += 4) other.writeInt16LE(-other.readInt16LE(i), i + 2)
  const inverted = await upload(other)
  assert.equal((await invoke('voice', { ...ask, sourceId: inverted.id })).status, 422)
  const folder = path.join(root, 'studio')
  const scope = { root: folder, voiceRoot: folder, owner: 'session/one', verify() {} }
  const create = { engine: 'seed', name: 'silent', startMs: 0, endMs: 4000 }
  for (const sourceId of [inverted.id, sample.id]) {
    await assert.rejects(registerVoice(scope, { ...create, sourceId }, { seed: { fingerprint: 'fixture' } }, {}, signal),
      { code: 'studio-reference' })
  }
  assert.deepEqual((await json('state')).voices, [])
})

test('singing references are separately copied, versioned and revocable without changing the original', needsMedia, async t => {
  const { root, json, upload } = await setup(t)
  const source = await upload(stereo(4.5))
  const folder = path.join(root, 'studio')
  const scope = { root: folder, voiceRoot: folder, owner: 'session/one', verify() {} }
  const runtime = { seed: { fingerprint: 'fixture-v1' } }
  const create = { engine: 'seed', name: 'Test', sourceId: source.id, startMs: 1000, endMs: 4100 }
  await assert.rejects(registerVoice(scope, { ...create, endMs: 3500 }, runtime, {}, signal), { code: 'studio-range' })
  const version = await registerVoice(scope, create, runtime, {}, signal)
  const { reference } = await pinVoice(scope, version.id, runtime, signal)
  const wav = await fs.readFile(reference)
  assert.equal(wav.readUInt32LE(24), 44100)
  assert.equal(wav.length - wav.indexOf('data') - 8, 3100 * 44.1 * 4)
  await assert.rejects(pinVoice(scope, version.id, { seed: { fingerprint: 'v2' } }, signal), { code: 'studio-stale-engine' })
  await changeVoice(scope, { action: 'revoke', id: version.id }, runtime, signal, id => assert.equal(id, version.id))
  await assert.rejects(fs.stat(reference), { code: 'ENOENT' })
  await assert.rejects(pinVoice(scope, version.id, runtime, signal), { code: 'studio-disabled' })
  assert.deepEqual((await json('state')).assets.map(a => a.id), [source.id])
})

test('a partial Seed-VC installation cannot advertise a ready engine or accept a candidate', {
  skip: !python,
}, async t => {
  const { root, invoke, json } = await setup(t)
  await fs.writeFile(path.join(root, 'inference.py'), 'raise RuntimeError()')
  await fs.writeFile(path.join(root, 'studio-engine.json'), JSON.stringify({ seed: { python, directory: root } }))
  const { engines } = await json('state')
  assert.equal(engines.seed, false)
  assert.match(engines.seedIssue, /whisper-small/)
  assert.ok(!JSON.stringify(engines).includes(root))
  assert.equal((await invoke('voice', { action: 'add', name: 'Test', engine: 'seed' })).status, 409)
})

test('SoulX checks offline SVC dependencies and pins the reference to one engine revision', {
  skip: needsMedia.skip || !python,
}, async t => {
  const { root, json, invoke, upload, save, request } = await setup(t)
  const folder = path.join(root, 'soulx')
  const create = async (file, text = 'fixture') => {
    const dest = path.join(folder, file)
    await fs.mkdir(path.dirname(dest), { recursive: true })
    await fs.writeFile(dest, text)
    return dest
  }
  await create('cli/inference_svc.py', 'raise RuntimeError("do not import during discovery")')
  await create('soulxsinger/config/soulxsinger.yaml')
  await create('soulxsinger/models/soulxsinger_svc.py')
  await create('preprocess/tools/f0_extraction.py')
  const file = path.join(root, 'studio-engine.json')
  const config = { soulx: { python, directory: folder, steps: 32 }, seed: { python, directory: root } }
  await fs.writeFile(file, JSON.stringify(config))
  const partial = (await json('state')).engines
  assert.equal(partial.soulx, false)
  assert.match(partial.soulxIssue, /model-svc\.pt/)
  assert.match(partial.soulxIssue, /rmvpe\.pt/)
  assert.match(partial.soulxIssue, /whisper-base/)
  const source = await upload(stereo(4))
  const add = { action: 'add', engine: 'soulx', name: 'Test', sourceId: source.id, startMs: 0, endMs: 4000 }
  assert.equal((await invoke('voice', add)).status, 409)
  assert.equal((await invoke('voice', { ...add, engine: 'constructor' })).status, 400)
  // Keep the test files tiny. Only the size check sees the upstream file lengths.
  const cache = 'pretrained_models/hf_cache/models--openai--whisper-base/'
  const revision = '1'.repeat(40)
  await create(cache + 'refs/main', revision)
  const snapshot = cache + 'snapshots/' + revision + '/'
  await create(snapshot + 'config.json')
  await create(snapshot + 'preprocessor_config.json')
  const weights = new Map([
    [await create('pretrained_models/SoulX-Singer/model-svc.pt'), 2793965154],
    [await create('pretrained_models/SoulX-Singer-Preprocess/rmvpe/rmvpe.pt'), 181184272],
    [await create(snapshot + 'model.safetensors'), 290403936],
  ])
  assert.equal((await json('state')).engines.soulx, false)
  const stat = fs.stat
  t.mock.method(fs, 'stat', async (f, ...args) => {
    const s = await stat(f, ...args)
    if (weights.has(f)) s.size = weights.get(f)
    return s
  })
  const engines = (await json('state')).engines
  assert.equal(engines.soulx, true)
  assert.equal(engines.seed, false)
  assert.deepEqual(engines.references.map(e => [e.id, e.available]), [['soulx', true], ['seed', false]])
  assert.ok(!JSON.stringify(engines).includes(root))
  assert.equal((await invoke('voice', { ...add, name: ' ' })).status, 400)
  assert.equal((await invoke('voice', { ...add, endMs: 2000 })).status, 400)
  assert.equal((await invoke('voice', { ...add, engine: 'seed' })).status, 409)
  const v = await json('voice', add)
  assert.equal(v.engine, 'soulx')
  assert.equal(v.status, 'enabled')
  const project = await save(source, { voiceId: v.id })
  assert.equal(project.voiceId, v.id)
  assert.equal((await json('state')).voices[0].available, true)
  config.soulx.steps = 40
  await fs.writeFile(file, JSON.stringify(config))
  assert.equal((await json('state')).voices[0].available, false)
  assert.equal((await invoke('voice', { action: 'enable', id: v.id })).status, 409)
  assert.equal((await json('voice', { action: 'revoke', id: v.id })).status, 'revoked')
})

test('preview bounds, mixing, immutable revisions, idempotent requests, cancellation and restart', needsMedia, async t => {
  const { root, invoke, json, upload, save, request, wait } = await setup(t)
  const vocal = await upload(), bed = await upload(stereo(2, 44100))
  const p = await save(vocal, { bedId: bed.id, offsetMs: 100, vocalDb: -3, bedDb: -6 })
  assert.equal((await invoke('remove', { id: bed.id })).status, 409)
  assert.equal((await invoke('save', { ...p, expectedRevision: 0 })).status, 409)
  const req = { ...request(p), startMs: 40, endMs: 290 }
  assert.equal((await invoke('render', { ...req, endMs: 50000 })).status, 400)
  const job = await json('render', req)
  assert.equal((await json('render', req)).id, job.id)
  assert.equal((await invoke('render', { ...req, endMs: 400 })).status, 409)
  const p2 = await save(vocal, { ...p, expectedRevision: 1, vocalDb: 5 })
  assert.equal(p2.revision, 2)
  const done = await wait(job.id)
  assert.equal(done.status, 'done', done.error)
  assert.equal(done.project.vocalDb, -3)
  assert.equal((await invoke('render', request(p))).status, 409)
  const read = async id => Buffer.from(await (await invoke('audio', null, 'one', { id })).arrayBuffer())
  for (const id of [done.outputs.mix, done.outputs.bed, done.outputs.original]) {
    const wav = await read(id)
    assert.equal(wav.readUInt32LE(24), 48000)
    assert.equal(wav.readUInt16LE(22), 2)
    const samples = wav.subarray(wav.indexOf('data') + 8)
    assert.equal(samples.length, 12000 * 4)
    assert.notEqual(samples.readInt16LE(37000), samples.readInt16LE(37002))
    if (id === done.outputs.bed) assert.ok(samples.subarray(0, 2880 * 4).every(n => n === 0))
  }
  const running = await json('render', request(p2, 'full'))
  assert.equal((await invoke('cancel', { id: running.id }, 'two')).status, 404)
  await json('cancel', { id: running.id })
  assert.equal((await wait(running.id)).status, 'cancelled')
  const dbRoot = path.join(root, 'studio')
  transaction(dbRoot, true, db => {
    const lost = parse(db.prepare('SELECT body FROM jobs WHERE id=?').get(running.id))
    db.prepare('UPDATE jobs SET body=? WHERE id=?').run(JSON.stringify({ ...lost, status: 'running' }), lost.id)
  })
  assert.equal((await wait(running.id)).status, 'interrupted')
  const retry = await json('render', { retryId: running.id, requestId: randomUUID() })
  assert.equal((await wait(retry.id)).status, 'done')
  assert.deepEqual(await fs.readdir(path.join(dbRoot, 'tmp')), [])
})

test('cover submissions share unchanged revisions and never create a project on a rejected request', needsMedia, async t => {
  const { upload, json, invoke, tool, wait } = await setup(t)
  const source = await upload()
  const input = { title: 'First', sourceId: source.id, input: 'vocal', vocalDb: -3 }
  const preview = { action: 'preview', ...input, endMs: 300, requestId: randomUUID() }
  await assert.rejects(tool('cover', { ...preview, startMs: 250 }), { code: 'studio-range' })
  assert.equal((await json('state')).projects.length, 0)
  const first = await tool('cover', preview)
  assert.equal(first.revision, 1)
  assert.ok(first.projectId)
  assert.equal((await tool('cover', preview)).taskId, first.taskId)
  await assert.rejects(tool('cover', { ...preview, vocalDb: 2 }), { code: 'studio-request' })
  assert.equal((await wait(first.taskId)).status, 'done')
  const full = await tool('cover', { action: 'full', ...input })
  assert.equal(full.projectId, first.projectId)
  assert.equal(full.revision, 1)
  assert.notEqual(full.taskId, first.taskId)
  await wait(full.taskId)
  const edit = { action: 'preview', projectId: first.projectId, expectedRevision: 1, vocalDb: -5 }
  await assert.rejects(tool('cover', edit, 'two'), { code: 'studio-project' })
  await assert.rejects(tool('cover', { ...edit, expectedRevision: undefined }), { code: 'studio-conflict' })
  const second = await tool('cover', edit)
  assert.equal(second.projectId, first.projectId)
  assert.equal(second.revision, 2)
  await assert.rejects(tool('cover', edit), { code: 'studio-conflict' })
  const job = await wait(second.taskId)
  assert.equal(job.project.vocalDb, -5)
  assert.equal(job.project.sourceId, source.id)
  assert.equal((await wait(first.taskId)).project.vocalDb, -3)
  const list = await tool('cover', { action: 'list' })
  assert.equal(list.projects.length, 1)
  assert.equal(list.projects[0].projectId, second.projectId)
  assert.equal(list.projects[0].revision, 2)
  assert.equal(list.tasks[0].projectId, first.projectId)
  assert.equal((await tool('cover', { action: 'list' }, 'two')).projects.length, 0)
  const submit = { draft: { ...job.project, expectedRevision: 2 }, requestId: randomUUID(), mode: 'preview' }
  const fromPanel = await json('render', submit)
  assert.equal(fromPanel.project.revision, 2)
  assert.equal((await json('render', submit)).id, fromPanel.id)
  await wait(fromPanel.id)
  const stale = { ...submit, requestId: randomUUID(), draft: { ...submit.draft, expectedRevision: 1 } }
  assert.equal((await invoke('render', stale)).status, 409)
  const changed = { ...submit, requestId: randomUUID(), draft: { ...submit.draft, vocalDb: 2 } }
  assert.equal((await invoke('render', { ...changed, endMs: 10 })).status, 400)
  assert.equal((await json('state')).projects[0].revision, 2)
  const sameTitle = await tool('cover', { action: 'preview', ...input, sourceId: (await upload(stereo(2, 44100))).id })
  assert.notEqual(sameTitle.projectId, first.projectId)
  await wait(sameTitle.taskId)
  assert.equal((await json('state')).projects.length, 2)
})

test('chat cover task only exposes the invoking session, returns a playable artifact and refuses missing voices', needsMedia, async t => {
  const { tool, upload } = await setup(t)
  const source = await upload()
  const args = { action: 'full', sourceId: source.id, input: 'vocal' }
  await assert.rejects(tool('cover', { ...args, voiceId: randomUUID() }), { code: 'studio-version' })
  const job = await tool('cover', args)
  const query = { action: 'status', kind: 'studio', id: job.taskId, wait: true }
  await assert.rejects(tool('task', query, 'two'), { code: 'studio-job' })
  const output = await tool('task', query)
  assert.equal(output.status, 'done')
  assert.match(output.artifact.audioUrl, /^\/api\/audio-workbench\/studio\/audio\?sessionId=one&id=/)
  assert.doesNotMatch(JSON.stringify(await tool('cover', { action: 'list' })), /private|python|modelPath/)
})

test('a refused studio start shows measured headroom and the required reserve without starting Python', needsMedia, async t => {
  const { root, json, upload, save, request, wait } = await setup(t, { physicalMiB: 12000, commitMiB: 5150 })
  await fs.mkdir(path.join(root, 'infer'))
  for (const name of ['python', 'infer/cli.py', 'model.pth']) await fs.writeFile(path.join(root, name), 'fixture')
  await fs.writeFile(path.join(root, 'studio-engine.json'), JSON.stringify({ rvc: { directory: root, python: path.join(root, 'python'),
    models: [{ id: 'mock', model: path.join(root, 'model.pth') }] } }))
  const v = await json('voice', { action: 'add', engine: 'rvc', modelId: 'mock', name: '测试' })
  const p = await save(await upload(), { voiceId: v.id })
  const j = await wait((await json('render', request(p))).id)
  assert.equal(j.status, 'failed')
  assert.match(j.error, /5150 MiB.+8192 MiB/)
  assert.equal(j.outputs, undefined)
})

async function mockConverter(t, memory) {
  const harness = await setup(t, memory)
  const { root } = harness
  const fake = path.join(root, 'runtime')
  await fs.mkdir(path.join(fake, 'infer'), { recursive: true })
  await fs.writeFile(path.join(fake, 'model.pth'), 'fixture')
  await fs.writeFile(path.join(fake, 'infer', 'cli.py'), [
    'import shutil, pathlib', 'def main(argv):', '    assert "--f0-method" in argv',
    '    with pathlib.Path("calls").open("a") as f: f.write("x")',
    '    shutil.copyfile(argv[argv.index("--input")+1], argv[argv.index("--output")+1])', '    return 0',
  ].join('\n'))
  await fs.writeFile(path.join(root, 'studio-engine.json'), JSON.stringify({ rvc: { python, directory: fake,
    models: [{ id: 'mock', model: path.join(fake, 'model.pth') }] } }))
  return { ...harness, fake }
}

test('a small memory shortfall is cancellable and a fresh reading can unblock the same take', {
  skip: needsMedia.skip || !python,
}, async t => {
  const memory = { commitMiB: 8142 }
  const { fake, upload, save, json, request, wait } = await mockConverter(t, memory)
  const v = await json('voice', { action: 'add', name: '测试', engine: 'rvc', modelId: 'mock' })
  const project = await save(await upload(), { voiceId: v.id })
  const waiting = async job => {
    for (let i = 0; i < 100; i++) {
      const row = (await json('state')).jobs.find(j => j.id === job.id)
      if (row.phase === 'waiting') return
      await delay(40)
    }
    assert.fail('Expected a pending admission')
  }
  const initial = await json('render', request(project))
  await waiting(initial)
  await json('cancel', { id: initial.id })
  assert.equal((await wait(initial.id)).status, 'cancelled')
  await assert.rejects(fs.access(path.join(fake, 'calls')), { code: 'ENOENT' })
  const resumed = await json('render', { retryId: initial.id, requestId: randomUUID() })
  await waiting(resumed)
  memory.commitMiB = 12000
  assert.equal((await wait(resumed.id)).status, 'done')
  assert.equal(await fs.readFile(path.join(fake, 'calls'), 'utf8'), 'x')
})

test('singing versions work directly, reuse and stopping are scoped', {
  skip: needsMedia.skip || !python,
}, async t => {
  const { fake, invoke, json, upload, save, request, wait, tool } = await mockConverter(t)
  const source = await upload()
  const create = { action: 'add', name: '测试', engine: 'rvc', modelId: 'mock' }
  const v = await json('voice', create)
  assert.equal(v.status, 'enabled')
  assert.deepEqual(v.capabilities, ['singing-vc'])
  assert.equal((await tool('cover', { action: 'list' })).voices.length, 1)
  const p = await save(source, { voiceId: v.id })
  assert.equal((await json('voice', { id: v.id, action: 'disable' })).status, 'disabled')
  await assert.rejects(tool('cover', {
    action: 'preview', projectId: p.id, expectedRevision: p.revision, voiceId: v.id,
  }), { code: 'studio-disabled' })
  assert.equal((await invoke('render', request(p, 'full'))).status, 409)
  const draft = { ...p, expectedRevision: p.revision, vocalDb: -2 }
  assert.equal((await invoke('render', { mode: 'full', draft, requestId: randomUUID() })).status, 409)
  assert.equal((await json('state')).projects[0].revision, p.revision)
  assert.equal((await json('voice', { id: v.id, action: 'enable' })).status, 'enabled')
  const silent = stereo()
  silent.fill(0, 44)
  const empty = await save(await upload(silent), { voiceId: v.id, bedId: source.id })
  const instrumental = await wait((await json('render', request(empty))).id)
  assert.equal(instrumental.status, 'failed')
  assert.match(instrumental.error, /待换声的人声接近无声/)
  assert.equal(instrumental.outputs, undefined)
  assert.equal((await json('state')).voices.find(x => x.id === v.id).previewed, undefined)
  await assert.rejects(fs.access(path.join(fake, 'calls')), { code: 'ENOENT' })
  const trial = await wait((await json('render', { ...request(p), startMs: 300, endMs: 550 })).id)
  assert.equal(trial.status, 'done', trial.error)
  for (const id of [trial.outputs.original, trial.outputs.vocal]) {
    const wav = Buffer.from(await (await invoke('audio', null, 'one', { id })).arrayBuffer())
    assert.equal(wav.length - wav.indexOf('data') - 8, 12000 * 4)
  }
  const mp3 = { id: trial.outputs.mix, download: '1', format: 'mp3' }
  const bundle = await invoke('tracks', null, 'one', { id: trial.id })
  assert.equal(bundle.status, 200)
  await bundle.arrayBuffer()
  const asFile = await invoke('audio', null, 'one', mp3)
  assert.equal(asFile.status, 200)
  await asFile.arrayBuffer()
  const playback = await invoke('audio', null, 'one', { id: trial.outputs.mix })
  await playback.arrayBuffer()
  assert.equal((await json('state')).voices.find(x => x.id === v.id).status, 'enabled')
  const full = await wait((await json('render', request(p, 'full'))).id)
  const revision = await save(source, { ...p, expectedRevision: 1, vocalDb: -6 })
  const next = await wait((await json('render', request(revision, 'full'))).id)
  assert.deepEqual(next.reused, ['vocal'])
  assert.equal(next.outputs.vocal, full.outputs.vocal)
  const section = await wait((await json('render', { ...request(revision), startMs: 100, endMs: 610 })).id)
  assert.deepEqual(section.reused, ['vocal', 'mix'])
  assert.equal(await fs.readFile(path.join(fake, 'calls'), 'utf8'), 'xx')
  await json('voice', { id: v.id, action: 'revoke' })
  assert.equal((await invoke('audio', null, 'one', mp3)).status, 409)
  assert.equal((await invoke('audio', null, 'one', { id: section.outputs.mix })).status, 409)
  assert.equal((await invoke('voice', { action: 'enable', id: v.id })).status, 409)
  for (const id of [trial.id, full.id]) assert.equal((await invoke('tracks', null, 'one', { id })).status, 409)
  const after = (await json('state')).jobs
  const past = after.find(j => j.id === trial.id)
  assert.equal(past.revoked, true)
  assert.deepEqual(past.outputs, { original: trial.outputs.original })
  assert.deepEqual(after.find(j => j.id === full.id).outputs, { mix: full.outputs.mix, original: full.outputs.original })
  assert.equal((await invoke('render', request(revision, 'full'))).status, 409)
  assert.equal((await invoke('audio', null, 'one', { id: full.outputs.vocal })).status, 409)
  const preserved = await invoke('audio', null, 'one', { id: full.outputs.mix })
  assert.equal(preserved.status, 200)
  await preserved.arrayBuffer()
  const original = await tool('cover', { action: 'preview', projectId: p.id, expectedRevision: revision.revision })
  const job = await wait(original.taskId)
  assert.equal(job.status, 'done', job.error)
  assert.equal(job.project.voiceId, '')
  assert.equal(job.project.vocalDb, -6)
  assert.equal(await fs.readFile(path.join(fake, 'calls'), 'utf8'), 'xx')
})
