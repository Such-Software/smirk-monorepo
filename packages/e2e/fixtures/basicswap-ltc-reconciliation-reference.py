#!/usr/bin/env python3
"""Required-when-invoked differential against exact pinned BasicSwap public code.

No fallback or skipped reference tests. Missing source/dependencies refuse.
Synthetic transactions and the upstream public PoW fixture only; no wallet,
BasicSwap service, real database, credentials, signing or network operations.
"""
import argparse
import ast
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
from unittest.mock import patch

REFERENCE = '277b46b0278f1cc76199f7e847988647a1b36e38'
SOURCE_HASHES = {
    'basicswap/contrib/test_framework/messages.py': 'd83e7c65ebb5548538738fd1631e7e47f22208275651155abed2b9499af0758c',
    'basicswap/contrib/test_framework/siphash.py': 'bd52c4f6e7fd3430eb3489a7069ce030161a011df4d0a55049a45da8379fc7f4',
    'basicswap/contrib/test_framework/util.py': 'f194e7f7e52fcb07d01cc2a2503f1a0a7f42c9cf3f139401b650b606f80d8cb3',
    'basicswap/interface/ltc/util.py': '923371aff939d3a6f537e99396a7d2e296b61a25a2b0908e625259dda8d6eb5b',
    'basicswap/util/merkle.py': 'ae9bbfcde1e4ac50091d7b19d65e7ebb096055e3b14ae1d82302b43076c672ff',
    'tests/basicswap/test_electrum.py': '36a74cb2087603761365b6de3f82feb92f9b2a8d7c588f9acd85b1960f684e4a',
}


class ReferenceRefusal(Exception):
    pass


def require(value, cause):
    if not value:
        raise ReferenceRefusal(cause)


