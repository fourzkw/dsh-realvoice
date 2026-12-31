# RealVoice 歌曲翻唱

打开「歌曲翻唱」或运行 `realvoice studio`。所有客户端在本机使用同一资料库和任务。只使用有权处理的录音和音色。安装包不含解释器、模型或用户素材。

## 提取音色

1. 在「提取音色」拖入文件，或选已有的人声。完整歌曲先分离伴奏。带和声或混响的人声可以只分离主唱、去混响。纯人声直接截取。「人声处理」显示本机可用的步骤。
2. 点「提取人声」或「选取有声片段」，回听建议片段。在「调整选段」可手动指定 3 至 20 秒。选音域接近、吐字清楚的独唱，避开静音、和声和残余伴奏。制作历史中的原主唱、指定歌手和去混响人声也可作为参考。
3. 新建音色或选已有音色，直接保存。保存时无需选择换声引擎。在「音色库」可继续补充朗读或歌唱样本、试听、移除单个样本、管理翻唱版本。

## 选择音色翻唱

1. 拖入歌曲或视频，或选择已有素材。在「素材选项」可以切换到已有干声。想更换伴奏，在「更多设置」里选择或导入。
2. 选择音色。新翻唱优先选最新歌唱样本，没有时自动复用朗读样本，包括带可校验录音的本机 V5 预置。在「参考片段与引擎」可换同类样本或引擎。只混音时选「保留原声」。
3. 「更多设置」保留按歌手提取、人声分离、混音、试听范围和草稿。原歌手参考决定提取谁，演唱音色决定换成谁。
4. 如需试听，定位到副歌或重叠句，点「从播放位置开始」。在「调整试听范围」中选择 0.1 到 30 秒，点「试听原片段」核对范围。点「生成试听」即可对比。也可以单独分轨再听。制作历史支持循环和切换音轨。同一主音轨、同一模式和时段有两个不同结果时，可切到「上版混音」。切换保留进度、速度、音量和静音状态。下载和「复用设置」跟随当前选中的版本。
   处理不足 10 秒的试听时，模型会参考附近的歌声。播放、下载和 ZIP 仍只含所选范围。相同作品版本已有整曲混音时，试听直接截取成品，保留起点前的混响尾音。
5. 可直接点「生成整曲」，无需先试听或启用音色。每条轨道可下载双声道 PCM16 WAV，主音轨为 48 kHz 时保持 48 kHz，其余为 44.1 kHz。混音还可下载 320 kbps MP3，首次下载时本机编码。

点「全部分轨 ZIP」可一次下载本次结果。每条 WAV 从同一位置开始，导入多轨软件时一起对齐到零点。压缩包保留静音的分轨，同一条伴奏只放一次。混音是成品，其他轨道包含处理前后的不同版本，避免把所有文件一起播放。总大小接近 4 GiB 时请逐轨下载。

工程绑定具体样本和引擎版本。新样本不会覆盖已有作品的设置。停用翻唱版本不影响同一档案的朗读。移除样本会撤销依赖它的翻唱版本，停止相关任务，保留其他样本和已完成的整曲。

### 提取和混音

- 新作品优先选本机就绪的 Mel-Band RoFormer，否则使用 HTDemucs。已保存的设置不会随安装新模型而改变。缺少选中的模型时会提示处理方法。
- 「去除原混响」只处理准备换声的那一轨。在「制作历史」中切换原轨和「去混响后」，比较咬字、气息和尾音。若素材本身很干净，建议关闭。
- 换声轨会自动压掉前奏、间奏和尾奏的模型底噪。以原人声为准，连续至少 400 毫秒低于 −72 dBFS 时，在空隙内保留靠近演唱的 100 毫秒，再用 50 毫秒淡入淡出。单独下载换声轨时也生效，短换气、伴奏与其余人声保持原样。
- 「自然混音」会跟随原演唱的音量起伏，抑制空隙底噪与过强齿音。混入伴奏或其他人声时，对过响的整曲按同一比例衰减，目标上限为 −14.5 LUFS。不会强行放大较轻的整曲。
- 所有混音都会测量真峰值，包括静音伴奏后的独唱。超过目标时整体衰减，为播放重建和 MP3 编码预留约 1.6 dB 余量。单独下载的分轨保留处理时的原始音量。
- 「空间混响」只给当前主音轨加入短立体声房间反射，范围为 0 到 30%。建议从 5% 到 10% 开始。处理后仍与伴奏对齐，结尾超过作品长度的混响会截断。
- 使用 npm 1.0.0 时，如果只有打开空间混响才会报媒体读取错误，运行 `ffmpeg -hide_banner -h filter=afir` 查看参数。该发行包需要 `irnorm`。若只有 `gtype`，可先关闭空间混响，或更新 FFmpeg。仓库源码已兼容这两种参数。
- 可独立调节人声、其他人声和伴奏。勾选「静音伴奏」可以导出纯人声混音。需要单独保留带效果的主唱时，再静音和声或其余人声。移调只作用于换声轨。已完成的整曲分轨和正式换声可裁切复用于短试听。改音量、静音、空间混响时，无需重跑相同范围的模型。
- 完整歌曲另配原版伴奏时，可点「自动对齐同版伴奏」。需要至少 6 秒的相同音频，只校正前后 60 秒内的固定偏移。自动匹配失败或重置混音都会保留原偏移。正数延后伴奏，负数裁去开头。在结果中切换「原伴奏」「外部伴奏」，建议在开头和末尾各核对一次。变速、改编或单独录制的干声请手动调整。


