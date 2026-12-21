import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { registerTestWorkbench } from './host-fixture.mjs'
import { pcmToWav } from '../host/speech.js'
import { measure, transcriptOf } from '../host/media-evidence.js'
import { recordingDir } from '../host/storage.js'

const haveCodecs = ['ffmpeg', 'ffprobe'].every(name => spawnSync(name, ['-version'], { windowsHide: true }).status === 0)
const codecs = { skip: haveCodecs ? false : 'Requires FFmpeg and FFprobe' }
const signal = new AbortController().signal
const unpack = out => JSON.parse(out.details)

function beep(hz = 1200) {
  const audio = new Int16Array(32000)
  for (let i = 12800; i < 17600; i++) audio[i] = Math.round(8000 * Math.sin(i * 2 * Math.PI * hz / 16000))
  return pcmToWav(audio)
}

async function harness(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'realvoice-media-'))
  const dataRoot = join(root, 'media')
  await fs.mkdir(dataRoot)
  await fs.writeFile(join(dataRoot, 'realvoice.json'), '{}')
  const tools = new Map(), routes = new Map(), files = new Map(), disposers = [], images = []
  const session = {
    snapshotEvents: () => [{ type: 'user/message', data: { content: [...files].map(([name, bytes]) => ({
      type: 'file', attachment: { attachmentId: name.replace(/\./g, '-'), bytes: bytes.length, name },
    })) } }],
  }
  const ctx = {
    effect(fn) { disposers.push(fn()) },
    sessions: { get: id => ['one', 'two'].includes(id) ? session : undefined },
    connection: { fetch: { register(route) { routes.set(route.path, route.fetch); return () => {} } } },
    get(name) {
      if (name === 'sessions') return this.sessions
      if (name === 'tools') return { register(tool) { tools.set(tool.name, tool); return () => {} } }
      if (name === 'llm') return {
        async resolveModelInfo(p, model) { return { inputModalities: model === 'vision' ? ['text', 'image'] : ['text'] } },
      }
      if (name === 'attachments') return {
        imageLimits: { maxImagesPerMessage: 3, maxImageBytes: 5000000, maxMessageImageBytes: 10000000, mediaTypes: ['image/jpeg'] },
        async *readFileStream(ref) { yield files.get(ref.name) },
        async saveImage({ data, name, mediaType }) {
          assert.equal(data.readUInt16BE(), 0xffd8)
          images.push(data)
          return { name, mediaType, bytes: data.length, width: 128, height: 72, attachmentId: 'picture-' + images.length }
        },
      }
      if (name === 'speechToText') return {
        snapshot: () => ({ providers: [{ id: 'audio-workbench-sensevoice', location: 'host-local', preparation: { phase: 'ready' } }] }),
        resolve: job => job,
        transcribe: async job => ({ text: job.audio.length > 44 ? '示例' : '' }),
      }
    },
  }
  registerTestWorkbench(ctx, { dataRoot })
  t.after(async () => {
    for (const fn of disposers.reverse()) await fn?.()
    await fs.rm(root, { force: true, recursive: true, maxRetries: 3 })
  })
  for (let n = 0; n < 100 && !tools.has('audio_workbench_view'); n++) await new Promise(r => setTimeout(r, 10))
  const run = (name, args, { id = 'one', model = 'vision', signal: abort = signal } = {}) => {
    const agent = { session: { id, requestHeader: () => ({ config: { model } }) }, options: { provider: 'demo', model: 'vision' } }
    return tools.get('audio_workbench_' + name).execute(args, { agent, signal: abort })
  }
  const meta = (args, opts) => run('read', { action: 'metadata', ...args }, opts).then(unpack)
  const view = (args, opts) => run('view', args, opts)
  const review = (body, id = 'one') => routes.get('/api/audio-workbench/voice/review')(new Request('http://dsh/?sessionId=' + id,
    { method: 'POST', body: JSON.stringify(body) }))
  return { root, dataRoot, files, tools, images, meta, view, review, run, routes }
}

