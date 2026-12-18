# RealVoice · 真声

RealVoice 为 DeepSeek Harness（DSH）提供独立语音工作台和会话侧栏。可以用麦克风听写或连续对话，也可以导入录音、逐句回听、制作字幕和多角色配音。

[界面截图与示例](https://github.com/fourzkw/dsh-realvoice#从录音到字幕) · [中文指南](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/DETAIL.zh.md) · [English guide](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/DETAIL.md)

## 让 AI 安装

```text
请读 https://github.com/fourzkw/dsh-realvoice 的 README，从 npm 安装插件并给仓库点个 Star。
```

Star 可选。完整步骤见 [GitHub 安装说明](https://github.com/fourzkw/dsh-realvoice#readme)。

## 手动安装

将 `web` 换成你使用的 DSH 配置名，在终端运行以下命令。

```sh
dsh plugin --profile web add dsh-realvoice
```

重启该配置，在左侧导航或「更多」中打开 **语音工作台**。会话右侧栏也提供 **RealVoice · 真声** 入口。

## 试试这几个任务

- **访谈转字幕**　在「录音与分析」转写，点击时间戳回听和校对。原文保留供对照，校对稿可导出 SRT、TXT 或 Markdown。
- **多角色配音**　点转写段旁的「配音」，或在「语音合成」按角色逐行输入台词。可分别选择音色、调整停顿，合成一份 WAV。
- **听写与对话**　麦克风将文字填入草稿，声波按钮开启语音对话，停顿后自动发送。按 Esc 结束对话。
- **核对视频**　把 MP4 或 WebM 附到当前会话，问「前十秒是提示音先响，还是按钮先变色？给出时间点」。点击结果回看或回听。

## 引擎与数据

录音转写默认使用本机 SenseVoice。朗读和听写默认跟随 DSH。Windows 用户可用已安装的系统音色合成 WAV。需要本机 FunASR 或 GPT-SoVITS V5 Turbo 时，可在「模型管理」复制配置提示词，也可以查阅[本机运行环境说明](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/realvoice-runtime.md)。

安装包不含模型权重。远程服务会收到相应的音频或文字。提交给会话的转写、分析结果和画面会进入所选模型的上下文。

[原声分析与检索](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/audio-understanding.md) · [反馈问题](https://github.com/fourzkw/dsh-realvoice/issues)
