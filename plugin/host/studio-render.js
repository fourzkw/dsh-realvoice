import path from 'node:path'
import { asset, cachedAsset, commitFiles, fail, fileOf, hash, inspect, temporary, transaction, verifyFile } from './studio-assets.js'
import { clip, convert, mix, processStems } from './studio-audio.js'
import { engines } from './studio-engines.js'
import { checkVoice, pinVoice } from './studio-voices.js'
import { requireSignal } from './studio-vocal.js'

function selectModels(p, catalog) {
  if (p.singerId && !catalog.singer) fail('singer', catalog.singerIssue || '未配置 ACappellaSet 歌手提取模型，请检查引擎设置或关闭按歌手提取。', 409)
  if (p.singerId && p.duet && !catalog.duet) fail('duet', catalog.duetIssue || '未配置 UNMIXX，请补齐模型或关闭双人叠唱增强。', 409)
  if (p.splitHarmony && !catalog.harmony) fail('harmony', catalog.harmonyIssue || '未找到 UVR-MDX Karaoke 2。请配置主唱分离模型，或关闭「分离主唱与和声」。', 409)
  if (p.dereverb && !catalog.dereverb) fail('dereverb', catalog.dereverbIssue || '未配置去混响模型，请补齐模型或关闭去混响。', 409)
  const stems = p.separator === 'roformer' ? catalog.roformer : catalog.stems
  if (p.input === 'song' && !stems) {
    if (p.separator === 'roformer') fail('stems', catalog.roformerIssue || '未配置 Mel-Band RoFormer。可改用 HTDemucs 或已有干声。', 409)
    fail('stems', '完整歌曲需要 HTDemucs，可选择其他提取模型或已有干声和伴奏。', 409)
  }
  return stems
}

// Short phrases contain too little identity information on their own.
// Prefer the same 10 s window on the 4 s grid used by the singer model.
function contextWindow(range, duration) {
  const { startMs, endMs } = range
  const width = Math.min(duration, 10000)
  if (endMs - startMs >= width) return range
  const center = Math.round((startMs + endMs - width) / 2)
  const aligned = Math.round(center / 4000) * 4000
  const fits = aligned <= startMs && aligned + width >= endMs
  const from = Math.max(0, Math.min(duration - width, fits ? aligned : center))
  return { ...range, startMs: from, endMs: from + width }
}

