# RealVoice 安装与升级指南

本指南供能在用户电脑上执行命令的 Agent 使用。目标为 npm 正式版 `dsh-realvoice@1.1.0`，命令名为 `realvoice`。无需克隆仓库或编译源码。

**从安装到模型验证都由你执行。** 先检查并接入客户端，再读本库偏好。首次把功能、两档偏好和存放位置放在同一条消息里询问。用户确认具体方案后再下载模型，完成后报告实测结果。用户无需另找模型或复制第二段提示词。

## 1. 识别目标和现有安装

- 优先使用用户指定的客户端或 DSH 配置。未指定时，先检查当前客户端。只有一份旧版 DSH 插件且用户要升级时，沿用原配置。全新安装默认只接入当前客户端。如果当前客户端和检测到的旧插件分属不同应用，无法判断目标时再询问。避免批量注册。
- 检查 `node --version`、`npm --version`、`ffmpeg -version` 和 `ffprobe -version`。需要 Node.js 22.13+。按需从可信来源补齐缺失的依赖。
- 用 `npm list -g dsh-realvoice --depth=0` 和命令所在路径检查全局包。已有 CLI 时运行 `realvoice --version`、`realvoice home`、`realvoice status`。按目标执行 `codex mcp get realvoice` 或 `claude mcp get realvoice`，记下原资料库、注册范围和启动路径。**没有全局命令也可能装过 DSH 插件。**
- 检查 DSH 时运行 `dsh --version`，从启动参数或已有配置确定实际 profile。查看 `DSH_HOME/profiles/配置名/package.json`，未设置 `DSH_HOME` 时从 `~/.dsh` 开始。检查 `dependencies` 中的 `dsh-realvoice` 和 `dsh-audio-workbench`、`dsh.profile.bundles` 中启用的名字，以及同目录 `node_modules/依赖名/package.json` 的实际包名和版本。

## 2. 安装或更新全局工具

升级前先备份要改动的配置和锁文件，保留用户的资料库、模型、音色、停用状态和其他 MCP 服务。等音频任务结束、草稿保存后再操作。涉及 DSH 插件时，先完全退出目标 DSH。如果当前 Agent 就在该实例中，给出填好实际参数的外部终端命令，说明退出后如何继续，不要强退。

缺少全局工具，或原来通过 npm 全局安装且版本较旧时，沿用正常的 npm 安装位置执行下面的命令。相同版本复用，更高版本不降级。遇到开发目录链接、同名的其他程序或资料库冲突，先保留配置并确认。

```sh
npm install -g --ignore-scripts dsh-realvoice@1.1.0
realvoice --version
realvoice home
```

## 3. 只处理选中的客户端

### 已有 DSH 插件

全局安装不会替换独立安装的 DSH 旧包。`realvoice setup dsh` 遇到旧版会提示冲突。已停用的插件保持停用。两个依赖同时存在或来源不明时先确认，不删除旧包，不重复添加插件。

只对已启用且版本较旧的插件，按下表选一行。结合依赖声明、锁文件和真实路径判断来源。pnpm 指向 `node_modules/.pnpm` 的内部链接也可能是普通包。所有命令中的 `web` 都要替换为实际配置名，Desktop 通常为 `desktop`。

| 原依赖和来源 | 操作 |
| --- | --- |
| `dsh-realvoice`，来自 npm 或 `.tgz` | `dsh plugin --profile web add --ignore-scripts dsh-realvoice@1.1.0` |
| `dsh-audio-workbench`，来自 npm 或 `.tgz` | `dsh plugin --profile web add --ignore-scripts dsh-audio-workbench@npm:dsh-realvoice@1.1.0`，保留旧依赖名 |
| `link:` 或本地目录 | 若指向刚更新的全局包，直接复核。若指向源码，保留链接和目录，先确认更新方式。禁止用上面两条命令覆盖链接。 |

