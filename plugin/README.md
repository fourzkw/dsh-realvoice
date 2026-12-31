# RealVoice

**RealVoice 是你和 AI 助手共用的本地音频工作台。**

可以在浏览器里独立使用，也可以通过 MCP 接入 Codex、Claude Code 或 DeepSeek Harness（DSH）。比如，让助手转写访谈，在工作台点时间戳回听、改正人名，再让助手按校对稿导出字幕。同一资料库里的录音、音色、工程和任务可以跨客户端继续使用。

| 在工作台里 | 可以做什么 |
| --- | --- |
| [录音与分析](./docs/audio-understanding.md) | 从录音或视频音轨制作 SRT、TXT 和 Markdown。按关键词查原话，按声音找相似片段，回听停顿和重叠发言。 |
| [语音合成](./docs/tts-engine.md) | 把校对过的句子做成旁白，或为多个角色分配音色，调整台词间隔，合成一份 WAV。 |
| [音色库](./docs/tts-engine.md#音色库与参考音色) | 用同一句话对比不同引擎的朗读效果。一个音色可以保存多段朗读和歌唱样本，翻唱优先用歌唱样本，没有时可复用朗读样本。 |
| [歌曲翻唱](./docs/studio.md) | 分离人声与伴奏，只换主唱并保留和声，或按独唱参考提取指定歌手。支持免训练换声、选段试听和两版混音对比，可导出 WAV、MP3 或分轨 ZIP。 |

## 快速开始

新老用户都可以把这句话发给能在本机执行命令的 Agent。

```text
请按 https://github.com/fourzkw/dsh-realvoice/blob/main/INSTALL.md 帮我安装或升级 RealVoice 并验证。
```

首次配置模型时，Agent 会一次问清三件事。

- **需要哪些功能**　转写、朗读配音、音色克隆、原声理解、分析检索、分离与翻唱，可多选。接入 DSH 时还可以选择实时语音对话。
- **更看重什么**　可选「轻量、速度优先」或「效果、质量优先」。想要自然的朗读和翻唱效果，选第二档。
- **模型放在哪里**　可以指定磁盘或目录，也可以让 Agent 推荐。

DSH [实时对话](./docs/tts-engine.md#dsh-实时对话)默认用 SenseVoiceSmall 识别语音。轻量档用 Piper 朗读回复，效果档用 GPT-SoVITS V5 Turbo。两档只决定默认推荐，随时可以在「DSH 语音」中切换本机引擎。

你可以直接回复「全部按推荐配置」或「暂不装模型」。Agent 会先列出方案，等你确认后才下载模型。

Agent 会把选择记在 `realvoice home` 所示共享资料库的 `setup-preferences.json` 中。升级时沿用已有选择，不会自动下载或移动模型。

旧录音可从「DSH 历史」逐条导入音频，字幕和会话保留在 DSH。参考音色需另行确认才会共享。[手动升级 DSH 插件](./docs/mcp.md#升级旧版-dsh-插件) · [更新已有的 MCP 连接](./docs/mcp.md#更新已有的-mcp-连接)

### 手动安装

准备 Node.js 22.13+、FFmpeg 和 FFprobe。在终端安装 RealVoice 1.1.0，检查本机环境，再打开工作台。手动安装会跳过模型问答。

```sh
npm install -g dsh-realvoice@1.1.0
realvoice home
realvoice doctor
realvoice studio
```

默认打开「歌曲翻唱」。做字幕可用 `realvoice studio recordings`，配音可用 `realvoice studio tts`。

**安装包不含模型和用户素材。** 查看音量与停顿、混合已有干声和伴奏无需额外模型。用 `realvoice studio models` 查看可用引擎、设备余量和[模型配置说明](./docs/model-runtimes.md)。转写、声音检索、分轨和换声按需配置。支持的托管模型可预热、定时释放或加载后常驻。

## 接入 AI 助手

只用浏览器可跳过这一步。以 Codex 为例，先预览，显示「待接入」后再执行第二条。

```sh
realvoice setup codex --dry-run
realvoice setup codex
```

其他客户端把 `codex` 换成 `claude` 或 `dsh`。只在需要接入所有可用客户端时选 `all`。重连后让助手调用 `realvoice_status` 核对版本和交换目录。三个客户端使用同一组 [MCP 工具](./docs/mcp.md#工具)。DSH 插件还提供主面板、会话侧栏、原生听写、朗读和语音对话。[注册与验证](./docs/mcp.md#接入客户端)

首次使用后，服务在本机后台运行。用 `realvoice status` 查看固定地址，已授权的浏览器可以收藏。用 `realvoice start`、`realvoice stop` 或 `realvoice restart` 管理进程。

仅导入已获许可的音频和音色。接入同一资料库的助手可以读取其中的录音和文稿，工具返回的内容可能进入会话模型的上下文。一次性工作台链接仅供本机使用。

[中文指南](./docs/DETAIL.zh.md) · [English](./docs/DETAIL.md) · [配置技能](./skills/realvoice-setup/SKILL.md) · [反馈](https://github.com/fourzkw/dsh-realvoice/issues)