test('model controls are shared between the validated session tool and panel', async t => {
  const { run, routes } = await harness(t)
  const state = unpack(await run('models', { action: 'status' }))
  assert.deepEqual(state.models, { gemma: 'cold', v5turbo: 'cold', paraformer: 'cold', nano: 'cold',
    zipformer: 'cold', 'qwen3-asr': 'cold', piper: 'cold', indextts: 'cold', midasheng: 'cold', lfm3: 'cold' })
  const route = routes.get('/api/audio-workbench/voice/models')
  const panel = await route(new Request('http://dsh/'))
  assert.deepEqual((await panel.json()).models, state.models)
  const released = unpack(await run('models', { action: 'release', model: 'idle' }))
  assert.equal(released.released.length, 0)
  await assert.rejects(run('models', { action: 'release', model: 'sensevoice' }), { code: 'model-action' })
  await assert.rejects(run('models', { action: 'release', model: 'idle' }, { id: 'missing' }))
})

test('dynamic view checks the before/after frames of a flash triggered near an 800 ms beep', codecs, async t => {
  const { root, files, meta, view } = await harness(t)
  const wav = join(root, 'tone.wav'), video = join(root, 'flash.mp4')
  await fs.writeFile(wav, beep(880))
  const mux = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i',
    "color=c=black:size=128x72:rate=20:duration=2,drawbox=x=20:y=12:w=75:h=50:color=white:t=fill:enable='gte(t,0.9)'",
    '-i', wav, '-c:v', 'mpeg4', '-threads', '1', '-c:a', 'aac', video], { windowsHide: true })
  assert.equal(mux.status, 0)
  files.set('flash.mp4', await fs.readFile(video))
  const { sourceRef } = await meta({ attachmentId: 'flash-mp4' })
  const result = unpack(await view({ sourceRef, modalities: ['frames'], dynamic: true }))
  assert.equal(result.sampling.dynamic, true)
  const check = result.motion.find(r => r.kind === 'tone')
  assert.ok(check, JSON.stringify([result.notes, result.motion]))
  assert.equal(check.afterMs, 900)
  assert.equal(check.beforeMs, 850)
  assert.ok(check.pairIncluded && check.sampled > 10)
  assert.ok(Math.abs(check.offsetMs - 100) <= 20)
  assert.ok(result.frames.some(f => f.timeMs === 900))
  assert.equal(unpack(await view({ sourceRef, dynamic: true }, { model: 'text' })).frames, undefined)
})

test('archive tool keeps one boundary event across windows and isolates attachment indexes', codecs, async t => {
  const { files, meta, run } = await harness(t)
  const samples = new Int16Array(16000 * 32)
  for (let i = 27 * 16000; i < 31 * 16000; i++) samples[i] = 9000 * Math.sin(2 * Math.PI * 900 * i / 16000)
  files.set('long.wav', pcmToWav(samples))
  const { sourceRef } = await meta({ attachmentId: 'long-wav' })
  const archive = (operation, args = {}, exec) => run('read', { action: 'archive', operation, sourceRef, ...args }, exec).then(unpack)
  const job = await archive('scan')
  assert.equal(job.total, 2)
  assert.equal(job.status, 'running')
  let state = job
  for (let i = 0; i < 50 && state.status === 'running'; i++) {
    await new Promise(resolve => setTimeout(resolve, 50))
    state = await archive('progress')
  }
  assert.equal(state.status, 'done')
  assert.equal(state.coveredMs, 32000)
  const page = await archive('timeline', { kind: 'tone' })
  assert.equal(page.hits.length, 1)
  assert.equal(page.hits[0].startMs, 27000)
  assert.equal(page.hits[0].endMs, 31000)
  const rows = unpack(await run('read', { action: 'search', sourceRef, method: 'events', query: '900 Hz' }))
  assert.deepEqual(page.hits, rows.hits)
  await assert.rejects(archive('scan'), { code: 'archive-query' })
  await assert.rejects(archive('timeline', {}, { id: 'two' }), { code: 'stale-media' })
  const other = await meta({ attachmentId: 'long-wav' }, { id: 'two' })
  assert.equal((await archive('progress', { sourceRef: other.sourceRef }, { id: 'two' })).status, 'empty')
  await assert.rejects(run('read', { action: 'search', sourceRef, method: 'sound', startMs: 0, endMs: 900 }),
    { code: 'archive-query' })
  assert.equal((await archive('clear')).status, 'empty')
  assert.equal((await archive('progress')).status, 'empty')
  files.set('long.wav', beep())
  await assert.rejects(archive('progress'), { code: 'stale-media' })
})

