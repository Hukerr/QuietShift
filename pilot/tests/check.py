"""Isolate all Tk windows. Only a hidden, silent shell icon uses the user's Explorer session."""
from pathlib import Path
import sys
import shutil
import os
import subprocess
from threading import Thread, Event
import time

TESTS = Path(__file__).resolve().parent
PILOT = TESTS.parent
ROOT = PILOT.parent
sys.path[:0] = [str(PILOT), str(ROOT / 'integration/tests')]
from prepare import appfiles, dependencies  # noqa: E402
from isolate import isolated  # noqa: E402


def broker(work, stop):
    # Only the two local test processes can write to the private temporary tree.
    with (work/'reply').open('wb') as out, subprocess.Popen(
        [sys.executable, '-I', '-B', '-u', str(PILOT/'system.py'), '--verify'],
        stdin=subprocess.PIPE, stdout=out) as p:
        with (work/'request').open('rb') as inbox:
            try:
                while not stop.wait(0.015) and p.poll() is None:
                    buf = inbox.read()
                    if buf:
                        p.stdin.write(buf)
                        p.stdin.flush()
            finally:
                p.stdin.close()
                p.wait(timeout=6)


def run(work, profile, engine, python):
    work.mkdir()
    dependencies(work)
    appfiles(work / 'release', instrument=True)
    shutil.copytree(profile, work/'profile')
    for name in ['worker.cjs', 'shell.cjs']:
        shutil.copyfile(PILOT / name, work / name)
    shutil.copyfile(TESTS / 'journey.cjs', work / 'journey.cjs')
    (work/'request').touch()
    stop = Event()
    thread = Thread(target=broker, args=(work, stop))
    thread.start()
    try:
        os.environ['QS_TEST_SSE'] = '1'
        os.environ['QS_PILOT_ENGINE'] = str(engine)
        return isolated(['node', str(work/'journey.cjs'), str(ROOT), str(python), sys.executable])
    finally:
        stop.set()
        thread.join(timeout=10)
        time.sleep(.1)


if __name__ == '__main__':
    sys.exit(run(*(Path(arg).resolve() for arg in sys.argv[1:])))
