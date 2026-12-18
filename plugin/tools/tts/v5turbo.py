"""Local GPT-SoVITS worker. A private Host pipe, no HTTP server or request log."""
import base64
import contextlib
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cuda_budget import check_cpu_start, limit_cuda, select_device

VERSION = "v5turbo"
RATE = 48000


def load_pipeline(device):
    root = Path.cwd()
    sys.path[:0] = [str(root), str(root / "GPT_SoVITS")]
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                      HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false")
    from tools.portable_runtime import activate
    data_dir = os.environ.get("NLTK_DATA")
    activate(change_cwd=False)
    if data_dir:
        os.environ["NLTK_DATA"] = data_dir
    import torch
    import torchaudio
    import soundfile
    if device not in ("cuda", "cpu") or (device == "cuda" and not torch.cuda.is_available()):
        raise RuntimeError("device")
    if device == "cuda":
        limit_cuda(torch)
    torch.set_num_threads(min(6, os.cpu_count() or 1))

    # Recent torchaudio.load expects TorchCodec. Our only input is a local
    # reference WAV. Read it without adding FFmpeg shared-library requirements.
    def read_reference(path):
        data, rate = soundfile.read(path, dtype="float32", always_2d=True)
        return torch.from_numpy(data.T.copy()), rate

    torchaudio.load = read_reference
    try:
        import jieba_fast  # noqa: F401
    except ImportError:
        # Windows has no jieba_fast wheel for some Python versions.
        import jieba
        import jieba.posseg
        sys.modules["jieba_fast"] = jieba
        sys.modules["jieba_fast.posseg"] = jieba.posseg

    from GPT_SoVITS.TTS_infer_pack.TTS import TTS, TTS_Config

    class LocalConfig(TTS_Config):
        # Upstream normally persists the last choice in its WebUI config.
        def save_configs(self, configs_path=None):
            pass

    models = Path("GPT_SoVITS/pretrained_models")
    options = {
        "device": device, "is_half": device == "cuda", "version": VERSION,
        "t2s_weights_path": str(models / "s1v3.ckpt"),
        "vits_weights_path": str(models / "gsv-v5-pretrained/s2Gv5turbo.pth"),
        "cnhuhbert_base_path": str(models / "chinese-hubert-base"),
        "bert_base_path": str(models / "chinese-roberta-wwm-ext-large"),
    }
    pipeline = TTS(LocalConfig({"custom": options}))
    if pipeline.configs.version != VERSION or pipeline.vocoder_configs["sr"] != RATE:
        raise RuntimeError("version")
    return pipeline


def text_blocks(text, language):
    """Bound the context even for a long paragraph without punctuation."""
    limit = 210 if language == "en" else 84
    while len(text) > limit:
        # Keep all input characters in sequence, including the separator.
        middle = limit // 2
        for marks in ("\n。！？!?；;", "，、,：: \t"):
            last = max(text.rfind(mark, middle, limit) for mark in marks)
            if last >= 0:
                break
        count = last + 1 if last >= 0 else limit
        yield text[:count]
        text = text[count:]
    if text:
        yield text


def token_windows(pipeline, x, prompt, bert, options):
    """Convert the upstream decoder's token deltas to cumulative windows."""
    import torch
    iterator = pipeline.t2s_model.model.infer_panel_naive(
        x[None, :], torch.tensor([x.numel()], device=x.device), prompt, bert[None, :],
        top_k=options["top_k"], top_p=options["top_p"], temperature=options["temperature"],
        early_stop_num=pipeline.configs.hz * pipeline.configs.max_sec,
        repetition_penalty=1.35, streaming_mode=True, chunk_length=8,
        mute_emb_sim_matrix=None,
    )
    tokens = None
    try:
        for delta, finished in iterator:
            if delta is not None:
                tokens = delta.flatten() if tokens is None else torch.cat((tokens, delta.flatten()))
            if tokens is not None:
                yield tokens, finished
    finally:
        iterator.close()