test('native audio and search share source checks, signed time offsets and explicit model selection', codecs, async t => {
  const { files, routes, meta, view, run } = await harness(t)
  const heard = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const data of req) chunks.push(data)
    const input = JSON.parse(Buffer.concat(chunks)).messages[0].content
    heard.push(Buffer.from(input[0].input_audio.data, 'base64'))
    const content = JSON.stringify({ summary: '高频音', observations: [
      { kind: 'tone', text: '短笛音', startMs: 300, endMs: 600 },
    ], relisten: { startMs: 200, endMs: 800 } })
    res.end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const post = (route, data) => routes.get('/api/audio-workbench/voice/' + route)(
    new Request('http://dsh/', { method: 'POST', body: JSON.stringify(data) }))
  files.set('beep.wav', beep())
  const info = await meta({ attachmentId: 'beep-wav' })
  const { sourceRef } = info
  assert.equal(info.capabilities.analysis.provider, 'off')
  assert.equal((await post('understanding', { action: 'view', sourceRef, listen: true })).status, 400)
  const settings = await post('profile', { revision: 0, understanding: 'local', localAudioPort: server.address().port })
  assert.equal(settings.status, 200)
  await view({ sourceRef, modalities: ['audio'] })
  assert.equal((await meta({ attachmentId: 'beep-wav' })).capabilities.analysis.provider, 'local')
  assert.equal(heard.length, 0)
  const output = unpack(await view({ sourceRef, startMs: 500, endMs: 1500, modalities: ['understanding', 'speakers'],
    relisten: true, question: '有没有提示音？' }))
  assert.equal(output.understanding.observations[0].startMs, 800)
  assert.equal(output.understanding.reviews[0].startMs, 700)
  assert.ok(output.scene.timeline.some(r => r.kind === 'tone' && r.source === 'dsp' && r.startMs === 800))
  assert.ok(output.notes.some(n => n.includes('未配置本机说话人模型')))
  assert.deepEqual(heard.map(b => b.length), [32044, 19244])
  assert.deepEqual(heard[0].subarray(44 + 200 * 32, 44 + 800 * 32), heard[1].subarray(44))
  const search = { action: 'search', sourceRef, query: '短笛' }
  const match = unpack(await run('read', search))
  assert.equal(match.hits[0].startMs, 800)
  await assert.rejects(run('read', search, { id: 'two' }), { code: 'stale-media' })
  files.set('beep.wav', beep(600))
  await assert.rejects(run('read', search), { code: 'stale-media' })
})

test('scene works with the engine off and digital silence never reaches a selected provider', codecs, async t => {
  const { files, meta, view, routes } = await harness(t)
  files.set('beep.wav', beep())
  const { sourceRef } = await meta({ attachmentId: 'beep-wav' })
  const measured = unpack(await view({ sourceRef, modalities: ['scene'] }))
  assert.equal(measured.understanding, undefined)
  assert.match(measured.scene.summary, /1200 Hz/)
  assert.equal(measured.scene.timeline.some(row => row.source === 'dsp'), true)
  let calls = 0
  const server = createServer((_req, res) => { calls++; res.writeHead(503); res.end() })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const settings = await routes.get('/api/audio-workbench/voice/profile')(new Request('http://dsh/', {
    method: 'POST', body: JSON.stringify({ revision: 0, understanding: 'local', localAudioPort: server.address().port }),
  }))
  assert.equal(settings.status, 200)
  const silent = unpack(await view({ sourceRef, modalities: ['understanding'], endMs: 700 }))
  assert.match(silent.scene.summary, /数字静音/)
  assert.equal(calls, 0)
  const failed = unpack(await view({ sourceRef, modalities: ['understanding'] }))
  assert.match(failed.scene.summary, /1200 Hz/)
  assert.equal(calls, 1)
  assert.ok(failed.notes.some(n => n.includes('HTTP 503')))
})

