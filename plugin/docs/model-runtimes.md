# RealVoice 本机模型与推理环境

在「模型管理」查看六个扩展模型的本机状态、硬件推荐和配置提示词。模型权重、Python 虚拟环境、服务器和音色都留在运行 RealVoice 服务 的电脑上。首次使用或主动预热时才启动对应进程。仅打开列表、安装插件或复制提示词均不会下载或载入权重。可在每个托管模型下[设置空闲释放时间或常驻](./realvoice-runtime.md#按模型设置空闲释放)。

| 操作入口 | 模型 ID | 本机环境 | 额外可用内存估算 |
| --- | --- | --- | --- |
| 录音转写、听写、语音对话输入 | `zipformer` | sherpa-onnx，中文 Small CTC INT8，CPU | 384 MiB |
| 同上 | `qwen3-asr` | sherpa-onnx，Qwen3-ASR 0.6B INT8，CPU | 2560 MiB |
| 语音合成、DSH 朗读和对话输出 | `piper` | sherpa-onnx，中文小雅 medium，CPU | 512 MiB |
| 语音合成、DSH 朗读和对话输出、授权参考音色 | `indextts` | IndexTTS 2.5，独立 PyTorch 环境 | 8192 MiB，默认另需 6144 MiB 可用显存加预留 |
| 原声理解 | `midasheng` | MiDashengLM 0.6B Q4_K_M 与专用 llama.cpp 分支 | 1536 MiB |
| 原声理解 | `lfm3` | LFM3-Audio-2B Q4_K_M 与新版 llama.cpp | 3072 MiB |

估算用于筛选，实际峰值与音频长度、模型、量化和推理框架有关。启动门槛还包括系统预留，默认按机器容量自动计算，范围为 768 至 4096 MiB。Windows 取可用物理内存与提交余量的较小值。显存只在能够确认单张 NVIDIA 卡时参与 CUDA 准入。内存不足或无法读取余量时会说明原因。内存预留可按[本机运行环境](./realvoice-runtime.md)调整。扩展配置中的 `cudaReserveMiB` 用于 IndexTTS，默认 1024。两款原声模型使用面板的显存预算与预留，预算为 0 时仅用 CPU。

推荐按任务分组，先筛掉资源不满足的组合，优先已加载、文件齐备的模型。可用线程达到 4 且余量允许时优先推荐 Qwen3-ASR 和 LFM3，普通朗读优先 Piper。未安装的推荐项可作为安装建议。面板中的文件检查不能判断权重内容、驱动或运行时 ABI，实际可用性请通过预热和样音确认。不会自动替换当前选择或转用云端。

通过[一句话安装或升级](../README.md#快速开始)时，Agent 会结合硬件和用户选择的「轻量、速度优先」或「效果、质量优先」给出方案。后续加装时先按[接入规范](../skills/realvoice-setup/SKILL.md)读取同库偏好。新环境把下例的 `$root` 替换为已确认的 `modelRoot`，已有环境沿用实际根目录。脚本只使用显式传入的路径，保存偏好不会移动文件。

## 运行随包脚本

以下 PowerShell 示例从已安装包的根目录或源码的 `plugin` 目录执行。准备 Node.js 22.13+ 和 [uv](https://docs.astral.sh/uv/)。在「模型管理」复制对应模型的配置提示词，核对 `realvoice home` 与配置文件的父目录。`models.mjs` 省略 `--bootstrap` 时也会使用当前共享资料库。需要隔离验证时用独立测试目录。已有模型时沿用原来的 `$root`。

```powershell
$script = (Resolve-Path './skills/realvoice-setup/scripts/models.mjs').Path
$root = Join-Path $HOME 'RealVoiceModels'
$boot = node ./mcp/cli.mjs home
node $script --help
```

每次只运行需要的命令。仅加 `--install` 允许联网准备所选模型及依赖，已有自定义布局请自行准备文件。仅加 `--commit` 会在本地检查通过后合并配置。两者可一起使用。两个开关都省略时，只检查本地文件和运行时，不写配置、不下载模型。运行时检查会导入库或执行指定的服务器帮助命令，请只使用可信的本机配置、代码和权重。

### 轻量转写与合成

```powershell
node $script zipformer --root $root --bootstrap $boot --install --commit
node $script piper --root $root --bootstrap $boot --install --commit
node $script qwen3-asr --root $root --bootstrap $boot --install --commit
```

三个模型由 ONNX Runtime 按配置的线程数执行推理，限制每个子进程内额外的 BLAS 线程池，减少内存提交量。三个模型共用 `$root/sherpa` 中的 Python 3.10 虚拟环境，使用 sherpa-onnx 2.0.4、NumPy 2.2.6。需要 curl 与 tar。脚本从 sherpa-onnx 官方发行页获取指定压缩包并校验 SHA-256。网络不稳定时可先下载 [Zipformer 中文包](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-small-ctc-zh-int8-2025-04-01.tar.bz2)、[Piper 中文包](https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-zh_CN-xiao_ya-medium.tar.bz2) 或 [Qwen3-ASR 0.6B 包](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25.tar.bz2)，在对应命令后附加 `--archive (Resolve-Path './文件名.tar.bz2').Path`。离线准备 Python 依赖需要本机已有 uv 缓存或可用的本地软件源。

Windows 上如果 `uv` 无法检查 PATH 中的 Python，脚本会改用 uv 托管的 Python 3.10 重试一次。已设置 `UV_PYTHON_PREFERENCE`、`UV_MANAGED_PYTHON` 或 `UV_NO_MANAGED_PYTHON` 时沿用你的选择。离线安装请提前准备对应的解释器。若 WindowsApps 别名或失效的 Python 启动器阻塞探测，也可以在当前终端设置 `UV_PYTHON_PREFERENCE=only-managed` 后重试。

校验成功后，`tar` 从标准输入读取压缩包，避免 Git Bash 把盘符识别为远程主机。`--archive` 可以指向另一块磁盘。解压位置始终为 `--root` 指定的目录。

使用按停顿分段的录音时间戳，单段最长 28 秒。Zipformer 使用中文模型，Qwen3-ASR 自动判断语言。已准备其他 Piper 音色时，使用适配 sherpa-onnx 的 VITS 目录，保留模型、`tokens.txt`、词典或 `espeak-ng-data`，数字和日期规则按文件存在情况启用。每个配置一次选择一个 Piper 声音。

### IndexTTS 2.5

准备 Git、Git LFS 和匹配 PyTorch 的驱动，参考[项目安装说明](https://github.com/index-tts/index-tts/blob/main/docs/README_zh.md)及[模型说明](https://huggingface.co/IndexTeam/IndexTTS-2.5)。主权重之外还需要辅助权重、独立 Python 环境和下载缓存，安装前留足空间。安装脚本克隆官方代码，执行 `uv sync --python 3.10`，下载 2.5 检查点并调用官方辅助模型准备函数。默认不启用 WebUI、DeepSpeed、额外 CUDA 内核或情绪文字模型。已有源码目录将复用，不自动更新。

```powershell
node $script indextts --root $root --bootstrap $boot --install --commit
```

默认使用 CUDA。要手动试用 CPU，可先在下方配置指定 `device` 为 `cpu`，再按同一命令安装。CPU 的耗时和内存需求可能较高。在「音色库 → 朗读音色」找到兼容的参考音色，或用有授权的清晰独白添加一次。保存后可直接用于 IndexTTS 2.5，也可先点「试听」。原话用于音色校对，模型输入包含样本、目标语言和待合成文字。同一份样本可由 V5 Turbo 和 IndexTTS 2.5 复用，可按引擎停用或恢复。停用会取消进行中的对应请求。Piper 和 IndexTTS 均可用于配音、DSH 朗读和[实时对话](./tts-engine.md#dsh-实时对话)。

### 两款原声理解模型

分别构建服务器，保留各自的依赖库。[MiDashengLM](https://huggingface.co/mispeech/midashenglm-0.6b-gguf) 使用 [zhoukezi 的专用分支](https://github.com/zhoukezi/llama.cpp)。[LFM3-Audio-2B](https://huggingface.co/LiquidAI/LFM3-Audio-2B-GGUF) 需要支持 LFM3 音频的主线版本，至少 b11960。这里启用音频输入和文字输出。

安装 Git、CMake、C++ 编译工具链。以下命令每次选一个 ID 运行，Windows 多配置生成器会自动使用 Release 子目录。准备现成构建时也可将完整服务器目录放在 `$root/<ID>/bin` 下并跳到最后一行。

```powershell
$id = 'midasheng'  # 或 lfm3
$repo = @{midasheng='zhoukezi/llama.cpp'; lfm3='ggml-org/llama.cpp'}[$id]
$base = Join-Path $root $id
$src = Join-Path $base 'src'
$build = Join-Path $base 'build'
git clone --depth 1 "https://github.com/$repo.git" $src
cmake -S $src -B $build -DCMAKE_BUILD_TYPE=Release -DGGML_CUDA=OFF -DLLAMA_CURL=OFF
cmake --build $build --config Release --target llama-server --parallel 2
$bin = Join-Path $build 'bin'
if (Test-Path "$bin/Release/llama-server.exe") { $bin = Join-Path $bin 'Release' }
New-Item -ItemType Directory -Force "$base/bin" | Out-Null
Copy-Item "$bin/*" "$base/bin/" -Recurse
node $script $id --root $root --bootstrap $boot --install --commit
```

有相应 CUDA 开发环境时可将构建选项改为 `-DGGML_CUDA=ON`。脚本下载配套 GGUF 与音频投影文件，并检查服务器命令行选项。请在「模型管理 → 原声理解」选定目标模型后再预热。Host 只在本机回环地址启动服务，使用临时凭证和随机模型别名。更换服务端或模型文件后先释放旧进程。

## 登记自己的模型

只需设置一个转写服务时，选择[自定义转写服务](./asr-engine.md#自定义本机转写服务)，只需设置端口和模型名称。

要登记多个服务，在「模型管理 → 添加本机服务」选择「语音识别」「语音合成」或「原声理解」，填写显示名称、登记 ID、端口、服务端模型 ID。合成服务还要填写音色 ID，多个音色以逗号分隔。登记 ID 自动添加 `user-` 前缀，后缀为 1 至 48 个小写字母、数字、短横线或下划线，首字符为字母或数字。服务端模型 ID 可以包含大小写字母和路径分隔符。多个登记可共用端口。保存时不启动服务、不发送样本。请自行启动服务后，在对应功能中选择模型。

| 用途 | 本机 HTTP 协议 | 使用位置 |
| --- | --- | --- |
| 语音识别 | `/v1/audio/transcriptions` 接收 multipart WAV、模型和可选语言，返回含 `text` 的 JSON | 工作台转写、DSH 听写和对话输入 |
| 语音合成 | `/v1/audio/speech` 接收文字、模型、音色和语速，返回 PCM WAV | 工作台配音、DSH 朗读和对话输出 |
| 原声理解 | `/v1/chat/completions` 接收 WAV `input_audio`，按提问返回结构化内容 | 先在「原声理解」选用，随后分析录音片段 |

只连接本机的 `127.0.0.1`，禁止重定向。列表的「已登记」表示配置有效，实际连通性在使用时确认。在对应行点击「编辑登记」即可修改或移除。正在使用的原声服务需先切换或关闭。移除登记会保留作品和模型文件。原有的本机听写服务、`asr-engine.json`、`tts-engine.json` 与云端授权继续生效。

也可编辑当前资料库的 `models-v1.json`。下面几项各自独立，请按需合入已有配置，沿用原根目录。

```json
{
  "version": 1,
  "root": "D:/RealVoice",
  "models": {
    "user-meeting": { "kind": "asr", "runtime": "http", "name": "会议", "port": 8000, "model": "meeting-asr" },
    "user-reader": { "kind": "tts", "runtime": "http", "name": "朗读", "port": 8001, "model": "reader", "voices": ["narrator"] },
    "user-scene": { "kind": "understanding", "runtime": "http", "name": "场景", "port": 8080, "model": "audio" },
    "user-piper-en": { "kind": "tts", "runtime": "piper", "name": "英文旁白", "python": "sherpa/Scripts/python.exe", "directory": "en", "language": "en" }
  }
}
```

- 只有服务或命令时可省略 `root`。首次安装托管模型时，安装脚本会补上指定的绝对根目录。
- 新的 sherpa-onnx 实例可使用 `zipformer`、`qwen3-asr` 或 `piper` 作为 `runtime`，其余路径、文件名和模型结构需符合对应适配器约定。每个 ID 独立加载、复用和释放，沿用相应资源预算。参考音色和授权不会复制到新引擎。
- 只有手写配置可指定 `runtime` 为 `command`。此时填写绝对可执行文件路径 `command` 和字符串数组 `args`。请仅使用可信桥接程序。识别遵循[转写桥协议](./asr-engine.md)，请求中的 `engine` 为登记 ID。合成遵循[合成桥协议](./tts-engine.md)，通过 `probe` 返回音色。命令随任务结束。
- `realvoice_models` 返回模型列表和资源概况。`realvoice_voices` 按 `provider` 查询可用音色。已登记的本机 HTTP 服务和支持的托管实例会标记 `mcp: true`，按 `kind` 传相应的 `engine` 或 `provider` ID。命令登记项仅在工作台可选。
- 登记不会扫描硬盘、安装新推理框架或自动适配任意权重格式。要接入其他模型架构，可以由本机服务或桥接程序提供上述协议。

## 自定义目录与检查

配置文件名为 `models-v1.json`。托管模型的根目录必须是绝对路径，内部路径相对于该根目录，不能写入外部路径、启动参数或凭证。下面是自定义布局示例，实际使用时只保留已准备的项。Linux 和 macOS 虚拟环境使用 `bin/python`，服务器文件名一般为 `llama-server`。本轮实测平台为 Windows x64。

```json
{
  "version": 1,
  "root": "D:/RealVoiceModels",
  "cudaReserveMiB": 1024,
  "models": {
    "zipformer": { "python": "sherpa/Scripts/python.exe", "directory": "zipformer" },
    "qwen3-asr": { "python": "sherpa/Scripts/python.exe", "directory": "qwen3", "variant": "0.6b", "threads": 4 },
    "piper": { "python": "sherpa/Scripts/python.exe", "directory": "piper", "model": "zh_CN-xiao_ya-medium.onnx", "name": "小雅", "language": "zh" },
    "indextts": { "python": "index-tts/.venv/Scripts/python.exe", "source": "index-tts", "directory": "index-tts/checkpoints", "device": "cuda" },
    "midasheng": { "server": "midasheng/bin/llama-server.exe", "model": "midasheng/backbone-Q4_K_M.gguf", "projector": "midasheng/mmproj-f32.gguf" },
    "lfm3": { "server": "lfm3/bin/llama-server.exe", "model": "lfm3/LFM3-Audio-2B-Q4_K_M.gguf", "projector": "lfm3/mmproj-LFM3-Audio-2B-Q4_K_M.gguf" }
  }
}
```

未创建独立文件时也可以在现有 `realvoice.json` 的 `models` 中声明。独立文件存在时整体优先，不会拼接不同根目录。请勿把已有配置改成示例路径。若已手动配置，去掉 `--install` 后检查目标 ID。预热失败时检查配套文件、依赖版本、可用内存及显存。在模型管理中重新检测并重试。

## 验收

1. 进入「模型管理」确认框架、推荐和就绪状态。预热、再次使用、释放后应分别看到已加载、复用和未加载。加载中与正在推理的模型会跳过释放。
2. 用 Piper 生成一段中文 WAV，导入「录音与分析」，分别选择已准备的识别模型。应产生非空的分段结果，能回听、校对及导出。
3. 用已授权的 IndexTTS 音色生成样音，检查非静音、语速与语言。用同一份合成样音分别测试两种原声模型，检查声音描述和相对时间范围。
4. 用 `realvoice_models` 查看可用状态和资源建议。预热和释放在工作台「模型管理」操作。按需使用 `realvoice studio models` 直达该页。
