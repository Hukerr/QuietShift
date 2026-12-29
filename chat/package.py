"""Assemble, archive and independently verify QuietShift Chat for Windows x64."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import sys
import zipfile
from pathlib import Path

import dependencies as deps

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "desktop"))
from staging import install_bundle  # noqa: E402

DIST = ROOT / "dist"
FOLDER = "QuietShift-Chat-win-x64"
APP = DIST / FOLDER
VERSION = "0.2.0"
STEM = f"quietshift-chat-{VERSION}"
SUMS = DIST / f"SHA256SUMS-chat-{VERSION}.txt"
PROGRAM = ["main", "model", "guard", "service", "store", "workspace", "releases", "publish", "verify"]
SHARED = [
    "node/index.cjs", "node/wire.cjs", "node/owner.cjs", "desktop/sdk/index.cjs",
    "desktop/sdk/image.cjs", "desktop/sdk/peer.cjs",
]
BUILD = ["chat.exe", "chat.pem", "v2.qsu", "v3.qsu", "v4.qsu"]
LAUNCHERS = ["澄言.exe", "体验自动升级.exe"]


def check(ok, name):
    if not ok:
        raise ValueError(str(name))


def files(root):
    return {p.relative_to(root).as_posix(): p for p in root.rglob("*") if p.is_file()}


def sources():
    names = SHARED + [
        "desktop/staging.py", "desktop/tests/probe.py", "desktop/tests/worker.cjs", "desktop/PROTOCOL.md",
        "desktop/sdk/README.md", "desktop/sdk/index.d.ts", "node/index.d.ts",
        "PROTOCOL.md", "node/README.md", "python/README.md",
    ]
    result = {name: ROOT / name for name in names}
    for name, p in files(HERE).items():
        if name.startswith(("host/gen/", "host/target/", "build/", "ai/", "__pycache__/")):
            continue
        if p.suffix in {".rs", ".cjs", ".md", ".js", ".html", ".css", ".json", ".py", ".toml",
                        ".ico", ".lock", ".LICENSE", ".sse", ".png"}:
            result["chat/" + name] = p
    return result


def notices():
    manifest = HERE / "host" / "Cargo.toml"
    data = subprocess.check_output([
        "cargo", "metadata", "--offline", "--locked", "--format-version", "1",
        "--filter-platform", "x86_64-pc-windows-msvc", "--manifest-path", str(manifest),
    ])
    output = []
    for pkg in json.loads(data)["packages"]:
        if not pkg["source"]:
            continue
        output.append(f"\n{pkg['name']} {pkg['version']}   {pkg['license']}   {pkg.get('repository') or ''}\n")
        for p in sorted(Path(pkg["manifest_path"]).parent.iterdir()):
            if p.is_file() and p.name.upper().startswith(("LICENSE", "NOTICE", "COPYING", "LICENCE")):
                output.append(p.read_text(encoding="utf-8", errors="replace") + "\n")
    return "".join(output).encode()


def inputs(cache, hosts):
    result = {name: ROOT / name for name in SHARED}
    result.update({"chat/" + name + ".cjs": HERE / (name + ".cjs") for name in PROGRAM})
    result.update({"chat/build/" + name: hosts / name for name in BUILD})
    result["runtime/node.exe"] = cache / "node.exe"
    result["chat/ai/qwen.gguf"] = cache / "qwen.gguf"
    for name in ("node-LICENSE", "llama-LICENSE", "Qwen-LICENSE"):
        result["licenses/" + name + ".txt"] = cache / name
    result["licenses/markdown-it.LICENSE"] = HERE / "ui/vendor/markdown-it.LICENSE"
    result["使用说明.md"] = HERE / "START.md"
    result["升级实测回放.html"] = HERE / "evidence.html"
    result["第三方组件.md"] = HERE / "THIRD_PARTY.md"
    return result


def manifest(root):
    return "".join(f"{deps.digest(p)}  {name}\n" for name, p in sorted(files(root).items()) if name != "SHA256SUMS.txt")


def install(root):
    if APP.exists():
        check(APP.resolve() == APP and all(p.resolve() == p for p in APP.rglob("*")), "Linked application path")
        check((APP / "SHA256SUMS.txt").read_text(encoding="utf8") == manifest(APP),
              "Existing application has local changes; preserve it before restaging")
    install_bundle(root, APP)


def stage(cache, hosts):
    deps.verify(cache)
    DIST.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=DIST, prefix="chat-stage-") as staging:
        root = Path(staging) / FOLDER
        for name, src in inputs(cache, hosts).items():
            dest = root / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, dest)
        (root / "licenses/rust.txt").write_bytes(notices())
        for name, data in deps.engine_files(cache):
            dest = root / "chat/ai/llama" / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
        for i, name in enumerate(LAUNCHERS):
            subprocess.run([
                "rustc", "--edition", "2021", "-C", "opt-level=s", "-C", "strip=symbols",
                *(["--cfg", "showcase"] if i else []), str(HERE / "launcher.rs"), "-o", str(Path(staging) / name),
            ], check=True)
            (Path(staging) / name).rename(root / name)
        (root / "SHA256SUMS.txt").write_bytes(manifest(root).encode())
        verify_app(root, cache, hosts)
        install(root)
    print("Staged", APP)


def verify_app(root, cache, hosts):
    expected = inputs(cache, hosts)
    for name, p in expected.items():
        check(deps.digest(root / name) == deps.digest(p), name)
    names = set(expected) | set(LAUNCHERS) | {"licenses/rust.txt", "SHA256SUMS.txt"}
    for name, data in deps.engine_files(cache):
        path = "chat/ai/llama/" + name
        names.add(path)
        check((root / path).read_bytes() == data, name)
    check(set(files(root)) == names, f"unexpected or missing package files {set(files(root)) ^ names}")
    check((root / "SHA256SUMS.txt").read_text(encoding="utf8") == manifest(root), "file integrity")
    check((root / "licenses/rust.txt").stat().st_size > 100000, "Rust notices")
    for name in LAUNCHERS:
        check((root / name).read_bytes()[:2] == b"MZ", name)
    subprocess.run([str(root / "runtime/node.exe"), str(root / "chat/verify.cjs")], check=True)


def archives():
    return [
        (DIST / (STEM + "-source.zip"), sources(), "QuietShift"),
        (DIST / (STEM + "-win-x64.zip"), files(APP), FOLDER),
    ]


def sums():
    return "".join(f"{deps.digest(p)}  {p.name}\n" for p, _, _ in archives())


def archive():
    for dest, tree, prefix in archives():
        tmp = dest.with_suffix(".tmp")
        with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=4) as z:
            for name, p in sorted(tree.items()):
                mode = zipfile.ZIP_STORED if p.suffix == ".gguf" else zipfile.ZIP_DEFLATED
                z.write(p, prefix + "/" + name, compress_type=mode)
        os.replace(tmp, dest)
        print("Built", dest.name, dest.stat().st_size)
    SUMS.write_bytes(sums().encode())


def verify():
    for dest, tree, prefix in archives():
        with zipfile.ZipFile(dest) as z:
            expected = {prefix + "/" + name: p for name, p in tree.items()}
            check(sorted(z.namelist()) == sorted(expected), dest)
            for name, p in expected.items():
                with z.open(name) as stream:
                    check(hashlib.file_digest(stream, "sha256").hexdigest() == deps.digest(p), name)
            print("Verified", dest.name, len(expected), "files")
    check(SUMS.read_text() == sums(), "archive checksums")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["stage", "archive", "verify"])
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--hosts", type=Path, default=HERE / "build")
    opts = parser.parse_args()
    if opts.action == "stage":
        stage(opts.cache.resolve(), opts.hosts.resolve())
    else:
        deps.verify(opts.cache)
        verify_app(APP, opts.cache, opts.hosts)
        if opts.action == "archive":
            archive()
        verify()
