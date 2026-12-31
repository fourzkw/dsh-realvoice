# RealVoice 本机运行环境

[扩展模型安装与核验](./model-runtimes.md)覆盖 Zipformer、Qwen3-ASR、Piper、IndexTTS 2.5、MiDashengLM 和 LFM3-Audio-2B。六个模型共用下方的预热、释放及任务恢复入口。

## 预热与恢复

工作台和 MCP 复用同一个本机服务。在「模型管理」中对支持的引擎执行预热、释放或重新检测。关闭单个页面不会结束制作。关闭客户端后共享服务仍在后台运行。[服务管理与工作台重连](./mcp.md#打开工作台)不依赖模型常驻。

面板中，失败的本机转写可按「重试转写」沿用引擎和语言。失败或中断的本机合成可在历史里点「重试合成」，沿用原文、角色、模型和音色版本，另存新任务。已移除的引擎需要重新选择。使用云端服务会将音频或文字发往已配置的服务。

## 按模型设置空闲释放

在「模型管理」找到对应的本机模型，选择「空闲释放」。默认 10 分钟，可选择 1 至 1440 分钟或「加载后常驻」。首次使用或明确预热才加载模型。常驻可避免两次使用之间的冷启动，但会持续占用内存或显存。手动释放、替换实例或停止核心服务仍会卸载模型。

计时从最后一次使用结束开始。新的推理请求会中止计时。修改策略会按已经空闲的时长重新计算。浏览工作台、查看状态和页面心跳不算模型使用。每个资料库单独保存 `model-retention.json`，DSH 朗读和通过工作台或 MCP 发起的任务共用该设置。

适用于 V5 Turbo、托管的 FunASR、已登记的托管模型、Gemma 及其他可复用的本机推理进程。系统语音、DSH 自有服务和外部 HTTP 引擎由各自宿主管理。翻唱、分离等一次性任务完成后退出。使用 `realvoice_models` 核对支持此设置的模型。需要修改时，向 `realvoice_model_retention` 传入模型 ID 和空闲分钟数，例如 `{"model":"v5turbo","idleMinutes":0}`。

## 内存保护与手动释放

在「模型管理 → 本机模型与内存」点击「查看内存与模型」，可以查看可用物理内存、系统提交余量、等待加载的任务数和模型状态。点击「释放闲置模型」会跳过加载中或正在推理的模型。再次使用时会重新加载，磁盘文件、录音和索引都保留。

Agent 通过 `realvoice_models` 查询本库可用的模型和余量。需要预热、重新检测或释放时，用 `realvoice_open_workbench` 的 `page: "models"` 打开同一管理页。

Linux 读取 `/proc/meminfo` 的 `MemAvailable` 作为可用物理内存。只有确认内核开启严格超额提交（`/proc/sys/vm/overcommit_memory` 为 `2`）且可读时，才同时取提交余量（`CommitLimit - Committed_AS`）；该文件不存在、不可读（例如 Android proot 返回 `EACCES`）或模式非严格时，只用 `MemAvailable`。Windows 取可用物理内存和系统提交余量中较小的值，提交余量等于系统提交上限减去已提交量；macOS 使用可用物理内存。`/proc/meminfo` 或其他主要读数仍无法读取时暂缓启动。

下表给出任务所需的最低余量。R 是系统预留 `memoryReserveMiB`。省略此项或填 `"auto"` 时，Host 取物理总内存与可读进程内存限额中的较小值，按八分之一预留，四舍五入到 256 MiB 的整数倍，最少 768 MiB，最多 4096 MiB。总量未知或显式配置无效时按 4096 MiB 保护。

| 本机操作 | 最低余量 |
| --- | --- |
| 已加载模型的新推理 | R + 256 MiB |
| Zipformer | R + 384 MiB |
| Piper、声音事件分类和声音特征 | R + 512 MiB |
| CLAP、语义检索、说话人分析 | R + 768 MiB |
| SenseVoice 启动 | R + 1024 MiB |
| 常规扫描、MiDashengLM | R + 1536 MiB |
| Qwen3-ASR 0.6B、1.7B | R + 2560 MiB、R + 4608 MiB |
| LFM3-Audio-2B | R + 3072 MiB |
| Gemma E2B、V5 Turbo、托管 FunASR、本地命令引擎和分轨启动 | R + 4096 MiB |
| Gemma E4B QAT 启动 | R + 6144 MiB |
| IndexTTS 2.5 | R + 8192 MiB |

例如，8 GiB 内存电脑默认预留 1024 MiB。Zipformer、Piper 和 SenseVoice 分别需要 1408、1536 和 2048 MiB 可用内存。16 GiB 电脑默认预留 2048 MiB。模型列表与实际启动使用同一套估算，部分任务还会加上输入缓冲区的开销。

转写前按块扫描录音，每次读取一个语音段，内存预算无需再按整段 WAV 大小增加。[自定义本机转写服务](./asr-engine.md#自定义本机转写服务)由用户自行启动和管理内存，真声不会为它申请模型启动额度。

冷启动逐个放行。新排队的实时听写、语音对话和流式朗读优先，其次为转写，最后为后台分析。同级先到先运行。已开始的任务不会被新请求打断，命令行一次性引擎占用启动名额至返回。托管 Gemma、V5 Turbo 和 FunASR 选择 CPU 时再次检查系统余量；Windows 上 V5 Turbo 和托管 FunASR 的 CPU 启动检查按 R + 4 GiB 校验。

整段扫描开始前、每个窗口处理前以及运行期间每 3 秒检查一次。余量低于 R + 1536 MiB或读数失败时，正在运行的扫描暂停。未提交的窗口会在继续时重算，已提交的进度保留。待余量恢复后点击「继续扫描」，或由 AI 请求 `resume`。检查使用估算值，其他进程和模型的峰值分配仍可能使系统内存耗尽。

`memoryReserveMiB` 可在共享资料库的 `realvoice.json` 顶层设置，可填 512 至 65536 MiB 的整数。当前进程的有效环境变量 `REALVOICE_MEMORY_RESERVE_MIB` 优先于配置文件。它只改变系统内存的准入和扫描暂停阈值，不改变各模型的内存估算值，也不影响 `cudaReserveMiB` 的显存预留。调整后新的冷启动立即按新值判断；Windows 上 V5 Turbo 和托管 FunASR 的 CPU 工作进程在下次启动或预热时也会按新阈值重新检查，并在阈值变化后重建。较低的值会让更多任务通过准入，同时减少留给系统和其他进程的余量，需要自行确认稳定性。例如可用内存 4.2 GiB 的设备设置 `memoryReserveMiB: 1024` 后，SenseVoice（需 2 GiB）可以启动，Gemma E2B（需 5 GiB）仍会等待余量恢复。

## 显存与缓存

托管的 Paraformer、Fun-ASR-Nano 和 V5 Turbo 可将各自的 `device` 设为 `auto`。每次启动模型进程时选择设备。配置文件顶层的 `cudaReserveMiB` 为预留显存，范围 512 至 65536，自动模式默认 1024。扣除预留后，三者分别需要至少 3584、3072、2560 MiB 可用显存才尝试 CUDA。无法确认单卡余量或显存不足时使用 CPU。可在「模型管理」查看已加载设备，释放后再次预热可重新选择。固定 `cuda` 模式下，填写预留量可启用同样的 PyTorch 分配限制，显存不足时报告错误。

进程启动时按物理和 CUDA 可用量的较小值扣除预留和 128 MiB 的额外开销，限制 PyTorch 分配器。独立进程、驱动和其他库仍可能占用显存。Gemma 使用[单独的显存设置](./audio-understanding.md)。

本机模型进程的临时文件、PyTorch、CUDA、Hugging Face 和 ModelScope 缓存按各自运行根目录放在 `cache/`。外部 FunASR 桥使用「模型管理 → 语音识别 → 管理 FunASR 模型目录」下的 `modelscope/` 和 `huggingface/`。在 Windows 上可用目录联接保持原入口。迁移前应停止写入，校验文件后再切换。插件不会自行选择盘符或改写系统环境变量。

## 让 AI 配置指定模型

打开「模型管理」，点击 Paraformer、Fun-ASR-Nano 或 GPT-SoVITS V5 Turbo 旁的「复制配置提示词」。将文本交给可以访问当前 RealVoice 安装和资料库的 AI。提示词指向[与本包同步的接入规范](../skills/realvoice-setup/SKILL.md)和[本机检查脚本](../skills/realvoice-setup/scripts/check.mjs)。插件不会自动向 AI 发送任何内容。AI 无法读取本机文件时，需提供对应版本的规范及其引用文件。

沿用已有环境的根目录。新环境优先使用用户指定或在 `setup-preferences.json` 中保存的模型目录。两者都没有时，可参考「模型管理 → 语音识别 → 管理 FunASR 模型目录」中的自定义位置。两个 FunASR 模型可共用一个 Python 环境，各自的配置写入 `asr.paraformer` 和 `asr.nano`。详见[识别配置](../skills/realvoice-setup/references/funasr.md)。V5 使用独立的 Python 环境与 `tts` 配置。完成检测后回到模型管理点击「重新检测」。推理进程按需加载，支持预热和手动释放。

## 本机配置文件

运行 `realvoice home` 查看共享资料库。下文的引导目录均指这个位置。基础引擎、分析组件和资源配置使用库内的 `realvoice.json`。扩展服务使用 `models-v1.json`，歌声制作使用 `studio-engine.json`。共享服务不自动读取 DSH 私有配置，也不自动回退到用户的旧分析目录。

若已有用户级 V5 预置，可在共享库 `realvoice.json` 的 `userTts` 中指定预置配置文件和要共享的音色 ID。以下为 Windows 示例，请换成本机实际绝对路径和音色 ID。

```json
{
  "userTts": {
    "file": "C:/Users/your-account/.realvoice/runtime.json",
    "voices": ["speaker_a", "speaker_b"]
  }
}
```

两份文件的 `root` 必须相同。显式的本库 `tts` 值始终优先。所有连入本库的 Agent 都能使用所选的可用音色。即使启动服务的 Agent 使用临时主目录，也只读取这里指定的文件。新增的其他音色不自动共享。如在原文件中将某项设为 `authorized: false`，后续请求将无法使用该预置。空数组只引用引擎。删除 `userTts` 可停止引用。参考音色由 RealVoice 工作台统一管理，DSH 和其他客户端使用同一份列表。升级时可[迁入旧版 DSH 音色](./mcp.md#迁入旧版-dsh-音色)。

配置使用 UTF-8 JSON。`root` 填一个绝对目录，其他位置都相对于它，不能用绝对路径或越出该目录。下面是字段示意，尖括号要替换成自己的值。

```json
{
  "version": 1,
  "memoryReserveMiB": "auto",
  "root": "<本机运行环境根目录>",
  "tts": {
    "source": "src/GPT-SoVITS",
    "python": "<语音环境解释器的相对位置>",
    "device": "cuda",
    "playback": "semantic",
    "voices": []
  },
  "events": {
    "python": "<分类环境解释器的相对位置>",
    "directory": "sherpa-onnx-ced-mini-audio-tagging-2024-04-19"
  }
}
```

- 可以单独配置 `asr`、`tts` 或 `events`。仅配置一种不会启用另一种。语音引擎需要至少一种有效预置或音色库中可用的 V5 参考音色。`voices` 数组为空时可从面板添加参考音色。
- `memoryReserveMiB` 为系统内存预留，默认自动计算，也可填 512 至 65536 的整数。它和 `cudaReserveMiB` 的显存预留互不影响。环境变量 `REALVOICE_MEMORY_RESERVE_MIB` 对当前进程优先于配置文件。详见上文「内存保护与手动释放」。
- `device` 支持 `auto`、`cuda` 和 `cpu`。先检查所选设备能运行 PyTorch。测试环境为 Windows x64、Python 3.10.11、RTX 5070 Laptop、PyTorch 和 torchaudio 2.11.0+cu128、Transformers 4.57.6、NumPy 1.26.4、soundfile 0.13.1、librosa 0.10.2。其他组合需自行验证。
- `playback` 为 `semantic` 时，朗读按语义令牌分块合成，使用 V5 声学模型和声码器连续生成 PCM。省略时为 `sentence`，按标点分段播放。两种模式都使用 V5 Turbo。文件合成始终返回完整 WAV。预热或合成后，V5 Turbo 按该模型的空闲策略保留或卸载。旧配置中的 `idleSeconds` 已不生效。需要腾出内存或显存时，点击「释放模型」。
- 若分类依赖装在单独的 Python 包目录，`events.packages` 可填这个目录的相对位置。它和 `events.directory` 一样只能来自本地配置。

## 安装语音模型

1. 获取 [GPT-SoVITS 上游项目](https://github.com/bilibili/GPT-SoVITS)，本次验证的源码版本为 `6d51ffceafbf240145619af4c92408a6e54b7924`。`source` 指向同时包含 `GPT_SoVITS` 和 `tools` 的目录。按上游说明在独立环境准备推理依赖。该版本需要 `TTS_infer_pack/TTS.py`，语义流式播放还需要同目录的 `streaming.py`。
2. 参考[权重仓库](https://huggingface.co/lj1995/GPT-SoVITS/tree/main)和 [V5 模型文件](https://huggingface.co/lj1995/GPT-SoVITS/tree/main/gsv-v5-pretrained)。验证时使用仓库版本 `8f8857563c040d542de108a2c18b0425abd6c9c5`。将下表文件按相对布局放在源码的 `GPT_SoVITS/pretrained_models/`。下载后校对来源、长度和摘要。
3. 准备语言资源。中文使用上游 `GPT_SoVITS/text/G2PWModel/`，语种检测使用 `pretrained_models/fast_langdetect/lid.176.bin`。英文相关 NLTK 数据放在运行环境根目录 `nltk_data/`，测试使用 `cmudict`、`averaged_perceptron_tagger`、`averaged_perceptron_tagger_eng` 和 `punkt_tab`。使用其他语种前先检查对应资源。

| 目录 | 文件 |
| --- | --- |
| 权重根目录 | `s1v3.ckpt` |
| `gsv-v5-pretrained/` | `s2Gv5turbo.pth`、`vocoder.pth` |
| `chinese-hubert-base/` | `config.json`、`preprocessor_config.json`、`pytorch_model.bin` |
| `chinese-roberta-wwm-ext-large/` | `config.json`、`tokenizer.json`、`pytorch_model.bin` |

Host 使用本地子进程的标准输入输出，不需要启动 WebUI 或 HTTP 服务。工作进程仅接受 `v5turbo` 和 48 kHz 输出，推理使用 4 步。其他可选的合成服务沿用[通用合成引擎配置](./tts-engine.md)。更换源码、权重或语言资源后，先点「释放模型」再预热。

## 提供可用音色

先在「录音与分析」导入样本，再到「音色库 → 添加朗读」选段、核对原话并保存。每段参考音频在共享库只保存一份，V5 Turbo 和 IndexTTS 2.5 可按语种直接复用，支持分别试听、停用和恢复。详见[参考音色设置](./tts-engine.md#音色库与参考音色)。

也可在自己管理的运行环境中提供合规的合成示例。每项需要唯一 `id`（1 至 60 位英文、数字、下划线或连字符）、`name`、`language`、`file`、`prompt` 和 `sha256`。`file` 是 3 至 10 秒的本地 WAV，最大 4,000,000 字节。`prompt` 必须和样本原话一致，`sha256` 填 64 位小写摘要。`authorized` 可省略，旧预置标为 `false` 时仍不可用。可用 PowerShell 的 `Get-FileHash -Algorithm SHA256` 核对摘要。

`tts.warmupVoice` 可选填一条专用于预热的合成预置 ID。设置后，点预热会用它在本机生成一句固定的短语并丢弃音频。没有该字段时只加载权重。预热不会从会话、录音库或用户样本中选取内容。

中英混读可另设 `tts.warmupEnglish` 为 `true`，并指定可用的 `warmupVoice`。这样预热时会先处理一句固定的中英短语。首次预热稍久，随后第一次读英文时的等待会缩短。不配置时仍用中文预热。这个选项只决定预热内容。要在启动 DSH 时提前加载模型，请在「语音交互」中打开相应引擎的「启动时自动预热」开关。

## 准备媒体分析

- 确认 Host 可执行 `ffmpeg` 和 `ffprobe`。验证环境为 9.0.2，视频预览需要 H.264 和 AAC 编码支持。频率、分贝、短促峰值、周期性音高与停顿测量在本机计算。
- 本地识别通过工作台独立的 SenseVoice 服务完成，首次使用可能需准备模型。校对过的录音优先用已保存版本。
- 可选的本地声音事件分类使用 [sherpa-onnx 的声音标注模型](https://github.com/k2-fsa/sherpa-onnx/releases/tag/audio-tagging-models)。测试使用 `sherpa-onnx==2.0.4`、NumPy 1.26.4 和 `sherpa-onnx-ced-mini-audio-tagging-2024-04-19` 中的 `model.int8.onnx`、`class_labels_indices.csv`。CPU 分类使用最长 4 秒的窗口，每次前进 2 秒。模型缺失时会说明缺少哪一类证据。

## 核对运行状态

1. 执行 `realvoice doctor`，在「模型管理」重新检测。需要 DSH 原生朗读时，在该宿主的「DSH 语音」中单独配置。
2. 在「语音合成」试一条短句。确认历史显示 V5 Turbo，试听并下载 WAV。模型和解释器的路径只保存在本机配置，不能通过会话工具指定。
3. 若提示缺少环境，优先检查配置覆盖关系、相对位置、权重和音色是否可用。若提示设备或显存错误，释放其他推理进程的资源后再试。没有准备好时，插件不会转用云端代读。
4. 在「录音与分析」导入一条合成测试录音并进入回听界面。验证基本测量、时间戳和已配置的可选模型。用 `realvoice_library` 可核对同一条录音。
