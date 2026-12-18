"""Shared FunASR decoding core for the audio-workbench ASR bridge.

This module is imported by both ``funasr_cli.py`` (one-shot command mode) and
``asr_server.py`` (long-lived HTTP mode). It keeps model handles in a
process-wide cache, so a long-lived server only pays the loading cost once.

Engines
-------
``paraformer``  SeACo-Paraformer-large + fsmn-vad + ct-punc. FunASR returns the
                sentence segmentation and timestamps directly.
``nano``        Fun-ASR-Nano-2512. The model does not expose sentence info, so
                the punctuated transcript is split here and every sentence is
                timed by aligning the model's token timestamps against the
                transcript characters.

Everything is decoded locally; no audio leaves the machine.
"""
import difflib
import json
import os
import re
import time
from typing import Callable, Iterable, Optional

ENGINE_PARA = "paraformer"
ENGINE_NANO = "nano"

ENGINE_INFO = {
    ENGINE_PARA: {
        "id": ENGINE_PARA,
        "name": "SeACo-Paraformer-large",
        "variant": "paraformer",
        "description": "中文主力模型，带 VAD 与标点，支持热词，速度约 80x 实时。",
        "languages": ["zh", "en", "auto"],
    },
    ENGINE_NANO: {
        "id": ENGINE_NANO,
        "name": "Fun-ASR-Nano-2512",
        "variant": "nano",
        "description": "质量优先模型，英文专名更准，速度约 6x 实时。",
        "languages": ["zh", "en", "auto"],
    },
}

MODEL_IDS = {
    "paraformer": "iic/speech_seaco_paraformer_large_asr_nat-zh-cn-16k-common-vocab8404-pytorch",
    "vad": "iic/speech_fsmn_vad_zh-cn-16k-common-pytorch",
    "punc": "iic/punc_ct-transformer_cn-en-common-vocab471067-large",
    "nano": "FunAudioLLM/Fun-ASR-Nano-2512",
}

PUNCT_ANY = re.compile(r"[\s，。？！、；：,.?!;:…—\"'“”‘’（）()《》<>\[\]{}~·\-]")
SENTENCE_END = "。！？；!?;…"
SOFT_BREAK = "，,、：:"
MAX_SENTENCE_CHARS = 56
MAX_SEGMENT_MS = 30_000

_CACHE = {}
_LOCK = None

# Model storage. FunASR resolves its weights through ModelScope (and Hugging
# Face for Fun-ASR-Nano) on first use, so the cache environment has to be set
# before the package is imported. ``AUDIO_WORKBENCH_MODEL_DIR`` comes from the
# Host in command mode; the HTTP bridge passes ``modelDir`` per request.
MODEL_DIR_ENV = "AUDIO_WORKBENCH_MODEL_DIR"
MODEL_CACHE_DIRS = ("modelscope", "huggingface")
_MODEL_DIR = ""


