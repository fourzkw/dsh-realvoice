"""Run one conversion in a trusted local checkout, with all caches offline."""
import argparse
import contextlib
import gc
import os
from pathlib import Path
import sys


def soulx(request):
    import librosa
    import numpy as np
    import torch
    from preprocess.tools.f0_extraction import F0Extractor
    from soulxsinger.models.soulxsinger_svc import SoulXSingerSVC
    from soulxsinger.utils.file_utils import load_config

    device = request.device
    half = device == "cuda"
    if half and not torch.cuda.is_available():
        raise RuntimeError("CUDA not available")
    config = load_config("soulxsinger/config/soulxsinger.yaml")
    rate = config.audio.sample_rate
    # Both prompt and phrase are bounded independently of the song duration.
    extractor = F0Extractor(
        model_path="pretrained_models/SoulX-Singer-Preprocess/rmvpe/rmvpe.pt",
        device=device, target_sr=rate, hop_size=config.audio.hop_size,
        max_duration=30, verbose=False,
    )

    def tensor(samples):
        return torch.from_numpy(np.asarray(samples, dtype=np.float32)).unsqueeze(0).to(device)

    def waveform(filename):
        return tensor(librosa.load(filename, sr=rate, mono=True)[0])

    prompt, pitch = waveform(request.reference), tensor(extractor.process(request.reference))
    # Allocate in the inference dtype instead of keeping a full FP32 model
    # on the GPU. Keep the mel transform in FP32 as in the upstream CLI.
    model = SoulXSingerSVC(config).to(device, dtype=torch.float16 if half else torch.float32)
    checkpoint = torch.load("pretrained_models/SoulX-Singer/model-svc.pt", map_location="cpu", weights_only=True)
    model.load_state_dict(checkpoint["state_dict"], strict=True)
    if half:
        model.mel.float()
    model.eval()
    del checkpoint
    gc.collect()  # Release cycles holding the checkpoint before the first phrase.

    def predict(filename):
        audio, _ = model.infer(
            pt_wav=prompt, gt_wav=waveform(filename),
            pt_f0=pitch, gt_f0=tensor(extractor.process(filename)),
            auto_shift=False, pitch_shift=request.pitch, n_steps=request.steps,
            cfg=config.infer.cfg, use_fp16=half,
        )
        return audio.squeeze().float().cpu().numpy()

    return rate, predict


def seed(request):
    import inference
    import torchaudio

    if request.device == "cuda" and inference.device.type != "cuda":
        raise RuntimeError("CUDA not available")
    options = argparse.Namespace(
        target=request.reference, output=str(Path(request.output).parent),
        f0_condition=True, auto_f0_adjust=False, semi_tone_shift=request.pitch,
        length_adjust=1.0, inference_cfg_rate=0.7, diffusion_steps=request.steps,
        checkpoint=None, config=None, fp16=request.device == "cuda",
    )
    # One isolated worker owns one model for all phrases. Capture the upstream
    # CLI's tensor instead of letting it choose filenames or require TorchCodec.
    loaded = inference.load_models(options)
    inference.load_models = lambda _: loaded

    def predict(filename):
        result = []

        def capture(_name, waveform, rate):
            if rate != 44100:
                raise ValueError("Expected Seed-VC singing model")
            result.append(waveform.detach().cpu().numpy().squeeze())

        torchaudio.save = capture
        options.source = filename
        inference.main(options)
        samples, = result
        return samples

    return 44100, predict


def convert_phrases(request, adapter):
    import random
    import numpy as np
    import soundfile as sf
    import torch
    from phrases import render

    prompt, _ = sf.read(request.reference, dtype="float32", always_2d=True)
    if np.mean(prompt.mean(axis=1) ** 2) < 1e-6:
        sys.exit(3)

    def reset(index):
        random.seed(2468 + index)
        np.random.seed(2468 + index)
        torch.manual_seed(2468 + index)

    def predict(filename, index):
        reset(index)
        return infer(filename)

    # Only numeric progress belongs on the worker protocol.
    with contextlib.redirect_stdout(sys.stderr), torch.no_grad():
        reset(0)
        rate, infer = adapter(request)
        render(request, rate, predict, lambda p: print(p, file=sys.__stdout__, flush=True))


def rvc(request):
    root = Path.cwd()
    sys.path.insert(1, str(root / "tools"))
    for key, folder in (("RVC_ROOT", root), ("weight_root", root / "assets/weights"),
                        ("index_root", root / "logs"), ("outside_index_root", root / "assets/indices"),
                        ("rmvpe_root", root / "assets/rmvpe")):
        os.environ[key] = str(folder)
    from infer.cli import main
    args = ["--model", request.model, "--input", request.input, "--output", request.output,
            "--pitch", str(request.pitch), "--f0-method", "rmvpe", "--format", "wav",
            "--index-rate", "0.75" if request.index else "0", "--overwrite"]
    if request.index:
        args.extend(["--index", request.index])
    if main(args) not in (None, 0):
        raise RuntimeError("RVC conversion failed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    adapters = {"soulx": soulx, "seed": seed, "rvc": rvc}
    parser.add_argument("engine", choices=adapters)
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--device", choices=["cpu", "cuda"], required=True)
    parser.add_argument("--packages")
    parser.add_argument("--reference")
    parser.add_argument("--model")
    parser.add_argument("--index")
    parser.add_argument("--steps", type=int)
    parser.add_argument("--pitch", type=int)
    args = parser.parse_args()
    sys.argv = [sys.argv[0]]
    if args.packages:
        sys.path.insert(0, args.packages)
    sys.path.insert(0, os.getcwd())
    if args.engine in ("soulx", "seed"):
        if not args.reference or not args.steps or not 1 <= args.steps <= 100:
            parser.error("Reference and step count are required")
        root = "pretrained_models" if args.engine == "soulx" else "checkpoints"
        os.environ["HF_HUB_CACHE"] = str(Path.cwd() / root / "hf_cache")
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        convert_phrases(args, adapters[args.engine])
    else:
        rvc(args)
