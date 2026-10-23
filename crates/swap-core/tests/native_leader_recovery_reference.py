#!/usr/bin/env python3
"""Fixed synthetic recovery reference. Only public messages and hashes cross pipes.

Reference-only signing shares are reconstructed from the documented fixture stream
inside this isolated process. No caller secrets, wallet inputs or product fallback.
No completed signature, full signed transaction, scalar or exception dump is output.
"""
import argparse
import hashlib
import hmac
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


FIELDS = {
    'schema', 'kind', 'wire', 'bid', 'kal', 'kaf', 'y', 'lock_unsigned',
    'refund_unsigned', 'spend_unsigned', 'lock_script', 'refund_script',
    'leader_refund_signature', 'refund_message', 'spend_message', 'amount',
    'refund_amount', 'refund_sha256', 'refund_spend_sha256', 'prepared_sha256',
    'funding_ready',
}
ORDER = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141


def validate_fields(values):
    need(type(values) is dict and set(values) == FIELDS,
         'fixed_public_fields_differ')
    need(values['schema'] == 1
         and values['kind'] == 'fixed_synthetic_leader_recovery_public_digests'
         and values['funding_ready'] is False, 'fixed_public_scope_differs')


def fixed_reference_keys():
    # Fixture Rng hashes BE counter words. Leader counter starts at10000;
    # first signing draw and first of two bounded share candidates follow.
    signing = hashlib.sha256((10001).to_bytes(8, 'big')).digest()
    spend = bytearray(hashlib.sha256((10002).to_bytes(8, 'big')).digest())
    spend[0] &= 15
    need(0 < int.from_bytes(signing, 'big') < ORDER, 'fixed_signing_range')
    need(65536 <= int.from_bytes(spend, 'big') < 2**252, 'fixed_share_range')
    return signing, bytes(spend)


