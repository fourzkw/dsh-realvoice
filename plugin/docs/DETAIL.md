# RealVoice

Run one local audio service with a browser workbench and a common MCP interface for Codex, Claude Code and DeepSeek Harness. Package tests cover Windows x64, Node.js 22.19 and an isolated DSH 0.4.0-rc.1 Web profile. Check individual models and host integration on other systems.

## Install and open

Send the [one-line setup prompt](../README.md#快速开始) in Chinese to a local agent. When you first set up models, it asks about features, priorities and storage in one message.

- Pick any combination of transcription, narration and dubbing, voice cloning, audio understanding, analysis and search, or stem separation and song covers. DSH users can also choose live voice conversations.
- Choose **lightweight and fast** or **quality first**. Choose the second option for more natural narration and singing.
- Specify a drive or folder, or ask the agent to recommend one.

DSH [live conversations](./tts-engine.md#dsh-实时对话) use SenseVoiceSmall for speech recognition by default. The lightweight option uses Piper for spoken replies. The quality option uses GPT-SoVITS V5 Turbo. You can select any compatible local engine for dictation, read-aloud or live conversations. Each engine keeps its own voice and speed settings.

You can also accept all recommendations or skip models for now. The agent waits for you to confirm the plan before downloading models.

The agent saves your choices in `setup-preferences.json` in the library shown by `realvoice home`. Upgrades reuse them without automatically downloading or moving models. For a manual upgrade, see [Upgrade an existing installation](#upgrade-an-existing-installation).

Manual installation skips the model questions. Use Node.js 22.13 or later with FFmpeg and FFprobe on the host path. The package identifier stays `dsh-realvoice` for existing installations. Model files stay outside the package.

```sh
npm install -g dsh-realvoice@1.1.0
realvoice home
realvoice doctor
realvoice studio
```

To connect Codex, run `realvoice setup codex --dry-run`. If registration is pending, run `realvoice setup codex`. Substitute `claude` or `dsh` for other clients. Use `all` only if you want to connect every available client. For an offline installation, use `npm install -g --offline --ignore-scripts ./dsh-realvoice-1.1.0.tgz`.

The local service stays running after the last client disconnects. Use `realvoice status` to find the stable loopback address and `realvoice start`, `realvoice stop` or `realvoice restart` to manage it. Open the workbench once with `realvoice studio` to authorize a browser. Leave the tab open during a service restart to reconnect without resubmitting edits. Each managed model loads on demand. Its idle timeout defaults to ten minutes. Select a different timeout or keep it loaded in the model manager.

Setup uses each client's CLI and leaves conflicting entries untouched. Initialize and fully quit DSH Desktop before installing its plugin. For a separate Web profile use `realvoice setup dsh --profile web`. To run without a desktop plugin, use `realvoice config dsh --patch` with the headless DSH profile. Reconnect the client and call `realvoice_status`. Check that its version matches `realvoice --version` and that its exchange directory is the `workspace` folder under `realvoice home`. See the [MCP guide](./mcp.md) for details.

## Upgrade an existing installation

Save drafts and wait for jobs to finish. Keep your current library and back up the client configuration. If the global CLI is missing or you have an older npm installation, run `npm install -g --ignore-scripts dsh-realvoice@1.1.0`. Check `realvoice home` and `realvoice status`. Restart an idle older service with `realvoice restart`.

For a separately installed DSH plugin, quit the target instance before updating. Check the active dependency and its source in the original profile. For npm or tarball installs, use **one** matching command below, replacing `web` with the actual profile name. Leave disabled bundles and development links intact.

- `dsh-realvoice` uses `dsh plugin --profile web add --ignore-scripts dsh-realvoice@1.1.0`.
- `dsh-audio-workbench` keeps its original name with `dsh plugin --profile web add --ignore-scripts dsh-audio-workbench@npm:dsh-realvoice@1.1.0`.

Verify the active plugin with `realvoice setup dsh --profile web --dry-run`. Run `realvoice doctor`, reconnect and check `realvoice_status`. Older DSH audio and voices stay private until you choose to [import or migrate them](#deepseek-harness).

## Use the workbench

The browser and DSH panels show the same responsive workbench. Use `realvoice studio models` to review available engines, register a local service, and manage supported model processes. [Model setup](./model-runtimes.md) and the [bundled setup skill](../skills/realvoice-setup/SKILL.md) cover local installation.

- **Recordings and analysis** (`录音与分析`) accepts audio or video. Select a local recognizer, transcribe, jump to a timestamp and edit a segment. The original wording stays available. Export corrected text as SRT, TXT or Markdown. For sound events, speakers and search, see [audio analysis](./audio-understanding.md).
- **Speech synthesis** (`语音合成`) supports a single narrator or a multi-role script. Select an available voice, preview a short line, then generate and download WAV. [TTS setup](./tts-engine.md) covers local engines.
- **Song covers** (`歌曲翻唱`) accepts a full song or a dry vocal track. Separate vocals, preserve backing voices or isolate a singer, reduce existing reverb and adjust the mix. Preview a short range before rendering. Download a mix or separate tracks. See [song projects](./studio.md).
- **Voices** (`音色库`) groups several reading and singing clips per voice. Save a reference once to use it with compatible engines. Covers prefer singing clips and fall back to reading clips. Previews are optional. You can disable or restore an engine for a voice in the workbench.

## DeepSeek Harness

The optional DSH plugin registers the MCP client, opens the workbench in the main area or conversation sidebar, and integrates native voice controls. Select **DSH 语音** to configure dictation and read-aloud, or leave them on the host defaults. The DSH conversation and playback choices are independent of the shared production settings. Voice chat uses the host microphone permission. Using cloud recognition or synthesis sends audio or text to the selected service and may incur charges.

Under **会话与历史**, select an audio attachment from the current conversation and click **导入共享工作台** to copy it to the shared library. You can also select an older recording or synthesis in **DSH 历史**. Only the selected audio is copied. Its previous title, transcript, speech text and conversation details stay with DSH.

DSH playback and synthesis in all connected clients use the same RealVoice library. Manage reference voices in the workbench. DSH keeps its own voice selection and speed. Run `realvoice migrate-voices` to preview the number of eligible DSH voices. Use `realvoice migrate-voices --apply` to share the enabled references with all clients using this library. This archives the originals in the DSH data folder. No full recordings or conversations are transferred.

Disabling the plugin removes its client registration and host controls while other clients can continue working.

## Data and privacy

Run `realvoice home` to check the directory. Resolution uses `REALVOICE_HOME`, then `~/.realvoice/home.json`, then `%LOCALAPPDATA%\RealVoice\mcp` on Windows or `~/.realvoice/mcp` elsewhere. Use `--home` with a dedicated absolute directory on initial setup. Different directories remain separate.

Clients using one directory can read the shared recordings, transcripts, projects and tasks. An agent may send tool results to its model provider. Check where any custom backend sends audio or text. Never share the temporary browser link. The embedded DSH tool result contains only a target and opens a fresh link on click. If a link expires, open the workbench again. Closing one client leaves active jobs running. Let jobs finish and close old workbench pages before switching versions.
