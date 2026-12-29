"""The QuietShift v1 package format and bounded transports."""
import hashlib
import os
import re
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key

LIMIT = 16 * 1024 * 1024
MAGIC = b"quietshift/1\n"


@dataclass(frozen=True)
class Bundle:
    version: int
    raw: bytes
    offset: int

    @property
    def body(self) -> bytes:
        # Only a candidate reaching prepare needs a separate payload.
        return self.raw[self.offset:]


def validate_id(component: str):
    if not isinstance(component, str) or not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,127}", component):
        raise ValueError("Invalid component ID")


def validate_version(version, minimum=1):
    if type(version) is not int or not minimum <= version <= 9007199254740991:
        raise ValueError("Invalid release number")


def public_keys(value) -> tuple[Ed25519PublicKey, ...]:
    items = value if isinstance(value, (tuple, list)) else [value]
    if not 1 <= len(items) <= 4:
        raise ValueError("Expected 1 to 4 trusted public keys")
    keys = []
    for item in items:
        if isinstance(item, str):
            item = item.encode("ascii")
        key = load_pem_public_key(item)
        if not isinstance(key, Ed25519PublicKey):
            raise ValueError("Expected Ed25519 key")
        keys.append(key)
    return tuple(keys)


def decode(raw: bytes, component: str, keys: tuple[Ed25519PublicKey, ...]) -> Bundle:
    if not 64 <= len(raw) <= LIMIT:
        raise ValueError("Invalid bundle length")
    message = memoryview(raw)[64:]
    for key in keys:
        try:
            key.verify(raw[:64], message)
            break
        except InvalidSignature:
            continue
    else:
        raise ValueError("Invalid bundle signature")
    prefix = MAGIC + component.encode("ascii") + b"\n"
    if not raw.startswith(prefix, 64):
        raise ValueError("Wrong component or format")
    start = 64 + len(prefix)
    end = raw.find(b"\n", start, start + 17)
    if end < 0:
        raise ValueError("Invalid release header")
    number = raw[start:end]
    if not re.fullmatch(rb"[1-9][0-9]{0,15}", number):
        raise ValueError("Invalid release header")
    version = int(number)
    validate_version(version)
    return Bundle(version, raw, end + 1)


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def is_https(source: str) -> bool:
    if not isinstance(source, str) or not source.strip() or "\x00" in source:
        raise ValueError("Missing source")
    if Path(source).is_absolute() and not source.startswith("//"):
        return False
    url = urlsplit(source)
    if not url.scheme and not url.netloc and not source.startswith("//"):
        return False
    if (url.scheme != "https" or not url.hostname or url.username is not None
            or re.search(r"[\s\\#]", source) or url.port == 0):
        raise ValueError("Expected HTTPS or a local file")
    return True


def read_local(file: Path, limit: int = LIMIT) -> bytes:
    if file.stat().st_size > limit or not file.is_file():
        raise ValueError("Not a regular file or bundle too large")
    with file.open("rb") as inp:
        data = inp.read(limit + 1)
    if len(data) > limit:
        raise ValueError("Bundle too large")
    return data


_ETAG = re.compile(r'(?:W/)?"[!#-~]{0,512}"')


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read_validator(file: Path, source: str, raw: bytes) -> str | None:
    """Use only after verifying and successfully preparing the signed bundle."""
    try:
        fields = read_local(file, 1024).decode("latin-1").split("\n")
    except FileNotFoundError:
        return None
    if (len(fields) != 4 or fields[0] != "quietshift/etag/1" or not _ETAG.fullmatch(fields[3])
            or fields[1] != _digest(source.encode()) or fields[2] != _digest(raw)):
        return None
    return fields[3]


def save_validator(file: Path, source: str, raw: bytes, tag: str):
    fields = ["quietshift/etag/1", _digest(source.encode()), _digest(raw), tag]
    commit(file, "\n".join(fields).encode("ascii"))


def read_source(source: str, etag: str | None, timeout: float = 15) -> tuple[bytes, str | None] | None:
    if not is_https(source):
        return read_local(Path(source)), None
    request = Request(source, headers={"Accept-Encoding": "identity", "Cache-Control": "no-cache"})
    if etag:
        request.add_header("If-None-Match", etag)
    started = time.monotonic()
    try:
        response = build_opener(_NoRedirect()).open(request, timeout=timeout)
    except HTTPError as error:
        error.close()
        if etag and error.code == 304:
            return None
        raise
    with response as res:
        length = res.headers.get("Content-Length")
        if (res.status != 200 or "Content-Range" in res.headers
                or res.headers.get("Content-Encoding", "identity").lower() != "identity"
                or len(res.headers.get_all("Content-Encoding", [])) > 1
                or len(res.headers.get_all("Transfer-Encoding", [])) > 1
                or res.headers.get("Transfer-Encoding", "chunked").lower() != "chunked"
                or (length is not None and (not re.fullmatch(r"[0-9]+", length) or int(length) > LIMIT))
                or len(res.headers.get_all("Content-Length", [])) > 1
                or (length is not None and "Transfer-Encoding" in res.headers)):
            raise ValueError("Invalid update response")
        result = bytearray()
        while chunk := res.read1(65536):
            if time.monotonic() - started > timeout:
                raise TimeoutError("Update timed out")
            result.extend(chunk)
            if len(result) > LIMIT:
                raise ValueError("Bundle too large")
        if time.monotonic() - started > timeout:
            raise TimeoutError("Update timed out")
        if length is not None and len(result) != int(length):
            raise ValueError("Truncated update response")
        tag = res.headers.get("ETag", "")
        return bytes(result), tag if _ETAG.fullmatch(tag) else None


def commit(file: Path, data: bytes):
    fd, temp = tempfile.mkstemp(dir=file.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temp, file)
    finally:
        Path(temp).unlink(missing_ok=True)