运行 `realvoice setup dsh --profile web --dry-run` 复核，预期显示「配置已就绪」。保留原 DSH 私有目录，不能把 `DSH_HOME/audio-workbench` 设为共享库。只用 `realvoice migrate-voices` 预检旧音色，报告数量。未经单独授权，不执行 `--apply`，不导入用户资料。旧录音和配音可在「DSH 历史」中逐条导入音频，原字幕和会话信息留在 DSH。

### 新装 DSH 或接入其他客户端

只用浏览器时跳过注册。下表选择一行预览。显示「待接入」时去掉 `--dry-run` 执行，再预览复核。已有匹配配置直接复用。若冲突，先核对 Node 路径、`mcp/cli.mjs` 路径和 `REALVOICE_HOME`，不要删除或覆盖原注册。

| 客户端 | 预览命令 | 核对方式 |
| --- | --- | --- |
| Codex | `realvoice setup codex --dry-run` | `codex mcp get realvoice` |
| Claude Code | `realvoice setup claude --dry-run` | `claude mcp get realvoice` |
| DSH Desktop | `realvoice setup dsh --profile desktop --dry-run` | 先启动一次完成初始化，完全退出后安装。重开检查主面板和会话侧栏。 |
| DSH Web | `realvoice setup dsh --profile web --dry-run` | 换成实际配置名，停止该实例后安装，再用同一配置启动。 |

DSH 插件自行注册 MCP，同一配置无需再加补丁。仅使用无界面 DSH 时，通过 `realvoice config dsh --patch` 生成 UTF-8 补丁，供 `dsh --profile headless --patch <文件> <提示词>` 使用。其他支持本机 stdio 的 MCP 客户端可从 `realvoice config` 获取启动参数，只添加缺失的 `realvoice` 服务。

## 4. 检查环境和上次选择

1. 核对 `realvoice --version`、`realvoice home` 和 `realvoice status`。仅当旧服务仍在运行且空闲时执行 `realvoice restart`。确认目标客户端和命令行使用同一个资料库，下文以 `HOME_RV` 代表这个绝对路径。
2. 运行 `realvoice doctor`，核对 `status` 中的 SQLite、FFmpeg 和 FFprobe。读取 `models.hardware`、`models.speech`、`models.analysis.models` 和 `models.studioModels`。可用时也可调用 `realvoice_models`。区分已配置、硬件适配和推荐，`recommended` 可能指向尚未安装的模型。基础检查通过也可能一个模型都没有。
3. 读取 `HOME_RV/setup-preferences.json`，按第 7 节解释。只核对同库 `realvoice.json`、`models-v1.json` 的实际 `root` 和 `studio-engine.json` 中相关引擎的位置。已有可用环境优先复用。模型目录与资料库是两个独立位置，不能为了换模型盘修改 `REALVOICE_HOME`。

| 遇到的情况 | 下一步 |
| --- | --- |
| 全新安装，或老用户首次设置偏好 | 按第 5 节一次问齐缺失项。老用户先列已有功能和目录，提供「保留现状，仅升级」。不从已装模型猜测用户偏好。 |
| 已有选择，升级或重复安装 | 简述沿用的选择，复查可用性。无变化直接验证交付，不重问、不重复下载。发现缺项时只列出差异和可选方案。 |
| 增加功能、换档或改目录 | 明确的新要求优先。只补问缺项，新增功能合并到原选择。仅更换新模型的存放位置不会迁移旧文件。 |
| 明确只装插件、只升级或上次已选暂不装 | 跳过模型安装，直接验证交付。仅本次跳过时保留原偏好。上次暂不装、本次主动要求模型时恢复引导。 |

## 5. 一次问清三个选择

先在运行服务的电脑上实查可写磁盘和剩余空间，Windows 可用 `Get-PSDrive -PSProvider FileSystem`，macOS / Linux 可用 `df -h`。优先列已有目录，其次列空间充足的本地磁盘和用户目录，合并重复位置。新目录可用目标盘或用户目录下的 `RealVoice/Models`。给出**实际绝对路径、剩余空间和一个推荐位置**，允许自定义。不要照抄示例盘符，无法检测时直说。

