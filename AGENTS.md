# AGENTS.md

## 项目背景

RealVoice 是本机音频工作台。DSH、Codex 和 Claude Code 通过同一组 MCP 工具调用，共用 Web 工作台、资料库和模型。DSH 插件负责宿主语音、会话附件和面板集成。整体设计见 [REALVOICE-ARCHITECTURE.md](./REALVOICE-ARCHITECTURE.md)，创作流程见 [VOICE-STUDIO-DESIGN.md](./VOICE-STUDIO-DESIGN.md)。

- [DESIGN.md](./DESIGN.md) 记录范围、实施顺序、数据约定和验收标准。
- [audio-workbench.html](./audio-workbench.html) 是交互原型，包含样例会话和嵌入音频。读取时优先按行段查看，避开整行 Base64 数据。

## 项目结构

当前版本从 `plugin/` 打包，npm 兼容名为 `dsh-realvoice`。运行 `realvoice home` 查看共享资料目录，旧版 DSH 数据不自动迁移。下列入口共用同一份发行包，浏览器代码无需编译。

| 目录 | 当前入口 |
| --- | --- |
| `mcp/` | `cli.mjs` 命令、`setup.js` 客户端注册、`server.js` 协议、`catalog.js` 参数、`runtime.js` 按需启动本机服务、`tools.js` 工具分发 |
| `host/` | `core.js` 共享业务、`routes.js` 工作台接口、`transcription.js` 转写、`tts.js` 合成、`studio-*.js` 歌曲工程与音色 |
| `web/` 与 `client/` | `web/server.js` 本机网页和媒体访问、`web/app.js` 加载工作台、`client/client.workbench.js` 页面入口 |
| `dsh/` 与 `client/` | `host/index.js` 导出 `dsh/host.js` 的宿主适配器，`dsh/services.js` 连接原生语音，`client/index.js` 与 `client/client.harness.js` 嵌入网页 |
| `tools/studio/` | 本机分离、去混响和换声桥接 |

### 旧版 DSH 结构对照

下表用于定位兼容数据、原有测试和历史实现。旧会话工具、训练桥与独立 RVC 服务不随当前包分发。

```text
plugin/
  package.json           DSH 包清单和入口映射
  cordis.patch.yml       Cordis 插件和转写服务配置
  client/
    index.js             浏览器模块、右侧栏界面和录音交互
  host/
    index.js             Host 入口、路由注册和任务调度
    storage.js           数据目录、录音元数据、音色库和迁移
    speech.js            WAV、波形峰值和转写分段
    export-formats.js    Markdown、TXT 和 SRT 格式化
    tts-engine.js        本地合成引擎适配（command / http）
    tts.js               合成任务、历史和音色列表
    rvc-engine.js        RVC 配置、模型目录、Python 探测和桥进程
    rvc.js               RVC 素材、任务、混音和歌声音色版本
    asr-engine.js        外部转写引擎适配（FunASR command / http）
    tools.js             会话工具注册（录音、转写、合成、任务、校对与导出）
    attachment-audio.js  会话附件读取与 Host 侧标准 WAV 转换
    tool-def.js          defineTool 加载与本地兜底
  tools/asr/
    funasr_core.py       模型加载、推理和句级时间戳
    funasr_cli.py        单次转写的命令行桥
    asr_server.py        常驻 HTTP 桥（健康检查、预热、流式转写）
  tools/rvc/
    rvc_bridge.py        分离、去混响、翻唱和训练桥
  locale/                插件的中英文资源
  docs/                  随安装包分发的中英文说明和 tts-engine.md、asr-engine.md、rvc-engine.md
  icon.svg
```

从 `plugin/` 打包。`package.json` 的 `.`、`./client` 和 `./speech` 是包入口，移动实现文件时同步更新映射。浏览器入口通过 DSH 的 ModuleLoader 注册，当前可直接打包，无需编译。项目根目录的 `.audio-workbench/` 是运行数据目录。

## Git 协作

