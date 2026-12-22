import assert from 'node:assert/strict'
import test from 'node:test'
import { buildScene, digitalSilence, reviewPlan } from '../host/media-scene.js'
import { listenToClip } from '../host/audio-understanding.js'
import { measure } from '../host/media-evidence.js'
import { createMediaIndex } from '../host/media-index.js'

const profile = { get: async revision => assert.equal(revision, 7) }
const settings = { revision: 7, understanding: 'local', localAudioPort: 18000, localAudioModel: 'local' }
const signal = new AbortController().signal
const first = { summary: '没有明显的非人声', observations: [] }
function segment(a, b, text) {
  return { startMs: a, endMs: b, text }
}
function fixture(sound = true) {
  const pcm = Buffer.alloc(8000 * 32)
  const add = (a, b, hz) => {
    for (let i = a * 16; i < b * 16; i++) pcm.writeInt16LE(Math.round(9100 * Math.sin(i * Math.PI * hz / 8000)), 2 * i)
  }
  add(100, 3800, 160)
  add(6200, 7850, 185)
  if (sound) { add(4200, 4600, 880); add(4900, 5500, 660) }
  const clip = { pcm, startMs: 10000, endMs: 18000 }
  const details = {
    measurements: measure(clip),
    transcript: { segments: [{ id: 'a', ...segment(10000, 15700, '前一句') }, { id: 'b', ...segment(15960, 18000, '后一句') }] },
    speakers: { turns: [
      { startMs: 10100, endMs: 13997, speaker: 'S1' },
      { startMs: 10300, endMs: 11200, speaker: 'S2' },
      { startMs: 16106, endMs: 17900, speaker: 'S1' },
    ], overlaps: [] },
    frames: [{ timeMs: 10000 }, { timeMs: 14400 }],
  }
  return { clip, details }
}
const result = answer => Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }] })

test('evidence distinguishes a speech gap from quiet, links adjacent words, and uses source time', () => {
  for (const sound of [false, true]) {
    const { clip, details } = fixture(sound)
    details.understanding = first
    const scene = buildScene(clip, details)
    assert.equal(scene.relations.length, 1)
    const [gap] = scene.relations
    assert.equal(gap.kind, sound ? 'sound-in-gap' : 'quiet-gap')
    assert.deepEqual([gap.startMs, gap.endMs, gap.before.segmentId, gap.after.segmentId], [13997, 16106, 'a', 'b'])
    assert.deepEqual(gap.sounds, sound ? [14200, 14900] : [])
    assert.equal(scene.conflicts.length, sound ? 2 : 0)
    assert.ok(scene.timeline.every((r, i) => !i || scene.timeline[i - 1].startMs <= r.startMs))
    assert.equal(scene.timeline.filter(r => r.kind === 'frame').length, 2)
    assert.equal(reviewPlan(clip, details, first).length, sound ? 1 : 0)
    assert.equal(digitalSilence(clip, { startMs: 14000, endMs: 16000 }), !sound)
  }
})

test('review follows missing evidence even with no model request, groups close tones, and restores source time', async () => {
  const { clip, details } = fixture()
  details.events = { windows: [{ startMs: 12000, endMs: 16000, labels: [{ label: 'Dial tone', score: 0.48 }] }] }
  const sent = []
  const transport = async (url, options) => {
    const parts = JSON.parse(options.body).messages[0].content
    const pcm = Buffer.from(parts[0].input_audio.data, 'base64').subarray(44)
    sent.push(pcm)
    assert.doesNotMatch(parts[1].text, /880|660|Dial tone|前一句|后一句/)
    return result(sent.length === 1 ? first : { summary: '有音调', observations: [
      { kind: 'tone', ...segment(200, 600, '第一个声音') },
    ], relisten: { startMs: 200, endMs: 400 } })
  }
  const options = { question: '听到了什么', relisten: true, evidence: details }
  details.understanding = await listenToClip(profile, settings, clip, options, signal, transport)
  assert.equal(sent.length, 2)
  assert.deepEqual(sent[1], clip.pcm.subarray(4000 * 32, 5700 * 32))
  const scene = buildScene(clip, details)
  assert.equal(scene.timeline.find(r => r.source === 'review').startMs, 14200)
  assert.deepEqual(scene.conflicts.map(i => i.status), ['confirmed', 'unresolved'])
  assert.deepEqual(scene.relations[0].labels, ['Dial tone'])
  assert.match(scene.summary, /880、660 Hz/)
  assert.doesNotMatch(scene.summary, /拨号|导致|门铃/)
  const index = createMediaIndex({})
  index.remember({ ...details, sourceRef: 'r', audioTrack: 0, scene })
  assert.equal((await index.search({ sourceRef: 'r' }, 0, { query: '没有明显' })).hits.length, 0)
  assert.equal((await index.search({ sourceRef: 'r' }, 0, { query: '发言间隙' })).hits[0].startMs, 13997)
})

