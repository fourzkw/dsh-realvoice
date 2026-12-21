"""Isolated, one-model worker. Only the Host can supply paths and operations."""
import base64
import io
import json
import os
from pathlib import Path
import sys
import wave


def load_model(engine, device, cfg):
    folder = Path(cfg["directory"])
    if engine == "indextts":
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        from cuda_budget import limit_cuda
        sys.path.insert(0, cfg["source"])
        os.chdir(cfg["source"])
        import torch
        if device == "cuda":
            limit_cuda(torch)
        from indextts.infer_v2_5 import IndexTTS2
        return IndexTTS2(cfg_path=str(folder / "config.yaml"), model_dir=str(folder),
                         device=device, use_bf16=device == "cuda" and torch.cuda.is_bf16_supported(),
                         use_deepspeed=False, use_cuda_kernel=False, use_qwen_emo=False)

    # ONNX Runtime owns the inference threads. A second BLAS pool for
    # NumPy buffer conversion can reserve hundreds of MiB on Windows.
    for key in ("OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "OMP_NUM_THREADS"):
        os.environ[key] = "1"
    import sherpa_onnx as sherpa
    threads = cfg["threads"]
    if engine == "qwen3-asr":
        return sherpa.OfflineRecognizer.from_qwen3_asr(
            conv_frontend=str(folder / "conv_frontend.onnx"), encoder=str(folder / "encoder.int8.onnx"),
            decoder=str(folder / "decoder.int8.onnx"), tokenizer=str(folder / "tokenizer"),
            num_threads=threads, max_new_tokens=256)
    if engine == "zipformer":
        return sherpa.OnlineRecognizer.from_zipformer2_ctc(
            model=str(folder / "model.int8.onnx"), tokens=str(folder / "tokens.txt"),
            enable_endpoint_detection=False, num_threads=threads)
    if engine == "piper":
        vits = sherpa.OfflineTtsVitsModelConfig(
            model=cfg["model"], tokens=str(folder / "tokens.txt"),
            data_dir=cfg.get("data", ""), lexicon=cfg.get("lexicon", ""))
        rules = [str(folder / f) for f in ("phone.fst", "date.fst", "number.fst") if (folder / f).is_file()]
        return sherpa.OfflineTts(sherpa.OfflineTtsConfig(
            model=sherpa.OfflineTtsModelConfig(vits=vits, num_threads=threads),
            rule_fsts=",".join(rules)))
    raise ValueError("model")


def recognize(engine, model, data):
    import numpy as np
    with wave.open(io.BytesIO(base64.b64decode(data, validate=True)), "rb") as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (16000, 1, 2):
            raise ValueError("wav")
        samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype("float32") / 32768
    # Native dictation can be longer than the file segmenter limit.
    pieces = []
    step = 28 * 16000
    for start in range(0, len(samples), step):
        stream = model.create_stream()
        stream.accept_waveform(16000, samples[start:start + step])
        if engine == "zipformer":
            stream.accept_waveform(16000, np.zeros(6400, dtype="float32"))
            stream.input_finished()
            while model.is_ready(stream):
                model.decode_stream(stream)
            pieces.append(model.get_result(stream).strip())
        else:
            model.decode_stream(stream)
            pieces.append(stream.result.text.strip())
    return {"text": " ".join(pieces).strip()}


def synthesize(engine, model, frame):
    if engine == "indextts":
        model.infer(spk_audio_prompt=frame["reference"], text=frame["text"],
                    lang=frame["language"].upper(), output_path=frame["output"],
                    duration_factor=1.0 / frame["speed"], verbose=False)
    else:
        import numpy as np
        audio = model.generate(frame["text"], sid=0, speed=frame["speed"])
        samples = np.asarray(audio.samples)
        if not samples.size or not np.isfinite(samples).all():
            raise ValueError("samples")
        with wave.open(frame["output"], "wb") as wav:
            wav.setparams((1, 2, audio.sample_rate, 0, "NONE", ""))
            wav.writeframes((np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())
    return {"generated": True}


def main():
    engine, device = sys.argv[1:]
    # Keep native library output, paths and model text off the protocol channel.
    out = os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8")
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    model = None
    for line in sys.stdin:
        try:
            frame = json.loads(line)
            if frame["op"] == "prepare" and model is None:
                model = load_model(engine, device, frame["config"])
                result = {}
            elif frame["op"] == "recognize" and engine in ("qwen3-asr", "zipformer"):
                result = recognize(engine, model, frame["wav"])
            elif frame["op"] == "synthesize" and engine in ("piper", "indextts"):
                result = synthesize(engine, model, frame)
            else:
                raise ValueError("operation")
            reply = {"ok": True, "result": result, "device": device}
        except MemoryError:
            reply = {"error": "memory"}
        except Exception:
            reply = {"error": "environment" if model is None else "inference"}
        print(json.dumps(reply), file=out, flush=True)
        if "error" in reply:
            return


if __name__ == "__main__":
    main()
