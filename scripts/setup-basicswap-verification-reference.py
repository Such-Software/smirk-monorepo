#!/usr/bin/env python3
"""Build the reference Python fork with an independently verified local C archive.

CI setup only, never invoked by Cargo. No key generation or secret operations.
Python build dependencies are resolved by upstream PEP517 and are not claimed
reproducible. The cryptographic Python/C sources and C selection are pinned.
"""
import argparse
import hashlib
import json
import os
import shutil
from pathlib import Path
import subprocess
import sys
import urllib.request

FORK_SHA = '5a96faeeaf202c69ec8c1807086d5139541048dddf8b7f19a144ea9100a2f0be'
C_COMMIT = '98679b41ab5f03bcc87a0849405de7dc34be04c4'
C_SHA = 'f4a850fe414f4a1c8f92f44a5c588cb3264b67a68afb1943e9d31d1ebd24d6d3'


def obtain(destination, url, expected):
    if not destination.is_file():
        with urllib.request.urlopen(url, timeout=120) as source:
            destination.write_bytes(source.read())
    if hashlib.sha256(destination.read_bytes()).hexdigest() != expected:
        raise ValueError(f'archive SHA256 mismatch: {destination.name}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--python', required=True, type=Path)
    parser.add_argument('--directory', required=True, type=Path)
    args = parser.parse_args()
    python = args.python.absolute()
    # Resolving a venv interpreter symlink can silently select base Python.
    # Prove the supplied invocation remains inside a virtual environment first.
    subprocess.run([str(python), '-c',
                    'import sys; sys.prefix != sys.base_prefix or sys.exit("reference setup requires a virtual environment")'], check=True)
    directory = args.directory.resolve()
    directory.mkdir(parents=True, exist_ok=True)
    fork = directory / 'basicswap_v0.4.zip'
    c_archive = directory / f'{C_COMMIT}.tar.gz'
    obtain(fork, 'https://github.com/basicswap/coincurve/archive/refs/tags/basicswap_v0.4.zip', FORK_SHA)
    obtain(c_archive, f'https://github.com/basicswap/secp256k1/archive/{C_COMMIT}.tar.gz', C_SHA)
    # Explicit CMake definitions override the verified fork's default network
    # URL and force the exact local archive through FetchContent URL_HASH.
    definitions = [
        '-DPROJECT_IGNORE_SYSTEM_LIB=ON',
        '-DVENDORED_LIBRARY_STATIC_BUILD=ON',
        f'-DVENDORED_UPSTREAM_URL={directory.as_uri()}',
        f'-DVENDORED_UPSTREAM_REF={C_COMMIT}',
        f'-DVENDORED_UPSTREAM_SHA={C_SHA}',
    ]
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(('COINCURVE_', 'SKBUILD_')) and key != 'CMAKE_ARGS'}
    env.update(PYTHONDONTWRITEBYTECODE='1', COINCURVE_IGNORE_SYSTEM_LIB='ON',
               COINCURVE_SECP256K1_STATIC='ON', COINCURVE_UPSTREAM_REF=C_COMMIT,
               COINCURVE_UPSTREAM_SHA=C_SHA, CMAKE_ARGS=' '.join(definitions),
               SKBUILD_BUILD_DIR=str(directory / 'build'))
    build = directory / 'build'
    # This is the setup-owned build subdirectory, never an archive directory.
    # A prior cache must not attest the installation about to run. Refuse
    # symlinks before bounded removal so no external tree can be selected.
    if build.is_symlink() or (build.exists() and not build.is_dir()):
        raise ValueError('owned reference build path must be a directory without symlinks')
    if build.exists():
        if any(path.is_symlink() for path in build.rglob('*')):
            raise ValueError('owned reference build directory contains a symlink')
        shutil.rmtree(build)
    command = [str(python), '-m', 'pip', 'install', '--force-reinstall',
               '--no-deps', '--no-cache-dir', '--no-binary=coincurve', '-v', str(fork)]
    # Retain actual configure/build diagnostics. No private inputs exist in this
    # setup, and the only entropy later used by verification is context blinding.
    result = subprocess.run(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    (directory / 'reference-build.log').write_bytes(result.stdout)
    if result.returncode:
        raise RuntimeError(f'reference source build exited {result.returncode}; inspect reference-build.log')
    # Require configure evidence, not merely a successful installation. These
    # are effective CMake cache values from this source build, not a receipt bool.
    caches = list((directory / 'build').rglob('CMakeCache.txt'))
    wanted = {'PROJECT_IGNORE_SYSTEM_LIB': 'ON', 'VENDORED_LIBRARY_STATIC_BUILD': 'ON',
              'VENDORED_UPSTREAM_URL': directory.as_uri(), 'VENDORED_UPSTREAM_REF': C_COMMIT,
              'VENDORED_UPSTREAM_SHA': C_SHA}
    admitted = False
    for cache in caches:
        actual = {}
        for line in cache.read_text().splitlines():
            if ':' in line and '=' in line and not line.startswith(('//', '#')):
                key, value = line.split('=', 1)
                actual[key.split(':', 1)[0]] = value
        if all(actual.get(key) == value for key, value in wanted.items()):
            admitted = True
    if not admitted:
        raise ValueError('forced local C archive build configuration not retained in CMake cache')
    provenance = {'ok': True, 'fork_archive_sha256': FORK_SHA, 'c_archive_sha256': C_SHA,
                  'c_commit': C_COMMIT, 'effective_cmake_definitions': wanted,
                  'source_build_cache_verified': True,
                  'limits': 'Not a reproducible build attestation or cryptographic audit; PEP517 build dependencies resolve separately.'}
    (directory / 'setup-provenance.json').write_text(json.dumps(provenance, indent=2, sort_keys=True) + '\n')
    print(json.dumps(provenance, sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(f'reference setup refused: {error}', file=sys.stderr)
        sys.exit(1)
