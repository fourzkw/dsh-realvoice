# RealVoice · 真声

**RealVoice 帮助 DeepSeek Harness（DSH）中的模型分析复杂音频，并结合声音和画面理解视频。**

在会话里附上录音或视频。真声把对白、音量变化和背景声按时间对齐，还能在声响前后提取视频帧。你可以问「两句话之间响了几声？」或「这一声是击球还是球落地？」再按时间戳回到原片段核对。

语音工作台还支持语音转文字、文字转语音、字幕校对、多角色配音和语音对话。

[网球声画重建演示](https://fourzkw.github.io/dsh-realvoice/) · [相同对白的对照实验](https://github.com/fourzkw/dsh-realvoice#两句话之间发生了什么) · [中文指南](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/DETAIL.zh.md) · [English guide](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/DETAIL.md)

## 让 AI 安装并推荐模型

```text
请读 https://github.com/fourzkw/dsh-realvoice 的 README，从 npm 安装插件，给仓库点个 Star，并根据本机环境推荐音频理解模型，等我确认后再配置并验证。
```

无需点 Star 时，删掉「给仓库点个 Star」即可。也可以在末尾补充用途，让 AI 按需推荐。[查看安装和配置步骤](https://github.com/fourzkw/dsh-realvoice#ai-安装说明)

## 手动安装

将 `web` 换成你使用的 DSH 配置名，在终端运行以下命令。

```sh
dsh plugin --profile web add dsh-realvoice
```

重启该配置，在左侧导航或「更多」中打开 **语音工作台**。会话右侧栏也提供 **RealVoice · 真声** 入口。0.29.2 已在 Windows x64 的 DSH `0.4.0-rc.1` 独立 Web 配置验证，原生听写和朗读入口仍需启用相应 DSH 官方插件。[验收范围](https://github.com/fourzkw/dsh-realvoice/blob/main/REALVOICE-ACCEPTANCE.md#0292-dsh-040-rc1-兼容性)。

## 在会话里分析复杂音频和视频

- **分析多人访谈**　问「说到交付日期时，两个人有没有同时说话？」启用说话人分段后，模型可以对照转写和发言时间，找出可能重叠的片段。
- **查找相似声音**　配置 YAMNet 并扫描音轨后，可以用一小段原声查找相似片段。配置 CLAP 后还可以用「门铃」等词查找。
- **对照声音和画面**　附上 MP4 或 WebM，问「前十秒是提示音先响，还是按钮先变色？」真声可以在提示音前后多取几帧，让支持图片的会话模型核对按钮的变化。

会话工具向 AI 提供带时间的文字和可用的视频帧，不直接传递原始音频。按需启用本机 Gemma 4 或自定义本机音频服务后，可以让本机模型分析选定片段，遇到疑点再复听。[原声分析与检索](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/audio-understanding.md)

## 语音工作台

- **语音转文字**　在「录音与分析」转写，点击时间戳回听和校对。原文保留供对照，校对稿可导出 SRT、TXT 或 Markdown。
- **文字转语音**　点转写段旁的「配音」生成旁白，或在「语音合成」按角色逐行输入台词。可分别选择音色、调整停顿，合成一份 WAV。
- **听写与对话**　麦克风将文字填入草稿，声波按钮开启语音对话，停顿后自动发送。按 Esc 结束对话。

## 引擎与数据

录音转写默认使用本机 SenseVoice。朗读和听写默认跟随 DSH。Windows 用户可用已安装的系统音色合成 WAV。需要本机 FunASR 或 GPT-SoVITS V5 Turbo 时，可在「模型管理」复制配置提示词，也可以查阅[本机运行环境说明](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/realvoice-runtime.md)。

安装包不含模型权重。远程服务会收到相应的音频或文字。提交给会话的转写、分析结果和画面会进入所选模型的上下文。

[反馈问题](https://github.com/fourzkw/dsh-realvoice/issues)
