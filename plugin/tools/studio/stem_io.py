"""Stereo PCM I/O shared by studio separators."""

RATE = 44100


def windows(source, length):
    """Half-window strides, ending with a full window wherever possible."""
    if not source.getnframes():
        raise ValueError("Empty input")
    last = max(0, source.getnframes() - length)
    return [*range(0, last, length // 2), last]


def read(source, n, np):
    if (source.getframerate(), source.getnchannels(), source.getsampwidth()) != (RATE, 2, 2):
        raise ValueError("Expected stereo 44.1 kHz PCM16")
    return np.frombuffer(source.readframes(n), dtype="<i2").reshape(-1, 2)


def split(source, target, others, starts, predict, np, length):
    """Overlap-add to disk. The optional complement sums exactly to the input."""
    size = source.getnframes()
    for dest in (target, others):
        if dest is not None:
            dest.setparams((2, 2, RATE, 0, "NONE", "not compressed"))
    total = np.zeros((length, 2), np.float32)
    weight = np.zeros((length, 1), np.float32)
    pos = 0
    for i, start in enumerate(starts):
        if start != pos:
            raise ValueError("Discontinuous window")
        source.setpos(start)
        original = read(source, length, np)
        n = len(original)
        samples = original.astype(np.float32) / 32768
        estimate = predict(samples)
        if estimate.shape != samples.shape or not np.isfinite(estimate).all():
            raise ValueError("Invalid separation result")
        window = np.maximum(np.hanning(n), .001).astype(np.float32)[:, None]
        total[:n] += estimate * window
        weight[:n] += window
        count = (starts[i + 1] if i + 1 < len(starts) else size) - pos
        if not 0 < count <= n:
            raise ValueError("Incomplete window")
        lead = np.rint(total[:count] / weight[:count] * 32768).clip(-32768, 32767).astype(np.int32)
        if others is not None:
            pcm = original[:count].astype(np.int32)
            lead = np.clip(lead, pcm - 32767, pcm + 32768)
            others.writeframesraw((pcm - lead).astype("<i2").tobytes())
        target.writeframesraw(lead.astype("<i2").tobytes())
        for buf in (total, weight):
            buf[:-count] = buf[count:]
            buf[-count:] = 0
        pos += count
        print(pos / size, flush=True)
    if pos != size:
        raise ValueError("Incomplete result")
