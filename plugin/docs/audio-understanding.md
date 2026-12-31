# 原声理解、说话人分段和语义检索

## 使用

在「模型管理 → 原声理解」选择引擎。默认关闭。打开录音的「回听与校对 → 原声分析与检索」，拖动播放位置，选择从这里开始的 5、15、30 或 60 秒。「本机证据分析」使用测量、转写和可用的分类、说话人分段，原声模型关闭时也能用。分析优先读取已保存的校对转写，没有转写时用本机 SenseVoice 识别片段。配置原声引擎后可填写问题并点击「本机原声分析」。点击结果的时间回听。长录音建议先转写，在此按关键词或语义查找，再到命中位置核实。切换录音或离开录音详情会取消本次等待。切换到「转写与校对」可以对照文字，切回分析页仍可查看同一版本的结果。

分析模型有时会遗漏微弱声、把对白转写当成答案或弄错声源。声音类别、音高和说话人编号只作参考。声学测量和原始录音可辅助核对。分析结果不会修改转写、字幕、校对或音色库。

| 选项 | 传递的数据与使用条件 |
| --- | --- |
| 关闭 | 保留原有转写、波形测量、分类和画面。可独立使用已配置的说话人模型和检索。 |
| Gemma 4 · 本机 | 首次分析时启动本机 llama-server，使用独立随机访问密钥和回环端口。按模型设置的空闲时长释放，可选择加载后常驻。切换模型、调整设备配置或停止核心服务也会结束原实例。 |
| MiDashengLM | 使用配套的本机服务和音频投影，支持带时间标记的声音描述与自动复听。 |
| LFM3-Audio-2B | 每次提问只分析一次，返回片段摘要。模型可能用英文回答。需要核对细节时，可缩短片段再提问。 |
| 自定义本机音频服务 | 用户启动服务并填写端口、模型名。使用 `http://127.0.0.1:<端口>/v1/chat/completions`，消息包含 `input_audio`（base64 WAV）和文字。只连接本机，禁止重定向。请选择可信、能处理音频并返回 JSON 的服务。 |

每个引擎收到的声音均为选定轨道的 16 kHz 单声道 PCM16 WAV。支持时间标记的模型默认开启「自动复听核对」，可在开始前关闭。遇到缺少对应标记的声音、重叠发言、分类候选或模型请求，Host 最多复听两处，合计不超过 15 秒，只在所选片段内取样。数字静音不交给原声模型。自定义服务的后续处理由该服务决定。会话使用的文字、描述和画面会进入会话模型上下文。

## 控制 Gemma 显存

在「模型管理 → 原声理解」选择「Gemma 4 · 本机」，再选择模型、显存预算和预留显存。默认使用原版 E2B，预算 3072 MiB，给其他程序预留 1024 MiB。选择「仅用 CPU」可以关闭 Gemma 的 GPU 加速。切换时会释放原进程，正在分析的片段需要重新启动。

Host 在加载前分别读取 NVIDIA 物理显存余量和 llama.cpp 的 CUDA 余量。以较小值减去预留量，再取它和预算中的较小值。额外为 CUDA 运行开销预留 384 MiB。音频编码器使用 CPU，语言模型按可用空间分层加载。模型预算低于 1024 MiB、无法确认单卡余量或预热后空间不足时，重新检查[系统内存余量](./realvoice-runtime.md)，足够才启动 CPU 实例。加载后按独立的空闲释放策略保留或卸载。其他进程也能动态分配显存，实际峰值可能浮动。

## 如何核对结果

- 「场景与时间关系」把低电平和发言间隙分开。展开「发言前后」可以检查前后两句、声音事件和同一窗口内的候选分类。时间轴可按来源筛选，点击条目从原片回听。
- 「证据差异」说明哪些测量或候选缺少对应的模型标记。复听后仍有分歧时，保留时间与测量值。即使检测到两个频率，也不能仅凭它们断定门铃响了或打断了讲话。查看「原声模型描述」可对照初听和复听。
- 分类标签只对应分析窗口。低电平不等于无人发言，发言间隙也可能有声音。没有分段时，插件只能指出转写段间隙。模型、分类或分段失败会在结果中说明。

