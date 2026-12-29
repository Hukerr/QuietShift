"""Exchange an HTTP validator between the two installed SDKs and exercise invalidation."""
import hashlib
import os
import subprocess
from pathlib import Path

from quietshift import Updater

one, two = "/resume?ticket=local-only", "/resume?ticket=changed"
cache = Path("resume")
marker = cache/"http.etag"


def node(route, mode):
    subprocess.run(["node", "revalidate.mjs", route, mode], timeout=10, check=True)


def client(route, **kwargs):
    return Updater(source=os.environ["FEED"]+route, id="example.component.v1", cache_dir=cache,
                   public_key=Path("pub.pem").read_bytes(), interval=0, fallback=0, **kwargs)


node(one, "stage")  # 200, stores next.qsu + validator
with client(one, require_confirmation=True) as u:
    assert u.status().trial_version == 11
    assert u.confirm(11)
    assert u.check() == "unchanged"  # 304, accepts the Node validator
assert b"ticket" not in marker.read_bytes() and b"local-only" not in marker.read_bytes()
with client(two) as u:
    assert u.check() == "unchanged"  # 200, URL changed
node(two, "reuse")  # 304, accepts the Python validator
fields = marker.read_bytes().split(b"\n")
assert fields[:3] == [b"quietshift/etag/1", hashlib.sha256((os.environ["FEED"]+two).encode()).hexdigest().encode(),
                      hashlib.sha256((cache/"current.qsu").read_bytes()).hexdigest().encode()]
fields[2] = b"f" * 64
marker.write_bytes(b"\n".join(fields))
with client(two) as u:
    assert u.check() == "unchanged"  # 200, mismatched digest
marker.write_bytes(marker.read_bytes() + b"\r\ninvalid")
node(two, "reuse")  # 200, malformed validator
(cache/"current.qsu").write_bytes(b"truncated")
node(two, "repair")  # 200, invalid cache must never produce a 304
with client(two) as u:
    assert u.version == 11 and u.check() == "unchanged"  # 304
errors = []
marker.unlink()
marker.mkdir()
with client(two, on_error=errors.append) as u:
    assert u.check() == "unchanged" and u.version == 11  # 200, broken optional metadata
assert len(errors) == 2  # read and write, neither affects availability
