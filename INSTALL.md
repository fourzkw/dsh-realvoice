# RealVoice 安装与升级指南

本指南供能在用户电脑上执行命令的 Agent 使用。请检测现有安装，选择对应步骤，实际完成配置和验证。目标为 npm 正式版 `dsh-realvoice@1.0.0`，命令名为 `realvoice`。无需克隆仓库或编译源码。

## 1. 识别目标和现有安装

- 优先使用用户指定的客户端或 DSH 配置。未指定时，先检查当前客户端。只有一份旧版 DSH 插件且用户要升级时，沿用原配置。全新安装默认只接入当前客户端。如果当前客户端和检测到的旧插件分属不同应用，无法判断目标时再询问。避免批量注册。
- 检查 `node --version`、`npm --version`、`ffmpeg -version` 和 `ffprobe -version`。需要 Node.js 22.13+。按需从可信来源补齐缺失的依赖。
- 用 `npm list -g dsh-realvoice --depth=0` 和命令所在路径检查全局包。已有 CLI 时运行 `realvoice --version`、`realvoice home`、`realvoice status`。按目标执行 `codex mcp get realvoice` 或 `claude mcp get realvoice`，记下原资料库、注册范围和启动路径。**没有全局命令也可能装过 DSH 插件。**
- 检查 DSH 时运行 `dsh --version`，从启动参数或已有配置确定实际 profile。查看 `DSH_HOME/profiles/配置名/package.json`，未设置 `DSH_HOME` 时从 `~/.dsh` 开始。检查 `dependencies` 中的 `dsh-realvoice` 和 `dsh-audio-workbench`、`dsh.profile.bundles` 中启用的名字，以及同目录 `node_modules/依赖名/package.json` 的实际包名和版本。

## 2. 安装或更新全局工具

升级前先备份要改动的配置和锁文件，保留用户的资料库、模型、音色、停用状态和其他 MCP 服务。等音频任务结束、草稿保存后再操作。涉及 DSH 插件时，先完全退出目标 DSH。如果当前 Agent 就在该实例中，给出填好实际参数的外部终端命令，说明退出后如何继续，不要强退。

缺少全局工具，或原来通过 npm 全局安装且版本较旧时，沿用正常的 npm 安装位置执行下面的命令。相同版本复用，更高版本不降级。遇到开发目录链接、同名的其他程序或资料库冲突，先保留配置并确认。

```sh
npm install -g --ignore-scripts dsh-realvoice@1.0.0
realvoice --version
realvoice home
```

## 3. 只处理选中的客户端

### 已有 DSH 插件

全局安装不会替换独立安装的 DSH 旧包。`realvoice setup dsh` 遇到旧版会提示冲突。已停用的插件保持停用。两个依赖同时存在或来源不明时先确认，不删除旧包，不重复添加插件。

只对已启用且版本较旧的插件，按下表选一行。结合依赖声明、锁文件和真实路径判断来源。pnpm 指向 `node_modules/.pnpm` 的内部链接也可能是普通包。所有命令中的 `web` 都要替换为实际配置名，Desktop 通常为 `desktop`。

| 原依赖和来源 | 操作 |
| --- | --- |
| `dsh-realvoice`，来自 npm 或 `.tgz` | `dsh plugin --profile web add --ignore-scripts dsh-realvoice@1.0.0` |
| `dsh-audio-workbench`，来自 npm 或 `.tgz` | `dsh plugin --profile web add --ignore-scripts dsh-audio-workbench@npm:dsh-realvoice@1.0.0`，保留旧依赖名 |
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

## 4. 验证并交付

1. 核对 `realvoice --version`、`realvoice home` 和 `realvoice status`。仅当旧服务仍在运行且空闲时执行 `realvoice restart`。运行 `realvoice doctor` 确认 SQLite、FFmpeg 和 FFprobe 可用。可选模型按需配置，未经用户同意不下载。
2. 重连目标客户端或新开会话，调用 `realvoice_status`。版本应与命令行一致，`workspace` 应为 `realvoice home` 下的 `workspace` 子目录。若当前会话尚未加载新工具，明确标注「已注册，待重连验证」。
3. 用 `realvoice_open_workbench` 打开工作台。DSH 显示侧栏按钮时提示用户点击，也可直接运行 `realvoice studio` 在本机打开。一次性授权链接只交给本机浏览器，不写入聊天或日志。
4. 简要报告实际版本、配置的客户端或 profile、资料库、验证结果和剩余步骤。只用浏览器时无需 MCP 验证。
