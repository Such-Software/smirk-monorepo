#!/usr/bin/env python3
"""Finite modern association of the unchanged connected-owner implementation.

There is no standalone observation or mutation entry point. The source-selected
inventory or action child owns admission and the actual retained-input checks.
"""
import hashlib
import importlib.util
import os
from pathlib import Path
import pwd
import stat

HELPER_SHA = 'e41488bf8256a3c95d111ff580e712429a0a3432d2ee949a8aaeb90413255ac9'
PLAN_SHA = None
LEGACY_OBSERVER_SHA = 'cdb1ad6e241fbeaeb42f6eb04821e9cb4c843d32d84dad31977f011e4a7061c0'
LEGACY_OBSERVER = Path(pwd.getpwuid(os.getuid()).pw_dir) / 'Build/smirk-nostr-rs-relay-0.8.12-20261018/observe-stock-peer-public.py'


def retained_observer():
    path = LEGACY_OBSERVER
    if path.resolve() != path:
        raise RuntimeError('modern_observer_path_changed')
    before = path.lstat()
    if not (stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid()
            and before.st_nlink == 1 and not before.st_mode & 0o022 and before.st_size <= 65536):
        raise RuntimeError('modern_observer_custody_changed')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            raw = stream.read(65537)
        after, final = os.fstat(fd), path.lstat()
        fields = ('st_dev','st_ino','st_uid','st_mode','st_nlink','st_size','st_mtime_ns','st_ctime_ns')
        if not all(getattr(before,k) == getattr(after,k) == getattr(final,k) for k in fields):
            raise RuntimeError('modern_observer_changed_during_read')
    finally:
        os.close(fd)
    if hashlib.sha256(raw).hexdigest() != LEGACY_OBSERVER_SHA:
        raise RuntimeError('modern_observer_source_changed')
    spec = importlib.util.spec_from_file_location('retained_stock_connected_owner', path)
    module = importlib.util.module_from_spec(spec)
    # Keep its real __file__; the exact native guard remains in its owning Build.
    exec(compile(raw, str(path), 'exec'), module.__dict__)
    return module


_legacy = retained_observer()
ConnectedOwner = _legacy.ConnectedOwner
Refusal = _legacy.Refusal
project_summary = _legacy.project_summary
project_networks = _legacy.project_networks
project_wallet = _legacy.project_wallet
GUARD_RECEIPT_SHA = _legacy.GUARD_RECEIPT_SHA
GUARD_ROOT = LEGACY_OBSERVER.parent / 'connected-owner-guard'

if __name__ == '__main__':
    raise SystemExit('modern_observer_requires_source_selected_owner')
