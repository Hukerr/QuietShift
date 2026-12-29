"""A single Win32 process holds shell resources across application handovers."""
import ctypes as c
from ctypes import wintypes as w
import json
import os
from queue import SimpleQueue
import sys
from threading import Thread

shell = c.WinDLL('shell32', use_last_error=True)
user = c.WinDLL('user32', use_last_error=True)
kernel = c.WinDLL('kernel32', use_last_error=True)
callback = c.WINFUNCTYPE(c.c_ssize_t, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
CLICK, INBOX, HOT = 0x8007, 0x8008, 0x0312
MODIFIERS = 0x4000 | 1 | 2 | 4  # no repeat, Alt Ctrl Shift
CONFIG = json.loads(os.environ.get('QS_SHELL', '{}'))
NAME = CONFIG.get('title', 'QuietShift')
KEY = ord(CONFIG['key']) if CONFIG.get('key') else None
SECONDARY = CONFIG.get('secondary', 'raise')
TEST = '--verify' in sys.argv
INFO = '--notify' in sys.argv and not TEST


class WindowClass(c.Structure):
    _fields_ = [('style', w.UINT), ('proc', callback), ('clsExtra', c.c_int), ('winExtra', c.c_int),
                ('instance', w.HINSTANCE), ('icon', w.HICON), ('cursor', w.HANDLE), ('background', w.HBRUSH),
                ('menu', w.LPCWSTR), ('name', w.LPCWSTR)]


class Icon(c.Structure):
    _fields_ = [('size', w.DWORD), ('hwnd', w.HWND), ('id', w.UINT), ('flags', w.UINT),
                ('msg', w.UINT), ('icon', w.HICON), ('tip', w.WCHAR * 128), ('state', w.DWORD),
                ('mask', w.DWORD), ('body', w.WCHAR * 256), ('timeout', w.UINT),
                ('title', w.WCHAR * 64), ('info', w.DWORD), ('guid', c.c_ubyte * 16), ('balloon', w.HICON)]


def api(fn, result, *args):
    fn.restype, fn.argtypes = result, args
    return fn


notify = api(shell.Shell_NotifyIconW, w.BOOL, w.DWORD, c.POINTER(Icon))
module = api(kernel.GetModuleHandleW, w.HINSTANCE, w.LPCWSTR)(None)
register = api(user.RegisterHotKey, w.BOOL, w.HWND, c.c_int, w.UINT, w.UINT)
unregister = api(user.UnregisterHotKey, w.BOOL, w.HWND, c.c_int)
create = api(user.CreateWindowExW, w.HWND, w.DWORD, w.LPCWSTR, w.LPCWSTR, w.DWORD,
             c.c_int, c.c_int, c.c_int, c.c_int, w.HWND, w.HMENU, w.HINSTANCE, c.c_void_p)
send = api(user.SendMessageW, c.c_ssize_t, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
post = api(user.PostMessageW, w.BOOL, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
default = api(user.DefWindowProcW, c.c_ssize_t, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
recreate = api(user.RegisterWindowMessageW, w.UINT, w.LPCWSTR)('TaskbarCreated')
icon = api(user.LoadIconW, w.HICON, w.HINSTANCE, c.c_void_p)(None, 32512)
queue = SimpleQueue()
tray = hotkey = False
version = 0


def emit(event, **data):
    print(json.dumps(dict(event=event, pid=os.getpid(), **data)), flush=True)


def item(hwnd):
    return Icon(size=c.sizeof(Icon), hwnd=hwnd, id=1, flags=7, icon=icon, msg=CLICK,
                tip=f'{NAME} · QuietShift v{version}')


def add(hwnd):
    n = item(hwnd)
    if TEST:
        n.flags |= 8
        n.mask = n.state = 1  # silent hidden icon during automation
    return bool(notify(0, c.byref(n)))


def command(hwnd, data):
    global version, tray
    op = data['op']
    if op == 'close':
        user.PostQuitMessage(0)
        return
    if op == 'version':
        previous = version
        version = data['version']
        if not tray:
            tray = add(hwnd)
        n = item(hwnd)
        # NIF_INFO with empty text is a silent removal request during tests.
        if INFO or TEST:
            n.flags |= 16
            n.info = 1 | 0x10 | 0x80
            if INFO and previous and version > previous:
                n.title = NAME
                n.body = f'已更新至 v{version}，可以继续使用。'
        accepted = bool(tray and notify(1, c.byref(n)))
        emit('version', version=version, accepted=accepted, silent=not INFO, hwnd=hwnd)
    elif op == 'click' and TEST:
        send(hwnd, CLICK, 1, 0x0202)
    elif op == 'exercise' and TEST and KEY:
        other = register(hwnd, 12, MODIFIERS, KEY)
        code = c.get_last_error()
        if other:
            unregister(hwnd, 12)
        send(hwnd, CLICK, 1, 0x0202)
        send(hwnd, HOT, 11, (KEY << 16) | 7)
        emit('exercise', conflict=not other, code=code, hwnd=hwnd)


@callback
def proc(hwnd, msg, wp, lp):
    global tray
    if msg == INBOX:
        command(hwnd, queue.get())
    elif msg == CLICK and wp == 1 and lp in (0x0202, 0x0205):
        emit('tray', action='raise' if lp == 0x0202 else SECONDARY)
    elif msg == HOT and wp == 11 and hotkey:
        emit('hotkey', action=SECONDARY)
    elif msg == recreate and recreate:
        tray = add(hwnd)
        emit('recreate', tray=tray)
    elif msg == 0x10:
        user.PostQuitMessage(0)
    else:
        return default(hwnd, msg, wp, lp)
    return 0


def read(hwnd):
    try:
        for line in sys.stdin:
            queue.put(json.loads(line))
            if not post(hwnd, INBOX, 0, 0):
                break
    finally:
        queue.put({'op': 'close'})
        post(hwnd, INBOX, 0, 0)


def main():
    global tray, hotkey
    wc = WindowClass(name='QuietShift.Assist.Shell', proc=proc, instance=module)
    if not user.RegisterClassW(c.byref(wc)):
        raise c.WinError(c.get_last_error())
    hwnd = create(0, wc.name, 'QuietShift Assist', 0, 0, 0, 0, 0, None, None, module, None)
    if not hwnd:
        raise c.WinError(c.get_last_error())
    tray = add(hwnd)
    hotkey = bool(KEY and register(hwnd, 11, MODIFIERS, KEY))
    emit('ready', hwnd=hwnd, tray=tray, hotkey=hotkey)
    Thread(target=read, args=(hwnd,), daemon=True).start()
    try:
        message = w.MSG()
        while user.GetMessageW(c.byref(message), None, 0, 0) > 0:
            user.TranslateMessage(c.byref(message))
            user.DispatchMessageW(c.byref(message))
    finally:
        removed = bool(tray and notify(2, c.byref(item(hwnd))))
        released = bool(hotkey and unregister(hwnd, 11))
        api(user.DestroyWindow, w.BOOL, w.HWND)(hwnd)
        emit('closed', removed=removed, released=released)


if __name__ == '__main__':
    main()
