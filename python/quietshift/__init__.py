"""Embed signed, non-interrupting component updates in a Python host."""
import asyncio
import inspect
import json
import os
import random
from concurrent.futures import Future
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from threading import Condition, Event, Lock, Thread, current_thread

from ._owner import claim
from ._wire import (commit, decode, is_https, public_keys, read_local, read_source,
                    read_validator, save_validator, validate_id, validate_version)

__all__ = ["Status", "Updater"]


@dataclass(frozen=True)
class Status:
    version: int
    staged_version: int | None
    highest_version: int
    trial_version: int | None
    confirmed_version: int
    active_tasks: int
    retiring: int
    last_result: str | None
    last_checked_at: str | None
    consecutive_failures: int
    checking: bool
    closed: bool
    pause_reason: str | None


@dataclass
class _Slot:
    value: object
    version: int
    users: int = 0
    retired: bool = False


def _invoke(callback, *args):
    result = callback(*args)
    # A regular function or decorator can hide a coroutine function. Never
    # commit an unexecuted coroutine as a healthy component.
    if inspect.iscoroutine(result):
        result.close()
        raise TypeError("QuietShift callbacks must be synchronous")
    return result


def _json(data, version):
    def invalid_number(token):
        raise ValueError(f"Invalid JSON number: {token}")

    return json.loads(data.decode("utf-8-sig"), parse_constant=invalid_number)


