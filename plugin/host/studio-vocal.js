import { open, writeFile } from 'node:fs/promises'
import { inspectWav } from './speech.js'
import { fail } from './studio-assets.js'

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
const db = power => 10 * Math.log10(Math.max(1e-12, power))

// Only internal, time-aligned PCM16 stems reach this processor. Work in
// two-second blocks; retain only 100 envelope samples per second in memory.
async function* blocks(file, rate, signal, edit = false) {
  const handle = await open(file, edit ? 'r+' : 'r')
  try {
    const buf = Buffer.alloc(rate * 8)
    const header = buf.subarray(0, (await handle.read(buf, 0, 65536, 0)).bytesRead)
    const info = inspectWav(header)
    if (!info || info.audioFormat !== 1 || info.channels !== 2 || info.bitsPerSample !== 16 || info.sampleRate !== rate) {
      fail('format', '人声处理需要工程采样率的双声道 PCM16。', 422)
    }
    const length = header.readUInt32LE(info.dataOffset - 4)
    const prefix = edit && Buffer.from(header.subarray(0, info.dataOffset))
    for (let pos = 0; pos < length; pos += buf.length) {
      signal.throwIfAborted()
      const size = Math.min(buf.length, length - pos)
      if (size % 4 || (await handle.read(buf, 0, size, info.dataOffset + pos)).bytesRead !== size) {
        fail('alignment', '人声轨数据不完整。', 422)
      }
      const save = async () => {
        if ((await handle.write(buf, 0, size, info.dataOffset + pos)).bytesWritten !== size) {
          fail('alignment', '分轨写入不完整。', 422)
        }
      }
      yield { pcm: new Int16Array(buf.buffer, buf.byteOffset, size / 2), prefix: !pos && prefix, save }
    }
  } finally { await handle.close() }
}

// For 48 kHz sessions, only one estimate needs resampling. Reconstruct the
// other from native PCM so high frequencies and rounding errors do not vanish.
// Only the unpublished estimate may be adjusted to keep both within PCM16.
export async function complement(source, estimate, output, rate, signal) {
  const input = blocks(source, rate, signal)
  const mismatch = () => fail('alignment', '分轨与原始音轨长度不一致。', 422)
  async function* difference() {
    for await (const { pcm, prefix, save } of blocks(estimate, rate, signal, true)) {
      if (prefix) yield prefix
      const other = (await input.next()).value?.pcm
      if (other?.length !== pcm.length) mismatch()
      let corrected = false
      for (let i = 0; i < pcm.length; i++) {
        const delta = other[i] - pcm[i]
        const value = clamp(delta, -32768, 32767)
        if (delta !== value) { pcm[i] = other[i] - value; corrected = true }
        other[i] = value
      }
      if (corrected) await save()
      yield Buffer.from(other.buffer, other.byteOffset, other.byteLength)
    }
    if (!(await input.next()).done) mismatch()
  }
  try { await writeFile(output, difference(), { signal }) }
  finally { await input.return() }
}

// Both singing engines listen in mono. Check the same downmix for
// references, selected vocals and returned takes, including phase cancellation.
async function* monoLevels(file, rate, signal) {
  const step = rate / 5
  for await (const { pcm } of blocks(file, rate, signal)) {
    for (let i = 0; i < pcm.length; i += step) {
      const end = Math.min(i + step, pcm.length)
      let sum = 0, peak = 0
      for (let j = i; j < end; j += 2) {
        const x = (pcm[j] + pcm[j + 1]) / 65536
        sum += x * x
        peak = Math.max(peak, Math.abs(x))
      }
      yield { power: 2 * sum / (end - i), frames: (end - i) / 2, clipped: peak >= .999 }
    }
  }
}

