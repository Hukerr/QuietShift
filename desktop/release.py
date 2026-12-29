"""Build, compare and install QuietShift Desktop without modifying the core release."""
import argparse
import hashlib
import json
import os
import re
import shutil
import ssl
import struct
import subprocess
import sys
import tarfile
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key

from staging import install_bundle

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DIST = ROOT / "dist"
sys.path.insert(0, str(ROOT / "tools"))
import verify as core  # noqa: E402

VERSION = json.loads((HERE / "sdk/package.json").read_bytes())["version"]
STEM = f"quietshift-desktop-{VERSION}"
NPM = STEM + ".tgz"
SOURCE = STEM + "-source.zip"
DEMO = "QuietShift-Notes-win-x64"
WINDOWS = STEM + "-win-x64.zip"
SUMS = f"SHA256SUMS-desktop-{VERSION}.txt"
NAMES = [NPM, SOURCE, WINDOWS]
BUNDLE = "desktop/bundle/"
SDK = "README.md index.cjs index.d.ts image.cjs peer.cjs package.json"
FILES = {
    "": ".gitignore README.md PROTOCOL.md DEMO.md VALIDATION.md release.py staging.py start.cmd demo.cjs notes.cjs build-hosts.cjs timer.cjs",
    "sdk/": SDK,
    "ui/": "index.html style.css view.js",
    "features/": "statistics.js",
    "tk/": "host.py",
    "hosts/electron/": "main.cjs preload.cjs",
    "hosts/tauri/": "src/main.rs build.rs Cargo.lock Cargo.toml tauri.conf.json icon.ico",
    "tests/": "desktop.test.cjs worker.cjs exit.cjs windows.cjs probe.py consumer.cjs consumer.ts",
}
require = core.require


def run(*args, cwd=ROOT, env=None):
    subprocess.run(args, cwd=cwd, check=True, timeout=120, env=env)


def sources():
    info = json.loads((HERE / "sdk/package.json").read_bytes())
    require(info["private"] is True and info["name"] == "quietshift-desktop" and
            re.fullmatch(r"\d+\.\d+\.\d+", VERSION), "Unexpected desktop package")
    require(info["peerDependencies"]["quietshift"] == "^" + core.VERSION, "Check peer range")
    files = core.sources()
    for folder, names in FILES.items():
        for name in names.split():
            key = "desktop/" + folder + name
            path = ROOT / key
            require(path.is_file() and path.resolve() == path, f"Unexpected source {key}")
            files[key] = path.read_bytes()
    for name, raw in files.items():
        if name.startswith("desktop/") and name.endswith(".md"):
            for link in re.findall(r"\]\(([^)\s]+)\)", raw.decode()):
                if link.startswith(("https://", "#")):
                    continue
                target = ((ROOT / name).parent / link.split("#")[0]).resolve().relative_to(ROOT)
                require(target.as_posix() in files, f"Bad link {name} -> {link}")
    return files


def zip_files(file, data):
    with ZipFile(file, "w") as z:
        for key in sorted(data):
            item = ZipInfo(key)
            item.create_system = 3
            item.external_attr = 0o100644 << 16
            z.writestr(item, data[key], compress_type=ZIP_DEFLATED, compresslevel=9)


def archive(data, prefix="QuietShift"):
    return {prefix + "/" + name: content for name, content in data.items()}


def demo_files(src):
    files = {name: data for name, data in src.items() if (
        name in ("desktop/demo.cjs", "desktop/notes.cjs") or
        name.startswith(("node/", "desktop/sdk/")) and name.endswith((".cjs", "package.json"))
        and name != "node/bin.cjs"
    )}
    files["start.cmd"] = src["desktop/start.cmd"]
    files["README.md"] = src["desktop/DEMO.md"]
    return files


def check_exe(raw):
    require(raw[:2] == b"MZ", "Expected a Windows executable")
    pe = struct.unpack_from("<I", raw, 60)[0]
    require(raw[pe:pe+6] == b"PE\0\0\x64\x86", "Expected x86-64 PE")


def verify(folder, src, lab=None):
    require((folder / SUMS).read_bytes() == core.checksums(folder, NAMES), "Desktop checksum mismatch")
    expected = {"package/" + key: src["desktop/sdk/" + key] for key in SDK.split()}
    with tarfile.open(folder / NPM, "r:gz") as t:
        require(sorted(t.getnames()) == sorted(expected), "Unexpected SDK files")
        for item in t:
            require(item.isfile() and t.extractfile(item).read() == expected[item.name], f"Stale {item.name}")
    core.verify_zip(folder / SOURCE, archive(src))
    demo = folder / DEMO
    data = demo_files(src)
    for name in ("notes-v1.exe", "notes-v2.qsu", "release.pem"):
        data[BUNDLE + name] = (demo / BUNDLE / name).read_bytes()
    actual = {p.relative_to(demo).as_posix() for p in demo.rglob("*") if not p.is_dir()}
    require(actual == set(data), "Unexpected demo files")
    for name, raw in data.items():
        p = demo / name
        require(p.resolve() == p and p.read_bytes() == raw, f"Demo mismatch {name}")
    core.verify_zip(folder / WINDOWS, archive(data, DEMO))
    pem = data[BUNDLE + "release.pem"]
    key = load_pem_public_key(pem)
    require(isinstance(key, Ed25519PublicKey) and pem.count(b"-----BEGIN ") == 1, "Bad demo key")
    signed = data[BUNDLE + "notes-v2.qsu"]
    require(len(signed) <= 16 * 1024 * 1024, "Oversized demo release")
    key.verify(signed[:64], signed[64:])
    header = b"quietshift/1\nquietshift.notes.tauri.win-x64\n2\n"
    require(signed[64:].startswith(header), "Wrong release identity")
    one, two = data[BUNDLE + "notes-v1.exe"], signed[64 + len(header):]
    check_exe(one)
    check_exe(two)
    require(one != two, "Expected two independent builds")
    if lab:
        for version, raw in enumerate((one, two), 1):
            require((lab / f"notes-v{version}.exe").read_bytes() == raw, "Stale demo build")
    print(f"PASS {STEM} | SDK {len(expected)} | sources {len(src)} | demo {len(data)} | "
          f"Ed25519 + x64 | v2 SHA256 {hashlib.sha256(two).hexdigest()}")