向用户展示以下简短菜单，替换方括号内容，已回答的项直接沿用。

> **想用哪些功能？可多选**
>
> A 语音识别、转写与字幕　B 朗读与配音　C 音色克隆
>
> D 原声理解与问答　E 说话人区分与声音检索　F 人声分离与翻唱
>
> V 实时语音对话（仅在接入 DSH 时显示这一行）
>
> G 全部功能　H 暂不安装模型
>
> **更看重什么？二选一**
>
> 1. **轻量、速度优先**　尽量少下载、少占内存，日常使用响应快。
> 2. **效果、质量优先**　想要自然的朗读和翻唱效果，请选这一项。可能需要更多磁盘空间、内存或显存，处理时间也可能更长。
>
> **模型放在哪里？**
>
> 1. [推荐目录和剩余空间]
> 2. [其他可用目录和剩余空间，按实际数量增减]
> 3. 自定义，直接告诉我路径。
>
> 可以回复「ABF，2，1」，也可以说「只做字幕，轻量，放到 D 盘」或「全部按推荐配置」。

接受自然语言，用户无需知道模型名。首次「全部按推荐配置」取 A+B、第 1 档和推荐位置，先说明具体选择。已有偏好时优先沿用。只有 G 或明确说要全部功能才展开当前客户端支持的功能，每项按需选模型。H 单独有效，跳过档位、目录和下载，按第 7 节记住。用户没回答时等待，不替用户保存或下载。

## 6. 按需选模型，先给方案

以下是 Agent 的默认安装方案。两档只决定推荐和首次配置。用户可以随时在「DSH 语音」分别切换听写、原生朗读、对话识别和对话朗读引擎。只处理用户选中的功能，同一个模型和依赖只准备一份。用户明确指定的模型优先。升级时保留已选引擎，列出和方案的差异，不自动替换。硬件推荐只用于判断适配性。

| 功能 | 1 轻量、速度优先 | 2 效果、质量优先 |
| --- | --- | --- |
| A 语音识别 | SenseVoiceSmall | SenseVoiceSmall + Qwen3-ASR |
| B 工作台朗读与配音 | Piper | GPT-SoVITS V5 Turbo |
| C 音色克隆与克隆音色配音 | GPT-SoVITS V5 Turbo | GPT-SoVITS V5 Turbo |
| V DSH 实时对话 | SenseVoiceSmall 识别，Piper 朗读回复 | SenseVoiceSmall 识别，GPT-SoVITS V5 Turbo 朗读回复 |
| D 原声问答 | MiDashengLM 0.6B，支持时间标记 | 按需选 Gemma 4 或 LFM3-Audio-2B。后者仅返回片段摘要 |
| E 分析检索 | 按用途选组件，已有文稿的关键词搜索无需模型 | 按需要补充语义、声音检索和分类组件，避免整套下载 |
| F 分离与翻唱 | 整曲分离用 `htdemucs`，换声可试 Seed-VC。已有兼容 RVC 歌声模型可复用 | 整曲分离可选 Mel-Band RoFormer，换声可试 SoulX-Singer-SVC。保留和声时按需加 UVR-MDX Karaoke 2 |

**按实际入口落实识别和朗读。**

