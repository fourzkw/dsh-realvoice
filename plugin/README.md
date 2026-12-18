# RealVoice · 真声

DeepSeek Harness（DSH）的语音工作台。按时间戳回听录音、校对转写并导出字幕或文稿，也能朗读回复、合成 WAV 和核对视频中的对白。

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

朗读和听写默认跟随 DSH。安装包不含模型权重，需要本地引擎时请查看[运行环境说明](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/realvoice-runtime.md)。

[中文指南](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/DETAIL.zh.md) · [English guide](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/DETAIL.md) · [反馈问题](https://github.com/fourzkw/dsh-realvoice/issues)
