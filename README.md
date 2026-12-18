# <img src="./plugin/icon.svg" width="36" height="36" alt=""> RealVoice · 真声

**RealVoice 是 DeepSeek Harness（DSH）的语音工作台。** 你可以边说边给 AI 补充要求，听它朗读回复，也可以把采访录音做成字幕、给双语脚本配音，或对照视频查清提示音和画面变化的先后顺序。

[安装](#安装) · [回听与校对](#从录音到字幕) · [多角色配音](#从台词到配音) · [语音对话](#在会话里用声音交流) · [音视频分析](#按时间核对声音和画面) · [引擎选择](#选择引擎) · [English guide](./plugin/docs/DETAIL.md)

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

工作台无需先开会话。两个入口共用资料库，聊天附件要在来源会话里导入。已在 Windows x64、DSH `0.3.0-rc.4` 的独立 Web 配置验证 [npm 安装包](https://www.npmjs.com/package/dsh-realvoice)。

## 从录音到字幕

在 **录音与分析** 导入录音，点击「开始转写」。搜索人名或关键词，点句子左侧的时间回听，再点右侧的「校对」。修改后仍能对照原文，导出时使用校对后的文字。

![回听与校对界面。播放器停在第 14 秒，蓝线标出 0:12 开始的句子，校对稿下方保留原文。](./plugin/assets/review.png)

图中是合成的《声音明信片》片段，使用示例转写演示校对。点 `0:12` 回听，把「气笛」改为「汽笛」。要把这句重新录成旁白，直接点同一行的 **配音**，无需复制粘贴。

- **做字幕**　导出 SRT，保留每段的起止时间。
- **整理文稿**　导出 TXT 或 Markdown，继续编辑访谈稿、讲义或会议记录。
- **找停顿**　切到「音量与停顿」，点击峰值或低电平区间，听听前后发生了什么。

<details>
<summary>查看同一段录音的音量和停顿</summary>

![音量与停顿页列出平均电平、峰值和可回听的低电平区间，其中 0:16 处持续 2.9 秒。](./plugin/assets/levels.png)

</details>

## 从台词到配音

在 **语音合成** 选择「单人朗读」制作旁白，或选择「多角色对话」，按每行一个角色的格式输入台词。

```text
小满：你听，刚才那两声是从哪儿传来的？
Mia：From the other side of the river.
小满：第一班轮渡快靠岸了。我们赶得上吗？
Mia：We have time. Did you bring the recorder?
```

在同一引擎下为各角色分配音色，调整语速和台词间隔，点击「合成语音」。整段对话会合成一个 WAV，可在历史记录中试听、下载或再生成。

<details>
<summary>查看双语配音示例 · Windows 系统声音</summary>

![小满使用中文音色，Mia 使用英文音色。六句台词合成为一份约 25 秒的 WAV。](./plugin/assets/voices.png)

</details>

想用自己的声音朗读或配音，可以在本机配置 GPT-SoVITS V5 Turbo。到 **音色库 → 添加参考音色**，选取本人或已获明确授权的 3 至 10 秒清晰独白，核对原话，试听后再启用。[参考音色设置](./plugin/docs/tts-engine.md#音色库与参考音色)

## 在会话里用声音交流

| 想做什么 | 操作和结果 |
| --- | --- |
| 先检查文字，再发送 | 点输入框的麦克风听写，识别结果填入草稿，由你确认发送。 |
| 连续和 AI 对话 | 点麦克风旁的声波按钮。停顿后，识别文字会**自动发送**到当前会话，原有草稿保留。再点一次或按 Esc 结束。 |
| 一边听一边补充 | 打开「说话打断朗读」后可直接开口。任务进行中，可以立即补充要求，也可以把下一件事排队。 |
| 只听结论 | 点回复下的朗读按钮，或告诉 AI「屏幕上保留详细步骤，口头只说结论和下一步」。 |

朗读和听写默认跟随 DSH，可在 **语音交互** 分别切换。使用原有朗读和麦克风按钮前，请在 DSH 插件页启用对应功能。

## 按时间核对声音和画面

把音频、MP4 或 WebM 附到当前会话，直接向 AI 提问。单个文件最大 500 MiB，最长 4 小时。长视频可以指定时间段和音轨，先定位，再追问前后几秒。

> 前 10 秒里，是提示音先响，还是按钮先变色？分别给出声音和画面的时间。如果无法判断，说明还缺什么。

> 找出这段采访里提到「交付日期」的地方，列出时间和原话。我想逐段回听后再改字幕。

在 **回听与校对 → 原声分析与检索** 可以从播放位置选取 5、15、30 或 60 秒。「本机证据分析」将转写、音量变化和检测到的声音事件排在同一条时间线上，点击结果即可回听。

<details>
<summary>查看事件时间轴和可选的声音检索功能</summary>

![原声分析界面，把转写段、低电平和发言间隔按时间排列，点击条目可以回听。](./plugin/assets/analysis.png)

- 配置 YAMNet 后，截取一小段声音，在同一音轨里寻找其他相似片段。配置 CLAP 后，也可以用「门铃」「提示音」等词搜索。
- 整段扫描支持暂停和续扫。按需配置说话人分段、音乐节拍分析，或用 HTDemucs 分离人声与伴奏，分别试听和保存。
- 检索结果只提供候选位置。匿名说话人编号不代表真实身份，声音分类和节拍估计也需要回听确认。

</details>

## 选择引擎

安装包不含模型权重。这里的「本机」指运行 DSH Host 的电脑。

| 任务 | 从哪里开始 | 按需扩展 |
| --- | --- | --- |
| [录音转写](./plugin/docs/asr-engine.md) | 默认使用本机 SenseVoice，首次使用可能需要下载模型。 | 本机 Paraformer、Fun-ASR-Nano，或选择 DeepSeek 云端识别。 |
| [语音合成](./plugin/docs/tts-engine.md) | Windows 上可以先试已安装的系统音色。 | GPT-SoVITS V5 Turbo、DeepSeek 云端或自定义合成服务。 |
| [原声分析](./plugin/docs/audio-understanding.md) | 先用已有转写和声学测量核对时间。 | 在「原声理解」启用本机 Gemma 4 或自定义本机音频服务，针对片段提问。 |

在 **模型管理** 中可以复制模型配置提示词、查看内存余量、预热模型或释放闲置模型。准备环境后点击「重新检测」。处理视频或压缩音频时，部分格式还需要本机 FFmpeg。[本机运行环境与配置步骤](./plugin/docs/realvoice-runtime.md)

### 资料和隐私

录音、转写和合成历史默认保存在 DSH 数据目录。切换会话或工作区后，仍可从同一资料库访问已导入的录音。原始附件仅限来源会话读取。

本机处理的转写文字、分析结果和抽取画面在提交到会话后会进入所选模型的上下文。使用 DeepSeek 云端语音时，真声会在首次发送音频或文字前分别询问，可在「设置 → 隐私与授权」撤回。自定义远程引擎也会收到相应输入。

[完整中文指南](./plugin/docs/DETAIL.zh.md) · [反馈问题](https://github.com/fourzkw/dsh-realvoice/issues)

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

[项目设计](./DESIGN.md)和[验证记录](./REALVOICE-ACCEPTANCE.md)中提到的历史安装包、验收截图和带音频的交互原型仅保留在本机。

</details>