## 本地组件

将需要的组件放入共享资料库的 `realvoice.json`，见[本机运行环境](./realvoice-runtime.md)。解释器和模型路径相对于同一个绝对 `root`。原有 `~/.realvoice/analysis-v1/runtime.json` 仅作为迁移时的参考。复用已有模型时按新的根目录重新换算相对路径，只配置需要的组件。

```json
{
  "version": 1,
  "root": "E:/AI_Models/RealVoice/analysis-v1",
  "gemma": {
    "server": "cpu/llama-server.exe",
    "model": "gemma-4-E2B-it-Q4_0.gguf",
    "projector": "mmproj-gemma-4-E2B-it-Q8_0.gguf",
    "variants": {
      "e2b-qat": {
        "model": "Gemma4-QAT/gemma-4-E2B_q4_0-it.gguf",
        "projector": "Gemma4-QAT/gemma-4-E2B-it-mmproj.gguf"
      },
      "e4b-qat": {
        "model": "Gemma4-QAT/gemma-4-E4B_q4_0-it.gguf",
        "projector": "Gemma4-QAT/gemma-4-E4B-it-mmproj.gguf"
      }
    }
  },
  "speakers": { "python": "env/Scripts/python.exe", "directory": "speakers" },
  "semantic": { "python": "env/Scripts/python.exe", "directory": "embedding" }
}
```

