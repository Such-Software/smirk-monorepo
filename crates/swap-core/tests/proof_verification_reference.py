#!/usr/bin/env python3
"""Public-input verification differential oracle for the pinned BasicSwap fork.

Reuses retained public evidence only. Does not generate keys/proofs, sign,
extract, decrypt, run services, or use network. Coincurve's import initializes
and randomizes its C context from process-local entropy; this is context
blinding only, not witness or key generation. Every reference call runs in an
isolated child with core dumps disabled. Child diagnostics and raw inputs are
never returned. Only retained positives and ordinary size/key/message binding
cases are covered. Malformed mathematical proofs, upstream crash regressions,
and verifier guard qualification belong to a separately reviewed lane.
Wrapper source/hash checks do not independently attest the loaded native C
binary; the reference environment must separately retain its pinned, forced
vendored C build evidence. Fixed Rust CLI length refusals check aggregate
framing; safe API tests must cover individual argument bounds.
"""
import argparse
import hashlib
import importlib.metadata
import importlib.util
import io
import json
import os
from pathlib import Path
import resource
import struct
import subprocess
import sys
import zipfile

REFERENCE = '277b46b0278f1cc76199f7e847988647a1b36e38'
FORK_ARCHIVE_SHA256 = '5a96faeeaf202c69ec8c1807086d5139541048dddf8b7f19a144ea9100a2f0be'
FIXTURE_SHA256 = '86b8ef10b6ee823b3b21787ff142dcb425f79c0bad860ca29bf1fc3a2a552e30'
DLEAG_SIZE = 48893
PUBLIC_G = bytes.fromhex('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798')
PUBLIC_ED_BASE = bytes([0x58]) + bytes([0x66]) * 31


class OracleFailure(Exception):
    """Only static classifications reach stdout/stderr."""


def require(value, reason):
    if not value:
        raise OracleFailure(reason)


def digest(value):
    return hashlib.sha256(value).hexdigest()


def wire(operation, fields):
    # Public input only. Lengths allow explicit malformed-boundary comparisons.
    return bytes([operation]) + b''.join(struct.pack('<I', len(f)) + f for f in fields)


def unwire(value):
    if not value or value[0] not in (1, 2):
        raise OracleFailure('invalid_child_operation')
    fields = []
    position = 1
    for _ in range(3 if value[0] == 1 else 4):
        if position + 4 > len(value):
            raise OracleFailure('invalid_child_framing')
        size = struct.unpack_from('<I', value, position)[0]
        position += 4
        if position + size > len(value):
            raise OracleFailure('invalid_child_framing')
        fields.append(value[position:position + size])
        position += size
    if position != len(value):
        raise OracleFailure('invalid_child_framing')
    return value[0], fields


def forbid_network(event, _arguments):
    if event in ('socket.connect', 'socket.bind'):
        raise OracleFailure('network_attempt_forbidden')


def reference_child():
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    sys.dont_write_bytecode = True
    sys.addaudithook(forbid_network)
    operation, fields = unwire(sys.stdin.buffer.read(50000))
    from coincurve.dleag import dleag_verify, verify_secp256k1_point, verify_ed25519_point
    from coincurve.ecdsaotves import ecdsaotves_enc_verify
    if operation == 1:
        proof, expected_secp, expected_ed = fields
        # These expected-key bindings are adapter policy around the actual
        # upstream verifier. Upstream alone authenticates neither role nor peer.
        ok = (len(proof) == DLEAG_SIZE and len(expected_secp) == 33 and len(expected_ed) == 32
              and proof[:33] == expected_secp and proof[33:65] == expected_ed
              and verify_secp256k1_point(expected_secp)
              and verify_ed25519_point(expected_ed) and dleag_verify(proof))
    else:
        ciphertext, signing, encryption, message = fields
        ok = (len(ciphertext) == 196 and len(signing) == 33 and len(encryption) == 33
              and len(message) == 32 and ecdsaotves_enc_verify(signing, encryption, message, ciphertext))
    print(json.dumps({'ok': bool(ok)}))


def verify_authority(reference, archive):
    require(subprocess.check_output(['git', '-C', str(reference), 'rev-parse', 'HEAD'], text=True).strip() == REFERENCE,
            'reference_commit_is_not_pinned')
    require(not subprocess.check_output(['git', '-C', str(reference), 'status', '--porcelain'], text=True),
            'reference_checkout_is_dirty')
    data = archive.read_bytes()
    require(digest(data) == FORK_ARCHIVE_SHA256, 'reference_fork_archive_hash_mismatch')
    spec = importlib.util.find_spec('coincurve')
    require(spec is not None and spec.origin is not None, 'reference_fork_package_unavailable')
    package = Path(spec.origin).parent
    # Importlib metadata/spec lookup does not initialize the coincurve context.
    require(importlib.metadata.version('coincurve') == '21.0.4', 'reference_fork_version_mismatch')
    wrapper_hashes = {}
    with zipfile.ZipFile(io.BytesIO(data)) as source:
        for name in ('__init__.py', 'context.py', 'dleag.py', 'ecdsaotves.py'):
            retained = source.read('coincurve-basicswap_v0.4/src/coincurve/' + name)
            require((package / name).read_bytes() == retained, 'installed_reference_wrapper_differs_from_fork')
            wrapper_hashes[name] = digest(retained)
    return wrapper_hashes