test('narrow-band tone and level evidence preserve source time and do not infer events from speech text', () => {
  const stats = measure({ pcm: beep().subarray(44), startMs: 3400, endMs: 5400 })
  assert.deepEqual(stats.tones, [{ startMs: 4200, endMs: 4500, hz: 1200 }])
  assert.equal(stats.bins[0].startMs, 3400)
  assert.equal(stats.pauses[0].startMs, 3400)
  // A short onset at a slightly different frequency must not bias the full tone.
  const wav = beep()
  for (let i = 0; i < 320; i++) wav.writeInt16LE(Math.round(8000 * Math.sin(i * 2 * Math.PI * 1210 / 16000)), 44 + (12800 + i) * 2)
  assert.equal(measure({ pcm: wav.subarray(44), startMs: 0, endMs: 2000 }).tones[0].hz, 1200)
  const quiet = measure({ pcm: Buffer.alloc(64000), startMs: 0, endMs: 2000 })
  assert.equal(quiet.peakDb, null)
  assert.deepEqual(quiet.tones, [])
})

test('short peaks are localized against source time, without labelling the cause or counting sustained tones', () => {
  const pcm = Buffer.alloc(64000)
  // Two isolated 8 ms impulses over a weak noise floor.
  for (let i = 0; i < 32000; i++) pcm.writeInt16LE((i * 73 % 41) - 20, i * 2)
  for (const onset of [345, 1204]) {
    for (let i = 0; i < 128; i++) {
      pcm.writeInt16LE(Math.round((i % 2 ? -1 : 1) * 16384 * Math.exp(-i / 55)), (onset * 16 + i) * 2)
    }
  }
  const stats = measure({ pcm, startMs: 2100, endMs: 4100 })
  assert.equal(stats.burstResolutionMs, 5)
  assert.deepEqual(stats.bursts.map(b => b.peakAtMs), [2445, 3304])
  assert.equal(stats.bursts[0].peakDb, -6)
  assert.equal(stats.burstCount, 2)
  assert.deepEqual(measure({ pcm: beep().subarray(44), startMs: 0, endMs: 2000 }).bursts, [])
  assert.deepEqual(measure({ pcm: Buffer.alloc(64000), startMs: 0, endMs: 2000 }).bursts, [])
  const repeated = Buffer.alloc(32000 * 4)
  for (let ms = 100; ms < 4000; ms += 100) repeated.writeInt16LE(18000, ms * 32)
  const many = measure({ pcm: repeated, startMs: 0, endMs: 4000 })
  assert.equal(many.bursts.length, 24)
  assert.equal(many.burstCount, 39)
})

test('measurements distinguish rising pitch, a high beep and silence without assigning emotion or speaker', () => {
  const pcm = Buffer.alloc(32000)
  for (let i = 0; i < 16000; i++) {
    const hz = i < 8000 ? 110 : 230
    pcm.writeInt16LE(Math.round(5000 * Math.sin(i * 2 * Math.PI * hz / 16000)), i * 2)
  }
  const measured = measure({ pcm, startMs: 300, endMs: 1300 })
  assert.equal(measured.pitch.p10Hz, 110)
  assert.equal(measured.pitch.p90Hz, 230)
  assert.equal(measured.bins[0].medianPitchHz, 110)
  assert.equal(measured.bins.at(-1).medianPitchHz, 230)
  assert.equal(measured.bins.at(-1).endMs, 1300)
  assert.ok(!measure({ pcm: beep().subarray(44), startMs: 0, endMs: 2000 }).pitch)
  assert.ok(!measure({ pcm: Buffer.alloc(32000), startMs: 0, endMs: 1000 }).pitch)
})

