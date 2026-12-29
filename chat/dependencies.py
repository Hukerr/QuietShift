"""Fetch pinned, publicly available runtime files into an explicit build cache."""
import argparse
import base64
import hashlib
import json
import shutil
import sys
import urllib.request
import zipfile
from pathlib import Path

NODE = "https://nodejs.org/dist/v24.22.3/win-x64/node.exe"
LLAMA = "https://github.com/ggml-org/llama.cpp/releases/download/b13710/llama-b13710-bin-win-cpu-x64.zip"
QWEN = "https://www.modelscope.cn/models/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/master/"
HUB = "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/"
MODEL = "qwen2.5-0.5b-instruct-q4_k_m.gguf"
INPUTS = {
    "node.exe": ("86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6", [NODE]),
    "node-LICENSE": ("5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace",
                     ["https://raw.githubusercontent.com/nodejs/node/v24.22.3/LICENSE"]),
    "llama.zip": ("bcb60afc6f5d6ef4bb534fc150429d91862a2d1596aa6a7994a03464664593b8", [LLAMA]),
    "llama-LICENSE": ("94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d",
                      ["https://raw.githubusercontent.com/ggml-org/llama.cpp/b13710/LICENSE",
                       "https://api.github.com/repos/ggml-org/llama.cpp/contents/LICENSE?ref=b13710"]),
    "qwen.gguf": ("74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db",
                  [QWEN + MODEL, HUB + MODEL]),
    "Qwen-LICENSE": ("832dd9e00a68dd83b3c3fb9f5588dad7dcf337a0db50f7d9483f310cd292e92e",
                     [QWEN + "LICENSE", HUB + "LICENSE"]),
}


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def fetch(directory):
    directory.mkdir(exist_ok=True, parents=True)
    for name, (expected, urls) in INPUTS.items():
        dest = directory / name
        if dest.is_file() and digest(dest) == expected:
            continue
        if name == "node.exe" and (system := shutil.which("node")) and digest(Path(system)) == expected:
            shutil.copyfile(system, dest)
            continue
        temp = dest.with_suffix(".download")
        for url in urls:
            try:
                with urllib.request.urlopen(url, timeout=90) as src, temp.open("wb") as fp:
                    if url.startswith("https://api.github.com/"):
                        fp.write(base64.b64decode(json.load(src)["content"]))
                    else:
                        shutil.copyfileobj(src, fp, 1024 * 1024)
                if digest(temp) != expected:
                    raise ValueError("SHA-256 mismatch")
                temp.replace(dest)
                break
            except (OSError, ValueError) as exc:
                print(name, exc, file=sys.stderr)
            finally:
                temp.unlink(missing_ok=True)
        else:
            raise RuntimeError(f"Could not fetch verified {name}")
    verify(directory)


def verify(directory):
    for name, (expected, _) in INPUTS.items():
        if digest(directory / name) != expected:
            raise ValueError(f"Runtime input mismatch: {name}")


def engine_files(directory):
    with zipfile.ZipFile(directory / "llama.zip") as archive:
        for name in archive.namelist():
            if name in {"llama-server.exe", "LICENSE-LLVM-OpenMP", "libomp.dll", "mtmd.dll",
                        "llama.dll", "llama-common.dll", "llama-server-impl.dll"} or (
                    name.startswith("ggml") and name.endswith(".dll")):
                yield name, archive.read(name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    fetch(args.directory)
    print("Verified runtime", args.directory)
