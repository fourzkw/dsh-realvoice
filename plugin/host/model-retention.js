// One timer per idle, reusable worker. Engines cancel it before admitting
// work and arm it again after the last user leaves, including cancelled jobs.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { writeJsonAtomic } from './storage.js'
import { VoiceError } from './voice-profile.js'

export const defaultIdleMinutes = 10
const valid = n => Number.isInteger(n) && n >= 0 && n <= 1440
const validId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,99}$/.test(id)

export function createRetention(store) {
  const file = path.join(store.bootstrap, 'model-retention.json')
  const idle = new Map()
  let overrides = new Map()
  let writing = Promise.resolve(), stopped = false
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    if (saved.version === 1) for (const [id, value] of Object.entries(saved.idleMinutes || {})) {
      if (validId(id) && valid(value)) overrides.set(id, value)
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error('请检查 model-retention.json 的格式和读取权限。')
  }

  const minutes = id => overrides.get(id) ?? defaultIdleMinutes
  function cancel(id) {
    clearTimeout(idle.get(id)?.timer)
    idle.delete(id)
  }
  function arm(id, item) {
    clearTimeout(item.timer)
    const value = minutes(id)
    if (!value) return
    const remaining = item.since + value * 60_000 - Date.now()
    item.timer = setTimeout(() => {
      if (idle.get(id) !== item || stopped) return
      idle.delete(id)
      item.release()
      store.changed?.()
    }, Math.max(1, remaining)).unref()
  }
  function ready(id, release) {
    if (stopped) return
    cancel(id)
    const item = { since: Date.now(), release }
    idle.set(id, item)
    arm(id, item)
  }
  function save(id, value) {
    if (!validId(id) || !valid(value)) throw new VoiceError('model-retention', '请选择常驻或 1 至 1440 分钟的空闲时间。')
    const job = writing.then(async () => {
      const next = new Map(overrides)
      if (value === defaultIdleMinutes) next.delete(id)
      else next.set(id, value)
      await writeJsonAtomic(file, { version: 1, idleMinutes: Object.fromEntries(next) }, { mode: 0o600 })
      overrides = next
      if (idle.has(id)) arm(id, idle.get(id))
      store.changed?.()
      return { model: id, idleMinutes: value }
    })
    writing = job.catch(() => {})
    return job
  }
  function dispose() {
    stopped = true
    for (const id of idle.keys()) cancel(id)
    return writing
  }
  return { minutes, save, ready, cancel, dispose }
}
