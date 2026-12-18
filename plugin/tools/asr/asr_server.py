"""Long-lived local HTTP bridge for the audio-workbench ASR engines.

Run it with the Python interpreter that has FunASR installed (see
``plugin/docs/asr-engine.md``)::

    python asr_server.py --host 127.0.0.1 --port 8710

The plugin talks to it through ``asr-engine.json`` (``mode: "http"``). Models
are loaded on first use and then kept in memory, so repeated transcriptions do
not pay the loading cost again.

Endpoints
---------
GET  /health              {"ok": true, "engines": [...]}
POST /transcribe          stream of NDJSON progress lines, last line is the result
POST /warmup              preload one or both engines
"""
import argparse
import json
import os
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

try:
    import funasr_core
except Exception as error:  # pragma: no cover - environment dependent
    print("无法加载 funasr_core：%s" % error, file=sys.stderr)
    raise

VERSION = "1.0.0"


class Bridge:
    def __init__(self, device=None, token="", model_dir=""):
        self.device = device
        self.token = token or ""
        self.model_dir = model_dir or ""
        self.lock = threading.Lock()
        # FunASR models are not thread-safe; the bridge serializes warmup and
        # inference so a second request never races a model load.
        self.run_lock = threading.RLock()
        self.active = None
        self.started = time.time()

    def health(self) -> dict:
        info = funasr_core.probe()
        return {
            "ok": bool(info.get("ok")),
            "bridge": VERSION,
            "uptimeSeconds": round(time.time() - self.started, 1),
            "device": self.device,
            "deviceName": info.get("deviceName"),
            "cuda": info.get("cuda"),
            "funasr": info.get("funasr"),
            "torch": info.get("torch"),
            "modelDir": info.get("modelDir"),
            "cacheDirs": info.get("cacheDirs"),
            "engines": [
                {**engine, "loaded": bool((info.get("loaded") or {}).get(engine["id"]))}
                for engine in funasr_core.ENGINE_INFO.values()
            ],
            "busy": bool(self.active),
        }

    def warmup(self, engine, model_dir=None) -> dict:
        funasr_core.configure_model_dir(model_dir if model_dir is not None else self.model_dir)
        resolved = funasr_core.detect_device(self.device)
        started = time.time()
        with self.run_lock:
            if engine in (None, "", "paraformer", "all"):
                funasr_core.load_paraformer(resolved)
            if engine in (None, "", "nano", "all"):
                # The Nano AutoModel bundles its own fsmn-vad, so loading the
                # engine is enough; there is no separate VAD cache entry.
                funasr_core.load_nano(resolved)
        return {"ok": True, "engine": engine or "all", "device": resolved, "loadSeconds": round(time.time() - started, 2)}


