"""Hide or restore only the one Weave window in this private test desktop."""
import ctypes as c
from ctypes import wintypes as w
from pathlib import Path
import sys

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / 'integration/tests'))
sys.path.insert(0, str(root / 'platforms/tests'))
action = sys.argv.pop()
from probe import result, target, user  # noqa: E402

if len(result) != 1 or action not in ('hide', 'restore'):
    raise RuntimeError('Expected a single Weave window on the isolated desktop')
window = result[0]['hwnd']
pid = w.DWORD()
if not user.GetWindowThreadProcessId(window, c.byref(pid)) or pid.value != target:
    raise RuntimeError('Window ownership changed')
user.ShowWindow(window, 0 if action == 'hide' else 9)