// An operation owns all its output tracks. Never combine different generations
// of a pair, or put gain, room or backing-track edits in an inference cache key.
export async function render(store, codec, scope, job, signal, hooks) {
  const { project: p, startMs, endMs, mode } = job
  const get = id => transaction(scope.root, false, db => asset(db, scope, id))
  const source = get(p.sourceId)
  const sourceFile = await verifyFile(scope, source, signal)
  const catalog = await engines(store)
  const separator = selectModels(p, catalog)
  const singer = p.singerId ? get(p.singerId) : null
  const external = p.bedId && mode !== 'separate' ? get(p.bedId) : null
  const externalFile = external && await verifyFile(scope, external, signal)
  const isolate = !!singer || p.splitHarmony
  const trial = mode === 'preview'
  const voice = p.voiceId && mode !== 'separate' ? await pinVoice(scope, p.voiceId, catalog, signal) : null
  const rate = source.sampleRate === 48000 ? 48000 : 44100
  const range = { startMs, endMs, rate }
  const relative = (r, originMs = r.startMs) =>
    ({ startMs: r.startMs - originMs, endMs: r.endMs - originMs, rate: r.rate, originMs })
  const window = trial && (p.input === 'song' || isolate || p.dereverb || voice) ? contextWindow(range, source.durationMs) : range
  const inference = relative(window)
  const progress = (phase, from, to) => {
    hooks.update(phase, from)
    return fraction => fraction === null ? hooks.update('waiting', from) : hooks.update(phase, from + fraction * (to - from))
  }
  const check = () => {
    signal.throwIfAborted()
    if (voice) checkVoice(scope, voice.id)
  }
  const cached = key => cachedAsset(scope, key, signal)
  const outputs = {}
  await temporary(scope.root, async dir => {
    const file = name => path.join(dir, name + '.wav')
    const audio = item => fileOf(scope, item)
    async function publish(definitions, span = range) {
      const { startMs, endMs } = span
      const entries = []
      for (const [kind, key, title, parents] of definitions) {
        const item = await inspect(file(kind), codec, signal, {
          kind, title: p.title + ' · ' + title, parents, cache: key, startMs, endMs,
          ...(['original', 'instrumental'].includes(kind) && (span !== range || !song || startMs || endMs < source.durationMs) ? { hidden: true } : {}),
          ...(voice && ['vocal', 'mix'].includes(kind) ? { voiceId: voice.id, trial } : {}),
        })
        if (Math.abs(item.durationMs - (endMs - startMs)) > 1 || item.channels !== 2 || item.sampleRate !== span.rate) {
          fail('alignment', '结果与作品音轨不对齐，未提交。', 422)
        }
        entries.push([file(kind), item])
      }
      await commitFiles(scope, entries, signal, check)
      return entries.map(([, item]) => item)
    }
    async function complete() {
      await scope.verify(signal)
      return transaction(scope.root, true, db => { check(); hooks.commit(db, outputs) })
    }

    // Only the requested slice is announced. Neighbouring previews can share
    // inference, and a completed full take supersedes a cold preview.
    const fullKey = (chain, kind) => hash(chain, kind, 0, source.durationMs, false)
    const inputs = new Map()
    const parentId = id => inputs.get(id)?.id || id
    async function modelInput(item) {
      const raw = inputs.get(item.id)
      if (!raw || window === range) return audio(item)
      if (raw.startMs === window.startMs && raw.endMs === window.endMs) return audio(raw)
      const path = file('context-' + item.kind)
      await clip(codec, audio(raw), path, window, signal)
      return path
    }
    async function lookup(keys) {
      const rows = await Promise.all(keys.map(cached))
      check()
      return rows.every(Boolean) ? rows : null
    }
    async function slice(rows, tracks) {
      const keys = rows.map(row => hash('excerpt', row.id, startMs, endMs))
      const old = await lookup(keys)
      if (old) return old
      const part = relative(range, rows[0].startMs)
      for (const row of rows) await clip(codec, audio(row), file(row.kind), part, signal)
      return publish(tracks.map(([kind, label], i) => [kind, keys[i], label, [rows[i].id]]))
    }
    async function stage(name, chain, tracks, parents, run, span = window) {
      const rendition = name === 'vocal' || name === 'mix'
      const full = trial && await lookup(tracks.map(([kind]) => fullKey(chain, kind)))
      const ids = span === range ? parents : parents.map(parentId)
      const keys = tracks.map(([kind]) => span !== range
        ? hash('context-v1', chain, kind, span.startMs, span.endMs, ...ids)
        : hash(chain, kind, startMs, endMs, rendition && trial))
      let raw = full || await lookup(keys)
      if (raw) {
        if (name) job.reused.push(name)
      } else {
        await run()
        if (name === 'vocal') await requireSignal(file('vocal'), rate, signal, true)
        raw = await publish(tracks.map(([kind, label], i) => [kind, keys[i], label, ids]), span)
      }
      const cut = raw[0].startMs !== startMs || raw[0].endMs !== endMs || full && rendition
      const rows = cut ? await slice(raw, tracks) : raw
      if (name === 'vocal') await requireSignal(audio(rows[0]), rate, signal, true)
      rows.forEach((item, i) => {
        outputs[item.kind] = item.id
        if (span !== range || full) inputs.set(item.id, raw[i])
      })
      return rows
    }

    await scope.verify(signal)
    check()
    const song = p.input === 'song'
    const sourceKey = hash(rate === 48000 ? 'source-v3' : 'source-v2', source.digest, rate, song && separator.fingerprint)
    const [original, instrumental] = song
      ? await stage('stems', sourceKey, [['original', '原唱人声'], ['instrumental', '伴奏']], [source.id], async () => {
        await clip(codec, sourceFile, file('song'), window, signal)
        await processStems(store, codec, separator, file('song'), file('original'), file('instrumental'), inference, signal,
          progress('separating', .06, .30))
      })
      : await stage(null, sourceKey, [['original', '原人声']], [source.id],
        () => clip(codec, sourceFile, file('original'), window, signal))

    // Enrollment is a solo from the source singer, not the target voice.
    // A preview may deliberately start outside the reference region.
    const sameSong = song && singer?.id === source.id
    const enrollment = singer && (singer.id === source.id ? sourceFile : await verifyFile(scope, singer, signal))
    async function prepareEnrollment() {
      const region = { startMs: p.singerStartMs, endMs: Math.min(singer.durationMs, p.singerStartMs + 10000), rate: 44100 }
      const parent = inputs.get(original.id) || original
      if (!sameSong) await clip(codec, enrollment, file('enroll'), region, signal)
      else if (parent.startMs <= region.startMs && parent.endMs >= region.endMs) {
        await clip(codec, audio(parent), file('enroll'), relative(region, parent.startMs), signal)
      } else {
        // Reuse one off-screen solo across different previews of the song.
        const key = hash('enroll-v1', sourceKey, region)
        const old = await cached(key)
        if (old) return audio(old)
        await clip(codec, sourceFile, file('ref-song'), region, signal)
        await processStems(store, codec, separator, file('ref-song'), file('enroll'), file('ref-bed'), region, signal,
          progress('enrolling', .30, .35))
        const [saved] = await publish([['enroll', key, '原歌手参考', [source.id]]], region)
        return audio(saved)
      }
      return file('enroll')
    }

    let chain = sourceKey
    let take = original, secondary
    if (isolate) {
      const role = singer ? 'singer' : 'harmony'
      const runtime = singer && p.duet ? catalog.duet : catalog[role]
      const tracks = singer ? [['singer', '指定歌手'], ['others', '其余人声']] : [['lead', '主唱'], ['harmony', '和声']]
      chain = hash(chain, role, runtime.fingerprint, singer?.digest, singer && p.singerStartMs, sameSong)
      const parents = singer ? [...new Set([original.id, singer.id])] : [original.id]
      ;[take, secondary] = await stage(role, chain, tracks, parents, async () => {
        const reference = singer ? await prepareEnrollment() : null
        await processStems(store, codec, runtime, await modelInput(original), file(tracks[0][0]), file(tracks[1][0]), inference, signal,
          progress(singer ? 'extracting' : 'harmonies', .35, .49), reference)
      })
    }
    if (p.dereverb) {
      chain = hash(chain, 'dry', catalog.dereverb.fingerprint)
      ;[take] = await stage('dereverb', chain, [['clean', '去混响']], [take.id], async () =>
        processStems(store, codec, catalog.dereverb, await modelInput(take), file('clean'), null, inference, signal,
          progress('dereverb', .49, .61)))
    }
    if (mode === 'separate') return complete()

    let vocal = take
    if (voice) {
      await requireSignal(audio(take), rate, signal)
      chain = hash(chain, 'convert-v3', voice.id, voice.runtime.fingerprint, p.pitch)
      const title = singer ? '转换歌手' : isolate ? '转换主唱' : '转换人声'
      ;[vocal] = await stage('vocal', chain, [['vocal', title]], [take.id], async () => {
        await convert(store, codec, voice.runtime, await modelInput(take), voice.reference, p.pitch, file('vocal'), inference, signal,
          progress('converting', .61, .89))
        await pinVoice(scope, voice.id, await engines(store), signal)
      })
    }

    check()
    hooks.update('mixing', .90)
    let bed = instrumental
    if (external) {
      const key = hash('backing-v1', external.digest, rate, p.offsetMs)
      ;[bed] = await stage(null, key, [['bed', '对齐伴奏']], [external.id],
        () => clip(codec, externalFile, file('bed'), range, signal, p.offsetMs), range)
    } else if (bed) outputs.bed = bed.id
    if (p.muteBed) bed = null
    const include = secondary && !(singer ? p.muteOthers : p.muteHarmony)
    const parents = [vocal.id]
    if (include) parents.push(secondary.id)
    if (bed) parents.push(bed.id)
    // Reuse only this revision's master with the same upstream takes. Cropping
    // it keeps reverb tails, envelope and loudness identical across a seek.
    const master = hash('mix-v1', p.id, p.revision, ...parents.map(parentId), parentId(take.id))
    await stage('mix', master, [['mix', '混音']], parents, () =>
      mix(codec, audio(vocal), bed && audio(bed), file('mix'), p, relative(range), signal,
        include && audio(secondary), voice && audio(take)), range)
    if (voice) await pinVoice(scope, voice.id, await engines(store), signal)
    return complete()
  })
}
