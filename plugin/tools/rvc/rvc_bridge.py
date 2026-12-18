"""Local RVC bridge for the DSH audio workbench.

The bridge is intentionally small and stateless. It is started by the plugin
Host inside a user-provided RVC checkout and receives one JSON request on
stdin. Progress and the final result are written as NDJSON on stdout.

No model weights, audio samples, interpreter paths, or credentials are bundled
with the plugin. The bridge only orchestrates the RVC installation that the
user configured in the panel.
"""

from __future__ import annotations

import argparse
import contextlib
import importlib.util
import json
import math
import os
import re
import signal
import shutil
import subprocess
import sys
import threading
import time
import traceback
import uuid
from pathlib import Path


REAL_STDOUT = sys.stdout
MAX_LOG_TAIL = 6000
AUDIO_EXTENSIONS = {".wav", ".flac", ".mp3", ".m4a", ".ogg", ".opus", ".aac", ".wma", ".mp4", ".mkv", ".webm"}
CURRENT_CHILD = None
CURRENT_CHILD_LOCK = None
PYMSS_MODELS = {
    "vocals": {
        "label": "去伴奏",
        "id": "vocals-bs-roformer-368",
        "file": "model_bs_roformer_ep_368_sdr_12.9628.ckpt",
        "config": "model_bs_roformer_ep_368_sdr_12.9628.yaml",
    },
    "vocals-aggressive": {
        "label": "去伴奏（激进）",
        "id": "vocals-bs-roformer-317",
        "file": "model_bs_roformer_ep_317_sdr_12.9755.ckpt",
        "config": "model_bs_roformer_ep_317_sdr_12.9755.yaml",
    },
    "dereverb": {
        "label": "去混响",
        "id": "dereverb-less-aggressive-18.8050",
        "file": "dereverb_mel_band_roformer_less_aggressive_anvuew_sdr_18.8050.ckpt",
        "config": "dereverb_mel_band_roformer_anvuew.yaml",
    },
    "dereverb-aggressive": {
        "label": "去混响（激进）",
        "id": "dereverb-anvuew-19.1729",
        "file": "dereverb_mel_band_roformer_anvuew_sdr_19.1729.ckpt",
        "config": "dereverb_mel_band_roformer_anvuew.yaml",
    },
}


def emit(value: dict) -> None:
    REAL_STDOUT.write(json.dumps(value, ensure_ascii=False) + "\n")
    REAL_STDOUT.flush()


def progress(phase: str, value: float, message: str = "") -> None:
    try:
        ratio = max(0.0, min(1.0, float(value)))
    except Exception:
        ratio = 0.0
    payload = {"event": "progress", "phase": phase, "progress": ratio}
    if message:
        payload["message"] = str(message)[:500]
    emit(payload)


def read_request() -> dict:
    raw = sys.stdin.read()
    if not raw.strip():
        raise ValueError("请求为空")
    value = json.loads(raw)
    if not isinstance(value, dict):
        raise ValueError("请求必须是 JSON 对象")
    return value


def safe_text(value, limit=500) -> str:
    if value is None:
        return ""
    return re.sub(r"\s+", " ", str(value)).strip()[:limit]


def sanitize_error(value: str, root: Path | None = None) -> str:
    text = safe_text(value, 1800)
    if root:
        text = text.replace(str(root), "<rvc>")
    return text


def apply_device_environment(device: str) -> None:
    """Apply the selected device before Torch or RVC modules are imported."""
    value = safe_text(device or "auto", 40).lower()
    if value in ("dml", "directml"):
        os.environ["CUDA_VISIBLE_DEVICES"] = ""
        return
    if value == "cpu":
        os.environ["CUDA_VISIBLE_DEVICES"] = ""
        return
    if value == "cuda":
        os.environ["CUDA_VISIBLE_DEVICES"] = "0"
        return
    match = re.fullmatch(r"cuda:(\d{1,2})", value)
    if match:
        os.environ["CUDA_VISIBLE_DEVICES"] = match.group(1)


@contextlib.contextmanager
def clean_rvc_argv(device: str):
    """Keep the bridge's own argparse flags away from upstream Config()."""
    original = sys.argv[:]
    sys.argv = [sys.argv[0]]
    if safe_text(device or "auto", 40).lower() in ("dml", "directml"):
        sys.argv.append("--dml")
    try:
        yield
    finally:
        sys.argv = original


def setup_rvc(root: Path) -> None:
    root = root.resolve()
    if not root.is_dir():
        raise FileNotFoundError(f"RVC 根目录不存在：{root}")
    os.chdir(root)
    for entry in (str(root), str(root / "tools")):
        if entry not in sys.path:
            sys.path.insert(0, entry)
    os.environ.setdefault("RVC_ROOT", str(root))
    os.environ.setdefault("weight_root", str(root / "assets" / "weights"))
    os.environ.setdefault("index_root", str(root / "logs"))
    os.environ.setdefault("outside_index_root", str(root / "assets" / "indices"))
    os.environ.setdefault("rmvpe_root", str(root / "assets" / "rmvpe"))
    os.environ["weight_pymss_root"] = str(root / "assets" / "pymss_weights")
    os.environ.setdefault("PYTHONIOENCODING", "utf-8")


def terminate_process_tree(process) -> None:
    """Stop an RVC child and the workers it may have spawned."""
    if process is None or process.poll() is not None:
        return
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/PID", str(process.pid), "/T", "/F"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,
                check=False,
            )
        else:
            try:
                os.killpg(os.getpgid(process.pid), signal.SIGKILL)
            except (ProcessLookupError, PermissionError, OSError):
                process.kill()
    except Exception:
        try:
            process.kill()
        except Exception:
            pass


