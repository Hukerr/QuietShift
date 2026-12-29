import asyncio
import sys
import time
import threading
import unittest
from tempfile import TemporaryDirectory
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
from quietshift import Updater
from quietshift.__main__ import keygen, publish


class Updates(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory(prefix="qs-unit-")
        self.addCleanup(tmp.cleanup)
        self.root = root = Path(tmp.name)
        self.secret, self.pub = root / "private", root / "pub"
        self.data, self.source = root / "data", root / "feed"
        self.cache = root / "cache"
        self.errors, self.disposed = [], []
        keygen(self.secret, self.pub)

    def put(self, v, body=None, component="example.test"):
        self.data.write_bytes(str(v).encode() if body is None else body)
        publish(self.secret, component, v, self.data, self.source)

    def open(self, **kwargs):
        options = dict(id="example.test", source=self.source, public_key=self.pub.read_bytes(),
                       cache_dir=self.cache, fallback=0, interval=0, on_error=self.errors.append,
                       dispose=lambda value, v: self.disposed.append(v))
        return Updater(**{**options, **kwargs})

    def test_pin_and_release_on_error(self):
        with self.open() as u:
            self.put(1)
            self.assertEqual(u.check(), "activated")
            with u.use() as old:
                self.put(29)
                self.assertEqual(u.check(), "activated")
                self.assertNotIn(1, self.disposed)
                with u.use() as new:
                    self.assertEqual(new, (29, 29))
                    self.assertEqual(old, (1, 1))
            self.assertIn(1, self.disposed)
            with self.assertRaisesRegex(ValueError, "task"):
                with u.use():
                    raise ValueError("task")
        u.close()
        self.assertCountEqual(self.disposed, [0, 1, 29])

    def test_next_start_rollback_and_downgrade(self):
        self.put(4)
        with self.open(mode="next-start") as u:
            self.assertEqual(u.check(), "staged")
            self.put(3)
            self.assertEqual(u.check(), "unchanged")
            self.assertEqual((u.version, u.staged_version), (0, 4))
        with self.open(mode="next-start") as u:
            self.assertEqual(u.version, 4)
            self.put(5, b"{")
            u.check()
        self.source.unlink()
        with self.open() as u:
            self.assertEqual(u.version, 4)
            with self.assertRaises(FileNotFoundError):
                u.check()
            self.put(1)
            self.assertEqual(u.check(), "unchanged")
        self.assertEqual(len(self.errors), 1)
        with self.open(base_version=7) as u:
            self.assertEqual(u.version, 7)

    def test_reject_before_prepare_and_verify_cache(self):
        loaded = []
        with self.open(prepare=lambda b, v: loaded.append(v)) as u:
            self.put(2)
            u.check()
            self.put(3, component="wrong.product")
            with self.assertRaisesRegex(ValueError, "component"):
                u.check()
            corrupt = bytearray(self.source.read_bytes())
            corrupt[-1] ^= 1
            self.source.write_bytes(corrupt)
            with self.assertRaisesRegex(ValueError, "signature"):
                u.check()
            self.assertEqual(loaded, [2])
        (self.cache / "current.qsu").write_bytes(corrupt)
        with self.open() as u:
            self.assertEqual(u.version, 0)
        self.assertEqual(len(self.errors), 1)

    def test_prepare_and_write_errors(self):
        with self.open() as u:
            self.put(3, b"not JSON")
            with self.assertRaises(ValueError):
                u.check()
            (self.cache / "current.qsu").mkdir()
            self.put(3)
            with self.assertRaises(OSError):
                u.check()
            self.assertEqual(u.version, 0)
            self.assertEqual(self.disposed, [3])

    def test_stream_cleanup_and_failure(self):
        with self.open() as u:
            def generate(value, version):
                try:
                    yield version
                    yield value
                finally:
                    self.assertNotIn(version, self.disposed)

            before = u.status()
            with u.stream(generate) as it:
                self.assertEqual(next(it), 0)
                self.put(8)
                u.check()
                self.assertEqual(next(it), 0)
                self.assertEqual(u.status().active_tasks, 1)
                self.assertEqual(u.status().retiring, 1)
            self.assertEqual(self.disposed, [0])
            self.assertEqual(before.version, 0)
            with self.assertRaisesRegex(ValueError, "factory"):
                with u.stream(lambda *_: int("factory")):
                    self.fail()
            self.assertEqual(u.status().active_tasks, 0)
        self.assertTrue(u.status().closed)
        self.assertEqual(u.status().retiring, 0)
        self.assertEqual(self.disposed, [0, 8])

    def test_async_cancel_drains_stream_before_close(self):
        async def exercise():
            u = self.open()
            entered = asyncio.Event()
            released = []

            async def generate(value, version):
                try:
                    yield version
                    await asyncio.Event().wait()
                finally:
                    await asyncio.sleep(0)
                    self.assertNotIn(version, self.disposed)
                    released.append(version)

            async def consume():
                async with u.astream(generate) as it:
                    async for v in it:
                        self.assertEqual(v, 0)
                        entered.set()

            task = asyncio.create_task(consume())
            await asyncio.wait_for(entered.wait(), 3)
            self.put(12)
            self.assertEqual(await u.check_async(), "activated")
            self.assertEqual(u.status().highest_version, 12)
            closing = asyncio.create_task(u.aclose())
            await asyncio.sleep(0)
            self.assertFalse(closing.done())
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            await asyncio.wait_for(closing, 3)
            self.assertEqual(released, [0])
            self.assertEqual(u.status().active_tasks, 0)
            self.assertCountEqual(self.disposed, [0, 12])

        asyncio.run(exercise())

    def test_background_check_and_close(self):
        with self.assertRaisesRegex(ValueError, "HTTPS"):
            self.open(source="http://example.org/file")
        u = self.open(interval=0.02)
        with u.use() as old:
            self.put(10)
            deadline = time.monotonic() + 3
            while u.version != 10 and time.monotonic() < deadline:
                time.sleep(.01)
            self.assertEqual(u.version, 10)
            self.assertEqual(old, (0, 0))
            self.assertNotIn(0, self.disposed)
            closing = threading.Thread(target=u.close, daemon=True)
            closing.start()
            closing.join(.05)
            self.assertTrue(closing.is_alive())
        closing.join(3)
        self.assertFalse(closing.is_alive())
        self.assertCountEqual(self.disposed, [0, 10])
        with self.assertRaisesRegex(RuntimeError, "closed"):
            u.check()


    def test_trial_rollback_inside_overlapping_tasks(self):
        with self.open(require_confirmation=True) as u:
            with self.assertRaisesRegex(RuntimeError, "in use"):
                self.open()
            self.put(1)
            u.check()
            self.assertEqual((u.status().trial_version, u.status().confirmed_version), (1, 0))
            self.assertFalse(u.confirm(9))
            self.assertTrue(u.confirm(1))
            with u.use() as one:
                self.put(3)
                u.check()
                with u.use() as three:
                    self.put(4)
                    self.assertEqual(u.check(), "unchanged")
                    self.assertTrue(u.rollback(3))
                    self.assertFalse(u.confirm(3))
                    self.assertEqual((one, three, u.version), ((1, 1), (3, 3), 1))
                    self.assertEqual(self.disposed, [0])
                self.assertEqual(self.disposed, [0, 3])
            self.assertEqual(u.status().highest_version, 3)
            self.assertIsNone(u.status().trial_version)
        self.assertEqual(self.disposed, [0, 3, 1])
        self.assertFalse(list(self.cache.glob("*.lock")))
        with self.open() as u:
            self.assertEqual(u.version, 1)
            for version in (2, 3):
                self.put(version)
                self.assertEqual(u.check(), "unchanged")
            self.put(4)
            self.assertEqual(u.check(), "activated")

    def test_confirm_failure_and_guarded_prepare_failure(self):
        with self.open(require_confirmation=True) as u:
            self.put(3, b"{")
            with self.assertRaises(ValueError):
                u.check()
            self.assertEqual(u.version, 0)
            self.assertEqual(u.check(), "unchanged")
            self.put(4)
            u.check()
            current = self.cache / "current.qsu"
            current.mkdir()
            with self.assertRaises(OSError):
                u.confirm(4)
            self.assertEqual(u.status().trial_version, 4)
            current.rmdir()
            self.assertTrue(u.confirm(4))
        with self.open() as u:
            self.assertEqual(u.version, 4)

    def test_guarded_next_start_uses_stable_on_reopen(self):
        with self.open() as u:
            self.put(1)
            u.check()
        opts = dict(mode="next-start", require_confirmation=True)
        with self.open(**opts) as u:
            self.put(8)
            self.assertEqual(u.check(), "staged")
        self.disposed.clear()
        with self.open(**opts) as u:
            self.assertEqual((u.status().confirmed_version, u.status().trial_version), (1, 8))
        self.assertCountEqual(self.disposed, [0, 1, 8])
        with self.open(**opts) as u:
            self.assertEqual((u.version, u.status().highest_version), (1, 8))
            self.assertEqual(u.check(), "unchanged")

    def test_concurrent_cache_claims_and_release(self):
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=8) as pool:
            jobs = [pool.submit(self.open) for _ in range(8)]
        winners = []
        for future in jobs:
            try:
                winners.append(future.result())
            except RuntimeError as exc:
                self.assertIn("in use", str(exc))
        self.assertLessEqual(len(winners), 1)
        for winner in winners:
            winner.close()
        with self.open():
            pass


    def test_rotating_trusted_keys(self):
        first, original = self.secret, self.pub.read_bytes()
        self.put(1)
        with self.open() as u:
            u.check()
        self.secret = self.root/"next-private"
        second = self.root/"next-pub"
        keygen(self.secret, second)
        ring = [second.read_bytes().decode(), original]
        with self.open(public_key=ring) as u:
            ring.clear()
            self.assertEqual(u.version, 1)
            self.put(2)
            self.assertEqual(u.check(), "activated")
        self.secret = first
        with self.open(public_key=second.read_bytes()) as u:
            self.assertEqual(u.version, 2)
            self.put(3)
            with self.assertRaisesRegex(ValueError, "signature"):
                u.check()
            self.assertEqual(u.version, 2)

    def test_synchronized_checks_share_a_fetch_even_on_failure(self):
        from concurrent.futures import Future, ThreadPoolExecutor
        from unittest.mock import patch
        from quietshift._wire import read_source

        with self.open() as u, ThreadPoolExecutor(max_workers=8) as pool:
            self.assertIsNone(u.status().last_checked_at)
            for attempt in (1, 2, 3):
                if attempt == 3:
                    self.put(8)
                entered = threading.Barrier(8, timeout=5)

                class Shared(Future):
                    def result(self, timeout=None):
                        entered.wait()
                        return super().result(timeout=5)

                def fetch(*args):
                    entered.wait()
                    self.assertTrue(u.status().checking)
                    return read_source(*args)

                with patch("quietshift.Future", Shared), patch("quietshift.read_source", side_effect=fetch) as read:
                    jobs = [pool.submit(u.check) for _ in range(8)]
                    if attempt < 3:
                        for job in jobs:
                            with self.assertRaises(FileNotFoundError):
                                job.result(timeout=6)
                        self.assertEqual(u.status().consecutive_failures, attempt)
                        self.assertEqual(u.status().last_result, "failed")
                    else:
                        self.assertEqual([job.result(timeout=6) for job in jobs], ["activated"] * 8)
                        self.assertEqual(u.status().consecutive_failures, 0)
                        self.assertEqual(u.status().last_result, "activated")
                    self.assertFalse(u.status().checking)
                    self.assertIsNotNone(u.status().last_checked_at)
                    read.assert_called_once()

    def test_invalid_configuration_and_payload_limits(self):
        for source in ("", " ", "//test", "ftp://example.com/a", "https://u:p@example.com/",
                       "https://@example.com/", "https:example.com", "https://a/b#c", "https://a:0/"):
            with self.subTest(source=source), self.assertRaises(ValueError):
                self.open(source=source)
        for args in (dict(timeout=0), dict(timeout=float("inf")), dict(interval=-1), dict(cache_dir=""),
                     dict(require_confirmation=1), dict(public_key=[]), dict(public_key=[self.pub.read_bytes()] * 5),
                     dict(base_version=2**53), dict(id="x\ny")):
            with self.assertRaises(ValueError):
                self.open(**args)
        with self.open() as u:
            for raw in (b"NaN", b"-Infinity", b"\xff"):
                self.put(8, raw)
                with self.assertRaises(ValueError):
                    u.check()
            with self.source.open("wb") as f:
                f.truncate(16 * 1024 * 1024 + 1)
            with self.assertRaisesRegex(ValueError, "large"):
                u.check()
            self.assertEqual(u.version, 0)
            self.put(8, b"\xef\xbb\xbf42")
            self.assertEqual(u.check(), "activated")
            with u.use() as pair:
                self.assertEqual(pair, (42, 8))


    def test_forty_trials_1280_overlapping_tasks_and_failing_cleanup(self):
        from concurrent.futures import ThreadPoolExecutor

        workers = 32

        def dispose(value, version):
            self.disposed.append(version)
            if version % 13 == 0:
                raise ValueError("simulated cleanup failure")

        stable = 0
        with self.open(require_confirmation=True, dispose=dispose) as u, ThreadPoolExecutor(workers) as pool:
            for version in range(1, 41):
                barrier = threading.Barrier(workers + 1, timeout=10)
                resume = threading.Event()

                def old_task(expected):
                    with u.use() as pair:
                        barrier.wait()
                        self.assertTrue(resume.wait(10))
                        self.assertEqual(pair, (expected, expected))
                        self.assertNotIn(expected, self.disposed)

                jobs = [pool.submit(old_task, stable) for _ in range(workers)]
                try:
                    barrier.wait()
                    self.put(version)
                    self.assertEqual(u.check(), "activated")
                    self.assertEqual(u.status().active_tasks, workers)
                    with u.use() as now:
                        self.assertEqual(now, (version, version))
                    if version % 4 == 0:
                        self.assertTrue(u.rollback(version))
                    else:
                        self.assertTrue(u.confirm(version))
                        stable = version
                    self.assertEqual(u.version, stable)
                finally:
                    resume.set()
                    for job in jobs:
                        job.result(timeout=10)
        self.assertEqual((u.status().active_tasks, u.status().retiring), (0, 0))
        self.assertCountEqual(self.disposed, range(41))
        self.assertEqual([str(err) for err in self.errors], ["simulated cleanup failure"] * 4)


    def test_capacity_skips_intermediate_updates_and_waits_for_cleanup(self):
        from concurrent.futures import ThreadPoolExecutor

        for limit in (1, -1, False, 2.5, 2**53):
            with self.assertRaises(ValueError):
                self.open(max_instances=limit)
        entered, resume, cleanup = (threading.Event() for _ in range(3))
        prepared = []

        def dispose(_, version):
            if not version:
                cleanup.set()
                resume.wait(5)
            self.disposed.append(version)

        def load(data, version):
            prepared.append(version)
            return int(data)

        with self.open(max_instances=2, dispose=dispose, prepare=load) as u, ThreadPoolExecutor(1) as pool:
            def old():
                with u.stream(lambda r, v: [r, v]) as it:
                    self.assertEqual(next(it), 0)
                    entered.set()
                    self.assertTrue(release.wait(5))
                    self.assertEqual(next(it), 0)

            release = threading.Event()
            task = pool.submit(old)
            try:
                self.assertTrue(entered.wait(5))
                self.put(1)
                self.assertEqual(u.check(), "activated")
                self.assertEqual(u.status().pause_reason, "capacity")
                self.source.unlink()
                self.assertEqual(u.check(), "unchanged")
                self.put(2)
                self.assertEqual(u.check(), "unchanged")
                with u.use() as pair:
                    self.assertEqual(pair, (1, 1))
                release.set()
                self.assertTrue(cleanup.wait(5))
                self.assertEqual(u.status().active_tasks, 0)
                self.assertEqual(u.status().pause_reason, "capacity")
                self.assertEqual(u.check(), "unchanged")
            finally:
                release.set()
                resume.set()
                task.result(timeout=5)
            self.assertIsNone(u.status().pause_reason)
            self.put(5)
            self.assertEqual(u.check(), "activated")
            self.assertEqual(prepared, [1, 5])
        self.assertEqual(self.disposed, [0, 1, 5])

    def test_poll_resumes_after_confirmation_and_sleeps_until_close(self):
        with self.open() as u:
            self.put(1)
            u.check()
        with self.open(mode="next-start") as u:
            self.put(2)
            u.check()
        self.put(6)
        with self.open(max_instances=2, require_confirmation=True, interval=60) as u:
            self.assertEqual(u.status().pause_reason, "trial")
            time.sleep(.03)
            self.assertIsNone(u.status().last_checked_at)
            self.assertTrue(u.confirm(2))
            deadline = time.monotonic() + 3
            while u.version != 6 and time.monotonic() < deadline:
                time.sleep(.01)
            self.assertEqual(u.status().trial_version, 6)
            self.assertEqual(self.errors, [])
        with self.open(max_instances=2, require_confirmation=True) as u:
            self.assertEqual(u.version, 2)
            self.assertEqual(u.status().highest_version, 6)

    def test_background_polling_pauses_while_a_long_task_fills_capacity(self):
        ready, release = threading.Event(), threading.Event()

        def load(data, version):
            if version == 1:
                ready.set()
                if not release.wait(5):
                    raise TimeoutError("Test task never acquired")
            return int(data)

        self.put(1)
        with self.open(max_instances=2, interval=.02, prepare=load) as u:
            self.assertTrue(ready.wait(3))
            with u.use() as pair:
                release.set()
                deadline = time.monotonic() + 3
                while (u.version != 1 or u.status().checking) and time.monotonic() < deadline:
                    time.sleep(.01)
                self.assertEqual(u.status().pause_reason, "capacity")
                stamp = u.status().last_checked_at
                self.put(3)
                time.sleep(.08)
                self.put(5)
                time.sleep(.08)
                self.assertEqual(u.status().last_checked_at, stamp)
                self.assertEqual(u.version, 1)
                self.assertEqual(pair, (0, 0))
            deadline = time.monotonic() + 3
            while u.version != 5 and time.monotonic() < deadline:
                time.sleep(.01)
            self.assertEqual(u.version, 5)
            self.assertEqual(self.errors, [])


    def test_retry_transient_cached_failure_requires_exact_confirmed_bytes(self):
        with self.open() as u:
            self.put(7)
            u.check()
        for mode in ("next-start", "live"):
            attempts = []

            def load(data, version):
                attempts.append(version)
                if len(attempts) == 1:
                    raise RuntimeError("transient")
                return int(data)

            with self.open(mode=mode, require_confirmation=True, prepare=load) as u:
                self.assertEqual(u.version, 0)
                self.put(7, b"99")
                self.assertEqual(u.check(), "unchanged")
                self.put(6)
                self.assertEqual(u.check(), "unchanged")
                self.assertEqual(attempts, [7])
                self.put(7)
                self.assertEqual(u.check(), "activated" if mode == "live" else "unchanged")
                self.assertEqual(u.version, 7 if mode == "live" else 0)
                self.assertIsNone(u.status().trial_version)
                self.assertEqual(u.check(), "unchanged")
        self.assertEqual([str(error) for error in self.errors], ["transient", "transient"])


    def test_async_callbacks_do_not_persist_unprepared_components(self):
        async def wrong(*args):
            raise ValueError("should never run")

        for field in ("prepare", "dispose", "on_error"):
            with self.assertRaisesRegex(TypeError, "synchronous"):
                self.open(**{field: wrong})
        self.put(6)
        with self.open(prepare=lambda data, v: wrong(data, v)) as u:
            with self.assertRaisesRegex(TypeError, "synchronous"):
                u.check()
            self.assertEqual((u.version, u.status().last_result), (0, "failed"))
            self.assertFalse((self.cache/"current.qsu").exists())
        with self.open() as u:
            self.assertEqual(u.check(), "activated")
            self.assertEqual(u.version, 6)


if __name__ == "__main__":
    unittest.main()