def mutate(value, position, replacement=None):
    changed = bytearray(value)
    changed[position] = changed[position] ^ 1 if replacement is None else replacement
    return bytes(changed)


def cases(fixture):
    proof = fixture[:DLEAG_SIZE]
    ciphertext = fixture[DLEAG_SIZE:DLEAG_SIZE + 196]
    signing = fixture[49089:49122]
    encryption = fixture[49122:49155]
    message = fixture[49155:49187]
    dleag = [proof, proof[:33], proof[33:65]]
    otves = [ciphertext, signing, encryption, message]
    result = [('dleag_positive', 1, dleag, True), ('otves_positive', 2, otves, True)]
    def add(name, operation, fields):
        result.append((name, operation, fields, False))
    for operation, fields in ((1, dleag), (2, otves)):
        for index, field in enumerate(fields):
            for size in (0, len(field) - 1, len(field) + 1):
                changed = list(fields)
                changed[index] = (field + b'\0')[:size]
                add(f'length_{operation}_{index}_{size}', operation, changed)
    for index, key in ((1, PUBLIC_G), (2, PUBLIC_ED_BASE)):
        changed = list(dleag); changed[index] = key
        require(changed[index] != dleag[index], 'public_wrong_key_collides_with_fixture')
        add(f'dleag_expected_key_{index}', 1, changed)
    # These change only the externally expected public verification inputs.
    # They do not construct malformed mathematical proof/ciphertext bodies.
    for index in (1, 2):
        changed = list(otves)
        changed[index] = PUBLIC_G
        require(changed[index] != otves[index], 'public_wrong_key_collides_with_fixture')
        add(f'otves_wrong_public_key_{index}', 2, changed)
    add('otves_wrong_message', 2, [ciphertext, signing, encryption, mutate(message, 0)])
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reference', required=True, type=Path)
    parser.add_argument('--coincurve-archive', required=True, type=Path)
    parser.add_argument('--binary', required=True, type=Path)
    args = parser.parse_args()
    sys.dont_write_bytecode = True
    sys.addaudithook(forbid_network)
    wrapper_hashes = verify_authority(args.reference.resolve(), args.coincurve_archive.resolve())
    fixture = (Path(__file__).resolve().parent / 'fixtures/basicswap-verification/public-fixture.bin').read_bytes()
    require(len(fixture) == 49187 and digest(fixture) == FIXTURE_SHA256, 'retained_public_fixture_hash_mismatch')
    require(args.binary.is_file(), 'rust_fixture_binary_unavailable')
    stats = {'checks': 0, 'positive_vectors': 0, 'ordinary_refusals': 0, 'reference_child_calls': 0}
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE='1')
    for _name, operation, fields, expected in cases(fixture):
        reference = subprocess.run([sys.executable, str(Path(__file__).resolve()), '--reference-child'],
                                   input=wire(operation, fields), capture_output=True, timeout=30, env=env)
        stats['reference_child_calls'] += 1
        # Keep all child stderr private, including external library diagnostics.
        # A crash is a failure in this benign lane, never a false verification.
        require(reference.returncode == 0, f'reference_verification_child_exit_{reference.returncode}')
        try:
            reference_result = json.loads(reference.stdout)
        except (ValueError, UnicodeError):
            raise OracleFailure('reference_child_receipt_invalid') from None
        require(reference_result == {'ok': expected}, 'reference_verification_property_failed')
        stats['checks'] += 1
        process = subprocess.run([str(args.binary.resolve())],
                                 input=bytes([operation]) + b''.join(fields),
                                 capture_output=True, timeout=30, env=env)
        require(process.returncode == 0, f'rust_fixture_process_exit_{process.returncode}')
        try:
            result = json.loads(process.stdout)
        except (ValueError, UnicodeError):
            raise OracleFailure('rust_fixture_receipt_invalid') from None
        require(isinstance(result, dict) and result.get('ok') is expected, 'rust_reference_verification_disagrees')
        require(set(result) <= {'ok', 'reason'}, 'fixture_receipt_contains_unexpected_output')
        if not expected:
            require(isinstance(result.get('reason'), str) and 0 < len(result['reason']) <= 128,
                    'rust_fixture_refusal_cause_missing')
        stats['checks'] += 1
        stats['positive_vectors' if expected else 'ordinary_refusals'] += 1
    print(json.dumps({'ok': True, **stats, 'reference_basicswap_commit': REFERENCE,
                      'reference_wrapper_sha256': wrapper_hashes, 'public_fixture_sha256': FIXTURE_SHA256,
                      'limits': 'Public standalone verification only. Wrapper source checks do not attest loaded C binary provenance; require pinned forced-vendor build evidence. CLI length tests cover aggregate framing, not per-argument API bounds. No malformed mathematical vectors, crypto generation, signing, secret extraction, full handlers, services, settlement, browser integration or authentication.'}, sort_keys=True))


if __name__ == '__main__':
    try:
        if sys.argv[1:] == ['--reference-child']:
            reference_child()
        else:
            main()
    except (OracleFailure, OSError, subprocess.SubprocessError, ValueError, KeyError, zipfile.BadZipFile):
        # Exception values may originate in child input or library code. Return
        # only the static classification of our own explicitly raised refusals.
        error = sys.exc_info()[1]
        reason = str(error) if isinstance(error, OracleFailure) else type(error).__name__
        print(json.dumps({'ok': False, 'reason': reason}), file=sys.stderr)
        sys.exit(1)
