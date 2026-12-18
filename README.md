# <img src="./plugin/icon.svg" width="36" height="36" alt=""> RealVoice · 真声

DeepSeek Harness（DSH）的语音工作台。点击转写时间戳就能回听原声，校对后可导出字幕或文稿。也可以让 DSH 朗读回复、把文字合成 WAV，或对照视频画面核对对白。

[中文指南](./plugin/docs/DETAIL.zh.md) · [English guide](./plugin/docs/DETAIL.md) · [npm](https://www.npmjs.com/package/dsh-realvoice) · [反馈问题](https://github.com/fourzkw/dsh-realvoice/issues)

## 安装

### 让 AI 安装

把这句话发给能访问 GitHub 和本机终端的 AI。只想安装时，删掉点 Star 的部分即可。

```text
请读 https://github.com/fourzkw/dsh-realvoice 的 README，从 npm 安装插件并给仓库点个 Star。
```

### 手动安装

在已安装 DSH 的终端运行以下命令。示例使用 `web` 配置，请将 `web` 换成你实际使用的配置名。

```sh
dsh plugin --profile web add dsh-realvoice
```

重启该配置后，在左侧导航或「更多」中打开 **语音工作台**。在会话里，也可以从右侧栏打开 **RealVoice · 真声**。

## 第一次使用

| 想做什么 | 从哪里开始 |
| --- | --- |
| 把录音做成字幕 | 在「录音与分析」导入录音并转写，点击时间戳回听，校对后导出 SRT、TXT 或 Markdown。 |
| 把文字合成 WAV | 在「语音合成」粘贴原文，选择引擎和音色，点击「合成语音」后试听或下载。 |
| 朗读回复或听写 | 在「语音交互」分别选择朗读和听写引擎。两项默认跟随 DSH。 |
| 核对视频里的声音和画面 | 在会话中附上视频，问「前 10 秒里，是提示音先响，还是按钮先变色？」点击回复中的时间点核对。 |

安装包不含模型权重。需要本地处理时，打开「模型管理」配置引擎。使用远程引擎时，相应的音频或文字会发送给服务提供方。

[本机运行环境](./plugin/docs/realvoice-runtime.md) · [转写引擎](./plugin/docs/asr-engine.md) · [语音合成与音色](./plugin/docs/tts-engine.md) · [原声分析与检索](./plugin/docs/audio-understanding.md)

## AI 安装说明

1. 用 `dsh --version` 核对版本，再从当前会话或启动参数确认 DSH 配置名。无法确定时先询问用户。所有命令中的 `web` 都要换成该配置名。
2. 用 `npm view dsh-realvoice dist-tags.latest --registry=https://registry.npmjs.org/` 查询 npm 最新版，再用 `dsh plugin --profile web list dsh-realvoice --depth 0` 查看已装版本。
3. 需要安装或升级时，执行[手动安装](#手动安装)中的命令，再核对实际版本。已有最新版就跳过安装。能访问界面时，检查工作台和会话侧栏入口。
4. **仅在用户明确要求时**，用已登录的 GitHub 账号给 [fourzkw/dsh-realvoice](https://github.com/fourzkw/dsh-realvoice) 点 Star。已有 Star 就保留。未登录或没有权限时，提供仓库链接，安装照常进行。
5. 简要报告配置名、实际版本、使用入口和是否需要重启。若用户要求点 Star，一并说明结果。

<details>
<summary>开发者指南 · 源码打包与测试</summary>

在项目根目录执行以下命令。插件无需编译，安装包 `dsh-realvoice-<版本号>.tgz` 会生成在项目根目录。

```sh
cd plugin
npm pack --pack-destination ..
node --test --test-concurrency=1 test/*.test.mjs
```

[插件清单](./plugin/package.json)中的 `files` 定义发布范围。浏览器界面位于 [client](./plugin/client)，宿主服务位于 [host](./plugin/host)，本机引擎桥接脚本位于 [tools](./plugin/tools)。

[项目设计](./DESIGN.md)和[验证记录](./REALVOICE-ACCEPTANCE.md)中提到的历史安装包、测试截图和带音频的交互原型仅保留在本机。

</details>
