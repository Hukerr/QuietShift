"""Exercise both public CLIs with identical files and compare the independent results."""
import hashlib
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from cryptography.hazmat.primitives.serialization import load_pem_private_key

ROOT = Path(__file__).resolve().parents[1]
COMPONENT = "checkout.v1"
MAX = 9007199254740991
LIMIT = 16 * 1024 * 1024


class Protocol(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory(prefix="qs-protocol-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.cmds = (["node", ROOT/"node"/"bin.cjs"], [sys.executable, "-B", "-m", "quietshift"])
        self.secret, self.pub = self.root/"sk", self.root/"pk"
        self.src, self.out = self.root/"payload", self.root/"latest.qsu"
        self.cli(self.cmds[0], "keygen", self.secret, self.pub)

    def cli(self, cmd, *args, ok=True):
        result = subprocess.run([*cmd, *args], cwd=self.root, timeout=25, capture_output=True,
                                env={**os.environ, "PYTHONPATH": str(ROOT/"python"), "PYTHONUTF8": "1"})
        self.assertEqual(result.returncode == 0, ok, (cmd, args, result.stderr[:500]))
        if not ok:
            self.assertTrue(result.stderr)
            self.assertNotIn(b"Traceback", result.stderr)
        return result.stdout

    def test_signed_binary_and_exact_boundary(self):
        header = f"quietshift/1\n{COMPONENT}\n{MAX}\n".encode()
        for data in (b"", b"\xff\x00\n\r\n", bytes(LIMIT - 64 - len(header))):
            self.src.write_bytes(data)
            outputs = []
            for cmd in self.cmds:
                self.cli(cmd, "sign", self.secret, COMPONENT, str(MAX), self.src, self.out)
                raw = self.out.read_bytes()
                self.assertEqual(raw[64:], header + data)
                outputs.append(raw)
            self.assertEqual(*outputs)
            for cmd in self.cmds:
                info = json.loads(self.cli(cmd, "verify", self.pub, COMPONENT, self.out))
                self.assertEqual(info, dict(version=MAX, component=COMPONENT, payloadBytes=len(data),
                                            bundleSha256=hashlib.sha256(raw).hexdigest()))
        self.src.write_bytes(data + b"x")
        for cmd in self.cmds:
            self.cli(cmd, "sign", self.secret, COMPONENT, str(MAX), self.src, self.out, ok=False)
            self.assertEqual(self.out.read_bytes(), raw)

    def test_reject_even_correctly_signed_noncanonical_headers(self):
        key = load_pem_private_key(self.secret.read_bytes(), password=None)
        for number in (b"", b"0", b"01", b"1\r", b"+1", b"\xb1", b"9007199254740992"):
            message = b"quietshift/1\ncheckout.v1\n" + number + b"\n{}"
            self.out.write_bytes(key.sign(message) + message)
            for cmd in self.cmds:
                self.cli(cmd, "verify", self.pub, COMPONENT, self.out, ok=False)

    def test_verify_large_bundles_without_copying_payloads(self):
        # Simulate current, next and trial records simultaneously. Measure
        # only incremental managed allocations, never process RSS.
        key = load_pem_private_key(self.secret.read_bytes(), password=None)
        for version in (1, 2, 3):
            msg = f"quietshift/1\n{COMPONENT}\n{version}\n".encode() + bytes(15 * 1024 * 1024)
            (self.root/str(version)).write_bytes(key.sign(msg) + msg)
        del msg
        python = """
import tracemalloc
from pathlib import Path
from quietshift._wire import decode, public_keys
keys = public_keys(Path("pk").read_bytes())
raw = [Path(str(i)).read_bytes() for i in (1, 2, 3)]
tracemalloc.start()
bundles = [decode(r, "checkout.v1", keys) for r in raw]
used, peak = tracemalloc.get_traced_memory()
tracemalloc.stop()
if [b.version for b in bundles] != [1, 2, 3] or used >= 1024 * 1024:
    raise RuntimeError(f"Unexpected retained bytes {used}, peak {peak}")
if len(bundles[0].body) != 15 * 1024 * 1024:
    raise RuntimeError("Lost payload")
"""
        node = """
const { strict: assert } = require('node:assert');
const { readFileSync } = require('node:fs');
const { decode, publicKeys } = require(process.argv[1]);
const keys = publicKeys(readFileSync('pk'));
const raw = ['1', '2', '3'].map(n => readFileSync(n));
global.gc();
const start = process.memoryUsage().arrayBuffers;
const bundles = raw.map(r => decode(r, 'checkout.v1', keys));
global.gc();
const delta = process.memoryUsage().arrayBuffers - start;
assert.deepEqual(bundles.map(b => b.version), [1, 2, 3]);
assert.ok(delta < 1024 * 1024, 'unexpected retained bytes ' + delta);
assert.equal(bundles[0].body.length, 15 * 1024 * 1024);
"""
        self.cli([sys.executable, "-B", "-c", python])
        self.cli(["node", "--expose-gc", "-e", node, ROOT/"node"/"wire.cjs"])

    def test_never_overwrite_inputs_and_fail_on_wrong_component(self):
        self.src.write_bytes(b"1")
        secret, pub = self.secret.read_bytes(), self.pub.read_bytes()
        alias = self.root/"alias"
        alias.hardlink_to(self.secret)
        for cmd in self.cmds:
            self.cli(cmd, "keygen", "unused", self.pub, ok=False)
            self.assertFalse((self.root/"unused").exists())
            for output in (self.src, self.secret, alias):
                self.cli(cmd, "sign", self.secret, COMPONENT, "1", self.src, output, ok=False)
            self.assertEqual(self.src.read_bytes(), b"1")
            self.assertEqual(self.secret.read_bytes(), secret)
            self.assertEqual(self.pub.read_bytes(), pub)
            self.cli(cmd, "sign", self.secret, COMPONENT, "01", self.src, self.out, ok=False)
            self.cli(cmd, "sign", self.secret, COMPONENT, "1", self.src, self.out)
            self.cli(cmd, "verify", self.pub, "another", self.out, ok=False)
            self.out.write_bytes(self.out.read_bytes()[:-1])
            self.cli(cmd, "verify", self.pub, COMPONENT, self.out, ok=False)


if __name__ == "__main__":
    unittest.main()
