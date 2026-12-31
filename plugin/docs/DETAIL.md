# RealVoice for DeepSeek Harness

**RealVoice helps models in DeepSeek Harness (DSH) analyze complex audio and use sound to interpret video.**

Attach a recording and ask, “How many tones sounded between those two sentences?” RealVoice lines up the transcript, volume changes and tones on a timeline. For video, it can sample extra frames around a sound so a model that accepts images can check what happened on screen. Click a timestamp to replay the clip.

The workbench also supports speech-to-text, text-to-speech, subtitle editing, multi-speaker voiceovers and voice chat. The controls use Chinese labels.

## Choose a model for your hardware

Open **模型管理** to check memory, installation status and recommendations. Choose Zipformer for lightweight Mandarin recognition or Qwen3-ASR for multilingual recognition. Create WAV files with Piper or a separately authorized IndexTTS 2.5 voice. MiDashengLM and LFM3-Audio-2B can answer questions about audio clips. These models load on first use or explicit warm-up. See the [installation commands and model IDs](./model-runtimes.md).

Use **模型管理 → 添加本机服务** to register one or more compatible local services for file transcription, WAV synthesis or audio analysis. Each entry has its own ID and uses a fixed endpoint on `127.0.0.1`. Select the model on the corresponding task page. **编辑登记** edits or removes the registration. The service process remains under your control. You can retry a failed local transcription on its recording page or a failed local synthesis from its history card.

## Host compatibility

RealVoice 0.29.2 was checked on Windows x64 with an isolated DSH 0.4.0-rc.1 Web profile. The 0.3.0-rc.4 acceptance record remains applicable to earlier releases. Native dictation and read-aloud require their DSH bundles to be enabled. This is not a claim of testing every platform, model or final 0.4.0 build.

## First use

Open **语音工作台** in the left navigation. Look under **更多** if the entry is unpinned. You can use the workbench without opening a chat. Under **语音交互**, read-aloud and dictation initially follow DSH.

Choose the **RealVoice · 真声** waveform icon in the right sidebar to open the same library. Import a chat attachment from **录音与分析** in the sidebar of its original chat. Start a voice call with the waveform button beside the dictation microphone.

| Goal | How to use it |
| --- | --- |
| Find sounds during a pause | Attach the recording and ask, “How many tones occur between the two sentences? Give the start and end time of each one.” Or open **回听与校对 → 原声分析与检索**, select **本机证据分析** and click a timeline entry to listen. |
| Compare sound with video | Attach a video and ask, “In the first ten seconds, did the beep start before the button changed color?” Check the sound and frame timestamps. |
| Subtitle an interview | Import a recording under **录音与分析** and select **开始转写**. Review the segments, then select SRT, TXT or Markdown at the bottom of the list. |
| Read a reply | Under **朗读**, set **朗读引擎** to **GPT-SoVITS V5 Turbo**. Choose the voice and speed directly below it and preview the result. Use the existing read and stop actions on the reply. |
| Dictate into a draft | Choose SenseVoice, local FunASR or a custom local transcription service under **听写 → 听写引擎**. Use the original microphone. Review the inserted text before sending. |
| Start a voice conversation | Click the waveform beside the dictation microphone in the message box. A pause sends the recognized text to this chat and keeps your draft intact. Click the button again or press Esc to end the conversation. |
| Create a file | Paste the exact script in **语音合成** and select **合成语音**. Or ask the assistant to turn the supplied text into a single downloadable WAV. |

Choose **跟随 DSH** to restore either channel independently. Disabling RealVoice releases its runtime overrides. The host owns placement, permissions, playback and cancellation. File creation and media tools remain available when official speech controls are disabled.

## Review a recording and create a voiceover

Select a recording under **录音与分析**. The default transcription engine is local SenseVoice. It may need to download a model on first use. You can import and play audio before installing models.

If you already run an OpenAI-compatible transcription service such as a local Whisper server, enter its port and model name under **模型管理 → 语音识别 → 自定义本机转写服务**. Save and select it for transcription or dictation. RealVoice sends WAV audio only to `127.0.0.1` at `/v1/audio/transcriptions`. The service controls any onward processing. Use a service you trust.