class AsrFailure(RuntimeError):
    """Expected failure that the bridge reports as a JSON error."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _thread_lock():
    global _LOCK
    if _LOCK is None:
        import threading

        _LOCK = threading.Lock()
    return _LOCK


def default_cache_dirs() -> dict:
    home = os.path.expanduser("~")
    return {
        "modelscope": os.environ.get("MODELSCOPE_CACHE") or os.path.join(home, ".cache", "modelscope"),
        "huggingface": os.environ.get("HF_HOME") or os.path.join(home, ".cache", "huggingface"),
    }


def cache_dirs(model_dir: str = "") -> dict:
    if not model_dir:
        return default_cache_dirs()
    root = os.path.abspath(os.path.expanduser(model_dir))
    return {
        "modelscope": os.path.join(root, "modelscope"),
        "huggingface": os.path.join(root, "huggingface"),
    }


def configure_model_dir(model_dir: Optional[str] = None) -> dict:
    """Point the ModelScope and Hugging Face caches at ``model_dir``.

    An empty request keeps whatever the bridge was started with, so a running
    HTTP bridge never silently falls back to the user cache. Models that are
    already in memory cannot be relocated: changing the directory then fails
    with ``asr-model-dir-changed`` and the bridge has to be restarted.
    """
    global _MODEL_DIR
    requested = (model_dir or "").strip()
    if not requested:
        requested = _MODEL_DIR or (os.environ.get(MODEL_DIR_ENV) or "").strip()
    if _CACHE and requested != _MODEL_DIR:
        raise AsrFailure(
            "asr-model-dir-changed",
            "模型目录已变更为 %s，但模型已在内存中，请重启引擎桥后再使用新目录。" % (requested or "默认缓存"),
        )
    dirs = cache_dirs(requested)
    if requested:
        for path in dirs.values():
            try:
                os.makedirs(path, exist_ok=True)
            except OSError as error:
                raise AsrFailure("asr-model-dir-unusable", "无法使用模型目录 %s：%s" % (path, error))
        os.environ["MODELSCOPE_CACHE"] = dirs["modelscope"]
        os.environ["HF_HOME"] = dirs["huggingface"]
    _MODEL_DIR = requested
    return dirs


def _torch():
    import torch

    return torch


def detect_device(preferred: Optional[str] = None) -> str:
    """Resolve a device string, falling back to CPU when CUDA is unavailable."""
    torch = _torch()
    wanted = (preferred or os.environ.get("AUDIO_WORKBENCH_ASR_DEVICE") or "").strip()
    if wanted.startswith("cuda") and torch.cuda.is_available():
        return wanted
    if torch.cuda.is_available() and not wanted.startswith("cpu"):
        return "cuda:0"
    return "cpu"


def device_label(device: str) -> str:
    if device.startswith("cuda"):
        try:
            return _torch().cuda.get_device_name(0)
        except Exception:
            return device
    return "CPU"


def _load_model(key: str, factory: Callable[[], object]):
    with _thread_lock():
        cached = _CACHE.get(key)
        if cached is not None:
            return cached
        started = time.time()
        model = factory()
        _CACHE[key] = model
        _CACHE[key + ":loadedAt"] = round(time.time() - started, 2)
        return model


def load_paraformer(device: str = "cuda:0"):
    configure_model_dir()
    from funasr import AutoModel

    def factory():
        return AutoModel(
            model=MODEL_IDS["paraformer"],
            vad_model=MODEL_IDS["vad"],
            punc_model=MODEL_IDS["punc"],
            device=device,
            disable_update=True,
            disable_pbar=True,
        )

    return _load_model("paraformer", factory)


def load_nano(device: str = "cuda:0"):
    configure_model_dir()
    from funasr import AutoModel

    def factory():
        return AutoModel(
            model=MODEL_IDS["nano"],
            vad_model=MODEL_IDS["vad"],
            device=device,
            disable_update=True,
            disable_pbar=True,
            trust_remote_code=not os.path.isabs(MODEL_IDS["nano"]),
        )

    return _load_model("nano", factory)


def read_audio(path: str):
    """Return (float32 mono samples, sample rate) for a local audio file."""
    if not os.path.isfile(path):
        raise AsrFailure("asr-audio-missing", "找不到待转写的音频文件")
    try:
        import soundfile as sf

        data, rate = sf.read(path, dtype="float32", always_2d=False)
        if getattr(data, "ndim", 1) > 1:
            data = data.mean(axis=1)
        return data, int(rate)
    except ImportError:
        pass
    import wave

    import numpy as np

    with wave.open(path, "rb") as handle:
        rate = handle.getframerate()
        channels = handle.getnchannels()
        width = handle.getsampwidth()
        if width != 2:
            raise AsrFailure("asr-audio-format", "只支持 16-bit PCM WAV")
        raw = handle.readframes(handle.getnframes())
    data = np.frombuffer(raw, dtype="<i2").astype("float32") / 32768.0
    if channels > 1:
        data = data.reshape(-1, channels).mean(axis=1)
    return data, rate


def audio_seconds(path: str) -> Optional[float]:
    try:
        samples, rate = read_audio(path)
        return round(len(samples) / float(rate or 1), 2)
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Nano timing: punctuated text + token timestamps -> sentence segments


def _sentence_spans(text: str) -> list:
    """Split the punctuated transcript into (start, stop) character spans.

    Spans are indices into the *punctuation-free* character sequence; the text
    of each span is returned as well so callers do not have to re-derive it.
    """
    spans = []
    char_index = 0
    span_start = 0
    pending = []
    for char in text:
        if char in SENTENCE_END:
            spans.append((span_start, char_index, "".join(pending) + char))
            pending = []
            span_start = char_index
            continue
        if char in SOFT_BREAK and char_index - span_start >= MAX_SENTENCE_CHARS:
            spans.append((span_start, char_index, "".join(pending) + char))
            pending = []
            span_start = char_index
            continue
        if PUNCT_ANY.match(char):
            if char in SOFT_BREAK:
                pending.append(char)
            continue
        char_index += 1
        pending.append(char)
        if char_index - span_start >= MAX_SENTENCE_CHARS * 2:
            spans.append((span_start, char_index, "".join(pending)))
            pending = []
            span_start = char_index
    if pending:
        spans.append((span_start, char_index, "".join(pending)))
    return [span for span in spans if span[2].strip()]


def _char_time_track(text: str, tokens: Iterable[dict]) -> list:
    """Map each transcript character to (startMs, endMs) via token timestamps."""
    text_chars = "".join(char for char in text if not PUNCT_ANY.match(char))
    token_chars = []
    token_times = []
    for token in tokens or []:
        value = str(token.get("token") or "").replace("\u2581", "").replace(" ", "")
        if not value:
            continue
        start = float(token.get("start_time") or 0.0) * 1000.0
        end = float(token.get("end_time") or token.get("start_time") or 0.0) * 1000.0
        if end < start:
            end = start
        count = len(value)
        for offset, char in enumerate(value):
            token_chars.append(char)
            token_times.append(
                (
                    start + (end - start) * offset / count,
                    start + (end - start) * (offset + 1) / count,
                )
            )
    token_text = "".join(token_chars)
    if not token_text or not text_chars:
        return []

    track: list = [None] * len(text_chars)
    matcher = difflib.SequenceMatcher(None, text_chars, token_text, autojunk=False)
    for tag, a1, a2, b1, b2 in matcher.get_opcodes():
        if tag == "equal":
            for offset in range(a2 - a1):
                track[a1 + offset] = token_times[b1 + offset]
        elif tag == "replace" and (b2 - b1) > 0:
            span_start = token_times[b1][0]
            span_end = token_times[b2 - 1][1]
            count = max(1, a2 - a1)
            for offset in range(count):
                track[a1 + offset] = (
                    span_start + (span_end - span_start) * offset / count,
                    span_start + (span_end - span_start) * (offset + 1) / count,
                )
    # Interpolate remaining gaps between known neighbours.
    known = [index for index, item in enumerate(track) if item is not None]
    if not known:
        return []
    for index in range(len(track)):
        if track[index] is not None:
            continue
        before = [item for item in known if item < index]
        after = [item for item in known if item > index]
        if before and after:
            low, high = before[-1], after[0]
            start = track[low][1]
            stop = track[high][0]
            ratio = (index - low) / float(high - low)
            track[index] = (start + (stop - start) * ratio, start + (stop - start) * (ratio + 1e-6))
        elif before:
            track[index] = track[before[-1]]
        else:
            track[index] = track[after[0]]
    return track


def _segments_from_tokens(text: str, tokens: Iterable[dict], duration_ms: int) -> list:
    track = _char_time_track(text, tokens)
    spans = _sentence_spans(text)
    if not track or not spans:
        return []
    total = len(track)
    segments = []
    for start_index, stop_index, surface in spans:
        if stop_index <= start_index:
            continue
        start_index = min(start_index, total - 1)
        stop_index = min(max(stop_index, start_index + 1), total)
        start_ms = track[start_index][0]
        end_ms = track[stop_index - 1][1]
        start_ms = max(0, min(int(round(start_ms)), duration_ms))
        end_ms = max(start_ms + 120, min(int(round(end_ms)), duration_ms))
        text_value = surface.strip()
        if not text_value:
            continue
        segments.append({"startMs": start_ms, "endMs": end_ms, "text": text_value})
    return segments


def _proportional_segments(text: str, duration_ms: int) -> list:
    spans = _sentence_spans(text)
    spans = [span for span in spans if span[2].strip()]
    if not spans:
        clean = (text or "").strip()
        return [{"startMs": 0, "endMs": max(1, duration_ms), "text": clean}] if clean else []
    total = sum(max(1, len(PUNCT_ANY.sub("", span[2]))) for span in spans)
    cursor = 0
    segments = []
    for span in spans:
        weight = max(1, len(PUNCT_ANY.sub("", span[2])))
        stop = min(duration_ms, cursor + int(round(duration_ms * weight / total)))
        stop = max(cursor + 200, stop)
        segments.append({"startMs": cursor, "endMs": stop, "text": span[2].strip()})
        cursor = stop
    return segments


def _normalize(segments: Iterable[dict], duration_ms: int) -> list:
    cleaned = []
    for item in segments:
        text = str(item.get("text") or "").strip()
        if not text:
            continue
        start = max(0, int(item.get("startMs") or 0))
        stop = int(item.get("endMs") or 0)
        if stop <= start:
            continue
        cleaned.append({"startMs": start, "endMs": stop, "text": text})
    cleaned.sort(key=lambda item: (item["startMs"], item["endMs"]))
    result = []
    for item in cleaned:
        start = max(item["startMs"], result[-1]["endMs"] if result else 0)
        end = min(item["endMs"], duration_ms)
        if end - start < 100:
            continue
        if result and start - result[-1]["endMs"] <= 300 and len(result[-1]["text"]) + len(item["text"]) <= 80:
            result[-1]["endMs"] = end
            result[-1]["text"] = result[-1]["text"] + item["text"]
            continue
        result.append({"startMs": start, "endMs": end, "text": item["text"]})
    return result


# ---------------------------------------------------------------------------
# Engine entry points


def transcribe_paraformer(path: str, device: str, on_progress: Optional[Callable] = None):
    if on_progress:
        on_progress("loading", None)
    model = load_paraformer(device)
    if on_progress:
        on_progress("transcribing", 0.1)
    started = time.time()
    result = model.generate(input=path, batch_size_s=300, sentence_timestamp=True, use_itn=True)
    item = result[0] if isinstance(result, list) and result else {}
    sentences = item.get("sentence_info") or []
    segments = [
        {
            "startMs": int(sentence.get("start", 0)),
            "endMs": int(sentence.get("end", 0)),
            "text": str(sentence.get("text", "")).strip(),
        }
        for sentence in sentences
    ]
    duration_ms = int(float(audio_seconds(path) or 0) * 1000)
    payload = {
        "engine": ENGINE_PARA,
        "model": ENGINE_INFO[ENGINE_PARA]["name"],
        "segments": _normalize(segments, duration_ms) if duration_ms else segments,
        "text": str(item.get("text") or ""),
        "audioSeconds": round(duration_ms / 1000.0, 2) if duration_ms else None,
        "inferenceSeconds": round(time.time() - started, 2),
    }
    if on_progress:
        on_progress("done", 1.0)
    return payload


def transcribe_nano(path: str, device: str, on_progress: Optional[Callable] = None):
    if on_progress:
        on_progress("loading", None)
    model = load_nano(device)
    duration_ms = int(float(audio_seconds(path) or 0) * 1000)
    if on_progress:
        on_progress("transcribing", 0.05)
    started = time.time()
    result = model.generate(input=path, batch_size_s=120, return_time_stamps=True)
    item = result[0] if isinstance(result, list) and result else {}
    text = str(item.get("text") or "").strip()
    tokens = item.get("timestamps") or []
    if on_progress:
        on_progress("timing", 0.9)
    segments = _segments_from_tokens(text, tokens, duration_ms) if tokens else []
    if not segments:
        segments = _proportional_segments(text, duration_ms or 1)
    segments = _normalize(segments, duration_ms or 1) if duration_ms else segments
    if on_progress:
        on_progress("done", 1.0)
    return {
        "engine": ENGINE_NANO,
        "model": ENGINE_INFO[ENGINE_NANO]["name"],
        "segments": segments,
        "text": text,
        "audioSeconds": round(duration_ms / 1000.0, 2) if duration_ms else None,
        "inferenceSeconds": round(time.time() - started, 2),
    }


def transcribe(
    path: str,
    engine: str,
    device: Optional[str] = None,
    on_progress: Optional[Callable] = None,
    model_dir: Optional[str] = None,
):
    configure_model_dir(model_dir)
    resolved = detect_device(device)
    started = time.time()
    if engine == ENGINE_PARA:
        payload = transcribe_paraformer(path, resolved, on_progress)
    elif engine == ENGINE_NANO:
        payload = transcribe_nano(path, resolved, on_progress)
    else:
        raise AsrFailure("asr-bad-engine", "不支持的转写引擎：%s" % engine)
    payload["device"] = resolved
    payload["deviceName"] = device_label(resolved)
    if payload.get("audioSeconds") is None:
        payload["audioSeconds"] = audio_seconds(path)
    payload["totalSeconds"] = round(time.time() - started, 2)
    payload["modelDir"] = _MODEL_DIR or None
    if on_progress:
        on_progress("done", 1.0)
    return payload


def probe() -> dict:
    """Check the runtime and package installation without starting FunASR."""
    from importlib.metadata import PackageNotFoundError, version
    from importlib.util import find_spec

    info = {"ok": True, "engines": list(ENGINE_INFO.values())}
    try:
        import torch

        info["torch"] = torch.__version__
        info["cuda"] = torch.cuda.is_available()
        info["deviceName"] = device_label(detect_device())
    except Exception as error:  # pragma: no cover - environment dependent
        info["ok"] = False
        info["error"] = str(error)
        return info
    try:
        # Importing FunASR registers its models and can exceed the Host's
        # probe timeout. Actual transcription still imports the full package.
        if find_spec("funasr") is None:
            raise ModuleNotFoundError("找不到 funasr 包")
        try:
            info["funasr"] = version("funasr")
        except PackageNotFoundError:
            info["funasr"] = "unknown"
    except Exception as error:  # pragma: no cover - environment dependent
        info["ok"] = False
        info["error"] = "funasr 不可用：%s" % error
    info["loaded"] = {key: key in _CACHE for key in ("paraformer", "nano")}
    info["modelDir"] = _MODEL_DIR or None
    info["cacheDirs"] = cache_dirs(_MODEL_DIR)
    return info


def dumps(value) -> str:
    return json.dumps(value, ensure_ascii=False)
