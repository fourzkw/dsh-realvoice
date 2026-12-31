import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createCore } from '../host/core.js'
import { pcmToWav } from '../host/speech.js'
import { recordingDir } from '../host/storage.js'
import { importUpload } from '../host/recording-import.js'
import { createWeb } from '../web/server.js'
import { createRuntime } from '../mcp/tools.js'
import { changeVoice, pinVoice, coverChoices, prepareVoice, voiceLibrary } from '../host/studio-voices.js'

const root = '/api/audio-workbench'
const media = ['ffmpeg', 'ffprobe'].every(bin => spawnSync(bin, ['-version'], { windowsHide: true }).status === 0)
const wav = () => pcmToWav(Int16Array.from({ length: 32_000 }, (_, i) => 3400 * Math.sin(i / 8)))

async function fixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'rv-web-'))
  let clock = 1_000_000
  const core = createCore({ dataRoot: home, shared: true })
  const web = createWeb(core, 'test', () => clock)
  t.after(async () => {
    await web.dispose()
    await core.dispose()
    await fs.rm(home, { recursive: true, force: true, maxRetries: 3 })
  })
  return { home, web, core, advance: ms => { clock += ms } }
}

function redeem(link, origin) {
  const { origin: url, hash } = new URL(link)
  return fetch(url + '/session', {
    method: 'POST', headers: { origin: origin || url, 'x-realvoice-ticket': hash.slice(1) },
  })
}

async function authenticate(link) {
  const { origin } = new URL(link)
  const response = await redeem(link)
  assert.equal(response.status, 200)
  const auth = await response.json()
  const api = (path, options = {}) => fetch(origin + root + path,
    { ...options, headers: { authorization: 'Bearer ' + auth.access, origin, ...options.headers } })
  const read = (path, init) => fetch(origin + '/media/' + auth.media + path, init)
  return { api, read, auth }
}

test('Web links are short lived, one use and bound to a local origin', async t => {
  const { web, advance } = await fixture(t)
  assert.equal(web.isBusy(), false)
  const { url, expiresInSeconds, target } = await web.open({ page: 'voices' })
  assert.deepEqual(target, { page: 'voices' })
  const { origin, hostname, search } = new URL(url)
  assert.equal(hostname, '127.0.0.1')
  assert.equal(search, '')
  assert.equal(web.isBusy(), false, 'an unused launch link must not block a restart')
  const shell = await fetch(origin)
  assert.equal(shell.headers.get('referrer-policy'), 'no-referrer')
  assert.ok(shell.headers.get('content-security-policy').includes("connect-src 'self'"))
  const ancestors = shell.headers.get('content-security-policy').split(';').map(s => s.trim()).find(s => s.startsWith('frame-ancestors '))
  assert.equal(ancestors, "frame-ancestors 'self' http://127.0.0.1:* http://localhost:* dsh-app://app")
  assert.equal((await redeem(url, 'dsh-app://app')).status, 403, 'Desktop may embed but cannot redeem tickets on the parent origin')
  assert.match(await shell.text(), /<title>RealVoice<\/title>/)
  assert.equal((await fetch(origin + root + '/recordings')).status, 401)
  assert.equal((await fetch(origin + '/host/core.js')).status, 401)
  for (const name of ['index', 'client.voice', 'client.harness']) {
    assert.equal((await fetch(origin + '/client/' + name + '.js')).status, 401)
  }
  assert.equal((await fetch(origin + '/client/client.ui.js')).status, 200)
  assert.equal((await redeem(url, 'http://localhost:9999')).status, 403)
  const { api, read, auth } = await authenticate(url)
  assert.equal(auth.page, 'voices')
  assert.equal((await redeem(url)).status, 401)
  assert.equal((await api('/settings')).status, 200)
  assert.equal((await api('/settings', { headers: { origin: 'https://example.org' } })).status, 403)
  assert.equal((await read('/settings')).status, 401)
  assert.equal((await read('/audio', { method: 'POST', headers: { origin } })).status, 401)
  assert.equal((await api('/session-audio?sessionId=untrusted')).status, 404)
  assert.equal((await api('/studio/state?sessionId=untrusted')).status, 404)
  assert.equal((await api('/voice/native')).status, 404)
  assert.equal((await api('/settings', { method: 'POST', body: JSON.stringify({ dataDir: os.tmpdir() }) })).status, 403)
  const badHost = await new Promise((resolve, reject) => http.get(origin,
    { headers: { Host: 'untrusted.invalid' } }, res => { res.resume(); resolve(res.statusCode) }).on('error', reject))
  assert.equal(badHost, 403)
  const expired = await web.open()
  advance(expiresInSeconds * 1000 + 1)
  assert.equal((await redeem(expired.url)).status, 401)
  assert.equal(web.isBusy(), false)
  advance(30 * 60_000)
  assert.equal((await api('/health')).status, 401)
})

