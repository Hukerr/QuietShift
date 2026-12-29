"""Install into an empty environment. Build two separate apps outside of the checkout."""
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic
import argparse
from base64 import b64encode
import hashlib
import json
import os
import subprocess
import sys
import venv

HERE = Path(__file__).resolve().parents[1]
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
from prepare import BASE, prepare  # noqa: E402
from package import DIST, WHL, verify  # noqa: E402
from upstream import files, check  # noqa: E402


def main(out, reports, python):
    verify(out/WHL)
    reports.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ, PYTHONUTF8='1', PYTHONDONTWRITEBYTECODE='1')
    env.pop('PYTHONPATH', None)
    with TemporaryDirectory(prefix='assist-') as tmp:
        work = Path(tmp)/'全新 项目'
        work.mkdir()
        venv.EnvBuilder(with_pip=False).create(work/'env')
        bin_dir = work/'env/Scripts'
        interpreter = bin_dir/'python.exe'
        cli = bin_dir/'qs-assist.exe'
        subprocess.run([sys.executable, '-B', '-m', 'pip', '--python', interpreter, 'install',
                        '--disable-pip-version-check', '--no-index', '--no-deps', '--no-compile', out/WHL],
                       check=True, cwd=work, env=env, timeout=60)
        subprocess.run([interpreter, '-I', '-B', '-c',
                        "import sys, quietshift_assist as q; from pathlib import Path; "
                        "assert Path(q.__file__).is_relative_to(sys.prefix) and q.__version__=='0.9.8'"],
                       cwd=work, check=True, env=env, timeout=10)
        def run(*args):
            return subprocess.check_output([cli, *args], cwd=work, env=env, encoding='utf8', timeout=50)
        def desktop(*args):
            subprocess.run([sys.executable, '-B', '-X', 'utf8', ROOT/'integration/tests/isolate.py', *args],
                           cwd=work, env=env, check=True, timeout=100)
        bare, extended = work/'原版', work/'双窗口'
        start = monotonic()
        prepare(bare, bare=True, run=run)
        elapsed = round(1000*(monotonic()-start))
        check(not (bare/'image/drive.py').exists(), 'No instrumentation in the original')
        desktop(sys.executable, '-B', '-X', 'utf8', HERE/'tests/bare.py', bare, reports/'bare.json', cli)
        prepare(extended, instrument=True, run=run)
        for project in (bare, extended):
            for name, body in files().items():
                check(body == (project/'image/expense_tracker'/name).read_bytes(), 'Upstream changed')
        desktop('node', HERE/'tests/journey.cjs', extended, python, sys.executable, reports/'journey.json')
        summary = json.loads((reports/'bare.json').read_bytes())
        summary.update(wheel=hashlib.sha256((out/WHL).read_bytes()).hexdigest(),
                       publicKey=(bare/'quietshift/release.pem').read_text('ascii'),
                       release=b64encode((bare/'quietshift/feed/versions/2.qsu').read_bytes()).decode(),
                       buildMs=elapsed, report=json.loads((bare/'assessment.json').read_bytes()),
                       adapter=(bare/'image/adapter.py').read_text('utf8'),
                       python=sys.version.split()[0])
        (reports/'bare.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2)+'\n', encoding='utf8')
        print('PASS isolated installs, six unmodified modules, no hand edit in original, instrumented pilot')


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--out', type=Path, default=DIST)
    p.add_argument('--reports', type=Path, required=True)
    p.add_argument('--python', type=Path, default=BASE/'python/python.exe')
    ns = p.parse_args()
    main(ns.out.resolve(), ns.reports.resolve(), ns.python.resolve(strict=True))
