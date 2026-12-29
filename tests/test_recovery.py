"""Multi-process recovery on disk. Run against source and against packaged consumers."""
import os
import subprocess
import sys
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
if (HERE.parent / "python" / "quietshift").is_dir():
    sys.path.insert(0, str(HERE.parent / "python"))
from quietshift import Updater  # noqa: E402
from quietshift.__main__ import keygen, publish  # noqa: E402


def host(work):
    return Updater(id="recovery.rules.v1", source=work/"feed.qsu", cache_dir=work/"shared",
                   public_key=(work/"public.pem").read_bytes(), fallback=0,
                   interval=0, require_confirmation=True)


class Recovery(unittest.TestCase):
    def test_two_crashes_and_cross_runtime_claims(self):
        with TemporaryDirectory(prefix="quietshift-crash-") as folder:
            root = Path(folder)
            secret, pub = root/"private.pem", root/"public.pem"
            keygen(secret, pub)

            def put(n):
                (root/"data").write_text(str(n))
                publish(secret, "recovery.rules.v1", n, root/"data", root/"feed.qsu")

            worker = ["node", HERE/"recovery-worker.cjs"]

            def node(mode, code=0):
                run = subprocess.run([*worker, mode], cwd=root, timeout=10)
                self.assertEqual(run.returncode, code)

            put(1)
            with host(root) as u:
                self.assertEqual(u.check(), "activated")
                self.assertTrue(u.confirm(1))
                node("locked")
                self.assertEqual(u.version, 1)
            # Check that the Python probe never terminates the Node owner on Windows.
            with subprocess.Popen([*worker, "hold"], cwd=root, stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, text=True) as proc:
                with ThreadPoolExecutor(max_workers=1) as pool:
                    try:
                        ready = pool.submit(proc.stdout.readline)
                        self.assertEqual(ready.result(timeout=10).strip(), "ready")
                        with self.assertRaisesRegex(RuntimeError, "in use"):
                            host(root)
                        self.assertIsNone(proc.poll())
                    finally:
                        try:
                            proc.communicate("release", timeout=5)
                        except subprocess.TimeoutExpired:
                            proc.kill()
                            proc.wait()
                self.assertEqual(proc.returncode, 0)

            put(2)
            node("crash", 57)  # during prepare, before the new component is returned
            with host(root) as u:
                self.assertEqual((u.version, u.status().highest_version), (1, 2))
                self.assertEqual(u.check(), "unchanged")
            put(3)
            crash = subprocess.run([sys.executable, "-B", __file__, "--crash"], cwd=root, timeout=10)
            self.assertEqual(crash.returncode, 58)  # after activation, before confirm
            node("recover")
            put(4)
            node("confirm")
            (root/"feed.qsu").unlink()
            with host(root) as u:
                with u.use() as pair:
                    self.assertEqual(pair, (4, 4))
                self.assertIsNone(u.status().trial_version)
            self.assertFalse(list((root/"shared").glob("*.lock")))


if __name__ == "__main__":
    if "--crash" in sys.argv:
        updater = host(Path.cwd())
        result = updater.check()
        if result == "activated" and updater.status().trial_version == 3:
            os._exit(58)
        raise RuntimeError("Expected trial 3")
    unittest.main()
