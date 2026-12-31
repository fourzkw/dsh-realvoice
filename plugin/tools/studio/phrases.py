"""Choose quiet phrase boundaries and stream a sample-aligned vocal take."""
from pathlib import Path

import numpy as np
import soundfile as sf


def boundaries(source, prompt_seconds):
    """A 10 ms level trace is enough to plan even a multi-hour input."""
    rate, size = source.samplerate, source.frames
    hop = rate // 100
    levels = []
    source.seek(0)
    for block in source.blocks(blocksize=hop * 500, dtype="float32", always_2d=True):
        mono = block.mean(axis=1)
        power = np.pad(mono, (0, -len(mono) % hop)).reshape(-1, hop) ** 2
        levels.append(power.mean(axis=1))
    # Budget for the reference, context either side of each cut, and
    # acoustic model framing inside Seed-VC's 30 second context.
    limit = int(100 * min(18, 28.8 - prompt_seconds))
    if limit < 600 or not levels:
        raise ValueError("Invalid SVC duration")
    level = np.concatenate(levels)
    smoothed = np.convolve(level, np.ones(15) / 15, mode="same")
    db = 10 * np.log10(smoothed + 1e-12)
    floor = max(-75, db.max() - 42)
    edges = [0]
    while len(level) - edges[-1] > limit:
        left = edges[-1]
        right = min(left + limit, len(level) - 300)
        options = np.arange(left + limit // 2, right + 1)
        # Favor quieter breaks. If equally quiet, prefer fewer model calls.
        cost = np.maximum(floor, db[options]) + .008 * (right - options)
        edges.append(int(options[np.argmin(cost)]))
    return [i * hop for i in edges] + [size]


def join(previous, current, fade):
    # Weight the two predictions equally at the center. Guard uncorrelated
    # vowels against a dip without boosting in-phase estimates.
    a, b = previous, current[:len(previous)]
    norm = np.sqrt(np.sum(a ** 2) * np.sum(b ** 2))
    corr = np.clip(np.dot(a, b) / max(norm, 1e-8), 0, 1)
    power = 1 - 2 * (1 - corr) * fade * (1 - fade)
    current[:len(a)] = (a * (1 - fade) + b * fade) / np.sqrt(power)


def render(request, rate, predict, progress):
    """Models receive context on both sides. Only a short crossfade is kept."""
    source_path = str(Path(request.output).with_name("phrase.wav"))
    with sf.SoundFile(request.input) as source, sf.SoundFile(
            request.output, mode="w", samplerate=rate, channels=1, subtype="PCM_16") as output:
        sr, n = source.samplerate, source.frames
        edges = boundaries(source, sf.info(request.reference).duration)
        pad, overlap = round(.45 * sr), round(.06 * rate)
        fade = np.sin(np.linspace(0, np.pi / 2, 2 * overlap, dtype=np.float32)) ** 2
        tail = None
        for i, (start, end) in enumerate(zip(edges, edges[1:])):
            left, right = start - pad, end + pad
            source.seek(max(left, 0))
            mono = source.read(min(n, right) - source.tell(), dtype="float32", always_2d=True).mean(1)
            mono = np.pad(mono, (max(0, -left), max(0, right - n)))
            first = round(start * rate / sr) - (overlap if start else 0)
            last = round(end * rate / sr) + (overlap if end < n else 0)
            offset = first - round(left * rate / sr)
            if np.max(np.abs(mono)) < 1e-4:
                part = np.zeros(last - first, dtype=np.float32)
            else:
                sf.write(source_path, mono, sr, subtype="PCM_16")
                predicted = predict(source_path, i)
                if (predicted.ndim != 1 or not np.isfinite(predicted).all()
                        or abs(len(predicted) - len(mono) * rate / sr) > .15 * rate):
                    raise ValueError("Invalid SVC output")
                part = predicted[offset:offset + last - first].copy()
            if tail is not None:
                join(tail, part, fade)
            if end < n:
                tail = part[-2 * overlap:].copy()
                part = part[:-2 * overlap]
            output.write(part)
            progress(end / n)
        if output.tell() != round(n * rate / sr):
            raise ValueError("Vocal length mismatch")