test('Browser import, scoped media playback and byte ranges work without a DSH host', async t => {
  const { web } = await fixture(t)
  const { api, read } = await authenticate((await web.open()).url)
  const audio = wav()
  const response = await api('/recordings/import?title=check', {
    method: 'POST', headers: { 'content-type': 'audio/wav' }, body: audio,
  })
  assert.equal(response.status, 201)
  const { id } = await response.json()
  const route = '/audio?id=' + id
  const head = await read(route, { method: 'HEAD' })
  assert.equal(Number(head.headers.get('content-length')), audio.byteLength)
  const range = await read(route, { headers: { Range: 'bytes=30-81' } })
  assert.equal(range.status, 206)
  assert.equal(range.headers.get('content-range'), 'bytes 30-81/' + audio.length)
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), audio.subarray(30, 82))
  const clip = await read(route + '&fromMs=100&toMs=600')
  assert.equal((await clip.arrayBuffer()).byteLength, 44 + 16000)
  const list = await (await api('/recordings')).json()
  assert.equal(list.recordings[0].title, 'check')
  assert.equal(list.recordings[0].id, id)
})

test('Browser and MCP see each other’s assets and projects in a single library', { skip: !media }, async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'rv-shared-'))
  const runtime = await createRuntime(home, 'test')
  t.after(async () => {
    await runtime.dispose()
    await fs.rm(home, { recursive: true, force: true, maxRetries: 3 })
  })
  const call = (name, args = {}) => runtime.execute('realvoice_' + name, args, AbortSignal.timeout(20_000))
  const { api, read } = await authenticate((await call('open_workbench')).url)
  const revision = async () => (await (await api('/health')).json()).revision
  const initial = await revision()
  const audio = wav()
  const upload = await api('/studio/upload?name=one.wav', { method: 'POST', body: audio })
  assert.equal(upload.status, 200)
  const { id } = await upload.json()
  assert.equal((await call('library')).items[0].id, id)
  assert.equal(await revision(), initial + 1)
  assert.equal((await call('analyze', { assetId: id })).durationMs, 2000)
  const { workspace } = await call('status')
  const second = audio.subarray()
  second[125]++
  await fs.writeFile(path.join(workspace, 'new.wav'), second)
  const imported = await call('import', { name: 'new.wav' })
  assert.notEqual(imported.id, id)
  assert.equal(await revision(), initial + 2)
  const state = await (await api('/studio/state')).json()
  assert.ok(state.assets.some(item => item.id === imported.id))
  const back = await read('/studio/audio?id=' + imported.id)
  assert.equal(back.status, 200)
  assert.deepEqual(Buffer.from(await back.arrayBuffer()), second)
  const save = await api('/studio/save', { method: 'POST', body: JSON.stringify({
    expectedRevision: 0, sourceId: id, input: 'song', title: 'Shared',
  }) })
  assert.equal(save.status, 200)
  const { items } = await call('library', { kind: 'projects' })
  assert.equal(items.length, 1)
  const opened = await authenticate((await call('open_workbench', { projectId: items[0].id })).url)
  assert.equal(opened.auth.projectId, items[0].id)
  await assert.rejects(call('open_workbench', { projectId: 'foreign' }), { code: 'studio-project' })
})

async function waitForStatus(get, status) {
  const end = Date.now() + 10_000
  do {
    const task = await get()
    if (task.status === status) return task
    assert.ok(['running', 'cancelling'].includes(task.status), 'Unexpected task state ' + task.status)
    await new Promise(resolve => setTimeout(resolve, 25))
  } while (Date.now() < end)
  assert.fail('Timed out waiting for ' + status)
}