1. In **转写与校对**, search for a word and select the timestamp to replay the sentence. Select **校对** to edit it. After you save, the original text appears below the correction.
2. To check a long pause, open **音量与停顿** and select a quiet interval. Playback starts a little earlier so you can hear the transition. Quiet intervals can include soft speech.
3. Select **配音** beside a segment to send the line to the speech editor. For a dialogue, choose **多角色对话** in **语音合成** and write one line per speaker, such as “Mia: The ferry is here.” and “Lin: Let's go.”
4. Pick a voice for each role from the same engine and set the pause between lines. Select **合成语音**, then preview or download the combined WAV in the history panel. On Windows, try the installed system voices first.

## Memory and local models

Ask the assistant to prewarm an installed model such as Gemma, V5 Turbo, Paraformer or Fun-ASR-Nano without submitting audio or text for processing. If memory runs low, the assistant can choose one idle model to release, check available memory again and retry. A blocked background task started by the assistant can wake its original chat and trigger a model call. Scans resume from the last saved window. Transcription and synthesis restart from the beginning. Recovery allows up to two releases and two retries per task.

Open **模型管理 → 本机模型与内存** and choose **查看内存与模型** to see available memory and commit headroom. Select **释放闲置模型** or ask the assistant to release a specific idle model. Loading and busy models are skipped. RealVoice keeps resident models loaded through idle time and memory pressure. If a scan pauses, select **继续扫描** once memory is available to resume from the last saved window. On Linux and Android proot, RealVoice reads `MemAvailable` from `/proc/meminfo`. The default system reserve is one eighth of memory, rounded to 256 MiB and limited to 768–4096 MiB. An explicit `memoryReserveMiB` in `realvoice.json` overrides it. See [local runtime settings](./realvoice-runtime.md).

## Automatic warm-up at startup

In **语音交互**, turn on **启动时自动预热** under a supported engine. Each switch defaults to off and is saved with the current DSH profile. At the next start, RealVoice warms only the enabled engines selected for read-aloud, dictation or voice conversations. Shared engines get one switch and one warm-up. Changing the switch leaves current activity alone.

- V5 Turbo uses memory and, on CUDA, GPU memory. You can cancel warm-up or release the model. The switch will not reload a released model during the same session.
- SenseVoice wakes only a cached model. Warm-up never downloads a SenseVoice model, opens the microphone or sends audio.
- Managed Paraformer and Fun-ASR-Nano workers support warm-up and manual release. Start any separately configured local HTTP service yourself. Cloud providers and one-shot commands have no startup switch.

## Voices and files

- Loading local V5 Turbo for the first time can take tens of seconds. A manual switch to RealVoice read-aloud starts preparation. Mixed Chinese and English speech can use optional bilingual warm-up. After restarting DSH, use **预热 V5 Turbo** to warm it up. V5 Turbo stays in memory after warm-up and synthesis, including GPU memory when using CUDA. Choose **释放模型** to free it. Disabling the plugin or quitting DSH also releases it.
- **朗读引擎** offers **跟随 DSH** and **GPT-SoVITS V5 Turbo**. **语音对话 → 对话朗读** offers **沿用朗读设置** and **GPT-SoVITS V5 Turbo**.
- Choose **沿用朗读设置** to follow the current read-aloud voice and speed. Change or preview the voice in **朗读**. When following DSH, conversations use its current DeepSeek voice and require confirmation before sending text for the first time. If the service is unavailable, select V5 for conversations.
- Select V5 for conversations to set a separate voice and speed. RealVoice remembers them when you switch back to shared settings. Text-only synthesis uses the V5 read-aloud voice and speed.
- Local V5 Turbo synthesis accepts up to 1,200 UTF-16 code units and produces one 48 kHz mono PCM16 WAV. Completed files belong to the current session. Preview and read-aloud audio do not enter creation history.
- Open **模型管理** and select **复制配置提示词** next to Paraformer, Fun-ASR-Nano or GPT-SoVITS V5 Turbo. Use **接入合成引擎** to add a separate synthesis service.
- **音色库** groups presets and saved custom voices by engine. Choose **用于合成** to open text-to-speech with both the voice and engine selected.
- To create a local V5 Turbo voice, import a clean solo recording and open **音色库 → 添加参考音色**. Select 3–10 seconds, check the spoken words, listen to the sample and confirm your rights. Preview the voice before enabling it. You can still play and download previous recordings from synthesis history after disabling the voice.
- If the local speech recognition model needs a download, select **准备本地模型** above the message box. Once ready, click the waveform again to open the microphone. Switching to dictation or another chat ends the conversation.

