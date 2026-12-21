# 转写引擎配置

RealVoice 默认使用专用的本地 SenseVoiceSmall 服务。首次使用可能需要下载约 239 MB 的模型，准备好后在 DSH Host 上识别。DSH 的听写引擎选择不会改变工作台的默认值。在「语音交互 → 听写」中可单独指定本机 SenseVoice、Paraformer、Fun-ASR-Nano 或自定义本机转写服务。听写仅接受本机模型、本机命令或回环 HTTP 服务。原有麦克风继续负责录音、取消和草稿回填。

## 自定义本机转写服务

如果 DSH 所在的设备已经运行兼容 OpenAI 的转写服务，例如 Whisper，可以直接复用。

1. 打开「模型管理 → 语音识别 → 自定义本机转写服务」，填写实际端口和模型名称，例如 `8129` 和 `whisper-base`，点击「保存转写服务」。
2. 转写录音时，在「回听与校对 → 转写引擎」选择「自定义本机转写服务」。使用麦克风填入草稿时，在「语音交互 → 听写 → 听写引擎」单独选择。会话工具 `audio_workbench_transcribe` 的引擎标识为 `local-asr`。语音对话仍使用原有引擎。
3. 只在转写或听写时连接。服务需要自行启动和管理模型，真声不会为它加载 SenseVoice，也不会在出错时切换到其他引擎。更改端口、模型或清除配置会中止当前请求。

Host 固定向 `http://127.0.0.1:<端口>/v1/audio/transcriptions` 发送 `POST` 请求，拒绝重定向。服务需接受无需密钥的 `multipart/form-data`，其中 `file` 为 16 kHz 单声道 PCM16 WAV，`model` 为模型名称。选择具体语言时附加 `language`，自动识别时省略。响应应为 `{"text":"识别结果"}`。无需实现健康检查、模型列表或预热接口。若使用本机网关，请确认其上游和音频留存设置符合你的要求。

录音按停顿分成最长 28 秒的片段，逐段提交。回听和字幕使用片段在原录音中的起止时间，精度为段级。听写将麦克风本次录音作为一个 WAV 提交。每次请求最长等待 180 秒。该服务的配置与下方的 FunASR 桥、原声理解的音频服务相互独立。

## 语音对话和云端识别

「语音对话」可选本机 SenseVoice 或 DeepSeek 云端。点击输入框听写旁的声波按钮开始对话。如果需要先准备本地模型，准备完成后再次点击声波按钮开麦。麦克风授权成功后，工作台会在你说第一句话时唤醒已缓存的本地模型，这一步不发送音频，也不触发下载。开麦后，浏览器在本地检测停顿，把一句话编码成 16 kHz 单声道 PCM16 WAV。识别结果发送给当前 DSH 会话，原始麦克风片段不写入录音库。识别和发送期间暂停接收新句子。连续讲话约 52 秒会分句，单次请求上限为 60 秒。切换会话或隐藏页面会停止采集。

