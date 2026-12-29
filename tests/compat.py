"""Optional migration test. Requires the original local 0.1.0 source archive."""
import hashlib
import os
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = ROOT / "dist" / "quietshift-0.1.0-source.zip"
DIGEST = "9dc7a8e414061c5580473b0034bbd5b788b8b696333aabfba6513202c12e7de5"
NODE = """
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const { openUpdater } = require(process.argv[1]);
(async () => {
  const u = await openUpdater({ id:'compat.v1', publicKey:readFileSync('pub', 'utf8'), fallback:0,
    source:'latest.qsu', cacheDir:'shared', intervalMs:0 });
  try {
    assert.equal(u.version, Number(process.argv[2]));
    assert.equal(await u.check(), process.argv[3]);
    assert.deepEqual(await u.run((v,n) => [v,n]), [Number(process.argv[4]), Number(process.argv[4])]);
  } finally { await u.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
"""
PYTHON = """
import sys
from pathlib import Path
from quietshift import Updater
with Updater(id='compat.v1', source='latest.qsu', cache_dir='shared', public_key=Path('pub').read_bytes(),
             fallback=0, mode=sys.argv[1], interval=0) as u:
    assert u.version == int(sys.argv[2])
    assert u.check() == sys.argv[3]
    with u.use() as pair:
        assert pair == (int(sys.argv[4]), int(sys.argv[4]))
"""


def migrate(folder):
    if hashlib.sha256(ARCHIVE.read_bytes()).hexdigest() != DIGEST:
        raise RuntimeError("Expected the preserved QuietShift 0.1.0 source archive")
    with ZipFile(ARCHIVE) as archive:
        archive.extractall(folder)
    old = folder / "QuietShift"

    def run(code, *cmd):
        env = {**os.environ, "PYTHONPATH": str(code/"python"), "PYTHONUTF8": "1"}
        env.pop("PYTHONOPTIMIZE", None)
        subprocess.run(cmd, cwd=folder, env=env, timeout=15, check=True)

    def sign(code, version, language):
        (folder/"input").write_text(str(version))
        cli = ["node", code/"node"/"bin.cjs"] if language == "node" else [sys.executable, "-B", "-m", "quietshift"]
        run(code, *cli, "sign", "secret", "compat.v1", str(version), "input", "latest.qsu")

    run(old, "node", old/"node"/"bin.cjs", "keygen", "secret", "pub")
    sign(old, 1, "node")
    run(old, sys.executable, "-B", "-c", PYTHON, "live", "0", "activated", "1")
    sign(old, 2, "python")
    run(old, sys.executable, "-B", "-c", PYTHON, "next-start", "1", "staged", "1")
    run(ROOT, "node", "-e", NODE, ROOT/"node", "2", "unchanged", "2")
    sign(ROOT, 3, "node")
    run(old, sys.executable, "-B", "-c", PYTHON, "live", "2", "activated", "3")
    sign(ROOT, 4, "python")
    run(old, "node", "-e", NODE, old/"node", "3", "activated", "4")
    sign(old, 5, "node")
    run(ROOT, sys.executable, "-B", "-c", PYTHON, "live", "4", "activated", "5")
    print("PASS original 0.1.0 and current SDK exchange signed releases, current.qsu and next.qsu")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="qs-migration-") as tmp:
        migrate(Path(tmp))