test('Web and MCP share review copies, cancellation, edits, exports and committed history', { skip: !media }, async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'rv-review-'))
  let runtime = await createRuntime(home, 'test')
  let pause = true
  const received = Promise.withResolvers()
  const local = http.createServer(async (req, res) => {
    for await (const _ of req) {}
    received.resolve()
    if (pause) return
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ text: '初稿' }))
  })
  t.after(async () => {
    local.closeAllConnections()
    local.close()
    await runtime.dispose()
    await fs.rm(home, { recursive: true, force: true, maxRetries: 3 })
  })
  await new Promise((resolve, reject) => local.once('error', reject).listen(0, '127.0.0.1', resolve))
  const call = (name, args = {}) => runtime.execute('realvoice_' + name, args, AbortSignal.timeout(15_000))
  const { api, read } = await authenticate((await call('open_workbench')).url)
  const post = (route, data) => api('/' + route, { method: 'POST', body: JSON.stringify(data) })
  const { settings } = await (await api('/voice/profile')).json()
  const configured = await post('voice/profile', { revision: settings.revision, localAsrPort: local.address().port, localAsrModel: 'test' })
  assert.equal(configured.status, 200)
  const { id: assetId } = await (await api('/studio/upload?name=review.wav', { method: 'POST', body: wav() })).json()
  assert.equal((await post('studio/recording', { assetId: {} })).status, 400)
  const [a, b] = await Promise.all([1, 2].map(async () => {
    const response = await post('studio/recording', { assetId })
    assert.equal(response.status, 200)
    return response.json()
  }))
  assert.equal(a.sampleRate, 16000)
  assert.equal(a.id, b.id)
  const recordingId = a.id
  assert.equal((await call('import', { assetId })).recordingId, recordingId)
  await assert.rejects(call('import', { assetId, recordingId }), { code: 'invalid-arguments' })
  await assert.rejects(call('analyze', { assetId, mode: 'scene' }), { code: 'recording' })
  const meter = await call('analyze', { recordingId, startMs: 100, endMs: 500 })
  assert.equal(meter.startMs, 100)
  assert.equal(meter.endMs, 500)
  assert.equal(meter.audioState, 'decoded')
  assert.ok(meter.measurements)
  assert.ok(!meter.review && !meter.sourceRef)
  const models = await call('models')
  assert.equal(models.speech.find(item => item.id === 'local-asr').configured, true)
  assert.ok(models.analysis.models.some(item => item.id === 'midasheng'))
  assert.ok(models.studioModels.some(item => item.id === 'soulx'))
  assert.ok(!JSON.stringify(models).includes(JSON.stringify(home).slice(1, -1)))
  const lookup = { id: recordingId, kind: 'transcribe' }
  const first = await call('transcribe', { assetId, save: true, engine: 'local-asr' })
  assert.equal(first.recordingId, recordingId)
  const active = await call('task', lookup)
  assert.ok(active.requestId)
  assert.equal(active.requestId, first.requestId)
  const cancel = { ...lookup, cancel: true }
  await assert.rejects(call('task', { ...cancel, requestId: 'expired' }), { code: 'stale' })
  await Promise.race([received.promise, new Promise((_, reject) => setTimeout(reject, 3000).unref())])
  assert.equal((await call('task', { ...cancel, requestId: active.requestId })).status, 'cancelling')
  await waitForStatus(() => call('task', lookup), 'cancelled')
  pause = false
  const revisionBeforeRetry = (await (await api('/health')).json()).revision
  const second = await call('transcribe', { recordingId, engine: 'local-asr' })
  assert.notEqual(second.requestId, active.requestId)
  await assert.rejects(call('task', { ...cancel, requestId: active.requestId }), { code: 'stale' })
  await waitForStatus(() => call('task', lookup), 'done')
  assert.ok((await (await api('/health')).json()).revision >= revisionBeforeRetry + 2, 'task completion refreshes other panels')
  const before = await call('transcript', { recordingId })
  assert.equal(before.total, 1)
  const segment = before.segments[0]
  assert.equal(segment.text, '初稿')
  assert.ok(segment.endMs > segment.startMs)
  const clip = await read('/audio?id=' + recordingId + '&fromMs=' + segment.startMs + '&toMs=' + segment.endMs)
  assert.equal(clip.status, 200)
  assert.ok((await clip.arrayBuffer()).byteLength > 44)
  const changes = { recordingId, action: 'correct', segmentId: segment.id, expectedRevision: before.revision, text: '校对' }
  const edit = await call('transcript', changes)
  assert.equal(edit.revision, before.revision + 1)
  assert.equal((await post('segment', { ...changes, text: '过期' })).status, 409)
  const { transcript } = await (await api('/transcript?id=' + recordingId)).json()
  assert.equal(transcript.segments[0].text, '初稿')
  assert.equal(transcript.segments[0].editedText, '校对')
  const save = await post('segment', { ...changes, expectedRevision: edit.revision, text: '终稿' })
  assert.equal(save.status, 200)
  await assert.rejects(call('transcript', changes), { code: 'transcript-conflict' })
  const search = await call('analyze', { recordingId, mode: 'search', query: '终稿' })
  assert.equal(search.hits.length, 1)
  assert.equal(search.sourceRef, undefined)
  const scene = await call('analyze', { recordingId, mode: 'scene' })
  assert.ok(scene.scene && scene.transcript)
  const { workspace } = await call('status')
  for (const format of ['srt', 'txt', 'md']) {
    const result = await call('export', { recordingId, format })
    assert.equal(result.revision, edit.revision + 1)
    assert.match(await fs.readFile(path.join(workspace, result.name), 'utf8'), /终稿/)
  }
  const copy = await call('import', { recordingId })
  assert.ok(copy.id)
  assert.equal((await (await post('studio/recording', { recordingId })).json()).id, copy.id)
  assert.equal((await post('studio/recording', { recordingId, assetId })).status, 400)
  await runtime.dispose()
  runtime = await createRuntime(home, 'test')
  const reopened = await authenticate((await call('open_workbench', { recordingId })).url)
  assert.equal(reopened.auth.page, 'review')
  assert.equal(reopened.auth.recordingId, recordingId)
  const recordings = await call('library', { kind: 'recordings' })
  assert.equal(recordings.total, 1)
  assert.equal(recordings.items[0].id, recordingId)
  const saved = await call('transcript', { recordingId })
  assert.equal(saved.segments[0].text, '终稿')
  assert.equal(saved.segments[0].edited, true)
})