## Media and privacy

Under **原声理解**, select an installed Gemma 4 model (E2B, E2B QAT or E4B QAT). The default VRAM budget is 3072 MiB with 1024 MiB kept free. Choose **仅用 CPU** to disable GPU use for Gemma. The budget is a target and other applications can change available memory. Managed ASR and synthesis can also select a device at startup. **模型管理** shows the device after loading. Temporary media stays under the workbench bootstrap directory and model caches stay with their respective runtimes.

Under **模型管理 → 原声理解**, choose local Gemma 4 E2B or a custom loopback audio service. The optional local audio model is off by default. Open **回听与校对 → 原声分析与检索** to analyze 5–60 seconds from the playhead, compare measured events and anonymous turns on a timeline, or search edited transcripts and previously reviewed sounds. Choose **本机证据分析** to review evidence with the audio model off. With **本机原声分析**, LFM3 returns a clip summary in one pass. For models that provide timestamps, missing event markers or a model request can trigger up to two shorter checks totaling at most 15 seconds. Turn off **自动复听核对** to skip them. Semantic search and speaker diarization use separate offline models. See [setup and data handling](./audio-understanding.md). Labels are local to one clip. Treat descriptions as estimates and check playback.

Choose **整段扫描与原声检索** to scan a track in overlapping windows. Resume from the last committed window after a pause or restart. The local index links anonymous turns across windows, supports sound examples and text prompts, and records tempo and music changes. Vocal masking estimates are optional. Preview or save separate vocal and backing tracks for up to 30 seconds. Clear the local index from the same panel. Video attachments can use sound-triggered frame sampling in chat. See [components and storage](./audio-understanding.md).

Optional live-call sound hints use local processing. The conversation receives short labels with the recognized text.

A single source can be up to 500 MiB and four hours. Select a recording from the current library or an audio, MP4 or WebM attachment from this chat. Long ranges are paginated. Follow-up questions can focus on a particular track, timestamp or frame rate.

The tested DSH tool channel carries text and images. The chat model receives local transcripts, level and pitch estimates, low-level periods, stable tones, isolated level spikes, optional sound classification and actual frames when supported. A short peak cue starts playback up to 150 ms early so you can hear the onset. The tool sends no raw audio to the chat model. If you enable a local audio model and run an analysis, it receives the selected clip and returns its findings. Event labels are candidates over intervals. A pitch estimate on mixed audio cannot identify a speaker or establish their emotion.

Recordings can be corrected and exported under **录音与分析** as TXT, Markdown or SRT.

## Library

Recordings, transcripts and generated audio share one library under `audio-workbench` in the DSH data folder. You can choose another location under **设置 → 存储与目录**. Switching chats or workspaces keeps this library and running tasks. Chat tools can query its recordings and transcripts. Raw attachments remain scoped to the original chat. Importing an attachment creates a separate library recording.

Changing the library folder leaves existing files in place. Select the previous folder to access them again. Use **模型管理 → 语音识别 → 管理 FunASR 模型目录** to manage the FunASR cache.

## Speaking during a call

Use the waveform for hands-free sending. Use the dictation microphone to review text before sending. The call bar shows listening, recognition backlog, submission and playback. Wear headphones to reduce echo.

