# GPT-SoVITS V5 Turbo

按[本机运行环境](../../../docs/realvoice-runtime.md)准备已验证的源码、权重、G2PW、语种检测和 NLTK 文件。需要能直接调用的 [V5 推理桥](../../../tools/tts/v5turbo.py)。`tts.source` 指向含有 `tools/portable_runtime.py` 和 `GPT_SoVITS` 的源码根目录。使用独立解释器。已验证 `librosa==0.10.2`、`soundfile==0.13.1`、`onnxruntime==1.23.2`。加载模型前检查 `-I` 模式下的依赖导入。

在生效配置的 `tts` 对象中填写 `python`、`source`、`device`、`playback` 和 `voices`。路径相对 `root`。设备可选 `auto`、`cpu` 或 `cuda`，分块模式建议 `semantic`。共享显卡可用 `auto`，详见[运行环境说明](../../../docs/realvoice-runtime.md)。保留已有有效音色。无可用音色时，使用许可允许的本机合成演示音频或已获授权的参考音频，记录真实来源。不要擅自选用会话录音、伪造授权或覆盖用户音色。

每个测试预置需要唯一的 `id`、`name`、`language`、相对路径 `file`、逐字准确的 `prompt` 和 WAV 文件的 `sha256`。音频限 3 至 10 秒且不超过 4,000,000 字节。使用单声道 PCM16。`authorized` 可省略，旧预置标为 `false` 时仍不可用。若无法获得授权样例，报告缺少音色，勿将接入标记为成功。

从 SKILL.md 所在目录执行下方命令，把最后两项换成共享资料库目录和授权测试音色 ID。

```text
node scripts/check.mjs v5turbo "BOOTSTRAP" "VOICE_ID"
```

检查会在内存中合成固定的中文短句，验证 48 kHz 单声道 WAV 和非静音样本。在共享工作台「语音合成」试听。DSH 的原生朗读在插件「DSH 语音」中选择。
