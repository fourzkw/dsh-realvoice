import { formatTime } from './speech.js'

export function renderSrt(transcript) {
  return transcript.segments.map((segment, index) => {
    const text = segment.editedText == null ? segment.text : segment.editedText
    return `${index + 1}\n${srtTime(segment.startMs)} --> ${srtTime(segment.endMs)}\n${text.replace(/\r?\n/g, ' ')}\n`
  }).join('\n')
}

function srtTime(ms) {
  const total = Math.max(0, Math.round(ms))
  const hours = Math.floor(total / 3600000)
  const minutes = Math.floor((total % 3600000) / 60000)
  const seconds = Math.floor((total % 60000) / 1000)
  const millis = total % 1000
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`
}

export function renderTxt(meta, transcript) {
  const lines = [meta.title, `时长 ${formatTime(meta.durationMs)} · ${new Date(meta.createdAt).toLocaleString('zh-CN')}`, '']
  lines.push('【转写】', '')
  for (const segment of transcript.segments) {
    const text = segment.editedText == null ? segment.text : segment.editedText
    lines.push(`[${formatTime(segment.startMs)}] ${text}`)
  }
  return `${lines.join('\n')}\n`
}

export function renderMarkdown(meta, transcript) {
  const lines = [`# ${meta.title}`, '', `- 时长：${formatTime(meta.durationMs)}`, `- 导入：${new Date(meta.createdAt).toLocaleString('zh-CN')}`, `- 转写版本：r${transcript.textRevision}`, '']
  lines.push('## 转写', '')
  for (const segment of transcript.segments) {
    const text = segment.editedText == null ? segment.text : segment.editedText
    lines.push(`**[${formatTime(segment.startMs)}–${formatTime(segment.endMs)}]** ${text}`, '')
  }
  return `${lines.join('\n')}\n`
}
