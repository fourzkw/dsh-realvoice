"""One offline, CPU-only JSONL worker per scan. Never persist PCM or echo input."""
import base64
from functools import lru_cache
import json
from pathlib import Path
import sys


@lru_cache(None)
def model(name):
    import onnxruntime as ort
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    opts.enable_cpu_mem_arena = False
    return ort.InferenceSession(str(root / name), opts, providers=["CPUExecutionProvider"])


def encoded(values):
    return base64.b64encode(values.tobytes()).decode("ascii")


def vector(values):
    norm = np.linalg.norm(values)
    if not np.isfinite(norm) or norm < 1e-9:
        raise ValueError("Invalid embedding")
    return encoded((values / norm).astype("<f4"))


def yamnet(samples):
    # Preserve short events as individual 960 ms embeddings with 480 ms hops.
    padded = np.pad(samples, (0, max(0, 15600 - len(samples))))
    rows = model("yamnet.onnx").run(["output_1"], {"waveform": padded})[0]
    return [(i * 480, min(len(samples) // 16, i * 480 + 960), row)
            for i, row in enumerate(rows) if i * 7680 < len(samples)]


@lru_cache(None)
def mel_bank():
    # HTSAT unfused uses a Slaney-normalized mel bank, periodic Hann and dB power.
    cfg = json.loads((root / "clap" / "preprocessor_config.json").read_text(encoding="utf-8"))
    if [cfg[k] for k in ("sampling_rate", "hop_length", "fft_window_size", "feature_size",
                         "frequency_min", "frequency_max", "nb_max_samples", "padding", "truncation")] != [
            48000, 480, 1024, 64, 50, 14000, 480000, "repeatpad", "rand_trunc"]:
        raise ValueError("Incompatible CLAP preprocessing")
    step = np.log(6.4) / 27
    mels = np.linspace(.75, 15 + np.log(14) / step, 66)
    hz = np.where(mels < 15, mels / .015, 1000 * np.exp((mels - 15) * step))
    slopes = (np.arange(513)[:, None] * (48000 / 1024) - hz)
    triangle = np.minimum(slopes[:, :-2] / np.diff(hz)[:-1], -slopes[:, 2:] / np.diff(hz)[1:])
    return np.maximum(0, triangle) * 2 / (hz[2:] - hz[:-2])


def features(audio):
    audio = np.tile(audio, 480000 // len(audio))
    padded = np.pad(np.pad(audio, (0, 480000 - len(audio))), 512, mode="reflect")
    frames = np.lib.stride_tricks.sliding_window_view(padded, 1024)[::480]
    spec = np.fft.rfft(frames * np.hanning(1025)[:-1]).astype(np.complex64)
    power = np.abs(spec).astype(np.float64) ** 2
    return (10 * np.log10(np.maximum(1e-10, power @ mel_bank()))).astype(np.float32)[None, None]


def clap(samples):
    from scipy.signal import resample_poly
    audio = resample_poly(samples, 3, 1)
    return vector(model("clap/audio.onnx").run(None, {"input_features": features(audio)})[0][0])


def text_vector(query):
    from tokenizers import Tokenizer
    tokenizer = Tokenizer.from_file(str(root / "clap/tokenizer.json"))
    tokenizer.enable_truncation(max_length=77)
    ids = np.array([tokenizer.encode(query).ids], dtype=np.int64)
    return vector(model("clap/text.onnx").run(None, {"input_ids": ids})[0][0])


@lru_cache(None)
def speakers():
    import sherpa_onnx as sherpa
    from analysis_models import speaker_engine
    return speaker_engine(speaker_dir), sherpa.SpeakerEmbeddingExtractor(
        sherpa.SpeakerEmbeddingExtractorConfig(model=str(speaker_dir / "embedding.onnx"), num_threads=2))


def diarization(samples):
    engine, extractor = speakers()
    turns = [[round(r.start * 1000), round(r.end * 1000), r.speaker]
             for r in engine.process(samples).sort_by_start_time()]
    vectors = {}
    # Only use single-speaker regions to link turns across windows.
    coverage = np.zeros(len(samples), dtype=np.int16)
    for a, b, _ in turns:
        coverage[a * 16:b * 16] += 1
    for label in sorted({t[2] for t in turns}):
        parts = [samples[a * 16:b * 16][coverage[a * 16:b * 16] == 1]
                 for a, b, n in turns if n == label]
        part = np.concatenate(parts)[:160000]
        if len(part) < 16000:
            continue
        stream = extractor.create_stream()
        stream.accept_waveform(16000, part)
        stream.input_finished()
        if extractor.is_ready(stream):
            vectors[label] = vector(np.asarray(extractor.compute(stream)))
    return {"turns": turns, "voices": vectors}


@lru_cache(None)
def tagger():
    from ced_events import event_engine
    return event_engine(event_dir)


def process(item):
    if "query" in item:
        return {"vector": text_vector(item["query"])}
    raw = base64.b64decode(item["pcm"], validate=True)
    if not 0 < len(raw) <= 30 * 32000 or len(raw) % 2:
        raise ValueError("Invalid PCM")
    samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768
    if item.get("reference"):
        rows = [v for a, b, v in yamnet(samples) if np.max(np.abs(samples[a*16:b*16])) > .001]
        return {"vector": vector(np.mean(rows, axis=0)) if rows else None}
    if item.get("preview"):
        from music import separate
        parts = separate(samples, model("htdemucs.onnx"))
        return {"stems": [encoded(np.rint(s.clip(-1, 1) * 32767).astype("<i2")) for s in parts]}
    result = {"tags": [], "vectors": [], "music": []}
    if len(samples) < 1600 or np.max(np.abs(samples)) < .001:
        return result
    options = item["options"]
    if options["events"]:
        from ced_events import classify
        result["tags"] = classify(samples, tagger(), np)
    if options["speakers"] and len(samples) >= 16000:
        result.update(diarization(samples))
    if options["sound"]:
        for a, b, v in yamnet(samples):
            if b > a and np.max(np.abs(samples[a*16:b*16])) > .001:
                result["vectors"].append(["sound", a, b, vector(v)])
    if options["clap"]:
        for i in range(0, len(samples), 48000):
            part = samples[i:i + 80000]
            if np.max(np.abs(part)) > .001:
                result["vectors"].append(["clap", i // 16, (i + len(part)) // 16, clap(part)])
            if i + len(part) >= len(samples):
                break
    if options["music"]:
        from music import rhythm
        result["music"] = rhythm(samples, result["tags"])
    if options["stems"]:
        from music import separate, masking
        result["music"].extend(masking(separate(samples, model("htdemucs.onnx"))))
    return result


if __name__ == "__main__":
    root, event_dir, speaker_dir = map(Path, sys.argv[1:4])
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    for extra in sys.argv[4:]:
        sys.path.insert(0, extra)
    import numpy as np
    while True:
        line = sys.stdin.buffer.readline(1400000)
        if not line:
            break
        try:
            if not line.endswith(b"\n"):
                raise ValueError("Oversize request")
            print(json.dumps(process(json.loads(line)), allow_nan=False, separators=(",", ":")), flush=True)
        except Exception:
            print('{"failed":true}', flush=True)
            break
