# RealVoice · 真声

RealVoice 是 DeepSeek Harness（DSH）的语音工作台插件。可以导入录音、按时间戳回听、校对转写并导出 Markdown、TXT 或 SRT，也可以合成语音、管理音色，以及在会话中核对音视频片段。

[中文使用说明](./plugin/docs/DETAIL.zh.md) · [English guide](./plugin/docs/DETAIL.md) · [本机运行环境](./plugin/docs/realvoice-runtime.md)

## 从 npm 安装

在已安装 DSH 的终端运行以下命令，即可将 [dsh-realvoice](https://www.npmjs.com/package/dsh-realvoice) 安装到 `web` 配置。若使用其他配置，请将 `web` 换成对应的配置名。

```sh
dsh plugin --profile web add dsh-realvoice
```

重启该配置后，从左侧导航打开「语音工作台」。如果入口未固定，可以在「更多」里找到。会话右侧栏也提供「RealVoice · 真声」入口。

## 从源码打包

在项目根目录执行以下命令。插件无需编译，安装包会生成在项目根目录。

```sh
cd plugin
npm pack --pack-destination ..
```

在 DSH 中安装生成的 `dsh-realvoice-<版本号>.tgz` 并启用插件。

## 本机引擎

模型权重和个人引擎配置需要在本机准备。按需查阅[转写引擎](./plugin/docs/asr-engine.md)、[合成引擎](./plugin/docs/tts-engine.md)和[原声理解](./plugin/docs/audio-understanding.md)。

## 开发与测试

插件清单见 [plugin/package.json](./plugin/package.json)。浏览器界面位于 [client](./plugin/client)，宿主服务位于 [host](./plugin/host)，本机引擎桥接脚本位于 [tools](./plugin/tools)。发布包的文件范围由清单中的 `files` 定义。

在 `plugin/` 目录运行 Node.js 测试。

```sh
node --test --test-concurrency=1 test/*.test.mjs
```

[项目设计](./DESIGN.md)和[验证记录](./REALVOICE-ACCEPTANCE.md)中引用的历史安装包、截图和带音频的交互原型仅保留在本机。仓库不包含个人录音、视频样本或模型缓存。
