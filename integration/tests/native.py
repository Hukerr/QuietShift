"""Inspect only the editor's top-level windows on the calling test desktop."""
import ctypes as c
import json
import os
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


def editor_processes(ancestor=None):
    # The SDK owns its hosts directly. npm start has intermediate child processes.
    class Entry(c.Structure):
        _fields_ = [('size', w.DWORD), ('usage', w.DWORD), ('pid', w.DWORD), ('heap', c.c_size_t),
                    ('module', w.DWORD), ('threads', w.DWORD), ('parent', w.DWORD), ('base', w.LONG),
                    ('flags', w.DWORD), ('name', w.WCHAR * 260)]

    kernel = c.WinDLL('kernel32', use_last_error=True)
    kernel.CreateToolhelp32Snapshot.restype = w.HANDLE
    kernel.Process32FirstW.argtypes = kernel.Process32NextW.argtypes = [w.HANDLE, c.POINTER(Entry)]
    kernel.CloseHandle.argtypes = [w.HANDLE]
    handle = kernel.CreateToolhelp32Snapshot(2, 0)
    if handle == c.c_void_p(-1).value:
        raise c.WinError(c.get_last_error())
    try:
        entry = Entry(size=c.sizeof(Entry))
        parents, editors = {}, set()
        more = kernel.Process32FirstW(handle, c.byref(entry))
        while more:
            parents[entry.pid] = entry.parent
            if entry.name.lower() == 'electron.exe':
                editors.add(entry.pid)
            more = kernel.Process32NextW(handle, c.byref(entry))
        if ancestor is None:
            return {pid for pid in editors if parents[pid] == os.getppid()}
        family = {ancestor}
        while children := {pid for pid, parent in parents.items() if parent in family} - family:
            family.update(children)
        return editors & family
    finally:
        kernel.CloseHandle(handle)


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

interactive = os.environ.get('LEAF_FOREGROUND') == '1'
if not interactive and not current_desktop().startswith('LeafTest'):
    raise RuntimeError('Expected an isolated test desktop')
tree = sys.argv[2:] == ['tree']
if tree and (interactive or target < 1):
    raise RuntimeError('Inspect npm descendants only in isolated tests')
accepted = editor_processes(target) if tree else ({target} if target else editor_processes())
user.GetThreadDesktop.restype = w.HANDLE
user.EnumDesktopWindows.argtypes = [w.HANDLE, enum, w.LPARAM]
desktop = user.GetThreadDesktop(c.windll.kernel32.GetCurrentThreadId())


@enum
def visit(hwnd, _):
    pid = w.DWORD()
    tid = user.GetWindowThreadProcessId(hwnd, c.byref(pid))
    if pid.value in accepted and (not target or user.IsWindowVisible(hwnd)):
        title = c.create_unicode_buffer(256)
        user.GetWindowTextW(hwnd, title, len(title))
        if title.value == '折页 · Markdown':
            rect = w.RECT()
            user.GetWindowRect(hwnd, c.byref(rect))
            gui = GuiInfo(size=c.sizeof(GuiInfo))
            active = bool(user.GetGUIThreadInfo(tid, c.byref(gui)) and gui.active == hwnd and
                          (gui.focus == hwnd or user.IsChild(hwnd, gui.focus)))
            foreground = user.GetForegroundWindow() == hwnd
            result.append(dict(hwnd=hwnd, focused=foreground if interactive else active,
                               active=active, foreground=foreground, pid=pid.value, visible=bool(user.IsWindowVisible(hwnd)),
                               rect=[rect.left, rect.top, rect.right, rect.bottom],
                               minimized=bool(user.IsIconic(hwnd)), maximized=bool(user.IsZoomed(hwnd))))
    return True


c.set_last_error(0)
if not user.EnumDesktopWindows(desktop, visit, 0) and c.get_last_error():
    raise c.WinError(c.get_last_error())
if len(sys.argv) > 2 and not tree:
    if len(result) != 1:
        raise RuntimeError('Expected one editor window')
    method = sys.argv[2]
    if method == 'close':
        if not user.PostMessageW(result[0]['hwnd'], 0x0010, 0, 0):
            raise c.WinError(c.get_last_error())
    else:
        user.ShowWindow(result[0]['hwnd'], {'minimize': 6, 'restore': 9, 'maximize': 3}[method])
print(json.dumps(result))
