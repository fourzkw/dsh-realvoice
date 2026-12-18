import { spawn } from 'node:child_process'
import { attachmentError } from './attachment-audio.js'

const inputFlags = ['-protocol_whitelist', 'file', '-format_whitelist', 'wav,mp3,mov,aac,ogg,flac,matroska,webm']
const fail = () => attachmentError('media-decode', '无法读取这段媒体，请检查格式、时间范围及轨道。', 415)
const seconds = ms => (ms / 1000).toFixed(6)
const ms = value => Number.isFinite(Number(value)) ? Math.round(Number(value) * 1000) : null
const clean = value => String(value ?? '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 32)

export function runLimited(command, args, { input, limit, signal, timeout = 45000, diagnostic = false, cwd, env } = {}) {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, {
      stdio: ['pipe', 'pipe', diagnostic ? 'pipe' : 'ignore'], windowsHide: true, shell: false, cwd, env,
    })
    const chunks = [], diagnostics = []
    let count = 0, logBytes = 0, error
    function stop(reason) {
      error ||= reason
      proc.kill('SIGKILL')
    }
    const timer = setTimeout(() => stop(attachmentError('media-timeout', '媒体处理超时，请缩小时间范围。', 408)), timeout)
    const abort = () => stop(signal.reason)
    signal?.addEventListener('abort', abort, { once: true })
    proc.once('error', () => stop(attachmentError('decoder-unavailable', '本地媒体处理组件无法启动，请检查 FFmpeg、FFprobe 或声音事件引擎。', 503)))
    proc.stdin.on('error', () => {})
    proc.stdout.on('data', data => {
      count += data.length
      if (count > limit) return stop(attachmentError('media-limit', '片段过大，请缩短时段或降低分辨率。', 413))
      chunks.push(data)
    })
    proc.stderr?.on('data', data => {
      // showinfo only. Never relay process output, file names or metadata.
      logBytes += data.length
      if (logBytes > 512 * 1024) return stop(fail())
      diagnostics.push(data)
    })
    proc.once('close', code => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (signal?.aborted) return reject(signal.reason)
      if (error || code !== 0) return reject(error || fail())
      resolve({ data: Buffer.concat(chunks), log: Buffer.concat(diagnostics).toString('utf8') })
    })
    proc.stdin.end(input)
  })
}

function fpsOf(ratio) {
  const [a, b] = String(ratio).split('/').map(Number)
  return a > 0 && b > 0 && Number.isFinite(a / b) ? Math.round(a / b * 1000) / 1000 : null
}

export async function probeMedia(file, config, signal) {
  const { data } = await runLimited(config.ffprobeCommand || 'ffprobe', [
    '-v', 'error', ...inputFlags, '-show_entries',
    'format=start_time,duration:stream=index,codec_type,codec_name,start_time,duration,width,height,avg_frame_rate,r_frame_rate,channels,sample_rate:stream_tags=language:stream_disposition=attached_pic:stream_side_data=rotation',
    '-of', 'json', '-i', file,
  ], { limit: 256 * 1024, signal, timeout: 20000 })
  let info
  try { info = JSON.parse(data) } catch { throw fail() }
  const streams = (info.streams || []).filter(s => (s.codec_type === 'audio' || s.codec_type === 'video')
    && !s.disposition?.attached_pic && Number.isSafeInteger(s.index))
  if (!streams.length || streams.length > 64) throw fail()
  const originMs = ms(info.format?.start_time) ?? Math.min(...streams.map(s => ms(s.start_time) ?? 0))
  const tracks = streams.map(s => {
    const startMs = (ms(s.start_time) ?? originMs) - originMs
    const track = { index: s.index, type: s.codec_type, codec: clean(s.codec_name), startMs, durationMs: ms(s.duration) }
    if (s.tags?.language) track.language = clean(s.tags.language)
    if (s.codec_type === 'video') {
      const rotation = Number(s.side_data_list?.find(v => v.rotation != null)?.rotation) || 0
      return { ...track, width: s.width, height: s.height, rotation, fps: fpsOf(s.avg_frame_rate) || fpsOf(s.r_frame_rate) }
    }
    return { ...track, channels: s.channels, sampleRate: Number(s.sample_rate) || null }
  })
  const durationMs = Math.max(ms(info.format?.duration) || 0, ...tracks.map(t => t.durationMs ? t.startMs + t.durationMs : 0))
  if (!(durationMs > 0)) throw fail()
  if (durationMs > config.maxDurationMs) throw attachmentError('media-too-long', '媒体超过 4 小时，请先截取所需区间。', 413)
  return { durationMs, originMs, tracks }
}

function input(file, start, end, info) {
  // Seek to before the requested window, keep source PTS. The filters below
  // trim in the same absolute timeline, even for late-starting audio tracks.
  const seek = Math.max(0, start - 1200)
  return ['-nostdin', '-hide_banner', '-nostats', '-copyts', ...inputFlags,
    '-threads', '2', '-ss', seconds(seek), '-t', seconds(end - seek + 1200 + Math.max(0, info.originMs)), '-i', file]
}

