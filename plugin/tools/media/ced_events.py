"""Classify bounded PCM windows offline using the optional sherpa-onnx CED model."""
import json
from pathlib import Path
import sys


def event_engine(model):
    import sherpa_onnx as sherpa
    return sherpa.AudioTagging(config=sherpa.AudioTaggingConfig(
        model=sherpa.AudioTaggingModelConfig(ced=str(model / "model.int8.onnx"), num_threads=3, provider="cpu"),
        labels=str(model / "class_labels_indices.csv"), top_k=4))


def classify(pcm, tagger, np):
    results = []
    # Evidence times are window extents, not inferred onsets. Use overlapping
    # windows so a short event at the boundary is not systematically split.
    for first in range(0, len(pcm), 32000):
        part = pcm[first:first + 64000]
        if np.max(np.abs(part)) >= 0.002:
            stream = tagger.create_stream()
            stream.accept_waveform(16000, np.pad(part, (0, max(0, 16000 - len(part)))))
            scores = tagger.compute(stream)
            labels = [{"label": row.name, "score": round(float(row.prob), 4)}
                      for row in scores if 0.06 <= row.prob <= 1]
            results.append({"startMs": first // 16, "endMs": round((first + len(part)) / 16), "labels": labels})
        if first + len(part) == len(pcm):
            break
    return results


def main():
    if len(sys.argv) == 3:
        sys.path.insert(0, str(Path(sys.argv[2]).resolve()))
    import numpy as np
    raw = sys.stdin.buffer.read(60 * 32000 + 1)
    if not raw or len(raw) % 2 or len(raw) > 60 * 32000:
        raise ValueError("invalid audio")
    pcm = np.frombuffer(raw, dtype="<i2").astype("float32") / 32768
    print(json.dumps(classify(pcm, event_engine(Path(sys.argv[1])), np), ensure_ascii=True))


if __name__ == "__main__":
    main()
