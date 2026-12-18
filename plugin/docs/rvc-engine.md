# RVC 翻唱、分离与歌声训练

RealVoice 通过 Python 桥调用用户已有的 RVC 安装。插件本身不打包 RVC WebUI、Python、PyTorch、HuBERT、RMVPE、pymss 权重或训练底模，也不会把音频、模型路径或凭证写进安装包。

当前支持四项本地任务：

- 人声/伴奏分离：调用 RVC 仓库里的 `tools/pymss_webui.py` 和 pymss 权重。
- 去混响：同一套 pymss 桥，输出干声与混响两条音轨。
- 歌曲翻唱：调用 `infer/cli.py` 做歌声转换，可选与原伴奏混音。
- 歌声模型训练：依次执行切分、F0、HuBERT、模型训练和索引训练，产出 `.pth` 与 `.index`，作为 `singing-vc` 能力版本写入音色库，不会污染文本合成。

## 前提

建议使用 Windows x64，并准备一个已经能独立运行 RVC WebUI 的环境。RVC 根目录至少应包含：

```text
infer/cli.py
tools/pymss_webui.py
train/preprocess.py
train/dataset/extract_f0.py
train/dataset/extract_hubert_feature.py
train/train.py
train/train_index.py
assets/hubert_base/pytorch_model.bin
assets/rmvpe/rmvpe.pt
assets/pymss_weights/<pymss models and configs>
assets/pretrained_v2/f0G48k.pth
assets/pretrained_v2/f0D48k.pth
assets/pretrained_v2/f0G32k.pth
assets/pretrained_v2/f0D32k.pth
assets/pretrained/f0G40k.pth
assets/pretrained/f0D40k.pth
logs/mute/0_gt_wavs/mute48k.wav
logs/mute/3_feature768/mute.npy
logs/mute/2a_f0/mute.wav.npy
logs/mute/2b-f0nsf/mute.wav.npy
```

训练还需要对应的 `mute32k.wav`、`3_feature256/mute.npy` 以及 v1 训练配置。缺少哪一项时，设置页的「资产检查」和「训练配置检查」会列出来；不会在后台静默换成另一套模型。

## 在面板里配置

打开 **设置 → 翻唱**：

1. 填写 RVC 根目录，例如 `D:\RVC-WebUI`。
2. 填写 Python 解释器；留空时自动尝试 `py -3.12`、`py -3.11`、`py -3.10`、`py -3`、`python`。
3. 选择设备。`cuda:0` 会在启动 RVC 前设置对应的 `CUDA_VISIBLE_DEVICES`；`cpu` 会隐藏 CUDA；`dml` 会隐藏 CUDA 并把 `--dml` 传给上游配置。
4. 设置任务超时。分离、翻唱默认沿用该超时，训练至少保留 36 分钟。

引擎配置保存在 bootstrap 数据根下的 `rvc-engine.json`：

```json
{
  "rvcRoot": "D:\\RVC-WebUI",
  "python": "D:\\Python310\\python.exe",
  "device": "cuda:0",
  "timeoutMinutes": 45
}
```

有效的插件内联 `rvc` 配置优先于文件；此时设置页只读。

## 模型目录

模型目录与引擎配置独立保存，文件为 bootstrap 数据根下的 `rvc-model-dir.json`：

```json
{
  "modelDir": "E:\\rvc-models",
  "previousModelDir": "D:\\rvc-models"
}
```

默认目录是 `<bootstrap>/rvc-models`。训练完成时，插件把 RVC 自己导出的 `.pth` 和 `.index` 复制到该目录，再在 `voices.json` 中登记歌声音色版本。RVC 自带的 `assets/weights` 仍可被扫描和显式使用。

修改模型目录时可勾选「保存时把已有 RVC 模型迁移到新目录」。迁移规则：

- 目标已存在同名文件时不覆盖，记为 `skipped`。
- 复制或移动失败时不删除源目录，记为 `failed`。
- 只有所有条目成功后才删除源目录。
- 部分迁移后仍可使用旧目录中的音色；设置页会显示冲突和失败明细。

迁移不会移动 `voices.json`。音色库始终位于用户级 bootstrap 根，切换录音目录不会影响它。

## 工作流

1. 在「人声分离」页上传歌曲、干声或配乐。
2. 选择分离模型或去混响模型，生成两条音轨；产物保留源采样率。
3. 在「歌曲翻唱」页选择干声、可选伴奏和支持 `singing-vc` 的音色版本，设置变调、F0 方法、索引比例和保护比例。
4. 训练样本优先使用去伴奏、去混响后的干净干声，建议总时长 5–30 分钟；训练面板可选择 v1/v2、采样率、轮数、batch size、保存间隔、F0 方法和 GPU。
5. 训练完成先出现候选版本，不覆盖当前启用版本；在「音色库」里试听后手动切换。

同一个 Host 同时只运行一个 RVC 重任务。任务可以取消；宿主重启后，遗留的 `running` 记录会显示为 `interrupted`。

## 会话工具

主会话工具名为 `audio_workbench_rvc`。常用动作：

| 动作 | 作用 |
| --- | --- |
| `status` | 查询 RVC 配置、能力、缺失资产、模型和设备。 |
| `media` | 列出当前会话的 RVC 素材 ID。 |
| `voices` | 列出有可用 `singing-vc` 版本的音色。 |
| `separate` / `dereverb` | 提交分离或去混响任务。 |
| `cover` | 提交翻唱任务，可指定伴奏和音色版本。 |
| `train` | 用当前会话素材提交训练任务。 |
| `task` | 查询或取消任务。 |
| `select-voice` | 切换当前歌声音色版本。 |

提交任务后使用返回的 `taskId` 查询；完成后结果里会有试听和下载 URL，训练任务还会返回候选 `voiceId` / `versionId`。

## 排障

- **Python 能启动但探测失败**：确认解释器里安装了上游 RVC 的依赖，尤其是 `torch`、`soundfile`、`librosa`、`faiss` 和 pymss 所在环境；不要把系统 Python 与 RVC 的虚拟环境混用。
- **分离缺少模型**：检查 `assets/pymss_weights` 中的 `.ckpt` 和 `.yaml` 文件名是否与设置页列出的键一致。
- **翻唱缺少索引**：索引不是必需，但没有索引时会把索引混合比例降为 0。索引文件名应包含模型名，或与模型放在同一目录。
- **训练立刻失败**：先看「训练配置检查」。`v2` 只支持 `32k/48k`；`v1` 使用 40k 或 48k 底模。还需完整的 mute 样本和对应特征目录。
- **显存不足**：同一时间只运行一个 RVC 任务；训练降低 batch size，翻唱关闭伴奏混音先导出干声，或在设置里改用 CPU/DirectML。
- **路径有空格**：Python 字段要写带引号的完整路径，例如 `"C:\Program Files\Python310\python.exe"`。

桥接日志会脱敏 RVC 根目录，但训练或分离失败时仍可能包含上游输出。插件不把日志写入安装包。
