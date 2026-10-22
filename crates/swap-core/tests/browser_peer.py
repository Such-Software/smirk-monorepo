#!/usr/bin/env python3
"""Pinned, in-memory BasicSwap message peer. Input and output stay on child pipes.

Only public keys, encrypted events and public validation results leave the peer.
No relay or wallet daemon is started. Private keys are random and process-local.
"""
import argparse
import base64
import json
from pathlib import Path
import subprocess
import sys

REFERENCE = "277b46b0278f1cc76199f7e847988647a1b36e38"
NOW = 1_800_000_000
PREFIX = 118


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path, required=True)
    args = parser.parse_args()
    ref = args.reference.resolve()
    head = subprocess.check_output(["git", "-C", str(ref), "rev-parse", "HEAD"], text=True).strip()
    dirty = subprocess.check_output(["git", "-C", str(ref), "status", "--porcelain"], text=True)
    if head != REFERENCE or dirty:
        raise RuntimeError("reference checkout must be clean at the pinned commit")
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(ref))
    from coincurve import PrivateKey
    from basicswap.messages_npb import OfferMessage, ConnectReqMessage
    from basicswap.network.nostr.client import signEvent, verifyEvent
    from basicswap.util.address import pubkeyToAddress
    from basicswap.util.smsg import smsgEncrypt, smsgDecrypt, smsgGetID, smsgGetPOWHash

    maker, route = PrivateKey(), PrivateKey()
    offer_id = None

    def envelope(payload, recipient, now):
        raw = smsgEncrypt(maker.secret, recipient, payload, smsg_timestamp=now,
                          smsg_ttl=3600, difficulty_target=0x207FFFFF)
        return signEvent(route.secret, {"created_at": now, "kind": 4859,
            "tags": [["t", "bsx"], ["expiration", str(now+3600)]],
            "content": base64.b64encode(raw).decode()})

    def parse(event):
        if not verifyEvent(event):
            raise RuntimeError("reference rejected event signature")
        raw = base64.b64decode(event["content"])
        work = smsgGetPOWHash(raw)
        if raw[:4] != work[:4] or int.from_bytes(work, "little") > (0xFFFFFF << (8*27)):
            raise RuntimeError("reference rejected SMSG work")
        decoded = smsgDecrypt(maker.secret, raw, output_dict=True)
        payload = bytes.fromhex(decoded["hex"])
        if payload[0] != 14:
            raise RuntimeError("reference expected a connection message")
        msg = ConnectReqMessage()
        msg.from_bytes(payload[1:])
        data = json.loads(msg.request_data)
        sender = bytes.fromhex(decoded["pubkey_from"])
        if data["nostr_pubkey"] != event["pubkey"] or data["bsx_address"] != pubkeyToAddress(PREFIX, sender):
            raise RuntimeError("reference rejected route identity")
        return msg, data, sender

    def connection(recipient, offer, now, requested=None):
        data = {"offer_id": offer, "bsx_address": pubkeyToAddress(PREFIX, maker.public_key.format()),
                "nostr_pubkey": route.public_key_xonly.format().hex()}
        if requested is None:
            data.update(amount_from=10_000_000_000, amount_to=100_000_000)
        else:
            data["req_pubkey"] = requested
        msg = ConnectReqMessage(network_type=3, network_data=b"bsx", request_type=1 if requested is None else 2,
                                request_data=json.dumps(data).encode())
        return envelope(b"\x0e" + msg.to_bytes(), recipient, now)

    for line in iter(lambda: sys.stdin.readline(2 * 1024 * 1024 + 1), ""):
        if len(line) > 2 * 1024 * 1024:
            raise RuntimeError("reference input exceeds size limit")
        command = json.loads(line)
        operation = command["operation"]
        now = int(command.get("now", NOW))
        if operation == "offer":
            offer = OfferMessage(protocol_version=7, coin_from=9, coin_to=3,
                amount_from=10_000_000_000, amount_to=100_000_000, min_bid_amount=10_000_000_000,
                time_valid=3600, lock_type=2, lock_value=3600, swap_type=5, message_nets="nostr")
            event = envelope(b"\x01" + offer.to_bytes(), bytes.fromhex(command["recipient"]), now)
            offer_id = smsgGetID(base64.b64decode(event["content"])).hex()
            response = {"event": event}
        elif operation == "ack":
            msg, data, sender = parse(command["event"])
            if msg.request_type != 1 or data["offer_id"] != offer_id:
                raise RuntimeError("reference rejected request binding")
            if data["amount_from"] != 10_000_000_000 or data["amount_to"] != 100_000_000:
                raise RuntimeError("reference rejected request amounts")
            response = {"event": connection(sender, offer_id, now, data["nostr_pubkey"])}
        elif operation == "request":
            if offer_id is None:
                raise RuntimeError("reference offer is missing")
            response = {"event": connection(bytes.fromhex(command["recipient"]), offer_id, now)}
        elif operation == "check_ack":
            msg, data, _ = parse(command["event"])
            if msg.request_type != 2 or data["offer_id"] != offer_id or data["req_pubkey"] != route.public_key_xonly.format().hex():
                raise RuntimeError("reference rejected ACK binding")
            response = {"accepted": True}
        else:
            raise RuntimeError("unsupported reference operation")
        print(json.dumps(response), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Never emit arbitrary exception values or input bodies.
        print("reference peer failed: " + type(error).__name__, file=sys.stderr)
        sys.exit(1)