test('one profile groups immutable reading and singing clips, selects by use, and revokes only the removed sample', { skip: !media }, async t => {
  const { home, web, core } = await fixture(t)
  const { api, read } = await authenticate((await web.open({ page: 'voices' })).url)
  const post = (route, data) => api('/' + route, { method: 'POST', body: JSON.stringify(data) })
  const list = async () => (await api('/voice/references?engines=1&profiles=1')).json()
  const state = async () => (await api('/studio/state')).json()
  const audio = pcmToWav(Int16Array.from({ length: 96_000 }, (_, i) => 3800 * Math.cos(i / 9)))
  const recording = await (await api('/recordings/import?title=voice', {
    method: 'POST', headers: { 'content-type': 'audio/wav' }, body: audio,
  })).json()
  const add = (extra = {}) => post('voice/references', { action: 'create', name: '甲', recordingId: recording.id,
    prompt: '测试用例', language: 'zh', startMs: 0, endMs: 4000, ...extra })
  const { item: first } = await (await add()).json()
  assert.equal(first.id, first.profileId)
  const profileId = first.id
  const { item: second } = await (await add({ name: '不可改名', profileId, startMs: 1000, endMs: 5000 })).json()
  assert.equal(second.name, first.name)
  assert.notEqual(second.id, first.id)
  const { item: sameName } = await (await add()).json()
  assert.equal((await add({ profileId: 'missing' })).status, 404)
  const before = await list()
  assert.equal(before.profiles.length, 2)
  assert.ok(!JSON.stringify(before).includes('测试用例'))
  const group = before.profiles.find(p => p.id === profileId)
  assert.equal(group.speech.length, 2)
  assert.equal(group.sampleType, 'speech')
  assert.equal(group.sampleId, second.id)
  assert.deepEqual((await state()).profiles, before.profiles)
  const root = path.join(home, 'studio')
  const scope = { root, voiceRoot: root, references: core.references, verify() {} }
  const catalog = { seed: { fingerprint: 'mock-1' }, soulx: { fingerprint: 'mock-2' } }
  const signal = AbortSignal.timeout(20000)
  const prepare = (p, overrides = {}) => prepareVoice(scope, { profileId, engine: 'seed', ...overrides }, catalog, p, signal)
  const direct = coverChoices(voiceLibrary(scope, catalog, before.items)).find(v => v.id === profileId)
  assert.equal(direct.sampleType, 'speech')
  assert.equal(direct.preferred, true)
  assert.equal(voiceLibrary(scope, catalog, before.items).voices.length, 0)
  await assert.rejects(prepare(group, { sampleId: sameName.id }), { code: 'studio-reference' })
  const spoken = await prepare(group)
  assert.equal(spoken.status, 'enabled')
  const toggle = (id, action) => changeVoice(scope, { id, action }, catalog, signal, () => {})
  assert.equal(spoken.sampleId, second.id)
  assert.equal((await prepare(group)).id, spoken.id)
  await toggle(spoken.id, 'disable')
  await assert.rejects(prepare(group), { code: 'studio-disabled' })
  assert.ok(!coverChoices(voiceLibrary(scope, catalog, before.items)).some(v => v.profileId === profileId))
  await toggle(spoken.id, 'enable')
  const bound = await pinVoice(scope, spoken.id, catalog, signal)
  assert.deepEqual(await fs.readFile(bound.reference), await core.references.sample(second.id))
  assert.deepEqual(await fs.readdir(path.join(root, 'assets')), [])
  const original = await (await api('/studio/upload?name=source.wav', { method: 'POST', body: audio })).json()
  const extract = (extra = {}) => post('studio/voice', { action: 'extract',
    sourceId: original.id, profileId, startMs: 0, endMs: 4000, ...extra })
  assert.equal((await extract({ endMs: 2000 })).status, 400)
  const one = await (await extract()).json()
  const two = await (await extract({ startMs: 1000, endMs: 5500 })).json()
  const withSong = (await state()).profiles.find(p => p.id === profileId)
  assert.equal(withSong.sampleType, 'singing')
  assert.deepEqual(withSong.singing.map(s => s.id), [two.id, one.id])
  assert.equal(withSong.sampleId, two.id)
  const listen = id => read('/voice/reference-audio?kind=singing&id=' + id)
  assert.equal((await listen(two.id)).status, 200)
  assert.equal((await listen(original.id)).status, 404)
  await assert.rejects(prepare(withSong, { sampleId: second.id }), { code: 'studio-reference' })
  const singing = await prepare(withSong)
  const other = await prepare(withSong, { engine: 'soulx' })
  assert.equal(singing.sampleId, other.sampleId)
  const pinned = await pinVoice(scope, singing.id, catalog, signal)
  assert.equal(pinned.reference, (await pinVoice(scope, other.id, catalog, signal)).reference)
  const preferred = () => coverChoices(voiceLibrary(scope, catalog, before.items)).find(v => v.profileId === profileId && v.preferred)
  assert.equal(preferred().sampleId, two.id)
  assert.equal(preferred().id, other.id)
  await toggle(other.id, 'disable')
  assert.equal(preferred().id, singing.id)
  assert.equal((await pinVoice(scope, spoken.id, catalog, signal)).reference, bound.reference)
  assert.equal((await post('studio/voice', { action: 'removeSample', id: two.id })).status, 200)
  for (const v of [singing, other]) await assert.rejects(pinVoice(scope, v.id, catalog, signal), { code: 'studio-disabled' })
  assert.equal((await listen(two.id)).status, 404)
  assert.equal((await listen(one.id)).status, 200)
  assert.equal((await post('studio/voice', { action: 'removeSample', id: one.id })).status, 200)
  assert.equal((await state()).profiles.find(p => p.id === profileId).sampleId, second.id)
  await post('voice/references', { action: 'remove', id: second.id })
  await assert.rejects(pinVoice(scope, spoken.id, catalog, signal), { code: 'studio-disabled' })
  assert.equal((await state()).profiles.find(p => p.id === profileId).sampleId, first.id)
  assert.deepEqual((await list()).items.find(s => s.id === first.id).enabledEngines.sort(), ['indextts', 'v5turbo'])
})

