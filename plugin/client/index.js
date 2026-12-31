// DeepSeek Harness entry. The native voice controls, session events and
// previous chat cards belong here. The editor opens in the shared Web app.
window.__ModuleLoader__.load({
  id: 'dsh-realvoice',
  factory(require) {
    return {
      inject: ['slots', 'connection'],
      async apply(ctx) {
        const { create } = await require.async('./client.ui.js')
        const ui = create({ React: require('react'), sections: {
          harness: () => require.async('./client.harness.js'),
          voice: () => require.async('./client.voice.js'),
          media: () => require.async('./client.media.js'),
        } })
        mount(ctx, ui)
      },
    }

    function mount(ctx, ui) {
      const { React, h, API, fetchAudio, SAMPLE_RATE, INK, MUTED, FAINT, SOFT, BRAND, ON_BRAND, LINK, DANGER,
        styles, lazyComponent, followUnavailable, callModes, evidenceSources, checkStates,
        sessionPath, request, encodeWav, describeError, formatBytes, voicePath, jsonPost, requestKey, voiceIcon } = ui
      const { useEffect, useRef, useState } = React
      const MediaReview = lazyComponent('media', 'MediaReview')
      let voiceRuntime

      function spokenText(value) {
        // Also suppress unfinished fences and URLs while tokens are arriving.
        return String(value || '')
          .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, '\n')
          .replace(/`[^`\n]*(?:`|\n|$)/g, ' ')
          .replace(/!\[[^\]]*\](?:\([^)]*(?:\)|$))?/g, '')
          .replace(/\[([^\]]+)\]\([^)]*(?:\)|$)/g, '$1')
          .replace(/(?:https?:\/\/|www\.)[^\s，。！？、）]+/gi, ' ')
          .replace(/<[^>\n]*(?:>|$)/g, ' ')
          .replace(/^\s*(?:#{1,6}|[-*+>]|[0-9]+\.)\s+/gm, '')
          .replace(/^[^\n]*\|[^\n]*\|[^\n]*$/gm, '')
          .replace(/[*_~#`]/g, '')
          .replace(/[\t ]+/g, ' ').replace(/\s*\n+\s*/g, '\n').trim()
      }

      function visibleReply(event) {
        const blocks = event?.data?.message?.content
        if (event?.type !== 'assistant/message' || event.surfaceOp !== 'append' || event.data.interrupted || !Array.isArray(blocks)) return ''
        return blocks.filter(b => b.type === 'text').map(b => b.text).join('\n')
      }

      function speakableParts(value, final = true) {
        const parts = []
        let rest = value.trimStart()
        while (rest) {
          const end = rest.search(final ? /[。！？；\n!?]|[.](?=\s|$)/ : /[。！？；\n!?]|[.](?=\s)/)
          if (!final && end < 0 && rest.length < 180) break
          let length = end < 0 ? rest.length : end + 1
          if (length > 180) {
            const cut = Math.max(...['，', '、', ',', ' '].map(c => rest.lastIndexOf(c, 177)))
            length = cut >= 48 ? cut + 1 : 178
            if (/[\uD800-\uDBFF]/.test(rest[length - 1])) length++
          }
          const phrase = rest.slice(0, length).trim()
          if (/[\p{L}\p{N}]/u.test(phrase)) parts.push(phrase)
          rest = rest.slice(length).trimStart()
        }
        return parts
      }

      function briefReply(value) {
        const sentences = speakableParts(spokenText(value))
        if (!sentences.length) return ''
        const short = s => s.length <= 84 ? s : s.slice(0, 80).replace(/[\uD800-\uDBFF]$/, '') + '…'
        const first = sentences[0]
        const last = sentences.at(-1)
        if (sentences.length === 1 || first === last) return short(first)
        return short(first) + ' ' + short(last)
      }

      // Turn state is fed only by new, contiguous session deltas. Hydration,
      // history pagination and replay must never start playback.
      function followReplies(source, options) {
        let revision = source.getSnapshot().revision
        let turn, epoch = 0, expected, ended
        const newTurn = (number, mode) => ({
          number, ...mode, step: 0, latest: '', voiced: false, sent: 0, raw: '', tasks: 0, failures: 0,
          spokenCalls: new Set(), scripted: false, retired: new Set(),
        })
        function resetStep(step) {
          if (turn.attempt) turn.retired.add(turn.attempt)
          Object.assign(turn, { step, attempt: null, raw: '', sent: 0, lastScan: 0, settled: false })
        }
        function interrupt(cut) {
          expected = null
          if (cut && turn) {
            turn.cut = turn.step
            turn.hold = true
            turn.latest = ''
            turn.spokenCalls.clear()
          }
          return { turn: turn?.number ?? null, epoch: ++epoch }
        }
        // Admission of a matching user message, not an arbitrary next chunk or
        // an Inbox receipt, is the boundary between old and redirected speech.
        function admitted() {
          const mode = options.mode()
          if (!mode) return
          const step = turn.step, retired = turn.retired
          if (turn.attempt) retired.add(turn.attempt)
          turn = { ...newTurn(turn.number, mode), step, retired }
          expected = null
        }
        function emit(value, final) {
          const parts = speakableParts(spokenText(value), final)
          for (let n = turn.sent; n < parts.length; n++) {
            turn.voiced = true
            options.say(parts[n])
            turn.sent++
          }
        }
        function consume(event, settlement) {
          const data = event?.data
          if (!data || document.hidden) return
          if (event.type === 'turn/start') {
            const mode = options.mode()
            turn = mode ? newTurn(data.turn, mode) : null
            if (turn) options.start()
            return
          }
          if (!turn) return
          if (event.type === 'user/message') {
            if (expected && data.source?.kind === 'user' && data.source.rpcId === expected) admitted()
            return
          }
          if (data.turn !== turn.number) return
          if (event.type === 'turn/end') ended = data.turn
          if (event.type === 'step/start' && data.step > turn.step) resetStep(data.step)
          if (data.step != null && data.step < turn.step) return
          if (turn.muted || turn.hold || turn.cut === turn.step) {
            if (event.type === 'turn/end') turn = null
            return
          }
          const attempt = settlement ?? data.attemptId
          if (event.type.startsWith('assistant/')) {
            if (data.step > turn.step) resetStep(data.step)
            if (turn.retired.has(attempt) || turn.settled) return
            if (attempt && turn.attempt && turn.attempt !== attempt) {
              if (event.type !== 'assistant/live-chunk') return
              resetStep(turn.step)
              options.stop()
            }
          }
          if (event.type === 'tool/call') {
            if (data.name === 'audio_workbench_say' && data.callId) turn.spokenCalls.add(String(data.callId))
            else turn.tasks++
          }
          if (event.type === 'tool/result' && event.surfaceOp === 'append') {
            const callId = String(data.message?.source?.callId)
            if (data.message?.isError) turn.failures++
            else if (turn.spokenCalls.delete(callId) && !turn.scripted && turn.reply !== 'off') {
              const script = spokenReplyOf(readToolResult(data.message).details)
              const phrases = speakableParts(spokenText(script))
              if (phrases.length) {
                if (turn.voiced) options.stop()
                turn.scripted = turn.voiced = true
                turn.latest = ''
                for (const phrase of phrases) options.say(phrase, 'script:' + callId)
              }
            }
          }
          if (turn.scripted && event.type.startsWith('assistant/')) return
          if (event.type === 'assistant/live-chunk' && turn.reply === 'full') {
            if (data.chunk?.type !== 'text-delta' || typeof data.chunk.text !== 'string') return
            if (turn.attempt !== data.attemptId) {
              turn.raw = ''
              turn.sent = turn.lastScan = 0
              turn.block = data.chunk.index
              turn.attempt = data.attemptId
            }
            if (turn.block !== data.chunk.index) {
              turn.raw += '\n'
              turn.block = data.chunk.index
            }
            turn.raw += data.chunk.text
            // Avoid rescanning a growing answer until there is a boundary.
            if (/[。！？；\n!?.]/.test(data.chunk.text) || turn.raw.length - (turn.lastScan || 0) >= 180) {
              turn.lastScan = turn.raw.length
              emit(turn.raw, false)
            }
          }
          if (event.type === 'assistant/attempt') {
            if (attempt) turn.retired.add(attempt)
            resetStep(turn.step)
            if (turn.reply === 'full') options.stop()
          }
          if (event.type === 'assistant/message') {
            if (attempt) turn.retired.add(attempt)
            turn.settled = true
            const text = visibleReply(event)
            if (text) {
              if (turn.reply === 'full') emit(text, true)
              if (turn.reply === 'brief') turn.latest = text
            }
            turn.sent = 0
            turn.raw = ''
            turn.lastScan = 0
          }
          if (event.type === 'turn/end') {
            const reason = data.reason?.kind || data.reason || data.status
            if (data.interrupted || ['aborted', 'cancelled', 'interrupted', 'forked'].includes(reason)) {
              options.stop()
            } else if (data.error || ['error', 'failed', 'blocked', 'max-tokens'].includes(reason)) {
              options.stop()
              if (turn.announce) {
                options.say(reason === 'blocked' ? '这次操作受阻，请查看会话里的提示。'
                  : reason === 'max-tokens' ? '回复达到了长度限制，请查看会话。'
                    : '这次任务没能完成，请看一下会话里的提示。')
              }
            } else if (reason === 'completed' || !reason) {
              const summary = turn.reply === 'brief' ? briefReply(turn.latest) : ''
              if (summary) options.say(summary)
              if (turn.announce && (turn.tasks || turn.failures)) {
                if (turn.failures) options.say('操作中有报错，结果请看会话。')
                else if (!summary && !turn.voiced) options.say('这轮任务已结束，可以查看结果了。')
              }
            }
            turn = null
          }
        }
        const dispose = source.subscribe(() => {
          const snapshot = source.getSnapshot()
          if (revision === snapshot.revision) return
          const change = snapshot.change
          if (revision + 1 !== snapshot.revision || change.kind === 'replace') {
            if (turn && !turn.muted) options.stop()
            turn = null
            expected = null
            options.reset?.()
          }
          revision = snapshot.revision
          if (change.kind === 'append') for (const entry of change.entries) consume(entry.event)
          if (change.kind === 'settle-assistant') {
            if (change.entry) consume(change.entry.event, change.attemptId)
            // rc.3 also retires transient chunks without an entry AFTER a
            // successful assistant/message and step/end. Only an unsettled
            // attempt was abandoned. Its completed sibling may still be playing.
            else if (turn && !turn.settled && turn.attempt === change.attemptId) {
              options.stop()
              resetStep(turn.step)
            }
          }
        })
        return {
          dispose, interrupt,
          mute() { if (turn) turn.muted = true },
          current: () => turn?.number,
          ended: number => !turn && ended === number,
          // Join an already running session without narrating its history.
          join() {
            const rows = source.getSnapshot().entries
            const boundary = rows.findLast(row => ['turn/start', 'turn/end'].includes(row.event.type))?.event
            const mode = options.mode()
            if (mode && boundary?.type === 'turn/start') {
              const number = boundary.data.turn
              const step = rows.findLast(row => row.event.type === 'step/start' && row.event.data.turn === number)?.event.data.step || 0
              turn = { ...newTurn(number, mode), step, cut: step }
            }
          },
          expect(ticket, requestId, steer) {
            if (ticket !== epoch) return
            expected = requestId
            if (turn?.hold && !steer) turn.hold = false
          },
        }
      }

      async function readSpeechResponse(response, context, schedule, signal) {
        if (!response.ok) {
          const body = await response.json().catch(() => null)
          throw new Error(body?.message || describeError(body, response.status))
        }
        if (!/^audio\/pcm\b/.test(response.headers.get('content-type') || '')) {
          const buffer = await context.decodeAudioData(await response.arrayBuffer())
          signal.throwIfAborted()
          schedule(buffer, 1)
          return
        }
        const rate = Number(response.headers.get('x-sample-rate'))
        if (!response.body || !(rate >= 8000 && rate <= 96000)) throw new Error('语音流格式无法播放。')
        // Network chunks need not be aligned to a signed 16-bit PCM frame.
        const reader = response.body.getReader()
        let pending = new Uint8Array()
        let frames = 0
        try {
          for (;;) {
            const { value, done } = await reader.read()
            signal.throwIfAborted()
            if (value?.length) {
              const all = new Uint8Array(pending.length + value.length)
              all.set(pending)
              all.set(value, pending.length)
              pending = all
            }
            const count = Math.floor(pending.length / 2)
            if (count && (done || count >= rate * 0.08)) {
              const buffer = context.createBuffer(1, count, rate)
              const samples = buffer.getChannelData(0)
              const pcm = new DataView(pending.buffer, pending.byteOffset, count * 2)
              for (let i = 0; i < count; i++) samples[i] = pcm.getInt16(2 * i, true) / 32768
              schedule(buffer)
              frames += count
              pending = pending.slice(count * 2)
            }
            if (done) break
          }
          if (pending.length || !frames) throw new Error('收到的语音流不完整。')
        } finally {
          if (signal.aborted) await reader.cancel().catch(() => {})
          reader.releaseLock()
        }
      }

      function createSpeaker(sessionId, update) {
        let context, job, cancellation, analyser, meterTimer
        function connectOutput(source, audio) {
          if (!audio.createAnalyser) { source.connect(audio.destination); return }
          if (!analyser) {
            analyser = audio.createAnalyser()
            analyser.fftSize = 1024
            analyser.connect(audio.destination)
          }
          source.connect(analyser)
          if (!meterTimer) {
            const pcm = new Float32Array(analyser.fftSize)
            meterTimer = setInterval(() => {
              if (!job || job.paused) return
              analyser.getFloatTimeDomainData(pcm)
              let sum = 0
              for (const value of pcm) sum += value * value
              update({ outputLevel: Math.min(1, 7 * Math.sqrt(sum / pcm.length)) })
            }, 98)
          }
        }
        function idle() {
          if (meterTimer) { clearInterval(meterTimer); meterTimer = null }
          update({ speaking: false, paused: false, buffering: false, previewSource: '', messageId: null, outputLevel: 0 })
        }
        const cancel = (id, preview = false) => request(voicePath('cancel', preview ? null : sessionId), jsonPost({ requestId: id })).catch(() => {})
        function activate() {
          if (!context || context.state === 'closed') context = new AudioContext()
          if (context.state === 'suspended') void context.resume().catch(() => {})
          return context
        }
        function stop() {
          const prev = job
          job = null
          if (prev) {
            prev.abort.abort()
            if (prev.pending) cancellation = cancel(prev.pending, prev.preview)
            for (const source of prev.sources) {
              source.onended = null
              try { source.stop() } catch {}
              source.disconnect()
            }
          }
          if (context?.state === 'suspended') void context.resume().catch(() => {})
          idle()
        }
        function finish(run) {
          if (job !== run || run.busy || run.queue.length || run.sources.size) return
          job = null
          idle()
        }
        async function process(run) {
          if (run.busy || run.paused || job !== run) return
          run.busy = true
          try {
            const audio = activate()
            const signal = run.abort.signal
            while (run.queue.length && !run.paused) {
              if (run.until - audio.currentTime > 6) {
                await new Promise(resolve => setTimeout(resolve, 130))
                signal.throwIfAborted()
                continue
              }
              const { text, settings, previewSource } = run.queue.shift()
              const preview = Boolean(previewSource)
              if (cancellation) {
                await cancellation
                signal.throwIfAborted()
                cancellation = null
              }
              run.pending = requestKey()
              const { revision, provider, voiceId, modelId, speed } = settings
              const data = preview ? { revision, provider, voiceId, modelId, speed, text, preview: true,
                ...(previewSource === 'read' && { localOnly: true }) }
                : settings.conversationEngine === 'follow' ? { revision, text, expectedProvider: provider, expectedVoice: voiceId } : { revision, text }
              run.preview = preview
              const owner = preview ? null : sessionId
              const url = voicePath('say', owner, { requestId: run.pending })
              const response = await fetchAudio(url, { ...jsonPost(data, signal), credentials: 'same-origin', cache: 'no-store' })
              signal.throwIfAborted()
              // The Host applies speed during synthesis, except for DeepSeek PCM.
              await readSpeechResponse(response, audio, (buffer, rate = provider === 'deepseek' ? speed : 1) => {
                const source = audio.createBufferSource()
                source.buffer = buffer
                source.playbackRate.value = rate
                connectOutput(source, audio)
                run.sources.add(source)
                source.onended = () => {
                  run.sources.delete(source)
                  source.disconnect()
                  finish(run)
                }
                const when = Math.max(audio.currentTime + 0.02, run.until)
                source.start(when)
                run.until = when + buffer.duration / rate
                if (audio.state === 'suspended') run.paused = true
                update({ buffering: false, paused: run.paused })
              }, signal)
              run.pending = null
            }
          } catch (error) {
            if (job !== run) return
            stop()
            update({ error: error.message || '语音播放失败。' })
          } finally {
            run.busy = false
            finish(run)
          }
        }
        function say(text, settings, previewSource = '', messageId = null) {
          if (!text?.trim() || !settings) return
          if (!job) {
            job = { abort: new AbortController(), until: 0, queue: [], sources: new Set(), paused: false }
            update({ speaking: true, buffering: true, previewSource, messageId, paused: false, error: '' })
          }
          job.queue.push({ text, settings, previewSource })
          void process(job)
        }
        function pause() {
          const run = job
          if (!context || !run) return
          run.paused = !run.paused
          update({ paused: run.paused })
          if (run.paused) void context.suspend().catch(() => {})
          else void context.resume().then(() => process(run)).catch(() => {})
        }
        return {
          stop, activate, say, pause, cancel,
          dispose() {
            stop()
            analyser?.disconnect()
            analyser = null
            if (context && context.state !== 'closed') void context.close().catch(() => {})
            context = null
          },
        }
      }

      function voiceDetector({ playing, settings, level, onset, phrase, candidate }) {
        const factor = ({ low: 1.6, high: 0.7 })[settings.sensitivity] || 1
        const silence = SAMPLE_RATE * (settings.silenceMs ?? 500) / 1000
        let frames = [], samples = 0, hot = 0, noise = 0.003, speaking = false, quiet = 0
        return pcm => {
          const length = pcm.length
          if (!length) return
          let power = 0
          for (const value of pcm) power += value * value
          const rms = Math.sqrt(power / length)
          level(Math.min(1, rms * 12))
          const talking = playing()
          if (talking && !settings.interrupt && !speaking) {
            frames = []
            if (hot) candidate(false)
            samples = hot = 0
            return
          }
          const threshold = Math.max((talking ? 0.036 : 0.012) * factor, noise * (talking ? 4 : 3))
          if (!speaking && rms < threshold) noise = Math.min(0.025, noise * 0.96 + rms * 0.04)
          frames.push(pcm)
          samples += length
          if (!speaking) {
            while (samples > SAMPLE_RATE * 0.38 && frames.length > 1) samples -= frames.shift().length
            const prev = hot
            hot = rms >= threshold ? hot + length : 0
            if (!!prev !== !!hot) candidate(!!hot)
            if (hot < SAMPLE_RATE * (talking ? 0.14 : 0.088)) return
            speaking = true
            onset()
          }
          quiet = rms < Math.max(0.009 * factor, noise * 1.9) ? quiet + length : 0
          if (quiet < silence && samples < SAMPLE_RATE * 52) return
          const line = new Float32Array(samples)
          let cursor = 0
          for (const frame of frames) { line.set(frame, cursor); cursor += frame.length }
          phrase(line, Math.round(1000 * quiet / SAMPLE_RATE))
          samples = hot = quiet = 0
          frames = []
          speaking = false
        }
      }

      // Two independent serial consumers. A completed utterance is detached
      // before admission, so capture and ASR never wait on a prompt receipt.
      function speechPipeline({ signal, settings, start, recognize, submit, report, fail }) {
        const audio = [], batches = []
        let recording, timer, uncertain = false, recognizing = false, sending = false
        let samples = 0, count = 0, characters = 0
        const merge = settings.mergeSpeech !== false
        const overflow = () => fail(new Error('语音积压过多，已结束通话。未提交的片段已丢弃，请核对会话后重说。'))
        function status() {
          if (signal.aborted) return
          const label = recording ? '正在听' : batches.length && !sending && !recognizing ? '等待合并' : '聆听中'
          report([label, recognizing ? '识别中' : '', audio.length ? '待识别 ' + audio.length : '', sending ? '提交中' : ''].filter(Boolean).join(' · '))
        }
        async function flush() {
          if (sending || signal.aborted) return
          const batch = batches[0]
          if (!batch?.ready || batch.pending || (merge && (recording || uncertain))) return
          batches.shift()
          clearTimeout(timer)
          count -= batch.count
          const text = batch.text.trim()
          characters -= batch.text.length
          sending = true
          status()
          try {
            await submit(text, batch)
          } catch (err) { fail(err) } finally {
            sending = false
            status()
            void flush()
          }
        }
        async function pump() {
          if (recognizing || signal.aborted) return
          recognizing = true
          try {
            while (audio.length) {
              const { line, batch } = audio.shift()
              status()
              const recognized = await recognize(line)
              const text = recognized?.text?.trim()
              if (signal.aborted) return
              samples -= line.length
              if (text && /[\p{L}\p{N}]/u.test(text)) {
                const part = (/[a-z0-9]$/i.test(batch.text) && /^[a-z0-9]/i.test(text) ? ' ' : '') + text
                characters += part.length
                if (characters > 8000) return overflow()
                batch.text += part
                if (settings.liveSounds && Array.isArray(recognized.cues)) {
                  batch.cues = [...new Set([...(batch.cues || []), ...recognized.cues])]
                }
                if (recognized.warning) batch.warning = recognized.warning
              } else batch.unclear = true
              batch.pending--
              void flush()
            }
          } catch (err) { fail(err) } finally { recognizing = false; status() }
        }
        signal.addEventListener('abort', () => {
          clearTimeout(timer)
          audio.length = batches.length = 0
          recording = null
        }, { once: true })
        return {
          candidate(active) {
            uncertain = active
            if (!active) void flush()
          },
          onset() {
            uncertain = false
            clearTimeout(timer)
            const position = start()
            recording = merge && batches.at(-1)
            if (!recording) {
              recording = { text: '', count: 0, pending: 0, turn: position.turn }
              batches.push(recording)
            }
            // Never retarget a delayed or cross-turn stop at the new Agent.
            if (recording.turn !== position.turn) recording.turn = null
            recording.epoch = position.epoch
            recording.ready = false
            status()
          },
          phrase(line, quietMs) {
            if (signal.aborted || !recording) return
            if (audio.length >= 8 || count >= 24 || samples + line.length > SAMPLE_RATE * 104) return overflow()
            const batch = recording
            recording = null
            batch.pending++
            batch.count++
            samples += line.length
            count++
            audio.push({ line, batch })
            // VAD already waited for the trailing silence. Both thresholds
            // refer to the same last voiced sample, independent of ASR latency.
            if (!merge) batch.ready = true
            else timer = setTimeout(() => {
              batch.ready = true
              void flush()
            }, Math.max(0, (settings.submitMs ?? 1200) - quietMs))
            void pump()
            status()
          },
        }
      }

      async function connectMic(signal, process, disconnected) {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('请在桌面端或安全连接中允许使用麦克风。')
        const mic = new AudioContext({ sampleRate: SAMPLE_RATE })
        let stream, node, input
        const release = () => {
          stream?.getTracks().forEach(track => track.stop())
          input?.disconnect()
          node?.disconnect()
          if (node?.port) node.port.close()
          if (node && 'onaudioprocess' in node) node.onaudioprocess = null
          if (mic.state !== 'closed') void mic.close().catch(() => {})
        }
        signal.addEventListener('abort', release, { once: true })
        try {
          await mic.resume()
          signal.throwIfAborted()
          stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
          })
          signal.throwIfAborted()
          stream.getAudioTracks()[0]?.addEventListener('ended', disconnected, { once: true })
          input = mic.createMediaStreamSource(stream)
          if (mic.sampleRate !== SAMPLE_RATE) throw new Error('当前设备无法使用 16 kHz 语音采集。')
          if (mic.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
            const js = `class DshCapture extends AudioWorkletProcessor {
              constructor(){ super(); this.frame = new Float32Array(512); this.position = 0 }
              process(inputs) {
                const mono = inputs[0][0]
                if (mono) for (const value of mono) {
                  this.frame[this.position++] = value
                  if (this.position === this.frame.length) { this.port.postMessage(this.frame); this.position = 0 }
                }
                return true
              }
            }
            registerProcessor('workbench-voice-capture', DshCapture)`
            const url = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }))
            try {
              await mic.audioWorklet.addModule(url)
              signal.throwIfAborted()
              node = new AudioWorkletNode(mic, 'workbench-voice-capture')
              node.port.onmessage = e => { if (!signal.aborted) process(e.data) }
            } catch (error) {
              if (signal.aborted || !mic.createScriptProcessor) throw error
            } finally { URL.revokeObjectURL(url) }
          }
          if (!node) {
            node = mic.createScriptProcessor(1024, 1, 1)
            node.onaudioprocess = e => { if (!signal.aborted) process(e.inputBuffer.getChannelData(0).slice()) }
          }
          const mute = mic.createGain()
          mute.gain.value = 0
          input.connect(node)
          node.connect(mute)
          mute.connect(mic.destination)
        } catch (error) {
          release()
          if (error.name === 'NotAllowedError') throw new Error('麦克风权限未开启，请在系统或浏览器中允许。')
          if (error.name === 'NotFoundError') throw new Error('没有找到可用的麦克风。')
          throw error
        }
      }

      function needsLocalModel(profile) {
        return profile?.settings?.inputEngine === 'sensevoice' && profile.local?.available
          && !['standby', 'ready', 'waking'].includes(profile.local.phase)
      }

      function prepareLabel({ profile, preparing }) {
        if (preparing) return '准备中…'
        const phase = profile?.local?.phase
        if (phase === 'failed' || phase === 'cancelled') return '重试准备'
        return phase === 'downloading' ? '查看下载进度' : '准备本地模型'
      }

      function prepareNotice({ profile, preparing }) {
        const { phase, completedBytes, totalBytes } = profile.local
        if (phase === 'downloading' && totalBytes > 0) {
          const percent = Math.min(100, Math.floor((completedBytes || 0) / totalBytes * 100))
          return '正在下载本地识别模型 · ' + percent + '%（' + formatBytes(completedBytes) + ' / ' + formatBytes(totalBytes) + '）。麦克风保持关闭。'
        }
        if (preparing) return '正在准备本地识别模型。准备完成后，请手动开始对话。'
        return '首次使用可能需要下载 SenseVoice 模型。准备期间不会打开麦克风。'
      }

      function createConversation(ctx, id, claim, retire) {
        const subscribers = new Set()
        let state = { speaking: false, conversation: false, mic: '', level: 0, error: '', profile: null }
        const update = patch => {
          state = { ...state, ...patch }
          subscribers.forEach(listener => listener(state))
        }
        const speaker = createSpeaker(id, patch => {
          if (patch.error) {
            follower?.mute()
            if (capture) closeMic()
          }
          update(patch)
        })
        let capture, preparation, follower, pendingProfile
        let panels = 0, manual = 0, nativeOutput = true
        const binding = () => id ? ctx.get('sessions')?.binding(id) : undefined
        const error = err => update({ error: err?.message || '声音服务暂不可用。' })
        function stop() {
          manual++
          follower?.mute()
          speaker.stop()
        }
        function closeMic() {
          const old = capture
          capture = null
          old?.abort.abort()
          if (old?.key) {
            clearTimeout(old.timer)
            clearTimeout(old.expiry)
            void callRequest(old, 'close').catch(() => {})
          }
          if (old?.pending) speaker.cancel(old.pending)
          if (!panels) unwatchReplies()
          update({ mic: '', level: 0, feedback: '', mode: '' })
        }
        function leave() {
          stop()
          closeMic()
          preparation?.abort()
          preparation = null
          update({ error: '', conversation: false, preparing: false })
        }
        function changedOutput(before, after) {
          return before.conversationEngine === 'follow'
            && ['conversationEngine', 'provider', 'voiceId', 'modelId', 'speed'].some(key => before[key] !== after[key])
        }
        function profile(patch, owner = id) {
          // Opening settings during microphone startup shares the same selection.
          if (!patch && pendingProfile) return pendingProfile
          const pending = request(voicePath('profile', owner), patch && jsonPost(patch)).then(data => {
            if (pendingProfile !== pending) return state.profile
            const starting = capture && !capture.settings && !patch
            const before = state.profile?.settings
            if (!starting && before && (data.settings.revision !== before.revision || changedOutput(before, data.settings))) leave()
            update({ profile: data })
            return data
          }).finally(() => {
            if (pendingProfile === pending) pendingProfile = null
          })
          pendingProfile = pending
          return pending
        }
        function checkOutput({ settings, cloud }, provider = settings.provider) {
          if (provider === 'deepseek' && !cloud?.tts?.available) {
            throw new Error(cloud?.tts?.reason || '云端合成暂不可用。')
          }
        }
        async function read(messageId, script) {
          if (state.speaking && state.messageId === messageId) { stop(); return }
          stop()
          const ticket = manual
          try {
            claim(id)
            speaker.activate()
            const rows = script ? [] : binding()?.eventSource.getSnapshot().entries || []
            const row = rows.findLast(item => item.event?.type === 'assistant/message' && item.event.data.message?.id === messageId)
            const parts = speakableParts(spokenText(script || visibleReply(row?.event)))
            if (!parts.length) throw new Error('这条回复中没有适合朗读的正文。')
            const selected = state.profile ?? await profile()
            if (!selected || ticket !== manual || document.hidden) return
            if (!selected.settings.provider) throw new Error(followUnavailable)
            checkOutput(selected)
            const settings = selected.settings
            for (const phrase of parts) speaker.say(phrase, settings, '', messageId)
          } catch (err) { if (ticket === manual) error(err) }
        }
        function valid(run) {
          const snapshot = run.session?.getSnapshot?.()
          return capture === run && !document.hidden && !run.abort.signal.aborted
            && binding()?.session === run.session && !snapshot?.removed
            && (!snapshot?.openState || snapshot.openState === 'open')
            && (!run.connection || (run.generation && run.generation === run.connection.getSnapshot()))
        }
        function check(run) {
          if (!valid(run)) throw new Error('连接或会话已变化，未提交的语音已丢弃。')
        }
        function failCall(run, err) {
          if (run !== capture) return
          stop()
          closeMic()
          error(err)
        }
        function callRequest(run, action, extra = {}) {
          const body = { action, requestId: run.key, revision: run.settings.revision, ...extra }
          const init = action === 'close' ? { ...jsonPost(body), keepalive: true } : jsonPost(body, run.abort.signal)
          return request(voicePath('call', id), init)
        }
        function heartbeat(run) {
          run.timer = setTimeout(async () => {
            try {
              check(run)
              await callRequest(run, 'ping')
              check(run)
              heartbeat(run)
            } catch (err) { failCall(run, err) }
          }, 3000)
          clearTimeout(run.expiry)
          run.expiry = setTimeout(() => failCall(run, new Error('通话连接超时，已关闭麦克风。')), 9000)
        }
        async function recognize(run, line) {
          check(run)
          const key = run.pending = requestKey()
          try {
            const data = await request(voicePath('listen', id, { revision: run.settings.revision, requestId: key }), {
              method: 'POST', body: encodeWav(line), headers: { 'content-type': 'audio/wav' }, signal: run.abort.signal,
            })
            check(run)
            return data
          } finally { run.pending = null }
        }
        function inboxOf(session) {
          return session.projections?.faceOf('inbox').getSnapshot()
        }
        function cleanInbox(session) {
          const snapshot = session.getSnapshot()
          const inbox = inboxOf(session)
          return snapshot.running === false && !snapshot.subagent && !snapshot.awaitingFirstTurn
            && snapshot.pendingSubmissions?.length === 0 && inbox?.['next-turn']?.length === 0 && inbox['next-step']?.length === 0
        }
        async function submitSpeech(run, text, batch) {
          check(run)
          if (!text || batch.unclear) {
            follower.expect(batch.epoch)
            update({ feedback: '有片段未听清，本次未发送，请重说。' })
            return
          }
          const { session, abort: { signal } } = run
          const before = session.getSnapshot()
          const target = before.running && !before.subagent && follower.current() === batch.turn ? batch.turn : null
          const result = await callRequest(run, 'route', { text, turn: target })
          check(run)
          const notices = {
            disabled: '语音停止未开启，未取消或发送。',
            stale: '原轮次已改变或无法核对，未取消或发送。',
            background: '后台任务请在对应任务页取消。',
            silence: '已停止朗读，任务继续。',
          }
          if (result.kind === 'hangup') { leave(); return }
          if (notices[result.kind]) {
            if (result.kind === 'silence') stop()
            follower.expect(batch.epoch)
            update({ feedback: notices[result.kind] })
            return
          }
          const protectedMessage = '请先核对会话与待处理消息。已结束通话，未自动发送新要求。'
          if (result.kind === 'protected') throw new Error(protectedMessage)
          const redirect = result.kind === 'stopped'
          if (redirect) {
            // The Host saw the exact aborted turn and reached quiescence. The
            // client event window and Inbox can trail that acknowledgment.
            for (let n = 0; n < 30 && (follower.current() === target || session.getSnapshot().running); n++) {
              await new Promise(resolve => setTimeout(resolve, 40))
              check(run)
            }
            if (target == null || !follower.ended(target) || before.pendingSubmissions?.length
              || !cleanInbox(session)) throw new Error(protectedMessage)
            text = result.redirect
            if (!text) {
              follower.expect(batch.epoch)
              update({ feedback: '已停止当前轮次。' })
              return
            }
          } else if (result.kind !== 'send') throw new Error('无法确认发送方式，请重试。')
          const busy = session.getSnapshot().running
          // A fresh followup wakes retained work after a prior cancellation.
          // Require native review even if the user has reopened the microphone.
          const inbox = inboxOf(session)
          if (!busy && (inbox?.['next-turn']?.length || inbox?.['next-step']?.some(item => item.source?.kind === 'user'))) {
            throw new Error(protectedMessage)
          }
          const mode = !busy || redirect ? 'queue' : state.mode === 'smart' ? result.mode : state.mode
          // Classify commands on the user's transcript alone, before adding any cues.
          if (!redirect && batch.cues?.length) text += '\n【本机声音线索，仅供参考】' + batch.cues.join('、')
          const early = Promise.withResolvers()
          // Do not read the composer, consume its attachments or run slash commands.
          const handle = session.beginSubmission({
            text, mode, attachments: [], onAccept: () => early.resolve({ ok: true }),
            onRetire: outcome => { if (outcome.reason === 'failed') early.resolve(null) },
          })
          const expire = () => early.resolve(null)
          const timeout = setTimeout(expire, 30000)
          signal.addEventListener('abort', expire, { once: true })
          try {
            check(run)
            follower.expect(batch.epoch, handle.requestId, mode === 'steer')
            const receipt = await Promise.race([
              session.prompt([{ type: 'text', text }], mode, signal, handle.requestId),
              early.promise,
            ])
            check(run)
            if (!receipt?.ok) throw new Error('无法确认语音已送达，请核对会话后再试。')
            update({ feedback: (redirect ? '已停止原轮次并发送新要求' : !busy ? '已发送'
              : mode === 'steer' ? '已提交引导' : '已排队，可在待处理消息中编辑') + (batch.warning ? ' · ' + batch.warning : '') })
          } catch (err) {
            handle.abandon()
            throw err
          } finally {
            clearTimeout(timeout)
            signal.removeEventListener('abort', expire)
          }
        }
        // The host starts model preparation asynchronously. Keep this gesture
        // separate from opening a microphone, even when preparation is fast.
        async function prepareLocal() {
          if (!state.conversation || preparation || !needsLocalModel(state.profile)) return
          const run = preparation = new AbortController()
          const { signal } = run
          const start = () => request(sessionPath('/speech/prepare', id), jsonPost({}, signal))
          update({ preparing: true, error: '' })
          try {
            await start()
            const until = Date.now() + 45 * 60_000
            let retried = false
            while (!signal.aborted) {
              const local = await request(voicePath('local', id), { signal })
              signal.throwIfAborted()
              update({ profile: { ...state.profile, local } })
              if (!local?.available) throw new Error('未找到本地识别服务。')
              if (['ready', 'standby'].includes(local.phase)) return
              if (local.phase === 'failed') throw new Error('模型准备失败，请检查网络和可用空间后重试。')
              if (local.phase === 'cancelled') throw new Error('模型准备已取消。')
              if (Date.now() >= until) throw new Error('等待本地模型超时，请刷新后再试。')
              // DSH may still be inspecting its cache on the first call.
              if (local.phase === 'unprepared' && !retried) { retried = true; await start() }
              await new Promise(resolve => setTimeout(resolve, 850))
            }
          } catch (err) {
            if (!signal.aborted) error(err)
          } finally {
            if (preparation === run) { preparation = null; update({ preparing: false }) }
          }
        }
        async function listen() {
          if (capture) { leave(); return }
          if (preparation) return
          leave()
          claim(id)
          const run = { abort: new AbortController(), session: binding()?.session }
          capture = run
          update({ conversation: true, mic: '准备中' })
          try {
            if (!run.session || !binding()?.eventSource) throw new Error('请先进入当前会话的对话页。')
            speaker.activate()
            const data = await profile()
            if (capture !== run) return
            if (!data) { leave(); return }
            const settings = data.settings
            checkOutput(data)
            if (settings.inputEngine === 'deepseek') {
              if (!data.cloud.asr.available) throw new Error(data.cloud.asr.reason || '云端识别暂不可用。')
            } else if (settings.inputEngine === 'sensevoice' && !data.local.available) {
              throw new Error('请先在「DSH 语音」准备 SenseVoice 或选择其他识别引擎。')
            }
            const signal = run.abort.signal
            if (!settings.provider) throw new Error(followUnavailable)
            if (!['sensevoice', 'deepseek'].includes(settings.inputEngine)) {
              await request(voicePath('check-input', id, { revision: settings.revision }), { signal })
              signal.throwIfAborted()
            }
            const catalog = await request(sessionPath('/tts', id, { provider: settings.provider }), { signal })
            signal.throwIfAborted()
            if (settings.conversationEngine === 'follow' && settings.provider !== 'deepseek' && catalog.engine?.remote) {
              throw new Error(followUnavailable)
            }
            if (!catalog.engine?.available) throw new Error(catalog.engine?.message || '请在「DSH 语音」选择可用的对话朗读引擎。')
            if (!catalog.voices?.length || (settings.voiceId && !catalog.voices.some(v => v.id === settings.voiceId))) {
              throw new Error('没有选中可用的声音，请前往「DSH 语音」重新选择。')
            }
            if (settings.modelId && !catalog.engine.models?.includes(settings.modelId)) {
              throw new Error('朗读模型已失效，请前往「DSH 语音」重新选择。')
            }
            if (needsLocalModel(data)) {
              closeMic()
              return
            }
            run.settings = settings
            if (capture !== run) return
            if (state.profile !== data || binding()?.session !== run.session || document.hidden) { leave(); return }
            check(run)
            run.connection = ctx.get?.('connection')?.generation
            run.generation = run.connection?.getSnapshot()
            const changed = () => {
              if (!valid(run)) failCall(run, new Error('连接或会话已变化，已结束通话。'))
            }
            const releaseSession = run.session.subscribe?.(changed)
            const releaseConnection = run.connection?.subscribe(changed)
            signal.addEventListener('abort', () => {
              releaseSession?.()
              releaseConnection?.()
            }, { once: true })
            check(run)
            if (!run.session.beginSubmission || !run.session.getSnapshot) throw new Error('当前 DSH 不支持语音提交。')
            let last = 0
            const pipeline = speechPipeline({
              signal, settings: run.settings,
              start() {
                const position = follower.interrupt(run.settings.interrupt)
                if (run.settings.interrupt) { manual++; speaker.stop() }
                update({ feedback: '' })
                return position
              },
              recognize: line => recognize(run, line),
              submit: (text, batch) => submitSpeech(run, text, batch),
              report: mic => update({ mic }),
              fail: err => failCall(run, err),
            })
            const detect = voiceDetector({
              ...pipeline, settings: run.settings,
              playing: () => state.speaking && !state.paused,
              level: value => {
                if (Date.now() - last > 95) { last = Date.now(); update({ level: value }) }
              },
            })
            await connectMic(signal, frame => {
              if (!run.ready || capture !== run) return
              if (!valid(run)) changed()
              else detect(frame)
            }, () => failCall(run, new Error('麦克风已断开。')))
            check(run)
            run.key = requestKey()
            run.expiry = setTimeout(() => failCall(run, new Error('建立通话超时。')), 9000)
            await callRequest(run, 'open')
            check(run)
            heartbeat(run)
            run.ready = true
            watchReplies()
            if (run.session.getSnapshot().running) follower.join()
            update({ mic: '聆听中', mode: run.settings.voiceMode || 'smart' })
            if (settings.inputEngine === 'sensevoice' && data.local.phase === 'standby') {
              // Overlap local worker startup with the first utterance. No audio
              // is sent here. /listen still checks readiness and reports errors.
              void request(sessionPath('/speech/prepare', id), jsonPost({ warmOnly: true }, signal)).catch(() => {})
            }
          } catch (err) {
            if (capture === run) { closeMic(); error(err) }
          }
        }
        function watchReplies() {
          const source = binding()?.eventSource
          if (!source || follower) return
          follower = followReplies(source, {
            mode() {
              const settings = state.profile?.settings
              if (!settings?.provider || (capture && !capture.settings)) return null
              if (!capture && (nativeOutput || (settings.reply === 'off' && !settings.announce))) return null
              return { reply: capture && settings.reply === 'off' ? 'full' : settings.reply, announce: settings.announce }
            },
            start() { manual++; speaker.stop() },
            reset() { if (capture?.ready) failCall(capture, new Error('会话已重新加载，已结束通话。')) },
            stop: speaker.stop,
            say: (phrase, messageId) => speaker.say(phrase, state.profile.settings, '', messageId),
          })
        }
        function unwatchReplies() {
          follower?.dispose()
          follower = null
        }
        // Only an open settings page or a live conversation needs reply events.
        // Closing settings must leave the composer's microphone and playback intact.
        function attachPanel() {
          if (!panels) nativeOutput = true
          panels++
          watchReplies()
          return () => {
            panels--
            if (panels || capture) return
            unwatchReplies()
            manual++
            speaker.dispose()
          }
        }
        function detach() {
          unwatchReplies()
          leave()
          speaker.dispose()
        }
        return {
          get: () => state,
          subscribe(fn) {
            subscribers.add(fn)
            fn(state)
            return () => {
              subscribers.delete(fn)
              Promise.resolve().then(() => { if (!panels && !subscribers.size) retire(id) })
            }
          },
          attachPanel, detach, leave, read, profile, stop, listen, prepareLocal,
          chooseMode(mode) { if (capture?.ready) update({ mode }) },
          useNativeOutput(enabled) {
            if (enabled && !nativeOutput && !capture) stop()
            nativeOutput = Boolean(enabled)
          },
          pause: speaker.pause,
          unlock() { try { speaker.activate() } catch (err) { error(err) } },
          async preview(text, settings, source = 'conversation') {
            claim(id)
            stop()
            const ticket = manual
            try {
              if (settings.provider === 'deepseek') {
                speaker.activate()
                const selected = state.profile ?? await profile(null, null)
                if (!selected || selected.settings.revision !== settings.revision || ticket !== manual) return
                if (document.hidden) return
                checkOutput(selected, settings.provider)
              }
              speaker.say(text, settings, source)
            } catch (err) { if (ticket === manual) error(err) }
          },
        }
      }

      function createVoiceRuntime(ctx) {
        const sessions = new Map()
        // DSH mounts a history tab before its session is present in the Host's
        // live store. Share one wait across the sidebar and the composer, without
        // opening another session or replaying any chat events.
        const opening = new Map()
        function whenOpen(id) {
          const session = ctx.get('sessions')?.binding(id)?.session
          const pending = () => ['cold', 'loading'].includes(session?.getSnapshot?.()?.openState)
          if (!session?.subscribe || !pending()) return
          const previous = opening.get(id)
          if (previous?.session === session) return previous.ready
          previous?.finish(false)
          let release, timer, resolve
          const ready = new Promise(done => { resolve = done })
          function finish(valid) {
            if (opening.get(id)?.ready !== ready) return
            opening.delete(id)
            clearTimeout(timer)
            release?.()
            resolve(valid)
          }
          const check = () => {
            if (ctx.get('sessions')?.binding(id)?.session !== session) finish(false)
            else if (!pending()) finish(true)
          }
          opening.set(id, { session, ready, finish })
          // The Host still validates the exact requested session on every read.
          timer = setTimeout(() => finish(ctx.get('sessions')?.binding(id)?.session === session), 5000)
          release = session.subscribe(check)
          check()
          return ready
        }

        function claim(id) {
          for (const [owner, voice] of sessions) {
            if (owner !== id && (voice.get().conversation || voice.get().speaking)) voice.leave()
          }
        }
        const suspend = () => {
          for (const voice of sessions.values()) voice.leave()
        }
        function retire(id) {
          opening.get(id)?.finish(false)
          sessions.get(id)?.detach()
          sessions.delete(id)
        }
        const visibility = () => { if (document.hidden) suspend() }
        window.document?.addEventListener('visibilitychange', visibility)
        window.addEventListener?.('pagehide', suspend)
        return {
          whenOpen, suspend,
          for(id = null) {
            if (!sessions.has(id)) sessions.set(id, createConversation(ctx, id, claim, retire))
            return sessions.get(id)
          },
          dispose() {
            window.document?.removeEventListener('visibilitychange', visibility)
            window.removeEventListener?.('pagehide', suspend)
            for (const wait of opening.values()) wait.finish(false)
            for (const voice of sessions.values()) voice.detach()
            sessions.clear()
          },
        }
      }

      function useConversation(id) {
        const voice = voiceRuntime.for(id)
        const [state, set] = useState(voice.get)
        useEffect(() => voice.subscribe(set), [voice])
        return [voice, state]
      }

      function VoiceMeter({ level, active }) {
        return h('span', { 'aria-hidden': true, style: { display: 'inline-flex', alignItems: 'center', gap: 2, height: 22 } },
          [0.36, 0.8, 0.48, 1, 0.65, 0.42, 0.7, 0.32].map((item, key) => h('span', {
            key, style: {
              width: 2.5, borderRadius: 4, height: 3 + item * (active ? 7 + 12 * (level || 0) : 4),
              background: active ? LINK : FAINT, transition: 'height .09s linear',
            },
          })),
        )
      }

      function VoiceControls({ voice, state }) {
        return h(React.Fragment, null,
          state.speaking ? h('button', { type: 'button', style: styles.button, onClick: voice.pause }, state.paused ? '继续播放' : '暂停') : null,
          state.speaking ? h('button', { type: 'button', style: styles.button, onClick: voice.stop }, '停止朗读') : null,
        )
      }

      const voiceStatus = state => [
        state.mic, state.speaking ? (state.paused ? '已暂停' : state.buffering ? '正在合成' : '正在朗读') : '',
      ].filter(Boolean).join(' · ')

      function ConversationButton({ sessionId }) {
        const [voice, state] = useConversation(sessionId)
        const button = useRef(null)
        const [hovered, setHovered] = useState(false)
        const listening = Boolean(state.mic)
        useEffect(() => {
          if (!state.conversation) return
          const exit = () => { if (voice.get().conversation) voice.leave() }
          const escape = event => { if (event.key === 'Escape' && !event.defaultPrevented) exit() }
          document.addEventListener('keydown', escape)
          // DSH hides standard controls during native dictation. Observe only
          // our own button so a hidden composer cannot continue capturing.
          const observer = button.current && new ResizeObserver(entries => {
            if (entries.some(entry => !entry.contentRect.width)) exit()
          })
          observer?.observe(button.current)
          return () => {
            observer?.disconnect()
            document.removeEventListener('keydown', escape)
            exit()
          }
        }, [voice, state.conversation])
        return h('button', {
          ref: button, type: 'button', 'aria-pressed': listening, disabled: state.preparing,
          'aria-label': listening ? '结束语音对话' : '语音对话',
          title: listening ? '结束语音对话（Esc）' : state.preparing ? '正在准备本地识别模型' : '语音对话 · 停顿后自动发送',
          style: {
            // Place the waveform after the model picker, beside dictation.
            order: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            width: 28, height: 28, flexShrink: 0, padding: 0, border: 0, borderRadius: '50%',
            color: listening ? ON_BRAND : INK, background: listening ? BRAND : hovered ? SOFT : 'transparent',
            cursor: state.preparing ? 'wait' : 'pointer',
          },
          onMouseEnter: () => setHovered(true), onMouseLeave: () => setHovered(false),
          onClick: voice.listen,
        }, voiceIcon(listening ? 'stop' : 'wave', 18))
      }

      function ConversationDock({ sessionId }) {
        const [voice, state] = useConversation(sessionId)
        if (!state.conversation) return null
        const cold = !state.mic && needsLocalModel(state.profile)
        const notice = state.error || (cold ? prepareNotice(state) : '本地识别模型已就绪，点击声波按钮开始对话。')
        return h('div', {
          style: {
            display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '6px 12px',
            width: '100%', maxWidth: 800, boxSizing: 'border-box', margin: '0 auto 6px',
            fontSize: 13, lineHeight: 1.5, color: INK, background: SOFT, borderRadius: 12,
          },
        }, state.mic ? h(React.Fragment, null,
          h(VoiceMeter, { active: true, level: Math.max(state.level, state.outputLevel || 0) }),
          h('span', { role: 'status' }, voiceStatus(state)),
          state.mode ? h('select', { 'aria-label': '本次通话插话方式', value: state.mode,
            style: { ...styles.select, width: 'auto', height: 28, fontSize: 12 },
            onChange: event => voice.chooseMode(event.target.value),
          }, callModes.map(([value, name]) => h('option', { key: value, value }, name))) : null,
          h('span', { style: { color: MUTED, flex: '1 1 auto' } }, state.feedback || '停顿后自动发送'),
          state.profile?.settings.voiceStop ? h('span', { style: { color: MUTED } }, '可语音停止本轮') : null,
          h(VoiceControls, { voice, state }),
        ) : h(React.Fragment, null,
          h('span', {
            role: state.error ? 'alert' : 'status',
            style: { color: state.error ? DANGER : INK, flex: '1 1 180px', overflowWrap: 'anywhere' },
          }, notice),
          cold ? h('button', { type: 'button', style: styles.linkButton, disabled: state.preparing, onClick: voice.prepareLocal }, prepareLabel(state)) : null,
          h('button', { type: 'button', style: styles.ghostButton, onClick: voice.leave }, '关闭'),
        ))
      }

      const HostPanel = lazyComponent('harness', 'HostPanel')
      function WorkbenchPage() {
        return h(HostPanel, { surface: 'main' })
      }

      function SessionPanel({ sessionId, useTabInfo }) {
        const target = destination(useTabInfo?.()?.tab?.navigation?.params?.realvoice)
        return h(HostPanel, { key: sessionId, surface: 'sidebar', sessionId, target })
      }

      // Only a page name or library ID can enter DSH navigation. Even a
      // historical tool result uses the current local service for access.
      function destination(target) {
        for (const key of ['recordingId', 'projectId']) {
          if (typeof target?.[key] === 'string' && /^[a-f0-9-]{36}$/.test(target[key])) return { [key]: target[key] }
        }
        if (['studio', 'recordings', 'voices', 'singing', 'tts', 'models', 'settings'].includes(target?.page)) return { page: target.page }
      }

      function mountWorkbenchLink(ctx) {
        function Link({ phase, block }) {
          if (phase !== 'result') return h('span', { style: styles.muted }, '正在连接 RealVoice…')
          if (block?.isError || block?.error) return h('span', { style: styles.inlineError }, '工作台未连接，请检查 RealVoice 服务。')
          let target
          try {
            const output = block?.content?.find(row => row.type === 'text')?.text
            target = destination(JSON.parse(output).target)
          } catch { /* Earlier versions opened the default workbench. */ }
          return h('button', { type: 'button', style: styles.button, onClick() {
            if (target && ctx.sidebarRight.openContent) {
              const key = target.recordingId || target.projectId || target.page
              ctx.sidebarRight.openContent('audio-workbench', { realvoice: target }, { key })
            } else ctx.sidebarRight.openTab('audio-workbench')
          } }, '在侧栏打开 RealVoice')
        }
        ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
          name: 'tool.call.toolview', key: 'mcp__realvoice__realvoice_open_workbench',
        }, Link)), 'realvoice.open-workbench')
      }

      function workbenchArtifactUrl(value, allowedPaths) {
        if (typeof value !== 'string' || !value.startsWith(`${API}/`)) return ''
        const parsed = new URL(value, 'http://workbench.local')
        if (parsed.origin !== 'http://workbench.local' || !allowedPaths.includes(parsed.pathname)) return ''
        return `${parsed.pathname.slice(1)}${parsed.search}`
      }

      const ARTIFACT_TOOLS = {
        audio_workbench_models: '本机模型与任务恢复',
        audio_workbench_view: '查看音视频',
        audio_workbench_transcribe: '录音转写',
        audio_workbench_task: '语音任务',
        audio_workbench_say: '口头答复',
        audio_workbench_tts: '语音合成',
        audio_workbench_cover: '歌曲翻唱',
        audio_workbench_export: '转写导出',
      }

      function readToolResult(result) {
        const output = result?.content?.find((item) => item.type === 'text')?.text || ''
        const line = output.indexOf('\n')
        let details
        try {
          if (line !== -1 && !result?.isError) details = JSON.parse(output.slice(line + 1))
        } catch {
          // Older or non-Workbench tool results can still display their text.
        }
        return { summary: line > 0 ? output.slice(0, line) : output, details }
      }

      function spokenReplyOf(details) {
        const text = details?.spokenReply
        return typeof text === 'string' && text.length <= 500 ? text.trim() : ''
      }

      function SpokenReply({ sessionId, artifact }) {
        const voice = voiceRuntime.for(sessionId)
        const [playing, set] = useState(false)
        const key = 'script:' + artifact.callId
        useEffect(() => voice.subscribe(state => set(Boolean(state.speaking && state.messageId === key))), [voice, key])
        return h('div', { style: { ...styles.buttonRow, gap: 9, color: INK } },
          h('button', {
            type: 'button', style: { ...styles.button, display: 'inline-flex', gap: 6, alignItems: 'center', color: LINK, padding: '6px 11px' },
            onClick: () => void voice.read(key, artifact.spokenReply),
          }, voiceIcon(playing ? 'stop' : 'wave', 16), playing ? '停止口头答复' : '播放口头答复'),
          h('details', { style: { fontSize: 12, color: MUTED, minWidth: 0 } },
            h('summary', { style: { cursor: 'pointer' } }, '查看口播稿'),
            h('div', { style: { maxWidth: 480, marginTop: 5, overflowWrap: 'anywhere' } }, artifact.spokenReply),
          ),
        )
      }

      function WorkbenchArtifact({ artifact }) {
        const audio = workbenchArtifactUrl(artifact?.audioUrl, [`${API}/tts/audio`, `${API}/studio/audio`])
        const download = workbenchArtifactUrl(artifact?.downloadUrl, [`${API}/tts/audio`, `${API}/studio/audio`, `${API}/export`])
        if (!download) return null
        return h('div', { style: { marginTop: 5, maxWidth: 420 } },
          audio ? h('audio', { controls: true, src: audio, preload: 'none', style: { width: '100%', marginTop: 6 } }) : null,
          h('a', { href: download, download: artifact.name || '', style: styles.link },
            artifact.name ? `下载 ${artifact.name}` : '下载文件',
          ),
        )
      }

      function AudioToolResult({ toolName, phase, block }) {
        const result = phase === 'result' ? block : null
        const { summary, details } = readToolResult(result)
        return h('div', { style: { ...styles.card, margin: '4px 0', maxWidth: 420 } },
          h('div', { style: styles.cardTitle }, ARTIFACT_TOOLS[toolName]),
          h('div', { style: result?.isError ? styles.inlineError : styles.muted },
            summary || result?.error?.reason || (phase === 'result' ? '任务已结束' : '正在处理…'),
          ),
          details?.error ? h('div', { style: styles.inlineError }, details.error) : null,
          result?.parentCallId && details?.artifact ? h(WorkbenchArtifact, { artifact: details.artifact }) : null,
        )
      }

      const audioArtifacts = {
        kind: 'audio-workbench-artifacts',
        match(event) {
          const data = event.data
          const id = String(data?.turn)
          if (event.type === 'turn/start') return { id, role: 'start' }
          if (event.type === 'tool/call' && Object.hasOwn(ARTIFACT_TOOLS, data?.name)) return { id, role: 'update' }
          if (event.type === 'tool/result' && event.surfaceOp === 'append') return { id, role: 'update' }
          return null
        },
        start(_context, { event }) {
          return { turn: event.data.turn, calls: new Map(), artifacts: [] }
        },
        update({ state }, { event }) {
          if (event.type === 'tool/call') {
            const calls = new Map(state.calls)
            calls.set(String(event.data.callId), event.data.name)
            return { ...state, calls }
          }
          const result = event.data.message
          const callId = String(result?.source?.callId)
          if (!result || !state.calls.has(callId)) return state
          const data = readToolResult(result).details
          const tool = state.calls.get(callId)
          if (tool === 'audio_workbench_say') {
            const spokenReply = spokenReplyOf(data)
            if (!spokenReply || state.artifacts.some(item => item.callId === callId)) return state
            return { ...state, artifacts: [...state.artifacts, { callId, spokenReply }] }
          }
          if (tool === 'audio_workbench_view' || tool === 'audio_workbench_models' && data?.review) {
            const review = data?.review
            if (!review || typeof review.sourceRef !== 'string' || !Number.isSafeInteger(review.startMs)
              || !Number.isSafeInteger(review.endMs) || state.artifacts.some(item => item.callId === callId)) return state
            const take = (list, limit) => Array.isArray(list) ? list.slice(0, limit) : []
            const here = item => Number.isSafeInteger(item?.startMs) && Number.isSafeInteger(item?.endMs)
              && item.endMs > review.startMs && item.startMs < review.endMs
            const tones = take(data.measurements?.tones, 60).filter(t => here(t) && Number.isFinite(t.hz))
            const bursts = take(data.measurements?.bursts, 24).filter(b => here(b) && Number.isFinite(b.peakDb)
              && Number.isSafeInteger(b.peakAtMs) && b.peakAtMs >= b.startMs && b.peakAtMs < b.endMs)
            const bins = take(data.measurements?.bins, 60).filter(b => here(b) && (b.peakDb == null || Number.isFinite(b.peakDb)))
            const notes = take(data.notes, 12).filter(n => typeof n === 'string')
            const audioState = typeof data.audioState === 'string' ? data.audioState : ''
            const transcript = take(data.transcript?.segments, 160).filter(s => here(s) && typeof s.text === 'string')
            const events = take(data.events?.windows, 30).filter(here).map(e => ({
              ...e, labels: take(e.labels, 4).filter(l => typeof l?.label === 'string' && Number.isFinite(l?.score)),
            }))
            const frames = take(data.frames, 12).filter(s => Number.isSafeInteger(s?.timeMs))
            const listening = value => here(value) && typeof value.summary === 'string' ? {
              startMs: value.startMs, endMs: value.endMs, summary: value.summary.slice(0, 800),
              observations: take(value.observations, 20).filter(row => here(row) && typeof row.text === 'string'),
            } : undefined
            const understanding = listening(data.understanding)
            const shortText = value => typeof value === 'string' ? value.slice(0, 240) : ''
            if (understanding) {
              understanding.model = shortText(data.understanding.model)
              understanding.reviews = take(data.understanding.reviews, 2).filter(here).flatMap(r => {
                const entry = r.failed ? { startMs: r.startMs, endMs: r.endMs, failed: true, error: shortText(r.error) } : listening(r)
                return entry ? [{ ...entry, reason: shortText(r.reason) }] : []
              })
            }
            const item = data.scene
            const rows = (list, max) => take(list, max).filter(r => here(r) && typeof r.text === 'string')
            const scene = here(item) && item.endMs > item.startMs && typeof item.summary === 'string' ? {
              startMs: item.startMs, endMs: item.endMs, summary: item.summary.slice(0, 800), truncated: !!item.truncated,
              timeline: rows(item.timeline, 180).filter(r => typeof r.source === 'string' && Object.hasOwn(evidenceSources, r.source)),
              conflicts: rows(item.conflicts, 64).filter(r => typeof r.status === 'string' && Object.hasOwn(checkStates, r.status)),
              relations: rows(item.relations, 60).map(r => ({
                startMs: r.startMs, endMs: r.endMs, text: shortText(r.text), labels: take(r.labels, 3).map(shortText),
                before: { text: shortText(r.before?.text) }, after: { text: shortText(r.after?.text) },
              })),
            } : undefined
            const speakers = Array.isArray(data.speakers?.turns) ? {
              turns: take(data.speakers.turns, 500).filter(row => here(row) && typeof row.speaker === 'string'),
              overlaps: take(data.speakers.overlaps, 100).filter(row => here(row) && Array.isArray(row.speakers)
                && row.speakers.every(s => typeof s === 'string')),
            } : undefined
            return { ...state, artifacts: [...state.artifacts, { callId, review, audioState, tones, bursts, bins, notes, transcript, events, frames,
              understanding, speakers, scene }] }
          }
          const artifact = data?.artifact
          if (!artifact?.downloadUrl || state.artifacts.some((item) => item.downloadUrl === artifact.downloadUrl)) return state
          return { ...state, artifacts: [...state.artifacts, artifact] }
        },
        buildLocationData({ state }, scope, previous) {
          if (scope !== 'turn' || !state?.artifacts.length) return null
          if (previous?.value === state.artifacts) return previous
          return { kind: 'turn', turn: state.turn, key: 'audio-workbench-artifacts', value: state.artifacts }
        },
      }

      function WorkbenchTurnArtifacts({ turn, sessionId }) {
        const artifacts = turn.data.get('audio-workbench-artifacts')
        if (!artifacts?.length) return null
        return h('div', null, artifacts.map(artifact => artifact.spokenReply
          ? h(SpokenReply, { key: artifact.callId, artifact, sessionId })
          : artifact.review ? h(MediaReview, { key: artifact.callId, artifact, sessionId })
            : h(WorkbenchArtifact, { key: artifact.downloadUrl, artifact })))
      }

      function apply(ctx) {
        ctx.effect(() => {
          const runtime = createVoiceRuntime(ctx)
          voiceRuntime = runtime
          Object.assign(ui, { voiceRuntime, useConversation, VoiceMeter, VoiceControls, voiceStatus })
          return () => runtime.dispose()
        }, 'audio-workbench.voice-runtime')
        // The main slot and navigation entry are root-scoped. No chat tab is required.
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: 'dsh-realvoice',
        }, WorkbenchPage)), 'audio-workbench.main')
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'dsh-realvoice', order: 18, label: () => 'RealVoice',
        }, WorkbenchIcon)), 'audio-workbench.navigation')
        ctx.inject(['sidebarRightTabs'], mountSidebar)
        ctx.inject(['sidebarRight'], mountWorkbenchLink)
        ctx.inject(['sessions', 'uiConversation'], mountConversation)
      }

      function WorkbenchIcon({ size = 18 }) {
        return voiceIcon('wave', size)
      }

      function SidebarTabTitle({ useTabInfo }) {
        const { tab } = useTabInfo()
        // Leave room for DSH's close button on the narrow tab chip.
        return h('span', {
          style: { display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, letterSpacing: '-0.25px' },
        }, h(WorkbenchIcon, { size: 14 }), tab.title)
      }

      function mountSidebar(ctx) {
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: 'dsh-realvoice',
          kind: 'audio-workbench',
          keepMounted: true,
          priority: 'extension',
          title: () => 'RealVoice',
          guide: [{
            id: 'open',
            order: 12,
            icon: WorkbenchIcon,
            title: () => 'RealVoice',
            description: () => '打开共享工作台，管理 DSH 语音与会话附件',
          }],
        }), 'audio-workbench.sidebar-type')

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: 'dsh-realvoice',
        }, SidebarTabTitle)), 'audio-workbench.sidebar-title')

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: 'dsh-realvoice',
          inject: (sessionId) => ({ sessionId }),
        }, SessionPanel)), 'audio-workbench.sidebar-body')
      }

      function mountConversation(ctx) {
        // Leave the single activity slot to DSH's draft-only dictation.
        for (const [name, Component] of [
          ['conversation.input.right', ConversationButton],
          ['conversation.input.dock', ConversationDock],
        ]) {
          ctx.effect(() => ctx.slots.inject(name, () => ctx.slots.register({
            name, id: 'dsh-realvoice-conversation', order: 30,
            inject: sessionId => ({ sessionId }),
          }, props => h(Component, { key: props.sessionId, sessionId: props.sessionId }))), 'audio-workbench.' + name)
        }

        ctx.effect(() => ctx.slots.inject('tool.call.toolview', function* () {
          for (const key of Object.keys(ARTIFACT_TOOLS)) {
            yield ctx.slots.register({ name: 'tool.call.toolview', key }, AudioToolResult)
          }
        }), 'audio-workbench.tool-results')

        ctx.uiConversation.events.register(audioArtifacts)
        ctx.effect(() => ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
          name: 'conversation.chat.turnTail',
          id: 'dsh-realvoice-artifacts',
          inject: sessionId => ({ sessionId }),
        }, WorkbenchTurnArtifacts)), 'audio-workbench.turn-artifacts')
      }

      apply(ctx)
    }
  },
})
