# 文本合成引擎配置

## 选择合成方式

在「语音合成」选择可用的引擎、音色和语速。MCP 的 `realvoice_synthesize` 默认使用 Piper。DSH 的「DSH 语音」可以独立设置宿主朗读和语音对话。V5 Turbo 使用[本机运行环境](./realvoice-runtime.md)。

| 提供方 | 配置和使用范围 |
| --- | --- |
| `v5turbo` | 本机 GPT-SoVITS V5 Turbo。使用本机预置或音色库中的可用朗读样本。 |
| `system` | Windows 自带的 System.Speech 桌面音色，离线合成。系统安装哪些声音，就提供哪些选项。请按台词语言选音色。 |
| `configured` | 本机命令行或兼容 OpenAI 语音接口的 HTTP 服务，沿用 `tts-engine.json` 和普通自定义音色库。配置后按引擎名称显示。 |
| `piper` | 本机轻量语音合成，使用已安装的音色。 |
| `indextts` | 使用在音色库为 IndexTTS 2.5 启用的参考音色。 |

MCP 的 `provider` 接受 `piper`、`v5turbo`、`indextts`、`system`，也可传 `realvoice_models` 中标记 `mcp: true` 的本机合成模型 ID。手动命令登记项和 `configured` 在工作台选择。DSH 云端语音由宿主管理，使用时直接向所选服务发送音频或文字，可能产生费用。

## 音色库与参考音色

打开「音色库」，展开引擎名称可以查看预置和已保存的自定义音色。已启用的参考音色可以在对应引擎的音色列表中选择。点击「用于合成」可将音色与引擎一起带到语音合成。

1. 准备自己或已明确获授权的清晰人声。选择一段连续 3 至 10 秒、没有伴奏和其他人说话的独白，先导入「录音与分析」。可以先完成转写和校对。
2. 打开「音色库 → 添加朗读」，也可在已有音色下点「补充朗读」。选择来源和时间，完整回听片段，填入名称、语种和准确原话。转写预填包括相交段落的完整文本，请核对首尾。保存后即可在兼容的引擎中使用。
3. 如需比较，在同一张卡片上点各引擎的「试听」。各版使用相同例句和语速，点「重播」可直接切换。页面只为当前音色临时保留试听，离开后释放，不写合成历史。未配置的引擎可点「配置模型」查看[本机 V5 Turbo](./realvoice-runtime.md)或 [IndexTTS 2.5](./model-runtimes.md) 的准备方法，无需重新录入样本。
4. 点「用于合成」即可选择音色和引擎。V5 Turbo 可设为默认配音，两个引擎都可用于制作和多角色配音。各客户端按引擎和音色 ID 选用。
5. 「停用」只影响所选引擎，点「恢复」即可重新使用。「移除」会停用这份样本在所有引擎中的使用并删除样本和原话，保留源录音和既有成品。默认音色失效时需要重新选择。

中文、英语和日语样本可在两个引擎间复用。粤语、韩语目前使用 V5 Turbo，西班牙语、阿拉伯语使用 IndexTTS 2.5。每段朗读只在 `references/<id>/` 保存一次。同一档案可有多段朗读和歌唱样本。旧音色保留原有启用状态。[翻唱](./studio.md)优先选择歌唱样本。没有歌唱样本时，直接复用朗读样本。歌唱素材不自动用于朗读。

## 多角色配音

选择「多角色对话」。输入 2 至 40 行台词，每行使用一个角色和一句台词，例如下方两行。角色名最多 40 字，总台词长度受引擎限制。

```text
主持人：要先听重点吗？
同伴：好，先说今天需要确认的地方。
```

各角色可单独选音色，行间停顿可调。整段使用同一引擎和模型，输出应为采样率与声道数一致的 16 位 PCM WAV。成功后合并为一个文件，中途出错或取消会清除临时音频。

## 配置自定义引擎

1. 打开「模型管理 → 语音合成 → 接入合成引擎」。已配置时，点「编辑合成引擎」。可填写引擎名称（`label`，最多 40 个字符）。留空时使用检测到的引擎名、模型名或接入方式。当前可保存一个外部合成服务。
2. 选择「HTTP 语音服务」并填写服务地址和所需的 API Key。地址可以是 `http://127.0.0.1:8000` 或 `http://127.0.0.1:8000/v1`。使用本地桥时，选择「本地命令行」，填写可执行文件和参数。每行填写一个参数，带空格的路径可以直接输入。
3. HTTP 服务需填写服务支持的音色 ID，每行一个。本地桥可以通过探测返回音色。服务提供的模型会自动列出，也可以逐行填写补充模型 ID。默认模型可以留空自动选择，或从检测到的模型中选定。
4. 点「保存并检测」。检测结果会显示在「模型管理」中，回到「语音合成」页即可选择模型和音色。HTTP 服务提供其他健康检查端点时，可在「检测选项」中填写路径。服务没有探测端点时，可以勾选「跳过连接检测」，并手动填写模型和音色。

