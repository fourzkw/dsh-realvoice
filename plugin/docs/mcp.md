# RealVoice MCP

DSH、Codex 和 Claude Code 使用同一组工具。所有客户端都可以只装一个 npm 包。在 DSH 里启用插件还能直接打开右侧栏、转交会话附件、接管原生听写和朗读。没有 DSH 也可以独立运行。

**交给 Agent 操作**　复制[一句话安装或升级](../README.md#快速开始)中的提示词。首次配置模型时，Agent 会一起询问所需功能、偏好和存放位置。偏好分「轻量、速度优先」和「效果、质量优先」两档。想要自然的朗读和翻唱效果，选第二档。

DSH 可复用 SenseVoiceSmall 做听写和实时对话输入。第 1 档的朗读、配音和实时对话输出共用 Piper，音色克隆用 GPT-SoVITS V5 Turbo。第 2 档四项共用 V5 Turbo，并用 Qwen3-ASR 转写文件。共享工作台不能直接调用宿主的 SenseVoiceSmall。实时对话仅在 DSH 中提供，安装推荐不限制选择，可随时[更换对话声音](./tts-engine.md#dsh-实时对话)。

也可以回复「全部按推荐配置」或「暂不装模型」。Agent 会把选择记在 `realvoice home` 所示共享资料库的 `setup-preferences.json` 中，等你确认方案后才下载模型。升级时沿用已有选择，不会自动下载或移动模型。

**手动操作**　`npm install` 和 `realvoice setup` 不会询问模型偏好或下载模型。更新请看[升级旧版 DSH 插件](#升级旧版-dsh-插件)或[更新已有的 MCP 连接](#更新已有的-mcp-连接)。

## 安装一次

需要 Node.js 22.13 或更高版本，处理音视频时还要在本机提供 `ffmpeg` 和 `ffprobe`。用 npm 安装 1.1.0。

```sh
npm install -g dsh-realvoice@1.1.0
realvoice --version
realvoice home
realvoice doctor
realvoice studio
```

也可在仓库根目录用 PowerShell 从源码安装。

```powershell
Push-Location plugin
$archive = (npm pack --ignore-scripts --json | ConvertFrom-Json).filename
npm install -g --offline --ignore-scripts "./$archive"
Pop-Location
```

已有本地压缩包时只需安装该文件并运行后续命令。选择固定安装位置，避免将 Agent 指向临时解压路径。`npm install` 不改客户端配置，`setup` 才会注册。包名沿用 `dsh-realvoice` 以兼容旧安装，终端命令为 `realvoice`。

## 接入客户端

只使用浏览器时可跳过。选择一行执行预览。显示「待接入」时，去掉 `--dry-run` 再执行一次。显示「配置已就绪」时直接验证。Codex 和 Claude Code 注册用户级 stdio 服务。DSH 由插件注册 MCP 并提供面板，同一配置无需再加 MCP 补丁。

| 目标 | 预览命令 | 核对注册 |
| --- | --- | --- |
| Codex | `realvoice setup codex --dry-run` | `codex mcp get realvoice` |
| Claude Code | `realvoice setup claude --dry-run` | `claude mcp get realvoice` |
| DSH Desktop | `realvoice setup dsh --profile desktop --dry-run` | 首次打开 Desktop 完成初始化，完全退出后安装。重启检查主导航和会话侧栏。 |
| DSH Web | `realvoice setup dsh --profile web --dry-run` | 用原配置名替换 `web`。停止该实例后安装，再用同一配置启动。 |

新开会话后，让助手[验证连接](#自检)。若 Agent 正运行在要退出的 DSH 中，先保存工作，复制待执行的命令到外部终端，或由另一个本机 Agent 接着执行。无需强制结束进程。

- 需要接入所有可用客户端时，先运行 `realvoice setup all --dry-run`，逐项核对后再执行 `realvoice setup all`。某个客户端有冲突时，其他客户端仍可能完成注册。
- 终端查不到对应 CLI 时，可用 `REALVOICE_CODEX_BIN`、`REALVOICE_CLAUDE_BIN`、`REALVOICE_DSH_BIN` 指向已安装的可信命令。已有配置匹配会复用，冲突会保留原值并提示核对。未找到 Claude Code 或 DSH 命令时，仍可核对现有配置，跳过新注册。确认版本和路径后再处理冲突。已安装但停用的 DSH 插件会保持停用，可从对应配置的插件页重新启用。更新后重新启动相应客户端或新开会话。
- 系统只安装了命令行 DSH 时，可将 `realvoice config dsh --patch` 的输出保存为 UTF-8 文件，运行 `dsh --profile headless --patch <文件> <提示词>`。此路径仅启用 DSH 自带的 MCP 客户端，不需要桌面插件。
- 手动配置可运行 `realvoice config codex`、`realvoice config claude`、`realvoice config dsh` 查看 TOML、JSON 或服务器参数。使用绝对路径的 Node 和 `mcp/cli.mjs mcp`，各参数分别填写。不要重复注册同名服务。

## 升级旧版 DSH 插件

**先确认旧插件装在哪里。** 更新全局命令行工具时，独立安装在 DSH 里的旧包仍需在原配置中更新。遇到已启用的旧版本时，`realvoice setup dsh` 会报告「已有其他配置，未更改」。

1. 保存草稿，等任务结束。运行 `dsh --version`，从实际启动参数确认配置名。下文以 `web` 为例，Desktop 通常用 `desktop`。确认后完全退出目标 DSH。
2. 在 `DSH_HOME/profiles/配置名`（未设置 `DSH_HOME` 时从 `~/.dsh` 开始）备份 `package.json` 和已有的锁文件。只读核对 `dependencies` 的包来源、`dsh.profile.bundles` 中启用的名字和 `node_modules/依赖名/package.json` 的实际包名与版本。多个配置无法区分、两个包同时存在、插件已停用或来源不明时，先确认要处理哪一项。
3. 准备 Node.js 22.13+、npm、FFmpeg 和 FFprobe。已有全局命令时先核对 `realvoice --version`、`realvoice home` 和 `realvoice status`。缺少命令或常规 npm 全局版较旧时，执行 `npm install -g --ignore-scripts dsh-realvoice@1.1.0`。保留已有专用资料库和更高版本。
4. 根据下表更新**一个**已启用的旧包。已经指向 `dsh-realvoice@1.1.0` 就跳过。无需卸载或清空旧目录。

| 原依赖及来源 | 更新方式（把 `web` 换成原配置名） |
| --- | --- |
| `dsh-realvoice`，来自 npm 或本地 `.tgz` | `dsh plugin --profile web add --ignore-scripts dsh-realvoice@1.1.0` |
| `dsh-audio-workbench`，来自 npm 或本地 `.tgz` | `dsh plugin --profile web add --ignore-scripts dsh-audio-workbench@npm:dsh-realvoice@1.1.0`。保留旧依赖名，避免同时加载两个插件。 |
| `link:` 或本地目录 | 先核对真实目标。若指向本次更新的全局安装，直接复查版本。指向开发目录时保留链接和源码，按原项目的方式更新。不要在链接上执行上面两条命令。 |

运行 `realvoice setup dsh --profile web --dry-run` 复核，预期为「配置已就绪」。再用 `realvoice status` 检查共享服务，只有旧服务仍在运行且空闲时才执行 `realvoice restart`。运行 `realvoice doctor`，用原配置启动 DSH 并[验证连接](#自检)。

旧录音和配音留在「DSH 历史」，可逐条导入音频。旧参考音色可以[只读预检](#迁入旧版-dsh-音色)。不要把 `DSH_HOME/audio-workbench` 设为共享库，也不要整目录复制配置、素材或模型。到「模型管理」核对哪些本机引擎可用，再按需[接入已有模型](./model-runtimes.md)。

## 更新已有的 MCP 连接

使用 Codex、Claude Code 或独立工作台的开发版用户，先保存草稿，记下原来的 `realvoice home` 和客户端配置中的 `REALVOICE_HOME`。运行 `realvoice status`，等任务结束。若原来通过 npm 全局安装，沿用原安装位置运行 `npm install -g --ignore-scripts dsh-realvoice@1.1.0`，用 `realvoice --version` 和 `realvoice home` 核对版本与目录。

旧服务仍在运行且空闲时执行 `realvoice restart`，再运行 `realvoice doctor`。按[接入客户端](#接入客户端)预览原有注册。若提示冲突，先比对 Node 路径、`mcp/cli.mjs` 路径及资料库，保留原配置，确认差异后再修正。重连客户端并[验证连接](#自检)。旧会话能查状态也可能无法写入。

## 共享范围

`realvoice home` 输出当前资料库目录，查询本身不创建目录。优先使用 `REALVOICE_HOME`，其次读取用户目录中的 `.realvoice/home.json`。默认位置为 Windows 的 `%LOCALAPPDATA%\RealVoice\mcp` 或其他系统的 `~/.realvoice/mcp`。首次接入已有资料库时可指定专用目录的绝对路径，例如 `realvoice setup codex --home "D:\Audio\RealVoice" --dry-run`。核对后去掉 `--dry-run`，成功接入会保存默认目录。这个选项不会迁移文件，已有客户端绑定其他目录时先解决冲突。DSH 的旧私有资料目录应保持独立。

同一系统用户下使用相同资料库的客户端可读取其中的素材、录音、转写、配音及工程并按工具权限操作。要隔离项目，请设置独立目录。DSH 会话和历史录音不会自动并入共享库。在「DSH 历史」或「会话与历史」点击导入即可复制所选旧录音、配音及当前会话附件的音频，旧记录的标题、文字和会话信息留在宿主。工具结果可由客户端发送给其会话模型。音频导入和模型处理在本机完成，请根据资料敏感性决定是否让 Agent 读取转写。不要将凭据、音频或模型文件打入包内。

## 试听引擎音色

在「音色库 → 引擎音色」展开引擎，点击可用音色的「试听」。首次加载时可以取消。切换音色、收起当前分组或离开音色库会停止试听。听完后再次点击可重播当前片段。

试听使用音色语言对应的固定短句，无法匹配语言时使用中文。选择自定义远程服务时，点击试听会将例句直接发送至该服务。试听不会写入合成历史或更改默认音色。点击「用于合成」才会把选择带入语音合成页。

## 迁入旧版 DSH 音色

DSH 朗读和各端配音共用 RealVoice 的本机音色库。在工作台[录入一次参考音色](./tts-engine.md#音色库与参考音色)，即可在兼容引擎下使用，按需对比试听。各端使用同一音色 ID 和所选引擎 ID。停用只影响所选朗读引擎，移除样本也会撤销依赖它的歌声版本。DSH 仍保存自己的音色选择和语速。

旧版 DSH 用户可以一次性迁移。正常启动不会读取旧音色。先退出旧版 DSH，核对 `realvoice home` 指向的资料库，再按以下步骤操作。

1. 运行 `realvoice migrate-voices` 查看可迁入、未启用、冲突和校验失败的数量。此步只读。
2. 运行 `realvoice migrate-voices --apply` 将已启用且通过校验的参考音色迁入共享库。保留音色 ID、合成所需的短片段、提示文本和启用状态，整条录音和会话关联留在宿主。使用此库的所有客户端都可使用这些音色。

来源为 `DSH_HOME/audio-workbench/references`，默认位于 `~/.dsh/audio-workbench/references`。迁入后原件存入同级的 `reference-backups`，不再被加载。未启用、校验失败或与目标同 ID 但内容不同的记录留在原处。重复运行不会覆盖已有记录或恢复已停用、已删除的音色。

## 打开工作台

- 手动打开用 `realvoice studio`。可附加 `recordings`、`tts`、`studio`、`voices`、`singing`、`models` 或 `settings` 直达页面。
- Agent 调用 `realvoice_open_workbench`，选择 `page` 或提供 `recordingId`、`projectId` 之一。插件托管的 DSH 会话显示侧栏按钮，点击时才申请链接。支持内嵌浏览器的其他客户端把返回的 `url` 交给本机浏览器。不支持内嵌网页的终端可直接执行相应的 `realvoice studio` 命令。
- 服务首次使用或执行 `realvoice start` 时启动，在当前用户的后台运行。关闭 Agent 或工作台后仍保留进程。没有设置系统登录自启动。运行 `realvoice status` 查看运行状态、版本、任务状态和固定地址，状态查询不会唤起已停止的服务。无任务时可用 `realvoice stop` 停止，或用 `realvoice restart` 重启。后续业务请求可再次启动服务。
- 如果 DSH 侧栏只有顶部标签或一直提示连接，请核对插件和本机服务是否已同步到 1.1.0 或更高版本。保存工作、等任务结束后运行 `realvoice restart`，重开 DSH 并点击右上角的 ↻。也可以运行 `realvoice studio` 在浏览器中打开同一资料库。
- 工作台仅监听 `127.0.0.1`。首次优先使用 17863 端口，如已占用则分配另一个可用端口并保存。以后同一资料库使用同一地址。如果固定端口被占用，服务会提示冲突，其他音频功能仍可用。资料库的 `.workbench.json` 含私密配置，请勿分享。
- 首次授权可从会话打开工作台或运行 `realvoice studio`。`studio --print-url` 供本机集成使用，输出的一次性授权链接有效 90 秒，切勿写入聊天、日志或配置。授权成功后地址栏只留固定地址，可收藏。请仅在可信浏览器授权。
- 独立浏览器在本站存储续期凭据，嵌入页只在标签页会话中保留。会话空闲 30 分钟过期，浏览器可自动续期。续期凭据有效期为 30 天，续期成功后重新计算。清除站点数据或授权失效后请重新从客户端打开。
- 数据、模型与后台任务由同一资料库的本机服务持有。关闭单个会话或页面不会取消制作。服务中断时保持页面打开，恢复后会在原地址自动重连。不会自动重放上传、合成、校对等提交。若提交时中断，请先核对历史记录。升级时保存未提交的内容，待任务完成后运行 `realvoice restart`，重新连接旧版客户端。已连接的 0.31.0-dev.5 以及 0.32.0-dev.0 至 0.32.0-dev.5 可以重新打开工作台、查询状态、资料、模型和音色。执行写入或使用新工具前需刷新客户端连接。

## 工具

以下名称均带 `realvoice_` 前缀。时间使用整数毫秒。调用前通过 MCP 的 `tools/list` 读取当前参数定义。

| 工具 | 用途 |
| --- | --- |
| `status`、`models`、`voices` | 查版本、交换目录、依赖、模型和可用音色。安装、预热和释放在模型管理页操作。 |
| `model_retention` | 按用户要求设置指定托管模型的空闲策略。传 `model` 和 `idleMinutes`，0 表示首次加载后常驻，1 至 1440 为释放前的空闲分钟数。 |
| `open_workbench` | 打开共享网页、指定录音或歌曲工程。 |
| `library`、`import` | 分页列出 `assets`、`projects`、`jobs`、`recordings` 或 `syntheses`。传交换目录内的文件名导入素材，也可在库内复用录音、配音或原始素材。 |
| `transcribe`、`transcript` | 快速识别，或保存整段转写。分页读取、按稳定段落 ID 和版本号校对。 |
| `analyze` | 测电平与停顿，或针对录音查声音场景、说话人、原声问答和已有索引。 |
| `synthesize` | 合成单段文本或多角色台词，可后台执行。 |
| `align`、`separate`、`cover` | 估计伴奏偏移，分离人声、和声或指定歌手，去混响，制作试听或整曲。 |
| `task`、`export` | 查询或取消任务，将音频、字幕或分轨包写入交换目录。 |

### 复用登记模型

在「模型管理」登记本机 HTTP 服务后，`realvoice_models` 会返回带 `user-` 前缀的 ID。选择对应 `kind` 且 `mcp: true` 的登记项，转写传 `engine`，合成和查询音色传 `provider`。登记的 HTTP 识别服务用于整段转写，传 `save: true` 或已有的 `recordingId`。受支持的本机托管实例也可按 ID 调用。删除登记后下一次调用即失效，无需重启 Agent。工具不接收服务地址、启动命令或凭据。手工登记的命令桥仅供工作台使用。

### 从录音到字幕

1. 在页面导入，或调用 `status` 获取 `workspace`，仅把用户指定的文件复制到该目录。调用 `import` 传 `{"name":"sample.wav"}`。文件名应为普通文件，不支持路径、链接或 DSH 附件 ID。
2. 用 `assetId` 调用 `transcribe` 可快速识别最多 60 秒。要持续校对，传 `save: true`，或直接传已有的 `recordingId` 提交整段转写。省略引擎时使用 Zipformer，用 Qwen3-ASR 时传 `engine: "qwen3-asr"`。
3. 对整段转写调用 `task`，传 `kind: "transcribe"` 和录音 ID。取消时还要提供原任务的 `requestId`。完成后调用 `transcript` 读取段落和 `revision`。按需用 `action: "correct"`、`segmentId`、`expectedRevision` 和 `text` 校对。修订冲突时先重新读取，保留原文。
4. `open_workbench` 传 `recordingId` 可回听。用 `export` 传录音 ID 和 `format: "srt"`、`"txt"`、`"md"` 或 `"wav"`。已有文件不会被覆盖。

### 从台词到歌曲工程

- `synthesize` 默认使用 Piper。用 GPT-SoVITS V5 Turbo 时，查询音色和合成都传 `provider: "v5turbo"`，合成还要指定音色。传 `text` 或 `lines`，每行包含 `role`、`voiceId` 和 `text`。总计最多 1200 字。用 `background: true` 提交后台任务，传 `kind: "synthesis"` 和配音 ID 查询。
- `realvoice_voices` 按 `profileId` 关联 `speaking` 和 `singing`。合成使用朗读条目的 `id`。翻唱可把 `profileId` 传给 `voiceId`，优先使用歌唱样本，没有时复用朗读样本。也可传具体版本的 `id`。首次按档案制作时绑定样本与引擎，重试沿用工程保存的版本。
- 试听可选，可直接制作整曲。用 `separate` 提交分轨，用 `cover` 提交 `mode: "preview"` 或 `"full"`。新任务传 `sourceId` 和制作参数。续做已保存的工程传 `projectId` 和最新 `revision`，沿用已存设置。
- 用 `task` 传 `kind: "studio"` 和任务 ID 查询。用 `export` 传 `taskId` 导出分轨 ZIP，或传输出的 `assetId` 导出 WAV、混音 MP3。详见[歌曲翻唱](./studio.md)。

## 自检

1. `realvoice --version` 应显示目标版本。`realvoice doctor` 应报告 SQLite、FFmpeg 和 FFprobe 可用。模型按用途[另行配置](./model-runtimes.md)。
2. 在目标客户端重连或新开会话，发送下面这段话。返回的版本应与命令行一致，`workspace` 应是 `realvoice home` 下的 `workspace` 子目录。只查到注册信息、尚未调用工具时，报告「已注册，待重连验证」。

```text
请调用 realvoice_status 核对版本和交换目录，再用 realvoice_open_workbench 打开工作台。
如果有侧栏按钮就提示我点击。一次性链接只交给本机浏览器，不要贴到聊天里。
```
