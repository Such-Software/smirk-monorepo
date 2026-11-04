#!/usr/bin/env python3
"""Reproduce the unchanged verifier source closure from a verified local archive.

Offline only. Cargo never invokes this script or downloads upstream source.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile

COMMIT = "98679b41ab5f03bcc87a0849405de7dc34be04c4"
TREE = "af6404a78f04eb9630bced18e829f93a60885b92"
ARCHIVE_SHA256 = "f4a850fe414f4a1c8f92f44a5c588cb3264b67a68afb1943e9d31d1ebd24d6d3"
ARCHIVE_URL = f"https://github.com/basicswap/secp256k1/archive/{COMMIT}.tar.gz"
# Compiler dependency union for ARM64 native and wasm32, plus conditional int128
# struct headers. Upstream tests/examples/benchmarks are deliberately excluded.
PATHS = (
    'COPYING',
    'include/secp256k1.h',
    'include/secp256k1_dleag.h',
    'include/secp256k1_ecdsaotves.h',
    'include/secp256k1_ed25519.h',
    'include/secp256k1_generator.h',
    'include/secp256k1_preallocated.h',
    'include/secp256k1_recovery.h',
    'src/assumptions.h',
    'src/checkmem.h',
    'src/ecdsa.h',
    'src/ecdsa_impl.h',
    'src/eckey.h',
    'src/eckey_impl.h',
    'src/ecmult.h',
    'src/ecmult_const.h',
    'src/ecmult_const_impl.h',
    'src/ecmult_gen.h',
    'src/ecmult_gen_impl.h',
    'src/ecmult_impl.h',
    'src/field.h',
    'src/field_10x26.h',
    'src/field_10x26_impl.h',
    'src/field_5x52.h',
    'src/field_5x52_impl.h',
    'src/field_5x52_int128_impl.h',
    'src/field_impl.h',
    'src/group.h',
    'src/group_impl.h',
    'src/hash.h',
    'src/hash_impl.h',
    'src/hsort.h',
    'src/hsort_impl.h',
    'src/int128.h',
    'src/int128_impl.h',
    'src/int128_native.h',
    'src/int128_native_impl.h',
    'src/int128_struct.h',
    'src/int128_struct_impl.h',
    'src/modinv32.h',
    'src/modinv32_impl.h',
    'src/modinv64.h',
    'src/modinv64_impl.h',
    'src/modules/dleag/main_impl.h',
    'src/modules/ecdsaotves/main_impl.h',
    'src/modules/ed25519/common.h',
    'src/modules/ed25519/core_ed25519.h',
    'src/modules/ed25519/main_impl.h',
    'src/modules/ed25519/ref10/ed25519_ref10.h',
    'src/modules/ed25519/ref10/ed25519_ref10_fe_25_5.h',
    'src/modules/ed25519/ref10/fe_25_5/base.h',
    'src/modules/ed25519/ref10/fe_25_5/base2.h',
    'src/modules/ed25519/ref10/fe_25_5/constants.h',
    'src/modules/ed25519/ref10/fe_25_5/fe.h',
    'src/modules/ed25519/scalarmult_ed25519_ref10.h',
    'src/modules/ed25519/sha512/hash_sha512.h',
    'src/modules/ed25519/sha512/hash_sha512_cp.h',
    'src/modules/ed25519/utils.h',
    'src/modules/generator/main_impl.h',
    'src/modules/recovery/main_impl.h',
    'src/precomputed_ecmult.c',
    'src/precomputed_ecmult.h',
    'src/precomputed_ecmult_gen.c',
    'src/precomputed_ecmult_gen.h',
    'src/scalar.h',
    'src/scalar_4x64.h',
    'src/scalar_4x64_impl.h',
    'src/scalar_8x32.h',
    'src/scalar_8x32_impl.h',
    'src/scalar_impl.h',
    'src/scratch.h',
    'src/scratch_impl.h',
    'src/secp256k1.c',
    'src/selftest.h',
    'src/util.h',
    'src/util_local_visibility.h',
)

def digest(data):
    return hashlib.sha256(data).hexdigest()


def sources(archive):
    data = archive.read_bytes()
    if digest(data) != ARCHIVE_SHA256:
        raise ValueError("upstream archive SHA256 differs from pinned source")
    result = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as source:
        members = source.getmembers()
        by_name = {}
        for member in members:
            if member.name in by_name:
                raise ValueError("upstream archive contains duplicate member names")
            by_name[member.name] = member
        for name in PATHS:
            member = by_name.get(f"secp256k1-{COMMIT}/{name}")
            if member is None or not member.isfile():
                raise ValueError(f"required regular upstream source missing: {name}")
            extracted = source.extractfile(member)
            if extracted is None:
                raise ValueError(f"cannot read upstream source: {name}")
            result[name] = extracted.read()
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True, type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--write", action="store_true")
    modes.add_argument("--check", action="store_true", help="default: verify retained source")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    destination = root / "crates/swap-core/vendor/basicswap-secp256k1"
    files = sources(args.archive)
    manifest = {
        "schema": 1,
        "upstream_repository": "https://github.com/basicswap/secp256k1",
        "upstream_commit": COMMIT,
        "upstream_tree": TREE,
        "archive_url": ARCHIVE_URL,
        "archive_sha256": ARCHIVE_SHA256,
        "source_transformations": "none; build applies separately retained guard and symbol namespace to OUT_DIR copies",
        "files": {name: {"sha256": digest(data), "bytes": len(data)} for name, data in files.items()},
    }
    files["SOURCE_MANIFEST.json"] = (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode()
    for name, data in files.items():
        target = destination / name
        if args.write:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        elif not target.is_file() or target.read_bytes() != data:
            raise ValueError(f"retained source differs from verified archive: {name}")
    # Untracked source in this directory must not silently expand the closure.
    expected = set(PATHS)
    for subtree in ("include", "src"):
        for target in (destination / subtree).rglob("*"):
            if target.is_file() and target.relative_to(destination).as_posix() not in expected:
                raise ValueError(f"unmanifested vendored source: {target.relative_to(destination)}")
    print(json.dumps({"ok": True, "mode": "write" if args.write else "check", "source_files": len(PATHS), "source_bytes": sum(len(data) for name, data in files.items() if name != "SOURCE_MANIFEST.json"), "archive_sha256": ARCHIVE_SHA256}, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, tarfile.TarError) as error:
        print(f"vendor verification refused: {error}", file=sys.stderr)
        sys.exit(1)