test('bounded transcript evidence never returns partial edits without marking truncation', async () => {
  const segments = Array.from({ length: 10 }, (_, i) => ({
    id: String(i), startMs: i * 1000, endMs: (i + 1) * 1000, text: '声'.repeat(2000), editedText: '音'.repeat(2000),
  }))
  const saved = { status: 'done', revision: 3, textRevision: 7, segments }
  const result = await transcriptOf({ startMs: 0, endMs: 10000 }, saved)
  assert.ok(result.truncated)
  assert.equal(result.segments.length, 4)
  assert.equal(result.segments[3].text, segments[3].editedText)
})

test('metadata and view require current-session ownership, recheck bytes and stop on cancellation', codecs, async t => {
  const { files, meta, view, review, root } = await harness(t)
  files.set('sound.wav', beep())
  await assert.rejects(meta({ attachmentId: 'other-wav' }), { code: 'attachment-not-found' })
  const info = await meta({ attachmentId: 'sound-wav' })
  assert.equal(info.hasVideo, false)
  assert.equal(info.durationMs, 2000)
  assert.equal(info.capabilities.audioToModel, false)
  assert.equal(info.capabilities.transcript, true)
  assert.ok(!JSON.stringify(info).includes(root))
  const { sourceRef } = info
  await assert.rejects(view({ sourceRef }, { id: 'two' }), { code: 'stale-media' })
  await assert.rejects(view({ sourceRef, startMs: 1300, endMs: 500 }), { code: 'bad-media-query' })
  await assert.rejects(view({ sourceRef, fps: 1000 }), { code: 'bad-media-query' })
  await assert.rejects(view({ sourceRef, modalities: ['invalid'] }), { code: 'bad-media-query' })
  await assert.rejects(view({ sourceRef, audioTrack: 42 }), { code: 'bad-media-query' })
  await assert.rejects(view({ sourceRef }, { signal: AbortSignal.abort() }), { name: 'AbortError' })
  const d = unpack(await view({ sourceRef, startMs: 500, endMs: 1500, modalities: ['audio'] }))
  assert.equal(d.audioState, 'decoded')
  assert.equal(d.measurements.tones[0].startMs, 800)
  assert.equal(d.transcript.segments[0].text, '示例')
  assert.ok(d.notes.some(s => s.includes('未配置声音事件')))
  assert.equal((await review(d.review, 'two')).status, 409)
  const response = await review(d.review)
  assert.equal(response.status, 200)
  assert.equal((await response.arrayBuffer()).byteLength, 32044)
  files.set('sound.wav', beep(800))
  await assert.rejects(view({ sourceRef }), { code: 'stale-media' })
  files.clear()
  await assert.rejects(view({ sourceRef }), { code: 'attachment-not-found' })
})

test('saved transcript is preferred with stable IDs, original text, edits and revisions', codecs, async t => {
  const { dataRoot, meta, view } = await harness(t)
  const id = randomUUID()
  const folder = recordingDir(dataRoot, id)
  await fs.mkdir(folder, { recursive: true })
  await fs.writeFile(join(folder, 'audio.wav'), beep())
  await fs.writeFile(join(folder, 'recording.json'), JSON.stringify({ id, sessionId: 'one', durationMs: 2000 }))
  await fs.writeFile(join(folder, 'transcript.json'), JSON.stringify({
    status: 'done', revision: 4, textRevision: 6, segments: [
      { id: 'a', text: '排除', startMs: 0, endMs: 750 },
      { id: 'b', text: '原话', editedText: '校对', startMs: 750, endMs: 1200 },
    ],
  }))
  const { sourceRef } = await meta({ recordingId: id })
  const output = unpack(await view({ sourceRef, startMs: 750, endMs: 1250, modalities: ['transcript'] }))
  assert.equal(output.transcript.source, 'recording')
  assert.equal(output.transcript.textRevision, 6)
  assert.deepEqual(output.transcript.segments, [{ id: 'b', startMs: 750, endMs: 1200, text: '校对', original: '原话' }])
})

