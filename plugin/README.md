# RealVoice · 真声

RealVoice 是 DeepSeek Harness（DSH）的语音工作台插件。导入录音后，可以点击时间戳回听、校对转写，再导出 Markdown、TXT 或 SRT。插件也支持朗读回复、合成 WAV、管理音色和对照音视频片段。

## 安装

在已安装 DSH 的终端执行以下命令。示例使用 `web` 配置，请将 `web` 换成你实际使用的配置名。

```sh
dsh plugin --profile web add dsh-realvoice
```

重新启动该配置，从左侧导航的「更多」打开「语音工作台」。在会话里，也可以从右侧栏打开「RealVoice · 真声」。

朗读和听写默认跟随 DSH。若要使用本机引擎，请按[运行环境说明](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/realvoice-runtime.md)配置。安装包不包含模型权重。

[中文使用说明](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/DETAIL.zh.md) · [English guide](https://github.com/fourzkw/dsh-realvoice/blob/main/plugin/docs/DETAIL.md) · [问题反馈](https://github.com/fourzkw/dsh-realvoice/issues)