test('local preset references are read only, grant-bound, and never expose paths or words', async t => {
  const { home, core } = await fixture(t)
  await core.studio.library()
  const id = 'v5-' + 'a'.repeat(32)
  const preset = { profileId: id, id: 'test', name: 'Demo', language: 'zh', durationMs: 6000,
    digest: 'original', reference: path.join(home, 'test.wav'), prompt: 'private example' }
  const scope = { voiceRoot: path.join(home, 'studio'), verify() {}, presets: async () => [preset] }
  const models = { seed: { fingerprint: 'mock' } }
  const library = voiceLibrary(scope, models, [], [preset])
  const [profile] = library.profiles
  assert.equal(profile.sampleType, 'speech')
  assert.equal(profile.speech[0].preset.id, preset.id)
  assert.doesNotMatch(JSON.stringify(library), /private example|test\.wav|original/)
  const args = { profileId: id, sampleId: id, engine: 'seed' }
  const v = await prepareVoice(scope, args, models, profile)
  assert.equal(v.status, 'enabled')
  assert.equal((await pinVoice(scope, v.id, models)).reference, preset.reference)
  preset.digest = 'changed'
  await assert.rejects(pinVoice(scope, v.id, models), { code: 'studio-reference' })
  scope.presets = async () => []
  await assert.rejects(pinVoice(scope, v.id, models), { code: 'studio-reference' })
})

test('Web reference comparison is optional and uses one sample and a fixed phrase', async t => {
  const { web, core } = await fixture(t)
  const { api } = await authenticate((await web.open({ page: 'voices' })).url)
  const list = async () => (await api('/voice/references?engines=1')).json()
  const post = (name, body) => api('/voice/' + name, { method: 'POST', body: JSON.stringify(body) })
  const { engines } = await list()
  assert.deepEqual(engines.map(e => e.id), ['v5turbo', 'indextts'])
  assert.ok(engines.every(e => e.languages.includes('zh') && !e.ready && !e.root && !e.python))
  const source = await api('/recordings/import?title=test', {
    method: 'POST', headers: { 'content-type': 'audio/wav' },
    body: pcmToWav(Int16Array.from({ length: 72000 }, (_, i) => 4200 * Math.sin(i / 9))),
  })
  const create = { action: 'create', recordingId: (await source.json()).id, name: '共享', language: 'zh',
    prompt: '样例', startMs: 0, endMs: 4000 }
  const { item } = await (await post('references', create)).json()
  assert.deepEqual(item.enabledEngines.sort(), ['indextts', 'v5turbo'])
  const id = item.id
  const trial = (engine, data) => post('reference-preview?requestId=test-shared', { id, engine, ...data })
  assert.equal((await trial('indextts')).status, 409)
  const requests = []
  const render = engine => async ({ text, speed }, { reference }) => {
    requests.push({ engine, text, speed, reference })
    return wav()
  }
  core.tts.previewTurbo = render('v5turbo')
  core.store.managed.preview = render('indextts')
  assert.equal((await trial('configured')).status, 400)
  for (const engine of ['indextts', 'v5turbo']) {
    const response = await trial(engine, { text: 'ignored', speed: 2, reference: 'custom' })
    assert.equal(response.status, 200)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), wav())
    assert.equal(response.headers.get('x-preview-until'), null)
    assert.equal(response.headers.get('x-preview-id'), null)
  }
  assert.deepEqual(requests.map(r => r.engine), ['indextts', 'v5turbo'])
  assert.ok(requests.every(r => r.speed === 1 && r.text === item.previewText && path.basename(path.dirname(r.reference)) === id))
  assert.equal(requests[0].reference, requests[1].reference)
  assert.deepEqual((await list()).items[0].enabledEngines.sort(), ['indextts', 'v5turbo'])
  await post('references', { action: 'disable', id, engine: 'indextts' })
  assert.deepEqual((await list()).items[0].enabledEngines, ['v5turbo'])
  assert.deepEqual((await (await api('/tts/history')).json()).records, [])
})