## 只换主唱，保留原和声

1. 在「人声处理方式」中选「分离主唱与和声」。新建作品时，「完整歌曲」在本机模型就绪时默认分离主唱，「已有干声」默认使用全部人声。历史作品保持上次设置。
2. 完整歌曲先分出人声和伴奏，已有干声直接分出主唱和和声。点击分离按钮即可单独回听和下载各轨，无需选择音色。也可以直接试听或生成整曲。选择歌声音色后，只对主唱换声和移调。
3. 在「混音设置」分别调整主唱、和声和伴奏。和声默认按原音量混入，静音后仍可单独回听和下载。外部伴奏偏移只影响伴奏。若导入的伴奏本身带和声，可静音分离出的和声，避免叠加。
4. 在「制作历史」切换原人声、原主唱、和声、转换主唱和混音。已完成的全长分轨可以复用于选段试听。仅改变和声音量或静音时可复用分轨和转换结果。

声部模式按主唱与背景人声分轨，轮唱时不同歌手可能都进入主唱轨。若已开启分离但模型被移除，制作会提示补齐模型或手动关闭分离，旧结果仍可回放。

## 按歌手提取

1. 在「人声处理方式」选「按歌手提取」。先找到原歌手单独演唱的位置，点「取当前播放位置」或输入「独唱起点（秒）」。系统从该处取最多 10 秒，至少需要 3 秒。选段试听时也可把参考放在选段以外。
2. 「原歌手参考」默认用当前音轨。尚未分轨时播放原曲，提取时先去伴奏。已有相同模型的整曲分轨时，直接回听分离后的人声。已有干声或整曲分离结果、且参考超过 10 秒时，可点「避开静音」寻找有声段。点「试听独唱片段」确认没有合唱或过重的混响。也可另选同一歌手的独唱干声。此参考不进入音色库。
3. 点「提取指定歌手」，在制作历史切换「指定歌手」「其余人声」「原唱人声」。检查轮唱、重叠句和高音拖尾。若有串音或漏字，换一段音域接近的独唱重试。模型按声音相似度估计，不能验证真人身份。
4. 在「演唱音色」选择要换成的音色，只有指定歌手会换声和移调。其余人声保留，可独立调节增益或静音。仅调音量时可复用分离和换声结果。

### 双人叠唱增强

