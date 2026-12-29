"""Exercise Windows restaging faults with isolated directories and real renames."""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import package as pkg  # noqa: E402
import staging  # noqa: E402


class Staging(unittest.TestCase):
    def setUp(self):
        self.dist = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.current = self.dist / pkg.FOLDER
        self.new = self.dist / "chat-stage-lab" / pkg.FOLDER
        self.backup = self.dist / "chat-stage-lab-previous"
        self.enterContext(patch.multiple(pkg, DIST=self.dist, APP=self.current))
        self.create(self.new, b"new")

    def create(self, folder, data):
        folder.mkdir(parents=True)
        (folder / "app.exe").write_bytes(data)
        (folder / "SHA256SUMS.txt").write_bytes(pkg.manifest(folder).encode())

    @staticmethod
    def locked(code):
        exc = PermissionError("directory busy")
        exc.winerror = code
        return exc

    def test_transient_busy_and_permanent_errors(self):
        with patch.object(staging.time, "sleep") as sleep:
            src = Mock()
            src.rename.side_effect = [self.locked(i) for i in (5, 32, 33)] + [None]
            staging.move_app(src, self.current)
            self.assertEqual(src.rename.call_count, 4)
            self.assertEqual(sleep.call_count, 3)
            for code, count in [(5, 9), (87, 1)]:
                src = Mock()
                src.rename.side_effect = self.locked(code)
                with self.assertRaises(PermissionError):
                    staging.move_app(src, self.current)
                self.assertEqual(src.rename.call_count, count)

    def test_install_removes_only_its_own_backup(self):
        self.create(self.current, b"old")
        pkg.install(self.new)
        self.assertFalse(self.backup.exists())
        self.assertEqual((self.current / "app.exe").read_bytes(), b"new")

    def test_unrelated_backup_untouched_on_first_install(self):
        self.create(self.backup, b"foreign")
        with patch.object(staging, "move_app", side_effect=PermissionError()):
            with self.assertRaises(PermissionError):
                pkg.install(self.new)
        self.assertFalse(self.current.exists())
        pkg.install(self.new)
        self.assertEqual((self.backup / "app.exe").read_bytes(), b"foreign")
        self.assertEqual((self.current / "app.exe").read_bytes(), b"new")

    def test_local_edits_and_collision_block_replacement(self):
        self.create(self.current, b"old")
        (self.current / "extra.txt").write_bytes(b"mine")
        with self.assertRaisesRegex(ValueError, "local changes"):
            pkg.install(self.new)
        (self.current / "extra.txt").unlink()
        self.create(self.backup, b"foreign")
        with self.assertRaisesRegex(ValueError, "already in use"):
            pkg.install(self.new)
        self.assertEqual((self.backup / "app.exe").read_bytes(), b"foreign")
        self.assertEqual((self.current / "app.exe").read_bytes(), b"old")

    def simulate(self, double_failure):
        self.create(self.current, b"old")
        move = staging.move_app

        def injected(src, dest):
            if src == self.new or (double_failure and src == self.backup):
                raise PermissionError("injected")
            move(src, dest)

        with patch.object(staging, "move_app", side_effect=injected):
            with self.assertRaises(RuntimeError if double_failure else PermissionError) as caught:
                pkg.install(self.new)
        if double_failure:
            self.assertIn(str(self.backup), str(caught.exception))
        pkg.shutil.rmtree(self.new.parent)
        self.assertEqual(self.current.exists(), not double_failure)
        self.assertEqual(self.backup.exists(), double_failure)
        safe = self.backup if double_failure else self.current
        self.assertEqual((safe / "app.exe").read_bytes(), b"old")

    def test_failed_replacement_restores_previous(self):
        self.simulate(False)

    def test_failed_restore_survives_stage_cleanup(self):
        self.simulate(True)


if __name__ == "__main__":
    unittest.main()
