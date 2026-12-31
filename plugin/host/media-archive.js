import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { recordingDir, withRecordingLock } from './storage.js'
import { extractPcm } from './media-codec.js'
import { measure } from './media-evidence.js'
import { startModel } from './model-resources.js'
import { pcmToWav } from './speech.js'
import { acousticRuntime, clapPrompt, dimensions, floats, invalid, openAcoustics, scanOptions, similarity } from './acoustics.js'
import { database, commitWindow, resetMemory, saveProgress, scanWindow, timeline } from './event-memory.js'

const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('base64url')
const busy = () => invalid('已有整段扫描或分轨试听在运行，请先暂停或等待完成。')
const missing = () => invalid('当前来源或音轨还没有可用索引，请先扫描。')
const signature = (options, versions) => hash(1, Object.keys(options).filter(k => options[k]).map(k => [k, versions[k]]))

function describe(state, active) {
  if (!state) return { status: 'empty', completed: 0, coveredMs: 0, eventCount: 0 }
  const { status, coveredMs, durationMs, total, completed, eventCount, options, message } = state
  return { status: status === 'running' && !active ? 'interrupted' : status, coveredMs, durationMs,
    total, completed, eventCount, options, message }
}

function scope(state) {
  return '已扫描 ' + state.coveredMs + ' / ' + state.durationMs + ' 毫秒。' +
    (state.status === 'done' ? '' : '其余区间尚未分析。')
}

function asWav(value, size) {
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length !== size) throw invalid('分轨结果长度异常。')
  return pcmToWav(new Int16Array(bytes.buffer, bytes.byteOffset, size / 2)).toString('base64')
}

export function vectorHits(db, method, vector, reference, limit) {
  const ordered = []
  const stmt = db.prepare('SELECT start,end,embedding FROM vectors WHERE model=? ORDER BY start')
  for (const r of stmt.iterate(method)) {
    if (reference && r.start < reference.endMs && r.end > reference.startMs) continue
    const score = similarity(vector, floats(r.embedding, dimensions[method]))
    ordered.push({ startMs: r.start, endMs: r.end, score })
  }
  ordered.sort((a, b) => b.score - a.score)
  const hits = []
  for (const row of ordered) {
    if (hits.some(h => h.startMs < row.endMs && h.endMs > row.startMs)) continue
    const score = Math.round(row.score * 10000) / 10000
    hits.push({ ...row, score, text: (method === 'sound' ? '相似原声' : '声音描述匹配') + ' · ' + score })
    if (hits.length >= limit) break
  }
  return hits
}

// While an AI is deciding, verify the owner and SQLite checkpoint without
// decoding or hashing the entire source for every status/release call. The
// actual resume still reopens the source and verifies its full version.
function checkpoint(file, key, token, current) {
  return { token, async valid(signal) {
    await current(signal || new AbortController().signal)
    if (!(await fs.lstat(file).catch(() => null))?.isFile()) return false
    return database(file, false, (_db, state) =>
      state?.key === key && state.token === token && state.status === 'paused')
  } }
}

