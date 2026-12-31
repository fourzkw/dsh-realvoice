"""Split an isolated stereo vocal with UVR_MDXNET_KARA_2 (offline, CPU)."""
import hashlib
import sys
import wave

RATE = 44100
N_FFT = 5120
HOP = 1024
BINS = 2048
FRAMES = 256
LENGTH = HOP * (FRAMES - 1)
MARGIN = HOP * 8
OVERLAP = HOP * 48
CORE = LENGTH - 2 * MARGIN
STEP = CORE - OVERLAP
COMPENSATE = 1.065
MODEL_SHA256 = "bf32e15105a09c0f7dddd2b67346146334d6f3ecb399ed7638eba2ab07cbf5f4"


def separator(session, np):
    # Periodic Hann, centered STFT. MDX packs L.real, L.imag, R.real, R.imag.
    window = np.hanning(N_FFT + 1)[:-1].astype(np.float32)
    norm = np.zeros(LENGTH + N_FFT, np.float32)
    for start in range(0, LENGTH + 1, HOP):
        norm[start:start + N_FFT] += window ** 2
    center = slice(N_FFT // 2, -N_FFT // 2)

    def predict(block):
        padded = np.pad(block.T, ((0, 0), (N_FFT // 2, N_FFT // 2)), mode="reflect")
        frames = np.lib.stride_tricks.sliding_window_view(padded, N_FFT, axis=1)[:, ::HOP]
        spec = np.fft.rfft(frames * window, axis=-1)[:, :, :BINS].transpose(0, 2, 1)
        features = np.stack((spec.real, spec.imag), axis=1).reshape(1, 4, BINS, FRAMES)
        features = np.ascontiguousarray(features, dtype=np.float32)
        features[:, :, :3] = 0
        # Karaoke 2's primary "Instrumental" estimate on a vocal stem is
        # the backing vocal. Average opposite polarities to reduce MDX noise.
        def run(x):
            y, = session.run(["output"], {"input": x})
            if y.shape != x.shape or not np.isfinite(y).all():
                raise ValueError("Invalid karaoke output")
            return y[0]

        packed = (run(features) - run(-features)) * (0.5 * COMPENSATE)
        masked = packed[::2] + 1j * packed[1::2]
        decoded = np.fft.irfft(masked.transpose(0, 2, 1), n=N_FFT, axis=-1)
        result = np.zeros((2, LENGTH + N_FFT), np.float32)
        for i, start in enumerate(range(0, LENGTH + 1, HOP)):
            result[:, start:start + N_FFT] += decoded[:, i] * window
        return (result[:, center] / norm[center]).T

    return predict


def split(source, lead, harmony, predict, np):
    size = source.getnframes()
    if (source.getnchannels(), source.getframerate(), source.getsampwidth()) != (2, RATE, 2) or not size:
        raise ValueError("Expected stereo 44.1 kHz PCM16")
    for stream in (lead, harmony):
        stream.setparams((2, 2, RATE, 0, "NONE", "not compressed"))
    fade = np.sin(np.linspace(0, np.pi / 2, OVERLAP, dtype=np.float32))[:, None] ** 2
    tail = None
    for pos in range(0, size, STEP):
        start = max(0, pos - MARGIN)
        source.setpos(start)
        raw = source.readframes(min(size, pos + CORE + MARGIN) - start)
        samples = np.frombuffer(raw, dtype="<i2").reshape(-1, 2)
        block = np.zeros((LENGTH, 2), dtype=np.float32)
        offset = start + MARGIN - pos
        block[offset:offset + len(samples)] = samples / 32768.0
        count = min(CORE, size - pos)
        last = pos + count == size
        backing = predict(block)[MARGIN:MARGIN + count]
        if backing.shape != (count, 2) or not np.isfinite(backing).all():
            raise ValueError("Invalid backing vocals")
        if tail is not None:
            backing[:OVERLAP] = backing[:OVERLAP] * fade + tail * (1 - fade)
        keep = count if last else STEP
        if not last:
            tail = backing[keep:].copy()
        # Derive the other stem after overlap and rounding. Constrain both
        # stems to PCM16 so their sample-wise sum exactly recovers the input.
        original = samples[pos - start:pos - start + keep].astype(np.int32)
        bg = np.clip(np.rint(backing[:keep] * 32768), np.maximum(-32768, original - 32767),
                     np.minimum(32767, original + 32768)).astype(np.int32)
        lead.writeframesraw((original - bg).astype("<i2").tobytes())
        harmony.writeframesraw(bg.astype("<i2").tobytes())
        print((pos + keep) / size, flush=True)
        if last:
            break


if __name__ == "__main__":
    model, source_path, lead_path, harmony_path, packages = sys.argv[1:]
    digest = hashlib.sha256()
    with open(model, "rb") as weights:
        for chunk in iter(lambda: weights.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != MODEL_SHA256:
        raise ValueError("Expected UVR_MDXNET_KARA_2")
    if packages:
        sys.path.insert(0, packages)
    import numpy as np
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    options.enable_cpu_mem_arena = False
    engine = ort.InferenceSession(model, options, providers=["CPUExecutionProvider"])
    with wave.open(source_path, "rb") as src, wave.open(lead_path, "wb") as fg, wave.open(harmony_path, "wb") as bg:
        split(src, fg, bg, separator(engine, np), np)
