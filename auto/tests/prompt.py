"""Exercise only the diagnostic window on a private Windows desktop. No network."""
import ctypes as c
from ctypes import wintypes as w
from pathlib import Path
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]/'integration/tests'))
from isolate import current_desktop, isolated  # noqa: E402


def check(tmp, action):
    user = c.windll.user32
    user.SetProcessDpiAwarenessContext(c.c_void_p(-4))
    user.GetThreadDesktop.restype = w.HANDLE
    user.IsWindowVisible.argtypes = [w.HWND]
    user.IsWindow.argtypes = [w.HWND]
    user.GetWindowTextW.argtypes = [w.HWND, w.LPWSTR, c.c_int]
    user.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
    enum = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    user.EnumDesktopWindows.argtypes = [w.HANDLE, enum, w.LPARAM]
    desktop = user.GetThreadDesktop(c.windll.kernel32.GetCurrentThreadId())
    if not current_desktop().startswith('LeafTest'):
        raise RuntimeError('Expected an isolated desktop')
    app = subprocess.Popen(['node', HERE/'prompt.cjs', tmp, action])

    def locate():
        end = time.monotonic()+12
        result = []

        @enum
        def visit(hwnd, _):
            title = c.create_unicode_buffer(80)
            user.GetWindowTextW(hwnd, title, len(title))
            if user.IsWindowVisible(hwnd) and title.value == 'QuietShift · 更新诊断':
                result.append(hwnd)
            return True
        while not result and time.monotonic() < end and app.poll() is None:
            user.EnumDesktopWindows(desktop, visit, 0)
            time.sleep(.08)
        if len(result) != 1:
            raise RuntimeError(('No unique dialog', result, app.poll()))
        time.sleep(.45)
        return result[0]

    hwnd = locate()

    def press(key):
        user.PostMessageW(hwnd, 0x100, key, 1)
        time.sleep(.1)
        if user.IsWindow(hwnd):
            user.PostMessageW(hwnd, 0x101, key, 0xc0000001)
        time.sleep(.1)

    if action == 'close':
        user.PostMessageW(hwnd, 0x10, 0, 0)
    else:
        for _ in range({'send': 2, 'web': 1}.get(action, 0)):
            press(9)
        press(27 if action == 'auto' else 13)
        if action == 'send':
            time.sleep(.25)
            user.PostMessageW(locate(), 0x10, 0, 0)
    if app.wait(15):
        raise RuntimeError(action)


if __name__ == '__main__':
    if sys.argv[1:2] == ['--inner']:
        with tempfile.TemporaryDirectory() as tmp:
            for action in ('auto', 'close', 'local', 'send', 'web'):
                check(tmp, action)
    else:
        sys.exit(isolated([sys.executable, '-X', 'utf8', '-B', str(Path(__file__).resolve()),
                           '--inner'], timeout=88))