test('video views send actual image blocks only to a capable route and continue on an identical time grid', codecs, async t => {
  const { root, files, meta, view, review, tools, images } = await harness(t)
  const file = join(root, 'demo.mp4')
  const make = (...extra) => {
    const res = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i',
      'testsrc2=size=128x72:rate=10:duration=4', ...extra, '-vcodec', 'mpeg4', '-threads', '1', file], { windowsHide: true })
    assert.equal(res.status, 0)
  }
  make()
  files.set('demo.mp4', await fs.readFile(file))
  const { sourceRef } = await meta({ attachmentId: 'demo-mp4' })
  const textOnly = unpack(await view({ sourceRef }, { model: 'plain' }))
  assert.equal(textOnly.audioState, 'no-track')
  assert.equal(textOnly.frames, undefined)
  assert.equal(images.length, 0)
  const first = await view({ sourceRef, startMs: 500, endMs: 3500, fps: 2 })
  const result = unpack(first)
  assert.deepEqual(result.frames.map(f => f.timeMs), [500, 1000, 1500])
  const content = tools.get('audio_workbench_view').output.render({}, first)
  assert.equal(content.filter(b => b.type === 'image').length, 3)
  assert.equal(content[2].attachment.mediaType, 'image/jpeg')
  assert.ok(!first.details.includes('base64'))
  const second = unpack(await view({ sourceRef, cursor: result.nextCursor }))
  assert.equal(second.startMs, result.endMs)
  assert.deepEqual(second.frames.map(f => f.timeMs), [2000, 2500, 3000])
  assert.equal(second.nextCursor, undefined)
  await assert.rejects(view({ sourceRef, cursor: result.nextCursor + 'x' }), { code: 'stale-media' })
  make('-itsoffset', '1.5', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono:d=2', '-c:a', 'aac')
  files.set('offset.mp4', await fs.readFile(file))
  const offset = await meta({ attachmentId: 'offset-mp4' })
  assert.ok(offset.tracks[1].startMs > 1300)
  const part = { sourceRef: offset.sourceRef, modalities: ['measurements'] }
  const outside = unpack(await view({ ...part, endMs: 900 }))
  assert.equal(outside.audioState, 'outside-track')
  const movie = await review({ ...outside.review, video: true })
  assert.equal(movie.status, 200)
  assert.match(movie.headers.get('content-type'), /^video\/mp4/)
  assert.ok((await movie.arrayBuffer()).byteLength > 500)
  const silence = unpack(await view({ ...part, endMs: 2200 }))
  assert.equal(silence.audioState, 'silent')
  assert.equal(silence.audioRange.startMs, offset.tracks[1].startMs)
  assert.equal((await review(silence.review)).status, 200)
})