test('LFM3 asks once in plain language and keeps measured tones without reporting missing model markers', async () => {
  const { clip, details } = fixture()
  const sent = []
  const question = '停顿里能听到什么？'
  const read = async (url, options) => {
    sent.push({ url, body: JSON.parse(options.body) })
    return Response.json({ choices: [{ message: { content: '  两声提示音。\n先高后低。  ', reasoning_content: 'internal' } }] })
  }
  const understanding = await listenToClip(profile, { ...settings, understanding: 'lfm3' }, clip,
    { question, relisten: true, evidence: details }, signal, read)
  assert.equal(sent.length, 1)
  const [{ url, body }] = sent
  assert.equal(url, 'managed:lfm3')
  assert.equal(body.response_format, undefined)
  const [audio, prompt] = body.messages[0].content
  assert.deepEqual(Buffer.from(audio.input_audio.data, 'base64').subarray(44), clip.pcm)
  assert.ok(prompt.text.includes(question))
  assert.doesNotMatch(prompt.text, /简短回答|声音描述|observations|relisten|前一句|后一句|880|660/)
  assert.deepEqual([understanding.startMs, understanding.endMs], [clip.startMs, clip.endMs])
  assert.equal(understanding.summary, '两声提示音。 先高后低。')
  assert.deepEqual(understanding.observations, [])
  assert.deepEqual(understanding.reviews, [])
  const scene = buildScene(clip, { ...details, understanding })
  assert.deepEqual(scene.conflicts, [])
  assert.deepEqual(scene.relations[0].sounds, [14200, 14900])
  assert.match(scene.summary, /880、660 Hz/)
})

test('managed review constrains output and checks unexpected speech inside a detected gap', async () => {
  const { clip, details } = fixture()
  for (const engine of ['gemma', 'local']) {
    let calls = 0
    const formats = []
    const read = async (_, options) => {
      formats.push(JSON.parse(options.body).response_format)
      if (++calls === 1) return result(first)
      return result({ summary: '有声音', observations: [{ kind: 'speech', ...segment(0, 1700, '人声') }] })
    }
    const understanding = await listenToClip(profile, { ...settings, understanding: engine }, clip,
      { relisten: true, evidence: details }, signal, read)
    assert.equal(formats[0], undefined)
    assert.equal(formats[1]?.type, engine === 'gemma' ? 'json_schema' : undefined)
    const scene = buildScene(clip, { ...details, understanding })
    assert.ok(scene.conflicts.some(i => i.kind === 'speech' && i.status === 'unresolved'))
  }
})

test('opt-out prevents extra calls and a failed check preserves the first pass', async () => {
  const { clip, details } = fixture()
  for (const relisten of [false, true]) {
    let calls = 0
    const read = async () => ++calls === 1 ? result(first) : new Response('private', { status: 500 })
    const understanding = await listenToClip(profile, settings, clip, { relisten, evidence: details }, signal, read)
    assert.equal(calls, relisten ? 2 : 1)
    assert.equal(understanding.summary, first.summary)
    assert.ok(!JSON.stringify(understanding).includes('private'))
    const scene = buildScene(clip, { ...details, understanding })
    assert.ok(scene.conflicts.every(c => c.status === (relisten ? 'failed' : 'not-reviewed')))
  }
})

test('review budget, duplicate suppression, and CED and overlapping voices as fallback triggers', () => {
  const clip = { startMs: 2500, endMs: 62500, pcm: Buffer.alloc(60000 * 32, 1) }
  const details = { measurements: { tones: [], bursts: [], pauses: [] }, events: { windows: [
    { startMs: 3000, endMs: 7000, labels: [{ label: 'Speech', score: 0.92 }, { label: 'Music', score: 0.5 }] },
    { startMs: 5000, endMs: 9000, labels: [{ label: 'Music', score: 0.58 }] },
  ] } }
  assert.deepEqual(reviewPlan(clip, details, first).map(r => r.trigger), ['ced'])
  details.speakers = { overlaps: [{ startMs: 17000, endMs: 28600 }], turns: [] }
  const planned = reviewPlan(clip, details, { ...first, relisten: { startMs: 18000, endMs: 21000 } })
  assert.deepEqual(planned.map(r => r.trigger), ['speakers', 'ced'])
  assert.ok(planned.every(r => r.startMs >= 2500 && r.endMs <= 62500))
  assert.ok(planned.reduce((n, r) => n + r.endMs - r.startMs, 0) <= 15000)
  assert.equal(reviewPlan(clip, details, { ...first, observations: [
    { kind: 'overlap', ...segment(18000, 21000, '重叠') },
    { kind: 'music', ...segment(5400, 5800, '音乐') },
  ] }).length, 0)
})

test('zero PCM contradicts a positive sound label and must never be re-sent', () => {
  const { clip, details } = fixture(false)
  const portion = { startMs: 14000, endMs: 16000 }
  const model = { ...first, relisten: portion, observations: [{ ...portion, kind: 'music', text: '背景音乐' }] }
  const scene = buildScene(clip, { ...details, understanding: model })
  assert.equal(scene.conflicts[0].status, 'rejected')
  assert.deepEqual(reviewPlan(clip, details, model), [])
})

test('abort during an automatic review is propagated, not converted to evidence', async () => {
  const { clip, details } = fixture()
  const ctrl = new AbortController()
  let calls = 0
  await assert.rejects(listenToClip(profile, settings, clip, { relisten: true, evidence: details },
    ctrl.signal, async () => {
      if (++calls === 2) ctrl.abort()
      return result(first)
    }), { name: 'AbortError' })
  assert.equal(calls, 2)
})