合成引擎配置位于 `realvoice home` 输出目录下的 `tts-engine.json`。工作台的「模型管理」提供配置入口，保存前请核对服务地址与数据去向。

下方的 JSON 示例适合手动配置和设置高级选项。手动修改后点「重新检测」即可加载。有效的插件内联 `tts` 仍优先，在「模型管理」中显示为只读。使用远程地址时，合成文本会发往该服务。

## command 模式

适合由一个 Python 桥接进程包装 GPT-SoVITS、CosyVoice 等本地引擎：

```json
{
  "mode": "command",
  "label": "本地 GPT-SoVITS",
  "command": "python",
  "args": ["D:\\tools\\dsh-tts-bridge.py"],
  "cwd": "D:\\tools",
  "model": "base-v1",
  "models": ["base-v1", "expressive-v2"],
  "maxTextLength": 2000,
  "speeds": [0.85, 1, 1.15],
  "voices": [
    { "id": "narrator", "name": "旁白", "language": "zh", "description": "普通话女声" }
  ]
}
```

进程由 Host 直接启动，不经过 shell。每次调用向 stdin 写入一行 JSON，从 stdout 读取 JSON 行，日志请写 stderr。

探测请求：

```json
{"action":"probe"}
```

期望最后输出：

```json
{"ok":true,"engine":"gpt-sovits","version":"2.0","defaultModel":"base-v1","models":["base-v1","expressive-v2"],"voices":[{"id":"narrator","name":"旁白","language":"zh"}]}
```

`model` 是默认模型，`models` 是可切换的模型列表；探测结果会与配置合并。界面会显示模型下拉框并把选中的模型写进每次合成记录。

合成请求：

```json
{
  "action": "synthesize",
  "text": "要合成的文字",
  "voice": "narrator",
  "voiceVersion": "可选，音色版本 ID",
  "model": "base-v1",
  "speed": 1,
  "format": "wav",
  "output": "D:\\...\\合成记录.part.wav"
}
```

桥接进程把 WAV 写到 `output`，可以输出多行进度：

```json
{"phase":"synthesizing","progress":0.45}
```

最后输出 `{"ok":true}`；失败时输出 `{"ok":false,"message":"原因"}` 并以非零状态退出。WAV 需为 RIFF/WAVE，采样率和声道数不限；Host 会读取时长并在校验后改为正式文件名。

## http 模式

适合已经运行、提供 OpenAI 兼容语音接口的本地服务：

```json
{
  "mode": "http",
  "label": "本地语音服务",
  "baseUrl": "http://127.0.0.1:8000",
  "healthPath": "/v1/models",
  "model": "tts-1",
  "models": ["tts-1", "tts-1-hd"],
  "voices": [
    { "id": "alloy", "name": "默认音色", "language": "zh" }
  ]
}
```

Host 默认请求 `GET /v1/models` 判断服务是否可用，并读取返回中的模型 ID。配置了 `healthPath` 时，Host 将其附加到 `baseUrl` 后检测。配置里的 `model` 优先作为默认模型，留空时会选用配置或探测提供的首个模型。只有两处都未提供模型时，HTTP 适配层才使用兼容默认值 `tts-1`。合成页显示合并后的模型列表，并把所选模型写入请求。

```json
{"model":"tts-1-hd","input":"文字","voice":"alloy","speed":1,"response_format":"wav"}
```

响应必须是 WAV 字节。需要鉴权时在配置里填写 `apiKey`，Host 使用 `Authorization: Bearer` 发送。如果本地服务没有 `/v1/models` 之类的健康检查端点，可以设置 `"skipProbe": true`，界面会直接认为引擎已配置可用；真正的错误会在合成时显示。

## 模型、音色与数据

可用模型来自配置、探测结果或健康检查接口返回的模型列表。Host 只接受列表中的模型 ID。预置音色来自 `voices` 或探测结果。音色 `id` 不要包含空格或斜杠，建议使用 `narrator`、`alloy` 这类短标识。显示名称放在 `name` 里。自定义音色放在用户级 `voices.json`，结构为 `{schemaVersion, voices:[{id,name,language,currentVersionId,versions:[...]}]}`。合成记录统一存放在工作台资料库的 `tts/` 目录，并保存创建时使用的模型、音色和版本。切换录音目录不会移动音色库。

短样本参考合成与普通自定义音色各自管理。音色库中的自定义版本需要声明 `tts` 能力，才能用于合成。
