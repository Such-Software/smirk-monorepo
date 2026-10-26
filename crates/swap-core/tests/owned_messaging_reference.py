#!/usr/bin/env python3
"""Bounded fixed-peer stock oracle. Public pipes only; no wallet or network service."""
import argparse
import base64
import hashlib
import importlib.metadata
import json
import logging
import os
from pathlib import Path
import selectors
import signal
import subprocess
import sys
import time
from types import SimpleNamespace

sys.dont_write_bytecode = True
REFERENCE = '277b46b0278f1cc76199f7e847988647a1b36e38'
COINCURVE_ARCHIVE = '5a96faeeaf202c69ec8c1807086d5139541048dddf8b7f19a144ea9100a2f0be'
SELECTOR = 'basicswap::protocol_vault_async::fixture::owned_messaging::tests::interactive_stock_oracle'
MAX_EVENT = 72 * 1024
MAX_PIPE = 512 * 1024

class Refusal(Exception):
    pass

def need(value, cause):
    if not value:
        raise Refusal(cause)

def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()

def audit(event, _args):
    if event in ('socket.connect', 'socket.bind', 'socket.getaddrinfo'):
        raise Refusal('network_forbidden')

class Parser(argparse.ArgumentParser):
    def error(self, _message):
        raise Refusal('oracle_arguments_refused')

def packet(data, marker):
    lines = [line[len(marker):] for line in data.splitlines() if line.startswith(marker)]
    need(len(lines) == 1, 'native_packet_refused')
    try:
        return json.loads(lines[0])
    except Exception:
        raise Refusal('native_packet_encoding') from None

def fixed_child(binary, stock_connect):
    child = subprocess.Popen([str(binary), '--ignored', '--exact', SELECTOR, '--nocapture'],
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             start_new_session=True)
    output = bytearray()
    errors = bytearray()
    end = time.monotonic() + 40
    selector = selectors.DefaultSelector()
    pending = None
    written = 0
    offered = None
    try:
        for stream, label in ((child.stdout, 'out'), (child.stderr, 'err')):
            os.set_blocking(stream.fileno(), False)
            selector.register(stream, selectors.EVENT_READ, label)
        while selector.get_map():
            need(time.monotonic() < end, 'native_oracle_deadline')
            for key, _ in selector.select(min(0.1, max(0, end - time.monotonic()))):
                if key.data == 'in':
                    try:
                        n = os.write(key.fd, pending[written:written + 4096])
                    except BlockingIOError:
                        continue
                    written += n
                    if written == len(pending):
                        selector.unregister(key.fileobj)
                        key.fileobj.close()
                    continue
                data = os.read(key.fd, 4096)
                if not data:
                    selector.unregister(key.fileobj)
                    continue
                target = output if key.data == 'out' else errors
                need(len(target) + len(data) <= MAX_PIPE, 'native_pipe_bounds')
                target.extend(data)
            if offered is None and b'OWNED_MESSAGING_OFFER:' in output and b'\n' in output[output.index(b'OWNED_MESSAGING_OFFER:'):]:
                offered = packet(output, b'OWNED_MESSAGING_OFFER:')
                pending = stock_connect(offered)
                need(0 < len(pending) <= MAX_EVENT, 'stock_connect_bounds')
                os.set_blocking(child.stdin.fileno(), False)
                selector.register(child.stdin, selectors.EVENT_WRITE, 'in')
        need(child.wait(timeout=max(0.1, end - time.monotonic())) == 0, 'native_bridge_refused')
        need(offered is not None, 'native_offer_missing')
        return offered, packet(output, b'OWNED_MESSAGING_ACK:'), pending
    finally:
        selector.close()
        if child.poll() is None:
            os.killpg(child.pid, signal.SIGKILL)
        child.wait(timeout=5)
        for stream in (child.stdin, child.stdout, child.stderr):
            stream.close()
        output.clear()
        errors.clear()


