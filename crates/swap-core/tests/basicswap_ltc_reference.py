#!/usr/bin/env python3
"""Actual pinned LTCInterface constructor/validator differential, public data only.

No AST extraction, wallet, daemon, BasicSwap service, chain validation or funding.
Synthetic input references are unspendable test data. Network attempts refuse.
The BasicSwap coincurve fork is required; vanilla coincurve cannot qualify this lane.
"""
import argparse
import copy
import importlib.metadata
import json
import logging
from pathlib import Path
import subprocess
import sys

REFERENCE = '277b46b0278f1cc76199f7e847988647a1b36e38'
COINCURVE_SHA256 = '5a96faeeaf202c69ec8c1807086d5139541048dddf8b7f19a144ea9100a2f0be'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reference', type=Path, required=True)
    parser.add_argument('--binary', type=Path, required=True)
    args = parser.parse_args()
    ref = args.reference.resolve()
    binary = args.binary.resolve()
    head = subprocess.check_output(['git', '-C', str(ref), 'rev-parse', 'HEAD'], text=True).strip()
    dirty = subprocess.check_output(['git', '-C', str(ref), 'status', '--porcelain'], text=True)
    if head != REFERENCE or dirty:
        raise RuntimeError('reference must be clean at the pinned BasicSwap commit')
    if importlib.metadata.version('coincurve') != '21.0.4':
        raise RuntimeError('actual interface differential requires pinned BasicSwap coincurve21.0.4 fork')

    provenance = json.loads(importlib.metadata.distribution('coincurve').read_text('direct_url.json') or '{}')
    archive = provenance.get('archive_info', {})
    if archive.get('hashes', {}).get('sha256') != COINCURVE_SHA256:
        raise RuntimeError('coincurve installation does not attest the pinned upstream source archive')

    def audit(event, _arguments):
        if event in ('socket.connect', 'socket.bind'):
            raise RuntimeError('public graph differential forbids network access')
    sys.addaudithook(audit)
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(ref))
    logging.disable(logging.CRITICAL)
    from coincurve import PrivateKey
    from basicswap.interface.ltc.ltc import LTCInterface
    from basicswap.protocols.xmr_swap_1 import XmrSwapInterface
    from basicswap.contrib.test_framework.messages import COutPoint, CTxIn, CTxOut
    from basicswap.contrib.test_framework.script import SegwitV0SignatureHash, SIGHASH_ALL
    from basicswap.util.logging import BSXLogger

    settings = dict(rpcport=0, rpcauth='none', blocks_confirmed=1,
                    conf_target=1, use_segwit=True, connection_type='rpc')
    ci = LTCInterface(settings, 'regtest')
    ci._log = BSXLogger('public-graph-differential')
    # Full actual interface, with only forbidden external calls replaced.
    def forbidden(*_args, **_kwargs):
        raise RuntimeError('unexpected wallet or daemon call in pure graph lane')
    ci.rpc = ci.rpc_wallet = ci.rpc_wallet_mweb = forbidden
    protocol = XmrSwapInterface()
    checks = 0

    def invoke(request, valid=True):
        nonlocal checks
        result = subprocess.run([str(binary)], input=json.dumps(request), text=True, capture_output=True, timeout=10)
        if (result.returncode == 0) != valid:
            raise RuntimeError('Rust public graph acceptance disagrees with expected result')
        checks += 1
        return json.loads(result.stdout) if valid else None

    for vector, (delay, rate) in enumerate((d, r) for d in (1, 17, 65535, (1 << 22) | 1, (1 << 22) | 15, (1 << 22) | 65535)
                                         for r in (1, 7, 1000, 1013, 2500, 59999, 10_000_000)):
        # Secrets exist only transiently inside these constructors. Only public
        # points are retained, sent over child stdin, or returned by this runner.
        leader = PrivateKey().public_key.format()
        follower = PrivateKey().public_key.format()
        destination_l = bytes([11]) * 20
        destination_f = bytes([12]) * 20
        amount = 10_000_000 + vector
        lock_script = protocol.genScriptLockTxScript(ci, leader, follower)
        lock = ci.loadTx(ci.createSCLockTx(amount, lock_script), allow_witness=False)
        lock.vin.append(CTxIn(COutPoint(12345 + vector, 1), nSequence=0xfffffffe))
        # Both zero and nonzero lock output positions must link correctly.
        if vector % 2:
            lock.vout.insert(0, CTxOut(1000, ci.getScriptForPubkeyHash(bytes([13]) * 20)))
        lock_bytes = lock.serialize()
        refund, refund_script, refund_value = ci.createSCLockRefundTx(
            lock_bytes, lock_script, leader, follower, delay, delay, rate)
        refund_spend = ci.createSCLockRefundSpendTx(refund, refund_script, destination_l, rate)
        swipe = ci.createSCLockRefundSpendToFTx(refund, refund_script, destination_f, rate)
        claim = ci.createSCLockSpendTx(lock_bytes, lock_script, destination_f, rate,
                                     tx_lock_refund_bytes=refund)
        txs = [refund, refund_spend, swipe, claim]
        scripts = [lock_script, refund_script, refund_script, lock_script]
        values = [amount, refund_value, refund_value, amount]
        sighashes = [SegwitV0SignatureHash(script, ci.loadTx(tx), 0, SIGHASH_ALL, value).hex()
                     for tx, script, value in zip(txs, scripts, values)]
        request = dict(lock=lock_bytes.hex(), leader=leader.hex(), follower=follower.hex(), amount=amount,
                       lock1=delay, lock2=delay, fee_rate=rate,
                       leader_destination=destination_l.hex(), follower_destination=destination_f.hex())
        expected = dict(lock_script=lock_script.hex(), refund_script=refund_script.hex(),
                        templates=[tx.hex() for tx in txs], sighashes=sighashes)
        actual = invoke(request)
        if actual != expected:
            raise RuntimeError(f'constructor or BIP143 bytes disagree for public vector {vector}')
        # Feed the actual upstream graph through Rust's strict validator too.
        invoke(dict(request, templates=expected['templates']))
        # Feed Rust constructor outputs through actual upstream validators.
        lock_id, lock_vout = ci.verifySCLockTx(lock_bytes, lock_script, amount, leader, follower, rate, False)
        refund_id, _, refund_vout = ci.verifySCLockRefundTx(
            bytes.fromhex(actual['templates'][0]), lock_bytes, refund_script, lock_id,
            lock_vout, delay, lock_script, leader, follower, delay, amount, rate)
        ci.verifySCLockRefundSpendTx(bytes.fromhex(actual['templates'][1]), refund, refund_id,
                                    refund_script, leader, refund_vout, refund_value, rate)
        ci.verifySCLockSpendTx(bytes.fromhex(actual['templates'][3]), lock_bytes, lock_script,
                              destination_f, rate, tx_lock_refund_bytes=refund)
        checks += 4
        # Alter all templates. Exact equality rejects every changed field, even
        # where upstream delegates a check to its caller or has no swipe checker.
        for child_index in range(4):
            for field in ('version', 'locktime', 'prevout', 'sequence', 'destination', 'fee', 'output_count'):
                changed = ci.loadTx(txs[child_index])
                if field == 'version': changed.nVersion = 1
                elif field == 'locktime': changed.nLockTime = 1
                elif field == 'prevout': changed.vin[0].prevout.n += 1
                elif field == 'sequence': changed.vin[0].nSequence ^= 1
                elif field == 'destination': changed.vout[0].scriptPubKey = ci.getScriptForPubkeyHash(bytes([14]) * 20)
                elif field == 'fee': changed.vout[0].nValue += 1
                else: changed.vout.append(copy.deepcopy(changed.vout[0]))
                templates = expected['templates'].copy()
                templates[child_index] = changed.serialize().hex()
                invoke(dict(request, templates=templates), valid=False)
        # Public graph validation binds each independent negotiated input.
        for alteration in ('leader', 'follower', 'roles', 'leader_destination', 'follower_destination',
                           'amount', 'fee_rate', 'lock1', 'lock2'):
            changed = dict(request, templates=expected['templates'])
            if alteration in ('leader', 'follower'):
                point = bytearray.fromhex(changed[alteration])
                point[0] ^= 1
                changed[alteration] = point.hex()
            elif alteration == 'roles':
                changed['leader'], changed['follower'] = changed['follower'], changed['leader']
            elif alteration.endswith('destination'):
                changed[alteration] = (bytes([15]) * 20).hex()
            elif alteration == 'fee_rate':
                changed[alteration] = rate + 1000
            else:
                changed[alteration] += 1
            invoke(changed, valid=False)
        # Missing/duplicate lock output and duplicate/null funding references.
        for alteration in ('missing', 'duplicate_output', 'duplicate_input', 'null_input'):
            changed = ci.loadTx(lock_bytes)
            if alteration == 'missing': changed.vout[lock_vout].nValue -= 1
            elif alteration == 'duplicate_output': changed.vout.append(copy.deepcopy(changed.vout[lock_vout]))
            elif alteration == 'duplicate_input': changed.vin.append(copy.deepcopy(changed.vin[0]))
            else: changed.vin[0].prevout = COutPoint(0, 0xffffffff)
            invoke(dict(request, lock=changed.serialize().hex()), valid=False)
    print(f'BasicSwap {REFERENCE}: {checks} actual-LTCInterface public graph checks passed; no chain or funding validation.')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('Actual LTCInterface public graph differential failed; no input data emitted.', file=sys.stderr)
        raise
