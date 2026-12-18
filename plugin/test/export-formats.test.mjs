import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMarkdown, renderSrt, renderTxt } from '../host/export-formats.js'

const meta = {
  title: '渠道洽谈',
  durationMs: 5200,
  createdAt: '2026-11-26T08:00:00.000Z',
}

const transcript = {
  textRevision: 2,
  segments: [
    { id: 'seg-1', startMs: 0, endMs: 1200, text: '开场' },
    { id: 'seg-2', startMs: 1200, endMs: 2600, text: '讨论渠道政策', editedText: '确认渠道政策' },
    { id: 'seg-3', startMs: 2600, endMs: 4100, text: '确定试点' },
  ],
}

test('Markdown export uses corrected transcript text and interval timestamps', () => {
  const markdown = renderMarkdown(meta, transcript)
  assert.match(markdown, /^# 渠道洽谈/)
  assert.match(markdown, /转写版本：r2/)
  assert.match(markdown, /\*\*\[00:01–00:02\]\*\* 确认渠道政策/)
  assert.doesNotMatch(markdown, /讨论渠道政策/)
})

test('TXT and SRT export the same corrected text with their own timestamps', () => {
  const text = renderTxt(meta, transcript)
  const subtitles = renderSrt(transcript)
  assert.match(text, /\[00:01\] 确认渠道政策/)
  assert.match(subtitles, /2\n00:00:01,200 --> 00:00:02,600\n确认渠道政策/)
  assert.doesNotMatch(text + subtitles, /讨论渠道政策/)
})