在 ACappellaSet 环境中额外配置 `singer.duetDirectory`，指向本机可导入的 [UNMIXX 推理目录](https://github.com/jihoojung0106/unmixx/tree/8e750521b5942f4717656cac86a23cf0bd90dea5)。保留 `look2hear/models` 和 `ckpt/best.ckpt`，需能从 `look2hear.models` 导入 `UNMIXX`。权重 SHA-256 为 `edd8bd0782f85ebb8a6b26bec47808b3130d15c2ccd49c741d2ff5983cb6c359`。此项为可选本地实验，插件不分发它的代码或参数。上游未见单独明确的再分发许可，请自行核对使用条件。

只在「按歌手提取」生效。对双人重叠歌声尝试分别估计两条人声，再按参考相似度逐窗选轨，利用原频谱恢复立体声和高频。仅在两轨都有足够信号且音色有明显差别时，在本次任务内临时参考另一位演唱者的特征。短句交替时优先在低能量处切换。无法确定双人分轨时使用原有歌手条件提取。模型加载失败会中止任务。短促轮唱、相似音色、同一人的多次叠录或三人以上都可能串音。遇到这些情况可换参考、关闭增强或改用声部分离再比较。

### 本机引擎与会话工具

在 `realvoice home` 指向的资料库内为 `studio-engine.json` 增加 `singer` 对象。设置 `directory` 为 [ACappellaSet 源码目录](https://github.com/pting126/ACappellaSet/tree/856a4222ed81648ce14bf832af83bbb8fb2ed056)，按仓库的 `requirements-inference.txt` 安装推理依赖，并确保可导入 PyYAML。设置 `python` 为该环境的解释器，`model` 指向 [K6 full-remix 推理权重](https://huggingface.co/AcappellaSet/ACappellaSet-Models/blob/86178471adc963d91a6a0fa79cae03ba7cfbbb58/conditioned/enrollment/train-sk-full-remix/sisdr-v1/redimnet2-finetuned/step-0131000.pt)。以上均为绝对路径。`device` 可选 `cpu`（默认）或 `cuda`。可选的 `packages` 为额外依赖目录的绝对路径或最多四个路径的数组。修改后刷新工作室。

该权重为 161,878,741 字节，SHA-256 为 `893326c96ac17b9cfed1cd5126176763f6a0a525115e3322c9a701ef232a9e69`。只使用官方推理导出，插件不会下载或分发权重。ACappellaSet 贡献的权重适用 CC BY-NC 4.0，第三方参数另见[模型说明](https://huggingface.co/AcappellaSet/ACappellaSet-Models)。本地桥使用其歌手条件模型与 ReDimNet2，在原人声频谱上应用双轨功率掩码和短段相似度，按原相位重建。

`realvoice_models` 的 `studioModels` 返回 `singer` 可用状态。把 `singerId` 设为歌曲自身的 `sourceId` 或本库的独唱素材 ID，`singerStartMs` 指定起点。传空字符串关闭。与 `splitHarmony: true` 互斥。用 `othersDb`（−36 至 +12 整数）、`muteOthers` 调节其余人声。`singer` 和 `others` 分别是指定歌手与其余人声，`original` 为未拆分的人声。另选 `voiceId` 后，`vocal` 是换声后的指定歌手。

`realvoice_models` 的 `studio` 字段还会返回 `htdemucs`、`roformer`、`dereverb` 和 `duet` 是否可用。制作参数 `separator` 可选 `htdemucs`、`roformer`。用布尔值 `duet` 启用双人增强，`dereverb` 去原混响，`natural` 启用自然混音。`muteBed` 只静音混音里的伴奏。`reverb` 为 0 到 30 的整数。单独分轨可返回 `clean`，换声和混音不会覆盖原分轨。

## 本机环境

- 需要Node.js 22.13+ 的内置 SQLite 以及本机 FFmpeg、FFprobe。单个原件最多 500 MiB。音频须只有一条单声道或立体声音轨。纯音频按原件保存，视频只保存提取的 WAV。浏览器不能播放原始格式时可试听分轨。MP3 导出依赖 `libmp3lame`，空间混响使用 `afir`，混音峰值测量使用 `ebur128`。
- 工作室按模型分别检查可用物理内存和系统提交余量。CUDA 模型还会检查可用显存。内存接近启动要求时，工作室会在 10 秒内最多复查 3 次。可随时取消。若仍不足，请释放空闲模型或关闭不需要的应用，点「按原版本重试」。已完成的分轨可继续复用。
- HTDemucs 使用现有 [RealVoice 本机运行环境](./realvoice-runtime.md) 的 `acoustics.python` 和 `acoustics.directory`。模型目录需包含 `htdemucs.onnx`，Python 需安装 NumPy 和 ONNX Runtime。该模型应接受 44.1 kHz、343980 帧的立体声输入 `mix`，输出四轨 `stems`，人声在末轨。
- 主唱与和声分离复用 `acoustics` 的 Python、NumPy 和 ONNX Runtime，使用 CPU。将 [UVR-MDX Karaoke 2 权重](https://huggingface.co/TheDailyOWO/splitwave-models/blob/195447d741329f217f9d253fce6a22892c1a165f/mdx_kara_2.onnx) 保存为该目录下的 `UVR_MDXNET_KARA_2.onnx` 后点击刷新。文件应为 52,786,726 字节，SHA-256 为 `bf32e15105a09c0f7dddd2b67346146334d6f3ecb399ed7638eba2ab07cbf5f4`。使用已有干声时可单独安装该模型，无需 HTDemucs。分离使用 44.1 kHz，输出对齐作品采样率。插件不会自行下载模型。
- 只使用干声、伴奏和混音时无需安装歌声模型。要启用可选引擎，在 `realvoice home` 输出的目录下创建 `studio-engine.json`，按需保留以下任一节。把占位符换成本机绝对路径。仅使用你信任的代码和模型。

```json
{
  "roformer": {
    "python": "<Python 解释器>",
    "directory": "<Mel-Band RoFormer 根目录>",
    "device": "cuda"
  },
  "singer": {
    "python": "<Python 解释器>",
    "directory": "<ACappellaSet 仓库>",
    "model": "<K6 权重文件>",
    "duetDirectory": "<可选的 UNMIXX 目录，不用时删除此字段>",
    "device": "cuda"
  },
  "soulx": {
    "python": "<Python 解释器>",
    "directory": "<SoulX-Singer 仓库>",
    "device": "cuda",
    "steps": 32,
    "version": "1"
  },
  "seed": {
    "python": "<Python 解释器>",
    "directory": "<Seed-VC 仓库>",
    "device": "cuda",
    "steps": 30,
    "version": "1"
  },
  "rvc": {
    "python": "<Python 解释器>",
    "directory": "<RVC 仓库>",
    "device": "cpu",
    "models": [
      { "id": "my-voice", "name": "我的歌声", "model": "<模型.pth>", "index": "<检索文件.index>" }
    ]
  }
}
```

`device` 支持 `cpu` 和 `cuda`，默认 CPU。可选的 `packages` 指向额外的 Python 依赖目录。RVC 的 `index` 可省略。更新环境、依赖或权重后应修改相应引擎的 `version` 并重新选择样本和引擎。打开歌曲翻唱页或点「刷新」只检查配置与本地文件，实际推理在提交任务后执行。不会在推理时下载模型。

### 可选的 Mel-Band RoFormer

`roformer.directory` 指向 [Music Source Separation 推理代码](https://github.com/ZFTurbo/Music-Source-Separation-Training/tree/7782c264f1b8bd038835883ea6f3d0b20ae52c2c) 的根目录，保留 `models/bs_roformer` 包。以下权重直接放在该根目录，按需准备。两个功能独立检测。

| 功能 | 文件与来源 | SHA-256 |
| --- | --- | --- |
| 人声与伴奏 | [MelBandRoformer.ckpt](https://huggingface.co/KimberleyJSN/melbandroformer/tree/ac9b0614ab3cd7f77219e18ba494dfd93956c348) | `87201f4d31afb5bc79993230fc49446918425574db48c01c405e44f365c7559e` |
| 去原混响 | [dereverb_mel_band_roformer_anvuew_sdr_19.1729.ckpt](https://huggingface.co/anvuew/dereverb_mel_band_roformer/tree/cef05ad2b5b3145ea5c149d3ad5d1f8439b34d06) | `9262877b87e9ebb0fb808a456b0a411fa677f5df31c8383c1254af531c078970` |

本机实测的额外依赖为 `beartype==0.14.1`、`rotary-embedding-torch==0.3.5`、`einops==0.8.1`。解释器还需能加载 PyTorch、torchaudio 和 NumPy。PyTorch 需支持 `load_state_dict(assign=True)` 和 `torch.load(weights_only=True)`。模型使用 44.1 kHz 立体声分窗处理。插件在推理前校验指定权重，不能只将其他检查点改名。使用和分发前请分别核对上游许可。

### SoulX-Singer-SVC

沿用 [SoulX-Singer 的 SVC 推理流程](https://github.com/Soul-AILab/SoulX-Singer/blob/main/cli/inference_svc.py) 和同仓库的 RMVPE 提取器。桥进程直接构建 SoulXSingerSVC，严格加载本地权重。CUDA 直接使用半精度参数，梅尔频谱计算保持单精度。参考歌声和待换声的干声分别输入。保留原音高走势，只应用面板指定的八度偏移。无需 MIDI、歌词、Gradio 服务或上游的分离模型。

| 仓库根目录下的位置 | 权重来源 | 文件 |
| --- | --- | --- |
| `pretrained_models/SoulX-Singer` | [Soul-AILab/SoulX-Singer](https://huggingface.co/Soul-AILab/SoulX-Singer) | `model-svc.pt` |
| `pretrained_models/SoulX-Singer-Preprocess/rmvpe` | [Soul-AILab/SoulX-Singer-Preprocess](https://huggingface.co/Soul-AILab/SoulX-Singer-Preprocess) | `rmvpe.pt` |
| `pretrained_models/hf_cache` | [openai/whisper-base](https://huggingface.co/openai/whisper-base) | 标准 Hub 缓存内的 `config.json`、`preprocessor_config.json` 和 `model.safetensors` 或 `pytorch_model.bin` |

其中 `hf_cache` 是 Hugging Face 的 `cache_dir`。保留 `models--openai--whisper-base/refs/main` 及其对应的 `snapshots/<revision>`。普通歌声合成权重 `model.pt` 和少步版 `model-svc-mf.pt` 不适用于此配置。默认 32 步，CUDA 采用半精度。模型产生 24 kHz 单声道人声，混音前按作品采样率对齐。

### Seed-VC v1

目前适配仓库根目录的 `inference.py`，使用带 F0 的 44.1 kHz 歌声模型，保留原歌的音高走势。请提前在同一运行环境中准备以下标准 Hugging Face 缓存。每个仓库需要 `refs/main` 和对应的 `snapshots/<revision>`，预检检查文件是否存在以及已知权重大小。缓存布局或版本不符时面板会提示。

| 缓存目录 | 仓库 | 文件 |
| --- | --- | --- |
| `checkpoints` | Plachta/Seed-VC | `DiT_seed_v2_uvit_whisper_base_f0_44k_bigvgan_pruned_ft_ema_v2.pth`、`config_dit_mel_seed_uvit_whisper_base_f0_44k.yml` |
| `checkpoints` | lj1995/VoiceConversionWebUI | `rmvpe.pt` |
| `checkpoints` | funasr/campplus | `campplus_cn_common.bin` |
| `checkpoints/hf_cache` | nvidia/bigvgan_v2_44khz_128band_512x | `bigvgan_generator.pt`、`config.json` |
| `checkpoints/hf_cache` | openai/whisper-small | `model.safetensors` 或 `pytorch_model.bin`、`config.json`、`preprocessor_config.json` |

这两种引擎可使用独立环境，或通过各自的 `packages` 隔离不同版本的依赖。本机验证使用 Python 3.10、PyTorch 与 torchaudio 2.11.0+cu128、NumPy 1.26.4、librosa 0.10.2、soundfile 0.13.1。SoulX 另用 transformers 4.41.2、tokenizers 0.19.1 和 OmegaConf 2.3.0。Seed-VC 使用 transformers 4.57.6。此处只列验证所用的主要依赖，完整环境按各项目说明准备。

预检只核对本地入口、必要文件和已知权重大小。推理始终离线。遇到未就绪提示时补齐对应引擎的文件并刷新，另一个就绪引擎仍可使用。替换模型、改动步数或设备后，旧音色会标记为不可用，需要重新选择样本和引擎。不会自动切换到其他引擎。已生成的正式混音仍可回听。

### RVC

要求 `infer/cli.py` 导出接受参数列表的 `main(argv)`，支持 `--model`、`--input`、`--output`、`--pitch`、`--f0-method rmvpe`、`--format wav`、`--index-rate`、`--overwrite` 和可选的 `--index`。请事先在该安装目录准备所需基础模型。旧版独立 RVC 配置和训练记录不会自动导入。

## 历史和权限

- 工作台和 [MCP 工具](./mcp.md) 共用同一资料库。在 DSH 侧栏点击导入即可复制当前会话的音频附件。可按版本停用或恢复翻唱。移除样本会中断关联制作并使相关版本失效。已生成的正式混音、导入的原件和用户自行管理的模型仍保留。
- 「保存草稿」会创建一个版本。素材和设置不变时，试听、调整试听范围或生成整曲沿用同一版本。其他页面已更新作品时，可选择「放弃修改并载入新版」或把当前修改「另存为新作品」。同名作品可按名称后的短编号区分。
- 制作只读取提交时的版本。历史中可按原版本重试失败或中断任务，或「复用设置」为新作品。关闭页面后本机服务 继续制作。重启不会自动重跑。待换声片段接近无声时，可先检查是否选到前奏、选错歌手或两声道相消。内存或显存不足时可释放闲置模型，重试会复用已完成且仍有效的分轨。当前界面显示最近 100 个制作任务，旧记录仍在磁盘上。
- `realvoice_library` 可查询本库素材、工程和任务。导入用 `realvoice_import`，分轨用 `realvoice_separate`，试听和整曲用 `realvoice_cover` 的 `preview` 和 `full`。按已存版本制作时同时提供 `projectId` 和最新 `revision`。如需改参数，在工作台另存设置，或传 `sourceId` 新建制作。
- `realvoice_align` 接受同一资料库的完整歌曲 `sourceId` 和同版伴奏 `bedId`，将返回的 `offsetMs` 用于试听或整曲。
- Agent 新建换声任务时将音色档案或具体版本的 ID 传给 `voiceId`。查询或取消任务用 `realvoice_task` 的 `kind=studio`。`realvoice_export` 接受输出音轨的 `assetId` 或需要打包的 `taskId`。
- `realvoice_models` 返回 `harmony` 可用状态。用 `splitHarmony: true` 启用分离，`harmonyDb` 为 −36 至 +12 的整数，`muteHarmony` 仅影响混音。任务结果中的 `lead` 为原主唱，`harmony` 为原和声，`original` 仍为完整人声，`vocal` 为转换后的主唱。已有干声开启分离后也支持 `separate`。

## English quick start

To change only the lead singer, put the pinned UVR-MDX Karaoke 2 model listed above in the `acoustics.directory` folder as `UVR_MDXNET_KARA_2.onnx` and refresh. A new full song uses **分离主唱与和声** when available. For isolated vocals, select it explicitly. Only the lead goes through conversion. Adjust or mute the original backing vocals under **混音设置**, and audition or download aligned tracks from **制作历史**. The model cannot reliably distinguish alternating singers by identity.

Open **歌曲翻唱**. Choose **完整歌曲** for audio or a single-soundtrack video, or **已有干声** for a separate vocal. In **提取设置**, select an installed separator and optionally remove room reflections. Use **按歌手提取** with a 3–10 second source solo to isolate a singer. The optional **双人叠唱增强** targets overlapping duets. Always audition the two outputs, especially when the singers sound alike.

Use **混音设置** for track levels, backing offset and room sound. A positive offset delays the backing track. With a full song and an external backing from the same recording, **自动对齐同版伴奏** estimates a fixed offset within ±60 seconds. Ambiguous matches and a mix reset keep the current offset. Switch between **原伴奏** and **外部伴奏** in the result to check alignment. **静音伴奏** leaves the backing out of the mix while keeping its WAV. **自然混音** follows the source dynamics during conversion. Select **调整试听范围** to preview up to 30 seconds. **生成整曲** renders the full stereo WAV. Export the mix as a 320 kbps MP3 or use **全部分轨 ZIP** for all the aligned WAV files in the selected result. Mixes reserve true-peak headroom, including solo exports. Use FFmpeg with the `ebur128` filter and FFprobe.

For local singing conversion, configure `soulx` (SoulX-Singer-SVC), `seed` (Seed-VC v1, 44.1 kHz F0 model) or a compatible `rvc` checkout in `studio-engine.json`. Use absolute paths and prepare the offline files listed above. Under **歌曲翻唱 → 提取音色**, save a 3–20 second solo sample to a new or existing voice. Select a voice to render the full song directly. Singing clips take priority over reading clips. Previewing is optional. Projects stay in the selected shared library and completed mixes remain available after disabling a version.

Previews and full renders reuse the current revision when the mix and sources stay the same. Saving a draft explicitly creates a revision. If another editor saved changes first, load the latest version or save your edits as a new project. To continue from chat, pass the saved `projectId` and latest `revision` to `realvoice_cover` with `mode` set to `preview` or `full`. The saved project must have an available voice. For a new cover, pass `sourceId`, `voiceId` and `mode`. Choose **保留原声** in the workbench to mix without conversion. Short previews may use up to ten seconds of surrounding audio for analysis. Playback and downloads are trimmed to the selected range. When available, a matching full mix takes precedence so the preview retains the same reverb and gain.