def semantic_stream(pipeline, options):
    """Feed incremental GPT tokens to the V5 acoustic decoder and vocoder."""
    import numpy as np
    import torch
    from GPT_SoVITS.TTS_infer_pack.TTS import set_seed, denorm_spec
    from GPT_SoVITS.TTS_infer_pack.streaming import (
        PipelineStop, stream_v5_windows, v5_reference, validate_streaming_options)
    from GPT_SoVITS.TTS_infer_pack.text_segmentation_method import splits

    params = dict(options, gpt_streaming=True, streaming_mode=True, return_fragment=False,
                  streaming_chunk_seconds=1.20, streaming_lookahead_seconds=0.16,
                  gpt_streaming_lookahead_seconds=0.48, streaming_overlap_seconds=0.04,
                  streaming_window_mode="hybrid", min_chunk_length=8)
    validate_streaming_options(params, VERSION)
    set_seed(params["seed"])
    pipeline.stop_flag = False
    stop = PipelineStop(pipeline)
    frontend = pipeline.text_preprocessor
    device = pipeline.configs.device
    cache = pipeline.prompt_cache
    with torch.inference_mode():
        if cache["ref_audio_path"] != params["ref_audio_path"]:
            pipeline.set_ref_audio(params["ref_audio_path"])
        prompt_text = params["prompt_text"].strip()
        language = params["prompt_lang"]
        if prompt_text[-1] not in splits:
            prompt_text += "." if language == "en" else "。"
        if cache["prompt_text"] != prompt_text or cache.get("prompt_lang") != language:
            phones, features, norm = frontend.segment_and_extract_feature_for_text(
                prompt_text, language, VERSION)
            cache.update(prompt_text=prompt_text, prompt_lang=language, phones=phones,
                         bert_features=features, norm_text=norm)
        ref = v5_reference(pipeline)
        prompt = ref[2].reshape(1, -1)
        try:
            for piece in frontend.preprocess(params["text"], params["text_lang"], "cut2", VERSION):
                phones = piece["phones"]
                x = torch.tensor(ref[0] + phones, dtype=torch.long, device=device)
                bert = torch.cat((ref[1], piece["bert_features"]), 1).to(device=device, dtype=pipeline.precision)
                updates = token_windows(pipeline, x, prompt, bert, params)
                with contextlib.closing(updates):
                    for chunk in stream_v5_windows(pipeline.vits_model, pipeline.vocoder, denorm_spec,
                                                   device, updates, phones, ref, params, stop):
                        if chunk.size:
                            yield RATE, chunk
                yield RATE, np.zeros(round(RATE * params["fragment_interval"]), dtype=np.int16)
        finally:
            stop.set()


def generate(pipeline, job):
    import numpy as np
    args = {
        "text": job["text"], "text_lang": job["language"],
        "ref_audio_path": job["reference"], "prompt_text": job["prompt"],
        "prompt_lang": job["promptLang"], "speed_factor": job["speed"],
        "sample_steps": 4, "cfg_rate": 0.0, "seed": job.get("seed", 42),
        "top_k": 5, "top_p": 1.0, "temperature": 1.0,
        "batch_size": 1, "parallel_infer": True, "split_bucket": False,
        "text_split_method": "cut5" if job["live"] else "cut2",
        "return_fragment": True, "fragment_interval": 0.18,
        "streaming_mode": False,
        # Keep the portable path deterministic. CUDA graph capture may cost
        # more than the short utterance itself on a desktop display GPU.
        "use_cuda_graph": False, "use_flash_attention": False,
    }
    semantic = job["live"] and job.get("playback") == "semantic"
    for text in text_blocks(job["text"], job["language"]):
        if not text.strip():
            continue
        args["text"] = text
        output = semantic_stream(pipeline, args) if semantic else pipeline.run(args)
        with contextlib.closing(output):
            for rate, samples in output:
                if rate != RATE or samples.dtype != np.int16 or samples.ndim != 1:
                    raise RuntimeError("format")
                data = samples.astype("<i2", copy=False).tobytes()
                for i in range(0, len(data), 49152):
                    yield data[i:i + 49152]


def main():
    # Isolate any writes from upstream (including native libraries) from
    # protocol frames, and never let input text or sample paths reach logs.
    channel = os.fdopen(os.dup(sys.stdout.fileno()), "wb", buffering=0)
    with open(os.devnull, "w") as null:
        os.dup2(null.fileno(), sys.stdout.fileno())
        os.dup2(null.fileno(), sys.stderr.fileno())

    def send(**frame):
        channel.write(json.dumps(frame, separators=(",", ":")).encode("ascii") + b"\n")

    pipeline = chunks = None
    for line in sys.stdin.buffer:
        try:
            job = json.loads(line)
            # At most one next() is in flight. A stopped read discards its
            # generator without discarding the loaded CUDA model.
            if job.get("op") == "pull":
                part = next(chunks, None)
                if part is None:
                    chunks = None
                    send(done=True)
                else:
                    send(pcm=base64.b64encode(part).decode("ascii"))
                continue
            if chunks is not None:
                chunks.close()
                chunks = None
            if job.get("op") == "cancel":
                continue
            if pipeline is None:
                device = select_device(job["device"], VERSION)
                check_cpu_start(device)
                pipeline = load_pipeline(device)
            if job.get("op") == "prepare":
                if job.get("reference"):
                    for _ in generate(pipeline, job):
                        pass
            else:
                chunks = generate(pipeline, job)
            send(version=VERSION, rate=RATE, pull=True, device=device)
        except (BrokenPipeError, EOFError):
            return
        except Exception as exc:
            reason = "dependency" if isinstance(exc, ImportError) else "inference"
            if str(exc) in ("device", "version", "format"):
                reason = str(exc)
            if isinstance(exc, MemoryError) or "out of memory" in str(exc).lower():
                reason = "memory"
            with contextlib.suppress(OSError):
                send(error=reason)
            return


if __name__ == "__main__":
    main()
