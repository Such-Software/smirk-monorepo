#!/usr/bin/env python3
"""Pinned stock verification of a signature-free public graph from the live fixture.

Only bounded DLEAG/public keys, witness-free unsigned transactions, scripts,
sighashes and expiry metadata enter. No signatures, adaptors, private keys or completed
recovery transactions are accepted. Expiry verification covers Accept and MSG3
transport expiration only. Output contains fixed status and digests.
"""
import argparse
import hashlib
import importlib.metadata
import json
import logging
from pathlib import Path
import re
import resource
import signal
import subprocess
import sys
import time

sys.dont_write_bytecode = True
REFERENCE = '277b46b0278f1cc76199f7e847988647a1b36e38'
COINCURVE_SHA = '5a96faeeaf202c69ec8c1807086d5139541048dddf8b7f19a144ea9100a2f0be'
MAX_INPUT = 128 * 1024
HEX_FIELDS = {
    'proof': (48893, 48893), 'leader': (33, 33), 'follower': (33, 33),
    'encryption': (33, 33), 'graph_digest': (32, 32), 'lock': (10, 32768),
    'refund': (10, 32768), 'refund_spend': (10, 32768),
    'lock_script': (1, 10000), 'refund_script': (1, 10000),
    'refund_sighash': (32, 32), 'spend_sighash': (32, 32),
}
INTEGER_FIELDS = {'amount', 'fee_rate', 'delay', 'now', 'accept_expires', 'msg3_sent', 'msg3_expires'}
FIELDS = set(HEX_FIELDS) | INTEGER_FIELDS | {'schema', 'kind', 'funding_ready'}


class Refusal(Exception):
    pass


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Refusal('reference_arguments')


def need(value, cause):
    if not value:
        raise Refusal(cause)


def forbidden(*args, **kwargs):
    raise Refusal('wallet_or_daemon_forbidden')


def audit(event, args):
    if event in ('socket.connect', 'socket.bind', 'socket.getaddrinfo'):
        raise Refusal('network_forbidden')


def deadline(*args):
    raise Refusal('reference_deadline')


def unique(pairs):
    result = {}
    for key, value in pairs:
        need(key not in result, 'duplicate_public_field')
        result[key] = value
    return result


def read_public():
    raw = sys.stdin.buffer.read(MAX_INPUT + 1)
    need(0 < len(raw) <= MAX_INPUT, 'public_input_bound')
    try:
        values = json.loads(raw.decode('utf8'), object_pairs_hook=unique)
    except (ValueError, UnicodeError, RecursionError):
        raise Refusal('public_json_encoding') from None
    need(type(values) is dict and set(values) == FIELDS, 'public_schema')
    need(type(values['schema']) is int and values['schema'] == 1
         and values['kind'] == 'owned_leader_continuation_public_graph'
         and values['funding_ready'] is False, 'public_scope')
    for key in INTEGER_FIELDS:
        need(type(values[key]) is int and 0 <= values[key] <= 9007199254740991, 'public_integer')
    need(0 < values['amount'] <= 8400000000000000 and 0 < values['fee_rate'] <= 10000000
         and 0 < values['delay'] <= 0xffffffff, 'public_terms')
    data = {}
    for key, (minimum, maximum) in HEX_FIELDS.items():
        value = values[key]
        need(type(value) is str and minimum * 2 <= len(value) <= maximum * 2
             and re.fullmatch(r'(?:[0-9a-f]{2})+', value), 'public_encoding')
        data[key] = bytes.fromhex(value)
    return raw, values, data


