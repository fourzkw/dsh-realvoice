"""Run one pinned Mel-Band RoFormer model offline with local dependencies."""
import contextlib
import hashlib
from pathlib import Path
import sys
import wave

sys.path.insert(0, str(Path(__file__).resolve().parent))
from stem_io import RATE, split, windows

LENGTH = 8 * RATE
DIGESTS = {
    "vocals": "87201f4d31afb5bc79993230fc49446918425574db48c01c405e44f365c7559e",
    "dry": "9262877b87e9ebb0fb808a456b0a411fa677f5df31c8383c1254af531c078970",
}


def load(path, task, device, torch):
    from models.bs_roformer.mel_band_roformer import MelBandRoformer

    with open(path, "rb") as f:
        digest = hashlib.sha256()
        for data in iter(lambda: f.read(4 << 20), b""):
            digest.update(data)
        if digest.hexdigest() != DIGESTS[task]:
            raise ValueError("Unregistered checkpoint")
        f.seek(0)
        weights = torch.load(f, map_location="cpu", weights_only=True)
    # The two registered checkpoints share this topology and 44.1 kHz hop.
    model = MelBandRoformer(dim=384, depth=6, stereo=True, num_stems=1,
                            time_transformer_depth=1, freq_transformer_depth=1,
                            num_bands=60, attn_dropout=0., ff_dropout=0.,
                            stft_hop_length=441, mask_estimator_depth=2,
                            match_input_audio_length=True)
    # Keep the validated tensors and release the host copy as each layer moves.
    model.load_state_dict(weights, strict=True, assign=True)
    del weights
    return model.to(device).eval()


def main():
    task, model_path, source_path, output_path, other_path, device, *packages = sys.argv[1:]
    sys.path[:0] = [str(Path.cwd()), *packages]
    import numpy as np
    import torch

    with contextlib.redirect_stdout(sys.stderr):
        model = load(model_path, task, device, torch)

    def predict(samples):
        # Center short clips in a complete window for stable STFT boundaries.
        x = torch.as_tensor(samples.T.copy(), device=device)
        pad = (LENGTH - len(samples)) // 2
        x = torch.nn.functional.pad(x, (pad, LENGTH - len(samples) - pad))
        with torch.autocast(device, enabled=device == "cuda"):
            y = model(x[None])[0]
        return y[:, pad:pad + len(samples)].T.float().cpu().numpy()

    complement = wave.open(other_path, "wb") if task == "vocals" else contextlib.nullcontext()
    with torch.inference_mode(), complement as others, wave.open(source_path, "rb") as source, \
            wave.open(output_path, "wb") as output:
        split(source, output, others, windows(source, LENGTH), predict, np, LENGTH)


if __name__ == "__main__":
    main()
