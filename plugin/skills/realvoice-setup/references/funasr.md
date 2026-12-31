# FunASR 本机识别

安装与 [识别桥](../../../tools/asr/managed_asr.py) 和 [推理代码](../../../tools/asr/funasr_core.py) 兼容的依赖。已测 `funasr==1.4.29`、`modelscope==1.40.3`、`peft==0.17.1`、`soundfile==0.13.1`。使用本地模型目录，保留模型仓库内的配置、词表及相对路径。推理无需开启远程代码。

以下是新建 Paraformer 配置的示例。配置 Nano 时把 `paraformer` 键换成 `nano`。已有的另一个键应保留。

```json
{
  "version": 1,
  "root": "D:/Models/RealVoice",
  "asr": {
    "paraformer": {
      "python": "asr/venv/Scripts/python.exe",
      "directory": "asr",
      "device": "cpu"
    }
  }
}
```

`device` 取 `auto`、`cpu` 或 `cuda`。共享显卡可用 `auto`，首次加载按可用显存选择设备。预留量见[运行环境说明](../../../docs/realvoice-runtime.md)。下表位置相对 `directory`。同一份模型目录可包含两个 ID，只下载当前任务缺少的资源。

| 任务 | 目录 | 仓库 |
| --- | --- | --- |
| 两种识别都需要 | `models/vad` | [iic/speech_fsmn_vad_zh-cn-16k-common-pytorch](https://modelscope.cn/models/iic/speech_fsmn_vad_zh-cn-16k-common-pytorch) |
| paraformer | `models/paraformer` | [iic/speech_seaco_paraformer_large_asr_nat-zh-cn-16k-common-vocab8404-pytorch](https://modelscope.cn/models/iic/speech_seaco_paraformer_large_asr_nat-zh-cn-16k-common-vocab8404-pytorch) |
| paraformer | `models/punc` | [iic/punc_ct-transformer_cn-en-common-vocab471067-large](https://modelscope.cn/models/iic/punc_ct-transformer_cn-en-common-vocab471067-large) |
| nano | `models/nano` | [FunAudioLLM/Fun-ASR-Nano-2512](https://modelscope.cn/models/FunAudioLLM/Fun-ASR-Nano-2512) |

每个所需目录应直接含有 `model.pt`。Nano 同时需要 `multilingual.tiktoken` 和 `Qwen3-0.6B` 的配置与分词文件。装好后，从 SKILL.md 所在目录运行目标命令，将 BOOTSTRAP 换成共享资料库的绝对路径，TEST.wav 换成合成测试样例的绝对路径。测试 WAV 使用有清晰语音的 16 kHz 单声道 PCM16，例如用系统本地语音合成。

```text
node scripts/check.mjs paraformer "BOOTSTRAP" "TEST.wav"
node scripts/check.mjs nano "BOOTSTRAP" "TEST.wav"
```

检查程序会调用本机转写并核对非空文本和毫秒时间段。界面入口为「听写」与「录音与分析」。
