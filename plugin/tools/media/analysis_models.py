"""Offline diarization and sentence embeddings, with bounded stdin/stdout."""
import json
from pathlib import Path
import sys


def speaker_engine(directory):
    import sherpa_onnx as sherpa
    config = sherpa.OfflineSpeakerDiarizationConfig(
        segmentation=sherpa.OfflineSpeakerSegmentationModelConfig(
            pyannote=sherpa.OfflineSpeakerSegmentationPyannoteModelConfig(
                model=str(directory / "model.onnx"))),
        embedding=sherpa.SpeakerEmbeddingExtractorConfig(
            model=str(directory / "embedding.onnx")),
        clustering=sherpa.FastClusteringConfig(num_clusters=-1, threshold=0.5),
        min_duration_on=0.3, min_duration_off=0.4)
    if not config.validate():
        raise ValueError("Invalid models")
    engine = sherpa.OfflineSpeakerDiarization(config)
    if engine.sample_rate != 16000:
        raise ValueError("Invalid sample rate")
    return engine


def diarize(directory, np):
    raw = sys.stdin.buffer.read(60 * 32000 + 1)
    if not raw or len(raw) % 2 or len(raw) > 60 * 32000:
        raise ValueError("Invalid PCM")
    engine = speaker_engine(directory)
    samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768
    rows = engine.process(samples).sort_by_start_time()
    print(json.dumps([[round(r.start * 1000), round(r.end * 1000), r.speaker] for r in rows]))


def embed(directory, np):
    from tokenizers import Tokenizer
    import onnxruntime as ort
    texts = json.loads(sys.stdin.buffer.read(1024 * 1024))
    if not 1 <= len(texts) <= 513 or not all(isinstance(s, str) and len(s) <= 300 for s in texts):
        raise ValueError("Invalid text batch")
    tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
    tokenizer.enable_truncation(max_length=128)
    tokenizer.enable_padding(pad_id=tokenizer.token_to_id("<pad>") or 0)
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 3
    model = ort.InferenceSession(str(directory / "model.onnx"), opts, providers=["CPUExecutionProvider"])
    inputs = [i.name for i in model.get_inputs()]
    for base in range(0, len(texts), 16):
        batch = tokenizer.encode_batch(texts[base:base + 16])
        ids = np.asarray([t.ids for t in batch], dtype=np.int64)
        mask = np.asarray([t.attention_mask for t in batch], dtype=np.int64)
        tensors = {"input_ids": ids, "attention_mask": mask, "token_type_ids": np.zeros_like(ids)}
        hidden = model.run(None, {k: tensors[k] for k in inputs})[0]
        vectors = (hidden * mask[..., None]).sum(axis=1) / mask.sum(axis=1, keepdims=True).clip(min=1)
        vectors /= np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-9)
        sys.stdout.buffer.write(vectors.astype("<f4").tobytes())


if __name__ == "__main__":
    if len(sys.argv) == 4:
        sys.path.insert(0, str(Path(sys.argv[3]).resolve()))
    import numpy as np
    {"speakers": diarize, "semantic": embed}[sys.argv[1]](Path(sys.argv[2]), np)
