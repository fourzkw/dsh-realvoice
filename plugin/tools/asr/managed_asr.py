"""Private FunASR worker. One engine per process, weights from the local RealVoice configuration."""
import contextlib
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cuda_budget import check_cpu_start, limit_cuda, select_device
import funasr_core as core

def main():
    engine, device = sys.argv[1:3]
    device = select_device(device, engine)
    if engine not in ("paraformer", "nano") or device not in ("cpu", "cuda"):
        raise ValueError("engine")
    folder = Path.cwd() / "models"
    for part in (("vad", "paraformer", "punc") if engine == "paraformer" else ("vad", "nano")):
        model = folder / part
        if not (model / "model.pt").is_file():
            raise FileNotFoundError("model")
        core.MODEL_IDS[part] = str(model)
    core.configure_model_dir(str(Path.cwd() / "cache"))
    output = sys.stdout

    def send(**frame):
        output.write(json.dumps(frame, ensure_ascii=True) + "\n")
        output.flush()

    def progress(phase, value=None):
        send(phase=phase, progress=value)

    initialized = False
    with contextlib.redirect_stdout(sys.stderr):
        for line in sys.stdin:
            try:
                job = json.loads(line)
                if not initialized:
                    check_cpu_start(device)
                import torch
                torch.set_num_threads(min(6, os.cpu_count() or 1))
                target = core.detect_device(device)
                if device == "cuda" and not target.startswith("cuda"):
                    send(error="device")
                    continue
                if device == "cuda" and not initialized:
                    limit_cuda(torch)
                initialized = True
                if job["op"] == "prepare":
                    (core.load_paraformer if engine == "paraformer" else core.load_nano)(target)
                    send(ok=True, device=device)
                elif job["op"] == "transcribe":
                    result = core.transcribe(job["audio"], engine, device=target, on_progress=progress)
                    send(ok=True, result=result, device=device)
                else:
                    send(error="request")
            except Exception as error:
                memory = isinstance(error, MemoryError) or "out of memory" in str(error).lower()
                send(error="memory" if memory else "model")
                return


if __name__ == "__main__":
    main()
