"""Install both built packages into a disposable consumer. Exercise real TLS on loopback."""
import datetime
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import sys
import threading
import time
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from tempfile import TemporaryDirectory

from guides import exercise

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
VERSION = json.loads((ROOT/"node"/"package.json").read_text(encoding="utf-8"))["version"]
CASES = ["/redirect", "/too-large", "/unbounded", "/short", "/encoding", "/unsolicited", "/slow", "/error",
         "/partial", "/range", "/lengths", "/ambiguous"]
NPM = shutil.which("npm.cmd") or shutil.which("npm")
PY = sys.executable


def certificate(dir):
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(x509.oid.NameOID.COMMON_NAME, "localhost")])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(subject).issuer_name(subject)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(minutes=5))
            .not_valid_after(now + datetime.timedelta(hours=1))
            .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]), critical=False)
            .sign(key, hashes.SHA256()))
    public, secret = dir / "loopback.pem", dir / "tls-key.pem"
    public.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    secret.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                         serialization.NoEncryption()))
    return public, secret


class Feed(BaseHTTPRequestHandler):
    sent = []
    seen = []

    def log_message(self, *args):
        pass

    def do_GET(self):
        self.seen.append(self.path)
        feed = self.server.feed
        if self.path in ("/python.qsu", "/node.qsu") or self.path.startswith("/resume?"):
            data = (feed / ("next.qsu" if self.path.startswith("/resume?") else self.path[1:])).read_bytes()
            tag = '"' + hashlib.sha256(data).hexdigest() + '"'
            cached = self.headers.get("If-None-Match") == tag
            status = 304 if cached else 200
            self.sent.append((self.path, status))
            self.send_response(status)
            self.send_header("ETag", tag)
            if not cached:
                self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            if not cached:
                self.wfile.write(data)
            return

        data = (feed / "next.qsu").read_bytes()
        self.send_response({"/redirect": 302, "/unsolicited": 304, "/error": 503, "/partial": 206}.get(self.path, 200))
        if self.path == "/redirect":
            self.send_header("Location", "/forbidden")
        elif self.path == "/too-large":
            self.send_header("Content-Length", str(16 * 1024 * 1024 + 1))
        elif self.path == "/short":
            # Body is a perfectly valid signed release. The HTTP framing is wrong.
            self.send_header("Content-Length", str(len(data) + 1))
        elif self.path == "/encoding":
            self.send_header("Content-Encoding", "unsupported")
        elif self.path in ("/partial", "/range"):
            self.send_header("Content-Range", f"bytes 0-{len(data)-1}/{len(data)+1}")
        elif self.path == "/lengths":
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Content-Length", str(len(data)))
        elif self.path in ("/ambiguous", "/chunked"):
            if self.path == "/ambiguous":
                self.send_header("Content-Length", str(len(data)))
            self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        if self.path in ("/redirect", "/unsolicited", "/too-large"):
            return
        if self.path in ("/chunked", "/ambiguous"):
            try:
                for b in data:
                    self.wfile.write(b"1\r\n" + bytes([b]) + b"\r\n")
                self.wfile.write(b"0\r\n\r\n")
            except OSError:
                if self.path != "/ambiguous":
                    raise
            return
        if self.path == "/unbounded":
            try:
                for _ in range(257):
                    self.wfile.write(bytes(65536))
            except OSError:
                pass  # Either client may stop reading at the size limit.
            return
        if self.path == "/slow":
            self.wfile.write(data[:1])
            time.sleep(1.2)
            try:
                self.wfile.write(data[1:])
            except OSError:
                pass
            return
        self.wfile.write(data)