在语音对话或录音转写中选择 DeepSeek 云端。工作台读取 DSH 的服务状态，首次点击输入框的声波按钮或「开始转写」时询问是否发送音频。取消后不会开麦或提交转写。确认后，录音按段发送，语言自动识别，可能产生费用，详见 [DeepSeek 语音识别说明](https://api-docs.deepseek.com/zh-cn/guides/asr/)。未登录或服务不可用时会提示原因，保留本地选项。需要撤回时，打开「设置 → 隐私与授权」，选择「撤回音频发送确认」。

## 配置 FunASR

录音转写还可使用两个 FunASR 引擎。

| 引擎 ID | 模型 | 特点 |
| --- | --- | --- |
| `paraformer` | SeACo-Paraformer-large + fsmn-vad + ct-punc | 中文主力：自带 VAD 与标点，术语明显更准，31 分钟录音约 20–30 秒（GPU）|
| `nano` | Fun-ASR-Nano-2512 | 质量优先：英文专名、口语切句最好，速度约 6× 实时，31 分钟录音约 5 分钟 |

在「模型管理 → 语音识别」点击目标模型旁的「复制配置提示词」，交给能操作这台电脑的 AI。配置方式见[接入规范](../skills/realvoice-setup/SKILL.md)和[识别目录约定](../skills/realvoice-setup/references/funasr.md)。完成后点击「重新检测」，再选择听写或录音转写引擎。

两个本机模型可共用解释器，分别加载、预热和释放。在「语音交互 → 听写」选中模型后可开启「启动时自动预热」。取消转写会终止对应工作进程。停用插件或关闭 DSH 时释放模型。模型不可用时保留 SenseVoice 供用户自行选择。

## 自行维护的识别服务

以下说明仅适用于手动维护的外部服务。可在引导目录的 `asr-engine.json` 中配置外部服务。显式配置的本机模型优先，缺少对应条目时才使用外部服务。手动配置远程服务时，只有录音转写可使用该服务。

### 外部服务的模型缓存

FunASR 的权重默认下载到当前用户的缓存目录（Windows 上是 `%USERPROFILE%\.cache\modelscope` 与 `%USERPROFILE%\.cache\huggingface`）。C 盘空间紧张时，可以在 **模型管理 → 语音识别 → 管理 FunASR 模型目录** 里换一个位置：

1. 点「选择目录…」或「输入路径」填一个绝对路径，例如 `D:\models`。
2. 勾选「保存时把已下载的模型迁移到新目录」后再保存，已下载的模型会直接搬过去，不需要重新下载。
3. 只想换位置、以后再搬也可以：不勾选时只写配置，旧位置会显示成「默认缓存目录还有模型」，随时点「迁移到当前目录」。

目录结构固定为 `<模型目录>/modelscope`（`MODELSCOPE_CACHE`）和 `<模型目录>/huggingface`（`HF_HOME`）。配置保存在 bootstrap 根的 `asr-model-dir.json`：

```json
{
  "modelDir": "D:\\models"
}
```

迁移规则与注意事项：

- 两侧都有的同名目录会逐项合并，目标已存在的文件保持不变，所以中断后可以重复执行。
- 「恢复默认」会把模型迁回用户缓存目录，并删除 `asr-model-dir.json`。
- 有转写任务在跑时拒绝迁移；HTTP 常驻服务已加载模型时也拒绝（文件可能被占用），请先停掉 `asr_server.py`。
- 改完目录后，**HTTP 常驻服务需要重启**才会使用新目录（面板会提示当前服务仍在用哪个目录）。命令行模式由 Host 每次传环境变量，立即生效。
- 也可以手动启动桥时指定：`python asr_server.py --model-dir D:\models`。
- 内置 SenseVoice 的模型由 DSH 的 speech-to-text 服务管理，不在这个目录里。

### 自建服务的依赖

- 一个可用的 Python 环境（实测 Python 3.10 / 3.11），安装 `funasr`、`torch`、`torchaudio`、`soundfile`、`modelscope`。可选装与显卡匹配的 CUDA 版 torch；没有 CUDA 会退回 CPU（慢很多）。
- 模型首次使用会从 ModelScope 自动下载并缓存（Paraformer 一套约 1 GB，Nano 约 2 GB）。
- 桥脚本在插件包内：`tools/asr/funasr_cli.py`（单次执行）与 `tools/asr/asr_server.py`（常驻服务）。两者共用 `tools/asr/funasr_core.py`。

### 本机 HTTP 服务

在「语音交互 → 听写」选择 Paraformer 或 Fun-ASR-Nano 后，可以为当前引擎开启「启动时自动预热」。下次启动 DSH 前先运行本机服务。真声只向配置的本机 HTTP 服务提交选定引擎的预热请求，不会启动服务进程。首次加载可能下载模型，退出 DSH 或关闭开关不会卸载常驻服务保留的模型。远程服务和命令行模式不支持启动预热。

模型只加载一次并常驻内存。先启动服务：

```bash
python plugin/tools/asr/asr_server.py --host 127.0.0.1 --port 8710 --device cuda:0 --warmup paraformer
```

`--warmup` 可传 `paraformer`、`nano` 或 `all`。按以下格式写入 `asr-engine.json`。

```json
{
  "mode": "http",
  "baseUrl": "http://127.0.0.1:8710",
  "device": "cuda:0",
  "timeoutMs": 2700000
}
```

可选字段：

- `token`：服务加 `--token xxx` 时填写，Host 用 `Authorization: Bearer` 发送。
- `healthPath` / `transcribePath`：默认 `/health` 与 `/transcribe`，也接受 `/v1/...`。
- `skipProbe`：跳过健康检查；真实错误在转写时显示。

服务端点：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 返回设备、CUDA、FunASR 版本和每个引擎的 `loaded` 状态 |
| POST | `/warmup` | `{"engine":"paraformer"}`，预加载模型 |
| POST | `/transcribe` | `{"audio":"绝对路径","engine":"paraformer","language":"zh"}`，返回 NDJSON 进度流，最后一行为结果 |

进度行形如 `{"phase":"loading"}`、`{"phase":"transcribing","progress":0.1}`、`{"phase":"timing","progress":0.9}`；结果行带 `ok`、`segments`、`audioSeconds`、`inferenceSeconds`。

服务端的 `--device` 优先于文件里的 `device`。未指定时自动检测设备。

### 单次命令行调用

适合不想常驻服务、偶尔转写一次的场合：

```json
{
  "mode": "command",
  "command": "D:\\miniconda3\\envs\\loong\\python.exe",
  "args": ["D:\\...\\plugin\\tools\\asr\\funasr_cli.py"],
  "device": "cuda:0",
  "timeoutMs": 2700000
}
```

`args` 省略时默认指向插件包内的 `tools/asr/funasr_cli.py`，只填 `command` 即可。每次转写由 Host 启动一个新进程，模型不常驻：**每次都会冷启动加载模型（约 40–90 秒）**，代价体现在任务进度和总耗时上。适合验证、批处理或显存紧张时按需加载。

`cwd` 与 `env` 可选，`env` 最多 30 项且只接受字符串值。进程协议与 TTS 桥一致：stdin 一行 JSON，stdout 一行一个 JSON，日志写 stderr；转写结果由 CLI 写到 Host 给的临时文件，避免 Windows 控制台编码问题。

## 两个引擎的句级时间戳

- Paraformer 走 `sentence_timestamp=True`，直接拿到句级时间。
- Fun-ASR-Nano 不返回 `sentence_info`（FunASR 在模型自带 timestamps 时会跳过标点对齐），桥改用「带标点全文 + 逐 token 时间戳 → 字符级对齐 → 按标点切句」，与 Paraformer 的句边界相差约 200 ms，足够段落回听。

Host 会再按录音时长裁剪段落，过滤 `endMs <= startMs` 的空段，并把引擎名、设备写进转写记录。

## 界面与行为

- 回听与校对页可选择 SenseVoice、两个外部引擎和已加载的 DeepSeek 云端服务。不可用的项目会显示原因。
- 未配置的模型提供「去配置」入口。已经就绪的模型可在「录音与分析」的转写页直接加载。
- 转写期间显示阶段（加载模型 / 推理中 / 对齐时间轴）与进度，可取消。取消会终止子进程或断开 NDJSON 连接。
- 切换引擎只影响新的转写；重新转写会先把上一份完成的转写备份为 `transcript-<时间戳>.json`，旧总结的出处仍然指得回原文本。

## 数据与隐私

默认本地识别只在 Host 上处理音频。FunASR 的命令行或本机桥适合离线处理。配置其他 HTTP 地址时，录音会交给相应服务。选择已授权的 DeepSeek 云端时，音频会发送至 DeepSeek。请勿提交含有解释器路径、端口或凭证的 `asr-engine.json`。

## 排错

| 现象 | 处理 |
| --- | --- |
| 尚未配置此识别模型 | 在「模型管理」复制该模型的配置提示词，完成后重新检测 |
| 保存时报 `asr-invalid-config` | 检查 baseUrl 是否为合法 http(s) 地址、command 模式是否填了 Python 路径 |
| 显示「引擎桥未就绪」 | http 模式：确认 `asr_server.py` 在跑、端口一致；command 模式：确认 Python 路径和 funasr 依赖 |
| 首次转写很慢 | command 模式每次冷加载；改用 http 模式并加 `--warmup` |
| 显存不足（CUDA out of memory） | 用一个引擎、关掉其他占显存程序，或 `"device": "cpu"` |
| 模型下载失败 | 桥会用 ModelScope；确认网络代理，或预先用 `modelscope download` 把模型下载到缓存 |
| 报 `asr-audio-missing` | 录音文件被清理或目录切换，重新导入 |
| 报 `asr-empty` | 音频是静音或采样率异常，先试听确认 |

错误码统一以 `asr-` 开头：`asr-unconfigured`、`asr-invalid-config`、`asr-bad-engine`、`asr-spawn-failed`、`asr-load-failed`、`asr-timeout`、`asr-cancelled`、`asr-empty`、`asr-http-failed`。界面会把这些转换成一句可读提示，并保留原始信息在错误卡片里。
