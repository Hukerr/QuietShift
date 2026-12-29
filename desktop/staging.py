"""Swap a verified Windows bundle while keeping rollback outside the temporary build tree."""
import os
import shutil
import time


def move_app(src, dest):
    # Windows may briefly retain a directory handle after verifying an EXE.
    for i in range(9):
        try:
            src.rename(dest)
            return
        except PermissionError as exc:
            if getattr(exc, "winerror", None) not in (5, 32, 33) or i == 8:
                raise
            time.sleep(min(0.1 * (2 ** i), 1))


def install_bundle(root, destination):
    # Only the caller knows how to validate the current installation and new payload.
    # Both directories must be on the same filesystem, with a private temporary parent.
    if not os.path.lexists(destination):
        move_app(root, destination)
        return
    previous = destination.parent / (root.parent.name + "-previous")
    if os.path.lexists(previous):
        raise ValueError(f"Backup path is already in use: {previous}")
    move_app(destination, previous)
    try:
        move_app(root, destination)
    except OSError:
        try:
            move_app(previous, destination)
        except OSError as restore:
            raise RuntimeError(f"Could not restore the previous app. It is preserved at {previous}") from restore
        raise
    shutil.rmtree(previous)
