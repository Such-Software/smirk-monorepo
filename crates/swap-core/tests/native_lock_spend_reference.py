#!/usr/bin/env python3
"""Fixed synthetic V6 math reference, public inputs and digest outputs only.

All reference secrets derive internally from documented fixed test counters.
No wallet input, producer bytes, completed pair, witness or exception dump exits.
B2 parent/route fields are supplied context, not independently authenticated here.
"""
import argparse
import hashlib
import hmac
import importlib.metadata
import json
import logging
from pathlib import Path
import resource
import selectors
import signal
import subprocess
import sys
import time

sys.dont_write_bytecode = True
REFERENCE = '277b46b0278f1cc76199f7e847988647a1b36e38'
COINCURVE_SHA = '5a96faeeaf202c69ec8c1807086d5139541048dddf8b7f19a144ea9100a2f0be'
ORDER = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
DOMAIN = b'Smirk/BasicSwap/v7/ltc-wow-mainnet/stock196/statement/v2\0'
GRAPH_DOMAIN = b'Smirk/BasicSwap/v7/ltc-wow-mainnet/stock196/graph/v1\0'
COMPACT_MESSAGE = 'proof key owned for swap'
TX_FIELDS = ['unsigned_lock_hex', 'unsigned_refund_hex',
             'unsigned_refund_spend_hex', 'unsigned_swipe_hex', 'unsigned_claim_hex']
SCRIPT_FIELDS = ['lock_script_hex', 'refund_script_hex']
DIGEST_FIELDS = ['compact_sha256', 'adaptor_sha256', 'msg4_plaintext_sha256',
                 'prepared_sha256', 'candidate_ciphertext_sha256']
FIELDS = set(TX_FIELDS + SCRIPT_FIELDS + DIGEST_FIELDS + [
    'schema', 'kind', 'b2_hex', 'amount_from_atoms', 'amount_to_atoms',
    'fee_from_per_kvb', 'fee_to_atomic', 'leader_destination_hex',
    'follower_destination_hex', 'funding_ready'])


class Refusal(Exception):
    pass


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Refusal('invalid_public_arguments')


def need(value, cause):
    if not value:
        raise Refusal(cause)


def sha(data):
    return hashlib.sha256(data).digest()


def forbidden(*args, **kwargs):
    raise Refusal('wallet_or_daemon_forbidden')


def audit(event, args):
    if event in ('socket.connect', 'socket.bind', 'socket.getaddrinfo'):
        raise Refusal('network_forbidden')


def deadline(*args):
    raise Refusal('public_reference_deadline')


def unique(pairs):
    result = {}
    for key, value in pairs:
        need(key not in result, 'duplicate_public_field')
        result[key] = value
    return result