test('one picture track with two soundtracks returns matching frame times and distinct audio evidence', codecs, async t => {
  const { root, files, meta, view, review, images } = await harness(t)
  const video = join(root, 'two-tracks.mp4')
  const high = join(root, 'high.wav'), low = join(root, 'low.wav')
  await fs.writeFile(high, beep(1200))
  await fs.writeFile(low, beep(800))
  const mux = spawnSync('ffmpeg', [
    '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=size=128x72:rate=10:duration=2',
    '-i', high, '-i', low, '-map', '0:v', '-map', '1:a', '-map', '2:a',
    '-c:v', 'mpeg4', '-threads', '1', '-c:a', 'aac', video,
  ], { windowsHide: true })
  assert.equal(mux.status, 0)
  files.set('dual.mp4', await fs.readFile(video))
  const { sourceRef, tracks } = await meta({ attachmentId: 'dual-mp4' })
  const audiotracks = tracks.filter(s => s.type === 'audio').map(s => s.index)
  assert.equal(audiotracks.length, 2)
  const sample = { sourceRef, startMs: 300, endMs: 1800, modalities: ['frames', 'audio'], fps: 2 }
  const views = []
  for (const [n, audioTrack] of audiotracks.entries()) {
    const result = unpack(await view({ ...sample, audioTrack }))
    assert.equal(result.audioState, 'decoded')
    assert.equal(result.audioTrack, audioTrack)
    assert.equal(result.audioToModel, false)
    assert.equal(result.review.audioTrack, audioTrack)
    assert.ok(result.transcript?.segments.length > 0)
    const expectedHz = n === 0 ? 1200 : 800
    const tone = result.measurements.tones.find(item => Math.abs(item.hz - expectedHz) < 4)
    assert.ok(tone && Math.abs(tone.startMs - 800) <= 40 && Math.abs(tone.endMs - 1100) <= 40)
    const response = await review(result.review)
    assert.equal(response.status, 200)
    const wav = Buffer.from(await response.arrayBuffer())
    assert.equal(wav.length, 1500 * 32 + 44)
    const heard = measure({ pcm: wav.subarray(44), startMs: 300, endMs: 1800 })
    assert.deepEqual(heard.tones, result.measurements.tones)
    views.push(result)
  }
  assert.equal(images.length, 6)
  for (let i = 0; i < 3; i++) assert.ok(images[i].equals(images[i + 3]))
  assert.deepEqual(views[0].frames, views[1].frames)
  assert.notDeepEqual(views[0].measurements.tones, views[1].measurements.tones)
})

test('video preview preserves a 1600 ms picture change and a 344 ms pulse across AAC priming', codecs, async t => {
  const { root, files, meta, review } = await harness(t)
  function ffmpeg(args) {
    const result = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', ...args], { windowsHide: true })
    assert.equal(result.status, 0)
    return result.stdout
  }
  const pcm = new Int16Array(32000)
  for (let i = 0; i < 120; i++) pcm[344 * 16 + i] = Math.round(20000 * Math.sin(i * 2 * Math.PI * 1300 / 16000))
  const pulse = join(root, 'pulse.wav'), movie = join(root, 'switch.mp4')
  await fs.writeFile(pulse, pcmToWav(pcm))
  ffmpeg(['-f', 'lavfi', '-i', "color=c=black:s=160x90:r=25:d=2,drawbox=c=white:t=fill:enable='gte(t,1.6)'",
    '-i', pulse, '-c:v', 'mpeg4', '-threads', '1', '-c:a', 'aac', movie])
  files.set('change.mp4', await fs.readFile(movie))
  const { sourceRef } = await meta({ attachmentId: 'change-mp4' })
  for (const startMs of [0, 300]) {
    const response = await review({ sourceRef, startMs, endMs: 2000, video: true })
    assert.equal(response.status, 200)
    const preview = join(root, 'preview-' + startMs + '.mp4')
    await fs.writeFile(preview, Buffer.from(await response.arrayBuffer()))
    const timing = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
      'frame=pts_time', '-of', 'json', preview], { windowsHide: true })
    assert.equal(timing.status, 0)
    const pts = JSON.parse(timing.stdout).frames.map(f => Math.round(1000 * Number(f.pts_time)))
    const levels = ffmpeg(['-i', preview, '-an', '-vf', 'scale=1:1,format=gray', '-fps_mode', 'passthrough',
      '-threads', '1', '-f', 'rawvideo', 'pipe:1'])
    const changed = levels.findIndex(v => v > 150)
    assert.ok(changed > 0 && pts[changed - 1] < 1600 - startMs)
    assert.equal(pts[changed], 1600 - startMs)
    const sound = ffmpeg(['-copyts', '-i', preview, '-vn', '-af', 'aresample=16000:async=1:first_pts=0',
      '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'])
    const index = new Int16Array(sound.buffer, sound.byteOffset, sound.length / 2).findIndex(v => Math.abs(v) > 5000)
    assert.ok(Math.abs(index / 16 + startMs - 344) <= 1, 'the decoded pulse must stay within 1 ms')
  }
})