def current(values):
    now = int(time.time())
    need(values['msg3_sent'] <= values['now'] <= now
         and now < min(values['accept_expires'], values['msg3_expires']), 'peer_expired')


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def main():
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    signal.signal(signal.SIGALRM, deadline)
    signal.alarm(30)
    sys.addaudithook(audit)
    # Bounds and the closed field schema precede reference loading or verification.
    raw, values, data = read_public()
    parser = Parser(description=__doc__)
    parser.add_argument('--reference', type=Path, required=True)
    args = parser.parse_args()
    reference = args.reference.resolve()
    need(subprocess.check_output(['git', '-C', str(reference), 'rev-parse', 'HEAD'],
                                 text=True, timeout=5, stderr=subprocess.DEVNULL).strip() == REFERENCE, 'reference_source_differs')
    need(not subprocess.check_output(['git', '-C', str(reference), 'status', '--porcelain'],
                                     text=True, timeout=5, stderr=subprocess.DEVNULL), 'reference_source_dirty')
    need(importlib.metadata.version('coincurve') == '21.0.4', 'reference_library_version')
    provenance = json.loads(importlib.metadata.distribution('coincurve').read_text('direct_url.json') or '{}')
    need(provenance.get('archive_info', {}).get('hashes', {}).get('sha256') == COINCURVE_SHA,
         'reference_library_provenance')
    current(values)
    logging.disable(logging.CRITICAL)
    sys.path.insert(0, str(reference))
    from coincurve import _libsecp256k1
    from coincurve.dleag import dleag_verify
    from basicswap.interface.ltc.ltc import LTCInterface
    from basicswap.util.logging import BSXLogger
    from basicswap.contrib.test_framework.script import SegwitV0SignatureHash, SIGHASH_ALL
    need(data['proof'][:33] == data['encryption'] and dleag_verify(data['proof']), 'stock_dleag_refused')
    ci = LTCInterface(dict(rpcport=0, rpcauth='none', blocks_confirmed=1,
                          conf_target=1, use_segwit=True, connection_type='rpc'), 'regtest')
    ci._log = BSXLogger('synthetic-owned-continuation-public')
    ci.rpc = ci.rpc_wallet = ci.rpc_wallet_mweb = forbidden
    transactions = [ci.loadTx(data[name]) for name in ('lock', 'refund', 'refund_spend')]
    for index, tx in enumerate(transactions):
        need(tx.nVersion == 2 and tx.nLockTime == 0 and 1 <= len(tx.vin) <= 256
             and all(not item.scriptSig for item in tx.vin)
             and all(not item.scriptWitness.stack for item in tx.wit.vtxinwit)
             and tx.serialize_without_witness() == data[('lock', 'refund', 'refund_spend')[index]],
             'graph_not_unsigned')
        need((index == 0 and 1 <= len(tx.vout) <= 2)
             or (index > 0 and len(tx.vin) == 1 and len(tx.vout) == 1), 'graph_shape')
    lock_id, lock_vout = ci.verifySCLockTx(data['lock'], data['lock_script'], values['amount'],
                                        data['leader'], data['follower'], values['fee_rate'], False)
    refund_id, _, refund_vout = ci.verifySCLockRefundTx(
        data['refund'], data['lock'], data['refund_script'], lock_id, lock_vout,
        values['delay'], data['lock_script'], data['leader'], data['follower'],
        values['delay'], values['amount'], values['fee_rate'])
    refund_value = transactions[1].vout[refund_vout].nValue
    ci.verifySCLockRefundSpendTx(data['refund_spend'], data['refund'], refund_id,
                                data['refund_script'], data['leader'], refund_vout,
                                refund_value, values['fee_rate'])
    refund_hash = SegwitV0SignatureHash(data['lock_script'], transactions[1], 0, SIGHASH_ALL, values['amount'])
    spend_hash = SegwitV0SignatureHash(data['refund_script'], transactions[2], 0, SIGHASH_ALL, refund_value)
    need(refund_hash == data['refund_sighash'] and spend_hash == data['spend_sighash'], 'stock_sighash_differs')
    current(values)
    print(json.dumps(dict(ok=True, stock_commit=REFERENCE, loaded_library_sha256=digest(_libsecp256k1.__file__),
                          packet_sha256=hashlib.sha256(raw).hexdigest(), graph_digest=data['graph_digest'].hex(),
                          proof_sha256=hashlib.sha256(data['proof']).hexdigest(),
                          leader_sha256=hashlib.sha256(data['leader']).hexdigest(),
                          follower_sha256=hashlib.sha256(data['follower']).hexdigest(),
                          dleag_verified=True, graph_verified=True, witness_free=True, expiry_verified=True,
                          external_signature_verification=False, completed_recovery=False, funding_ready=False,
                          network=False), sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except Refusal as error:
        print(json.dumps(dict(ok=False, cause=str(error)), sort_keys=True))
        sys.exit(1)
    except Exception as error:
        classes = {'OSError', 'FileNotFoundError', 'PermissionError', 'TimeoutError', 'SubprocessError',
                   'CalledProcessError', 'TimeoutExpired', 'ModuleNotFoundError', 'ImportError', 'ValueError'}
        cause = type(error).__name__ if type(error).__name__ in classes else 'reference_verification_refused'
        print(json.dumps(dict(ok=False, cause=cause), sort_keys=True))
        sys.exit(1)