test('a fresh Web library suggests a local synthesis engine and hides DSH providers', async t => {
  const { web } = await fixture(t)
  const { api } = await authenticate((await web.open({ page: 'tts' })).url)
  const models = await (await api('/voice/engines')).json()
  assert.equal(models.defaults.tts, process.platform === 'win32' ? 'system' : 'piper')
  assert.ok(models.tts.some(row => row.id === models.defaults.tts))
  assert.ok(!models.tts.some(row => row.id === 'deepseek'))
  assert.ok(!models.asr.some(row => row.id === 'sensevoice' || row.cloud))
  const speech = await (await api('/speech?engine=zipformer')).json()
  assert.ok(speech.engines.some(row => row.id === 'zipformer'))
  assert.ok(!speech.engines.some(row => row.id === 'sensevoice' || row.cloud))
  assert.equal((await api('/voice/say', { method: 'POST' })).status, 404)
  const profile = await (await api('/voice/profile')).json()
  assert.ok(!('cloud' in profile) && !('allowDeepSeekTts' in profile.settings))
  const rejected = await api('/voice/profile', { method: 'POST', body: JSON.stringify({
    revision: profile.settings.revision, allowDeepSeekTts: true,
  }) })
  assert.equal(rejected.status, 400)
})

test('engine auditions use the selected voice and a fixed localized phrase, without saving speech or changing defaults', async t => {
  const { home, web } = await fixture(t)
  const calls = []
  const started = Promise.withResolvers()
  const service = http.createServer(async (req, res) => {
    let data = ''
    for await (const chunk of req) data += chunk
    const body = JSON.parse(data)
    calls.push(body)
    if (body.voice === 'slow') { started.resolve(); return }
    res.writeHead(200, { 'content-type': 'audio/wav' })
    res.end(wav())
  })
  t.after(() => { service.closeAllConnections(); service.close() })
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve))
  const config = { mode: 'http', skipProbe: true, baseUrl: 'http://127.0.0.1:' + service.address().port,
    voices: [{ id: 'slow' }, { id: 'speaker', language: 'en-US' }], model: 'normal' }
  const configure = settings => fs.writeFile(path.join(home, 'tts-engine.json'), JSON.stringify(settings))
  await configure(config)
  await fs.writeFile(path.join(home, 'voices.json'), JSON.stringify({ voices: [
    { id: 'mine', language: 'zh', versions: [{ id: 'v1', status: 'ready' }] },
    { id: 'off', versions: [{ id: 'v1', status: 'disabled' }] },
  ] }))
  const { api } = await authenticate((await web.open({ page: 'voices' })).url)
  const profile = async () => (await (await api('/voice/profile')).json()).settings
  const before = await profile()
  const post = (path, args) => api('/voice/' + path, { method: 'POST', body: JSON.stringify(args) })
  const preview = (voiceId, extra) => post('engine-preview?requestId=preview-test', { provider: 'configured', voiceId, ...extra })
  for (const id of [undefined, '', 'off', 'absent']) assert.equal((await preview(id)).status, 400)
  assert.equal((await preview('speaker', { provider: 'deepseek' })).status, 400)
  assert.equal((await post('engine-preview', { provider: 'configured', voiceId: 'speaker' })).status, 400)
  assert.equal(calls.length, 0)
  const sample = await preview('speaker', { text: 'ignored', speed: 2, modelId: 'other' })
  assert.equal(sample.status, 200)
  assert.equal(sample.headers.get('content-type'), 'audio/wav')
  assert.equal(sample.headers.get('cache-control'), 'no-store')
  assert.ok(!sample.headers.has('x-preview-id'))
  assert.deepEqual(Buffer.from(await sample.arrayBuffer()), wav())
  assert.deepEqual(calls[0], { model: 'normal', input: 'This is my voice. What shall we work on today?',
    voice: 'speaker', speed: 1, response_format: 'wav' })

  const waiting = preview('slow')
  await Promise.race([started.promise, waiting.then(() => assert.fail('expected a pending request'))])
  assert.equal((await preview('mine')).status, 409)
  assert.equal((await (await post('cancel', { requestId: 'preview-test' })).json()).stopped, true)
  assert.equal((await (await waiting).json()).error, 'cancelled')
  assert.equal((await preview('mine')).status, 200)
  assert.equal(calls.at(-1).voice, 'mine')
  assert.match(calls.at(-1).input, /这是我的声音/)
  await configure({ ...config, baseUrl: 'https://example.invalid' })
  const originalFetch = globalThis.fetch
  const remote = []
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (new URL(url).origin !== 'https://example.invalid') return originalFetch(url, options)
    remote.push(JSON.parse(options.body))
    return new Response(wav(), { headers: { 'content-type': 'audio/wav' } })
  })
  assert.equal((await preview('speaker', { text: 'ignored' })).status, 200)
  assert.deepEqual(remote, [calls[0]])
  assert.deepEqual(await profile(), before)
  assert.deepEqual((await (await api('/tts/history')).json()).records, [])
  assert.deepEqual(await fs.readdir(path.join(home, 'tmp')), [])
})

