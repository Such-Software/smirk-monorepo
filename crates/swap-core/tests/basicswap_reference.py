#!/usr/bin/env python3
"""Offline differential fixtures against a clean pinned BasicSwap checkout.

Keys are random, unfunded and process-local. Only public results reach stdout.
No relay, wallet daemon or BasicSwap service is started.
"""
import argparse
import ast
from types import SimpleNamespace
import base64
import copy
import hashlib
import hmac
import json
import secrets
from pathlib import Path
import subprocess
import sys

REFERENCE_COMMIT = "277b46b0278f1cc76199f7e847988647a1b36e38"
NOW = 1_800_000_000
PREFIX = 118  # Particl testnet/regtest messaging address namespace.


class _DirectNostrOfflineRefusal(Exception):
    def __init__(self, stage, errors):
        super().__init__("direct Nostr offline property refused at " + stage)
        self.errors = tuple(errors)  # Process-local only; never format caught payloads.


def _direct_nostr_nonmined_property():
    """Fixed encrypted-transport property, not negotiation, relay or bridge admission."""
    import logging
    import socket
    import sqlite3
    import time
    from contextlib import ExitStack
    from unittest.mock import patch

    stage = "reference-admission"
    caught = False
    primary = None
    primary_stage = None
    errors = []
    connection = None
    clients = []
    guards = ExitStack()
    network_attempts = 0
    checks = 0

    def deny_network(*_args, **_kwargs):
        nonlocal network_attempts
        network_attempts += 1
        raise RuntimeError("offline network access refused")

    try:
        for owner, name in [(socket.socket, "connect"), (socket.socket, "connect_ex"),
                            (socket, "create_connection"), (socket, "getaddrinfo")]:
            guards.enter_context(patch.object(owner, name, deny_network))
        from basicswap.util import smsg as stock_smsg
        reference = Path(stock_smsg.__file__).resolve().parents[2]

        def reference_current():
            head = subprocess.check_output(["git", "-C", str(reference), "rev-parse", "HEAD"], text=True).strip()
            dirty = subprocess.check_output(["git", "-C", str(reference), "status", "--porcelain"], text=True)
            assert head == REFERENCE_COMMIT and not dirty, "pinned reference source differs"

        reference_current()
        from coincurve import PrivateKey
        from Crypto.Cipher import AES
        from basicswap.chainparams import Coins
        from basicswap.interface.part.chainparams import params
        from basicswap.messages_npb import OfferMessage
        from basicswap.network.nostr.client import NostrClient, signEvent, verifyEvent
        from basicswap.network.nostr.nostr import parseNostrEvent
        from basicswap.util.address import pubkeyToAddress, toWIF
        from basicswap.util.smsg import smsgEncrypt, smsgGetID, smsgGetPOWHash

        stage = "synthetic-envelope"
        sender, recipient, route, discovery, other = (PrivateKey() for _ in range(5))
        public_roles = set()
        for key in (sender, recipient, route, discovery, other):
            public = key.public_key.format()
            assert public not in public_roles, "synthetic key roles alias"
            public_roles.add(public)
        prefix = params["mainnet"]["pubkey_address"]
        recipient_address = pubkeyToAddress(prefix, recipient.public_key.format())
        sender_address = pubkeyToAddress(prefix, sender.public_key.format())
        sent = int(time.time())
        terms = OfferMessage(protocol_version=7, coin_from=3, coin_to=9,
            amount_from=101000, amount_to=50000000000, min_bid_amount=101000,
            time_valid=3600, lock_type=2, lock_value=172800, swap_type=5,
            fee_rate_from=1000, fee_rate_to=260000000, message_nets="nostr")
        payload = b"\x01" + terms.to_bytes()
        target = 0xFFFFFF << (8 * 27)

        def nonce_zero_checksum(raw):
            assert len(raw) > 108, "synthetic envelope is truncated"
            candidate = bytes(8) + raw[8:]
            digest = smsgGetPOWHash(candidate)
            assert len(digest) == 32, "stock work hash length differs"
            if int.from_bytes(digest, "little") <= target:
                return None
            return digest[:4] + candidate[4:]

        # Avoid a randomly mined nonce0, never search for a successful proof.
        for _ in range(4):
            original = smsgEncrypt(sender.secret, recipient.public_key.format(), payload,
                smsg_timestamp=sent, smsg_ttl=3600, difficulty_target=0x207FFFFF)
            raw = nonce_zero_checksum(original)
            if raw is not None:
                break
        else:
            raise RuntimeError("fixed nonmined construction bound exhausted")
        assert raw[4:8] == bytes(4), "nonce is not canonical zero"
        assert raw[:4] == smsgGetPOWHash(raw)[:4], "actual stock checksum differs"
        assert int.from_bytes(smsgGetPOWHash(raw), "little") > target, "nonce0 unexpectedly meets standard target"
        assert raw[8:] == original[8:] and raw[72:104] == original[72:104], "encrypted data or secret MAC changed"
        assert smsgGetID(raw) == smsgGetID(original), "work header changed SMSG identity"
        checks += 1

        stage = "direct-recipient-storage"
        connection = sqlite3.connect(":memory:")
        connection.executescript("""
            CREATE TABLE bids(bid_addr TEXT,state INTEGER,active_ind INTEGER,was_sent INTEGER,was_received INTEGER,expire_at INTEGER,offer_id BLOB);
            CREATE TABLE bidstates(state_id INTEGER,in_progress INTEGER,swap_ended INTEGER);
            CREATE TABLE offers(addr_from TEXT,offer_id BLOB,active_ind INTEGER,was_sent INTEGER,expire_at INTEGER);
            CREATE TABLE direct_message_routes(smsg_addr_local TEXT,active_ind INTEGER);
            CREATE TABLE smsgaddresses(addr TEXT,active_ind INTEGER,use_type INTEGER);
        """)
        connection.execute("INSERT INTO direct_message_routes VALUES (?,2)", (recipient_address,))
        connection.commit()
        lookups = []

        def recipient_key(_cursor, address):
            assert address == recipient_address, "stock requested another recipient"
            lookups.append(True)
            return recipient.secret

        def coin_interface(coin):
            assert coin == Coins.PART, "stock requested another address namespace"
            return SimpleNamespace(pubkey_to_address=lambda public: pubkeyToAddress(prefix, public))

        peer = SimpleNamespace(ci=coin_interface,
            network_key=toWIF(params["mainnet"]["key_prefix"], discovery.secret),
            network_addr=pubkeyToAddress(prefix, discovery.public_key.format()),
            getTime=lambda: sent, openDB=lambda: connection.cursor(),
            closeDB=lambda cursor, commit=False: cursor.close(),
            getPrivkeyForAddress=recipient_key, num_nostr_messages_received=0)
        logger = logging.Logger("offline-direct-nostr")
        logger.disabled = True
        logger.propagate = False

        def event_for(raw_bytes, expiration=None):
            return signEvent(route.secret, {"created_at": sent, "kind": 4859,
                "tags": [["t", "bsx"], ["expiration", str(sent + 3600 if expiration is None else expiration)]],
                "content": base64.b64encode(raw_bytes).decode()})

        def receive(event):
            # Verification and the actual unstarted stock receiver precede decryption.
            if not verifyEvent(event):
                return None
            client = NostrClient([], route.secret, logger, pow_target=0, min_incoming_pow=0)
            clients.append(client)
            client.receiveEvent("offline-direct-nostr", event)
            queued = client.queue_get()
            if queued is None:
                return None
            return parseNostrEvent(peer, {"client": client}, queued)

        stage = "stock-direct-receive"
        event = event_for(raw)
        assert verifyEvent(event), "actual stock event verification refused"
        decoded = receive(event)
        assert decoded is not None and lookups, "actual stock direct decryption refused"
        assert decoded["hex"] == payload.hex(), "stock recovered another payload"
        assert decoded["pubkey_from"] == sender.public_key.format().hex(), "stock recovered another sender"
        assert decoded["from"] == sender_address and decoded["to"] == recipient_address, "stock party addresses differ"
        assert decoded["msgid"] == smsgGetID(raw).hex() and decoded["msg_net"] == "nostr", "stock message identity or network differs"
        assert decoded["nostr_pubkey_from"] == route.public_key_xonly.format().hex(), "stock event route signer differs"
        assert decoded["nostr_event_id"] == event["id"], "stock event identity differs"
        alternate = bytearray(raw)
        alternate[4:8] = (1).to_bytes(4, "little")
        alternate[:4] = smsgGetPOWHash(alternate)[:4]
        assert smsgGetID(alternate) == smsgGetID(raw), "alternate work header changed SMSG id"
        alternate_event = event_for(bytes(alternate))
        assert alternate_event["id"] != event["id"], "different raw content retained the event id"
        checks += 1

        stage = "authenticated-mutations"
        for offset in [72, 108]:
            changed = bytearray(raw)
            changed[offset] ^= 1
            altered = event_for(bytes(changed))
            assert verifyEvent(altered), "mutation did not reach actual secret-MAC check"
            assert receive(altered) is None, "stock accepted altered secret MAC or ciphertext"
            checks += 1

        # A valid secret MAC cannot disguise a broken recovered-sender signature.
        shared = recipient.ecdh(raw[39:72])
        keys = hashlib.sha512(shared).digest()
        plaintext = AES.new(keys[:32], AES.MODE_CBC, raw[23:39]).decrypt(raw[108:])
        for offset in [2, 23]:
            changed = bytearray(plaintext)
            changed[offset] ^= 1
            ciphertext = AES.new(keys[:32], AES.MODE_CBC, raw[23:39]).encrypt(bytes(changed))
            mac = hmac.new(keys[32:], raw[11:19] + raw[23:39] + ciphertext, hashlib.sha256).digest()
            altered = event_for(raw[:72] + mac + raw[104:108] + ciphertext)
            assert verifyEvent(altered), "sender mutation did not reach actual decryption"
            assert receive(altered) is None, "stock accepted altered recovered sender"
            checks += 1
        original_key_reader = peer.getPrivkeyForAddress
        peer.getPrivkeyForAddress = lambda _cursor, _address: other.secret
        try:
            assert receive(event) is None, "stock decrypted for another recipient key"
        finally:
            peer.getPrivkeyForAddress = original_key_reader
        checks += 1

        stage = "outer-authentication"
        for field in ["id", "sig", "pubkey"]:
            changed = copy.deepcopy(event)
            changed[field] = ("00" * (64 if field == "sig" else 32))
            assert not verifyEvent(changed) and receive(changed) is None, "stock accepted altered event authentication"
            checks += 1
        for offset in [0, 4]:
            changed_raw = bytearray(raw)
            changed_raw[offset] ^= 1
            changed = copy.deepcopy(event)
            changed["content"] = base64.b64encode(changed_raw).decode()
            assert smsgGetID(changed_raw) == smsgGetID(raw), "public work mutation changed SMSG id"
            assert not verifyEvent(changed) and receive(changed) is None, "stock accepted post-sign work mutation"
            checks += 1
        assert receive(event_for(raw, sent - 1)) is None, "stock accepted expired event"
        checks += 1
        stage = "reference-postcheck"
        reference_current()
        assert network_attempts == 0, "offline network guard was invoked"
    except BaseException as error:
        caught, primary, primary_stage = True, error, stage
    finally:
        for client in clients:
            try:
                client.stop()
                client.join()
                assert not client._publisher.is_alive(), "stock publisher unexpectedly ran"
            except BaseException as error:
                errors.append(error)
        if connection is not None:
            try:
                connection.close()
            except BaseException as error:
                errors.append(error)
        try:
            guards.close()
        except BaseException as error:
            errors.append(error)
    if caught or errors:
        raise _DirectNostrOfflineRefusal(primary_stage if caught else "retirement",
            ([primary] if caught else []) + errors) from None
    return {"checks": checks, "nonceZero": True, "standardTargetFailed": True,
        "actualStockDirectReceive": True, "mainnetAddressNamespace": True,
        "workHeaderExcludedFromSmsgId": True, "postSignWorkMutationRefused": True,
        "networkAttempts": network_attempts, "resourcesRetired": True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--binary", type=Path, required=True)
    args = parser.parse_args()
    ref = args.reference.resolve()
    head = subprocess.check_output(["git", "-C", str(ref), "rev-parse", "HEAD"], text=True).strip()
    dirty = subprocess.check_output(["git", "-C", str(ref), "status", "--porcelain"], text=True)
    if head != REFERENCE_COMMIT or dirty:
        raise RuntimeError("reference checkout must be clean at the pinned commit")
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(ref))
    from coincurve import PrivateKey
    from Crypto.Cipher import AES
    from basicswap.messages_npb import OfferMessage, ConnectReqMessage, OfferRevokeMessage
    from basicswap.network.nostr.client import signEvent, verifyEvent
    from basicswap.util.address import pubkeyToAddress
    from basicswap.util.smsg import smsgEncrypt, smsgDecrypt, smsgGetID, smsgGetPOWHash

    maker, taker, broadcast = PrivateKey(), PrivateKey(), PrivateKey()
    maker_route, taker_route, relay_signer = PrivateKey(), PrivateKey(), PrivateKey()
    checks = _direct_nostr_nonmined_property()["checks"]

    def run(envelopes, flow=False, now=NOW, accept=True, outbound=None):
        nonlocal checks
        request = {"now": now, "prefix": PREFIX, "envelopes": envelopes, "flow": flow, "outbound": outbound}
        result = subprocess.run([str(args.binary.resolve())], input=json.dumps(request),
                                text=True, capture_output=True, timeout=60, check=False)
        if result.returncode != 0:
            raise RuntimeError("fixture adapter exited unsuccessfully")
        try:
            output = json.loads(result.stdout)
        except Exception:
            raise RuntimeError("fixture adapter did not return JSON") from None
        if accept and "error" in output:
            raise RuntimeError("valid fixture refused: " + output["error"])
        if not accept and "error" not in output:
            raise RuntimeError("invalid fixture accepted")
        checks += 1
        return output

    def event_for(raw, signer, expires=NOW+3600):
        return signEvent(signer.secret, {"created_at": NOW, "kind": 4859,
            "tags": [["t", "bsx"], ["expiration", str(expires)]],
            "content": base64.b64encode(raw).decode()})

    def envelope(payload, sender, recipient, signer, sent=NOW, ttl=3600):
        raw = smsgEncrypt(sender.secret, recipient.public_key.format(), payload,
                          smsg_timestamp=sent, smsg_ttl=ttl, difficulty_target=0x207FFFFF)
        # Reference decryption and signature recovery must agree before Rust is tested.
        decoded = smsgDecrypt(recipient.secret, raw, output_dict=True)
        assert decoded["hex"] == payload.hex(), "reference payload mismatch"
        assert decoded["pubkey_from"] == sender.public_key.format().hex(), "reference signer mismatch"
        event = event_for(raw, signer, sent+ttl)
        assert verifyEvent(event), "reference event verification failed"
        return {"recipient": recipient.secret.hex(), "event": event}

    def compare(item, payload, sender):
        result = run([item])["messages"][0]
        raw = base64.b64decode(item["event"]["content"])
        assert result["id"] == smsgGetID(raw).hex(), "SMSG identifier differs"
        assert result["sender"] == sender.public_key.format().hex(), "sender differs"
        assert result["payload"] == payload.hex(), "wire encoding differs"
        # Feed Rust's re-encoding into the unmodified reference decoder.
        classes = {1: OfferMessage, 11: OfferRevokeMessage, 14: ConnectReqMessage}
        decoded = classes[payload[0]]()
        decoded.from_bytes(bytes.fromhex(result["payload"])[1:])
        assert decoded.to_bytes() == payload[1:], "reference rejected canonical re-encoding"

    offer = OfferMessage(protocol_version=7, coin_from=9, coin_to=3,
        amount_from=10_000_000_000, amount_to=100_000_000, min_bid_amount=10_000_000_000,
        time_valid=3600, lock_type=2, lock_value=3600, swap_type=5,
        fee_rate_from=1000, fee_rate_to=1000, amount_negotiable=True, message_nets="nostr")
    offer_payload = b"\x01" + offer.to_bytes()
    offer_item = envelope(offer_payload, maker, broadcast, relay_signer)
    offer_id = smsgGetID(base64.b64decode(offer_item["event"]["content"]))
    compare(offer_item, offer_payload, maker)

    # Use the reference request constructor with the amount fields supplied by
    # BasicSwap.prepareMessageRoute's callers. No message is transmitted.
    route_tree = ast.parse((ref / "basicswap/network/nostr/routes.py").read_text())
    send_handler = next(node for node in route_tree.body if isinstance(node, ast.FunctionDef)
                        and node.name == "sendNostrConnectReq")
    send_namespace = {"json": json, "ConnectReqMessage": ConnectReqMessage,
                      "MessageNetworks": SimpleNamespace(NOSTR=3),
                      "MessageTypes": SimpleNamespace(CONNECT_REQ=14),
                      "ConnectionRequestTypes": SimpleNamespace(BID=1)}
    exec(compile(ast.Module(body=[send_handler], type_ignores=[]), "reference request constructor", "exec"), send_namespace)

    def connect_payload(sender, route, ack=False, **changes):
        data = {"offer_id": offer_id.hex(), "bsx_address": pubkeyToAddress(PREFIX, sender.public_key.format()),
                "nostr_pubkey": route.public_key_xonly.format().hex()}
        if ack:
            data["req_pubkey"] = taker_route.public_key_xonly.format().hex()
        else:
            data["amount_from"] = offer.amount_from
            data["amount_to"] = offer.amount_to
        data.update(changes)
        if not ack:
            peer = SimpleNamespace(SMSG_SECONDS_IN_HOUR=3600,
                sendMessage=lambda addr_from, addr_to, payload_hex, *args, **kwargs: bytes.fromhex(payload_hex))
            route_data = {"connect_req_data": data, "local_privkey": route.secret.hex()}
            return send_namespace["sendNostrConnectReq"](peer, data["bsx_address"],
                pubkeyToAddress(PREFIX, maker.public_key.format()), route_data, None)
        msg = ConnectReqMessage(network_type=3, network_data=b"bsx", request_type=2 if ack else 1,
                                request_data=json.dumps(data).encode())
        return b"\x0e" + msg.to_bytes()

    req_payload = connect_payload(taker, taker_route)
    ack_payload = connect_payload(maker, maker_route, ack=True)
    req_item = envelope(req_payload, taker, maker, taker_route)
    ack_item = envelope(ack_payload, maker, taker, maker_route)
    compare(req_item, req_payload, taker)
    compare(ack_item, ack_payload, maker)
    magic = b"Bitcoin Signed Message:\n"
    revoke_text = (offer_id.hex() + "_revoke").encode()
    digest = hashlib.sha256(hashlib.sha256(bytes([len(magic)]) + magic + bytes([len(revoke_text)]) + revoke_text).digest()).digest()
    signature = maker.sign_recoverable(digest, hasher=None)
    revoke = OfferRevokeMessage(offer_msg_id=offer_id, signature=bytes([31+signature[64]])+signature[:64])
    revoke_payload = b"\x0b" + revoke.to_bytes()
    revoke_item = envelope(revoke_payload, maker, broadcast, relay_signer)
    compare(revoke_item, revoke_payload, maker)
    flow = [offer_item, req_item, ack_item, revoke_item]
    run(flow, flow=True)

    # Execute the reference ACK handler unchanged with an in-memory DB adapter.
    # This checks its route-binding behavior without importing wallet/service code.
    tree = ast.parse((ref / "basicswap/network/nostr/routes.py").read_text())
    handler = next(node for node in tree.body if isinstance(node, ast.FunctionDef)
                   and node.name == "processConnectRequestAck")
    from basicswap.util import ensure
    namespace = {"json": json, "ensure": ensure,
                 "MessageNetworks": SimpleNamespace(NOSTR=3)}
    exec(compile(ast.Module(body=[handler], type_ignores=[]), "reference ACK handler", "exec"), namespace)

    def reference_ack(item, accept=True):
        nonlocal checks
        raw = base64.b64decode(item["event"]["content"])
        payload = bytes.fromhex(smsgDecrypt(taker.secret, raw, output_dict=True)["hex"])
        parsed = ConnectReqMessage(); parsed.from_bytes(payload[1:])
        data = json.loads(parsed.request_data)
        initial = {"local_pubkey": taker_route.public_key_xonly.format().hex()}
        route = SimpleNamespace(active_ind=2, record_id=1, route_data=json.dumps(initial).encode())
        state = {"dispatched": False, "updated": False}
        def execute(query, params):
            updated = json.loads(params["route_data"])
            assert updated["remote_pubkey"] == maker_route.public_key_xonly.format().hex(), "reference route key differs"
            state["updated"] = True
        def dispatch(route_id, cursor):
            state["dispatched"] = True
        no_log = SimpleNamespace(debug=lambda *args: None, id=lambda value: "fixture")
        peer = SimpleNamespace(log=no_log, openDB=lambda: SimpleNamespace(execute=execute),
            closeDB=lambda cursor: None, getMessageRoute=lambda *args, **kwargs: route,
            dispatchPendingRouteBids=dispatch)
        msg = {"to": pubkeyToAddress(PREFIX, taker.public_key.format()),
               "from": pubkeyToAddress(PREFIX, maker.public_key.format()),
               "nostr_pubkey_from": item["event"]["pubkey"], "msgid": smsgGetID(raw).hex()}
        try:
            namespace["processConnectRequestAck"](peer, msg, parsed, data)
        except ValueError:
            if accept: raise RuntimeError("reference ACK handler refused valid exchange") from None
        else:
            if not accept: raise RuntimeError("reference ACK handler accepted invalid binding")
            assert state["dispatched"] and state["updated"], "reference ACK did not activate route"
        checks += 1

    reference_ack(ack_item)
    for changes, signer in [({"req_pubkey": PrivateKey().public_key_xonly.format().hex()}, maker_route),
                            ({"bsx_address": pubkeyToAddress(PREFIX, taker.public_key.format())}, maker_route),
                            ({}, PrivateKey())]:
        item = envelope(connect_payload(maker, maker_route, ack=True, **changes), maker, taker, signer)
        reference_ack(item, accept=False)

    # Rust sends, the unmodified reference verifies and decrypts.
    def outgoing(kind, sender, signer, recipient):
        return {"kind": kind, "sender": sender.secret.hex(), "signer": signer.secret.hex(),
                "recipient_public": recipient.public_key.format().hex(), "entropy": secrets.token_hex(32)}
    generated = []
    for kind, incoming, sender, signer, recipient in [
        ("request", offer_item, taker, taker_route, maker),
        ("ack", req_item, maker, maker_route, taker)]:
        output = run([incoming], outbound=outgoing(kind, sender, signer, recipient))["outbound"]
        event = output["event"]
        assert verifyEvent(event), "reference rejected Rust event signature"
        raw = base64.b64decode(event["content"])
        assert raw[:4] == smsgGetPOWHash(raw)[:4], "Rust work checksum differs"
        assert int.from_bytes(smsgGetPOWHash(raw), "little") <= (0xFFFFFF << (8*27)), "Rust SMSG work target failed"
        assert output["id"] == smsgGetID(raw).hex(), "Rust outbound identifier differs"
        decoded = smsgDecrypt(recipient.secret, raw, output_dict=True)
        assert decoded["pubkey_from"] == sender.public_key.format().hex(), "Rust sender recovery differs"
        payload = bytes.fromhex(decoded["hex"])
        assert payload[0] == 14, "Rust emitted unsupported message type"
        msg = ConnectReqMessage(); msg.from_bytes(payload[1:])
        assert msg.network_type == 3 and msg.network_data == b"bsx", "Rust network differs"
        assert msg.to_bytes() == payload[1:], "Rust outbound wire encoding is not canonical"
        data = json.loads(msg.request_data)
        assert data["offer_id"] == offer_id.hex(), "Rust outbound offer differs"
        assert data["bsx_address"] == pubkeyToAddress(PREFIX, sender.public_key.format()), "Rust messaging address differs"
        assert data["nostr_pubkey"] == signer.public_key_xonly.format().hex(), "Rust route announcement differs"
        item = {"recipient": recipient.secret.hex(), "event": event}
        compare(item, payload, sender)
        if kind == "ack":
            reference_ack(item)
            assert data["req_pubkey"] == taker_route.public_key_xonly.format().hex(), "Rust ACK key echo differs"
        else:
            assert data["amount_from"] == offer.amount_from and data["amount_to"] == offer.amount_to, "Rust request amount differs"
        generated.append(item)
    run([offer_item, generated[0], generated[1], revoke_item], flow=True)
    run([offer_item], outbound=outgoing("request", taker, taker, maker), accept=False)
    run([offer_item], outbound=outgoing("request", taker, taker_route, taker), accept=False)
    run([req_item], outbound=outgoing("ack", taker, maker_route, taker), accept=False)
    bad_ttl = outgoing("request", taker, taker_route, maker); bad_ttl["ttl"] = 1
    run([offer_item], outbound=bad_ttl, accept=False)

    # Maker output is checked with reference serializers, signatures and handlers.
    from coincurve import PublicKey
    from basicswap.basicswap_util import TxLockTypes, SwapTypes
    from basicswap.chainparams import Coins
    from basicswap.interface.part.chainparams import params as part_params
    from basicswap.util.address import decodeAddress
    from basicswap.util.crypto import sha256, hash160
    from basicswap.util.script import SerialiseNumCompact

    core_tree = ast.parse((ref / "basicswap/basicswap.py").read_text())
    core_class = next(node for node in core_tree.body if isinstance(node, ast.ClassDef)
                      and node.name == "BasicSwap")
    names = {"validateOfferLockValue", "validateOfferValidTime", "processOfferRevoke"}
    functions = [node for node in core_class.body if isinstance(node, ast.FunctionDef)
                 and node.name in names]
    reference = {"ensure": ensure, "TxLockTypes": TxLockTypes, "SwapTypes": SwapTypes,
                 "Coins": Coins, "OfferRevokeMessage": OfferRevokeMessage,
                 "base64": base64, "json": json}
    exec(compile(ast.Module(body=functions, type_ignores=[]), "reference publication handlers", "exec"), reference)
    bitcoin_tree = ast.parse((ref / "basicswap/interface/btc/btc.py").read_text())
    bitcoin = next(node for node in bitcoin_tree.body if isinstance(node, ast.ClassDef)
                   and node.name == "BTCInterface")
    verify_message = next(node for node in bitcoin.body if isinstance(node, ast.FunctionDef)
                          and node.name == "verifyMessage")
    signature_reference = {"PublicKey": PublicKey, "base64": base64, "sha256": sha256,
                           "hash160": hash160, "SerialiseNumCompact": SerialiseNumCompact}
    exec(compile(ast.Module(body=[verify_message], type_ignores=[]), "reference message verifier", "exec"), signature_reference)
    silent = SimpleNamespace(debug=lambda *args: None, info=lambda *args: None,
                             id=lambda value: "fixture", addr=lambda value: "fixture")
    signature_peer = SimpleNamespace(chainparams=lambda: part_params, _log=silent,
        decodeAddress=lambda value: decodeAddress(value)[1:])
    def verify_signature(address, message, signature):
        return signature_reference["verifyMessage"](signature_peer, address, message, signature)

    def prepared_publication(incoming, kind, sender=maker, **changes):
        options = outgoing(kind, sender, relay_signer, broadcast)
        if kind == "offer":
            options.update(fee_rate_from=1000, fee_rate_to=2000)
        options.update(changes)
        return run([incoming], outbound=options)["outbound"]

    def inspect_publication(output, kind):
        event = output["event"]
        assert verifyEvent(event), "reference rejected publication event signature"
        raw = base64.b64decode(event["content"])
        work = smsgGetPOWHash(raw)
        assert raw[:4] == work[:4], "publication work checksum differs"
        assert int.from_bytes(work, "little") <= (0xFFFFFF << (8*27)), "publication work target failed"
        assert output["id"] == smsgGetID(raw).hex(), "publication identifier differs"
        decoded = smsgDecrypt(broadcast.secret, raw, output_dict=True)
        assert decoded["pubkey_from"] == maker.public_key.format().hex(), "publication maker differs"
        payload = bytes.fromhex(decoded["hex"])
        assert payload[0] == kind, "publication kind differs"
        message = (OfferMessage if kind == 1 else OfferRevokeMessage)()
        message.from_bytes(payload[1:])
        assert message.to_bytes() == payload[1:], "publication serialization differs"
        return {"recipient": broadcast.secret.hex(), "event": event}, message, payload

    def reference_revoke(payload, offer_id, sender_address, *, known=True, accept=True):
        record = SimpleNamespace(active_ind=1, expire_at=NOW+600,
            addr_from=pubkeyToAddress(PREFIX, maker.public_key.format()))
        state = {"updated": False, "stored": False}
        def update(offer, cursor, keys):
            assert offer.active_ind == 2, "reference did not withdraw offer"
            state["updated"] = True
        def store(identifier, signature):
            assert identifier == offer_id, "reference stored another offer withdrawal"
            state["stored"] = True
            return True
        peer = SimpleNamespace(network_addr=pubkeyToAddress(PREFIX, broadcast.public_key.format()),
            getSmsgMsgBytes=lambda msg: payload[1:], getTime=lambda: NOW,
            _expired_offer_revokes=[], openDB=lambda: object(), closeDB=lambda cursor: None,
            getOffer=lambda identifier, cursor: record if known else None,
            ci=lambda coin: SimpleNamespace(verifyMessage=verify_signature),
            updateDB=update, storeOfferRevoke=store, log=silent, ws_server=None)
        msg = {"to": peer.network_addr, "from": sender_address}
        try:
            reference["processOfferRevoke"](peer, msg)
        except ValueError:
            if accept:
                raise RuntimeError("reference refused maker withdrawal") from None
        else:
            if accept:
                assert state["updated"] if known else state["stored"], "reference withdrawal was not applied"
            else:
                assert not state["updated"] and not state["stored"], "reference accepted invalid withdrawal"

    maker_address = pubkeyToAddress(PREFIX, maker.public_key.format())
    for coin_from, coin_to in [(9,3), (3,9), (6,2), (2,6)]:
        terms = copy.deepcopy(offer)
        terms.coin_from, terms.coin_to = coin_from, coin_to
        terms.amount_negotiable = False
        terms.lock_value = 7200
        terms.time_valid = 600
        incoming = envelope(b"\x01" + terms.to_bytes(), maker, broadcast, relay_signer)
        output = prepared_publication(incoming, "offer")
        item, decoded, _ = inspect_publication(output, 1)
        assert (decoded.coin_from, decoded.coin_to) == (coin_from, coin_to), "offer direction changed"
        assert decoded.fee_rate_from == 1000 and decoded.fee_rate_to == 2000, "publication fees changed"
        assert not decoded.amount_negotiable and not decoded.rate_negotiable, "publication enabled negotiation"
        assert decoded.auto_accept_type == 0 and decoded.message_nets == "nostr", "publication authority changed"
        assert output["valid_until"] == NOW+600 and output["expires"] == NOW+3600, "publication deadlines differ"
        policy = SimpleNamespace(coin_clients={coin: {"use_csv": True} for coin in (coin_from, coin_to)},
            chain="regtest", min_sequence_lock_seconds=7200, max_sequence_lock_seconds=345600,
            is_reverse_ads_bid=lambda left, right: left in (6, 9))
        reference["validateOfferLockValue"](policy, decoded.swap_type, coin_from, coin_to,
                                              decoded.lock_type, decoded.lock_value)
        reference["validateOfferValidTime"](policy, decoded.swap_type, coin_from, coin_to, decoded.time_valid)
        revoked = prepared_publication(item, "revoke")
        _, revoke, payload = inspect_publication(revoked, 11)
        identifier = bytes.fromhex(output["id"])
        assert revoke.offer_msg_id == identifier, "withdrawal references another offer"
        assert verify_signature(maker_address, identifier.hex()+"_revoke",
                                base64.b64encode(revoke.signature).decode()), "withdrawal maker signature failed"
        reference_revoke(payload, identifier, maker_address)
        reference_revoke(payload, identifier, maker_address, known=False)
        corrupted = copy.deepcopy(revoke)
        corrupted.signature = bytes([corrupted.signature[0]]) + bytes(64)
        bad_payload = b"\x0b" + corrupted.to_bytes()
        reference_revoke(bad_payload, identifier, maker_address, accept=False)
        reference_revoke(bad_payload, identifier, maker_address, known=False, accept=False)
        options = outgoing("revoke", taker, relay_signer, broadcast)
        run([item], outbound=options, accept=False)
        options = outgoing("offer", maker, relay_signer, broadcast)
        options.update(fee_rate_from=1000, fee_rate_to=2000, finish_at=NOW+600)
        run([incoming], outbound=options, accept=False)
        options = outgoing("revoke", maker, relay_signer, broadcast)
        options["finish_at"] = NOW+600
        run([item], outbound=options, accept=False)
        if coin_from == 9:
            for from_fee, to_fee in [(0, 2000), (1000, 0), (None, 2000), (1000, None)]:
                options = outgoing("offer", maker, relay_signer, broadcast)
                options.update(fee_rate_from=from_fee, fee_rate_to=to_fee)
                run([incoming], outbound=options, accept=False)

    # Commercial direction and both currently recognized swap protocol families.
    for coin_from, coin_to, protocol, swap_type in [(3,9,7,5), (2,6,6,5), (6,2,7,5), (2,3,5,1), (3,2,4,1)]:
        alt = copy.deepcopy(offer)
        alt.coin_from, alt.coin_to, alt.protocol_version, alt.swap_type = coin_from, coin_to, protocol, swap_type
        payload = b"\x01" + alt.to_bytes()
        compare(envelope(payload, maker, broadcast, relay_signer), payload, maker)

    # Rewrapping on another relay key leaves the SMSG identity unchanged.
    bridged = copy.deepcopy(offer_item)
    bridged["event"] = signEvent(PrivateKey().secret, bridged["event"])
    assert run([bridged])["messages"][0]["id"] == offer_id.hex(), "bridge identity changed"
    # Expiry is checked at the message and advertisement levels.
    run([offer_item], now=NOW+3600, accept=False)
    short = copy.deepcopy(offer); short.time_valid = 600
    run([envelope(b"\x01"+short.to_bytes(), maker, broadcast, relay_signer)], now=NOW+601, accept=False)
    run([envelope(offer_payload, maker, broadcast, relay_signer, sent=NOW+601)], accept=False)
    wrong_recipient = copy.deepcopy(offer_item); wrong_recipient["recipient"] = PrivateKey().secret.hex()
    run([wrong_recipient], accept=False)

    # Outer authentication, explicit network tag, lifetime consistency and bounds.
    for field, value, resign in [("id", "00"*32, False), ("sig", "00"*64, False),
        ("kind", 1, True), ("tags", [["t","other"],["expiration",str(NOW+3600)]], True),
        ("tags", [["t","bsx"],["expiration",str(NOW+3599)]], True),
        ("tags", [["t","bsx"],["expiration",str(NOW+3600)],["expiration",str(NOW+3600)]], True),
        ("created_at", NOW+601, True), ("content", "!", True), ("content", "a"*80000, False)]:
        bad = copy.deepcopy(offer_item); bad["event"][field] = value
        if resign: bad["event"] = signEvent(relay_signer.secret, bad["event"])
        run([bad], accept=False)

    raw = base64.b64decode(offer_item["event"]["content"])
    for cut in [0, 1, 8, 23, 39, 72, 104, 108, len(raw)-1]:
        bad = copy.deepcopy(offer_item); bad["event"] = event_for(raw[:cut], relay_signer)
        run([bad], accept=False)
    for offset in [8, 10, 39, 72, 104, len(raw)-1]:
        mutated = bytearray(raw); mutated[offset] ^= 1
        bad = copy.deepcopy(offer_item); bad["event"] = event_for(bytes(mutated), relay_signer)
        run([bad], accept=False)

    # Recompute the recipient MAC so deeper padding/signature/length checks execute.
    shared = broadcast.ecdh(raw[39:72]); keys = hashlib.sha512(shared).digest()
    plain = AES.new(keys[:32], AES.MODE_CBC, raw[23:39]).decrypt(raw[108:])
    for offset in [0, 1, 2, 22, 87, len(plain)-1]:
        modified = bytearray(plain); modified[offset] ^= 1
        ciphertext = AES.new(keys[:32], AES.MODE_CBC, raw[23:39]).encrypt(bytes(modified))
        mac = hmac.new(keys[32:], raw[11:19]+raw[23:39]+ciphertext, hashlib.sha256).digest()
        changed = raw[:72]+mac+raw[104:108]+ciphertext
        bad = copy.deepcopy(offer_item); bad["event"] = event_for(changed, relay_signer)
        run([bad], accept=False)

    # Route keys, identities and offer binding remain mandatory after valid decryption.
    for data_changes, outer in [({"req_pubkey": PrivateKey().public_key_xonly.format().hex()}, maker_route),
        ({"offer_id": bytes(reversed(offer_id)).hex()}, maker_route),
        ({"bsx_address": pubkeyToAddress(PREFIX, taker.public_key.format())}, maker_route),
        ({}, PrivateKey())]:
        bad_ack = envelope(connect_payload(maker, maker_route, ack=True, **data_changes), maker, taker, outer)
        run([offer_item, req_item, bad_ack, revoke_item], flow=True, accept=False)
    bad_request = envelope(req_payload, maker, maker, taker_route)
    run([offer_item, bad_request, ack_item, revoke_item], flow=True, accept=False)
    bad_revoke = envelope(revoke_payload, taker, broadcast, relay_signer)
    run([bad_revoke], accept=False)

    # Strict parsing deviations deliberately reject ambiguous encodings accepted by Python.
    for payload in [offer_payload+b"\x08\x07", offer_payload+b"\xa8\x01\xff", b"\x01\x08\x87\x00",
                    b"\x01\xaa\x01\x04x", b"\x01\x08"+b"\xff"*10]:
        run([envelope(payload, maker, broadcast, relay_signer)], accept=False)
    print(f"BasicSwap {REFERENCE_COMMIT}: {checks} offline differential checks passed; no network or funds used.")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Exceptions above contain static reasons or the adapter's sanitized errors only.
        print(f"BasicSwap fixture failure: {error}", file=sys.stderr)
        sys.exit(1)
