---
name: realvoice-setup
description: 为 DeepSeek Harness 的 RealVoice 插件配置或修复指定本机模型并验证接入。适用于 Paraformer、Fun-ASR-Nano、GPT-SoVITS V5 Turbo、Zipformer、Qwen3-ASR、Piper、IndexTTS 2.5、MiDashengLM 和 LFM3-Audio-2B，不处理其他应用的 Python 环境或模型训练。
---

# RealVoice 本机模型接入

使用与当前插件一起分发的这份规范。相对路径从本文件所在目录解析。先核对 [插件版本](../../package.json) 和提示词中的版本。若版本不同，找到当前启用的插件目录和对应规范再继续。操作目标是 DSH Host 所在的电脑。

若目标 ID 为 `zipformer`、`qwen3-asr`、`piper`、`indextts`、`midasheng` 或 `lfm3`，使用[扩展模型手册](../../docs/model-runtimes.md)和 [models.mjs](./scripts/models.mjs)，只准备指定模型。完成手册中的预热、实际推理和释放验证后汇报结果。以下步骤适用于另外三款引擎。

## 确定配置位置

提示词给出的 `realvoice.json` 的父目录是检查脚本的 `BOOTSTRAP`。将 `%USERPROFILE%` 或 `$HOME` 展开为运行 DSH 的用户目录。不要使用录音库或当前工作区代替它。

1. Host 先读 `BOOTSTRAP/realvoice.json`，文件不存在才会读用户主目录下的 `.realvoice/runtime.json`。两份不会自动合并。读取实际生效的文件。已有用户级配置时，为当前 DSH 建立覆盖文件前完整保留生效字段。不要回显凭证或参考音频原文。
2. 版本字段为数字 `1`，`root` 是独立于插件目录的绝对路径。所有子路径都相对于它，不能越界。优先沿用有效根目录。全新配置可在提示词的模型目录或用户可写位置建立 `RealVoice`。更换根目录时先核对其他字段能否继续解析。
3. 只配置指定 ID。保留 `models-v1.json` 或生效的 `models` 中已有的 `user-` 登记项。只有服务登记时可以没有根目录，安装首个托管模型时再补上。系统内存预留默认按容量自动计算，尊重用户的显式设置。先检查已有运行环境和可用磁盘。缺少 Python 时可准备用户级独立 Python。已验证 Windows x64、Python 3.10.11、torch 和 torchaudio 2.11.0 同一构建、NumPy 1.26.4、transformers 4.57.6。使用官方来源，核对可获得的校验值。V5 与 FunASR 分开环境，两个 ASR 模型可共用解释器。Host 以 `-I` 启动，依赖必须能从该解释器直接导入。用实际张量运算检查 GPU，失败时可用 CPU 并向用户说明。
4. 按目标打开下方对应说明。修改前备份有效配置，用 UTF-8 JSON 原子替换。保留其他引擎、音色和用户偏好。保持模型在本机运行，无需监听网络端口或改变 DSH 云端授权。

## 按模型操作

- `paraformer` 和 `nano` 只合并 `asr` 下的目标 ID，见 [FunASR 文件布局与验证](references/funasr.md)。
- `v5turbo` 只合并 `tts`，见 [V5 Turbo 源码、音色与验证](references/v5turbo.md)。

## 验收

用 Node 22 或其他兼容运行时执行本目录下的 [检查脚本](scripts/check.mjs)。脚本使用同一包的 Host 适配器。缺少 Node 时可使用临时便携版。执行前先确认配置指向可信的本机解释器和模型。只用合成样例或已获授权的测试素材。

成功时输出一行 JSON，包含 `ok`、`engine`、`device` 和检测结果。非零退出时检查报告的阶段、文件布局和依赖。无法修复时恢复本次变更前的配置，保留原有数据并说明阻塞项。不要通过更换引擎、跳过检查或自行声明用户授权来通过验证。

在「模型管理」重新检测。必要时先释放旧进程再预热。检查本次模型在相应功能中可选，告知用户实际设备和使用入口。明确区分已通过的检查及未能验证的界面操作。