def set_current_child(process) -> None:
    global CURRENT_CHILD
    if CURRENT_CHILD_LOCK is not None:
        with CURRENT_CHILD_LOCK:
            CURRENT_CHILD = process


def stop_current_child() -> None:
    if CURRENT_CHILD_LOCK is None:
        return
    with CURRENT_CHILD_LOCK:
        process = CURRENT_CHILD
    terminate_process_tree(process)


def install_stop_handlers() -> None:
    def handler(_signum, _frame):
        stop_current_child()
        raise KeyboardInterrupt()

    for name in ("SIGTERM", "SIGINT", "SIGBREAK"):
        if hasattr(signal, name):
            try:
                signal.signal(getattr(signal, name), handler)
            except (OSError, ValueError):
                pass


def model_metadata(path: Path) -> dict:
    import torch

    try:
        checkpoint = torch.load(str(path), map_location="cpu", weights_only=False)
    except TypeError:
        checkpoint = torch.load(str(path), map_location="cpu")
    if not isinstance(checkpoint, dict):
        raise ValueError("模型不是 RVC checkpoint")
    weight = checkpoint.get("weight") or {}
    embedding = weight.get("emb_g.weight") if isinstance(weight, dict) else None
    speaker_count = int(embedding.shape[0]) if embedding is not None else 1
    speakers = []
    for item in checkpoint.get("speaker_info") or []:
        try:
            speaker_id = int(item["id"])
            speaker_name = str(item["name"])
        except (KeyError, TypeError, ValueError):
            continue
        if 0 <= speaker_id < speaker_count and speaker_name:
            speakers.append({"id": speaker_id, "name": speaker_name})
    speakers.sort(key=lambda item: item["id"])
    config = checkpoint.get("config") or []
    sample_rate = int(checkpoint.get("sr") or (config[-1] if config else 0) or 0)
    return {
        "sampleRate": sample_rate,
        "f0": bool(int(checkpoint.get("f0", 1) or 0)),
        "version": safe_text(checkpoint.get("version") or "v1", 20),
        "info": safe_text(checkpoint.get("info"), 200),
        "speakerCount": speaker_count,
        "speakers": speakers[:40],
        "sizeBytes": path.stat().st_size,
    }


def index_candidates(root: Path, model_name: str) -> list[Path]:
    stem = Path(model_name).stem
    folders = [root / "assets" / "indices", root / "logs"]
    found: list[Path] = []
    for folder in folders:
        if not folder.is_dir():
            continue
        try:
            entries = list(folder.rglob("*.index"))
        except OSError:
            continue
        for path in entries:
            name = path.name
            if stem in name or name.startswith(f"{stem}_"):
                found.append(path)
    return sorted(set(found), key=lambda item: item.stat().st_mtime, reverse=True)


def list_models(root: Path, model_dir: Path | None = None) -> list[dict]:
    items: list[dict] = []
    folders = [root / "assets" / "weights"]
    if model_dir is not None and model_dir.resolve() not in [folder.resolve() for folder in folders]:
        folders.append(model_dir)
    seen: set[str] = set()
    for folder in folders:
        if not folder.is_dir():
            continue
        for path in sorted(folder.rglob("*.pth")):
            try:
                resolved = str(path.resolve())
                stat = path.stat()
            except OSError:
                continue
            if resolved in seen:
                continue
            seen.add(resolved)
            indices = index_candidates(root, path.name)
            local_indices = sorted(folder.glob("*.index"), key=lambda item: item.stat().st_mtime, reverse=True)
            for candidate in local_indices:
                if path.stem in candidate.name or candidate.name.startswith(f"{path.stem}_"):
                    indices.insert(0, candidate)
            items.append({
                "name": path.stem,
                "path": resolved,
                "sizeBytes": stat.st_size,
                "updatedAt": int(stat.st_mtime * 1000),
                "indexPath": str(indices[0].resolve()) if indices else "",
                "source": "plugin" if model_dir is not None and folder.resolve() == model_dir.resolve() else "rvc",
            })
    items.sort(key=lambda item: item["updatedAt"], reverse=True)
    return items[:300]


def training_profile_specs(root: Path) -> list[dict]:
    profiles = []
    for version, sample_rate in (("v2", "32k"), ("v2", "48k"), ("v1", "40k"), ("v1", "48k")):
        pretrained = root / "assets" / ("pretrained_v2" if version == "v2" else "pretrained")
        mute = root / "logs" / "mute"
        feature_dir = "3_feature256" if version == "v1" else "3_feature768"
        profiles.append({
            "version": version,
            "sampleRate": sample_rate,
            "pretrained": [pretrained / f"f0G{sample_rate}.pth", pretrained / f"f0D{sample_rate}.pth"],
            "mute": [
                mute / "0_gt_wavs" / f"mute{sample_rate}.wav",
                mute / feature_dir / "mute.npy",
                mute / "2a_f0" / "mute.wav.npy",
                mute / "2b-f0nsf" / "mute.wav.npy",
            ],
        })
    return profiles