def verify_reference(path):
    require((3, 11) <= sys.version_info < (3, 14), 'reference requires Python 3.11 through 3.13')
    head = subprocess.check_output(['git', '-C', str(path), 'rev-parse', 'HEAD'], stderr=subprocess.DEVNULL, timeout=5).decode().strip()
    dirty = subprocess.check_output(['git', '-C', str(path), 'status', '--porcelain'], stderr=subprocess.DEVNULL, timeout=5)
    require(head == REFERENCE and not dirty, 'clean pinned reference required')
    for name, digest in SOURCE_HASHES.items():
        require(hashlib.sha256((path / name).read_bytes()).hexdigest() == digest, 'reference source hash changed')


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def run(reference):
    verify_reference(reference)
    sys.dont_write_bytecode = True
    def audit(event, _args):
        if event in ('socket.connect', 'socket.bind', 'subprocess.Popen'):
            raise ReferenceRefusal('reference differential forbids network and child processes')
    sys.addaudithook(audit)
    sys.path.insert(0, str(reference))
    # Imports occur only after exact source/hash admission. No try/skip branch.
    from basicswap.contrib.test_framework.messages import CTransaction, CTxIn, CTxOut, COutPoint, CTxInWitness
    from basicswap.interface.ltc.util import check_header_pow_scrypt
    from basicswap.util.merkle import verify_tx_merkle_proof
    public = load('ltc_reconciliation', Path(__file__).with_name('basicswap-ltc-reconciliation-v2.py'))
    tests = load('portable_vectors', Path(__file__).with_name('basicswap-ltc-reconciliation.test.py'))

    # Actual upstream constructors produce the bytes; the independent bounded
    # decoder must agree with their parser, txid, prevouts, values and weight.
    checks = []
    for witness in (False, True):
        for ninputs, amounts in ((1, (110000, 89500)), (2, (12999,)), (3, (0, 1000, 23456))):
            tx = CTransaction()
            tx.nVersion = 2
            tx.vin = [CTxIn(COutPoint(100 + n, n), b'public-script-canary', nSequence=0xfffffffe) for n in range(ninputs)]
            tx.vout = [CTxOut(value, b'\x00\x14' + bytes([n + 1]) * 20) for n, value in enumerate(amounts)]
            if witness:
                tx.wit.vtxinwit = [CTxInWitness() for _ in tx.vin]
                for item in tx.wit.vtxinwit:
                    item.scriptWitness.stack = [b'public-witness-canary', b'public-second-item']
            raw = tx.serialize_with_witness()
            stripped = tx.serialize_without_witness()
            identifier = hashlib.sha256(hashlib.sha256(stripped).digest()).digest()[::-1].hex()
            decoded = public.decode_ltc(raw.hex(), identifier)
            require(decoded['outputs'] == [(v.nValue, bytes(v.scriptPubKey)) for v in tx.vout], 'upstream output differential failed')
            require(decoded['inputs'] == [(i.prevout.hash.to_bytes(32, 'little')[::-1].hex(), i.prevout.n) for i in tx.vin], 'upstream prevout differential failed')
            require(decoded['vsize'] == (len(stripped) * 3 + len(raw) + 3) // 4, 'upstream weight differential failed')
            parsed = CTransaction(); parsed.deserialize(io.BytesIO(raw))
            require(parsed.serialize_without_witness() == stripped, 'upstream reserialization failed')
            checks.append('actual_constructor_and_parser')

    # Portable synthetic vectors have fixed expected identities and are also
    # parsed by upstream. No live transaction becomes a committed fixture.
    for raw, expected in tests.fixtures():
        parsed = CTransaction(); parsed.deserialize(io.BytesIO(bytes.fromhex(raw)))
        actual = hashlib.sha256(hashlib.sha256(parsed.serialize_without_witness()).digest()).digest()[::-1].hex()
        require(actual == expected, 'portable vector disagrees with upstream')
        checks.append('portable_vector_parser')

    # Read one literal fixture from the admitted upstream test source, without
    # importing its service test module or running its network/wallet fixtures.
    tree = ast.parse((reference / 'tests/basicswap/test_electrum.py').read_bytes())
    values = [ast.literal_eval(node.value) for node in tree.body if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'LTC_BLOCK_29255_HEADER_HEX' for t in node.targets)]
    require(len(values) == 1, 'upstream public header fixture unavailable')
    header = bytes.fromhex(values[0])
    require(header == tests.PublicVectorTests.HEADER and check_header_pow_scrypt(header), 'upstream scrypt fixture mismatch')
    public.verify_header_pow(header)
    damaged = bytearray(header); damaged[36] ^= 0xff
    require(not check_header_pow_scrypt(bytes(damaged)), 'upstream tampered header accepted')
    try:
        public.verify_header_pow(bytes(damaged))
    except public.Refusal:
        pass
    else:
        raise ReferenceRefusal('projector accepted tampered header')
    checks.append('real_scrypt_positive_and_negative')

    # Merkle differential is a synthetic branch, not a chain inclusion claim.
    left, right = '11' * 32, '22' * 32
    root = public.dh(bytes.fromhex(left)[::-1] + bytes.fromhex(right)[::-1])
    synthetic = bytes(36) + root + bytes(12)
    require(verify_tx_merkle_proof(left, synthetic, [right], 0), 'upstream merkle differential failed')
    require(verify_tx_merkle_proof(right, synthetic, [left], 1), 'upstream right branch differential failed')
    with patch.object(public, 'verify_header_pow'):
        for identifier, branch, pos in ((left, [right], 0), (right, [left], 1)):
            public.merkle_inclusion(identifier, {'block_height': 1, 'merkle': branch, 'pos': pos}, synthetic.hex(), 1, 2)
    checks.append('upstream_merkle_branch')
    # Three leaves require duplicating the final right leaf at the first level.
    # The branch does not prove the complete tree shape or its transaction count.
    third = '33' * 32
    paired = public.dh(bytes.fromhex(third)[::-1] * 2)
    odd_header = bytes(36) + public.dh(root + paired) + bytes(12)
    odd_branch = [third, root[::-1].hex()]
    require(verify_tx_merkle_proof(third, odd_header, odd_branch, 2), 'upstream odd-width branch failed')
    with patch.object(public, 'verify_header_pow'):
        public.merkle_inclusion(third, {'block_height': 1, 'merkle': odd_branch, 'pos': 2}, odd_header.hex(), 1, 2)
    checks.append('upstream_odd_width_merkle_branch')
    return {'ok': True, 'reference': REFERENCE, 'checks': checks, 'network': False, 'wallet': False, 'financial_authority': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reference', type=Path, required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(run(args.reference.resolve()), sort_keys=True))
    except Exception as error:
        if isinstance(error, ReferenceRefusal):
            cause = str(error)
        elif isinstance(error, ImportError):
            cause = 'required reference dependency unavailable'
        elif isinstance(error, FileNotFoundError):
            cause = 'required reference path, source or Git executable unavailable'
        elif isinstance(error, subprocess.SubprocessError):
            cause = 'reference Git identity check failed'
        else:
            cause = 'reference differential exception: ' + type(error).__name__
        print(json.dumps({'ok': False, 'cause': cause, 'skipped': False}))
        raise SystemExit(1) from None

if __name__ == '__main__':
    main()
