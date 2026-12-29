"""The Windows shell test uses a hidden icon and sends no visible notification."""
import ctypes
import json
import os
import subprocess
from pathlib import Path
import sys
from unittest.mock import patch

ASSETS = Path(__file__).resolve().parents[1] / 'quietshift_assist/assets'
sys.path.insert(0, str(ASSETS))
import system  # noqa: E402


def payload(enabled, previous, version):
    out = []

    def observe(action, pointer):
        item = ctypes.cast(pointer, ctypes.POINTER(system.Icon)).contents
        out.append((item.flags, item.body, item.title, item.info))
        return True
    with patch.multiple(system, tray=True, INFO=enabled, NAME='账本', version=previous, notify=observe), \
            patch.object(system, 'emit'):
        system.command(77, dict(op='version', version=version))
    return out[0]


def exercise():
    cfg = {'title': 'QuietShift Tests', 'key': 'L', 'secondary': 'sheet'}
    rows = [{'op': 'version', 'version': 1}, {'op': 'exercise'}, {'op': 'version', 'version': 3}]
    out = subprocess.check_output([sys.executable, '-I', '-B', '-u', ASSETS/'system.py', '--verify'],
                                  env=dict(os.environ, QS_SHELL=json.dumps(cfg)),
                                  input=b''.join(json.dumps(r).encode()+b'\n' for r in rows), timeout=9)
    first, v1, tray, hot, conflict, v3, end = [json.loads(line) for line in out.splitlines()]
    assert first['hotkey'] and first['tray'] and conflict['conflict'] and conflict['code'] == 1409
    assert tray['action'] == 'raise' and hot['action'] == 'sheet'
    assert v1['silent'] and v3['accepted'] and v1['hwnd'] == v3['hwnd'] == first['hwnd']
    assert first['pid'] == end['pid'] and end['released'] and end['removed']
    return first['pid']


if __name__ == '__main__':
    assert not payload(False, 1, 2)[0] & 16
    assert payload(True, 0, 3)[1] == ''
    assert payload(True, 1, 3)[1:] == ('已更新至 v3，可以继续使用。', '账本', 145)
    print('PASS opt-in payload, hidden tray, hotkey conflict, delivery, release, re-register', exercise(), exercise())
