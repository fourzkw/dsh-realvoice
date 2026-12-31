# <img src="./plugin/icon.svg" width="36" height="36" alt=""> RealVoice

**RealVoice 是你和 AI 助手共用的本地音频工作台。**

你可以在浏览器里独立使用，也可以接入 Codex、Claude Code 或 DeepSeek Harness（DSH）。在对话里安排任务，在工作台听原声、改字幕、对比音色和混音。连接同一资料库的助手可以接着做，无需重新导入素材。

[一句话安装或升级](#安装) · [手动安装](#手动安装) · [接入 AI 助手](./plugin/docs/mcp.md) · [选择引擎](#选择引擎) · [DSH 语音对话](#在会话里用声音交流) · [整体架构](./REALVOICE-ARCHITECTURE.md) · [验收记录](./REALVOICE-ACCEPTANCE.md)

## 从原声到成品

| 想做什么 | 在工作台里怎么做 |
| --- | --- |
| [分析和检索原声](#分析复杂音频) | 问「这两句话之间响了几声」，或用一声提示音搜索同一录音里的相似声音。点时间戳回听核对。 |
| [整理访谈和字幕](#从录音到字幕) | 导入录音或视频音轨，整段转写，逐句对照原文校正。导出带时间轴的 SRT 或 TXT、Markdown 文稿。 |
| [制作旁白和对白](#从台词到配音) | 把校对好的句子送去配音，或给剧本中的角色分别选音色，调整语速和停顿，合成一份 WAV。 |
| [分轨、翻唱和混音](#只换主唱保留和声) | 从整曲分出主唱、和声和伴奏，或对照独唱片段提取指定歌手。可选一段试听，也可直接制作整曲。 |

### 从访谈原话到一段旁白

> 转写这段访谈，找出提到交付日期的原话，打开录音给我听。

在工作台点时间戳，听清日期后改正字幕并保存。回到对话就可以说「按校对稿导出 SRT，把确认日期的那句话做成旁白」。助手读取你保存的版本，工作台仍保留识别原文。

在[音色库](#配音和翻唱共用音色)保存一段自己的朗读，既能给这句旁白配音，也能用来翻唱。以后补充歌唱样本，新翻唱会优先选用它，已有作品仍沿用原来的样本和引擎。

## 安装

新老用户都可以把这句话发给能在本机执行命令的 Agent。

```text
请按 https://github.com/fourzkw/dsh-realvoice/blob/main/INSTALL.md 帮我安装或升级 RealVoice 并验证。
```

Agent 会按[安装指南](./INSTALL.md)检查现有版本、配置客户端并验证。首次配置模型时，它会一次问清三件事。

- **需要哪些功能**　转写、朗读配音、音色克隆、原声理解、分析检索、分离与翻唱，可多选。接入 DSH 时还可以选择实时语音对话。
- **更看重什么**　可选「轻量、速度优先」或「效果、质量优先」。想要自然的朗读和翻唱效果，选第二档。
- **模型放在哪里**　可以指定磁盘或目录，也可以让 Agent 推荐。

DSH [实时对话](./plugin/docs/tts-engine.md#dsh-实时对话)默认用 SenseVoiceSmall 识别语音。轻量档用 Piper 朗读回复，效果档用 GPT-SoVITS V5 Turbo。两档只决定默认推荐，随时可以在「DSH 语音」中切换本机引擎。

你可以直接回复「全部按推荐配置」或「暂不装模型」。Agent 会先列出方案，等你确认后才下载模型。它会把你的选择记在 `realvoice home` 所示共享资料库的 `setup-preferences.json` 中。

**升级时**，Agent 会沿用已有选择，不会自动下载或移动模型。旧录音和字幕保留在 DSH，音色迁移需单独确认。[手动升级 DSH 插件](./plugin/docs/mcp.md#升级旧版-dsh-插件) · [更新已有的 MCP 连接](./plugin/docs/mcp.md#更新已有的-mcp-连接)

### 手动安装

准备 Node.js 22.13+、FFmpeg 和 FFprobe。在终端安装 [RealVoice 1.1.0](https://www.npmjs.com/package/dsh-realvoice/v/1.1.0) 并打开工作台。手动安装会跳过上面的模型问答。

```sh
npm install -g dsh-realvoice@1.1.0
realvoice doctor
realvoice studio
```

<details>
<summary>从源码打包安装（PowerShell）</summary>

在仓库根目录运行下列命令。

```powershell
Push-Location plugin
$archive = (npm pack --ignore-scripts --json | ConvertFrom-Json).filename
npm install -g --offline --ignore-scripts "./$archive"
Pop-Location
realvoice doctor
realvoice studio
```

</details>

安装包兼容名为 `dsh-realvoice`，没有 npm 运行时依赖。用 `realvoice --version` 核对版本。上面的命令会打开独立工作台，保留现有客户端配置。

**安装包不含模型。** 可以先查看录音的音量与停顿，或混合已有干声和伴奏。转写、原声问答、按声音检索、分轨和换声等功能需要[配置相应引擎](#选择引擎)。

按需选择 `realvoice setup codex`、`realvoice setup claude` 或 `realvoice setup dsh`。先加 `--dry-run` 预览，显示「待接入」后再去掉它执行。想接入全部可用客户端时才选 `realvoice setup all`。[注册与验证](./plugin/docs/mcp.md#接入客户端)

| 使用入口 | 打开方式 |
| --- | --- |
| Codex | 新开会话，让 Agent 调用 `realvoice_open_workbench`，在右侧浏览器打开返回的本机链接。 |
| Claude Code | 用 `claude mcp get realvoice` 核对注册。终端中运行 `realvoice studio` 即可在系统浏览器打开同一个工作台。 |
| DeepSeek Harness | 首次初始化 Desktop 后完全退出再安装，重启后从主导航、会话侧栏或工具结果进入。独立 Web 配置用 `--profile web`。仅使用命令行时支持 [MCP 配置补丁](./plugin/docs/mcp.md)。 |
| 独立使用 | `realvoice studio` 可以单独启动。可附加 `recordings`、`tts`、`models` 等页面名。 |

## 常驻服务和工作台

首次使用或运行 `realvoice start` 后，关闭客户端仍可从浏览器访问工作台。运行 `realvoice status` 查看本机固定地址。第一次在新浏览器中访问时，先通过 `realvoice studio` 或客户端授权。服务重启时保留原标签页即可自动重连。[服务管理和访问说明](./plugin/docs/mcp.md#打开工作台)。

### 资料和隐私

`realvoice home` 显示资料库。三个客户端通过同一目录共享模型、音色、录音、转写、工程和任务。首次接入已有库可给 `setup` 传 `--home` 和专用绝对路径。不同资料库不会自动合并。工具只通过资料 ID 或交换目录内的普通文件名读写素材。录音和转写可能包含敏感信息，接入同一资料库的 Agent 可以按工具权限读取，结果也可能进入会话模型的上下文。

DSH 朗读、工作台配音和各端 Agent 共用同一套本机音色。DSH 保留自己的选择和语速。升级时可[迁入旧版已启用的参考音色](./plugin/docs/mcp.md#迁入旧版-dsh-音色)。

DSH 旧记录保留在宿主目录。在「DSH 历史」或「会话与历史」中点击导入，即可把所选附件、旧录音或配音的音频复制到共享库，原有字幕和会话信息留在宿主。内嵌工具按钮只携带目标页面或 ID，点击后再申请本机访问链接。首次授权链接只能使用一次，浏览器可续期。默认本机处理，使用自定义服务前请核对配置和数据去向。

## 选择引擎

用 `realvoice studio models` 打开统一模型管理。Agent 可通过 `realvoice_models` 读取检测结果。在工作台检查内存余量、复制模型接入说明、登记本机服务、预热或释放支持的模型。托管模型默认空闲 10 分钟释放，可单独设为 1 至 1440 分钟或加载后常驻。未配置的能力会显示缺少的组件。

| 用途 | 选择 |
| --- | --- |
| [录音转写](./plugin/docs/asr-engine.md) | Zipformer、Qwen3-ASR、Paraformer、Fun-ASR-Nano 或兼容本机转写服务。 |
| [语音合成](./plugin/docs/tts-engine.md) | Piper、Windows 系统声音、IndexTTS 2.5、GPT-SoVITS V5 Turbo 或自定义合成服务。 |
| [原声分析](./plugin/docs/audio-understanding.md) | 先核对时间戳与电平，按需配置说话人分段、声音检索或本机音频理解模型。 |
| [歌曲翻唱](./plugin/docs/studio.md) | 分离、歌手提取、去混响与换声模型按需配置。仅混合已有干声和伴奏时可以跳过换声。 |

[随包模型接入技能](./plugin/skills/realvoice-setup/SKILL.md) · [扩展模型与本机服务](./plugin/docs/model-runtimes.md) · [运行环境和资源管理](./plugin/docs/realvoice-runtime.md)

## 在会话里用声音交流

在 DSH 里可以用麦克风听写，让助手朗读回复。开启语音对话后，还能打断朗读、补充要求或排队发送。在 **DSH 语音** 里可以跟随宿主或选择可用的本机引擎，工作台的配音设置单独保存。使用云端语音时，所选服务会收到音频或文字。[DSH 使用说明](./plugin/docs/DETAIL.zh.md)

## 回听与复核

从 **录音与分析** 导入素材，使用本机时间戳转写和测量结果核对原声。以下示例和截图取自早期版本，当前工作台入口以本页上方说明为准。

## 分析复杂音频

| 你可以这样问 | 模型如何核对 |
| --- | --- |
| 「说到交付日期时，两个人有没有同时说话？」 | 先从转写中找到原话。启用说话人分段后，再对照两人的发言时间，找出可能重叠的片段。 |
| 「两句话之间响了几声？哪一声更高？」 | 找出停顿里测到的稳定音调，比较每一声的频率。 |
| 「这段旁白在哪几处可能被配乐盖住了？」 | 配置 HTDemucs 并开启「人声遮蔽」扫描后，比较人声与伴奏的音量，标出值得分轨试听的片段。 |
| 「第 12 秒的短响，后面还出现过吗？」 | 配置 YAMNet 并扫描音轨后，用这段声音查找相似片段。配置 CLAP 后，也可以用「门铃」「提示音」等词搜索。 |

### 两句话之间发生了什么

两段 8 秒的合成录音用了同一份示例转写，前后两句话都相隔 2.6 秒。我们只在第二段的停顿里加了两声提示音。

真声在第二段测到两个音调，**先高后低**。第一声在 `4.20–4.60 秒`，频率为 880 Hz。第二声在 `4.90–5.50 秒`，频率为 660 Hz。模型可以据此区分两段录音，但仅凭这两声无法确定声源是门铃还是手机，也无法断定说话人为什么停下来。

<details>
<summary>查看两声提示音在时间轴上的位置</summary>

![真声 0.26.0 的本机证据分析结果。绿色标记显示两声都在两句对白之间，点击下方的测量条目可以回听。](./plugin/assets/tone-timeline.png)

</details>

### 按时间核对声音和画面

**[在线演示 · 网球声画重建](https://fourzkw.github.io/dsh-realvoice/)**　点击击球声或落地声，同步回看原片和球路。这个案例结合声音和逐帧画面，用 17 个击球点和 20 个落地点拟合了一个回合的轨迹。

网页演示展示了如何用声音定位视频画面。当前共享 MCP 接口以音轨和文字结果为主。视频中的画面需另行核对。

### 回听原片段

在工作台打开 **录音与分析 → 回听与校对 → 原声分析与检索**，从播放位置选取 5、15、30 或 60 秒。点击「本机证据分析」即可对照转写与声音事件，点击条目回听。上面的两声提示音就是这样测出来的，无需启用原声模型。

### 让本机模型复听

原声模型默认关闭。在「模型管理 → 原声理解」启用 Gemma 4 或自定义本机音频服务后，可以针对片段提问。如果模型漏掉了测到的声音，真声可以再取出那几秒让它复听。结果仍有分歧时，保留测量值和模型描述，供你核对。[配置与复听规则](./plugin/docs/audio-understanding.md)

<details>
<summary>查看完整时间轴和长录音的检索选项</summary>

![原声分析界面，把转写段、低电平和发言间隔按时间排列，点击条目可以回听。](./plugin/assets/analysis.png)

整段扫描支持暂停和续扫。可以按需配置音乐节拍分析，或用 HTDemucs 分离人声与伴奏，分别试听和保存。检索结果只提供候选位置，匿名说话人编号也无法证明真实身份。

</details>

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

## 配音和翻唱共用音色

只使用自己的录音或已获授权的素材。一个音色可以保存多段样本。配置 SoulX-Singer-SVC 或 Seed-VC 后，凭参考片段就能换声，无需为每个音色单独训练模型。

- **从朗读开始**　在「音色库 → 添加朗读」选取 3 至 10 秒清晰独白，回听并核对原话。保存后，在同一张卡片上用相同例句对比兼容引擎的效果，点「用于合成」制作旁白。[参考音色设置](./plugin/docs/tts-engine.md#音色库与参考音色)
- **补充歌唱样本**　在同一音色下点「补充歌唱」，从干声或分离出的主唱中选取 3 至 20 秒独唱。新翻唱优先使用歌唱样本，没有时可复用朗读样本。歌唱样本不会自动用于朗读。

## 只换主唱，保留和声

在「歌曲翻唱」中导入已获授权的整曲，选好演唱音色。展开「更多设置 → 人声分离与处理」，选择「分离主唱与和声」。如果要在两人轮唱中只换其中一人，改用「按歌手提取」，提供一段原歌手的独唱作为参考。相似音色和重叠演唱可能造成串音，建议先试听难分的几句。

选取副歌的 15 秒，点「生成试听」。在制作历史中循环播放，切换主唱、和声与混音时会保留播放位置。调低伴奏再生成一次，可以在同一段落切到「上版混音」比较。只改音量时可复用已有分轨和换声结果。

可以直接点「生成整曲」，也可以保存草稿，让助手按已保存的工程版本继续制作。混音可下载 WAV 或 MP3，各轨可单独下载或打包成对齐的 WAV 分轨 ZIP。[分轨、去混响、伴奏对齐与混音指南](./plugin/docs/studio.md)

## 开发与验证

日常改动从 `develop` 新建短期分支，提交 PR 时把目标分支选为 `develop`。`main` 保留稳定版本。分支命名、检查和发布步骤见[贡献指南](./CONTRIBUTING.md)。

```powershell
cd plugin
npm test
py -3 -B test/studio.py
npm pack --ignore-scripts --dry-run
```

[包清单](./plugin/package.json)控制分发范围。[mcp](./plugin/mcp) 提供命令和协议，[host](./plugin/host) 管理业务与存储，[web](./plugin/web) 与 [client](./plugin/client) 提供工作台，[dsh](./plugin/dsh) 对接宿主。[设计沿革](./DESIGN.md)与[验收记录](./REALVOICE-ACCEPTANCE.md)保留了旧版背景。真实客户端验收脚本置于 `plugin/test`，不随 npm 包分发。

[完整中文指南](./plugin/docs/DETAIL.zh.md) · [English guide](./plugin/docs/DETAIL.md) · [反馈问题](https://github.com/fourzkw/dsh-realvoice/issues)

## 开源协议

RealVoice 采用 [MIT 许可证](./LICENSE)。第三方依赖和模型遵循各自的许可条款。
