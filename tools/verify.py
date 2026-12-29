"""Check local packages against the actual release sources. Works inside the full ZIP with --packages."""
import hashlib
import json
import re
import sys
import tarfile
from email.parser import BytesParser
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
PACKAGE = json.loads((ROOT/"node/package.json").read_text(encoding="utf-8"))
VERSION = PACKAGE["version"]
if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", VERSION):
    raise ValueError("Expected a numeric SDK version")
STEM = f"quietshift-{VERSION}"
PACKAGES = [STEM + ".tgz", STEM + "-py3-none-any.whl"]
ARCHIVES = [STEM + "-source.zip", STEM + ".zip"]
SUMS = "SHA256SUMS.txt"
VERSION_SUMS = f"SHA256SUMS-{VERSION}.txt"

# Explicit list so local experiments, credentials, caches and handoff notes stay private.
FILES = {
    "": ".gitignore README.md PROTOCOL.md CHANGELOG.md",
    "node/": "package.json README.md bin.cjs index.cjs index.d.ts owner.cjs wire.cjs",
    "python/": "pyproject.toml README.md",
    "python/quietshift/": "__init__.py __main__.py _wire.py _owner.py",
    "examples/": "demo.mjs demo.py price.wasm price.wat stream.mjs stream-host.mjs stream-scenario.mjs",
    "tests/": ("compat.py consumer.mjs consumer.py consumer.ts guides.py installed.py node.test.cjs recovery-worker.cjs "
               "revalidate.mjs revalidate.py test_protocol.py test_python.py test_recovery.py"),
    "tools/": "build.py check.py verify.py",
}


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def sources():
    # The monorepo's home page and ignore policy changed after the component SDK shipped.
    # Keep only its original repository metadata and standalone verifier in the historical ZIP.
    frozen = ROOT / "tools/frozen" / VERSION
    metadata = {
        ".gitignore": "f2d035199ed31e6ec339b7b3635840d9aca451da61c6a002649b6064c2fc3a8b",
        "README.md": "8adb9ad10908f3ea7ebf3966b0539a394ab7e7bc3738811f82d6e43c67db700d",
        "tools/verify.py": "2608d96c83199c45cd9a1931fa64f9e2522f7f623966c830c5795ce3db3e6490",
    } if VERSION == "0.2.0" else {}
    result = {}
    for folder, names in FILES.items():
        for name in names.split():
            key = folder + name
            path = frozen/(key+".txt") if key in metadata else ROOT/key
            require(path.is_file() and not path.is_symlink() and path.resolve() == path, f"Invalid source: {key}")
            result[key] = path.read_bytes()
            if key in metadata:
                require(hashlib.sha256(result[key]).hexdigest() == metadata[key], f"Changed release metadata: {key}")
    require(PACKAGE["private"] is True and PACKAGE["name"] == "quietshift", "Unexpected npm package")
    pyproject = result["python/pyproject.toml"].decode()
    version = re.search(r'^version\s*=\s*"([^"]+)"', pyproject, re.MULTILINE)
    require(version and version[1] == VERSION, "Node and Python versions differ")
    for key in ("README.md", "node/README.md", "python/README.md"):
        require(VERSION in result[key].decode().splitlines()[0], f"Check version: {key}")
    for name, raw in result.items():
        if name.endswith(".md"):
            for target in re.findall(r"\]\(([^)\s]+)\)", raw.decode()):
                if target.startswith(("https://", "#")):
                    continue
                dest = (ROOT/name).parent / target.split("#")[0]
                require(dest.resolve().relative_to(ROOT).as_posix() in result, f"Broken link: {name} -> {target}")
    return result


def checksums(folder, names):
    return "".join(f"{hashlib.sha256((folder/name).read_bytes()).hexdigest()}  {name}\n"
                   for name in names).encode("ascii")


def verify_zip(archive, expected):
    with ZipFile(archive) as z:
        require(sorted(z.namelist()) == sorted(expected), f"File list mismatch: {archive}")
        for name, data in expected.items():
            require(z.read(name) == data, f"Stale archive member: {name}")


def verify(folder=DIST, packages_only=False):
    src = sources()
    npm = {"package/" + k[5:]: v for k, v in src.items() if k.startswith("node/")}
    with tarfile.open(folder/PACKAGES[0], "r:gz") as t:
        require(sorted(t.getnames()) == sorted(npm), "Unexpected npm files")
        for item in t:
            require(item.isfile() and t.extractfile(item).read() == npm[item.name], f"Mismatch: {item.name}")
        require(t.getmember("package/bin.cjs").mode & 0o111, "CLI is not executable")
    modules = {k[7:]: v for k, v in src.items() if k.startswith("python/quietshift/")}
    info = STEM + ".dist-info/"
    with ZipFile(folder/PACKAGES[1]) as z:
        expected = set(modules) | {info + item for item in ("METADATA", "WHEEL", "RECORD", "top_level.txt")}
        require(sorted(z.namelist()) == sorted(expected), "Unexpected wheel files")
        require(z.testzip() is None, "Broken wheel")
        for name, content in modules.items():
            require(z.read(name) == content, f"Stale Python module: {name}")
        raw_metadata = z.read(info+"METADATA")
        meta = BytesParser().parsebytes(raw_metadata)
        require(meta["Version"] == VERSION and meta["Name"] == "quietshift", "Invalid wheel version")
        require("Private :: Do Not Upload" in meta.get_all("Classifier", []), "Unexpected public wheel")
        require(meta["Requires-Python"] == ">=3.10" and meta["Requires-Dist"].replace(" ", "") == "cryptography>=42",
                "Incorrect Python dependency bounds")
        require(src["python/README.md"].decode().replace("\r\n", "\n").strip() in
                raw_metadata.decode().replace("\r\n", "\n"), "Stale Python README")
    package_sums = checksums(folder, PACKAGES)
    manifest = (folder/SUMS).read_bytes()
    if packages_only:
        require(manifest.splitlines()[:2] == package_sums.splitlines(), "Package checksums differ")
    else:
        expected = {"QuietShift/" + name: data for name, data in src.items()}
        verify_zip(folder/ARCHIVES[0], expected)
        expected.update({"QuietShift/dist/" + name: (folder/name).read_bytes() for name in PACKAGES})
        expected["QuietShift/dist/" + SUMS] = package_sums
        verify_zip(folder/ARCHIVES[1], expected)
        require(manifest == checksums(folder, PACKAGES + ARCHIVES), "Release checksum mismatch")
        require((folder/VERSION_SUMS).read_bytes() == manifest, "Versioned checksums differ")
    print(f"PASS {VERSION}: {len(src)} sources, npm + wheel, checksums" +
          ("" if packages_only else ", source ZIP and full ZIP"))


if __name__ == "__main__":
    verify(packages_only="--packages" in sys.argv)
