"""Inspect only the editor's top-level windows on the calling test desktop."""
import ctypes as c
import json
import sys
from ctypes import wintypes as w

from isolate import current_desktop

user = c.WinDLL('user32', use_last_error=True)
user.SetProcessDpiAwarenessContext(c.c_void_p(-4))
user.GetForegroundWindow.restype = w.HWND
user.GetWindowThreadProcessId.argtypes = [w.HWND, c.POINTER(w.DWORD)]
user.IsChild.argtypes = [w.HWND, w.HWND]


class GuiInfo(c.Structure):
    _fields_ = [('size', w.DWORD), ('flags', w.DWORD)] + [
        (field, w.HWND) for field in ('active', 'focus', 'capture', 'menu', 'move', 'caret')
    ] + [('rect', w.RECT)]


user.GetGUIThreadInfo.argtypes = [w.DWORD, c.POINTER(GuiInfo)]
user.GetWindowTextW.argtypes = [w.HWND, w.LPWSTR, c.c_int]
user.GetWindowRect.argtypes = [w.HWND, c.POINTER(w.RECT)]
user.ShowWindow.argtypes = [w.HWND, c.c_int]
user.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
for api in [user.IsWindowVisible, user.IsIconic, user.IsZoomed]:
    api.argtypes = [w.HWND]
enum = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
result = []
target = int(sys.argv[1])

if not current_desktop().startswith('LeafTest') or target < 1:
    raise RuntimeError('Expected an isolated test desktop and one process')
user.GetThreadDesktop.restype = w.HANDLE
user.EnumDesktopWindows.argtypes = [w.HANDLE, enum, w.LPARAM]
desktop = user.GetThreadDesktop(c.windll.kernel32.GetCurrentThreadId())


@enum
def visit(hwnd, _):
    pid = w.DWORD()
    tid = user.GetWindowThreadProcessId(hwnd, c.byref(pid))
    if pid.value == target:
        title = c.create_unicode_buffer(256)
        user.GetWindowTextW(hwnd, title, len(title))
        if title.value == '织笺 · QuietShift':
            rect = w.RECT()
            user.GetWindowRect(hwnd, c.byref(rect))
            gui = GuiInfo(size=c.sizeof(GuiInfo))
            active = bool(user.GetGUIThreadInfo(tid, c.byref(gui)) and gui.active == hwnd and
                          (gui.focus == hwnd or user.IsChild(hwnd, gui.focus)))
            result.append(dict(hwnd=hwnd, active=active, pid=pid.value, visible=bool(user.IsWindowVisible(hwnd)),
                               rect=[rect.left, rect.top, rect.right, rect.bottom],
                               minimized=bool(user.IsIconic(hwnd)), maximized=bool(user.IsZoomed(hwnd))))
    return True


c.set_last_error(0)
if not user.EnumDesktopWindows(desktop, visit, 0) and c.get_last_error():
    raise c.WinError(c.get_last_error())
if len(sys.argv) > 2:
    if len(result) != 1:
        raise RuntimeError('Expected one editor window')
    method = sys.argv[2]
    if method == 'close':
        if not user.PostMessageW(result[0]['hwnd'], 0x0010, 0, 0):
            raise c.WinError(c.get_last_error())
    else:
        user.ShowWindow(result[0]['hwnd'], {'minimize': 6, 'restore': 9, 'maximize': 3}[method])
print(json.dumps(result))
