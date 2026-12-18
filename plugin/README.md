# RealVoice · 真声

**RealVoice 让 DeepSeek Harness（DSH）里的 AI 更好地理解音频。** 在会话里附上录音，问「两句话之间响了几声？哪一声更高？」真声把转写、音量变化和音调放在同一条时间轴上。AI 可以据此回答，你可以点时间戳回听。

[看两段相同对白的对照实验](https://github.com/fourzkw/dsh-realvoice#两句话之间发生了什么) · [中文指南](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/DETAIL.zh.md) · [English guide](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/DETAIL.md)

## 让 AI 安装

```text
请读 https://github.com/fourzkw/dsh-realvoice 的 README，从 npm 安装插件并给仓库点个 Star。
```

Star 可选。完整步骤见 [GitHub 安装说明](https://github.com/fourzkw/dsh-realvoice#readme)。

## 让 AI 推荐并配置本机模型

装好插件后，把这句话发给能操作 DSH 所在电脑的 AI。可以在末尾补充用途，比如「主要分析中文访谈，想找出两人同时说话的片段」。

```text
请读 https://github.com/fourzkw/dsh-realvoice 的 README，检测本机环境，推荐适合的音频理解模型组合，等我确认后再下载、配置并验证。
```

AI 会先列出能直接使用的模型、需要下载的内容和预计占用空间。[查看模型推荐和配置步骤](https://github.com/fourzkw/dsh-realvoice#ai-模型配置说明)

## 手动安装

将 `web` 换成你使用的 DSH 配置名，在终端运行以下命令。

```sh
dsh plugin --profile web add dsh-realvoice
```

重启该配置，在左侧导航或「更多」中打开 **语音工作台**。会话右侧栏也提供 **RealVoice · 真声** 入口。

## 让 AI 分析录音或视频

- **找出停顿里的声音**　问「提到交付日期后，背景里有什么声音？标出时间，把能确定的和推测的分开」。在「回听与校对 → 原声分析与检索」点「本机证据分析」，可以自己核对。
- **判断先后**　附上 MP4 或 WebM，问「前十秒是提示音先响，还是按钮先变色？」支持图片的会话模型可以对照声音前后的实际画面。
- **查找相似声音**　配置 YAMNet 后，可以在同一音轨里找出和某一小段相似的声音。配置 CLAP 后还可以用「门铃」等词查找。

会话工具向 AI 提供带时间的文字和可用的视频帧，不直接传递原始音频。按需启用本机 Gemma 4 或自定义本机音频服务后，可以让本机模型分析选定片段，遇到疑点再复听。[原声分析与检索](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/audio-understanding.md)

## 语音工作台

- **访谈转字幕**　在「录音与分析」转写，点击时间戳回听和校对。原文保留供对照，校对稿可导出 SRT、TXT 或 Markdown。
- **多角色配音**　点转写段旁的「配音」，或在「语音合成」按角色逐行输入台词。可分别选择音色、调整停顿，合成一份 WAV。
- **听写与对话**　麦克风将文字填入草稿，声波按钮开启语音对话，停顿后自动发送。按 Esc 结束对话。

## 引擎与数据

录音转写默认使用本机 SenseVoice。朗读和听写默认跟随 DSH。Windows 用户可用已安装的系统音色合成 WAV。需要本机 FunASR 或 GPT-SoVITS V5 Turbo 时，可在「模型管理」复制配置提示词，也可以查阅[本机运行环境说明](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/realvoice-runtime.md)。

安装包不含模型权重。远程服务会收到相应的音频或文字。提交给会话的转写、分析结果和画面会进入所选模型的上下文。

[反馈问题](https://github.com/fourzkw/dsh-realvoice/issues)
