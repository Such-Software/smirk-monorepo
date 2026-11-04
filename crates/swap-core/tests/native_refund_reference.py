#!/usr/bin/env python3
"""Fixed synthetic MSG3 decoder and public signature checks with pinned stock.

No private shares, daemon, wallet, completed refund or chain-validity claim.
No private completion witness or completed adaptor signature is emitted.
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
    from coincurve import _libsecp256k1
    from basicswap.interface.ltc.ltc import LTCInterface
    from basicswap.util.logging import BSXLogger
    from basicswap.messages_npb import XmrBidLockTxSigsMessage
    from basicswap.contrib.test_framework.script import SegwitV0SignatureHash, SIGHASH_ALL

    # This exact fixed binary bounds its output. The post-capture size assertion
    # is not a general-purpose streaming memory limit for arbitrary executables.
    child = subprocess.run(
        [str(binary), '--stock-public'], capture_output=True, timeout=20)
    need(child.returncode == 0 and len(child.stdout) <= 256 * 1024,
         'fixed_native_public_fixture_refused')
    values = json.loads(child.stdout)
    fields = {
        'schema', 'kind', 'wire', 'bid', 'kaf', 'kal', 'y', 'refund',
        'refund_spend', 'lock_script', 'refund_script', 'amount',
        'refund_amount', 'plain_message', 'adaptor_message', 'adaptor',
        'plain', 'completion_extraction_both_signs', 'financial_authority',
    }
    need(set(values) == fields, 'fixed_public_fields_differ')
    need(values['kind'] == 'fixed_synthetic_msg3_public'
         and values['financial_authority'] is False, 'fixed_public_scope_differs')
    data = {key: bytes.fromhex(value) for key, value in values.items()
            if isinstance(value, str) and key != 'kind'}
    need(data['wire'][0] == 8, 'stock_msg3_kind_differs')
    decoded = XmrBidLockTxSigsMessage()
    decoded.from_bytes(data['wire'][1:])
    need(decoded.bid_msg_id == data['bid']
         and decoded.af_lock_refund_spend_tx_esig == data['adaptor']
         and decoded.af_lock_refund_tx_sig == data['plain'],
         'stock_msg3_fields_differ')
    settings = dict(rpcport=0, rpcauth='none', blocks_confirmed=1,
                    conf_target=1, use_segwit=True, connection_type='rpc')
    ci = LTCInterface(settings, 'regtest')
    ci._log = BSXLogger('synthetic-refund-public')
    ci.rpc = ci.rpc_wallet = ci.rpc_wallet_mweb = forbidden
    need(ci.verifyTxSig(data['refund'], data['plain'], data['kaf'], 0,
                        data['lock_script'], values['amount']),
         'stock_plain_refund_signature_refused')
    need(ci.verifyTxOtVES(data['refund_spend'], data['adaptor'], data['kaf'],
                         data['y'], 0, data['refund_script'], values['refund_amount']),
         'stock_refund_adaptor_refused')
    for tx, script, amount, expected in [
            ('refund', 'lock_script', values['amount'], 'plain_message'),
            ('refund_spend', 'refund_script', values['refund_amount'], 'adaptor_message')]:
        actual = SegwitV0SignatureHash(data[script], ci.loadTx(data[tx]), 0,
                                      SIGHASH_ALL, amount)
        need(actual == data[expected], 'stock_graph_sighash_differs')
    need(len(data['plain']) == 72, 'fixed_high_r_boundary_differs')
    wrong = data['plain'][:-1] + b'\x02'
    need(not ci.verifyTxSig(data['refund'], wrong, data['kaf'], 0,
                            data['lock_script'], values['amount']),
         'wrong_hashtype_accepted')
    need(values['completion_extraction_both_signs'] is True,
         'native_transient_oracle_missing')
    print(json.dumps({
        'ok': True, 'stock_commit': REFERENCE,
        'binary_sha256': sha(binary),
        'loaded_library_sha256': sha(Path(_libsecp256k1.__file__)),
        'public_packet_sha256': hashlib.sha256(child.stdout).hexdigest(),
        'actual_stock_msg3_decoded': True, 'plain_signature_verified': True,
        'adaptor_signature_verified': True, 'graph_sighashes_verified': True,
        'wrong_hashtype_refused': True, 'actual_plain_signature_bytes': 72,
        'transient_native_completion_extraction_both_signs': True,
        'complete_signed_refund': False, 'network': False, 'funding_ready': False,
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
