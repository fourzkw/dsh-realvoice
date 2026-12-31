"""Stereo HTDemucs, sharing the bounded overlap-add path with RoFormer."""
from pathlib import Path
import sys
import wave

sys.path.insert(0, str(Path(__file__).resolve().parent))
from stem_io import split, windows

LENGTH = 343980


def separate(source, voices, bed, predict, np):
    def estimate(samples):
        n = len(samples)
        pad = (LENGTH - n) // 2
        region = slice(pad, pad + n)
        batch = np.zeros((1, 2, LENGTH), dtype=np.float32)
        batch[0, :, region] = samples.T
        stems = predict(batch)
        if stems.shape != (1, 4, 2, LENGTH) or not np.isfinite(stems).all():
            raise ValueError("Incompatible separation model")
        # Project the two estimates onto the input mixture before rounding.
        vocal = stems[0, 3, :, region].T
        backing = stems[0, :3, :, region].sum(axis=0).T
        return .5 * (samples + vocal - backing)

    split(source, voices, bed, windows(source, LENGTH), estimate, np, LENGTH)


if __name__ == "__main__":
    model, source_path, vocal_path, bed_path, packages = sys.argv[1:]
    if packages:
        sys.path.insert(0, packages)
    import numpy as np
    import onnxruntime as ort
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    options.enable_cpu_mem_arena = False
    # Optimizing this fixed-shape graph materializes multi-GiB intermediates
    # before the first frame. Use the exported graph as it stands.
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
    engine = ort.InferenceSession(str(Path(model)), options, providers=["CPUExecutionProvider"])
    with wave.open(source_path, "rb") as source, wave.open(vocal_path, "wb") as vocal, wave.open(bed_path, "wb") as bed:
        separate(source, vocal, bed, lambda batch: engine.run(["stems"], {"mix": batch})[0], np)
