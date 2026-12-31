---
name: realvoice-setup
description: 为 RealVoice 的共享工作台安装、检查或修复指定本机语音模型。适用于 DSH、Codex、Claude Code 中的模型配置请求和工作台生成的接入说明。
---

# RealVoice 本机模型接入

仅配置请求中的模型。在运行 RealVoice 的电脑上核对 [包版本](../../package.json) 和工作台给出的版本。所有相对路径从本技能目录解析。

## 确定资料库

运行 `realvoice home` 或 `node ../../mcp/cli.mjs home`，得到共享资料库的绝对路径。下文用 `BOOTSTRAP` 表示这个目录。若工作台列出的配置文件不在其中，优先核对当前客户端的 `REALVOICE_HOME`。将路径里的 `%USERPROFILE%` 或 `$HOME` 展开为运行服务的用户目录。检查脚本默认使用当前库，也可显式传入工作台指定的目录。

- 识别和合成基础配置在 `BOOTSTRAP/realvoice.json`。默认只读本库配置。用户选定的 V5 预置可通过 `userTts.file` 指定用户级 `.realvoice/runtime.json` 的绝对路径，通过 `userTts.voices` 列出选定的音色 ID。只在本库未定义 `tts` 且两边 `root` 相同时读取。保留现有选择和停用状态。DSH 和其他客户端共用本库的参考音色。升级时可用 `realvoice migrate-voices` 只读预检。仅在用户同意将旧版已启用的音色共享给本库所有客户端后使用 `--apply`。不要手动复制会话录音或提示文本。
- 扩展模型使用 `BOOTSTRAP/models-v1.json`，兼容同一库的 `realvoice.json` 中已有的 `models`。保留 `user-` 自定义服务。部署前核对磁盘和设备。配置使用 UTF-8 JSON，`version` 为数字 `1`。沿用有效的绝对 `root`，以它为基准填写模型相对路径。首次安装时选用包目录外的可写位置。修改前备份，写入时检查并发变更并原子替换。
- 仅使用可信的解释器、安装文件和模型来源。独立 Python 环境需支持 `-I` 导入。FunASR 两个模型可共用环境，V5 单独安装。尊重既有内存预留及设备选择。不要在报告里输出凭据或完整转写。

## 按模型选择流程

- `zipformer`、`qwen3-asr`、`piper`、`indextts`、`midasheng`、`lfm3` 按[扩展模型手册](../../docs/model-runtimes.md)运行 [models.mjs](scripts/models.mjs)。验证文件和运行时后再用 `--commit` 登记。
- `paraformer`、`nano` 按 [FunASR 文件布局](references/funasr.md)仅更新 `asr` 下的指定 ID。
- `v5turbo` 按 [V5 Turbo 源码与音色要求](references/v5turbo.md)检查 `tts`。使用已获许可的参考音色，保留现有音色和启用状态。

## 验证

FunASR 和 V5 运行 [check.mjs](scripts/check.mjs) 做一次推理。扩展模型按对应手册验证预热、推理和释放。测试使用合成样例或已获授权的素材。`realvoice doctor` 可检查注册状态，`realvoice studio models` 可打开模型管理。报告实际引擎、设备、测试结果和未验证项。若安装未完成，保留原有可用配置并说明原因。
