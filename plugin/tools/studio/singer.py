"""Reference-conditioned vocal extraction using local ACappellaSet weights."""
import contextlib
import sys
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from stem_io import RATE, read, split

LENGTH = 10 * RATE
HOP = 4 * RATE
MODEL = "Singer_conditioned_htdemucs_SK_full_remix"
SHA256 = "893326c96ac17b9cfed1cd5126176763f6a0a525115e3322c9a701ef232a9e69"


def reference(source, np):
    x = read(source, LENGTH, np).astype(np.float32) / 32768
    # Reject near-empty mono enrollments, including cancelling L/R channels.
    mono = x.mean(1)
    if len(x) < 3 * RATE or np.mean(mono ** 2) < 1e-6:
        raise ValueError("No usable enrollment")
    return np.pad(x / max(np.abs(x).max(), 1e-8), ((0, LENGTH - len(x)), (0, 0)))


def conditioned_filter(mix, pair, similarity, torch):
    # The two SI-SDR estimates can have different gain and polarity in each
    # channel. Share a power ratio between channels, using the original vocal's
    # complex spectrum to preserve its stereo image and mono compatibility.
    import torch.nn.functional as F
    fft, hop = 4096, 512
    window = torch.hann_window(fft, device=mix.device)

    def spectrum(x):
        return torch.stft(x, fft, hop, window=window, pad_mode="constant", return_complex=True)

    def smooth(x, width):
        pad = (width - 1) // 2
        return F.avg_pool1d(F.pad(x.reshape(1, 1, -1), (pad, pad), mode="replicate"), width, 1).flatten()

    src = spectrum(mix)
    a, b = spectrum(pair.flatten(0, 1)).abs().square().unflatten(0, (2, 2)).mean(1)
    ratio = a / (a + b).clamp_min(1e-12)
    energy = src.abs().square().mean(0)
    norm = smooth(energy.sum(0), 43).clamp_min(1e-8)

    def weighted(x):
        return smooth((x * energy).sum(0), 43) / norm

    # When both estimates contain the same solo, the ratio is nearly flat
    # across the audible bins. Prefer the embedding match on these phrases.
    # Where the estimates separate distinct harmonics, use their spectral mask.
    variance = (weighted(ratio.square()) - weighted(ratio).square()).clamp_min(0)
    overlap = smooth(((variance - .046) / .052).clamp(0, 1), 23)
    # A sustained vowel can briefly lose its speaker cues. Carry a match
    # across short dips only when supported on both sides of the dip.
    pad = F.pad(similarity[None, :], (2, 2), mode="replicate")[0]
    neighbors = pad.unfold(0, 5, 1)
    context = torch.minimum(neighbors[:, :2].amax(1), neighbors[:, -2:].amax(1))
    similarity = torch.maximum(similarity, torch.lerp(similarity, context, .7))
    solo = ((similarity - .30) / .14).clamp(0, 1)
    solo = solo.square() * (3 - 2 * solo)
    centers = torch.arange(src.shape[-1], device=mix.device) * (hop / RATE) - 2
    pos = centers.clamp(0, len(solo) - 1)
    left = pos.long()
    gain = torch.lerp(solo[left], solo[(left + 1).clamp_max(len(solo) - 1)], pos - left)
    mask = torch.lerp(gain[None, :], ratio, overlap[None, :])
    return torch.istft(src * mask, fft, hop, window=window, length=mix.shape[-1])


def predictor(model, enrollment, device, torch, duet=None):
    import torch.nn.functional as F

    def embedding(x):
        mono = x.mean(1)
        mono = mono / mono.abs().amax(1, keepdim=True).clamp_min(1e-7)
        return F.normalize(model.embedding_encoder.embedding(mono), dim=-1)

    query = torch.as_tensor(enrollment.T.copy(), device=device).unsqueeze(0)
    identity = embedding(query)[0]
    # This released checkpoint uses enrollment alone, with no role label.
    role = torch.tensor([7], device=device)

    def features(parts):
        return torch.cat([embedding(part) for part in parts.split(3)])

    def predict(samples):
        if not samples.any():
            return samples
        x = torch.as_tensor(samples.T.copy(), device=device)
        level = x.abs().max().clamp_min(1e-8)
        audio = F.pad(x / level, (0, LENGTH - len(samples)))
        if duet is not None:
            result = duet(audio, features, identity)
            if result is not None:
                return (result[:, :len(samples)] * level).T.cpu().numpy()
        pair = model(audio[None], query, role)[0]
        if pair.shape != (2, 2, LENGTH) or not torch.isfinite(pair).all():
            raise ValueError("Invalid model output")
        # Limit encoder batches for low-memory GPUs. Score short solos
        # independently of their role in the arrangement.
        phrases = audio.unfold(1, RATE * 4, RATE).transpose(0, 1)
        y = conditioned_filter(audio, pair, features(phrases) @ identity, torch)
        return (y[:, :len(samples)] * level).T.cpu().numpy()

    return predict


def main():
    model_path, input_path, singer_path, other_path, reference_path, device, *packages = sys.argv[1:]
    extra = None
    if packages[:1] == ["--duet"]:
        from duet import load
        extra, packages = packages[1], packages[2:]
    sys.path[:0] = [str(Path.cwd()), *packages]
    import numpy as np
    import torch
    from models.conditioned import load_model
    from models.registry import resolve, select_checkpoint
    from models.windowing import window_starts

    with wave.open(reference_path, "rb") as audio:
        try:
            enrollment = reference(audio, np)
        except ValueError:
            return 3
    spec = select_checkpoint(resolve(MODEL), "combined_inclusive")
    # Only the portable tensor-only checkpoint is accepted. The upstream
    # loader verifies the file, config and encoder digests before loading.
    from models.fixed import sha256
    if spec["portable_checkpoint"]["sha256"] != SHA256 or sha256(Path(model_path)) != SHA256:
        raise ValueError("Unregistered weights")
    with contextlib.redirect_stdout(sys.stderr):
        model, config = load_model(Path(model_path), Path(spec["config"]), spec, device)
    if (config["sample_rate"], config["seconds"], config["hop_seconds"], config["enroll_seconds"]) != (RATE, 10, 4, 10):
        raise ValueError("Unexpected model configuration")
    duet = load(extra, device, torch) if extra else None
    with torch.inference_mode(), wave.open(input_path, "rb") as source, \
            wave.open(singer_path, "wb") as target, wave.open(other_path, "wb") as others:
        starts = window_starts(source.getnframes(), LENGTH, HOP)
        split(source, target, others, starts, predictor(model, enrollment, device, torch, duet), np, LENGTH)
    return 0


if __name__ == "__main__":
    sys.exit(main())