def bounded_child(binary):
    # Drain only bounded public stdout. Never forward child stderr or diagnostics.
    child = subprocess.Popen([str(binary), '--stock-public'],
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    out = bytearray()
    end = time.monotonic() + 30
    selector = selectors.DefaultSelector()
    selector.register(child.stdout, selectors.EVENT_READ)
    try:
        while True:
            need(time.monotonic() < end, 'fixed_fixture_deadline')
            if not selector.select(min(1, max(0, end - time.monotonic()))):
                continue
            chunk = child.stdout.read1(min(8192, 262145 - len(out)))
            if not chunk:
                break
            out.extend(chunk)
            need(len(out) <= 262144, 'public_packet_size')
        need(child.wait(timeout=max(.01, end - time.monotonic())) == 0,
             'fixed_fixture_refused')
        return json.loads(out, object_pairs_hook=unique)
    finally:
        selector.close()
        child.stdout.close()
        if child.poll() is None:
            child.kill()
            child.wait()


def validate(values):
    need(type(values) is dict and set(values) == FIELDS, 'public_fields_differ')
    need(type(values['schema']) is int and values['schema'] == 1
         and values['kind'] == 'fixed_v6_oracle_v1'
         and values['funding_ready'] is False, 'public_scope_differs')
    fixed = {'amount_from_atoms': 101000, 'amount_to_atoms': 50000000000,
             'fee_from_per_kvb': 1000, 'fee_to_atomic': 260000000}
    for key, expected in fixed.items():
        need(type(values[key]) is int and values[key] == expected,
             'fixed_graph_policy_differs')
    bounds = {key: 32768 for key in TX_FIELDS}
    bounds.update({key: 10000 for key in SCRIPT_FIELDS})
    bounds.update({key: 32 for key in DIGEST_FIELDS})
    bounds.update(b2_hex=448, leader_destination_hex=20, follower_destination_hex=20)
    data = {}
    for key, limit in bounds.items():
        value = values[key]
        need(type(value) is str and len(value) % 2 == 0
             and 0 < len(value) <= limit * 2
             and all(c in '0123456789abcdef' for c in value), 'canonical_public_hex')
        data[key] = bytes.fromhex(value)
    for key in DIGEST_FIELDS + ['b2_hex', 'leader_destination_hex', 'follower_destination_hex']:
        need(len(data[key]) == bounds[key], 'fixed_public_width')
    need(sum(len(data[key]) for key in TX_FIELDS + SCRIPT_FIELDS + ['b2_hex'])
         <= 114688, 'public_graph_aggregate_bound')
    need(data['leader_destination_hex'] == bytes([31]) * 20
         and data['follower_destination_hex'] == bytes([24]) * 20,
         'fixed_destinations_differ')
    return data


def nonce(key, message, extra=b''):
    # Independent RFC6979 HMAC expansion, one32-byte draw per candidate.
    reduced = (int.from_bytes(message, 'big') % ORDER).to_bytes(32, 'big')
    v, k = b'\x01' * 32, b'\x00' * 32
    mac = lambda key, data: hmac.new(key, data, hashlib.sha256).digest()
    for step in (0, 1):
        k = mac(k, v + bytes([step]) + key + reduced + extra)
        v = mac(k, v)
    for _ in range(1024):
        v = mac(k, v)
        candidate = int.from_bytes(v, 'big')
        k = mac(k, v + b'\0')
        v = mac(k, v)
        if 0 < candidate < ORDER:
            return candidate
    raise Refusal('fixed_nonce_exhausted')


def plain_components(key, message, private_key):
    n = nonce(key, message)
    point = private_key(n.to_bytes(32, 'big')).public_key.format(False)
    r = int.from_bytes(point[1:33], 'big') % ORDER
    raw_s = (pow(n, -1, ORDER) *
             (int.from_bytes(message, 'big') % ORDER + r * int.from_bytes(key, 'big'))) % ORDER
    need(r and raw_s, 'plain_scalar_invalid')
    effective = n if raw_s <= ORDER // 2 else (-n) % ORDER
    return r.to_bytes(32, 'big') + min(raw_s, ORDER - raw_s).to_bytes(32, 'big'), effective


def reference_components(data, private_key, public_key, ordinary_messages):
    b2 = data['b2_hex']
    need(b2.startswith(DOMAIN) and b2[57:61] == (7).to_bytes(4, 'big')
         and b2[61:64] == bytes([1, 1, 2]), 'b2_profile_differs')
    # Re-encode every field explicitly, preserving supplied context inputs.
    widths = [57, 4, 3, 32, 28, 28, 28, 33, 33, 32, 32, 8, 33, 33, 32, 32]
    at, parts = 0, []
    for width in widths:
        parts.append(b2[at:at + width])
        at += width
    need(at == 448 and b''.join(parts) == b2, 'b2_layout_differs')
    for point in (b2[180:213], b2[213:246], b2[318:351], b2[351:384]):
        need(public_key(point).format() == point, 'b2_point_noncanonical')
    need(b2[246:278] != b2[278:310] and int.from_bytes(b2[310:318], 'big') == 3600,
         'fixed_route_or_deadline_differs')
    key = sha((10001).to_bytes(8, 'big'))
    follower_share = bytearray(sha((102).to_bytes(8, 'big')))
    follower_share[0] &= 15
    need(private_key(key).public_key.format() == b2[318:351], 'fixed_kal_differs')
    need(private_key(bytes(follower_share)).public_key.format() == b2[351:384],
         'fixed_recipient_point_differs')
    x = int.from_bytes(key, 'big')
    compact, compact_n = plain_components(key, sha(COMPACT_MESSAGE.encode()), private_key)
    effective = [plain_components(key, message, private_key)[1] for message in ordinary_messages]
    effective.append(compact_n)
    need(all(a != b and a != (-b) % ORDER
             for i, a in enumerate(effective) for b in effective[i + 1:]),
         'plain_nonce_sign_collision')
    binding = sha(b2)
    message = b2[384:416]
    m = int.from_bytes(message, 'big') % ORDER
    need(m != 0, 'adaptor_message_zero')
    k = nonce(key, message, b'SmirkOtVES-k-v2\0' + binding)
    r1 = private_key(k.to_bytes(32, 'big')).public_key.format()
    r2 = public_key(b2[351:384]).multiply(k.to_bytes(32, 'big')).format()
    w = nonce(key, message, b'SmirkOtVES-w-v2\0' + sha(binding + r1 + r2))
    need(k != w and k != (-w) % ORDER
         and all(t != n and t != (-n) % ORDER for t in (k, w) for n in effective),
         'fixed_nonce_collision')
    k1 = private_key(w.to_bytes(32, 'big')).public_key.format()
    k2 = public_key(b2[351:384]).multiply(w.to_bytes(32, 'big')).format()
    c = int.from_bytes(sha(r1 + r2 + k1 + k2), 'big') % ORDER
    z = (w - c * k) % ORDER
    shat = pow(k, -1, ORDER) * (m + (int.from_bytes(r2[1:], 'big') % ORDER) * x) % ORDER
    need(z and shat, 'adaptor_scalar_zero')
    adaptor = r1 + r2 + shat.to_bytes(32, 'big') + k1 + k2 + z.to_bytes(32, 'big')
    return compact, adaptor


def guard_regressions(values):
    for field in ('compact', 'adaptor', 'completed_signature', 'witness', 'seed', 'key'):
        bad = dict(values)
        bad[field] = 'PRIVATE_CANARY'
        try:
            validate(bad)
        except Refusal:
            continue
        raise Refusal('forbidden_field_guard_failed')
    try:
        unique([('a', 1), ('a', 2)])
    except Refusal:
        pass
    else:
        raise Refusal('duplicate_guard_failed')


def main():
    parser = Parser(description=__doc__)
    parser.add_argument('--reference', type=Path, required=True)
    parser.add_argument('--binary', type=Path, required=True)
    parser.add_argument('--native-sha256', required=True)
    args = parser.parse_args()
    need(len(args.native_sha256) == 64 and all(c in "0123456789abcdef" for c in args.native_sha256),
         "native_artifact_pin_invalid")
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    signal.signal(signal.SIGALRM, deadline)
    signal.alarm(45)
    sys.addaudithook(audit)
    reference = args.reference.resolve()
    binary = args.binary.resolve()
    head = subprocess.check_output(['git', '-C', str(reference), 'rev-parse', 'HEAD'],
                                   text=True, timeout=5, stderr=subprocess.DEVNULL)
    need(head.strip() == REFERENCE, 'stock_source_commit_differs')
    dirty = subprocess.check_output(['git', '-C', str(reference), 'status', '--porcelain'],
                                    text=True, timeout=5, stderr=subprocess.DEVNULL)
    need(not dirty, 'stock_source_dirty')
    need(importlib.metadata.version('coincurve') == '21.0.4', 'coincurve_version_differs')
    provenance = json.loads(importlib.metadata.distribution('coincurve').read_text('direct_url.json') or '{}')
    need(provenance.get('archive_info', {}).get('hashes', {}).get('sha256') == COINCURVE_SHA,
         'coincurve_provenance_differs')
    logging.disable(logging.CRITICAL)
    sys.path.insert(0, str(reference))
    from coincurve import PrivateKey, PublicKey, _libsecp256k1
    from basicswap.interface.ltc.ltc import LTCInterface
    from basicswap.util.logging import BSXLogger
    from basicswap.messages_npb import XmrBidLockSpendTxMessage
    from basicswap.contrib.test_framework.script import SegwitV0SignatureHash, SIGHASH_ALL
    need(sha(Path(_libsecp256k1.__file__).read_bytes()).hex() == args.native_sha256,
         'native_reference_artifact_differs')
    values = bounded_child(binary)
    data = validate(values)
    guard_regressions(values)
    settings = dict(rpcport=0, rpcauth='none', blocks_confirmed=1,
                    conf_target=1, use_segwit=True, connection_type='rpc')
    ci = LTCInterface(settings, 'regtest')
    ci._log = BSXLogger('fixed-v6-public-reference')
    ci.rpc = ci.rpc_wallet = ci.rpc_wallet_mweb = forbidden
    txs = {key: ci.loadTx(data[key]) for key in TX_FIELDS}
    for key, tx in txs.items():
        need(tx.serialize_without_witness() == data[key], 'noncanonical_unsigned_graph')
    graph = GRAPH_DOMAIN
    for key in TX_FIELDS + SCRIPT_FIELDS:
        graph += len(data[key]).to_bytes(4, 'big') + data[key]
    b2 = data['b2_hex']
    need(sha(graph) == b2[416:448], 'graph_digest_differs')
    sighash = SegwitV0SignatureHash(data['lock_script_hex'], txs['unsigned_claim_hex'],
                                   0, SIGHASH_ALL, values['amount_from_atoms'])
    need(sighash == b2[384:416], 'claim_sighash_differs')
    kal = b2[318:351]
    kaf = PrivateKey(sha((101).to_bytes(8, 'big'))).public_key.format()
    ci.verifySCLockTx(data['unsigned_lock_hex'], data['lock_script_hex'], 101000,
                     kal, kaf, 1000, False)
    sequence = (1 << 22) | 15
    refund_id, refund_value, refund_n = ci.verifySCLockRefundTx(
        data['unsigned_refund_hex'], data['unsigned_lock_hex'], data['refund_script_hex'],
        ci.getTxid(txs['unsigned_lock_hex']), 0, sequence, data['lock_script_hex'],
        kal, kaf, sequence, 101000, 1000)
    ci.verifySCLockRefundSpendTx(data['unsigned_refund_spend_hex'],
                               data['unsigned_refund_hex'], refund_id,
                               data['refund_script_hex'], kal, refund_n, refund_value, 1000)
    need(txs['unsigned_refund_spend_hex'].vout[0].scriptPubKey ==
         b'\x00\x14' + data['leader_destination_hex'], 'refund_destination_differs')
    ci.verifySCLockSpendTx(data['unsigned_claim_hex'], data['unsigned_lock_hex'],
                         data['lock_script_hex'], data['follower_destination_hex'],
                         1000, tx_lock_refund_bytes=data['unsigned_refund_hex'])
    swipe = txs['unsigned_swipe_hex']
    need(len(swipe.vin) == len(swipe.vout) == 1 and swipe.nVersion == 2
         and swipe.nLockTime == 0 and swipe.vin[0].nSequence == sequence
         and swipe.vin[0].prevout.hash == int.from_bytes(refund_id, 'big')
         and swipe.vin[0].prevout.n == 0 and swipe.vin[0].scriptSig == b''
         and swipe.vout[0].scriptPubKey == b'\x00\x14' + data['follower_destination_hex']
         and 0 < swipe.vout[0].nValue < refund_value, 'swipe_graph_differs')
    expected_swipe = ci.createSCLockRefundSpendToFTx(
        data['unsigned_refund_hex'], data['refund_script_hex'],
        data['follower_destination_hex'], 1000)
    need(expected_swipe == data['unsigned_swipe_hex'], 'stock_swipe_fee_or_graph_differs')
    ordinary_messages = [
        SegwitV0SignatureHash(data['lock_script_hex'], txs['unsigned_refund_hex'],
                             0, SIGHASH_ALL, 101000),
        SegwitV0SignatureHash(data['refund_script_hex'], txs['unsigned_refund_spend_hex'],
                             0, SIGHASH_ALL, refund_value)]
    compact, adaptor = reference_components(data, PrivateKey, PublicKey, ordinary_messages)
    ci.verifyCompactSig(kal, COMPACT_MESSAGE, compact)
    need(ci.verifyTxOtVES(data['unsigned_claim_hex'], adaptor, kal, b2[351:384],
                         0, data['lock_script_hex'], 101000), 'stock_adaptor_refused')
    msg = XmrBidLockSpendTxMessage()
    msg.bid_msg_id = b2[124:152]
    msg.a_lock_spend_tx = data['unsigned_claim_hex']
    msg.kal_sig = compact
    wire = bytes([9]) + msg.to_bytes()
    decoded = XmrBidLockSpendTxMessage()
    decoded.from_bytes(wire[1:])
    need(decoded.bid_msg_id == b2[124:152]
         and decoded.a_lock_spend_tx == data['unsigned_claim_hex']
         and decoded.kal_sig == compact and decoded.to_bytes() == wire[1:],
         'stock_msg4_parser_differs')
    for raw, name in [(compact, 'compact_sha256'), (adaptor, 'adaptor_sha256'),
                      (wire, 'msg4_plaintext_sha256')]:
        need(sha(raw) == data[name], 'component_digest_differs')
    print(json.dumps({'ok': True, 'reference': REFERENCE, 'native_library_sha256': args.native_sha256, 'binary_sha256': sha(binary.read_bytes()).hex(),
                      'component_digests_verified': True, 'graph_and_claim_verified': True,
                      'prepared_and_candidate_digests': 'native_wasm_parity_only',
                      'supplied_b2_context_independently_authenticated': False,
                      'producer_bytes_emitted': False, 'network': False, 'funding_ready': False}))


if __name__ == '__main__':
    try:
        main()
    except Refusal as error:
        print(json.dumps({'ok': False, 'cause': str(error)}))
        raise SystemExit(1)
    except Exception:
        print(json.dumps({'ok': False, 'cause': 'fixed_reference_refused'}))
        raise SystemExit(1)
