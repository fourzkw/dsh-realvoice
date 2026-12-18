"""Read Windows system-wide physical and commit headroom without loading ML packages."""
import ctypes
from ctypes import wintypes


def available_bytes():
    class PerformanceInfo(ctypes.Structure):
        _fields_ = [("cb", wintypes.DWORD)] + [
            (field, ctypes.c_size_t) for field in (
                "CommitTotal", "CommitLimit", "CommitPeak", "PhysicalTotal", "PhysicalAvailable",
                "SystemCache", "KernelTotal", "KernelPaged", "KernelNonpaged", "PageSize")
        ] + [(field, wintypes.DWORD) for field in ("HandleCount", "ProcessCount", "ThreadCount")]

    info = PerformanceInfo()
    info.cb = ctypes.sizeof(info)
    get_info = ctypes.WinDLL("psapi", use_last_error=True).GetPerformanceInfo
    get_info.argtypes = (ctypes.POINTER(PerformanceInfo), wintypes.DWORD)
    get_info.restype = wintypes.BOOL
    if not get_info(ctypes.byref(info), info.cb) or not info.PageSize or not info.CommitLimit:
        raise OSError("memory status unavailable")
    return (info.PhysicalAvailable * info.PageSize,
            max(0, info.CommitLimit - info.CommitTotal) * info.PageSize)


if __name__ == "__main__":
    print(*available_bytes())
