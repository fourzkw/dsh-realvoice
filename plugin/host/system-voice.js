/** Optional Windows offline engine. Only a fixed program goes on the command
 * line. Requests and audio use the private pipes of a short-lived SAPI worker.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { inspectWav } from './speech.js'
import { VoiceError } from './voice-profile.js'

const BRIDGE = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$voice = [System.Speech.Synthesis.SpeechSynthesizer]::new()
$utf8 = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $utf8
try {
  while ($null -ne ($line = [Console]::ReadLine())) {
    try {
      $item = ConvertFrom-Json -InputObject ($utf8.GetString([Convert]::FromBase64String($line)))
      if ($item.action -eq 'list') {
        $names = @(foreach ($v in $voice.GetInstalledVoices()) {
          if ($v.Enabled) { @{ name = $v.VoiceInfo.Name; lang = $v.VoiceInfo.Culture.Name } }
        })
        $reply = @{ voices = $names }
      } else {
        $voice.SelectVoice($item.name)
        $voice.Rate = [int]$item.rate
        $stream = [System.IO.MemoryStream]::new()
        try {
          $voice.SetOutputToWaveStream($stream)
          $voice.Speak([string]$item.text)
          $voice.SetOutputToNull()
          $reply = @{ wav = [Convert]::ToBase64String($stream.ToArray()) }
        } finally { $stream.Dispose() }
      }
      [Console]::WriteLine((ConvertTo-Json -InputObject $reply -Compress -Depth 4))
    } catch { [Console]::WriteLine('{"failed":true}') }
  }
} finally { $voice.Dispose() }
`

const unavailable = '未发现可用的 Windows 离线语音。请检查系统的语音包，或选择其他引擎。'
const failure = () => new VoiceError('system-voice-failed', 'Windows 合成失败，请检查系统语音包，并选择与台词语言相符的音色。', 503)

export function createSystemVoice() {
  let worker, pending, timer, catalog, probing
  let disposed = false

  function close(error = failure()) {
    clearTimeout(timer)
    const child = worker
    worker = undefined
    if (child) child.kill()
    const current = pending
    pending = undefined
    current?.reject(error)
  }

  function start() {
    const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const child = worker = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', BRIDGE], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    })
    const died = () => { if (child === worker) close() }
    child.once('error', died)
    child.once('close', died)
    child.stdin.on('error', died)
    child.stdout.on('error', died)
    let size = 0, parts = []
    child.stdout.on('data', chunk => {
      if (worker !== child || !pending) return
      size += chunk.length
      if (size > 85 * 1024 * 1024) return close()
      parts.push(chunk)
      if (chunk.at(-1) !== 10) return
      try {
        const value = JSON.parse(Buffer.concat(parts, size).toString('utf8').replace(/^\uFEFF/, ''))
        size = 0
        parts = []
        if (value.failed) return close()
        const request = pending
        pending = undefined
        request.resolve(value)
      } catch { close() }
    })
  }

  async function invoke(input, signal) {
    signal?.throwIfAborted()
    if (disposed) throw failure()
    if (pending) throw new VoiceError('tts-busy', '系统音色正在使用中，请稍后重试。', 409)
    clearTimeout(timer)
    if (!worker) start()
    const cancel = () => close(signal.reason)
    signal?.addEventListener('abort', cancel, { once: true })
    timer = setTimeout(() => close(), input.action === 'list' ? 12_000 : 120_000)
    try {
      return await new Promise((resolve, reject) => {
        pending = { resolve, reject }
        worker.stdin.write(Buffer.from(JSON.stringify(input)).toString('base64') + '\n')
      })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      if (worker) timer = setTimeout(() => close(), 30_000).unref()
    }
  }

  async function status(refresh = false) {
    if (process.platform === 'win32' && process.env.SystemRoot && !disposed) {
      if ((!catalog || refresh) && !probing && !pending) {
        probing = invoke({ action: 'list' }).then(result => {
          catalog = result.voices.filter(v => v.name).map(v => ({
            id: 'win-' + createHash('sha256').update(v.name).digest('hex').slice(0, 16),
            name: v.name, language: v.lang || 'auto',
          })).sort((a, b) => Number(b.language.startsWith('zh')) - Number(a.language.startsWith('zh')))
        }).catch(() => { catalog = undefined }).finally(() => { probing = undefined })
      }
      if (probing) await probing
    }
    const voices = catalog || []
    const available = voices.length > 0
    async function render({ voice, text, speed, signal }) {
      const selected = voices.find(v => v.id === voice)
      if (!selected) throw failure()
      const rate = Math.round(Math.log2(speed || 1) * 5)
      const reply = await invoke({ action: 'say', name: selected.name, text, rate }, signal)
      const buffer = Buffer.from(reply.wav || '', 'base64')
      if (buffer.length > 60 * 1024 * 1024 || !inspectWav(buffer)) throw failure()
      return buffer
    }
    return {
      mode: 'system', label: 'Windows 离线语音', source: 'system', available, configured: available,
      message: available ? '' : unavailable, voices, models: [], maxTextLength: 5000,
      speeds: [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2], render,
      async synthesize(request) {
        const buffer = await render(request)
        await fs.writeFile(request.outputPath, buffer, { signal: request.signal })
        return { info: inspectWav(buffer), bytes: buffer.length, engine: 'Windows' }
      },
    }
  }
  return { status, dispose() { disposed = true; close() } }
}
