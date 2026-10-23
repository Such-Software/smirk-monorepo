#!/usr/bin/env python3
"""Fixed synthetic leader public proof/refund checks with actual pinned stock.

No private shares, daemon, wallet, completed refund or chain-validity claim.
The other participant's witness item is a size-only zero placeholder.
"""
import argparse
import hashlib
import importlib.metadata
import json
import logging
from pathlib import Path
import resource
import signal
import subprocess
import sys

sys.dont_write_bytecode = True
REFERENCE = '277b46b0278f1cc76199f7e847988647a1b36e38'
COINCURVE_SHA = '5a96faeeaf202c69ec8c1807086d5139541048dddf8b7f19a144ea9100a2f0be'


class Refusal(Exception):
    pass


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Refusal('invalid_public_arguments')


def need(value, cause):
    if not value:
        raise Refusal(cause)


def forbidden(*args, **kwargs):
    raise Refusal('wallet_or_daemon_forbidden')


def audit(event, args):
    if event in ('socket.connect', 'socket.bind', 'socket.getaddrinfo'):
        raise Refusal('network_forbidden')


def deadline(*args):
    raise Refusal('public_reference_deadline')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = Parser(description=__doc__)
    parser.add_argument('--reference', type=Path, required=True)
    parser.add_argument('--binary', type=Path, required=True)
    args = parser.parse_args()
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    signal.signal(signal.SIGALRM, deadline)
    signal.alarm(30)
    sys.addaudithook(audit)
    reference = args.reference.resolve()
    binary = args.binary.resolve()
    head = subprocess.check_output(
        ['git', '-C', str(reference), 'rev-parse', 'HEAD'], text=True, timeout=5)
    need(head.strip() == REFERENCE, 'stock_source_commit_differs')
    dirty = subprocess.check_output(
        ['git', '-C', str(reference), 'status', '--porcelain'], text=True, timeout=5)
    need(not dirty, 'stock_source_dirty')
    need(importlib.metadata.version('coincurve') == '21.0.4',
         'coincurve_version_differs')
    provenance = json.loads(
        importlib.metadata.distribution('coincurve').read_text('direct_url.json') or '{}')
    archive_sha = provenance.get('archive_info', {}).get('hashes', {}).get('sha256')
    need(archive_sha == COINCURVE_SHA, 'coincurve_archive_provenance_differs')
    logging.disable(logging.CRITICAL)
    sys.path.insert(0, str(reference))
    from coincurve.dleag import dleag_verify
    from coincurve import _libsecp256k1
    from basicswap.interface.ltc.ltc import LTCInterface
    from basicswap.util.logging import BSXLogger
    from basicswap.contrib.test_framework.script import SegwitV0SignatureHash, SIGHASH_ALL

    # This exact fixed binary bounds its output. The post-capture size assertion
    # is not a general-purpose streaming memory limit for arbitrary executables.
    child = subprocess.run(
        [str(binary), '--stock-public'], capture_output=True, timeout=20)
    need(child.returncode == 0 and len(child.stdout) <= 256 * 1024,
         'fixed_native_public_fixture_refused')
    values = json.loads(child.stdout)
    fields = {
        'proof', 'leader', 'follower', 'lock', 'refund', 'refund_spend',
        'lock_script', 'refund_script', 'signature', 'amount', 'fee_rate',
        'delay', 'leader_destination', 'sighash',
    }
    need(set(values) == fields, 'fixed_public_fields_differ')
    data = {key: bytes.fromhex(value) for key, value in values.items()
            if isinstance(value, str)}
    need(len(data['proof']) == 48893 and dleag_verify(data['proof']),
         'stock_public_proof_refused')
    settings = dict(rpcport=0, rpcauth='none', blocks_confirmed=1,
                    conf_target=1, use_segwit=True, connection_type='rpc')
    ci = LTCInterface(settings, 'regtest')
    ci._log = BSXLogger('synthetic-leader-public')
    ci.rpc = ci.rpc_wallet = ci.rpc_wallet_mweb = forbidden
    lock_id, lock_vout = ci.verifySCLockTx(
        data['lock'], data['lock_script'], values['amount'], data['leader'],
        data['follower'], values['fee_rate'], False)
    refund_id, _, refund_vout = ci.verifySCLockRefundTx(
        data['refund'], data['lock'], data['refund_script'], lock_id, lock_vout,
        values['delay'], data['lock_script'], data['leader'], data['follower'],
        values['delay'], values['amount'], values['fee_rate'])
    refund = ci.loadTx(data['refund'])
    refund_value = refund.vout[refund_vout].nValue
    ci.verifySCLockRefundSpendTx(
        data['refund_spend'], data['refund'], refund_id, data['refund_script'],
        data['leader'], refund_vout, refund_value, values['fee_rate'])
    sighash = SegwitV0SignatureHash(
        data['lock_script'], refund, 0, SIGHASH_ALL, values['amount'])
    need(sighash == data['sighash'], 'stock_sighash_differs')
    need(len(data['signature']) == 72, 'fixed_high_R_72_byte_case_required')
    need(ci.verifyTxSig(data['refund'], data['signature'], data['leader'], 0,
                        data['lock_script'], values['amount']),
         'stock_plain_refund_signature_refused')
    wrong_type = data['signature'][:-1] + b'\x02'
    need(not ci.verifyTxSig(data['refund'], wrong_type, data['leader'], 0,
                            data['lock_script'], values['amount']),
         'wrong_hashtype_accepted')
    size_only_witness = [b'', data['signature'], bytes(72), data['lock_script']]
    sized = ci.loadTx(ci.setTxSignature(data['refund'], size_only_witness))
    vsize = ci.getTxVSize(sized)
    fee = values['amount'] - refund_value
    need(fee == (vsize * values['fee_rate'] + 999) // 1000,
         'graph_witness_fee_budget_differs')
    print(json.dumps({
        'ok': True,
        'stock_commit': REFERENCE,
        'binary_sha256': sha(binary),
        'loaded_library_sha256': sha(Path(_libsecp256k1.__file__)),
        'public_packet_sha256': hashlib.sha256(child.stdout).hexdigest(),
        'proof_verified': True,
        'graph_verified': True,
        'plain_signature_verified': True,
        'high_R_signature_bytes': 72,
        'wrong_hashtype_refused': True,
        'refund_size_only_vbytes': vsize,
        'refund_fee_atoms': fee,
        'other_witness_item': '72 zero bytes, sizing only',
        'complete_signed_refund': False,
        'network': False,
        'funding_ready': False,
    }, sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except Refusal as error:
        print(json.dumps({'ok': False, 'cause': str(error)}))
        sys.exit(1)
    except Exception:
        print(json.dumps({'ok': False, 'cause': 'fixed_public_stock_verification_failed'}))
        sys.exit(1)
