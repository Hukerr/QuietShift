"""Check the real opt-in payload construction without raising any interactive notification."""
from pathlib import Path
from unittest import TestCase, main
from unittest.mock import patch
import sys
import ctypes

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import system  # noqa: E402


class Shell(TestCase):
    def version(self, enabled, test, v):
        sent = []

        def mock(action, pointer):
            message = ctypes.cast(pointer, ctypes.POINTER(system.Icon)).contents
            sent.append((action, message.hwnd, message.flags, message.body, message.info))
            return True

        with patch.multiple(system, tray=True, TEST=test, INFO=enabled, notify=mock), patch.object(system, 'emit'):
            system.command(77, dict(op='version', version=v))
        row, = sent
        self.assertEqual(row[:2], (1, 77))
        return row[2:]

    def test_opt_in(self):
        flags, body, info = self.version(True, False, 5)
        self.assertTrue(flags & 16 and info & 128 and info & 16)
        self.assertEqual(body, '已更新至 v5，可以继续编辑。')

    def test_initial_open(self):
        self.assertEqual(self.version(True, False, 1)[1], '')

    def test_default(self):
        flags, body, _ = self.version(False, False, 2)
        self.assertEqual((flags & 16, body), (0, ''))

    def test_silent_probe(self):
        flags, body, _ = self.version(False, True, 3)
        self.assertEqual((flags & 16, body), (16, ''))


if __name__ == '__main__':
    main()
