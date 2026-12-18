"""Limit PyTorch allocations in a managed, single-GPU RealVoice child."""
import os
from pathlib import Path
import subprocess


def check_cpu_start(device, read=None):
    """Recheck immediately after GPU selection, before importing a CPU model."""
    threshold = os.environ.get("REALVOICE_CPU_START_MIB")
    if device != "cpu" or not threshold:
        return
    try:
        if read is None:
            from media.memory import available_bytes
            read = available_bytes
        physical, commit = read()
        if min(physical, commit) < int(threshold) * 2**20:
            raise MemoryError("budget")
    except Exception as error:
        raise MemoryError("memory") from error


def physical_free_mib():
    smi = (Path(os.environ["SystemRoot"]) / "System32" / "nvidia-smi.exe"
           if os.name == "nt" else Path("/usr/bin/nvidia-smi"))
    value = subprocess.check_output(
        [str(smi), "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
        stderr=subprocess.DEVNULL, timeout=3,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    ).strip()
    # Multiple devices make the mapping to the CUDA ordinal ambiguous.
    if not value.isdigit():
        raise ValueError("device")
    return int(value)


def select_device(requested, engine):
    if requested != "auto":
        return requested
    # Include the context, model load and inference workspace. The allocator
    # guard below still applies after admission. Recheck on each cold start.
    working_mib = {"paraformer": 3584, "nano": 3072, "v5turbo": 2560}[engine]
    try:
        reserve = int(os.environ.setdefault("REALVOICE_CUDA_RESERVE_MIB", "1024"))
        if 512 <= reserve <= 65536 and physical_free_mib() >= working_mib + reserve:
            return "cuda"
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        pass
    os.environ["CUDA_VISIBLE_DEVICES"] = "-1"
    return "cpu"


def limit_cuda(torch):
    setting = os.environ.get("REALVOICE_CUDA_RESERVE_MIB")
    if setting is None:
        return
    try:
        reserve = int(setting)
        if not 512 <= reserve <= 65536:
            raise ValueError("reserve")
        # Initialize the context before taking the physical reading. WDDM
        # can report more space to the CUDA process than is free on the card.
        free, total = torch.cuda.mem_get_info()
        available = min(free, physical_free_mib() * 2**20) - (reserve + 128) * 2**20
        if available < 512 * 2**20:
            raise MemoryError("budget")
        torch.cuda.set_per_process_memory_fraction(available / total)
    except Exception as error:
        raise MemoryError("memory") from error
