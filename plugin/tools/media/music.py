"""Local rhythm, structure and vocal-band competition estimates. All times are ms."""
import numpy as np


def db(power):
    return 10 * np.log10(np.maximum(power, 1e-12))


def rhythm(samples, tags):
    """Use positive spectral flux and periodic onsets. Never infer tempo from a tag."""
    from scipy.signal import find_peaks
    if len(samples) < 16000 or np.max(np.abs(samples)) < 0.002:
        return []
    frames = np.lib.stride_tricks.sliding_window_view(samples, 640)[::160]
    spectrum = np.abs(np.fft.rfft(frames * np.hanning(640)))[:, 1:]
    flux = np.maximum(0, np.diff(np.log1p(spectrum * 5), axis=0)).mean(axis=1)
    peaks = find_peaks(flux, distance=12, prominence=max(0.025, np.std(flux) * .5))[0]
    music = [(row["startMs"], row["endMs"]) for row in tags
             if any(x["score"] >= .15 and any(s in x["label"].lower() for s in
                    ("music", "singing", "guitar", "piano", "drum", "instrument")) for x in row["labels"])]
    result = [dict(kind="music", startMs=a, endMs=b) for a, b in music]
    duration = len(samples) // 16
    # Overlapping contexts with disjoint reporting regions allow tempo changes.
    for start in range(0, len(flux), 400):
        end = min(start + 400, len(flux))
        p = peaks[(peaks >= start - 220) & (peaks < end + 220)]
        if len(p) < 5:
            continue
        gaps = np.diff(p)
        lags = np.arange(30, 101)
        # Penalize double tempo when the dominant interval is a whole beat.
        ratios = gaps[:, None] / lags
        match = np.exp(-.5 * ((ratios - np.rint(ratios)) / .065) ** 2)
        weights = np.where(np.rint(ratios) == 1, 1., .65)
        scores = (match * weights).mean(axis=0)
        lag = lags[np.argmax(scores)]
        supported = any(b > start * 10 and a < end * 10 for a, b in music)
        if max(scores) < (.37 if supported else .72):
            continue
        phase = np.abs((p[:, None] - p + lag / 2) % lag - lag / 2)
        aligned = phase[np.argmax((phase < lag * .14).sum(axis=1))] < lag * .16
        if aligned.mean() < (.45 if supported else .7):
            continue
        beat_ms = [int(i * 10 + 20) for i in p[aligned] if start <= i < end]
        if beat_ms:
            result.append(dict(kind="tempo", startMs=max(start * 10, beat_ms[0] - int(lag) * 5),
                               endMs=min(duration, end * 10, beat_ms[-1] + int(lag) * 10),
                               bpm=round(6000 / int(lag), 1), beats=beat_ms,
                               confidence=round(float(max(scores)), 3)))
    # Novelty from cosine change in band profiles and energy across adjacent seconds.
    bands = np.add.reduceat(spectrum ** 2, [0, 4, 10, 20, 40, 80, 160], axis=1)
    measures = []
    for pos in range(100, len(bands) - 100, 25):
        t = pos * 10 + 20
        if not any(a - 500 <= t <= b + 500 for a, b in music):
            continue
        before = bands[pos - 100:pos].mean(axis=0)
        after = bands[pos:pos + 100].mean(axis=0)
        # Normalize FFT energy to full scale and ignore silent/silent pairs.
        levels = db(np.array([before.sum(), after.sum()]) * 2 / (640 * np.sum(np.hanning(640) ** 2)))
        if max(levels) < -55:
            continue
        change = 1 - np.dot(before, after) / max(1e-12, np.linalg.norm(before) * np.linalg.norm(after))
        delta = float(np.diff(np.maximum(levels, -80))[0])
        if abs(delta) > 6 or change > .4:
            measures.append((abs(delta) + 12 * change, t, delta, change))
    used = []
    for _, t, delta, change in sorted(measures, reverse=True):
        if all(abs(t - u) > 1400 for u in used):
            result.append(dict(kind="change", startMs=t, endMs=t + 10, deltaDb=round(delta, 1),
                               spectralChange=round(float(change), 2)))
            used.append(t)
    return result


def separate(samples, engine):
    """Overlap-add four HTDemucs estimates. The canonical library source is mono."""
    from scipy.signal import resample_poly
    length = 343980
    overlap = 44100
    mono = resample_poly(samples, 441, 160)
    stems = np.zeros((2, len(mono)), dtype=np.float32)
    gains = np.zeros(len(mono), dtype=np.float32)
    for pos in range(0, len(mono), length - overlap):
        part = mono[pos:pos + length]
        n = len(part)
        pad = (length - n) // 2
        padded = np.pad(part, (pad, length - n - pad))
        mix = np.stack((padded, padded))[None].astype(np.float32)
        out = engine.run(["stems"], {"mix": mix})[0][0, :, :, pad:pad + n].mean(axis=1)
        weight = np.minimum(np.arange(n) + 1, np.arange(n, 0, -1)).clip(max=overlap) / overlap
        stems[0, pos:pos + n] += out[3] * weight
        stems[1, pos:pos + n] += out[:3].sum(axis=0) * weight
        gains[pos:pos + n] += weight
        if pos + n == len(mono):
            break
    return resample_poly(stems / gains, 160, 441, axis=1)[:, :len(samples)]


def masking(stems):
    """Estimated energy ratios of accompaniment to vocals, never audibility claims."""
    result = []
    for i in range(0, stems.shape[1], 8000):
        part = stems[:, i:i + 8000]
        if part.shape[1] < 1600:
            continue
        # 50 ms Hann power windows, averaged over each half second.
        frames = np.lib.stride_tricks.sliding_window_view(part, 800, axis=1)[:, ::400]
        win = np.hanning(800)
        power = (np.abs(np.fft.rfft(frames * win)) ** 2).mean(axis=1) * 2 / (800 * np.sum(win ** 2))
        edges = [5, 15, 50, 100, 200, 300]
        bands = np.stack([power[:, a:b].sum(axis=1) for a, b in zip(edges, edges[1:])], axis=1)
        vocal, bed = db(bands.sum(axis=1))
        if vocal < -52 or bed < -58 or vocal < bed - 24:
            continue
        ratios = db(bands[1]) - db(bands[0])
        active = db(bands[0]) >= max(vocal - 20, -60)
        # A loud bass line alone should not count as mid-band masking.
        mids = active[1:4]
        if not mids.any():
            continue
        competition = float(np.median(ratios[1:4][mids]))
        risk = "high" if competition >= 0 else "medium" if competition >= -6 else "low"
        result.append(dict(kind="mask", startMs=i // 16, endMs=(i + part.shape[1]) // 16, risk=risk,
                           voiceDb=round(float(vocal), 1), bedDb=round(float(bed), 1),
                           bandsDb=[round(float(x), 1) if ok else None for x, ok in zip(ratios, active)]))
    return result