- 遵循[贡献指南](./CONTRIBUTING.md)。日常改动从最新 `develop` 新建短期分支，Codex 使用 `codex/<类型>-<主题>`，例如 `codex/fix-audio-seek`。PR 的目标选 `develop`。
- 发布用 `develop → main`。线上紧急修复从 `main` 创建 `codex/hotfix-<主题>`，合入 `main` 后通过 `main → develop` 同步。长期分支之间保留合并提交。
- 不直接向 `main` 或 `develop` 推送日常改动，不强推或删除长期分支。`gh-pages` 独立维护演示站。

## 开发路径

1. 用 `dsh --version` 确认目标环境。首轮设计基线为 Windows x64、DSH Desktop `0.2.2-rc.5`。上游文档如与目标版本有差异，以实测版本提供的公开接口为准。
2. 入口或打包配置变动后，从独立测试 profile 安装 `plugin/` 的打包产物，验证 Host、侧栏和停用。兼容范围以实测结果为准。
3. 按设计的里程碑推进。优先贯通侧栏导入、回听、校对和导出。会话附件读取使用目标版本提供的可用接口与来源校验。
4. 保留原型作为交互对照。使用宿主提供的布局、主题和插槽，避免修改 Harness 核心、全局覆盖样式或依赖宿主 DOM 结构。

## 实现约定

- 用 Host 管理音频、持久化、任务和模型调用。Client 通过目标版本支持的接口读取状态、执行操作和呈现 UI。
- 每次录音读写都由 Host 校验调用会话并解析生效录音库。固定目录供所有工作区共用，跟随工作区时使用该工作区的库。附件读取校验来源会话，用内部键定位媒体，避免向 Client 暴露原始文件路径。
- 时间内部统一使用整数毫秒。校对和定位使用稳定段落 ID 和转写版本。校对保留原始文本，重转写保留旧版本。
- 转写和导入需要处理失败、取消和重试。Host 写入按录音串行，检查修订号，避免旧任务覆盖新记录。重启后读取已提交状态。
- 默认本地处理音频。会话工具与面板共用转写、合成和录音存储。Host 从工具执行上下文确定会话，音频附件只允许使用当前会话里已有的 ID。标准 WAV 直接导入，其他可解码格式使用本机 FFmpeg。旧总结和便签数据随升级保留在磁盘。
- 文本合成通过 `host/tts-engine.js` 的可插拔适配层调用本机引擎。引擎配置由用户放在 bootstrap 根的 `tts-engine.json`，不要把模型权重、解释器路径或凭证写进 bundle 或日志。合成历史按会话存放在 `tts/`，音色库存放在用户级 `voices.json`，切换录音目录不移动音色。
- 转写默认走宿主 speech-to-text 服务与内置 SenseVoice；更高精度引擎通过 `host/asr-engine.js` 调用 `plugin/tools/asr/` 的 FunASR 桥，配置由用户在面板「设置 → 转写引擎」直接填写（也可手写 bootstrap 根的 `asr-engine.json`，command 或 http）。未配置或不可用时要在界面说明原因并保留内置引擎可用，不做静默降级；桥脚本和模型权重同样不写进日志。
- RVC 训练版本只声明 `singing-vc` 能力，不污染文本合成；训练完成先写候选版本，不自动覆盖当前启用版本。涉及训练、样本集或版本切换规则时先更新 `VOICE-STUDIO-DESIGN.md`。
- 测试素材使用样例、可公开或已获授权的录音。代码库和日志不要包含用户音频、完整转写、模型缓存或凭证。

## 验证与交付

- 修改实现后运行项目已有的构建、类型检查和相关测试。`plugin/test/` 使用 `node --test test/*.test.mjs`，其中 command 引擎用假桥接进程、HTTP 引擎用本地测试服务器，不需要真实模型或显卡。使用打包产物在独立测试 profile 验证新增入口，记录实际 DSH 版本。纯文档改动检查内容和本地相对链接即可。
- 做端到端验证时至少走一次导入、转写、时间戳回听、校对和导出。根据改动覆盖重启恢复、会话隔离、任务失败和历史数据保留。
- 改变文档中的首版范围、数据格式或集成方案时同步更新 [DESIGN.md](./DESIGN.md)。交付说明列出实际验证结果和仍待确认的兼容项。
