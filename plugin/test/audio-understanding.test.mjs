import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createVoiceProfile } from '../host/voice-profile.js'
import { audioStatus, listenToClip, liveCues, parseListening } from '../host/audio-understanding.js'
import { createMediaIndex, speakerTimeline } from '../host/media-index.js'
import { alignSounds } from '../host/media-view.js'
import { pcmToWav } from '../host/speech.js'

const clip = { startMs: 10000, endMs: 12000, pcm: Buffer.alloc(64000, 1) }
const signal = new AbortController().signal
const answer = { summary: '可能有一声短响', observations: [
  { startMs: 100, endMs: 300, kind: 'background', text: '短响' },
  { startMs: -40, endMs: 240, kind: 'noise', text: '越界' },
  { startMs: 0, endMs: 3000, kind: 'noise', text: '越界' },
], relisten: { startMs: 30, endMs: 470 } }

async function fixture(t) {
  const bootstrap = await mkdtemp(join(tmpdir(), 'realvoice-listen-'))
  t.after(() => rm(bootstrap, { recursive: true, force: true }))
  await writeFile(join(bootstrap, 'realvoice.json'), '{}')
  return { profile: createVoiceProfile({ bootstrap }), store: { bootstrap } }
}

test('audio engines are opt-in, limit local endpoints, and never silently switch', async t => {
  const { profile } = await fixture(t)
  const initial = await profile.get()
  assert.equal(audioStatus(initial).configured, false)
  assert.equal(initial.liveSounds, false)
  await assert.rejects(profile.update({ revision: 0, localAudioPort: -1 }), { code: 'invalid-voice-profile' })
  await assert.rejects(profile.update({ revision: 0, localAudioModel: '\nbad' }), { code: 'invalid-voice-profile' })
  await assert.rejects(listenToClip(profile, initial, clip, {}, signal), { code: 'audio-unconfigured' })
  await assert.rejects(profile.update({ revision: 0, understanding: 'remote' }), { code: 'invalid-voice-profile' })
  assert.equal((await profile.get()).understanding, 'off')
})

test('local request uses selected WAV and a validated model request without recursive re-listening', async t => {
  const { profile } = await fixture(t)
  const settings = await profile.update({ revision: 0, understanding: 'local', localAudioPort: 19276 })
  const calls = []
  const transport = async (url, options) => {
    const req = JSON.parse(options.body)
    const audio = req.messages[0].content[0].input_audio
    calls.push({ url, length: Buffer.from(audio.data, 'base64').length, auth: options.headers.authorization, redirect: options.redirect })
    return Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }] })
  }
  const result = await listenToClip(profile, settings, clip, { relisten: true }, signal, transport)
  assert.deepEqual(calls.map(x => x.length), [64044, 14124])
  assert.ok(calls.every(c => c.url === 'http://127.0.0.1:19276/v1/chat/completions' && !c.auth && c.redirect === 'error'))
  assert.equal(result.observations.length, 1)
  assert.equal(result.observations[0].startMs, 10100)
  assert.equal(result.reviews[0].observations[0].startMs, 10130)
  assert.equal(result.reviews[0].relisten, undefined)
  await listenToClip(profile, settings, clip, {}, signal, transport)
  assert.equal(calls.length, 3)
  const escaped = { ...answer, relisten: { startMs: 0, endMs: 2001 } }
  assert.equal(parseListening(JSON.stringify(escaped), clip).relisten, undefined)
  assert.throws(() => parseListening('invalid', clip), { code: 'audio-format' })
  await assert.rejects(listenToClip(profile, settings, clip, {}, signal,
    async () => new Response('sensitive', { status: 503 })), error => error.code === 'audio-provider' && !error.message.includes('sensitive'))
  await assert.rejects(listenToClip(profile, settings, clip, {}, AbortSignal.abort(), transport), { name: 'AbortError' })
})

test('LFM3 rejects missing answers and schema echoes without using reasoning text', async t => {
  const { profile } = await fixture(t)
  const settings = await profile.update({ revision: 0, understanding: 'lfm3' })
  for (const content of ['', '   ', null, undefined, { summary: 'invalid' }, '{"summary":"简短回答","observations":[]}']) {
    const transport = async () => Response.json({ choices: [{ finish_reason: 'length',
      message: { content, reasoning_content: 'internal' } }] })
    await assert.rejects(listenToClip(profile, settings, clip, { relisten: false }, signal, transport),
      error => error.code === 'audio-empty' && !error.message.includes('internal'))
  }
  const read = async () => Response.json({ choices: [{ message: { content: 'A'.repeat(900) } }] })
  assert.equal((await listenToClip(profile, settings, clip, {}, signal, read)).summary.length, 800)
})

