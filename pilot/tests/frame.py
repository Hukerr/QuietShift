"""Observe only pilot-owned windows on a private Windows desktop, plus a real lock attempt."""
import ctypes as c
from ctypes import wintypes as w
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]/'integration/tests'))
from isolate import current_desktop  # noqa: E402

user = c.WinDLL('user32', use_last_error=True)
user.SetProcessDpiAwarenessContext(c.c_void_p(-4))
user.GetWindowThreadProcessId.argtypes = [w.HWND, c.POINTER(w.DWORD)]
user.IsChild.argtypes = [w.HWND, w.HWND]
user.GetWindowTextW.argtypes = [w.HWND, w.LPWSTR, c.c_int]
user.GetWindowRect.argtypes = [w.HWND, c.POINTER(w.RECT)]
user.IsWindowVisible.argtypes = [w.HWND]
user.GetThreadDesktop.restype = w.HANDLE
enum = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
user.EnumDesktopWindows.argtypes = [w.HANDLE, enum, w.LPARAM]
desktop = user.GetThreadDesktop(c.windll.kernel32.GetCurrentThreadId())


class GuiInfo(c.Structure):
    _fields_ = [('size', w.DWORD), ('flags', w.DWORD)] + [
        (field, w.HWND) for field in ('active', 'focus', 'capture', 'menu', 'move', 'caret')
    ] + [('rect', w.RECT)]


user.GetGUIThreadInfo.argtypes = [w.DWORD, c.POINTER(GuiInfo)]


def capture(targets, lock):
    rows = []

    @enum
    def visit(hwnd, _):
        pid = w.DWORD()
        tid = user.GetWindowThreadProcessId(hwnd, c.byref(pid))
        if pid.value in targets:
            title = c.create_unicode_buffer(256)
            user.GetWindowTextW(hwnd, title, len(title))
            if title.value.startswith(('拾页 · QuietShift', '灵感助手 · 拾页')):
                rect = w.RECT()
                user.GetWindowRect(hwnd, c.byref(rect))
                gui = GuiInfo(size=c.sizeof(GuiInfo))
                active = bool(user.GetGUIThreadInfo(tid, c.byref(gui)) and gui.active == hwnd and
                              (gui.focus == hwnd or user.IsChild(hwnd, gui.focus)))
                rows.append(dict(kind='note' if title.value.startswith('拾页') else 'assistant',
                                 hwnd=hwnd, active=active, pid=pid.value, visible=bool(user.IsWindowVisible(hwnd)),
                                 rect=[rect.left, rect.top, rect.right, rect.bottom]))
        return True

    # A cold launch can publish the PID marker before creating its first HWND.
    # An empty private desktop makes EnumDesktopWindows return FALSE with no error.
    c.set_last_error(0)
    if targets and not user.EnumDesktopWindows(desktop, visit, 0) and c.get_last_error():
        raise c.WinError(c.get_last_error())
    kernel = c.WinDLL('kernel32', use_last_error=True)
    kernel.CreateFileW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, c.c_void_p, w.DWORD, w.DWORD, w.HANDLE]
    kernel.CreateFileW.restype = w.HANDLE
    kernel.CloseHandle.argtypes = [w.HANDLE]
    handle = kernel.CreateFileW(lock, 0xc0000000, 0, None, 3, 0x80, None)
    if handle == c.c_void_p(-1).value:
        blocked = c.get_last_error()
        if blocked != 32:
            raise c.WinError(blocked)
    else:
        kernel.CloseHandle(handle)
        blocked = 0
    return dict(windows=rows, blocked=blocked)


if __name__ == '__main__':
    if not current_desktop().startswith('LeafTest'):
        raise RuntimeError('Isolated desktop only')
    print(json.dumps(capture([int(pid) for pid in sys.argv[2:]], sys.argv[1])))
