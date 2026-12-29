"""Local publishing commands. The application never needs the private key."""
import argparse
import hashlib
import json
import os
import re
from pathlib import Path
from cryptography.hazmat.primitives import serialization as pem
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from ._wire import LIMIT, MAGIC, commit, decode, public_keys, read_local, validate_id, validate_version


def keygen(private: Path, public: Path):
    if private.resolve() == public.resolve() or private.exists() or public.exists():
        raise FileExistsError("Choose two unused key paths")
    key = Ed25519PrivateKey.generate()
    fd = os.open(private, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_BINARY", 0), 0o600)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(key.private_bytes(pem.Encoding.PEM, pem.PrivateFormat.PKCS8, pem.NoEncryption()))
        with public.open("xb") as out:
            out.write(key.public_key().public_bytes(pem.Encoding.PEM, pem.PublicFormat.SubjectPublicKeyInfo))
    except BaseException:
        private.unlink(missing_ok=True)
        raise


def publish(private: Path, component: str, version: int, source: Path, target: Path):
    validate_id(component)
    validate_version(version)
    if (target.resolve() in (private.resolve(), source.resolve())
            or (target.exists() and any(target.samefile(p) for p in (private, source)))):
        raise ValueError("Use a separate output file")
    key = pem.load_pem_private_key(private.read_bytes(), password=None)
    if not isinstance(key, Ed25519PrivateKey):
        raise ValueError("Expected Ed25519 private key")
    msg = MAGIC + f"{component}\n{version}\n".encode("ascii") + read_local(source)
    if len(msg) + 64 > LIMIT:
        raise ValueError("Bundle too large")
    commit(target, key.sign(msg) + msg)


def release_number(value):
    if not re.fullmatch("[1-9][0-9]{0,15}", value):
        raise argparse.ArgumentTypeError("Invalid release number")
    return int(value)


def main():
    cli = argparse.ArgumentParser(prog="python -m quietshift")
    cmds = cli.add_subparsers(dest="action", required=True)
    gen = cmds.add_parser("keygen")
    gen.add_argument("private", type=Path)
    gen.add_argument("public", type=Path)
    signer = cmds.add_parser("sign")
    signer.add_argument("private", type=Path)
    signer.add_argument("component")
    signer.add_argument("version", type=release_number)
    signer.add_argument("source", type=Path)
    signer.add_argument("target", type=Path)
    verifier = cmds.add_parser("verify")
    verifier.add_argument("public", type=Path)
    verifier.add_argument("component")
    verifier.add_argument("source", type=Path)
    args = cli.parse_args()
    if args.action == "keygen":
        keygen(args.private, args.public)
        print("Created keys. Keep the private key out of the application and the feed.")
    elif args.action == "verify":
        validate_id(args.component)
        raw = read_local(args.source)
        bundle = decode(raw, args.component, public_keys(args.public.read_bytes()))
        print(json.dumps({"component": args.component, "version": bundle.version, "payloadBytes": len(raw) - bundle.offset,
                          "bundleSha256": hashlib.sha256(raw).hexdigest()}))
    else:
        publish(args.private, args.component, args.version, args.source, args.target)
        print("Signed", args.component, args.version, args.target)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, TypeError) as exc:
        raise SystemExit(str(exc)) from exc
