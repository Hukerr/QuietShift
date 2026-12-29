"""Cross-runtime claims for a private, local, single-host cache."""
import os
import re
import uuid
from pathlib import Path

_OWNER = re.compile(r"\.quietshift-([1-9][0-9]{0,9})-[0-9a-f-]{36}\.lock")


def _alive(pid: int) -> bool:
    if pid > 2147483647:
        return True
    if os.name == "nt":
        # os.kill(pid, 0) on Windows can terminate the other process.
        import ctypes
        from ctypes import wintypes
        api = ctypes.WinDLL("kernel32", use_last_error=True)
        api.OpenProcess.restype = wintypes.HANDLE
        api.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
        handle = api.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
        if not handle:
            return ctypes.get_last_error() != 87  # ERROR_INVALID_PARAMETER: absent PID
        try:
            return api.WaitForSingleObject(wintypes.HANDLE(handle), 0) != 0
        finally:
            api.CloseHandle(wintypes.HANDLE(handle))
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except OSError:
        return True
    return True


def claim(directory: Path) -> Path:
    # The unique name allows safe stale-claim removal even with simultaneous starts.
    file = directory / f".quietshift-{os.getpid()}-{uuid.uuid4()}.lock"
    file.touch(mode=0o600, exist_ok=False)
    try:
        for entry in directory.iterdir():
            match = _OWNER.fullmatch(entry.name)
            if entry == file or not match:
                continue
            if _alive(int(match[1])):
                raise RuntimeError("Cache directory already in use")
            entry.unlink(missing_ok=True)
        return file
    except BaseException:
        file.unlink(missing_ok=True)
        raise