export function createArchive(store, codec, withSource, chooseTrack) {
  let job, previewing = false
  async function target(call, source, args, write) {
    const { kind, id, info, version } = source
    const track = chooseTrack(info.tracks, 'audio', args.audioTrack)
    if (!track) throw invalid('没有可分析的音轨。')
    const library = kind === 'recording'
    const directory = library ? recordingDir(call.dataRoot, id) : path.join(store.bootstrap, 'analysis')
    const name = library ? 'analysis' : hash(call.sessionId, id)
    const file = path.join(directory, name + '-' + track.index + '.sqlite')
    if (write && !library) await fs.mkdir(directory, { recursive: true })
    const stat = await fs.lstat(file).catch(e => { if (e.code !== 'ENOENT') throw e })
    if (stat && !stat.isFile()) throw invalid('索引文件不可用。')
    const key = hash(kind, id, version, track.index, info.durationMs)
    return { file, key, exists: !!stat, track, library }
  }

  function lock(call, source, action) {
    return source.kind === 'recording' ? withRecordingLock(call.dataRoot, source.id, action) : action()
  }

  async function run(call, args, controller, notify, recovery) {
    return withSource(call, args, controller.signal, async source => {
      const { info, signal } = source
      const runtime = await acousticRuntime(store)
      const dest = await target(call, source, args, true)
      const { file, key, track } = dest
      // Check before replacing any existing index. Every window after the
      // first also checks both system counters before decoding more audio.
      await store.resources?.check(args.options?.stems === true ? 'stems' : 'scan', signal, 0, true)
      const token = randomUUID()
      const state = await lock(call, source, async () => {
        await source.current()
        if (job || previewing) throw busy()
        const started = database(file, true, (db, old) => {
          let next
          if (args.operation === 'resume') {
            if (!old || old.key !== key || old.status === 'done') throw invalid('当前来源没有待继续的扫描。')
            if (recovery?.token && (old.token !== recovery.token || old.status !== 'paused')) throw invalid('扫描已经变更，请重新检查进度。')
            scanOptions(runtime.available, old.options)
            if (old.signature !== signature(old.options, runtime.versions)) throw invalid('分析组件已变化，请重新扫描。')
            next = old
          } else {
            const options = scanOptions(runtime.available, args.options)
            if (old?.key === key && !args.rebuild) throw invalid('已有索引，请继续扫描或明确选择重新扫描。')
            resetMemory(db)
            next = { key, options, signature: signature(options, runtime.versions), versions: runtime.versions,
              durationMs: info.durationMs, total: 1 + Math.ceil(Math.max(0, info.durationMs - 30000) / 27000),
              completed: 0, coveredMs: 0, eventCount: 0 }
          }
          Object.assign(next, { token, status: 'running', message: undefined })
          saveProgress(db, next)
          return next
        })
        const jobDone = Promise.withResolvers()
        job = { file, token, key, controller, stop: 'interrupted', root: call.dataRoot, recording: dest.library && source.id,
          sessionId: call.sessionId, current: source.current, libraryOnly: call.libraryOnly, jobDone, state: started }
        return started
      })
      const active = job
      let worker, guard, pressureError, checking = false
      try {
        notify(describe(state, true))
        const { options } = state
        const engine = Object.values(options).some(Boolean)
        if (store.resources) guard = setInterval(async () => {
          if (checking || signal.aborted || state.status !== 'running') return
          checking = true
          try { await store.resources.check('scan', signal, 0, true) }
          catch (error) {
            if (error.code === 'system-memory' && active === job && !signal.aborted && state.status === 'running') {
              active.stop = 'paused'
              controller.abort(error)
            }
          } finally { checking = false }
        }, 3000).unref()
        while (state.completed < state.total) {
          signal.throwIfAborted()
          await store.resources?.check('scan', signal)
          const window = scanWindow(state.completed, info.durationMs)
          const clip = await extractPcm(source.file, info, track, window, codec, signal)
          const report = clip && measure(clip)
          let models = {}
          if (engine && clip) {
            // ONNX sessions load lazily on the first non-silent window.
            if (report.peakDb != null && report.peakDb >= -60 && clip.pcm.length >= 3200) {
              if (!worker) {
                models = await startModel(store, options.stems ? 'stems' : 'scan', signal, () => {
                  worker = openAcoustics(runtime, signal)
                  return worker.request({ options }, clip.pcm)
                })
              } else models = await worker.request({ options }, clip.pcm)
            }
          }
          await lock(call, source, async () => {
            await source.current()
            signal.throwIfAborted()
            database(file, true, (db, current) => {
              if (current?.token !== token || current.completed !== state.completed) throw invalid('扫描任务已被替换。')
              commitWindow(db, state, window, clip?.startMs || 0, report, models)
            })
          })
        }
      } catch (error) {
        if (!active.deleted) {
          await lock(call, source, async () => {
            if (active.deleted || !(await fs.lstat(file).catch(() => null))?.isFile()) return
            database(file, true, (db, current) => {
              if (current?.token !== token || current.status === 'done') return
              const pressure = signal.aborted ? signal.reason : error
              current.status = signal.aborted ? active.stop : 'failed'
              if (pressure?.code === 'system-memory') {
                current.status = 'paused'
                current.message = '内存保护已暂停扫描。' + pressure.message + ' 可从已提交窗口继续。'
                pressureError = pressure
              } else if (!signal.aborted) current.message = error?.code === 'acoustics-failed' ? error.message :
                '扫描中断，请检查媒体、分析组件与存储空间。可从已提交窗口继续。'
              saveProgress(db, current)
            })
          })
        }
      } finally {
        clearInterval(guard)
        worker?.close()
        if (job === active) job = null
        active.jobDone.resolve()
        if (pressureError && !active.deleted) recovery?.report?.(pressureError, checkpoint(file, key, token, source.current))
      }
    }, true)
  }

  async function stop(active, operation) {
    if (!active.controller.signal.aborted) {
      active.stop = operation === 'pause' ? 'paused' : 'cancelled'
      active.controller.abort()
    }
    await active.jobDone.promise
  }

  async function archive(call, args, signal, recovery) {
    signal?.throwIfAborted()
    if (!args.sourceRef && !call.libraryOnly) throw missing()
    if (['scan', 'resume'].includes(args.operation)) {
      if (job || previewing) throw busy()
      // A completed start request must not cancel the background job.
      const controller = new AbortController()
      const abort = () => controller.abort()
      signal?.addEventListener('abort', abort, { once: true })
      return new Promise((resolve, reject) => {
        const ready = result => { signal?.removeEventListener('abort', abort); resolve(result) }
        run(call, args, controller, ready, recovery).catch(reject).finally(() => signal?.removeEventListener('abort', abort))
      })
    }
    // Polling the bound job in the same panel must not reread a multi-hour WAV.
    // All data-bearing reads below still re-open and re-hash the current source.
    const live = job
    if (live?.libraryOnly && call.libraryOnly && !args.sourceRef && live.recording === args.recordingId &&
      live.root === call.dataRoot && live.sessionId === call.sessionId && args.audioTrack === undefined &&
      args.operation === 'progress' && !live.controller.signal.aborted) {
      await live.current()
      if (job === live) return describe(live.state, true)
    }
    return withSource(call, args, signal, async source => {
      const { file, exists, key } = await target(call, source, args)
      const active = job?.file === file && job.key === key ? job : null
      if (['pause', 'cancel'].includes(args.operation) && active) {
        await stop(active, args.operation)
      }
      if (['pause', 'cancel'].includes(args.operation) && exists) {
        // An explicit user stop supersedes a queued AI continuation, including
        // when the pressure guard finished just before the stop arrived.
        return lock(call, source, async () => {
          await source.current()
          return database(file, true, (db, state) => {
            if (state?.key !== key) return describe(null)
            if (state.status === 'paused') {
              state.token = randomUUID()
              state.message = undefined
              if (args.operation === 'cancel') state.status = 'cancelled'
              saveProgress(db, state)
            }
            return describe(state, job?.token === state.token)
          })
        })
      }
      if (args.operation === 'clear') {
        if (job?.file === file) throw busy()
        await lock(call, source, async () => {
          await source.current()
          if (job?.file === file) throw busy()
          if (exists) await fs.rm(file, { force: true })
        })
        return describe(null)
      }
      if (!['progress', 'timeline', 'pause', 'cancel'].includes(args.operation)) throw invalid('无效的扫描操作。')
      if (!exists) return describe(null)
      return database(file, false, (db, state) => {
        if (state?.key !== key) return describe(null)
        const summary = describe(state, job?.token === state.token)
        if (args.operation !== 'timeline') return summary
        return { ...summary, ...timeline(db, args, source.saved), scope: scope(state), method: 'events' }
      })
    })
  }

  async function search(call, args, source) {
    const { file, key, track, exists } = await target(call, source, args)
    const { method, query, startMs, endMs, limit = 10 } = args
    if (!exists) throw missing()
    if (method === 'events') return database(file, false, (db, state) => {
      if (state?.key !== key) throw missing()
      return { method, scope: scope(state), ...timeline(db, args, source.saved) }
    })
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw invalid('结果数应为 1 至 20。')
    const runtime = await acousticRuntime(store)
    const state = database(file, false, (_, s) => s)
    if (state?.key !== key || !state.options[method]) throw missing()
    if (!runtime.available[method] || state.versions[method] !== runtime.versions[method]) {
      throw invalid('所需向量模型未配置或已变化，请检查后重新扫描。')
    }
    let reference, prompt
    if (method === 'sound') {
      if (![startMs, endMs].every(Number.isSafeInteger) || startMs < 0 || endMs > source.info.durationMs ||
        endMs - startMs < 200 || endMs - startMs > 15000) throw invalid('请选择 0.2 至 15 秒的原声片段。')
      reference = await extractPcm(source.file, source.info, track, { startMs, endMs }, codec, source.signal)
      if (!reference) throw invalid('参考片段没有音频。')
    } else {
      if (typeof query !== 'string' || !query.trim() || query.length > 240) throw invalid('请提供 1 至 240 字的声音描述。')
      prompt = clapPrompt(query.trim())
    }
    const result = await startModel(store, method, source.signal, async () => {
      const worker = openAcoustics(runtime, source.signal)
      try { return await worker.request(prompt ? { query: prompt } : { reference: true }, reference?.pcm) }
      finally { worker.close() }
    })
    if (!result.vector) throw invalid('参考片段没有足够的声音。')
    const vector = floats(result.vector, dimensions[method])
    await source.current()
    return database(file, false, (db, current) => {
      if (current?.token !== state.token) throw invalid('索引已更改，请重新检索。')
      const hits = vectorHits(db, method, vector, reference, limit)
      const weak = hits.length && hits[0].score < (prompt ? .08 : .5)
      return { method, prompt, scope: scope(current) + (prompt ? '检索描述 “' + prompt + '”。' : '已排除参考区间。') +
        (weak ? '最高相似度偏低，可能没有匹配声音。' : '') + '按余弦相似度排序，候选不代表实际存在，请回听确认。', hits }
    })
  }

  async function preview(call, args, signal) {
    if (!call.libraryOnly) throw invalid('只支持录音库试听。')
    const { startMs, endMs } = args
    if (![startMs, endMs].every(Number.isSafeInteger) || startMs < 0 || endMs - startMs < 200 || endMs - startMs > 30000) {
      throw invalid('请选择 0.2 至 30 秒试听。')
    }
    return withSource(call, args, signal, async source => {
      const track = chooseTrack(source.info.tracks, 'audio')
      const runtime = await acousticRuntime(store)
      if (!runtime.available.stems || !track) throw invalid('未配置本机分轨组件或没有音轨。')
      if (job || previewing) throw busy()
      previewing = true
      let worker
      try {
        const clip = await extractPcm(source.file, source.info, track, args, codec, source.signal)
        if (!clip) throw invalid('该范围内没有音频。')
        const { stems } = await startModel(store, 'stems', source.signal, () => {
          worker = openAcoustics(runtime, source.signal)
          return worker.request({ preview: true }, clip.pcm)
        })
        return { startMs, endMs: clip.endMs, vocals: asWav(stems[0], clip.pcm.length), bed: asWav(stems[1], clip.pcm.length) }
      } finally { worker?.close(); previewing = false }
    })
  }

  function forget(dataRoot, id) {
    if (job?.root === dataRoot && job.recording === id) {
      job.deleted = true
      job.controller.abort()
    }
  }
  return { archive, search, preview, forget, isBusy: () => !!job || previewing }
}
