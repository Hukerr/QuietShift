"""Inspect a QuietShift HWND owned by one known child PID."""
import ctypes as c
import json
import sys
from ctypes import wintypes as w

user = c.WinDLL("user32", use_last_error=True)
user.SetProcessDpiAwarenessContext(c.c_void_p(-4))
user.GetForegroundWindow.restype = w.HWND
user.GetWindowThreadProcessId.argtypes = [w.HWND, c.POINTER(w.DWORD)]
user.GetWindowTextW.argtypes = [w.HWND, w.LPWSTR, c.c_int]
user.IsWindowVisible.argtypes = [w.HWND]
user.GetWindowRect.argtypes = [w.HWND, c.POINTER(w.RECT)]
user.IsIconic.argtypes = [w.HWND]
user.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
enum_proc = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)


def owner(hwnd):
    pid = w.DWORD()
    user.GetWindowThreadProcessId(hwnd, c.byref(pid))
    return pid.value


def probe(pid):
    windows = []

    @enum_proc
    def visit(hwnd, _):
        if owner(hwnd) == pid and user.IsWindowVisible(hwnd):
            title = c.create_unicode_buffer(200)
            user.GetWindowTextW(hwnd, title, len(title))
            if title.value.startswith("QuietShift · "):
                rect = w.RECT()
                user.GetWindowRect(hwnd, c.byref(rect))
                windows.append({
                    "hwnd": hwnd,
                    "focused": owner(user.GetForegroundWindow()) == pid,
                    "minimized": bool(user.IsIconic(hwnd)),
                    "rect": [rect.left, rect.top, rect.right, rect.bottom],
                })
        return True

    if not user.EnumWindows(visit, 0):
        raise c.WinError(c.get_last_error())
    return windows


if __name__ == "__main__":
    target = int(sys.argv[1])
    found = probe(target)
    if len(sys.argv) > 2 and sys.argv[2] == "close":
        if len(found) != 1 or owner(found[0]["hwnd"]) != target:
            raise RuntimeError("No unique QuietShift window for this child")
        if not user.PostMessageW(found[0]["hwnd"], 0x0010, 0, 0):  # WM_CLOSE
            raise c.WinError(c.get_last_error())
    print(json.dumps(found))
