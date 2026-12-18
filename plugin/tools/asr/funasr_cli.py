"""One-shot command bridge for the audio-workbench ASR engines.

The Host spawns this script with the interpreter from ``asr-engine.json`` and
writes a single JSON request line on stdin::

    {"action": "probe"}
    {"action": "transcribe", "audio": "<path>", "engine": "paraformer|nano",
     "language": "zh", "device": "cuda:0", "output": "<result.json>"}

Progress and the final result are written as JSON lines on stdout. The final
transcribe line is small (``{"ok": true, "output": ...}``); the segments
themselves go to the output file as UTF-8 JSON so Windows console code pages
cannot corrupt them.
"""
import json
import os
import sys
import traceback


def _emit(payload) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _fail(code: str, message: str) -> int:
    _emit({"ok": False, "code": code, "message": message})
    return 1


def main() -> int:
    try:
        sys.stdin.reconfigure(encoding="utf-8")
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

    raw = sys.stdin.readline()
    try:
        request = json.loads(raw) if raw.strip() else {}
    except ValueError:
        return _fail("asr-bad-request", "请求不是合法 JSON")

    action = str(request.get("action") or "")
    try:
        import funasr_core
    except Exception:
        return _fail("asr-import-failed", "无法加载 funasr_core：\n" + traceback.format_exc(limit=6))

    # The model directory has to be applied before FunASR is imported, which
    # happens inside probe()/transcribe().
    try:
        funasr_core.configure_model_dir(request.get("modelDir"))
    except funasr_core.AsrFailure as failure:
        return _fail(failure.code, str(failure))

    if action == "probe":
        info = funasr_core.probe()
        _emit({"ok": bool(info.get("ok")), **info})
        return 0 if info.get("ok") else 1

    if action != "transcribe":
        return _fail("asr-bad-action", "未知操作：%s" % action)

    audio = str(request.get("audio") or "")
    engine = str(request.get("engine") or funasr_core.ENGINE_PARAformer)
    output = str(request.get("output") or "")
    device = request.get("device")
    if not audio:
        return _fail("asr-bad-request", "缺少 audio 路径")
    if not output:
        return _fail("asr-bad-request", "缺少 output 路径")

    def on_progress(phase, progress=None):
        line = {"phase": phase}
        if progress is not None:
            line["progress"] = progress
        _emit(line)

    try:
        payload = funasr_core.transcribe(audio, engine, device=device, on_progress=on_progress)
    except funasr_core.AsrFailure as failure:
        return _fail(failure.code, str(failure))
    except Exception:
        return _fail("asr-failed", traceback.format_exc(limit=8))

    try:
        os.makedirs(os.path.dirname(os.path.abspath(output)) or ".", exist_ok=True)
        with open(output, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False)
    except Exception:
        return _fail("asr-write-failed", traceback.format_exc(limit=4))

    _emit({
        "ok": True,
        "output": output,
        "engine": payload.get("engine"),
        "model": payload.get("model"),
        "device": payload.get("device"),
        "deviceName": payload.get("deviceName"),
        "segmentCount": len(payload.get("segments") or []),
        "audioSeconds": payload.get("audioSeconds"),
        "inferenceSeconds": payload.get("inferenceSeconds"),
    })
    return 0


if __name__ == "__main__":
    sys.exit(main())