- Gemma 可使用 [llama.cpp b13415](https://github.com/ggml-org/llama.cpp/releases/tag/b13415) 的 Windows x64 CPU 或 CUDA 版，保留配套动态库。上例使用 CPU，启用 GPU 需将 `server` 指向已安装的 CUDA 版。基础模型和音频投影文件取自 [Gemma 4 E2B IT GGUF](https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF)。`variants` 可省略。添加 [Google QAT 模型](https://huggingface.co/collections/google/gemma-4-qat-q4-0) 时各用同一发布版本的模型和音频投影文件。仅显示文件齐全的选项。请按各模型的许可使用。
- 两个 Python 组件均使用本机独立环境。验证环境为 Python 3.10、NumPy 2.2.6、sherpa-onnx 2.0.4、onnxruntime 1.23.2 和 tokenizers 0.23.3。可通过各自的 `packages` 指定额外的相对包目录。
- 将 [pyannote segmentation 3.0](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-segmentation-models) 的 `model.onnx` 和 [3D-Speaker](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models) 的 `3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx` 分别放入 `speakers/model.onnx`、`speakers/embedding.onnx`。分段使用匿名聚类，同一人的编号可能随片段改变。分段只标出谁在哪个区间发言，不生成独立人声轨。
- 从 [多语言 MiniLM](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2) 取 `tokenizer.json` 和 `onnx/model_int8.onnx`，分别放入 `embedding/tokenizer.json`、`embedding/model.onnx`。句向量用带掩码的均值池化及归一化，按余弦相似度排列。分数只用于排序。原位更换向量模型后重启或更新 `semantic.version`。

## 整段扫描、检索和分轨

打开录音的「回听与校对 → 原声分析与检索 → 整段扫描与原声检索」。选择扫描选项后点「开始整段扫描」。扫描在 Host 本机运行，关面板后仍会继续。一次扫描一条音轨，每段 30 秒，前后重叠 3 秒。在重叠区的中点交接，合并相邻同类事件。每次提交后可查询已经覆盖的部分。暂停、停止或退出后可继续，未提交的那一段会重算。重新扫描会替换当前轨道的旧索引。

- 「查看时间轴」按时间列出事件，每页 40 项。可按音调、低电平、说话人、音乐等筛选。点击时间回听。短片分析的 S1 只在本片内有效。整段扫描的 S1 可跨窗口关联，限于同一来源和音轨。样本很短或多个候选接近时显示「待确认」。编号不代表真实身份。
- 「以播放位置搜原声」使用 YAMNet 的 1024 维向量。选择 0.5、1、2 或 5 秒样本。搜索同一音轨中有相似声音的其他区间，排除参考区间。相邻重叠的结果只保留排名较高的一项。
- 「按描述搜原声」用 CLAP 对照声音和文字的 512 维向量。建议输入英文描述，常见中文词如「门铃」「提示音」「狗叫」「音乐」会在本机转换成英文短语，界面会列出实际查询。复杂中文句子可能只匹配其中几个词。排序分数为余弦相似度，不能视为概率。即使不存在目标声音，最近的候选仍可能出现。
- 「节拍与变化」用正向频谱通量和周期一致性估计节拍，范围约 60 至 200 BPM。节拍页可点选各拍。CED 给出音乐候选区间，起止受分类窗口影响。相邻一秒的频带轮廓和能量变化用于定位转折。节拍稳定的非音乐声也可能产生 BPM。静音、短片、自由节奏可能没有读数。
- 「人声遮蔽」默认关闭。勾选后按窗口用 HTDemucs 分离人声及其他三轨之和，逐 500 毫秒比较 100、300、1000、2000、4000、6000 Hz 分隔的五个频带。取 300 至 4000 Hz 中有效频带的伴奏减人声电平差中位数。达到 0 dB 为高，达到 −6 dB 为中，其余为低。人声不足的频带显示横线。混合声泄漏可能误判，该指标仅供定位。可通过「分轨试听」独立试听和保存从播放位置起最长 30 秒的两条 WAV。音源为工作台 16 kHz 单声道音频，分离前会重采样。分轨只在内存中处理，扫描不保存分轨文件。

### 分析组件

在本机运行配置中增加 `acoustics`。其 `python`、`directory`、可选 `packages` 都是相对该配置 `root` 的路径。`python` 指向已安装 NumPy、SciPy、onnxruntime、tokenizers 和 sherpa-onnx 的本机 Python。`packages` 可补充独立包目录。使用 CPU 推理，不会加载 Gemma 或占用其 CUDA 预算。配置完成后重新打开分析面板。缺少整段分析运行环境时仍能执行内置测量，未安装的可选组件会在扫描选项中列出。

| 组件 | 放在 `acoustics.directory` 下的文件 |
| --- | --- |
| [YAMNet ONNX](https://huggingface.co/zeropointnine/yamnet-onnx/tree/ac2ca3bd45d12ec1f19f1144205ea529b4e9dedf) | `yamnet.onnx`，模型的 `output_1` 是分帧向量 |
| [CLAP HTSAT unfused](https://huggingface.co/Xenova/clap-htsat-unfused/tree/c28f2883575e590e04d3146ff0713c2448d691ba) | `onnx/audio_model_quantized.onnx`、`onnx/text_model_quantized.onnx` 分别存为 `clap/audio.onnx` 和 `clap/text.onnx`。同一版本的 `tokenizer.json`、`preprocessor_config.json` 也放在 `clap/` |
| [HTDemucs ONNX](https://huggingface.co/StemSplitio/htdemucs-onnx/tree/d54ed9eb60e258ea82131c6ee14578628816456a) | 将 `htdemucs_fp16weights.onnx` 存为 `htdemucs.onnx` |

事件分类和分段复用现有 `events` 和 `speakers` 的模型目录。音乐区间与变化检测需要勾选事件分类。更新权重后请重新扫描，可修改 `acoustics.version` 标记运行环境变化。

### 数据边界与 MCP

分析索引使用本机 SQLite，位于当前资料库的 `recordings/<id>/analysis-<轨道>.sqlite`。同一库的 Agent 可读录音与分析结果。DSH 附件须先在来源会话中由用户选择并导入。长录音的扫描、暂停与续扫在工作台操作。

1. `realvoice_models` 查看本机能力，`realvoice_library` 选择录音。原始素材可以通过 `realvoice_import` 的 `assetId` 建立校对副本。
2. `realvoice_analyze` 指定 `recordingId`、`startMs` 和 `endMs`，每次最多 60 秒。选择 `levels`、`scene`、`speakers` 或 `listen`。使用原声问答时提供 `query` 并先在工作台选择本机模型。
3. 检索已有转写与索引用 `mode: "search"`，提供 `query`，根据已配置能力选择 `method`。用 `realvoice_open_workbench` 和 `recordingId` 定位回听。

`assetId` 可直接用于测量电平。完整分析以录音为单位，MCP 不接收 DSH 的会话键或原始附件路径。