def build(src, lab):
    require(os.name == "nt", "Build the Windows experience on Windows")
    DIST.mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="desktop-pack-", dir=DIST) as temp:
        stage = Path(temp)
        run(shutil.which("npm"), "pack", "--ignore-scripts", "--offline", "--silent",
            "--pack-destination", stage, cwd=HERE / "sdk")
        zip_files(stage / SOURCE, archive(src))
        demo = stage / DEMO
        for name, raw in demo_files(src).items():
            path = demo / name
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_bytes(raw)
        assets = demo / BUNDLE
        assets.mkdir()
        shutil.copyfile(lab / "notes-v1.exe", assets / "notes-v1.exe")
        run("node", "-e", "require('./desktop/demo.cjs').sign(...process.argv.slice(1))",
            assets, lab / "notes-v2.exe")
        data = {p.relative_to(demo).as_posix(): p.read_bytes() for p in demo.rglob("*") if p.is_file()}
        zip_files(stage / WINDOWS, archive(data, DEMO))
        (stage / SUMS).write_bytes(core.checksums(stage, NAMES))
        verify(stage, src, lab)
        previous = DIST / DEMO
        if previous.exists():
            for p in [previous, *previous.rglob("*")]:
                require(p.resolve() == p, f"Refusing demo link {p}")
                require(p.is_dir() or p.relative_to(previous).as_posix() in data, f"Unexpected file {p}")
        install_bundle(demo, previous)
        for name in [*NAMES, SUMS]:
            (stage / name).replace(DIST / name)


def https_consumer(root):
    # Reuse the core test's ephemeral TLS certificate and loopback feed.
    sys.path.insert(0, str(ROOT / "tests"))
    try:
        from installed import Feed, certificate
    finally:
        sys.path.pop(0)
    cert, key = certificate(root)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(cert, key)
    env = {**os.environ, "NODE_EXTRA_CA_CERTS": str(cert), "NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1"}
    env.pop("NODE_TLS_REJECT_UNAUTHORIZED", None)
    Feed.seen.clear()
    Feed.sent.clear()
    with ThreadingHTTPServer(("127.0.0.1", 0), Feed) as server:
        server.feed = root
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            run("node", "consumer.cjs", f"https://127.0.0.1:{server.server_port}/node.qsu", cwd=root, env=env)
        finally:
            server.shutdown()
            thread.join()
    require(Feed.seen == ["/node.qsu"] * 2 and Feed.sent == [("/node.qsu", 200), ("/node.qsu", 304)],
            f"Unexpected desktop HTTPS traffic {Feed.sent}")
    print("PASS desktop HTTPS, verified signed reference, cold restart, 304")


def installed(types):
    with TemporaryDirectory(prefix="quietshift-npm-") as temp:
        root = Path(temp)
        (root / "package.json").write_text('{"private":true}', encoding="utf8")
        packages = [DIST / core.PACKAGES[0], DIST / NPM]
        if types:
            packages.extend(["typescript@5.9.3", "@types/node@20.19.39"])
        run(shutil.which("npm"), "install", "--prefix", root, "--offline", "--no-audit", "--no-fund",
            "--ignore-scripts", "--no-save", *packages, cwd=root)
        for name in ("worker.cjs", "consumer.cjs", "consumer.ts"):
            shutil.copyfile(HERE / "tests" / name, root / name)
        https_consumer(root)
        if types:
            run("node", "node_modules/typescript/bin/tsc", "--strict", "--noEmit", "--target", "es2022",
                "--module", "node16", "--types", "node", "--typeRoots", "node_modules/@types",
                "consumer.ts", cwd=root)
            print("PASS installed TypeScript declarations")


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("action", choices=["build", "verify", "test"])
    args.add_argument("--lab", type=Path, help="also compare both demo payloads against compiled binaries")
    args.add_argument("--types", action="store_true", help="include installed TypeScript test")
    args.add_argument("--gui", action="store_true", help="launch the extracted Windows demo")
    opt = args.parse_args()
    src = sources()
    lab = opt.lab.resolve() if opt.lab else None
    if opt.action == "build":
        lab = lab or HERE / "build"
        build(src, lab)
    verify(DIST, src, lab)
    if opt.action == "test":
        run("node", "--test", "desktop/tests/desktop.test.cjs")
        installed(opt.types)
        if opt.gui:
            require(os.name == "nt", "Requires a Windows desktop")
            run("node", "desktop/timer.cjs", "--self-test")
            with TemporaryDirectory(prefix="QuietShift 演示 ") as target:
                with ZipFile(DIST / WINDOWS) as z:
                    z.extractall(target)
                run("cmd.exe", "/d", "/c", "start.cmd", "--self-test", cwd=Path(target) / DEMO)


if __name__ == "__main__":
    main()
