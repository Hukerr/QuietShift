"""Run the release checks in order from any working directory."""
import argparse
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PY = [sys.executable, "-X", "utf8", "-B"]


def run(*args):
    print("+", *args, flush=True)
    subprocess.run(args, cwd=ROOT, check=True, timeout=240)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--types", action="store_true", help="also check installed types with cached TypeScript 5.9.3")
    parser.add_argument("--wasm", action="store_true", help="also exercise Python WASM using installed wasmtime")
    parser.add_argument("--compat", action="store_true", help="also check the original local 0.1.0 migration")
    opts = parser.parse_args()
    run("node", "--test", "tests/node.test.cjs")
    run(*PY, "-m", "unittest", "discover", "-s", "tests", "-v")
    run("node", "examples/demo.mjs")
    run("node", "examples/stream.mjs")
    if opts.wasm:
        run(*PY, "examples/demo.py", "--both")
    if opts.compat:
        run(*PY, "tests/compat.py")
    run(*PY, "tools/build.py")
    run(*PY, "tools/verify.py")
    run(*PY, "tests/installed.py", *(["--types"] if opts.types else []))
    print("PASS QuietShift release checks")


if __name__ == "__main__":
    main()