def training_asset_checks(root: Path, version: str | None = None, sample_rate: str | None = None) -> list[dict]:
    profiles = training_profile_specs(root)
    if version is not None and sample_rate is not None:
        profiles = [item for item in profiles if item["version"] == version and item["sampleRate"] == sample_rate]
    checks = [
        ("hubert", "HuBERT 特征模型", [root / "assets" / "hubert_base" / "pytorch_model.bin"]),
        ("rmvpe", "RMVPE 音高模型", [root / "assets" / "rmvpe" / "rmvpe.pt"]),
    ]
    for item in profiles:
        suffix = f'{item["version"]} {item["sampleRate"]}'
        checks.append((f'pretrained-{item["version"]}-{item["sampleRate"]}', f"{suffix} 预训练底模", item["pretrained"]))
        checks.append((f'mute-{item["version"]}-{item["sampleRate"]}', f"{suffix} 训练静音样本", item["mute"]))
    return checks


def required_assets(root: Path, version: str | None = None, sample_rate: str | None = None) -> tuple[list[dict], list[str]]:
    checks = training_asset_checks(root, version, sample_rate)
    items = []
    missing = []
    for key, label, paths in checks:
        exists = all(path.is_file() for path in paths)
        items.append({
            "key": key,
            "label": label,
            "path": str(paths[0]),
            "paths": [str(path) for path in paths],
            "exists": exists,
        })
        if not exists:
            missing.append(label)
    return items, missing


def pymss_asset_status(root: Path) -> tuple[list[dict], list[str]]:
    folder = root / "assets" / "pymss_weights"
    items = []
    missing = []
    for key, spec in PYMSS_MODELS.items():
        model_path = folder / spec["file"]
        config_path = folder / spec["config"]
        exists = model_path.is_file() and config_path.is_file()
        items.append({
            "key": key,
            "label": spec["label"],
            "modelId": spec["id"],
            "exists": exists,
            "path": str(model_path),
        })
        if not exists:
            missing.append(spec["label"])
    return items, missing