test('LFM3 live cues still use the fixed choices and never forward free text', async t => {
  const { profile } = await fixture(t)
  const settings = await profile.update({ revision: 0, understanding: 'lfm3', liveSounds: true })
  const wav = pcmToWav(new Int16Array(16000).fill(1000))
  for (const content of ['B', 'arbitrary free text']) {
    let request
    const use = (_, read) => read(async (url, options) => {
      request = JSON.parse(options.body)
      return Response.json({ choices: [{ message: { content } }] })
    })
    const response = await liveCues(profile, settings, wav, signal, { use })
    assert.equal(request.max_tokens, 8)
    assert.equal(request.response_format, undefined)
    assert.match(request.messages[0].content[1].text, /只输出一个字母/)
    assert.equal(response.cues.includes('可能有音乐'), content === 'B')
    assert.equal(!!response.warning, content !== 'B')
    assert.doesNotMatch(JSON.stringify(response), /arbitrary free text/)
  }
})

test('managed Gemma uses the local worker and stops before re-listening if settings change', async t => {
  const { profile } = await fixture(t)
  const settings = await profile.update({ revision: 0, understanding: 'gemma' })
  const calls = []
  const transport = async (url, options) => {
    calls.push(url)
    const request = JSON.parse(options.body)
    assert.equal(request.model, 'Gemma 4 E2B')
    assert.equal(request.messages[0].content[0].input_audio.format, 'wav')
    assert.equal(options.headers.authorization, undefined)
    return Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }] })
  }
  const result = await listenToClip(profile, settings, clip, {}, signal, transport)
  assert.equal(result.summary, answer.summary)
  assert.equal(result.provider, 'gemma')
  await assert.rejects(listenToClip(profile, settings, clip, { relisten: true }, signal, async (...args) => {
    const response = await transport(...args)
    await profile.update({ revision: settings.revision, understanding: 'off' })
    return response
  }), { code: 'voice-profile-changed' })
  assert.deepEqual(calls, ['managed:gemma', 'managed:gemma'])
})

test('speaker turns link to saved segments with anonymous clip-local IDs and frame bounds', () => {
  const speakers = speakerTimeline([[0, 1000, 7], [430, 1700, 3], [1750, 2050, 7]], clip,
    [{ id: 'one', startMs: 10000, endMs: 10200 }])
  assert.deepEqual(speakers.turns.map(s => s.speaker), ['S1', 'S2', 'S1'])
  assert.equal(speakers.turns[2].endMs, 12000)
  assert.deepEqual(speakers.turns[0].segmentIds, ['one'])
  assert.deepEqual(speakers.overlaps, [{ startMs: 10430, endMs: 11000, speakers: ['S1', 'S2'] }])
  const sync = alignSounds({ speakers, frames: [{ timeMs: 10400 }, { timeMs: 10500 }] })
  assert.deepEqual(sync, [{ kind: 'overlap', timeMs: 10430, beforeMs: 10400, afterMs: 10500 }])
})

test('search indexes corrected text and reviewed events without leaking across tracks or revisions', async t => {
  const { store } = await fixture(t)
  const index = createMediaIndex(store)
  const source = { sourceRef: 'one', signal, saved: { status: 'done', revision: 2, textRevision: 5,
    segments: [{ id: 'x', startMs: 0, endMs: 900, text: '原话', editedText: '更新' }] } }
  const find = async (query, track = 0) => (await index.search(source, track, { query })).hits
  index.remember({ sourceRef: 'one', audioTrack: 0, understanding: parseListening(JSON.stringify(answer), clip) }, source.saved)
  assert.equal((await find('短响')).find(item => item.kind === 'background').startMs, 10100)
  assert.equal((await find('短响', 1)).length, 0)
  assert.equal((await find('原话')).length, 0)
  assert.equal((await find('更新'))[0].segmentId, 'x')
  source.saved.textRevision++
  assert.equal((await find('短响')).length, 0)
  await assert.rejects(index.search(source, 0, { query: '词', method: 'semantic' }), { code: 'no-embedding' })
  await assert.rejects(index.search(source, 0, { query: ' ', method: 'keyword' }), { code: 'bad-media-search' })
  source.saved.segments = Array.from({ length: 530 }, (_, i) => ({ id: String(i), text: '词', startMs: i, endMs: i + 1 }))
  const first = await index.search(source, 0, { query: '词' })
  const next = await index.search(source, 0, { query: '词', cursor: first.nextCursor })
  assert.equal(first.nextCursor, 8)
  assert.equal(next.hits[0].segmentId, '8')
  const last = await index.search(source, 0, { query: '词', cursor: 512, limit: 20 })
  assert.equal(last.scanned, 18)
  assert.equal(last.hits[0].segmentId, '512')
  assert.equal(last.nextCursor, undefined)
})

test('live sound hints use DSP alone when understanding is off', async t => {
  const { profile } = await fixture(t)
  const settings = await profile.update({ revision: 0, liveSounds: true })
  const tone = Int16Array.from({ length: 16000 }, (_, i) => Math.sin(2 * Math.PI * 1000 * i / 16000) * 7200)
  const result = await liveCues(profile, settings, pcmToWav(tone), signal)
  assert.deepEqual(result.cues, ['稳定音调'])
})