test('the Web importer normalizes source audio, computes its own waveform and cleans up bad files', { skip: !media }, async t => {
  const { home, web } = await fixture(t)
  const { api, read } = await authenticate((await web.open()).url)
  const post = body => api('/recordings/import?title=source', { method: 'POST', body,
    headers: { 'content-type': 'application/octet-stream', 'x-audio-peaks': '[0,0,0]' } })
  const broken = await post(Buffer.alloc(300))
  assert.equal(broken.status, 415)
  assert.equal((await broken.json()).error, 'invalid-audio')
  const slow = wav()
  slow.writeUInt32LE(8000, 24)
  slow.writeUInt32LE(16000, 28)
  const response = await post(slow)
  assert.equal(response.status, 201)
  const item = await response.json()
  assert.equal(item.durationMs, 4000)
  assert.ok(item.peaks.length > 3 && item.peaks.some(v => v > 0))
  const result = Buffer.from(await (await read('/audio?id=' + item.id)).arrayBuffer())
  assert.equal(result.readUInt32LE(24), 16000)
  assert.equal(result.length, 44 + 4 * 16000 * 2)
  assert.deepEqual((await fs.readdir(recordingDir(home, item.id))).sort(), ['audio.wav', 'recording.json'])
  assert.equal((await (await api('/recordings')).json()).recordings.length, 1)
})

test('interrupted Web imports leave no recording or partial file and allow a retry', async t => {
  const { home } = await fixture(t)
  const controller = new AbortController()
  async function* source() {
    yield wav()
    controller.abort()
  }
  await assert.rejects(importUpload(home, { body: source(), signal: controller.signal }), { name: 'AbortError' })
  assert.ok(!(await fs.readdir(home, { recursive: true })).some(name => /\.part|recording\.json|audio\.wav/.test(name)))
  const result = await importUpload(home, { body: [wav()], title: 'retry' })
  assert.equal(result.durationMs, 2000)
})

test('workbench model IDs support MCP synthesis and transcription without exposing configuration', { skip: !media }, async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'rv-local-service-'))
  const registry = path.join(home, 'models-v1.json')
  await fs.writeFile(registry, JSON.stringify({ version: 1, models: {
    'user-manual': { name: 'Manual', runtime: 'command', kind: 'tts', command: path.join(home, 'private-command') },
  } }))
  const runtime = await createRuntime(home, 'test')
  const routes = []
  const service = http.createServer(async (req, res) => {
    for await (const _ of req) {}
    routes.push(req.url)
    if (req.url === '/v1/audio/speech') {
      res.writeHead(200, { 'content-type': 'audio/wav' })
      return res.end(wav())
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ text: '本机测试' }))
  })
  t.after(async () => {
    service.closeAllConnections()
    service.close()
    await runtime.dispose()
    await fs.rm(home, { recursive: true, force: true, maxRetries: 3 })
  })
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve))
  const call = (name, args = {}) => runtime.execute('realvoice_' + name, args, AbortSignal.timeout(20_000))
  const { api } = await authenticate((await call('open_workbench')).url)
  const update = async (id, kind, fields) => {
    const { revision } = await (await api('/voice/registry')).json()
    const item = kind ? { name: 'test', port: service.address().port, model: 'private-model', runtime: 'http', kind, ...fields } : undefined
    const result = await api('/voice/registry', { method: 'POST',
      body: JSON.stringify({ revision, action: kind ? 'add' : 'remove', id, item }) })
    assert.equal(result.status, 200)
  }
  const provider = 'user-narrator', engine = 'user-recognizer'
  await update(provider, 'tts', { voices: ['speaker'] })
  await update(engine, 'asr')
  const models = await call('models')
  const usable = id => models.speech.find(row => row.id === id)?.mcp
  assert.equal(usable(provider), true)
  assert.equal(usable(engine), true)
  assert.equal(usable('user-manual'), false)
  assert.doesNotMatch(JSON.stringify(models), /private-command|private-model|127\.0\.0\.1/)
  for (const id of ['user-manual', 'user-none', engine]) {
    await assert.rejects(call('voices', { provider: id }), { code: 'engine' })
    await assert.rejects(call('synthesize', { provider: id, voiceId: 'speaker', text: 'test' }), { code: 'engine' })
  }
  assert.equal((await call('voices', { provider })).speaking[0].id, 'speaker')
  const { assetId } = await call('synthesize', { text: 'test', provider })
  await assert.rejects(call('transcribe', { assetId, engine }), { code: 'engine' })
  const { recordingId } = await call('transcribe', { assetId, engine, save: true })
  await waitForStatus(() => call('task', { kind: 'transcribe', id: recordingId }), 'done')
  assert.equal((await call('transcript', { recordingId })).segments[0].text, '本机测试')
  await update(provider)
  await update(engine)
  await assert.rejects(call('synthesize', { text: 'test', provider }), { code: 'engine' })
  await assert.rejects(call('transcribe', { recordingId, engine }), { code: 'engine' })
  assert.deepEqual(routes, ['/v1/audio/speech', '/v1/audio/transcriptions'])
})