class Updater:
    """Use one private cache directory per component and process."""

    def __init__(self, *, id: str, source, public_key, cache_dir, fallback, base_version=0,
                 mode="live", interval=3600, prepare=_json, dispose=None, on_error=None,
                 require_confirmation=False, timeout=15, max_instances=0):
        validate_id(id)
        if type(require_confirmation) is not bool:
            raise ValueError("Invalid require_confirmation")
        if type(max_instances) is not int or not (max_instances == 0 or 2 <= max_instances <= 9007199254740991):
            raise ValueError("max_instances must be zero or at least two")
        self._max_instances = max_instances
        self._guarded = require_confirmation
        self._previous = None
        self._trial_bytes = None
        validate_version(base_version, 0)
        self._source = os.fspath(source)
        self._remote = is_https(self._source)
        if not self._remote:
            self._source = str(Path(self._source).absolute())
        if not os.fspath(cache_dir).strip():
            raise ValueError("Missing cache directory")
        if mode not in ("live", "next-start"):
            raise ValueError("Invalid update mode")
        if type(timeout) not in (int, float) or not 0.001 <= timeout <= 2147483.647:
            raise ValueError("Invalid timeout in seconds")
        self._timeout = timeout
        if type(interval) not in (int, float) or not 0 <= interval <= 2147483:
            raise ValueError("Invalid interval in seconds")
        if not callable(prepare) or any(f is not None and not callable(f) for f in (dispose, on_error)):
            raise ValueError("Invalid callback")
        if any(inspect.iscoroutinefunction(f) or inspect.iscoroutinefunction(getattr(f, "__call__", None))
               for f in (prepare, dispose, on_error) if f is not None):
            raise TypeError("QuietShift callbacks must be synchronous")
        self._key = public_keys(public_key)

        self._id = id
        self._prepare, self._dispose, self._on_error = prepare, dispose, on_error
        self._mode, self._interval = mode, interval
        self._active = _Slot(fallback, base_version)
        self._floor = base_version
        self._retry_stable = None
        self._staged = None
        self._etag = None
        self._gate = Condition()
        self._changing = Lock()
        self._tasks = 0
        self._last_version = base_version
        self._check_future = None
        self._check_thread = None
        self._failures = 0
        self._last_result = self._last_checked_at = None
        self._retired = 0
        self._stop = Event()
        self._thread = None

        directory = Path(cache_dir).resolve()
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        self._current = directory / "current.qsu"
        self._next = directory / "next.qsu"
        self._marker = directory / "trial.qsu"
        self._validator = directory / "http.etag"
        self._base_version = base_version
        self._owner = claim(directory)
        try:
            self._restore()
            if interval:
                self._thread = Thread(target=self._poll, name="quietshift-" + id, daemon=True)
                self._thread.start()
        except BaseException:
            self._owner.unlink(missing_ok=True)
            raise

    def _report(self, exc):
        if self._on_error is not None:
            try:
                _invoke(self._on_error, exc)
            except Exception:
                pass  # Observers do not affect activation.

    def _cached(self, file):
        try:
            return decode(read_local(file), self._id, self._key)
        except FileNotFoundError:
            return None
        except Exception as exc:
            self._report(exc)
            return None

    def _restore(self):
        attempted = getattr(self._cached(self._marker), "version", 0)
        saved, pending = self._cached(self._current), self._cached(self._next)
        if attempted and saved and attempted <= saved.version:
            self._clear_marker()
        self._floor = max(self._floor, saved.version if saved else 0, attempted)

        def resume():
            if saved and saved.version > self.version:
                try:
                    self._activate(saved, persist=False)
                except Exception as exc:
                    self._retry_stable = saved.version
                    self._report(exc)

        if self._guarded:
            resume()
        if pending and pending.version > self._floor:
            try:
                self._activate(pending, persist=True)
            except Exception as exc:
                self._report(exc)
        if pending:
            try:
                self._next.unlink(missing_ok=True)
            except OSError as exc:
                self._report(exc)
        if not self._guarded:
            resume()
        if self._remote and self.version > self._base_version:
            restored = saved if saved and self.version == saved.version else pending
            try:
                self._etag = read_validator(self._validator, self._source, restored.raw)
            except Exception as exc:
                self._report(exc)

    def _clear_marker(self):
        try:
            self._marker.unlink(missing_ok=True)
        except OSError as exc:
            self._report(exc)

    def _remember(self, raw, tag, existing=None):
        if not tag:
            return
        try:
            if existing is not None and raw != read_local(existing):
                return
            self._etag = tag
            save_validator(self._validator, self._source, raw, tag)
        except Exception as exc:
            self._report(exc)

    def _dispose_slot(self, slot):
        if self._dispose:
            try:
                _invoke(self._dispose, slot.value, slot.version)
            except Exception as exc:
                self._report(exc)

    def _finish(self, slot):
        try:
            self._dispose_slot(slot)
        finally:
            with self._gate:
                self._retired -= 1
                self._gate.notify_all()

    def _retire_locked(self, slot):
        slot.retired = True
        self._retired += 1
        return slot.users == 0

    def _activate(self, bundle, persist):
        guarded = persist and self._guarded
        if guarded:
            # Write the signed crash marker before invoking any host code.
            commit(self._marker, bundle.raw)
            with self._gate:
                self._floor = bundle.version
        slot = _Slot(_invoke(self._prepare, bundle.body, bundle.version), bundle.version)
        if persist and not guarded:
            try:
                commit(self._current, bundle.raw)
            except Exception:
                self._dispose_slot(slot)
                raise
        with self._gate:
            self._floor = max(self._floor, slot.version)
            self._last_version = slot.version
            old, self._active = self._active, slot
            if guarded:
                self._previous = old
                self._trial_bytes = bundle.raw
                return
            idle = self._retire_locked(old)
        if idle:
            self._finish(old)

    def _decide(self, version, accept):
        validate_version(version)
        with self._changing:
            if self._stop.is_set():
                raise RuntimeError("Updater closed")
            if self._previous is None or self.version != version:
                return False
            if accept:
                commit(self._current, self._trial_bytes)
                self._clear_marker()
            with self._gate:
                if accept:
                    old = self._previous
                else:
                    old, self._active = self._active, self._previous
                    self._last_version = self._active.version
                    self._etag = None
                self._previous = self._trial_bytes = None
                idle = self._retire_locked(old)
                self._gate.notify_all()
            if idle:
                self._finish(old)
            return True

    def confirm(self, version: int) -> bool:
        """Commit exactly this trial, ignoring stale health reports."""
        return self._decide(version, True)

    def rollback(self, version: int) -> bool:
        """Revert new tasks to the retained instance, without replaying any task."""
        return self._decide(version, False)

    @property
    def version(self):
        with self._gate:
            if self._active is None:
                raise RuntimeError("Updater closed")
            return self._active.version

    @property
    def staged_version(self):
        with self._gate:
            return self._staged

    def check(self):
        """Check once. Errors propagate to the caller, leaving the active version usable."""
        with self._gate:
            if self._stop.is_set():
                raise RuntimeError("Updater closed")
            future = self._check_future
            if future is None:
                self._check_future = Future()
                self._check_thread = current_thread()
            elif self._check_thread is current_thread():
                raise RuntimeError("Cannot nest check() inside an update")
        if future is not None:
            return future.result()

        result, failure = "failed", None
        try:
            with self._changing:
                if self._stop.is_set():
                    raise RuntimeError("Updater closed")
                result = self._refresh()
            return result
        except BaseException as exc:
            failure = exc
            raise
        finally:
            with self._gate:
                future = self._check_future
                self._check_future = self._check_thread = None
                self._last_checked_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
                self._last_result = result
                self._failures = self._failures + 1 if failure is not None else 0
            if failure is not None:
                future.set_exception(failure)
            else:
                future.set_result(result)

    def _pause_reason_locked(self):
        if self._previous is not None:
            return "trial"
        if self._mode == "live" and self._max_instances and self._retired + 1 >= self._max_instances:
            return "capacity"
        return None

    def _refresh(self):
        with self._gate:
            if self._pause_reason_locked():
                return "unchanged"
        fetched = read_source(self._source, self._etag, self._timeout)
        if fetched is None:
            return "unchanged"
        self._etag = None
        raw, tag = fetched
        bundle = decode(raw, self._id, self._key)
        # Retry a transient startup failure only for the exact previously
        # confirmed bytes. Never bypass the trial marker for a new release.
        if (self._mode == "live" and bundle.version == self._retry_stable
                and bundle.version > self.version and raw == read_local(self._current)):
            self._activate(bundle, persist=False)
            self._retry_stable = None
            self._remember(raw, tag)
            return "activated"
        if bundle.version <= max(self._floor, self._staged or 0):
            if bundle.version == self._staged:
                self._remember(raw, tag, self._next)
            elif bundle.version == self.version and self.version > self._base_version:
                self._remember(raw, tag, self._current)
            return "unchanged"
        if self._mode == "next-start":
            commit(self._next, bundle.raw)
            with self._gate:
                self._staged = bundle.version
            self._remember(raw, tag)
            return "staged"
        self._activate(bundle, persist=True)
        self._remember(raw, tag)
        return "activated"

    def status(self) -> Status:
        """Return an immutable snapshot. Includes tasks still using retired versions."""
        with self._gate:
            return Status(self._last_version, self._staged, max(self._floor, self._staged or 0),
                          self._last_version if self._previous else None,
                          self._previous.version if self._previous else self._last_version,
                          self._tasks, self._retired, self._last_result, self._last_checked_at,
                          self._failures, self._check_future is not None, self._stop.is_set(),
                          None if self._stop.is_set() else self._pause_reason_locked())

    def _poll(self):
        while not self._stop.is_set():
            # Sleep without polling the server until the trial or old instances drain.
            with self._gate:
                self._gate.wait_for(lambda: self._stop.is_set() or self._pause_reason_locked() is None)
                if self._stop.is_set():
                    return
            try:
                self.check()
            except Exception as exc:
                if not self._stop.is_set():
                    self._report(exc)
            with self._gate:
                failures = self._failures
            delay = self._interval
            if failures:
                delay = min(delay, 5 * 2 ** min(failures - 1, 20)) * random.uniform(0.8, 1.0)
            if self._stop.wait(delay):
                break

    @contextmanager
    def use(self):
        """Keep this component alive for a complete task, including stream consumption."""
        with self._gate:
            if self._stop.is_set():
                raise RuntimeError("Updater closed")
            slot = self._active
            slot.users += 1
            self._tasks += 1
        try:
            yield slot.value, slot.version
        finally:
            with self._gate:
                slot.users -= 1
                self._tasks -= 1
                done = slot.retired and slot.users == 0
            if done:
                self._finish(slot)

    @contextmanager
    def stream(self, factory):
        """Keep the iterator and its cleanup inside a single version's lifetime."""
        with self.use() as (value, version):
            iterator = iter(factory(value, version))
            try:
                yield iterator
            finally:
                close = getattr(iterator, "close", None)
                if close is not None:
                    close()

    @asynccontextmanager
    async def astream(self, factory):
        """The factory returns an async iterable such as an async generator."""
        with self.use() as (value, version):
            iterator = aiter(factory(value, version))
            try:
                yield iterator
            finally:
                aclose = getattr(iterator, "aclose", None)
                if aclose is not None:
                    await aclose()

    async def check_async(self):
        """Offload synchronous I/O and prepare to a worker thread."""
        return await asyncio.to_thread(self.check)

    async def aclose(self):
        await asyncio.to_thread(self.close)

    def close(self):
        """Call outside use() and SDK callbacks. Wait for tasks to finish."""
        with self._gate:
            self._stop.set()
            self._gate.notify_all()
        if self._thread and self._thread is not current_thread():
            self._thread.join()
        with self._changing:
            with self._gate:
                if self._previous is not None:
                    self._last_version = self._previous.version
                idle = [s for s in (self._active, self._previous) if s is not None and self._retire_locked(s)]
                self._active = self._previous = self._trial_bytes = None
            for slot in idle:
                self._finish(slot)
        with self._gate:
            self._gate.wait_for(lambda: self._retired == 0)
            self._owner.unlink(missing_ok=True)

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()