def load_pymss_webui(root: Path, device: str):
    path = root / "tools" / "pymss_webui.py"
    if not path.is_file():
        raise FileNotFoundError("RVC 缺少 tools/pymss_webui.py")
    spec = importlib.util.spec_from_file_location("audio_workbench_pymss_webui", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("无法加载 pymss_webui.py")
    module = importlib.util.module_from_spec(spec)
    with clean_rvc_argv(device):
        spec.loader.exec_module(module)
    return module


def resolve_separation_model(module, value: str) -> dict:
    key = safe_text(value, 80)
    if key in PYMSS_MODELS:
        spec = PYMSS_MODELS[key]
        return {"key": key, **spec}
    for item_key, spec in PYMSS_MODELS.items():
        if key in (item_key, spec["id"], spec["label"]):
            return {"key": item_key, **spec}
    raise ValueError("未知的分离/去混响模型")


def action_probe(root: Path, device: str, model_dir: Path) -> dict:
    progress("probing", 0.08, "检查 RVC 文件")
    result = {
        "pythonVersion": sys.version.split()[0],
        "executable": sys.executable,
        "rvcRoot": str(root),
        "modelDir": str(model_dir),
        "models": [],
        "capabilities": {},
        "missing": [],
    }
    required, missing = required_assets(root)
    pymss_items, pymss_missing = pymss_asset_status(root)
    result["assets"] = required + pymss_items
    result["missing"] = missing + pymss_missing

    progress("probing", 0.2, "加载 Torch")
    try:
        import torch

        result["torchVersion"] = safe_text(torch.__version__, 40)
        result["cudaAvailable"] = bool(torch.cuda.is_available())
        result["torchCudaVersion"] = safe_text(torch.version.cuda, 40)
        if torch.cuda.is_available():
            index = 0
            if ":" in device:
                try:
                    index = max(0, min(torch.cuda.device_count() - 1, int(device.split(":", 1)[1])))
                except ValueError:
                    index = 0
            result["deviceName"] = safe_text(torch.cuda.get_device_name(index), 120)
            result["deviceIndex"] = index
        else:
            result["deviceName"] = "CPU"
            result["deviceIndex"] = -1
    except Exception as error:
        result["torchError"] = sanitize_error(str(error), root)

    progress("probing", 0.5, "检查 pymss")
    try:
        import pymss  # noqa: F401

        result["pymssAvailable"] = True
        result["pymssVersion"] = safe_text(getattr(pymss, "__version__", ""), 40)
    except Exception as error:
        result["pymssAvailable"] = False
        result["pymssError"] = sanitize_error(str(error), root)

    progress("probing", 0.72, "扫描模型")
    result["models"] = list_models(root, model_dir)
    index_paths: list[Path] = []
    for folder in (root / "assets" / "indices", model_dir):
        if not folder.is_dir():
            continue
        index_paths.extend(folder.rglob("*.index"))
    result["indices"] = [
        str(path.resolve())
        for path in sorted(set(index_paths), key=lambda item: item.stat().st_mtime, reverse=True)
    ][:300]
    profiles = training_profile_specs(root)
    training_profiles = []
    for item in profiles:
        missing_for_profile = []
        for path in item["pretrained"] + item["mute"]:
            if not path.is_file():
                missing_for_profile.append(path.name)
        training_profiles.append({
            "version": item["version"],
            "sampleRate": item["sampleRate"],
            "ready": not missing_for_profile,
            "missing": missing_for_profile,
        })
    result["trainingProfiles"] = training_profiles
    result["capabilities"] = {
        "separate": bool(result.get("pymssAvailable")) and pymss_items[0]["exists"] and pymss_items[1]["exists"],
        "dereverb": bool(result.get("pymssAvailable")) and pymss_items[2]["exists"] and pymss_items[3]["exists"],
        "convert": bool((root / "assets" / "hubert_base" / "pytorch_model.bin").is_file()
                        and (root / "assets" / "rmvpe" / "rmvpe.pt").is_file()
                        and (root / "infer" / "cli.py").is_file()),
        "train": bool((root / "assets" / "hubert_base" / "pytorch_model.bin").is_file()
                      and (root / "assets" / "rmvpe" / "rmvpe.pt").is_file()
                      and any(item["ready"] for item in training_profiles)
                      and (root / "train" / "train.py").is_file()
                      and (root / "train" / "train_index.py").is_file()),
    }
    progress("probing", 0.95, "RVC 检测完成")
    return result


def action_inspect(root: Path, request: dict) -> dict:
    model_path = Path(safe_text(request.get("model"), 4096)).expanduser()
    if not model_path.is_absolute():
        model_path = (root / model_path).resolve()
    if not model_path.is_file():
        raise FileNotFoundError(f"模型不存在：{model_path}")
    if model_path.suffix.lower() != ".pth":
        raise ValueError("只支持 .pth 模型")
    index_path = safe_text(request.get("index"), 4096)
    if index_path:
        candidate = Path(index_path).expanduser()
        if not candidate.is_absolute():
            candidate = (root / candidate).resolve()
        index_path = str(candidate.resolve()) if candidate.is_file() else ""
    else:
        indices = index_candidates(root, model_path.name)
        index_path = str(indices[0].resolve()) if indices else ""
    metadata = model_metadata(model_path)
    metadata.update({
        "path": str(model_path.resolve()),
        "indexPath": index_path,
        "hasIndex": bool(index_path),
    })
    return metadata


def action_list_models(root: Path, model_dir: Path | None = None) -> dict:
    return {"models": list_models(root, model_dir)}


def run_logged(
    cmd: list[str],
    root: Path,
    log_path: Path,
    phase: str,
    start: float,
    span: float,
    parser=None,
    timeout_seconds: float = 24 * 60 * 60,
) -> str:
    global CURRENT_CHILD
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log_path.write_text("", encoding="utf-8")
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    with log_path.open("w", encoding="utf-8", errors="replace") as log_file:
        popen_kwargs = {
            "cwd": str(root),
            "stdin": subprocess.DEVNULL,
            "stdout": log_file,
            "stderr": subprocess.STDOUT,
            "creationflags": creationflags,
        }
        if os.name != "nt":
            popen_kwargs["start_new_session"] = True
        process = subprocess.Popen(cmd, **popen_kwargs)
        set_current_child(process)
        try:
            started = time.monotonic()
            offset = 0
            last_emit = 0.0
            while process.poll() is None:
                if time.monotonic() - started > timeout_seconds:
                    terminate_process_tree(process)
                    raise TimeoutError(f"{phase}超时")
                now = time.monotonic()
                if now - last_emit >= 0.8:
                    try:
                        with log_path.open("r", encoding="utf-8", errors="replace") as reader:
                            reader.seek(offset)
                            chunk = reader.read()
                            offset = reader.tell()
                    except OSError:
                        chunk = ""
                    if chunk:
                        if parser:
                            try:
                                parsed = parser(chunk)
                            except Exception:
                                parsed = None
                            if parsed is not None:
                                progress(phase, start + max(0.0, min(1.0, parsed)) * span)
                        else:
                            progress(phase, min(start + span, start + span * 0.95))
                    last_emit = now
                time.sleep(0.25)
            code = process.wait()
            try:
                text = log_path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                text = ""
            if code != 0:
                tail = "\n".join(text.strip().splitlines()[-40:])
                raise RuntimeError(f"{phase}失败（退出码 {code}）\n{tail[-MAX_LOG_TAIL:]}")
            progress(phase, start + span)
            return text
        finally:
            set_current_child(None)


def parse_training_progress(chunk: str, epochs: int) -> float | None:
    matches = re.findall(r"训练轮次[：:]\s*(\d+)\s*\[(\d+)%\]", chunk)
    if not matches:
        matches = re.findall(r"轮次[：:]\s*(\d+)", chunk)
        if matches:
            epoch = int(matches[-1])
            return max(0.0, min(1.0, (epoch - 1) / max(1, epochs)))
        return None
    epoch, percent = matches[-1]
    return max(0.0, min(1.0, (int(epoch) - 1 + int(percent) / 100.0) / max(1, epochs)))


def prepare_training_config(root: Path, exp_dir: Path, version: str, sample_rate: str) -> None:
    config_root = "v1" if version == "v1" or sample_rate == "40k" else "v2"
    source = root / "configs" / config_root / f"{sample_rate}.json"
    if not source.is_file():
        raise FileNotFoundError(f"RVC 缺少训练配置：{source}")
    data = json.loads(source.read_text(encoding="utf-8"))
    model = data.setdefault("model", {})
    model.setdefault("spk_embed_dim", 109)
    exp_dir.mkdir(parents=True, exist_ok=True)
    (exp_dir / "config.json").write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def write_training_filelist(root: Path, exp_dir: Path, version: str, sample_rate: str) -> int:
    gt_dir = exp_dir / "0_gt_wavs"
    feature_dir = exp_dir / ("3_feature256" if version == "v1" else "3_feature768")
    f0_dir = exp_dir / "2a_f0"
    f0nsf_dir = exp_dir / "2b-f0nsf"
    if not gt_dir.is_dir() or not feature_dir.is_dir() or not f0_dir.is_dir() or not f0nsf_dir.is_dir():
        raise RuntimeError("训练特征目录不完整")
    # extract_f0.py saves files as "<clip>.wav.npy", while HuBERT and the
    # preprocessed WAV use "<clip>.npy" and "<clip>.wav". Match the common
    # clip stem and then check the two F0 outputs explicitly.
    names = (
        {path.stem for path in gt_dir.glob("*.wav")}
        & {path.stem for path in feature_dir.glob("*.npy")}
    )
    names = {
        name for name in names
        if (f0_dir / f"{name}.wav.npy").is_file()
        and (f0nsf_dir / f"{name}.wav.npy").is_file()
    }
    if not names:
        raise RuntimeError("没有可用于训练的音频片段，请检查样本和特征提取")
    lines = []
    for name in sorted(names):
        lines.append(
            "%s|%s|%s|%s|0"
            % (
                str(gt_dir / f"{name}.wav").replace("\\", "\\\\"),
                str(feature_dir / f"{name}.npy").replace("\\", "\\\\"),
                str(f0_dir / f"{name}.wav.npy").replace("\\", "\\\\"),
                str(f0nsf_dir / f"{name}.wav.npy").replace("\\", "\\\\"),
            )
        )
    mute_root = root / "logs" / "mute"
    mute_wav = mute_root / "0_gt_wavs" / f"mute{sample_rate}.wav"
    mute_feature = mute_root / ("3_feature256" if version == "v1" else "3_feature768") / "mute.npy"
    mute_f0 = mute_root / "2a_f0" / "mute.wav.npy"
    mute_f0nsf = mute_root / "2b-f0nsf" / "mute.wav.npy"
    if not all(path.is_file() for path in (mute_wav, mute_feature, mute_f0, mute_f0nsf)):
        raise RuntimeError("RVC 训练静音样本 logs/mute 不完整，请先按 RVC 文档下载 mute.zip")
    for _ in range(2):
        lines.append(
            "%s|%s|%s|%s|0"
            % (
                str(mute_wav).replace("\\", "\\\\"),
                str(mute_feature).replace("\\", "\\\\"),
                str(mute_f0).replace("\\", "\\\\"),
                str(mute_f0nsf).replace("\\", "\\\\"),
            )
        )
    (exp_dir / "filelist.txt").write_text("\n".join(lines), encoding="utf-8")
    return len(names)


def find_newest(paths: list[Path]) -> Path | None:
    existing = []
    for path in paths:
        try:
            if path.is_file():
                existing.append(path)
        except OSError:
            continue
    return max(existing, key=lambda item: item.stat().st_mtime) if existing else None


def action_train(root: Path, request: dict) -> dict:
    sample_dir = Path(safe_text(request.get("sampleDir"), 4096)).expanduser()
    if not sample_dir.is_absolute():
        sample_dir = (root / sample_dir).resolve()
    if not sample_dir.is_dir():
        raise FileNotFoundError("训练样本目录不存在")
    version = safe_text(request.get("version") or "v2", 10)
    if version not in ("v1", "v2"):
        raise ValueError("训练版本只支持 v1 或 v2")
    sample_rate = safe_text(request.get("sampleRate") or "48k", 10)
    if sample_rate not in ("32k", "40k", "48k"):
        raise ValueError("训练采样率只支持 32k、40k、48k")
    if version == "v1" and sample_rate == "32k":
        sample_rate = "40k"
    if version == "v2" and sample_rate == "40k":
        raise ValueError("RVC v2 只支持 32k 或 48k；请改用 v1 40k，或把采样率设为 48k。")
    required, missing = required_assets(root, version, sample_rate)
    if missing:
        raise RuntimeError(
            "RVC 训练资产不完整，缺少：%s。请先在 RVC 中安装 HuBERT、RMVPE、"
            "对应版本的预训练底模和 mute 训练样本。" % "、".join(missing)
        )
    if not (root / "train" / "train.py").is_file() or not (root / "train" / "train_index.py").is_file():
        raise FileNotFoundError("RVC 训练脚本不完整，缺少 train/train.py 或 train/train_index.py")
    epochs = max(2, min(1200, int(request.get("epochs") or 100)))
    batch_size = max(1, min(40, int(request.get("batchSize") or 4)))
    save_every = max(1, min(epochs, int(request.get("saveEvery") or 5)))
    f0_method = safe_text(request.get("f0Method") or "rmvpe", 20)
    if f0_method not in ("rmvpe", "pm"):
        raise ValueError("F0 方法只支持 rmvpe 或 pm")
    voice_name = safe_text(request.get("voiceName") or "我的翻唱音色", 80)
    gpu = safe_text(request.get("gpu") or "", 40)
    n_cpu = max(1, min(64, int(request.get("cpuThreads") or (os.cpu_count() or 4))))
    exp_name = "aw_%s_%s" % (
        re.sub(r"[^A-Za-z0-9_-]+", "_", voice_name).strip("_")[:28] or "voice",
        uuid.uuid4().hex[:8],
    )
    exp_dir = root / "logs" / exp_name

    progress("preparing", 0.02, "准备训练目录")
    prepare_training_config(root, exp_dir, version, sample_rate)
    sample_rate_int = {"32k": 32000, "40k": 40000, "48k": 48000}[sample_rate]

    progress("preprocessing", 0.05, "切分训练样本")
    preprocess_log = exp_dir / "preprocess.log"
    run_logged(
        [
            sys.executable,
            str(root / "train" / "preprocess.py"),
            str(sample_dir),
            str(sample_rate_int),
            str(n_cpu),
            str(exp_dir),
            "False",
            "3.7",
        ],
        root,
        preprocess_log,
        "preprocessing",
        0.05,
        0.2,
        timeout_seconds=4 * 60 * 60,
    )
    gt_count = len(list((exp_dir / "0_gt_wavs").glob("*.wav")))
    if gt_count == 0:
        raise RuntimeError("数据切分没有产生可用片段")

    progress("extracting-f0", 0.26, "提取音高")
    use_cuda = bool(gpu) and gpu.lower() not in ("cpu", "none", "off")
    if use_cuda:
        f0_cmd = [
            sys.executable,
            str(root / "train" / "dataset" / "extract_f0.py"),
            "cuda", "1", "0", gpu.split(",")[0].split("-")[0], str(exp_dir), "True",
        ]
    else:
        f0_cmd = [
            sys.executable,
            str(root / "train" / "dataset" / "extract_f0.py"),
            "cpu", str(exp_dir), str(n_cpu), f0_method,
        ]
    run_logged(
        f0_cmd,
        root,
        exp_dir / "extract_f0_feature.log",
        "extracting-f0",
        0.26,
        0.1,
        timeout_seconds=8 * 60 * 60,
    )

    progress("extracting-hubert", 0.37, "提取 HuBERT 特征")
    if use_cuda:
        hubert_cmd = [
            sys.executable,
            str(root / "train" / "dataset" / "extract_hubert_feature.py"),
            "cuda", "1", "0", gpu.split(",")[0].split("-")[0], str(exp_dir), version, "True",
        ]
    else:
        hubert_cmd = [
            sys.executable,
            str(root / "train" / "dataset" / "extract_hubert_feature.py"),
            "cpu", "1", "0", str(exp_dir), version, "False",
        ]
    run_logged(
        hubert_cmd,
        root,
        exp_dir / "extract_f0_feature.log",
        "extracting-hubert",
        0.37,
        0.13,
        timeout_seconds=8 * 60 * 60,
    )
    clip_count = write_training_filelist(root, exp_dir, version, sample_rate)

    progress("training", 0.52, "开始模型训练")
    pretrained_dir = root / "assets" / ("pretrained_v2" if version == "v2" else "pretrained")
    generator = pretrained_dir / f"f0G{sample_rate}.pth"
    discriminator = pretrained_dir / f"f0D{sample_rate}.pth"
    if not generator.is_file():
        alternate = root / "assets" / "pretrained_v2" / f"f0G{sample_rate}.pth"
        if alternate.is_file():
            generator = alternate
    if not discriminator.is_file():
        alternate = root / "assets" / "pretrained_v2" / f"f0D{sample_rate}.pth"
        if alternate.is_file():
            discriminator = alternate
    train_cmd = [
        sys.executable,
        str(root / "train" / "train.py"),
        "-e", exp_name,
        "-sr", sample_rate,
        "-f0", "1",
        "-bs", str(batch_size),
        "-te", str(epochs),
        "-se", str(save_every),
        "-l", "1",
        "-c", "0",
        "-sw", "1",
        "-v", version,
    ]
    if use_cuda:
        train_cmd.extend(["-g", gpu])
    if generator.is_file():
        train_cmd.extend(["-pg", str(generator)])
    if discriminator.is_file():
        train_cmd.extend(["-pd", str(discriminator)])
    train_started = time.time()
    run_logged(
        train_cmd,
        root,
        exp_dir / "train.log",
        "training",
        0.52,
        0.38,
        parser=lambda chunk: parse_training_progress(chunk, epochs),
        timeout_seconds=36 * 60 * 60,
    )
    model_path = root / "assets" / "weights" / f"{exp_name}.pth"
    if not model_path.is_file():
        model_path = find_newest([
            path for path in (root / "assets" / "weights").glob("*.pth")
            if path.stat().st_mtime >= train_started - 5
        ]) or model_path
    if not model_path.is_file():
        raise RuntimeError("训练结束但没有找到导出的 .pth 模型")

    progress("indexing", 0.9, "训练检索索引")
    index_path = ""
    index_warning = ""
    try:
        run_logged(
            [
                sys.executable,
                str(root / "train" / "train_index.py"),
                exp_name,
                version,
                str(root / "assets" / "indices"),
                str(n_cpu),
                "single",
            ],
            root,
            exp_dir / "train_index.log",
            "indexing",
            0.9,
            0.08,
            timeout_seconds=8 * 60 * 60,
        )
        index_path_obj = find_newest([
            path for path in list(exp_dir.glob("added_*.index")) + list((root / "assets" / "indices").glob("*.index"))
            if exp_name in path.name and path.stat().st_mtime >= train_started - 5
        ])
        if index_path_obj:
            index_path = str(index_path_obj.resolve())
    except Exception as error:
        index_warning = sanitize_error(str(error), root)

    progress("done", 1.0, "训练完成")
    metadata = model_metadata(model_path)
    return {
        "modelPath": str(model_path.resolve()),
        "indexPath": index_path,
        "metadata": metadata,
        "clipCount": clip_count,
        "epochs": epochs,
        "expName": exp_name,
        "warning": index_warning,
    }


def action_separate(root: Path, device: str, request: dict) -> dict:
    input_path = Path(safe_text(request.get("input"), 4096)).expanduser()
    if not input_path.is_absolute():
        input_path = (root / input_path).resolve()
    if not input_path.is_file():
        raise FileNotFoundError("分离输入不存在")
    output_dir = Path(safe_text(request.get("outputDir"), 4096)).expanduser()
    if not output_dir.is_absolute():
        output_dir = (root / output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    module = load_pymss_webui(root, device)
    spec = resolve_separation_model(module, safe_text(request.get("model"), 80))
    if spec["key"] not in ("vocals", "vocals-aggressive", "dereverb", "dereverb-aggressive"):
        raise ValueError("该模型不能用于人声分离或去混响")

    progress("separating", 0.08, "加载分离模型")
    output_paths: dict[str, Path] = {}
    log_path = output_dir / "pymss.log"
    with log_path.open("w", encoding="utf-8", errors="replace") as log_file:
        try:
            with contextlib.redirect_stdout(log_file), contextlib.redirect_stderr(log_file):
                events = module.pymss_separate(
                    spec["label"],
                    str(input_path),
                    str(output_dir),
                    [],
                    str(output_dir),
                    "wav",
                    event_callback=lambda event: None,
                )
                for message in events:
                    text = safe_text(message, 300)
                    if text:
                        progress("separating", 0.35, text)
        finally:
            sys.stdout = REAL_STDOUT
            sys.stderr = sys.__stderr__

    stem = input_path.stem
    if spec["key"].startswith("dereverb"):
        pairs = [("noreverb", "noreverb"), ("reverb", "reverb")]
    else:
        pairs = [("vocal", "vocals"), ("instrumental", "instrumental")]
    for kind, suffix in pairs:
        candidate = output_dir / f"{stem}_{suffix}.wav"
        if candidate.is_file():
            output_paths[kind] = candidate
    if len(output_paths) != 2:
        tail = ""
        try:
            tail = log_path.read_text(encoding="utf-8", errors="replace")[-MAX_LOG_TAIL:]
        except OSError:
            pass
        raise RuntimeError("分离没有生成完整的两条音轨" + (f"\n{tail}" if tail.strip() else ""))
    progress("done", 1.0, "分离完成")
    return {
        "model": spec["label"],
        "tracks": [
            {"kind": kind, "path": str(path.resolve())}
            for kind, path in output_paths.items()
        ],
    }


def load_audio(path: Path):
    import numpy as np
    import soundfile as sf

    try:
        data, sample_rate = sf.read(str(path), always_2d=True, dtype="float32")
    except Exception:
        # RVC accepts many containers through FFmpeg. soundfile only handles a
        # subset, so transcode to a temporary WAV for mixing and inspection.
        ffmpeg = os.environ.get("FFMPEG_BINARY") or shutil.which("ffmpeg")
        if not ffmpeg:
            raise
        temporary = path.with_name(f".{path.stem}.{uuid.uuid4().hex}.mix.wav")
        try:
            subprocess.run(
                [ffmpeg, "-nostdin", "-y", "-i", str(path), "-acodec", "pcm_s16le", str(temporary)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=True,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            data, sample_rate = sf.read(str(temporary), always_2d=True, dtype="float32")
        finally:
            temporary.unlink(missing_ok=True)
    if data.size == 0:
        raise RuntimeError(f"音频为空：{path.name}")
    return np.asarray(data, dtype=np.float32), int(sample_rate)


def resample_audio(data, source_rate: int, target_rate: int):
    import numpy as np

    if source_rate == target_rate:
        return data
    try:
        import librosa

        return np.asarray(
            librosa.resample(data, orig_sr=source_rate, target_sr=target_rate, axis=0),
            dtype=np.float32,
        )
    except Exception:
        ratio = target_rate / max(1, source_rate)
        length = max(1, int(round(data.shape[0] * ratio)))
        old = np.linspace(0.0, 1.0, num=data.shape[0], endpoint=False)
        new = np.linspace(0.0, 1.0, num=length, endpoint=False)
        return np.stack(
            [np.interp(new, old, data[:, channel]) for channel in range(data.shape[1])],
            axis=1,
        ).astype(np.float32)


def mix_cover(vocal_path: Path, instrumental_path: Path, output_path: Path, vocal_gain: float, instrumental_gain: float) -> None:
    import numpy as np
    import soundfile as sf

    vocal, vocal_rate = load_audio(vocal_path)
    instrumental, instrumental_rate = load_audio(instrumental_path)
    target_rate = instrumental_rate
    vocal = resample_audio(vocal, vocal_rate, target_rate)
    if vocal.shape[1] == 1 and instrumental.shape[1] > 1:
        vocal = np.repeat(vocal, instrumental.shape[1], axis=1)
    elif vocal.shape[1] > 1 and instrumental.shape[1] == 1:
        instrumental = np.repeat(instrumental, vocal.shape[1], axis=1)
    channels = max(vocal.shape[1], instrumental.shape[1])
    if vocal.shape[1] != channels:
        vocal = np.repeat(vocal[:, :1], channels, axis=1)
    if instrumental.shape[1] != channels:
        instrumental = np.repeat(instrumental[:, :1], channels, axis=1)
    length = max(vocal.shape[0], instrumental.shape[0])
    mixed = np.zeros((length, channels), dtype=np.float32)
    mixed[:vocal.shape[0]] += vocal * float(vocal_gain)
    mixed[:instrumental.shape[0]] += instrumental * float(instrumental_gain)
    peak = float(np.max(np.abs(mixed))) if mixed.size else 0.0
    if peak > 0.98:
        mixed *= 0.98 / peak
    output_path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(output_path), mixed, target_rate, subtype="PCM_16")


def action_cover(root: Path, device: str, request: dict) -> dict:
    vocal_path = Path(safe_text(request.get("vocal"), 4096)).expanduser()
    if not vocal_path.is_absolute():
        vocal_path = (root / vocal_path).resolve()
    if not vocal_path.is_file():
        raise FileNotFoundError("翻唱输入干声不存在")
    model_path = Path(safe_text(request.get("model"), 4096)).expanduser()
    if not model_path.is_absolute():
        model_path = (root / model_path).resolve()
    if not model_path.is_file():
        raise FileNotFoundError("RVC 模型不存在")
    index_path = safe_text(request.get("index"), 4096)
    if index_path:
        candidate = Path(index_path).expanduser()
        if not candidate.is_absolute():
            candidate = (root / candidate).resolve()
        index_path = str(candidate.resolve()) if candidate.is_file() else ""
    output_dir = Path(safe_text(request.get("outputDir"), 4096)).expanduser()
    if not output_dir.is_absolute():
        output_dir = (root / output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    vocal_out = output_dir / "vocal.wav"
    mix_out = output_dir / "cover.wav"
    pitch = max(-24, min(24, int(request.get("pitch") or 0)))
    f0_method = safe_text(request.get("f0Method") or "rmvpe", 20)
    if f0_method not in ("rmvpe", "pm"):
        raise ValueError("F0 方法只支持 rmvpe 或 pm")
    index_rate = max(0.0, min(1.0, float(request.get("indexRate", 0.75))))
    protect = max(0.0, min(0.5, float(request.get("protect", 0.33))))
    rms_mix = max(0.0, min(1.0, float(request.get("rmsMixRate", 1.0))))
    try:
        import soundfile as sf

        info = sf.info(str(vocal_path))
        source_rate = int(info.samplerate)
    except Exception:
        source_rate = 0
    resample_sr = source_rate if source_rate >= 16000 else 0

    progress("converting", 0.12, "加载 RVC 模型")
    with clean_rvc_argv(device):
        from infer.cli import main as rvc_cli_main

    args = [
        "--model", str(model_path.resolve()),
        "--input", str(vocal_path.resolve()),
        "--output", str(vocal_out),
        "--pitch", str(pitch),
        "--f0-method", f0_method,
        "--index-rate", str(index_rate),
        "--rms-mix-rate", str(rms_mix),
        "--protect", str(protect),
        "--format", "wav",
        "--overwrite",
    ]
    if index_path and index_rate > 0:
        args.extend(["--index", index_path])
    else:
        args.extend(["--index-rate", "0"])
    if resample_sr:
        args.extend(["--resample-sr", str(resample_sr)])
    log_path = output_dir / "cover.log"
    with log_path.open("w", encoding="utf-8", errors="replace") as log_file:
        with contextlib.redirect_stdout(log_file), contextlib.redirect_stderr(log_file):
            code = rvc_cli_main(args)
    if code != 0 or not vocal_out.is_file():
        try:
            tail = log_path.read_text(encoding="utf-8", errors="replace")[-MAX_LOG_TAIL:]
        except OSError:
            tail = ""
        raise RuntimeError("RVC 歌声转换失败" + (f"\n{tail}" if tail.strip() else ""))

    instrumental_value = safe_text(request.get("instrumental"), 4096)
    mixed = None
    if instrumental_value:
        instrumental_path = Path(instrumental_value).expanduser()
        if not instrumental_path.is_absolute():
            instrumental_path = (root / instrumental_path).resolve()
        if not instrumental_path.is_file():
            raise FileNotFoundError("伴奏文件不存在")
        progress("mixing", 0.86, "混合伴奏")
        mix_cover(
            vocal_out,
            instrumental_path,
            mix_out,
            float(request.get("vocalGain", 1.0)),
            float(request.get("instrumentalGain", 1.0)),
        )
        mixed = str(mix_out.resolve())
    progress("done", 1.0, "翻唱完成")
    return {
        "vocalPath": str(vocal_out.resolve()),
        "mixPath": mixed,
        "sampleRate": resample_sr or None,
    }


def main() -> int:
    global CURRENT_CHILD_LOCK
    parser = argparse.ArgumentParser(description="DSH audio workbench RVC bridge")
    parser.add_argument("--rvc-root", required=True)
    parser.add_argument("--device", default="auto")
    parser.add_argument("--model-dir", default="")
    args = parser.parse_args()
    root = Path(args.rvc_root).expanduser().resolve()
    model_dir = Path(args.model_dir).expanduser().resolve() if args.model_dir else root / "assets" / "weights"
    CURRENT_CHILD_LOCK = threading.Lock()
    install_stop_handlers()
    try:
        apply_device_environment(args.device)
        setup_rvc(root)
        model_dir.mkdir(parents=True, exist_ok=True)
        request = read_request()
        action = safe_text(request.get("action"), 40)
        if action == "probe":
            result = action_probe(root, args.device, model_dir)
        elif action == "inspect":
            result = action_inspect(root, request)
        elif action == "list_models":
            result = action_list_models(root, model_dir)
        elif action == "separate":
            result = action_separate(root, args.device, request)
        elif action == "cover":
            result = action_cover(root, args.device, request)
        elif action == "train":
            result = action_train(root, request)
        else:
            raise ValueError("未知的 RVC 动作")
        emit({"ok": True, **result})
        return 0
    except KeyboardInterrupt:
        emit({"ok": False, "message": "已取消"})
        return 130
    except Exception as error:
        emit({
            "ok": False,
            "message": sanitize_error(str(error), root),
            "detail": sanitize_error(traceback.format_exc(), root),
        })
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