def _json_bytes(value) -> bytes:
    return json.dumps(value, ensure_ascii=False).encode("utf-8")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    bridge: Bridge = None  # type: ignore[assignment]

    def log_message(self, fmt, *args):  # keep stdout clean for the loader
        sys.stdout.write("[asr] %s - %s\n" % (self.address_string(), fmt % args))
        sys.stdout.flush()

    def _authorized(self) -> bool:
        if not self.bridge.token:
            return True
        header = self.headers.get("authorization") or ""
        expected = "Bearer " + self.bridge.token
        return header.strip() == expected

    def _send_json(self, status: int, payload) -> None:
        body = _json_bytes(payload)
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get("content-length") or 0)
        if length <= 0:
            return {}
        if length > 8 * 1024 * 1024:
            raise ValueError("请求体过大")
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def do_GET(self):
        if not self._authorized():
            return self._send_json(401, {"ok": False, "error": "unauthorized"})
        if self.path.split("?")[0] in ("/health", "/v1/health"):
            return self._send_json(200, self.bridge.health())
        return self._send_json(404, {"ok": False, "error": "not-found"})

    def do_POST(self):
        if not self._authorized():
            return self._send_json(401, {"ok": False, "error": "unauthorized"})
        path = self.path.split("?")[0]
        try:
            body = self._read_json()
        except Exception as error:
            return self._send_json(400, {"ok": False, "error": "bad-body", "message": str(error)})

        if path in ("/warmup", "/v1/warmup"):
            try:
                return self._send_json(200, self.bridge.warmup(body.get("engine"), body.get("modelDir")))
            except funasr_core.AsrFailure as failure:
                return self._send_json(409, {"ok": False, "error": failure.code, "message": str(failure)})
            except Exception:
                return self._send_json(500, {"ok": False, "error": "asr-warmup-failed", "message": traceback.format_exc(limit=6)})

        if path not in ("/transcribe", "/v1/transcribe"):
            return self._send_json(404, {"ok": False, "error": "not-found"})

        audio = str(body.get("audio") or "")
        engine = str(body.get("engine") or funasr_core.ENGINE_PARA)
        if not audio:
            return self._send_json(400, {"ok": False, "error": "bad-body", "message": "缺少 audio"})
        if engine not in funasr_core.ENGINE_INFO:
            return self._send_json(400, {"ok": False, "error": "bad-engine", "message": "不支持的引擎：%s" % engine})

        self.send_response(200)
        self.send_header("content-type", "application/x-ndjson; charset=utf-8")
        self.send_header("cache-control", "no-store")
        self.send_header("connection", "close")
        self.end_headers()
        self.close_connection = True

        def emit(payload) -> None:
            self.wfile.write(json.dumps(payload, ensure_ascii=False).encode("utf-8") + b"\n")
            self.wfile.flush()

        def on_progress(phase, progress=None):
            line = {"phase": phase}
            if progress is not None:
                line["progress"] = progress
            emit(line)

        with self.bridge.lock:
            self.bridge.active = {"engine": engine, "startedAt": time.time()}
        try:
            with self.bridge.run_lock:
                payload = funasr_core.transcribe(
                    audio,
                    engine,
                    device=self.bridge.device,
                    on_progress=on_progress,
                    model_dir=body.get("modelDir"),
                )
            emit({"ok": True, **payload})
        except funasr_core.AsrFailure as failure:
            emit({"ok": False, "code": failure.code, "message": str(failure)})
        except Exception:
            emit({"ok": False, "code": "asr-failed", "message": traceback.format_exc(limit=8)})
        finally:
            with self.bridge.lock:
                self.bridge.active = None
        try:
            self.wfile.flush()
        except Exception:
            pass


def main() -> int:
    parser = argparse.ArgumentParser(description="Audio Workbench FunASR bridge")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8710)
    parser.add_argument("--device", default=None, help="cuda:0 / cpu（默认自动检测）")
    parser.add_argument("--token", default="", help="可选的 Bearer token")
    parser.add_argument("--model-dir", default="", help="模型缓存目录（默认使用用户缓存目录）")
    parser.add_argument("--warmup", default="", help="启动时预加载：paraformer / nano / all")
    args = parser.parse_args()

    try:
        funasr_core.configure_model_dir(args.model_dir)
    except funasr_core.AsrFailure as failure:
        print("[asr] %s" % failure, file=sys.stderr, flush=True)
        return 2

    Handler.bridge = Bridge(device=args.device, token=args.token, model_dir=args.model_dir)
    if args.warmup:
        # Preload before accepting requests: the models are cached in-process,
        # so /health can report loaded=true and the first transcription does not
        # pay the load cost. A failure is reported but does not block serving.
        try:
            print("[asr] warmup", json.dumps(Handler.bridge.warmup(args.warmup), ensure_ascii=False), flush=True)
        except Exception:
            print("[asr] warmup failed\n%s" % traceback.format_exc(limit=6), file=sys.stderr, flush=True)
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.daemon_threads = True
    print("[asr] bridge %s on http://%s:%d (device=%s)" % (VERSION, args.host, args.port, args.device or "auto"), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("[asr] stopping", flush=True)
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