def plain_reference(key, message, private_key_type):
    # Independent stdlib RFC6979 with explicitly reduced message, one signature.
    reduced = (int.from_bytes(message, 'big') % ORDER).to_bytes(32, 'big')
    value, state = b'\x01' * 32, b'\x00' * 32
    mac = lambda k, data: hmac.new(k, data, hashlib.sha256).digest()
    state = mac(state, value + b'\x00' + key + reduced)
    value = mac(state, value)
    state = mac(state, value + b'\x01' + key + reduced)
    value = mac(state, value)
    for _ in range(1024):
        value = mac(state, value)
        nonce = int.from_bytes(value, 'big')
        if 0 < nonce < ORDER:
            break
        state = mac(state, value + b'\x00')
        value = mac(state, value)
    else:
        raise Refusal('fixed_plain_nonce_rejected')
    point = private_key_type(nonce.to_bytes(32, 'big')).public_key.format(False)
    r = int.from_bytes(point[1:33], 'big') % ORDER
    scalar = ((int.from_bytes(reduced, 'big') + r * int.from_bytes(key, 'big'))
              * pow(nonce, -1, ORDER)) % ORDER
    need(r != 0 and scalar != 0, 'fixed_plain_scalar_invalid')
    scalar = min(scalar, ORDER - scalar)

    def der_integer(n):
        raw = n.to_bytes((n.bit_length() + 7) // 8, 'big')
        if raw[0] & 128:
            raw = b'\x00' + raw
        return b'\x02' + bytes([len(raw)]) + raw

    body = der_integer(r) + der_integer(scalar)
    return b'\x30' + bytes([len(body)]) + body + b'\x01'


def field_guard_regression():
    valid = dict.fromkeys(FIELDS)
    valid.update(schema=1, kind='fixed_synthetic_leader_recovery_public_digests',
                 funding_ready=False)
    validate_fields(valid)
    for forbidden_field in ('completed_signature', 'signed_transaction',
                            'witness', 'share', 'seed'):
        invalid = dict(valid)
        invalid[forbidden_field] = 'PRIVATE_CANARY'
        try:
            validate_fields(invalid)
        except Refusal:
            continue
        raise Refusal('forbidden_field_guard_failed')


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
        ['git', '-C', str(reference), 'rev-parse', 'HEAD'], text=True, timeout=5, stderr=subprocess.DEVNULL)
    need(head.strip() == REFERENCE, 'stock_source_commit_differs')
    dirty = subprocess.check_output(
        ['git', '-C', str(reference), 'status', '--porcelain'], text=True, timeout=5, stderr=subprocess.DEVNULL)
    need(not dirty, 'stock_source_dirty')
    need(importlib.metadata.version('coincurve') == '21.0.4',
         'coincurve_version_differs')
    provenance = json.loads(
        importlib.metadata.distribution('coincurve').read_text('direct_url.json') or '{}')
    archive_sha = provenance.get('archive_info', {}).get('hashes', {}).get('sha256')
    need(archive_sha == COINCURVE_SHA, 'coincurve_archive_provenance_differs')
    logging.disable(logging.CRITICAL)
    sys.path.insert(0, str(reference))
    from coincurve import _libsecp256k1, PrivateKey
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
    field_guard_regression()
    validate_fields(values)
    data = {key: bytes.fromhex(value) for key, value in values.items()
            if isinstance(value, str) and key != 'kind'}
    need(data['wire'][0] == 8, 'stock_msg3_kind_differs')
    decoded = XmrBidLockTxSigsMessage()
    decoded.from_bytes(data['wire'][1:])
    need(decoded.bid_msg_id == data['bid'], 'stock_bid_differs')
    follower_refund = decoded.af_lock_refund_tx_sig
    adaptor = decoded.af_lock_refund_spend_tx_esig
    signing, spend = fixed_reference_keys()
    need(PrivateKey(signing).public_key.format() == data['kal'],
         'fixed_signer_public_differs')
    need(PrivateKey(spend).public_key.format() == data['y'],
         'fixed_recipient_public_differs')
    settings = dict(rpcport=0, rpcauth='none', blocks_confirmed=1,
                    conf_target=1, use_segwit=True, connection_type='rpc')
    ci = LTCInterface(settings, 'regtest')
    ci._log = BSXLogger('synthetic-recovery-reference')
    ci.rpc = ci.rpc_wallet = ci.rpc_wallet_mweb = forbidden
    for tx, script, amount, expected in [
            ('refund_unsigned', 'lock_script', values['amount'], 'refund_message'),
            ('spend_unsigned', 'refund_script', values['refund_amount'], 'spend_message')]:
        actual = SegwitV0SignatureHash(data[script], ci.loadTx(data[tx]), 0,
                                      SIGHASH_ALL, amount)
        need(actual == data[expected], 'stock_graph_sighash_differs')
    need(ci.verifyTxOtVES(data['spend_unsigned'], adaptor, data['kaf'],
                         data['y'], 0, data['refund_script'], values['refund_amount']),
         'stock_adaptor_refused')
    completed = ci.decryptOtVES(spend, adaptor)
    leader_spend = plain_reference(signing, data['spend_message'], PrivateKey)
    for tx, signature, key, script, amount in [
            ('refund_unsigned', data['leader_refund_signature'], data['kal'],
             'lock_script', values['amount']),
            ('refund_unsigned', follower_refund, data['kaf'],
             'lock_script', values['amount']),
            ('spend_unsigned', leader_spend, data['kal'],
             'refund_script', values['refund_amount']),
            ('spend_unsigned', completed, data['kaf'],
             'refund_script', values['refund_amount'])]:
        need(9 <= len(signature) <= 72, 'signature_size_invalid')
        need(ci.verifyTxSig(data[tx], signature, key, 0, data[script], amount),
             'stock_recovery_signature_refused')
        need(not ci.verifyTxSig(data[tx], signature[:-1] + b'\x02', key, 0,
                                data[script], amount), 'wrong_hashtype_accepted')
    need(len(follower_refund) == 72, 'fixed_high_r_boundary_differs')
    refund_stack = [b'', data['leader_refund_signature'], follower_refund,
                    data['lock_script']]
    spend_stack = [b'', leader_spend, completed, b'\x01', data['refund_script']]
    signed_refund = ci.setTxSignature(data['refund_unsigned'], refund_stack)
    signed_spend = ci.setTxSignature(data['spend_unsigned'], spend_stack)
    for signed, unsigned, stack, expected in [
            (signed_refund, data['refund_unsigned'], refund_stack, data['refund_sha256']),
            (signed_spend, data['spend_unsigned'], spend_stack, data['refund_spend_sha256'])]:
        tx = ci.loadTx(signed)
        need(tx.serialize_without_witness() == unsigned, 'unsigned_graph_changed')
        need(tx.wit.vtxinwit[0].scriptWitness.stack == stack, 'witness_placement_differs')
        need(hashlib.sha256(signed).digest() == expected, 'recovery_digest_differs')
    prepared = hashlib.sha256(b'Smirk/native-leader/recovery-prepared/v1\x00'
                              + hashlib.sha256(signed_refund).digest()
                              + hashlib.sha256(signed_spend).digest()).digest()
    need(prepared == data['prepared_sha256'], 'prepared_digest_differs')
    print(json.dumps({
        'ok': True, 'stock_commit': REFERENCE,
        'binary_sha256': sha(binary),
        'loaded_library_sha256': sha(Path(_libsecp256k1.__file__)),
        'public_packet_sha256': hashlib.sha256(child.stdout).hexdigest(),
        'fixed_reference_public_points_match': True,
        'all_four_stock_signatures_verified': True,
        'witness_stacks_and_stripped_graph_verified': True,
        'signed_transaction_digests_match': True, 'prepared_digest_verified': True,
        'wrong_hashtypes_refused': True, 'forbidden_packet_fields_refused': True,
        'actual_follower_refund_signature_bytes': len(follower_refund),
        'signed_transaction_output': False, 'completed_signature_output': False,
        'network': False, 'funding_ready': False,
    }, sort_keys=True))



if __name__ == '__main__':
    try:
        main()
    except Refusal as error:
        print(json.dumps({'ok': False, 'cause': str(error)}))
        sys.exit(1)
    except Exception:
        print(json.dumps({'ok': False, 'cause': 'fixed_recovery_reference_failed'}))
        sys.exit(1)