export async function requireSignal(file, rate, signal, converted = false) {
  for await (const frame of monoLevels(file, rate, signal)) if (frame.power >= 1e-6) return
  fail('silent', converted ? '换声结果接近无声，请检查音色参考或更换选段。' :
    '待换声的人声接近无声，请避开前奏或重新选择原歌手参考。', 422)
}

// SVC can produce loud hiss during a digital rest. Clean only the unpublished
// take. Keep 100 ms beside each phrase, then fade over 50 ms into the gap.
export async function silenceRests(guide, vocal, rate, signal) {
  const gaps = [], hold = rate / 10, fade = rate / 20
  let at = 0, quiet = 0
  function finish(tail = false) {
    if (quiet >= 4 * hold) gaps.push([at === quiet ? -fade : at - quiet + hold, tail ? Infinity : at - hold])
    quiet = 0
  }
  for await (const { power, frames } of monoLevels(guide, rate, signal)) {
    if (db(power) < -72) quiet += frames
    else if (quiet) finish()
    at += frames
  }
  finish(true)
  if (!gaps.length) return

  let offset = 0, next = 0
  for await (const { pcm, save } of blocks(vocal, rate, signal, true)) {
    const end = offset + pcm.length / 2
    let changed = false
    while (next < gaps.length && gaps[next][0] < end) {
      const [from, to] = gaps[next]
      for (let i = Math.max(from, offset); i < Math.min(end, to); i++) {
        const j = 2 * (i - offset)
        const distance = Math.min(i - from, to - 1 - i)
        const gain = distance >= fade ? 0 : .5 + .5 * Math.cos(Math.PI * distance / fade)
        pcm[j] = Math.round(pcm[j] * gain)
        pcm[j + 1] = Math.round(pcm[j + 1] * gain)
      }
      changed = true
      if (to > end) break
      next++
    }
    if (changed) await save()
    if (next === gaps.length) break
    offset = end
  }
}

// Scoring 100 ms blocks keeps long intros out of the proposed excerpt.
export async function referenceStart(file, rate, lengthMs, signal) {
  const power = [], clipped = []
  for await (const frame of monoLevels(file, rate, signal)) {
    power.push(frame.power)
    clipped.push(frame.clipped)
  }
  const n = Math.min(power.length, Math.ceil(lengthMs / 100))
  const threshold = Math.max(-60, db(power.toSorted((a, b) => a - b)[Math.floor(power.length * .95)]) - 34)
  const reward = power.map((p, i) => clamp((db(p) - threshold) / 15, 0, 1) - (clipped[i] ? .65 : 0))
  let total = 0, best = -Infinity, start = 0
  for (let i = 0; i < reward.length; i++) {
    total += reward[i] - (reward[i - n] || 0)
    if (i < n - 1) continue
    const score = total - .4 * (reward[i - n + 1] + reward[i])
    if (score > best) { best = score; start = i - n + 1 }
  }
  if (!n || power.slice(start, start + n).reduce((x, y) => x + y, 0) / n < 1e-6) {
    fail('reference', '参考歌声过轻、无声或左右声道相消，请换一段清晰独唱。', 422)
  }
  return start * 100
}

// Centered smoothing leaves consonants and rests in their original positions.
function smooth(x, radius) {
  const out = new Float32Array(x.length)
  let sum = 0
  for (let i = -radius; i < x.length; i++) {
    if (i + radius < x.length) sum += x[i + radius]
    if (i > radius) sum -= x[i - radius - 1]
    if (i >= 0) out[i] = sum / (Math.min(x.length, i + radius + 1) - Math.max(0, i - radius))
  }
  return out
}

async function levels(file, rate, count, signal) {
  const level = new Float32Array(count), treble = new Float32Array(count)
  const step = rate / 50 // 10 ms, two interleaved channels
  let i = 0
  for await (const { pcm } of blocks(file, rate, signal)) {
    for (let a = 0; a < pcm.length; a += step) {
      let full = 0, high = 0
      const b = Math.min(a + step, pcm.length)
      for (let j = a; j < b; j++) {
        full += pcm[j] ** 2
        if (j >= 2) high += (pcm[j] - pcm[j - 2]) ** 2
      }
      level[i] = full / ((b - a) * 32768 ** 2)
      treble[i++] = high / ((b - a) * 32768 ** 2)
    }
  }
  return { level: smooth(level, 5).map(db), treble: smooth(treble, 2).map(db) }
}

