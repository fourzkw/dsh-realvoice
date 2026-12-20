import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createVoiceProfile } from '../host/voice-profile.js'
import { localRecognizer, localAsrStatus } from '../host/local-asr.js'
import { pcmToWav, segmentPcm } from '../host/speech.js'
import { recordingWav } from '../host/recording-wav.js'

const audio = pcmToWav(new Int16Array(16000).fill(1000))

async function fixture(t) {
  const bootstrap = await fs.mkdtemp(join(tmpdir(), 'rv-local-asr-'))
  t.after(() => fs.rm(bootstrap, { recursive: true, force: true }))
  return { bootstrap, profile: createVoiceProfile({ bootstrap }) }
}

async function serve(t, callback) {
  const { profile } = await fixture(t)
  const server = createServer((req, res) => { req.resume(); callback(req, res) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  await profile.update({ revision: 0, localAsrPort: server.address().port, localAsrModel: 'whisper-base' })
  return profile
}

test('only a valid saved loopback configuration enables local ASR, independently of audio understanding', async t => {
  const { profile, bootstrap } = await fixture(t)
  assert.equal((await localAsrStatus(profile)).configured, false)
  for (const patch of [{ localAsrPort: '8129' }, { localAsrPort: -1 }, { localAsrPort: 65536 }, { localAsrPort: 1.2 },
    { localAsrPort: 0 }, { localAsrModel: ' ' }, { localAsrModel: 'x\nbad' }, { localAsrModel: 'x'.repeat(121) },
    { localAsrUrl: 'https://example.invalid/' }, { inputEngine: 'local-asr' }]) {
    await assert.rejects(profile.update({ revision: 0, ...patch }), { code: 'invalid-voice-profile' })
  }
  await profile.update({ revision: 0, localAsrPort: 9123, localAsrModel: 'org/whisper-v3:base' })
  await assert.rejects(profile.update({ revision: 0, localAsrModel: '' }), { code: 'voice-profile-changed' })
  const restored = createVoiceProfile({ bootstrap })
  const { localAsrPort, localAsrModel, localAudioPort, understanding, inputEngine } = await restored.get()
  assert.deepEqual([localAsrPort, localAsrModel, localAudioPort, understanding, inputEngine],
    [9123, 'org/whisper-v3:base', 8080, 'off', 'sensevoice'])
  assert.equal((await localAsrStatus(restored)).configured, true)
})

test('local ASR refuses redirects and untrusted error details, bounds responses and retries explicitly', async t => {
  const paths = []
  const profile = await serve(t, (req, res) => {
    paths.push(req.url)
    switch (paths.length) {
      case 1: return res.writeHead(307, { Location: '/redirected' }).end()
      case 2: return res.writeHead(503).end('private-error-fixture')
      case 3: return res.end('not json')
      case 4: return res.end('{"text":123}')
      case 5: return res.end(JSON.stringify({ text: 'x'.repeat(1024 * 1024) }))
      default: return res.end('{"text":"ok"}')
    }
  })
  const reader = await localRecognizer(profile)
  for (const code of ['local-asr-unavailable', 'local-asr-http', 'local-asr-result', 'local-asr-result', 'local-asr-result']) {
    await assert.rejects(reader.transcribe(audio), err => {
      assert.equal(err.code, code)
      if (code === 'local-asr-http') assert.match(err.message, /503/)
      assert.doesNotMatch(err.message, /private-error-fixture|not json/)
      return true
    })
  }
  assert.deepEqual(await reader.transcribe(audio), { text: 'ok' })
  assert.deepEqual(paths, Array(6).fill('/v1/audio/transcriptions'))
})

test('cancellation, changing models and clearing settings abort active uploads without rerouting', { timeout: 8000 }, async t => {
  let received
  let requests = 0
  const profile = await serve(t, () => { requests++; received() })
  for (const next of [null, 'whisper-small', '']) {
    const controller = new AbortController()
    const reader = await localRecognizer(profile, controller.signal)
    const ready = new Promise(resolve => { received = resolve })
    const reason = next === null ? { name: 'AbortError' } : { code: 'local-asr-changed' }
    const aborted = assert.rejects(reader.transcribe(audio), reason)
    await ready
    if (next === null) controller.abort()
    else await profile.update({ revision: (await profile.get()).revision, localAsrModel: next })
    await aborted
    await assert.rejects(reader.transcribe(audio), reason)
  }
  await assert.rejects(localRecognizer(profile), { code: 'local-asr-unconfigured' })
  assert.equal(requests, 3)
})

test('bounded file scan preserves long speech boundaries and handles short reads and cancellation', async () => {
  const samples = new Int16Array(68 * 16000 + 153)
  samples.fill(6500, 16000, samples.length - 16000)
  const wav = pcmToWav(samples)
  const file = {
    stat: async () => ({ size: wav.length }),
    async read(buffer, offset, length, pos) {
      assert.ok(length < 1024 * 1024)
      return { bytesRead: wav.copy(buffer, offset, pos, pos + Math.min(length, 23333)) }
    },
  }
  const source = await recordingWav(file, wav.length)
  const peaks = await source.peaks()
  assert.equal(peaks.length, 360)
  assert.equal(peaks[0], 0)
  assert.equal(peaks[108], 0.198)
  assert.equal(peaks.at(-1), 0)
  const segments = await source.segments(new AbortController().signal)
  assert.ok(segments.length >= 3)
  assert.deepEqual(segments, segmentPcm(samples).map(({ startMs, endMs }) => ({ startMs, endMs })))
  for (const { startMs, endMs } of segments) {
    assert.ok(endMs - startMs <= 28000)
    assert.deepEqual(await source.slice(startMs, endMs), pcmToWav(samples.subarray(startMs * 16, endMs * 16)))
  }
  await assert.rejects(source.segments(AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(recordingWav(file, wav.length - 1), /重新导入/)
})