def main():
    parser = Parser(description=__doc__)
    parser.add_argument('--reference', type=Path, required=True)
    parser.add_argument('--native-test-binary', type=Path, required=True)
    parser.add_argument('--native-sha256', required=True)
    parser.add_argument('--source-sha256', required=True)
    parser.add_argument('--browser-packet', action='store_true')
    args = parser.parse_args()
    sys.addaudithook(audit)
    reference = args.reference.resolve()
    binary = args.native_test_binary
    need(binary.is_absolute() and binary.is_file() and not binary.is_symlink() and binary.parent.name == 'deps'
         and binary.name.startswith('swap_core-') and binary.stat().st_size <= 32 * 1024 * 1024, 'native_artifact_kind')
    need(sha(binary) == args.native_sha256, 'native_artifact_changed')
    root = Path(__file__).resolve().parents[3]
    source_paths = [
        'crates/swap-core/Cargo.toml', 'crates/swap-core/src/basicswap/protocol_vault_async.rs',
        'crates/swap-core/src/basicswap/protocol_vault_async/owned_messaging.rs',
        'crates/swap-core/src/basicswap/protocol_vault_async/owned_messaging_fixture.rs',
        'crates/swap-core/src/basicswap/protocol_vault_async/fixture.rs',
        'crates/swap-core/src/basicswap/protocol_vault_async/fenced_outbox.rs',
        'crates/swap-core/src/basicswap/protocol_vault_async/browser_owner.rs',
        'crates/swap-core/src/basicswap/outbox/owned_offer.rs',
        'crates/swap-core/src/basicswap/outbox.rs', 'Cargo.lock',
    ]
    source = hashlib.sha256(b'Smirk/owned-messaging/oracle-source/v1\0')
    for name in sorted(source_paths):
        data = name.encode()
        source.update(len(data).to_bytes(4, 'big'))
        source.update(data)
        source.update(bytes.fromhex(sha(root / name)))
    need(source.hexdigest() == args.source_sha256, 'native_source_changed')
    head = subprocess.check_output(['git', '-C', str(reference), 'rev-parse', 'HEAD'], timeout=5, text=True).strip()
    dirty = subprocess.check_output(['git', '-C', str(reference), 'status', '--porcelain'], timeout=5, text=True)
    need(head == REFERENCE and not dirty, 'stock_source_refused')
    need(importlib.metadata.version('coincurve') == '21.0.4', 'coincurve_version_refused')
    provenance = json.loads(importlib.metadata.distribution('coincurve').read_text('direct_url.json') or '{}')
    need(provenance.get('archive_info', {}).get('hashes', {}).get('sha256') == COINCURVE_ARCHIVE, 'coincurve_provenance_refused')
    logging.disable(logging.CRITICAL)
    sys.path.insert(0, str(reference))
    import coincurve
    from coincurve import PrivateKey
    from basicswap.messages_npb import OfferMessage, ConnectReqMessage
    from basicswap.interface.part.chainparams import params as part_params
    prefix = part_params['mainnet']['pubkey_address']
    need(type(prefix) is int and prefix == 56, 'stock_mainnet_namespace_changed')
    from basicswap.network.nostr.client import signEvent, verifyEvent
    from basicswap.network.nostr.routes import sendNostrConnectReq
    from basicswap.util.address import pubkeyToAddress
    from basicswap.util.smsg import smsgDecrypt, smsgEncrypt, smsgGetID
    for name, module in tuple(sys.modules.items()):
        if name == 'basicswap' or name.startswith('basicswap.'):
            location = getattr(module, '__file__', None)
            need(location is None or Path(location).resolve().is_relative_to(reference), 'stock_module_path_refused')
    curve_root = Path(importlib.metadata.distribution('coincurve').locate_file('coincurve')).resolve()
    need(Path(coincurve.__file__).resolve().parent == curve_root, 'coincurve_module_path_refused')
    for name, module in tuple(sys.modules.items()):
        if name.startswith('coincurve.'):
            location = getattr(module, '__file__', None)
            need(location is None or Path(location).resolve().is_relative_to(curve_root), 'coincurve_module_path_refused')
    discovery = PrivateKey(hashlib.sha256(b'Smirk/owned-messaging/synthetic-discovery/v1').digest())
    taker = PrivateKey(hashlib.sha256(b'Smirk/owned-messaging/synthetic-taker/v1').digest())
    route = PrivateKey(hashlib.sha256(b'Smirk/owned-messaging/synthetic-route/v1').digest())
    offer_id = None
    maker = None
    def decode(frame, recipient):
        wire = bytes(frame['wire'])
        need(0 < len(wire) <= MAX_EVENT, 'public_wire_bounds')
        event = json.loads(wire)
        need(verifyEvent(event), 'stock_event_refused')
        raw = base64.b64decode(event['content'], validate=True)
        decoded = smsgDecrypt(recipient.secret, raw, output_dict=True)
        need(event['id'] == frame['eventId'], 'stock_message_identity')
        return bytes.fromhex(decoded['hex']), bytes.fromhex(decoded['pubkey_from']), raw
    def connect(frame):
        nonlocal offer_id, maker
        payload, maker, raw = decode(frame, discovery)
        need(payload[0] == 1, 'stock_offer_type')
        offer = OfferMessage()
        offer.from_bytes(payload[1:])
        need(offer.coin_from == 3 and offer.coin_to == 9 and offer.min_bid_amount == offer.amount_from, 'stock_offer_terms')
        offer_id = smsgGetID(raw)
        values = {'offer_id': offer_id.hex(), 'bsx_address': pubkeyToAddress(prefix, taker.public_key.format()),
                  'nostr_pubkey': route.public_key_xonly.format().hex(), 'amount_from': offer.amount_from, 'amount_to': offer.amount_to}
        peer = SimpleNamespace(SMSG_SECONDS_IN_HOUR=3600, sendMessage=lambda _a, _b, payload_hex, *_args, **_kwargs: bytes.fromhex(payload_hex))
        payload = sendNostrConnectReq(peer, values['bsx_address'], pubkeyToAddress(prefix, maker),
                                     {'connect_req_data': values, 'local_privkey': route.secret.hex()}, None)
        raw = smsgEncrypt(taker.secret, maker, payload, smsg_timestamp=100, deterministic=True, smsg_ttl=3600, difficulty_target=0x207FFFFF)
        event = signEvent(route.secret, {'created_at': 100, 'kind': 4859, 'tags': [['t', 'bsx'], ['expiration', '3700']], 'content': base64.b64encode(raw).decode()})
        need(verifyEvent(event), 'stock_connect_signature')
        return json.dumps(event, separators=(',', ':')).encode()
    offer, result, incoming = fixed_child(binary, connect)
    ack = result['ack']
    payload, sender, _ = decode(ack, taker)
    need(payload[0] == 14 and sender == maker, 'stock_ack_sender')
    parsed = ConnectReqMessage()
    parsed.from_bytes(payload[1:])
    values = json.loads(parsed.request_data)
    need(parsed.request_type == 2 and values['offer_id'] == offer_id.hex() and values['req_pubkey'] == route.public_key_xonly.format().hex(), 'stock_ack_binding')
    need(values.get('bsx_address') == pubkeyToAddress(prefix, sender), 'stock_mainnet_ack_address')
    need(result['retained'] is True and ack['responderRetained'] is True and ack['offerEvent'] == offer['eventId'], 'retained_owner_binding')
    output = {'schema': 1, 'digest': result['digest'], 'stockCommit': REFERENCE, 'nativeSha256': args.native_sha256,
              'sourceSha256': args.source_sha256, 'properties': ['stock_offer_validated', 'stock_connect_constructed', 'stock_ack_validated', 'same_responder_retained', 'stock_mainnet_messaging_namespace']}
    if args.browser_packet:
        output['connect'] = list(incoming)
    print(json.dumps(output, separators=(',', ':')))

if __name__ == '__main__':
    try:
        signal.signal(signal.SIGTERM, lambda *_args: (_ for _ in ()).throw(Refusal('oracle_interrupted')))
        signal.signal(signal.SIGALRM, lambda *_args: (_ for _ in ()).throw(Refusal('oracle_deadline')))
        signal.alarm(50)
        main()
    except Refusal as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print('stock_oracle_refused', file=sys.stderr)
        sys.exit(1)
