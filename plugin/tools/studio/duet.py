"""Optional two-singer refinement of a local ACappellaSet extraction."""
import contextlib
import hashlib
from pathlib import Path
import sys

FRAME = 441  # 10 ms at the separator sampling rate
SHA256 = "edd8bd0782f85ebb8a6b26bec47808b3130d15c2ccd49c741d2ff5983cb6c359"


def identify(vectors, identity, ratio, other):
    """Use the competing timbre only when both estimates carry enough energy."""
    scores = vectors @ identity
    rank = scores
    if ratio > .12:
        first = int(scores.argmax())
        second = 1 - first
        if (scores[first] > .45 and scores[second] < .35 and scores[first] - scores[second] > .24
                and vectors[first] @ vectors[second] < .60):
            candidate = vectors[second]
            if other is None:
                other = candidate
            elif other @ candidate > .42:
                other = other * .65 + candidate * .35
                other = other / (other @ other) ** .5
        # Two short solo turns can land in different estimates. Order them
        # by contrast, keeping the requested singer as the stronger cue.
        if other is not None:
            rank = scores - .5 * (vectors @ other)
    first = int(rank.argmax())
    return scores, first, float(rank[first] - rank[1 - first]), other


def load(directory, device, torch):
    from torchaudio.transforms import Resample

    sys.path.insert(0, directory)
    with contextlib.redirect_stdout(sys.stderr):
        from look2hear.models import UNMIXX
        model = UNMIXX(sample_rate=24000, out_channels=128, in_channels=256,
                       num_blocks=8, upsampling_depth=5, win=960, stride=240, num_sources=2)
    with open(Path(directory) / "ckpt/best.ckpt", "rb") as f:
        if hashlib.sha256(f.read()).hexdigest() != SHA256:
            raise ValueError("Unregistered duet checkpoint")
        f.seek(0)
        state = torch.load(f, map_location="cpu", weights_only=True)
    weights = state.get("state_dict", state)
    model.load_state_dict({k.removeprefix("audio_model."): v for k, v in weights.items()}, strict=True)
    model.to(device).eval()
    down = Resample(44100, 24000).to(device)
    up = Resample(24000, 44100).to(device)

    # Track a competing singer only after a confident two-voice estimate.
    # The running embedding lives in this worker, for this file alone.
    other = None

    def predict(audio, features, identity):
        nonlocal other
        x = down(audio.mean(0))
        stems = model(x[None, None], istest=True)[0].squeeze(0)
        if stems.shape != (2, len(x)) or not torch.isfinite(stems).all():
            raise ValueError("Invalid duet estimates")
        pair = up(stems)[:, :audio.shape[1]]
        vectors = features(pair[:, None])
        energy = pair.square().unflatten(1, (-1, FRAME)).mean(2)
        power = energy.sum(1)
        ratio = float(power.min() / power.max().clamp_min(1e-9))
        scores, first, margin, other = identify(vectors, identity, ratio, other)

        # A single estimate can hold alternating voices. Re-score turns when
        # little sound is shared in time and no reliable split is available.
        if ratio < .04 or ((ratio < .16 or margin < .18) and energy.amin(0).sum() < .035 * power.sum()):
            return turns(audio, features, identity, other, float(scores[power.argmax()]), torch)
        if scores[first] < .35 or margin < .08:
            return None
        return remix(audio, pair, first, torch)

    return predict


def turn_mask(scores, energy, np):
    # Scores are centered at 0.75, 1.0, ..., 9.25 s. Move each transition
    # to a nearby energy minimum before a short, click-free fade.
    smooth = np.convolve(np.pad(scores, 1, mode="edge"), [.25, .5, .25], mode="valid")
    active = smooth >= 0
    changes = np.flatnonzero(active[1:] != active[:-1])
    gains = np.full(len(energy), float(active[0]), dtype=np.float32)
    for i in changes:
        center = round(87.5 + i * 25)
        left = max(center - 75, 0)
        right = min(center + 76, len(energy))
        penalty = ((np.arange(left, right) - center) / 25) ** 2
        boundary = left + np.argmin(np.log(energy[left:right] + 1.e-10) + penalty)
        gains[boundary:] = active[i + 1]
    return np.convolve(np.pad(gains, 4, mode="edge"), np.hanning(9) / 4, mode="valid")


def turns(mix, features, identity, other, confidence, torch):
    import numpy as np
    stable = confidence > .66
    if stable and other is None:
        return mix
    parts = features(mix.unfold(1, 150 * FRAME, 25 * FRAME).transpose(0, 1))
    local = parts @ identity
    if other is None:
        # Stabilize short vowels with the longer window's confidence.
        margin = local - float(np.clip(.34 - .2 * (confidence - .50), .30, .41))
    else:
        margin = local - parts @ other
        if stable and margin.min() >= -.25:
            return mix
    level = mix.square().unflatten(1, (-1, FRAME)).mean((0, 2))
    gains = turn_mask(margin.cpu().numpy(), level.cpu().numpy(), np)
    envelope = mix.new_tensor(gains)[None, None]
    return torch.nn.functional.interpolate(envelope, size=mix.shape[1], mode="linear", align_corners=False)[0] * mix


def remix(mix, pair, first, torch):
    # Reapply the lead's complex estimate. Share the remaining stereo and
    # high-frequency information without collapsing either track to mono.
    fft = 4096
    window = torch.hann_window(fft, device=mix.device)
    spec = torch.stft(torch.cat([mix, pair]), fft, 512, window=window, return_complex=True)
    sources = spec[2:]
    primary, secondary = sources[first], sources[1 - first]
    a, b = primary.abs().square(), secondary.abs().square()
    total = a + b
    mask = a / total.clamp_min(1e-12)
    # The estimates are band-limited to 12 kHz. Use upper vocal harmonics
    # to assign sibilants above the model's effective bandwidth.
    band = slice(round(3800 * fft / 44100), round(10300 * fft / 44100))

    def smooth(x, width):
        return torch.nn.functional.avg_pool1d(x.sum(0)[None], width, 1, width // 2)

    mask[round(10800 * fft / 44100):] = smooth(a[band], 5) / smooth(total[band], 5).clamp_min(1e-12)
    lead = primary + (spec[:2] - sources.sum(0)) * mask

    # At the end of a duet the quieter estimate may be a scaled copy of
    # the remaining singer. Only fold back highly correlated, unequal stems.
    width = 85  # about a second at 512 samples per hop
    p, q = smooth(a, width), smooth(b, width)
    cross = smooth((primary * secondary.conj()).real, width).abs()
    coherence = cross / (p * q).clamp_min(1e-12).sqrt()
    balance = torch.minimum(p, q) / torch.maximum(p, q).clamp_min(1e-12)
    duplicate = ((coherence - .27) / .32).clamp(0, 1) * ((.56 - balance) / .28).clamp(0, 1)
    lead = lead + (spec[:2] * (p > q) - lead) * duplicate
    return torch.istft(lead, fft, 512, window=window, length=mix.shape[1])