test('fixed origin survives restarts, restores only an authorized browser and rejects a changed port owner', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'rv-reconnect-'))
  let now = Date.now()
  const core = createCore({ dataRoot: home, shared: true })
  const make = () => createWeb(core, 'test', () => now, 0)
  const a = make(), b = make()
  t.after(async () => {
    await a.dispose()
    await b.dispose()
    await core.dispose()
    await fs.rm(home, { recursive: true, force: true, maxRetries: 3 })
  })
  const link = await a.open({ page: 'models' })
  const origin = new URL(link.url).origin
  const { api, auth } = await authenticate(link.url)
  const resume = (grant, site = origin) => fetch(origin + '/resume', {
    method: 'POST', headers: { origin: site, 'x-realvoice-resume': grant },
  })
  await assert.rejects(b.listen(), { code: 'workbench-port' })
  await a.dispose()
  assert.equal(await b.listen(), origin + '/')
  assert.equal((await api('/health')).status, 401)
  assert.equal((await resume(auth.resume, 'http://localhost:9000')).status, 403)
  for (const bad of [auth.access, auth.media, auth.resume + 'x', auth.resume.replace(/\.\d+\./, '.9999999999999.')]) {
    assert.equal((await resume(bad)).status, 401)
  }
  const updated = await (await resume(auth.resume)).json()
  assert.equal(updated.access, auth.access)
  assert.equal(updated.media, auth.media)
  assert.equal((await api('/health')).status, 200)
  now += 31 * 60_000
  assert.equal((await api('/health')).status, 401)
  assert.equal((await resume(auth.resume)).status, 200)
  now += 31 * 86400_000
  assert.equal((await resume(auth.resume)).status, 401)
})

test('Web model settings and MCP share one persisted policy without loading weights', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'rv-policy-'))
  let runtime = await createRuntime(home, 'test')
  t.after(async () => {
    await runtime.dispose()
    await fs.rm(home, { recursive: true, force: true, maxRetries: 3 })
  })
  const call = (name, args = {}) => runtime.execute('realvoice_' + name, args, AbortSignal.timeout(15000))
  const { api } = await authenticate((await call('open_workbench')).url)
  const choose = (model, idleMinutes) => api('/voice/models', {
    method: 'POST', body: JSON.stringify({ action: 'retention', model, idleMinutes }),
  })
  for (const value of [-1, 1.1, '5', null, 1441]) assert.equal((await choose('v5turbo', value)).status, 400)
  assert.equal((await choose('system', 0)).status, 400)
  assert.equal((await choose('v5turbo', 0)).status, 200)
  await assert.rejects(call('model_retention', { model: 'piper', idleMinutes: -1 }), { code: 'invalid-arguments' })
  const state = await call('model_retention', { model: 'piper', idleMinutes: 17 })
  assert.deepEqual(state, { model: 'piper', idleMinutes: 17 })
  const setup = await (await api('/voice/setup')).json()
  assert.equal(setup.idleMinutes.piper, 17)
  assert.equal(setup.idleMinutes.v5turbo, 0)
  assert.equal(setup.idleMinutes.zipformer, 10)
  await runtime.dispose()
  runtime = await createRuntime(home, 'test')
  const { speech } = await call('models')
  for (const [id, minutes] of [['v5turbo', 0], ['piper', 17], ['zipformer', 10]]) {
    const item = speech.find(row => row.id === id)
    assert.equal(item.idleMinutes, minutes)
    assert.equal(item.phase, 'cold')
  }
  assert.ok(!('idleMinutes' in speech.find(row => row.id === 'system')))
})
