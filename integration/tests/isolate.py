"""Use STARTUPINFOW.lpDesktop directly and verify the child desktop before launching the app."""
import ctypes as c
from ctypes import wintypes as w
from pathlib import Path
import subprocess
import sys
import tempfile
import uuid


class Startup(c.Structure):
    _fields_ = [
        ('cb', w.DWORD), ('lpReserved', w.LPWSTR), ('lpDesktop', w.LPWSTR), ('lpTitle', w.LPWSTR),
        ('dwX', w.DWORD), ('dwY', w.DWORD), ('dwXSize', w.DWORD), ('dwYSize', w.DWORD),
        ('dwXCountChars', w.DWORD), ('dwYCountChars', w.DWORD), ('dwFillAttribute', w.DWORD),
        ('dwFlags', w.DWORD), ('wShowWindow', w.WORD), ('cbReserved2', w.WORD), ('lpReserved2', c.c_void_p),
        ('hStdInput', w.HANDLE), ('hStdOutput', w.HANDLE), ('hStdError', w.HANDLE),
    ]


class ProcessInfo(c.Structure):
    _fields_ = [('process', w.HANDLE), ('thread', w.HANDLE), ('pid', w.DWORD), ('tid', w.DWORD)]


def current_desktop():
    user = c.WinDLL('user32', use_last_error=True)
    user.GetThreadDesktop.restype = w.HANDLE
    user.GetUserObjectInformationW.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD, c.POINTER(w.DWORD)]
    desktop = user.GetThreadDesktop(c.windll.kernel32.GetCurrentThreadId())
    name, size = c.create_unicode_buffer(128), w.DWORD()
    if not user.GetUserObjectInformationW(desktop, 2, name, c.sizeof(name), c.byref(size)):
        raise c.WinError(c.get_last_error())
    return name.value


def isolated(args, timeout=145):
    user = c.WinDLL('user32', use_last_error=True)
    user.CreateDesktopW.argtypes = [w.LPCWSTR, w.LPCWSTR, c.c_void_p, w.DWORD, w.DWORD, c.c_void_p]
    user.CreateDesktopW.restype = w.HANDLE
    user.CloseDesktop.argtypes = [w.HANDLE]
    kernel = c.WinDLL('kernel32', use_last_error=True)
    kernel.CreateProcessW.argtypes = [w.LPCWSTR, w.LPWSTR, c.c_void_p, c.c_void_p, w.BOOL, w.DWORD,
                                      c.c_void_p, w.LPCWSTR, c.POINTER(Startup), c.POINTER(ProcessInfo)]
    kernel.CloseHandle.argtypes = [w.HANDLE]
    kernel.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
    kernel.GetExitCodeProcess.argtypes = [w.HANDLE, c.POINTER(w.DWORD)]
    kernel.TerminateProcess.argtypes = [w.HANDLE, w.UINT]
    # CPython's subprocess.STARTUPINFO omits lpDesktop. Setting a Python attribute
    # on it silently uses the interactive desktop on Windows.
    name = 'LeafTest' + uuid.uuid4().hex
    si = Startup(cb=c.sizeof(Startup), lpDesktop=name)
    pi = ProcessInfo()
    handle = user.CreateDesktopW(name, None, None, 0, 0x0001 | 0x0002 | 0x0040 | 0x0080, None)
    if not handle:
        raise c.WinError(c.get_last_error())
    try:
        with tempfile.TemporaryDirectory(prefix='leaf-console-') as folder:
            log = Path(folder) / 'test.log'
            call = [sys.executable, '-B', '-X', 'utf8', str(Path(__file__).resolve()),
                    '--child', name, str(log), str(timeout), *args]
            line = c.create_unicode_buffer(subprocess.list2cmdline(call))
            if not kernel.CreateProcessW(sys.executable, line, None, None, False, subprocess.CREATE_NO_WINDOW,
                                         None, None, c.byref(si), c.byref(pi)):
                raise c.WinError(c.get_last_error())
            kernel.CloseHandle(pi.thread)
            try:
                if kernel.WaitForSingleObject(pi.process, (timeout + 20) * 1000) != 0:
                    kernel.TerminateProcess(pi.process, 125)
                    raise RuntimeError('Timed out waiting for isolated test')
                code = w.DWORD()
                if not kernel.GetExitCodeProcess(pi.process, c.byref(code)):
                    raise c.WinError(c.get_last_error())
                if log.is_file():
                    sys.stdout.buffer.write(log.read_bytes())
                return code.value
            finally:
                kernel.CloseHandle(pi.process)
    finally:
        if not user.CloseDesktop(handle):
            raise c.WinError(c.get_last_error())


def child(name, log, timeout, *args):
    with open(log, 'xb') as output:
        if current_desktop() != name or not name.startswith('LeafTest'):
            output.write(b'Desktop isolation failed. Application was not started.\n')
            return 126
        output.write(b'PASS verified private Windows desktop\n')
        output.flush()
        return subprocess.run(args, stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
                              timeout=int(timeout)).returncode


if __name__ == '__main__':
    if sys.argv[1] == '--child':
        sys.exit(child(*sys.argv[2:]))
    sys.exit(isolated(sys.argv[1:]))
