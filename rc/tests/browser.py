"""Follow the fleet test with one manual Studio upload on an installed device."""
from pathlib import Path
import argparse
import base64
import hashlib
import json
import shutil
import subprocess as sp
import sys
import time

from fleet import HERE, ROOT, APP, require, until, digest


def run(folder, report, node, cli):
    dev = folder/'web'
    dev.mkdir()
    (folder/'C/client').rename(dev/'client')
    profile = folder/'project'
    app = profile/'image/expense_tracker/app.py'
    app.write_bytes(app.read_bytes().replace(b'Edition 3', b'Edition 5'))
    artifact = folder/'edition5.qsrelease'

    def qs(*args):
        return json.loads(sp.check_output([node, cli, *args], cwd=folder))

    def state():
        return qs('status', APP, '--session', folder/'control.session.json')

    p = None
    try:
        public = qs('build', profile, '--out', artifact)
        require(state()['version'] == 4, 'Run after fleet --keep-running')
        proc = p = sp.Popen([sys.executable, '-X', 'utf8', '-B', ROOT/'integration/tests/isolate.py',
                             sys.executable, '-X', 'utf8', '-B', HERE/'seat.py', dev, node, cli])
        (dev/'in-0').write_text('{"version":4,"draft":"18.55"}')
        until(lambda: (dev/'out-0').exists())
        before = json.loads((dev/'out-0').read_bytes())
        require(before['rows'] == [9135, 9258] and before['title'].endswith('Edition 2'), before)
        print('READY upload', artifact.name, 'in Studio, first 12 digits', public['indexSha256'][:12], flush=True)
        deadline = time.monotonic()+108
        while time.monotonic() < deadline and proc.poll() is None:
            if state()['version'] == 5:
                break
            time.sleep(.5)
        require(state()['version'] == 5, 'No browser publication')
        (dev/'next').write_text(json.dumps(dict(version=5, commit=[9135, 9258, 1855], exit=True)))
        (dev/'next').rename(dev/'in-1')
        require(p.wait(timeout=30) == 0, 'Client failed')
        after = json.loads((dev/'out-1').read_bytes())
        s = state()
        require(after['title'].endswith('Edition 5') and before['supervisor'] == after['supervisor'] and
                before['rect'] == after['rect'] and before['pid'] != after['pid'], after)
        require(s['stats']['attempts'] == 9 and s['stats']['success'] == 8 and
                s['history'][0]['hash'] == after['signed'], 'Browser activation')
        raw = (dev/'client/cache/current.qsu').read_bytes()
        require(hashlib.sha256(raw).hexdigest() == after['signed'], 'Digest')
        receipt = dict(before=before, after=after, state=s, manifest=public['indexSha256'],
                       bundle=base64.b64encode(raw).decode('ascii'), sha256=digest(artifact.read_bytes()))
        report.write_text(json.dumps(receipt, ensure_ascii=False, indent=2)+'\n', encoding='utf8')
        print('PASS browser publication', before['pid'], '->', after['pid'], after['rows'])
    finally:
        if p and p.poll() is None:
            (dev/'cancel').touch()
            p.wait(timeout=24)
        (dev/'client').rename(folder/'C/client')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--report', type=Path, required=True)
    parser.add_argument('--cli', type=Path, default=HERE.parent/'cli.cjs')
    run_cli = parser.parse_args()
    run(run_cli.folder.resolve(), run_cli.report, shutil.which('node'), run_cli.cli.resolve())