function curves(source, converted) {
  const guide = source.level, voice = converted.level
  // Estimate the level difference only where both singers are active.
  const reference = guide.slice().sort()[Math.floor(guide.length * .95)]
  const gate = clamp(reference - 42, -76, -48)
  const diff = guide.map((v, i) => v - voice[i])
  const active = diff.filter((_, i) => guide[i] > gate + 20 && voice[i] > -55).sort()
  const offset = active[Math.floor(active.length / 2)] || 0
  const gain = guide.map((v, i) => {
    const presence = clamp((v - gate) / 15, 0, 1)
    const correction = clamp((diff[i] - offset) * .64, -2.7, 2.7)
    return presence * 10 ** ((clamp(offset, -10, 10) + correction) / 20)
  })
  // Attenuate only excess brightness relative to the guide at this instant.
  const soften = converted.treble.map((v, i) => {
    const excess = v - voice[i] - (source.treble[i] - guide[i])
    return clamp((excess - 3) * .065, 0, .45) * clamp((v + 48) / 12, 0, 1)
  })
  return { gain: smooth(gain, 3), soften: smooth(soften, 1) }
}

export async function followVoice(guide, vocal, output, rate, durationMs, signal) {
  const count = Math.ceil(durationMs / 10)
  const [a, b] = await Promise.all([guide, vocal].map(f => levels(f, rate, count, signal)))
  const { gain, soften } = curves(a, b)
  async function* adjusted() {
    const step = rate / 100
    const alpha = 1 - Math.exp(-2 * Math.PI * 5400 / rate)
    const lp = [0, 0]
    let frame = 0
    for await (const { pcm } of blocks(vocal, rate, signal)) {
      const out = new Float32Array(pcm.length)
      for (let j = 0; j < pcm.length; j += 2, frame++) {
        const x = Math.max(0, frame / step - .5)
        const i = Math.min(count - 1, Math.floor(x)), k = Math.min(count - 1, i + 1)
        const g = gain[i] + (x - i) * (gain[k] - gain[i])
        const s = soften[i] + (x - i) * (soften[k] - soften[i])
        for (let c = 0; c < 2; c++) {
          const v = pcm[j + c] / 32768
          lp[c] += alpha * (v - lp[c])
          out[j + c] = (v + s * (lp[c] - v)) * g
        }
      }
      yield Buffer.from(out.buffer)
    }
  }
  await writeFile(output, adjusted(), { signal })
}

// A short diffuse stereo room with distinct early reflections. No direct
// impulse: the dry vocal is mixed exactly once, with no added latency.
export function room(rate) {
  const ir = new Float32Array(2 * rate)
  let seed = 3497
  for (let c = 0; c < 2; c++) {
    let low = 0, high = 0, energy = 0
    for (let i = 0; i < rate; i++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      const t = i / rate
      high += .59 * (seed / 2147483648 - 1 - high)
      low += .031 * (high - low)
      const y = (high - low) * Math.exp(-6.908 * t / .86) * clamp((t - .028) * 71, 0, 1)
      ir[2 * i + c] = y
      energy += y * y
    }
    const scale = .64 / Math.sqrt(energy)
    for (let i = c; i < ir.length; i += 2) ir[i] *= scale
    for (const [delay, gain] of [[.022 + .005 * c, .31], [.039 - .004 * c, -.16], [.06 + .005 * c, .16]]) {
      ir[2 * Math.round(delay * rate) + c] += gain
    }
  }
  return Buffer.from(ir.buffer)
}
