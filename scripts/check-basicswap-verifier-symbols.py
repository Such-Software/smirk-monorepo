#!/usr/bin/env python3
"""Reject C globals outside the verifier namespace in compiled verifier archives."""
import glob
import os
from pathlib import Path
import shutil
import subprocess
import sys


def main():
    patterns = sys.argv[1:]
    if not patterns:
        raise RuntimeError('pass one or more compiled verifier archive paths or glob patterns')
    matched = set()
    for pattern in patterns:
        paths = glob.glob(pattern)
        if not paths:
            raise RuntimeError(f'compiled verifier archive pattern did not match: {pattern}; symbol evidence is unavailable')
        matched.update(paths)
    archives = sorted(matched)
    tool = shutil.which('llvm-nm')
    if tool is None:
        sysroot = subprocess.check_output([os.environ.get('RUSTC', 'rustc'), '--print', 'sysroot'], text=True).strip()
        candidates = sorted(Path(sysroot).glob('lib/rustlib/*/bin/llvm-nm'))
        if not candidates:
            raise RuntimeError('llvm-nm is unavailable; install the LLVM tools before auditing C symbols')
        tool = str(candidates[0])
    total = 0
    for archive in archives:
        output = subprocess.check_output([tool, '--defined-only', '--extern-only', '--format=posix', archive], text=True)
        names = []
        for line in output.splitlines():
            fields = line.split()
            if len(fields) >= 2 and len(fields[1]) == 1 and fields[1].isalpha():
                names.append(fields[0].removeprefix('_'))
        if not names:
            raise RuntimeError(f'no defined globals were read from {archive}; symbol evidence is unavailable')
        unexpected = [name for name in names if not name.startswith('smirk_basicswap_')]
        if unexpected:
            raise RuntimeError(f'verifier archive has globals outside its namespace: {", ".join(unexpected)}')
        total += len(names)
    print(f'BasicSwap C namespace: all {total} defined globals across {len(archives)} archives are prefixed.')


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        print(f'BasicSwap symbol audit refused: {error}', file=sys.stderr)
        sys.exit(1)