def smoke(root):
    feed = root / "public"
    feed.mkdir()
    env = {**os.environ, "PYTHONPATH": str(root/"deps"), "NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1",
           "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1", "CASES": json.dumps(CASES)}
    env.pop("PYTHONOPTIMIZE", None)
    env.pop("NODE_TLS_REJECT_UNAUTHORIZED", None)

    def run(*args):
        subprocess.run(args, cwd=root, env=env, timeout=60, check=True)

    for name in ("consumer.mjs", "consumer.py", "test_recovery.py", "recovery-worker.cjs",
                 "revalidate.mjs", "revalidate.py"):
        shutil.copyfile(ROOT / "tests" / name, root / name)
    for name in ("stream-host.mjs", "stream-scenario.mjs"):
        shutil.copyfile(ROOT / "examples" / name, root / name)
    (root/"package.json").write_text('{"private":true,"name":"isolated-consumer"}')
    run(NPM, "install", "--prefix", str(root), "--offline", "--no-audit", "--no-fund",
        "--ignore-scripts", "--no-save", str(DIST/f"quietshift-{VERSION}.tgz"))
    run(PY, "-m", "pip", "install", "--no-index", "--no-deps", "--target", str(root/"deps"),
        "--disable-pip-version-check", str(DIST/f"quietshift-{VERSION}-py3-none-any.whl"))
    if "--types" in sys.argv:
        shutil.copyfile(ROOT/"tests"/"consumer.ts", root/"consumer.ts")
        # This extra check needs a cached compiler. It must not fetch packages or modify the project.
        run(NPM, "install", "--prefix", str(root), "--offline", "--no-audit", "--no-fund",
            "--ignore-scripts", "--no-save", str(DIST/f"quietshift-{VERSION}.tgz"), "typescript@5.9.3")
        run("node", "node_modules/typescript/bin/tsc", "--strict", "--noEmit", "--target", "es2022",
            "--module", "nodenext", "--lib", "es2022", "consumer.ts")
        print("PASS installed TypeScript declarations")
    exercise(root, env)
    (root/"sample.json").write_text('100')
    run(PY, "-m", "quietshift", "keygen", "secret.pem", "pub.pem")
    run(PY, "-m", "quietshift", "sign", "secret.pem", "example.component.v1", "9", "sample.json", "public/python.qsu")
    run("node", "node_modules/quietshift/bin.cjs", "sign", "secret.pem", "example.component.v1", "10",
        "sample.json", "public/node.qsu")
    (root/"sample.json").write_text("200")
    run("node", "node_modules/quietshift/bin.cjs", "sign", "secret.pem", "example.component.v1", "11",
        "sample.json", "public/next.qsu")
    run(PY, "-m", "quietshift", "verify", "pub.pem", "example.component.v1", "public/node.qsu")
    cli = root/"node_modules"/".bin"/("quietshift.cmd" if os.name == "nt" else "quietshift")
    run(cli, "verify", "pub.pem", "example.component.v1", "public/python.qsu")
    run(PY, "test_recovery.py", "-v")
    cert, key = certificate(root)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert, key)
    Feed.sent.clear()
    Feed.seen.clear()
    with ThreadingHTTPServer(("127.0.0.1", 0), Feed) as server:
        server.feed = feed
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
        env.update(FEED=f"https://127.0.0.1:{server.server_port}")
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            # The randomly generated CA must not be trusted before we explicitly add it.
            run("node", "-e", """
const {openUpdater} = require('quietshift');
const assert = require('node:assert/strict');
(async () => {
  const u = await openUpdater({id:'example.component.v1', publicKey:require('fs').readFileSync('pub.pem','utf8'),
    source:process.env.FEED+'/python.qsu', intervalMs:0, cacheDir:'untrusted-node', fallback:0});
  try {
    await assert.rejects(u.check(), err => /CERT|ISSUER/.test(err.cause?.code));
    assert.equal(u.version, 0);
  } finally { await u.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
""")
            run(PY, "-c", """
import os, ssl
from urllib.error import URLError
from pathlib import Path
from quietshift import Updater
with Updater(id='example.component.v1', public_key=Path('pub.pem').read_bytes(),
             source=os.environ['FEED']+'/node.qsu', interval=0, cache_dir='untrusted-py', fallback=0) as u:
    try:
        u.check()
    except URLError as error:
        assert isinstance(error.reason, ssl.SSLCertVerificationError), error
        assert u.version == 0
    else:
        raise AssertionError('unexpected trust')
""")
            if Feed.seen:
                raise AssertionError("Client sent HTTP data before trusting the loopback certificate")
            print("PASS both clients require a trusted TLS certificate")
            env.update(NODE_EXTRA_CA_CERTS=str(cert), SSL_CERT_FILE=str(cert))
            run("node", "consumer.mjs")
            run(PY, "consumer.py")
            routes = [p for p in Feed.seen if p not in ("/python.qsu", "/node.qsu")]
            if routes != [*CASES, "/chunked"] * 2:
                raise AssertionError(Feed.seen)
            print("PASS both clients rejected", ", ".join(CASES), "and accepted chunked data")
            expected = [(path, status) for path in ("/python.qsu", "/node.qsu") for status in (200, 200, 304)]
            if Feed.sent != expected:
                raise AssertionError(Feed.sent)
            print("PASS both clients retry after a failed load, then use 304 without another download")
            Feed.sent.clear()
            run(PY, "revalidate.py")
            if [status for _, status in Feed.sent] != [200, 304, 200, 304, 200, 200, 200, 304, 200]:
                raise AssertionError(Feed.sent)
            print("PASS cross-runtime cold-start revalidation, query change, metadata and cache damage")
        finally:
            server.shutdown()
            worker.join()


if __name__ == "__main__":
    subprocess.run([PY, "-X", "utf8", "-B", ROOT/"tools"/"verify.py", "--packages"], check=True)
    with TemporaryDirectory(prefix="quietshift-install-") as temp:
        smoke(Path(temp))
