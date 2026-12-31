"""Inspect only the editor's top-level windows on the calling test desktop."""
import ctypes as c
import json
import sys
from ctypes import wintypes as w

from pathlib import Path
import time
sys.path.insert(0, str(Path(__file__).resolve().parents[2]/'integration/tests'))
from isolate import current_desktop  # noqa: E402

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
        if title.value == '晴笺 · QuietShift':
            rect = w.RECT()
            user.GetWindowRect(hwnd, c.byref(rect))
            gui = GuiInfo(size=c.sizeof(GuiInfo))
            active = bool(user.GetGUIThreadInfo(tid, c.byref(gui)) and gui.active == hwnd and
                          (gui.focus == hwnd or user.IsChild(hwnd, gui.focus)))
            result.append(dict(hwnd=hwnd, active=active, focus=gui.focus if active else None, pid=pid.value, visible=bool(user.IsWindowVisible(hwnd)),
                               rect=[rect.left, rect.top, rect.right, rect.bottom],
                               minimized=bool(user.IsIconic(hwnd)), maximized=bool(user.IsZoomed(hwnd))))
    return True


c.set_last_error(0)
if not user.EnumDesktopWindows(desktop, visit, 0) and c.get_last_error():
    raise c.WinError(c.get_last_error())


def picture(hwnd, file):
    # Only used on the sample application. Never capture the desktop.
    import ctypes
    import win32gui
    import win32ui
    from PIL import Image
    left, top, right, bottom = win32gui.GetWindowRect(hwnd)
    width, height = right-left, bottom-top
    dc = win32gui.GetWindowDC(hwnd)
    src = win32ui.CreateDCFromHandle(dc)
    dst = src.CreateCompatibleDC()
    bmp = win32ui.CreateBitmap()
    bmp.CreateCompatibleBitmap(src, width, height)
    old = dst.SelectObject(bmp)
    try:
        if not ctypes.windll.user32.PrintWindow(hwnd, dst.GetSafeHdc(), 2):
            raise RuntimeError('PrintWindow')
        image = Image.frombuffer('RGB', (width, height), bmp.GetBitmapBits(True), 'raw', 'BGRX', 0, 1)
        image.save(file)
    finally:
        dst.SelectObject(old)
        win32gui.DeleteObject(bmp.GetHandle())
        dst.DeleteDC()
        src.DeleteDC()
        win32gui.ReleaseDC(hwnd, dc)



if len(sys.argv) > 2:
    if len(result) != 1 or not result[0]['active'] or not result[0]['visible']:
        raise RuntimeError('Test window not active '+str(result))
    window = result[0]
    method = sys.argv[2]
    if method == 'close':
        if not user.PostMessageW(window['hwnd'], 0x0010, 0, 0):
            raise c.WinError(c.get_last_error())
    elif method == 'type':
        for code in sys.argv[3]:
            if not user.PostMessageW(window['focus'], 0x0102, ord(code), 1):
                raise c.WinError(c.get_last_error())
            time.sleep(0.02)
    elif method == 'image':
        kernel = c.WinDLL('kernel32', use_last_error=True)
        kernel.OpenProcess.restype = w.HANDLE
        kernel.QueryFullProcessImageNameW.argtypes = [w.HANDLE, w.DWORD, w.LPWSTR, c.POINTER(w.DWORD)]
        kernel.CloseHandle.argtypes = [w.HANDLE]
        handle = kernel.OpenProcess(0x1000, False, target)
        try:
            buf = c.create_unicode_buffer(32768)
            if not kernel.QueryFullProcessImageNameW(handle, 0, buf, c.byref(w.DWORD(len(buf)))):
                raise c.WinError(c.get_last_error())
            window['image'] = Path(buf.value).name
        finally:
            kernel.CloseHandle(handle)
    elif method == 'photo':
        picture(window['hwnd'], sys.argv[3])
    else:
        raise RuntimeError(method)
print(json.dumps(result))