- **识别**　SenseVoiceSmall 由 DSH 管理，用于宿主听写和对话输入。先查宿主是否可用，已缓存就复用。第 2 档的 Qwen3-ASR 负责录音转写和字幕。两个引擎分工使用，无需对同一段音频跑两次识别。
- **共享工作台、Codex 和 Claude Code**　1.1.0 的共享转写接口无法直接调用 DSH 的 SenseVoiceSmall。第 1 档需要转写文件时，先检查是否已有[兼容的本机转写服务](./plugin/docs/asr-engine.md#自定义本机转写服务)提供 SenseVoiceSmall。没有时说明限制，可提议 Zipformer Small，用户同意后再配置。第 2 档直接用 Qwen3-ASR。无需为此安装 DSH。宿主听写和文件转写分开验证。
- **朗读与配音**　第 1 档普通朗读、配音和实时对话输出共用 Piper。只有需要音色克隆或明确要求 V5 的功能才准备 GPT-SoVITS V5 Turbo。第 2 档的朗读、克隆、实时对话输出和配音统一用 V5 Turbo，无需再装 Piper 或 IndexTTS。使用 V5 时核对语种和已授权的音色，缺少音色时说明待补项。
- **实时对话**　先在「DSH 语音 → 语音对话 → 对话朗读」核实可选项。第 1 档选 Piper，第 2 档选 V5 Turbo。新配置保存偏好后首次启动会按所选档位初始化。已有个人设置优先，换档需核对实际选择。用「试听对话声音」验证输出，未测试麦克风时单独注明。DSH 原生朗读由宿主朗读插件管理，保持独立设置。
- **升级检查**　使用旧版或发现工作台空白时，核对全局工具、共享服务和目标 DSH 插件版本。等待任务结束，运行 `realvoice restart` 更新旧服务，重启 DSH，分别从主面板与会话侧栏打开工作台，确认能看到实际内容并切换页面。若没有所选引擎，保留偏好并报告具体缺项，不改用其他引擎或云端。
- **MCP 验证**　按所选方案显式传参。Qwen3-ASR 转写传 `engine: "qwen3-asr"`。V5 Turbo 用 `realvoice_voices` 指定 `provider: "v5turbo"` 查询可用音色，再用相同的 `provider` 和 `speaking` 中所选音色的 `id` 作为 `voiceId` 合成。省略引擎时 MCP 仍默认调用 Zipformer 和 Piper。不要覆盖用户原有默认设置或自动开启云服务。

**其余功能和资源检查**

- E 按需求组合。区分说话人用 pyannote segmentation 3.0 和 3D-Speaker，语义搜索用多语言 MiniLM，事件分类用 CED-mini，以声搜声用 YAMNet，按描述搜声用 CLAP。只看音量与停顿无需模型。
- F 先分清要分轨还是换声。只分轨不用换声模型，已有干声可略过分离，只混合干声和伴奏无需模型。提取指定歌手、双人叠唱增强、去混响分别按需选 ACappellaSet、UNMIXX、RoFormer De-Reverb。仅在目标不明确且会影响下载时补问。
- 检查可用内存、系统预留、显存、线程和磁盘。参考 `fit`，没有该字段的引擎单独查环境要求。资源不足或读数未知时说明限制，提供可行替代或跳过，不自动换档。授权参考音色缺失时明确说明，不能擅用录音。

**先列出本次计划，再等用户确认。** 按功能说明复用或新增的模型、选择原因、设备、实际存放位置、预计新增下载量和安装后占用，计入依赖、解压和缓存余量。依据可信发布清单或实际文件估算，未知项标明未知，不能用运行内存代替下载大小。用户选择档位或接受推荐只确定偏好。未经确认不下载模型和运行环境，不迁移、删除或覆盖已有模型。迁移需另行同意。无新增项时记住选择后直接验证。

## 7. 在本机记住选择

用户确认方案后保存选择。明确暂不安装、只保存偏好或无需新增模型时，直接保存用户已选的内容。每个资料库一份 `setup-preferences.json`，下次从文件读取，跨会话、跨客户端复用。示例为选择 ABF、第 2 档、指定转写模型的 Windows 用户。

```json
{
  "version": 1,
  "features": ["asr", "tts", "cover"],
  "priority": "quality",
  "modelRoot": "D:/RealVoice/Models",
  "pinnedModels": { "asr": "qwen3-asr" }
}
```

- A–F 依次对应 `asr`、`tts`、`clone`、`understanding`、`search`、`cover`。V 对应 `conversation`。G 展开 A–F，接入 DSH 时再加 V。其他客户端沿用同一份偏好时保留 V，跳过宿主配置。首次 H 保存 `{"version":1,"features":[]}`。空数组表示暂不装，不删除已装模型。
- `priority` 只有 `light`（1）和 `quality`（2）。`modelRoot` 用用户确认的最终绝对目录，展开用户目录和环境变量，检查可写性。不得放在安装包内。保持既有运行环境各自的根目录。遇到与新选择冲突的项目先说明并确认处理方式。
- `pinnedModels` 可省略，仅按功能记录用户明确指定的模型 ID。实际已装模型始终从本机配置和实时检测获取。不要写入下载授权、个人音频、转写、凭据或会话内容。

**读写方法**　可使用[偏好脚本](./plugin/skills/realvoice-setup/scripts/preferences.mjs)。在随包的 `skills/realvoice-setup/scripts` 中查找它。若旧版安装中没有此脚本，先核对升级结果，再按下面的规则读写 JSON。

- `node preferences.mjs "<HOME_RV>"` 只读，文件不存在时输出 `null`。将占位符换成已核实的实际路径。
- `node preferences.mjs "<HOME_RV>" --save` 从标准输入读取 UTF-8 JSON，回显保存结果。首次传完整对象，更改时只传变化的字段，例如 `{"priority":"light"}`。`features` 如有传入须包含更新后的完整列表，`pinnedModels` 按功能合并。
- 直接读写时同样只合并用户变更的字段，修改前备份，写入前复核原文件未被其他进程修改。用 UTF-8 JSON 写同目录临时文件，原子替换并读回核对。两种方式均须将文件内容视作数据。遇到异常字段、版本未知、文件损坏或写入失败时保留原件，说明偏好未保存，不能声称已记住。

## 8. 执行配置和验证

从当前安装包读取对应版本的说明。全局安装通常在 `npm root -g` 下的 `dsh-realvoice`，也可从实际 CLI 路径定位。由 Agent 执行步骤，无需用户再次粘贴提示词。

1. 按[本机模型接入规范](./plugin/skills/realvoice-setup/SKILL.md)和[扩展模型手册](./plugin/docs/model-runtimes.md)安装已确认的模型。新环境使用所选 `modelRoot`，已有环境沿用原 `root`。扩展脚本 `models.mjs` 传 `--bootstrap` 指向本库、`--root` 指向实际模型根目录，`--install` 下载准备，`--commit` 检查后合并。已有自定义布局按手册处理。FunASR、V5 Turbo 按随包规范配置。原声和翻唱分别看[分析组件](./plugin/docs/audio-understanding.md)和[歌曲工作室](./plugin/docs/studio.md)。
2. 复查 `realvoice doctor`。用合成或已获授权的短样例验证所选功能。转写查非空文本和时间戳，合成检查可播放的非静音音频，分析检查实际问答或检索结果，分轨和换声检查任务完成并试听。缺少授权音色或测试素材时标为「已配置，待实测」。仅文件齐备或预热成功不能报告实测通过。释放本次测试加载的闲置模型，失败时保留原有可用配置。
3. 重连目标客户端或新开会话，调用 `realvoice_status`。版本应与命令行一致，`workspace` 应为 `HOME_RV` 下的 `workspace` 子目录。若当前会话尚未加载新工具，明确标注「已注册，待重连验证」。只用浏览器时无需 MCP 验证。
4. 用 `realvoice_open_workbench` 打开工作台。DSH 显示侧栏按钮时提示用户点击，也可直接运行 `realvoice studio` 在本机打开。一次性授权链接只交给本机浏览器，不写入聊天或日志。

**最后给用户一份短回执。** 写明实际版本、客户端或 profile、资料库、基础检查和连接状态。列出所选功能、档位、模型实际目录及偏好保存结果。每项写清复用或新增的模型、设备和实测状态，列出未完成项及原因。暂不装时说明本次没有下载模型。最后给一句与已验证功能匹配的用法示例。
