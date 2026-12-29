"""Build and validate a private, local release. No network or global installs."""
import os
import shutil
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from verify import ARCHIVES, DIST, PACKAGES, SUMS, VERSION_SUMS, checksums, sources, verify


def write_zip(target, items):
    with ZipFile(target, "w") as z:
        for name, data in sorted(items.items()):
            item = ZipInfo("QuietShift/" + name, (2000, 1, 1, 0, 0, 0))
            item.create_system = 3
            item.external_attr = (0o100755 if name == "node/bin.cjs" else 0o100644) << 16
            z.writestr(item, data, compress_type=ZIP_DEFLATED, compresslevel=9)


def build():
    npm = shutil.which("npm.cmd") or shutil.which("npm")
    if not npm:
        raise SystemExit("Node.js and npm required")
    src = sources()
    DIST.mkdir(exist_ok=True)
    env = {**os.environ, "SOURCE_DATE_EPOCH": "946684800", "PYTHONUTF8": "1"}
    with TemporaryDirectory(prefix=".build-", dir=DIST) as staging:
        out = Path(staging)
        work = out / "work"
        for name, raw in src.items():
            path = work / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(raw)
            path.chmod(0o755 if name == "node/bin.cjs" else 0o644)
        subprocess.run([npm, "pack", "--ignore-scripts", "--offline", "--pack-destination", str(out)],
                       cwd=work/"node", env=env, check=True, timeout=90)
        subprocess.run([sys.executable, "-m", "pip", "wheel", "--no-deps", "--no-index", "--no-cache-dir",
                        "--disable-pip-version-check", "--no-build-isolation", "--wheel-dir", str(out), "."],
                       cwd=work/"python", env=env, check=True, timeout=90)
        write_zip(out/ARCHIVES[0], src)
        bundled = {"dist/" + name: (out/name).read_bytes() for name in PACKAGES}
        bundled["dist/" + SUMS] = checksums(out, PACKAGES)
        write_zip(out/ARCHIVES[1], {**src, **bundled})
        sums = checksums(out, PACKAGES + ARCHIVES)
        (out/SUMS).write_bytes(sums)
        (out/VERSION_SUMS).write_bytes(sums)
        # Publish to the local dist directory only after inspecting every staged artifact.
        verify(out)
        for name in PACKAGES + ARCHIVES + [VERSION_SUMS, SUMS]:
            os.replace(out/name, DIST/name)
    print(sums.decode("ascii"), end="")


if __name__ == "__main__":
    build()