export async function extractPcm(file, info, track, window, config, signal) {
  const startMs = Math.max(track.startMs, window.startMs)
  const endMs = Math.min(window.endMs, track.durationMs ? track.startMs + track.durationMs : info.durationMs)
  if (endMs <= startMs) return null
  const start = seconds(info.originMs + startMs), end = seconds(info.originMs + endMs)
  const n = (endMs - startMs) * 16
  const { data } = await runLimited(config.ffmpegCommand || 'ffmpeg', [
    '-v', 'error', ...input(file, startMs, endMs, info), '-map', '0:' + track.index, '-vn', '-sn', '-dn',
    '-af', `atrim=start=${start}:end=${end},asetpts=PTS-(${start})/TB,aresample=16000:async=1:first_pts=0,atrim=end_sample=${n}`,
    '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1',
  ], { limit: n * 2 + 16, signal })
  if (!data.length) return null
  if (data.length % 2 !== 0) throw fail()
  return { pcm: data, startMs, endMs: startMs + Math.round(data.length / 32) }
}

export async function extractFrames(file, info, track, window, config, signal, maxBytes) {
  const { startMs, endMs, fps, resolution, frameLimit } = window
  if (track.width * track.height > 40_000_000 || track.width > 16384 || track.height > 16384) {
    throw attachmentError('frame-size', '源画面尺寸超过安全解码上限。', 413)
  }
  const start = seconds(info.originMs + startMs), end = seconds(info.originMs + endMs)
  const slot = v => `floor((${v}-(${start}))*${fps}+0.00001)`
  const filter = [
    `trim=start=${start}:end=${end}`,
    `select='isnan(prev_selected_t)+gt(${slot('t')},${slot('prev_selected_t')})'`,
    `scale='min(${resolution},iw)':'min(${resolution},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`,
    ...(window.motion ? ['scdet=threshold=100', 'metadata=mode=print:key=lavfi.scd.mafd'] : []),
    'settb=1/1000000', 'showinfo=checksum=0',
  ].join(',')
  const { data, log } = await runLimited(config.ffmpegCommand || 'ffmpeg', [
    '-v', 'info', ...input(file, startMs, endMs, info), '-map', '0:' + track.index, '-an', '-sn', '-dn',
    '-vf', filter, '-fps_mode', 'passthrough', '-frames:v', String(frameLimit),
    '-threads', '1', '-pix_fmt', 'yuvj420p', '-c:v', 'mjpeg', '-q:v', '4', '-f', 'image2pipe', 'pipe:1',
  ], { limit: maxBytes, signal, diagnostic: true })
  const times = [...log.matchAll(/^\[Parsed_showinfo_\d+ [^\]]+\]\s+n:\s*\d+\s+pts:\s*(-?\d+)\s+pts_time:/gm)]
    .map(match => Math.round(Number(match[1]) / 1000) - info.originMs)
  const changes = window.motion ? [...log.matchAll(/lavfi\.scd\.mafd=(\d+(?:\.\d+)?)/g)].map(m => Number(m[1])) : []
  const result = []
  let offset = 0
  while (offset < data.length) {
    const finish = data.indexOf(Buffer.from([0xff, 0xd9]), offset)
    const timeMs = times[result.length]
    if (finish < 0 || data[offset] !== 0xff || data[offset + 1] !== 0xd8 || result.length >= frameLimit
      || !Number.isSafeInteger(timeMs) || timeMs < startMs || timeMs >= endMs) throw fail()
    result.push({ timeMs, data: data.subarray(offset, finish + 2),
      ...(window.motion ? { change: changes[result.length] } : {}) })
    offset = finish + 2
  }
  return result
}

export async function videoPreview(file, info, window, config, signal) {
  const { video, audio, startMs, endMs } = window
  if (video.width * video.height > 40_000_000 || video.width > 16384 || video.height > 16384) throw fail()
  const start = seconds(info.originMs + startMs), end = seconds(info.originMs + endMs)
  // Match frame cues on the original time grid, including non-frame-aligned seeks.
  const videoFilter = [`trim=start=${start}:end=${end}`, 'settb=1/1000000', `setpts=PTS-(${start})/TB`,
    "scale='min(960,iw)':'min(960,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"].join(',')
  const hasAudio = audio && audio.startMs < endMs && (!audio.durationMs || audio.startMs + audio.durationMs > startMs)
  const mappedAudio = hasAudio ? [
    '-map', '0:' + audio.index, '-af',
    `atrim=start=${start}:end=${end},asetpts=PTS-(${start})/TB,aresample=48000:async=1:first_pts=0`,
    '-c:a', 'aac', '-ac', '2', '-b:a', '128k',
  ] : ['-an']
  const { data } = await runLimited(config.ffmpegCommand || 'ffmpeg', [
    '-v', 'error', ...input(file, startMs, endMs, info), '-map', '0:' + video.index,
    '-vf', videoFilter, '-fps_mode:v', 'vfr', '-enc_time_base:v', '1:1000',
    '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '24',
    '-pix_fmt', 'yuv420p', '-bf', '0', '-g', '48', ...mappedAudio,
    // Delay the initial movie header so the muxer can describe the AAC
    // priming samples. An empty initial header shifts both tracks forward.
    '-map_metadata', '-1', '-sn', '-dn', '-movflags', 'frag_keyframe+delay_moov+default_base_moof', '-f', 'mp4', 'pipe:1',
  ], { limit: 32 * 1024 * 1024, signal, timeout: 60000 })
  if (!data.length) throw fail()
  return data
}
