// Integration smoke test against an isolated, running DSH Web profile.
// No model download, cloud account or private media is required. It deliberately
// rejects an existing recording library/configuration before making changes.
import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pcmToWav } from '../host/speech.js'
const target = new URL(process.env.REALVOICE_TEST_URL || '')
const root = process.env.REALVOICE_TEST_ROOT
assert.equal(target.protocol, 'http:')
assert.equal(target.hostname, '127.0.0.1')
assert.ok(target.port && target.searchParams.has('token') && root && path.isAbsolute(root),
  'Use an isolated DSH profile and supply its exact shared REALVOICE_HOME directory')
let shared, access
let cookie = ''
let url = target
for (let i = 0; i < 5; i++) {
  const res = await fetch(url, { redirect: 'manual', headers: cookie ? { cookie } : {}, signal: AbortSignal.timeout(10000) })
  const incoming = res.headers.getSetCookie().map(v => v.split(';')[0])
  cookie = [...new Map([...cookie.split('; ').filter(Boolean), ...incoming].map(v => [v.split('=')[0],v])).values()].join('; ')
  const next = res.headers.get('location')
  await res.body?.cancel()
  if (!next) { assert.equal(res.status, 200); break }
  url = new URL(next, url)
  assert.equal(url.origin, target.origin, 'Refuse non-local redirect')
}
assert.ok(cookie, 'The test Web session did not authenticate')
const api = async (route, { method = 'GET', value, bytes, status = 200, type = 'json' } = {}) => {
  const native = !shared || route === 'voice/native' || route === 'integration'
  const headers = native ? { cookie } : { authorization: 'Bearer ' + access, origin: shared.origin }
  if (value !== undefined) headers['content-type'] = 'application/json'
  if (bytes) headers['content-type'] = 'audio/wav'
  const res = await fetch(new URL('/api/audio-workbench/' + route, native ? target : shared), {
    method, headers, body: bytes || (value === undefined ? undefined : JSON.stringify(value)),
    redirect: 'error', signal: AbortSignal.timeout(30000),
  })
  assert.equal(res.status, status, route)
  return type === 'bytes' ? Buffer.from(await res.arrayBuffer()) : type === 'text' ? res.text() : res.json()
}
const post = (route, value, status) => api(route, { method: 'POST', value, status })
assert.equal((await api('health')).ok, true)
const integration = await api('integration')
assert.equal(integration.mcp.owner, 'plugin')
const launch = await post('open', { page: 'recordings' })
shared = new URL(launch.url)
assert.equal(shared.hostname, '127.0.0.1')
assert.equal(shared.protocol, 'http:')
assert.notEqual(shared.origin, target.origin)
const claim = await fetch(shared.origin + '/session', {
  method: 'POST', redirect: 'error', headers: { origin: shared.origin, 'x-realvoice-ticket': shared.hash.slice(1) },
})
assert.equal(claim.status, 200)
access = (await claim.json()).access
assert.ok(access)
const settings = await api('settings')
assert.equal(settings.fixed, true)
assert.equal(path.resolve(settings.effective.path), path.resolve(root), 'Wrong recording library: refusing mutation')
assert.equal(settings.effective.custom, false)
assert.deepEqual((await api('recordings')).recordings, [], 'Use an empty disposable recording library')
const before = (await api('voice/profile')).settings
const initial = await api('voice/native')
assert.equal(before.localAsrModel, '', 'Use a disposable profile with no prior local ASR')
assert.equal(initial.input.choice, 'official')
assert.equal(initial.output.choice, 'official')
assert.equal(initial.input.available, true, 'Enable the official DSH voice-input bundle')
assert.equal(initial.output.available, true, 'Enable the official DSH read-aloud bundle')
const samples = new Int16Array(24 * 16000 + 127)
samples.fill(7200, 1600, 14400)
samples.fill(6500, 20 * 16000, 22 * 16000)
const audio = pcmToWav(samples)
let calls = 0, failure
const server = http.createServer(async (req,res) => {
  try {
    assert.equal(req.url, '/v1/audio/transcriptions')
    assert.equal(req.method, 'POST')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const form = await new Request('http://127.0.0.1/fixture', { method:'POST', headers:req.headers, body:Buffer.concat(chunks) }).formData()
    const file = form.get('file')
    assert.equal(form.get('model'),'compat-fixture')
    assert.equal(file.type,'audio/wav')
    const wav = Buffer.from(await file.arrayBuffer())
    assert.equal(wav.toString('ascii',0,4),'RIFF')
    assert.equal(wav.readUInt32LE(24),16000)
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({text:'兼容测试片段'+(++calls)}))
  } catch (error) { failure=error; res.writeHead(500);res.end() }
})
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
let id, ttsId
try {
  await post('voice/profile', { revision:before.revision, localAsrPort:server.address().port, localAsrModel:'compat-fixture' })
  const selected = await post('voice/native', { channel:'input', engine:'local-asr', revision:initial.revision })
  assert.equal(selected.input.active, true)
  assert.equal(selected.input.selected, 'realvoice-local-asr')
  const restored = await post('voice/native', { channel:'input', engine:'official', revision:selected.revision })
  assert.equal(restored.input.choice,'official')
  assert.equal(restored.input.active,false)
  assert.equal(restored.input.selected,initial.input.selected)
  assert.equal(restored.input.automatic,initial.input.automatic)
  console.log('PASS shared ASR selection, DSH dictation registration and restoration, read-aloud provider visible')
  const imported = await api('recordings/import?title=compat-fixture.wav',{method:'POST',bytes:audio,status:201})
  id=imported.id
  assert.match(id,/^[a-f0-9-]{36}$/)
  assert.ok((await api('recordings')).recordings.some(x=>x.id===id))
  await post('transcribe',{id,engine:'local-asr',language:'zh'},202)
  let transcript
  for(let i=0;i<120;i++) {
    const r=await api('transcript?id='+id)
    if(r.transcript?.status==='done') {transcript=r.transcript;break}
    assert.notEqual(r.transcript?.status,'failed',r.transcript?.error || 'transcription failed')
    await sleep(250)
  }
  if(failure) throw failure
  assert.ok(transcript,'Mock local ASR did not finish')
  assert.equal(transcript.segments.length,2)
  assert.equal(calls,2)
  for(const [index,segment] of transcript.segments.entries()){
    assert.equal(segment.text,'兼容测试片段'+(index+1))
    const clip=await api('audio?id='+id+'&fromMs='+segment.startMs+'&toMs='+segment.endMs,{type:'bytes'})
    const start=Math.floor(segment.startMs*16), end=Math.min(samples.length,Math.ceil(segment.endMs*16))
    assert.deepEqual(clip,pcmToWav(samples.slice(start,end)), 'Source-time playback slice')
  }
  await post('segment',{recordingId:id,segmentId:transcript.segments[0].id,text:'兼容测试校对',expectedRevision:transcript.revision})
  for(const format of ['srt','txt','md']){
    const exported=await api('export?id='+id+'&format='+format,{type:'text'})
    assert.match(exported,/兼容测试校对/)
    assert.match(exported,/兼容测试片段2/)
  }
  console.log('PASS import, mock loopback ASR, timestamp replay, edit and SRT/TXT/MD export')
  if (process.platform === 'win32') {
    const system = await api('tts?provider=system')
    assert.equal(system.engine.available,true,'Enable a Windows system voice for the test')
    assert.deepEqual((await api('tts/history')).records,[],'Use a disposable synthesis library')
    const { record } = await post('tts/synthesize',{provider:'system',text:'RealVoice 兼容测试。',voiceId:system.voices[0].id,speed:1},202)
    ttsId=record.id
    let done
    for(let i=0;i<120;i++) {
      const item=(await api('tts/history')).records.find(x=>x.id===ttsId)
      if(item?.status==='done'){done=item;break}
      assert.notEqual(item?.status,'failed',item?.error||'TTS failed')
      await sleep(250)
    }
    assert.ok(done,'System TTS did not finish')
    const wav=await api('tts/audio?id='+ttsId,{type:'bytes'})
    assert.equal(wav.toString('ascii',0,4),'RIFF')
    assert.ok(wav.length>44)
    console.log('PASS real Windows system TTS and WAV retrieval')
  }
} finally {
  try {
    const native=await api('voice/native')
    if(native.input.choice!=='official') await post('voice/native',{channel:'input',engine:'official',revision:native.revision})
    const current=(await api('voice/profile')).settings
    await post('voice/profile',{revision:current.revision,localAsrModel:before.localAsrModel,localAsrPort:before.localAsrPort})
    if(id) await post('recordings/delete',{id})
    if(ttsId) await post('tts/delete',{id:ttsId})
  } finally { server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)) }
}
console.log('DSH isolated host smoke passed')