- **Smart interruptions** are the default. While the Agent is busy, ordinary additions steer the next step. Explicit follow-ups such as “after this, write a summary” enter the native queue. Edit, remove or promote them there. When idle, speech sends an ordinary message. Use the call bar to choose **即时引导** (steer) or **排队执行** (queue) for this call. Set a persistent preference under **语音对话 → 忙碌时**.
- **Playback** stops when you start speaking. New answers in the same turn can play once DSH admits your input. Say “stop reading” to silence playback or “hang up” to end the call. If interruption is disabled, playback gates speech detection. Use the pause button to resume later.
- **Voice cancellation** is off by default. With **语音停止当前轮次** enabled, say “cancel this turn” or “stop generating, instead list the headings”. The redirect requires a confirmed user cancellation of the original turn and a clear Inbox. Review retained messages if prompted. Independent transcription and synthesis jobs have their own cancel controls. Stopping does not undo completed work. Speech recognition can make mistakes. The local rules recognize a limited set of Chinese and English phrases.
- **Continuous merging** starts recognition after 500 ms of silence and submits after 1200 ms, both measured from the last speech. Speaking again resets the deadline. Capture continues during recognition and submission. Adjust sensitivity and both thresholds in voice settings, or turn merging off for separate messages.
- **Call prompt** is an editable style preference saved in this DSH profile. Clear the field and save to disable it. It applies only to the connected chat. The next model step withdraws the preference after hangup. Lost connections expire within about ten seconds. Prior requests and session history may retain the text. Keep secrets out of this field. Saving voice settings ends the current call.
- Switching chats, starting dictation, hiding the page, disconnecting or disabling the plugin releases the microphone. Unclear batches are withheld. On overload, recognition errors or uncertain delivery, check the chat before trying again. RealVoice never automatically resends the text.

## Workbench and chat sidebar

The workbench shows **语音交互**, **录音与分析**, **语音合成**, **音色库** and **模型管理** on the left, with **设置** at the bottom. On wide screens, you can edit a script alongside its synthesis history.

The chat sidebar and narrow windows show four task tabs. Use the chip button for model management and the gear for settings. The two entry points remember their locations separately and share the same library. Links from a task open the relevant model group. Use the back arrow to return to the task.

Choose a recording title to transcribe and edit it, or select **分析** beside it to open audio analysis and search. Transcription, analysis and level measurements share the player. In **原声分析与检索**, follow **配置引擎** to **原声理解** and return without losing your question or clip length.

## Installation

To install or upgrade to RealVoice 1.0.0 from npm, give a local agent the [one-line setup prompt](../README.md#快速开始) or follow the [installation guide](https://github.com/fourzkw/dsh-realvoice/blob/main/INSTALL.md). Keep the existing DSH profile. Earlier recordings and transcripts stay in DSH. Sharing reference voices requires separate approval. The model and privacy settings below apply to the 0.29.2 plugin.

Paste the model-specific prompt into an AI assistant with access to the DSH Host. It points to the [bundled setup skill](../skills/realvoice-setup/SKILL.md), the effective profile and a local test. The plugin only copies the prompt. It does not send the text or install software. Use **重新检测** when setup finishes, then select the model for dictation, transcription or read-aloud.

RealVoice runs inference on the DSH Host computer. Optional sound tagging and FFmpeg still require separate installation.

DSH manages DeepSeek credentials and service availability. RealVoice asks before the first cloud upload of audio for recognition and, separately, text for synthesis. Cloud use may incur charges. Selecting an engine alone sends nothing. Cancelling sends nothing. Existing confirmations carry over.

Each choice applies to voice conversations, the workbench and chat tools. Automatic playback and tools cannot confirm on your behalf. You can confirm cloud synthesis when starting a voice conversation or generating audio under **语音合成**. To withdraw a choice, open **设置 → 隐私与授权** and choose **语音识别** for audio or **语音合成** for text. This cancels the corresponding cloud jobs. DSH's own speech controls keep their original settings.

Configured remote engines receive their inputs. Text, frames and analysis returned to the conversation can reach the selected chat model.

[Local runtime](./realvoice-runtime.md) · [Synthesis and reference voices](./tts-engine.md) · [Transcription](./asr-engine.md)
