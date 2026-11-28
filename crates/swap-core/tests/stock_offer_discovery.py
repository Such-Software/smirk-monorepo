"""Run with a stock 0.19.2 Python environment and the basicswap-negotiation Rust test binary.

Build the Rust test executable with cargo test -p swap-core --lib --no-run
--features basicswap-negotiation, then pass --native-test-binary and --reference.
Stock uses in-memory SQLite, checks a synthetic bid against fixed fixture fees,
and exchanges events over pipes. No relay, wallet, chain daemon or funds are used.
"""
import argparse
import ast
import json
import logging
import os
from pathlib import Path
import re
import selectors
import sqlite3
import subprocess
import sys
import time
from types import SimpleNamespace
from unittest.mock import patch

REFERENCE = "d9313b20fc131251b50a4cf1cbcabeefbb006656"
NOW = 1_700_000_000


def require(value, message):
    if not value:
        raise RuntimeError(message)


def public_network_defaults(source):
    # Upstream ships the same shared discovery identity to every install.
    # Load it from the pinned source; never read a wallet or node config.
    for node in ast.walk(ast.parse(source.read_text())):
        if isinstance(node, ast.Dict):
            fields = {k.value: v for k, v in zip(node.keys, node.values)
                      if isinstance(k, ast.Constant) and isinstance(v, ast.Constant)}
            if "network_key" in fields and "network_pubkey" in fields:
                return fields["network_pubkey"].value, fields["network_key"].value
    raise ValueError("Stock public network defaults missing")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--native-test-binary", type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[3]
    ref = args.reference.resolve()
    head = subprocess.check_output(["git", "-C", ref, "rev-parse", "HEAD"], text=True).strip()
    require(head == REFERENCE, "Expected stock BasicSwap 0.19.2 reference commit")
    subprocess.run(["git", "-C", ref, "diff", "--quiet", "HEAD", "--", "basicswap"], check=True)
    public_key, network_key = public_network_defaults(ref / "basicswap/bin/prepare.py")
    policy = (root / "packages/extension/src/popup/native-swap-policy.ts").read_text()
    recipient = re.search(r"NATIVE_SWAP_DISCOVERY_RECIPIENT = '([0-9a-f]{66})'", policy)
    require(recipient and recipient[1] == public_key, "Product and stock discovery recipients differ")
    command = [args.native_test_binary.resolve(), "--ignored", "--exact",
               "basicswap::publication::tests::stock_discovery_event", "--nocapture"]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          env={**os.environ, "SMIRK_TEST_DISCOVERY_PUBKEY": public_key}) as native:
        try:
            output = b""
            deadline = time.monotonic() + 90
            with selectors.DefaultSelector() as selector:
                selector.register(native.stdout, selectors.EVENT_READ)
                while not re.search(rb"SMIRK_TEST_EVENT=(.+)\n", output):
                    require(selector.select(max(0, deadline - time.monotonic())), "Timed out waiting for Smirk offer")
                    chunk = os.read(native.stdout.fileno(), 65536)
                    require(chunk and len(output) + len(chunk) <= 65536, "Expected a bounded Rust offer fixture")
                    output += chunk
            event = json.loads(re.search(rb"SMIRK_TEST_EVENT=(.+)\n", output)[1])
            reply = check_stock(ref, public_key, network_key, event)
            receipt, _ = native.communicate(json.dumps(reply).encode(), timeout=30)
            require(native.returncode == 0 and b"SMIRK_TEST_REVERSE_INTENT_RECEIVED" in receipt,
                    "Smirk rejected the stock reverse bid intent")
        finally:
            if native.poll() is None:
                native.kill()
    print("Stock 0.19.2 listed the Smirk offer, matched its terms, and removed it at expiry. "
          "Smirk received a stock reverse bid intent for the same offer. SMSG-only had no common reply route.")


def check_stock(ref, public_key, network_key, event):
    def offline(name, _args):
        if name.startswith("socket."):
            raise RuntimeError("Stock discovery fixture has no network access")

    sys.addaudithook(offline)
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(ref))
    from basicswap.basicswap import BasicSwap
    from basicswap.basicswap_util import MessageNetworks, OfferStates
    from basicswap.chainparams import Coins
    from basicswap.db import create_db_
    from basicswap.interface.ltc.ltc import LTCInterface
    from basicswap.interface.wow.wow import WOWInterface
    from basicswap.network.nostr.client import NostrClient
    from basicswap.network.nostr.nostr import readNostrMsgs, sendNostrMsg
    from basicswap.util.address import pubkeyToAddress
    from coincurve import PrivateKey

    class Peer(BasicSwap):
        def __init__(self):
            self.log = logging.getLogger("stock.discovery")
            self.log.id = lambda _: "fixture"
            self.debug = self.debug_logs = False
            self.now = NOW
            self.network_addr = pubkeyToAddress(56, bytes.fromhex(public_key))
            self.network_key = network_key
            self.num_nostr_messages_received = 0
            self.fp = None
            self._possibly_revoked_offers = []
            self._debug_cases = []
            self.balance_only_coins = self.coins_without_segwit = []
            self.scriptless_coins = [Coins.WOW]
            self.min_sequence_lock_seconds = 7200
            self.max_sequence_lock_seconds = 345600
            self.SMSG_SECONDS_IN_HOUR = 3600
            self._smsg_payload_version = 2
            self.chain = "mainnet"
            self.notified = []
            self.feerates = []
            self.num_nostr_messages_sent = 0
            self.interfaces = {Coins.PART: SimpleNamespace(pubkey_to_address=lambda key: pubkeyToAddress(56, key))}
            self.coin_clients = {}
            for coin, cls in [(Coins.LTC, LTCInterface), (Coins.WOW, WOWInterface)]:
                ci = object.__new__(cls)
                ci._network = self.chain
                ci.validateFeeRate = lambda rate, concept, coin=coin: self.feerates.append((coin, rate))
                self.interfaces[coin] = ci
                self.coin_clients[coin] = {"use_csv": coin == Coins.LTC}
            self.db = sqlite3.connect(":memory:")
            create_db_(self.db, self.log)
            self.db.commit()

        def ci(self, coin):
            return self.interfaces[coin]

        def logD(self, _category, message):
            self.log.debug(message)

        def getTime(self):
            return self.now

        def openDB(self, cursor=None):
            return self.db.cursor() if cursor is None else cursor

        def closeDB(self, cursor, commit=True):
            if commit:
                self.db.commit()
            cursor.close()

        def notify(self, event, data, cursor):
            self.notified.append(data["offer_id"])

    peer = Peer()
    with patch("time.time", return_value=NOW):
        client = NostrClient(["ws://fixture.invalid"], PrivateKey().secret, peer.log)
        net = {"type": "nostr", "client": client}
        peer.delay_event = client.abort_event
        peer.active_networks = [net]
        [subscription] = client.getSubscriptionFilters()
        require(event["kind"] in subscription["kinds"] and event["created_at"] >= subscription["since"] and
                any(t[:1] == ["t"] and t[1] in subscription["#t"] for t in event["tags"]), "Stock subscription excludes Smirk offer")
        client.receiveEvent("fixture", {**event, "sig": "00" * 64})
        require(client.queue_get() is None, "Stock accepted an invalid signature")
        client.receiveEvent("fixture", event)
        readNostrMsgs(peer, net)
        [offer] = peer.listOffers(filters={"include_sent": False})
        require(offer.state == OfferStates.OFFER_RECEIVED and offer.offer_id.hex() in peer.notified and
                offer.addr_to == peer.network_addr and offer.protocol_version == 8 and offer.message_nets == "nostr"
                and (offer.coin_from, offer.coin_to) == (Coins.WOW, Coins.LTC)
                and (offer.amount_from, offer.amount_to) == (10_000_000_000, 100_000_000)
                and peer.feerates == [(Coins.WOW, 1000), (Coins.LTC, 2000)], "Stock order-book terms differ")
        require(peer.selectMessageNetString([MessageNetworks.NOSTR], offer.message_nets) == "nostr", "No stock reply route")
        client.receiveEvent("duplicate", event)
        readNostrMsgs(peer, net)
        require(len(peer.listOffers()) == 1 and peer.num_nostr_messages_received == 1, "Duplicate delivery changed stock order book")
        # Feed the real stock reverse-bid encoder a synthetic unfunded intent.
        # Deliver its signed wire event directly to the native maker via stdin.
        bidder, route = PrivateKey(), PrivateKey()
        sender = pubkeyToAddress(56, bidder.public_key.format())
        bid = SimpleNamespace(offer_id=offer.offer_id, protocol_version=8, created_at=NOW, expire_at=NOW + 600,
                              bid_addr=sender, amount=offer.amount_to, amount_to=offer.amount_from,
                              bid_id=None, message_nets="nostr")
        outgoing = []
        client.publishEvent = outgoing.append
        peer.getPrivkeyForAddress = lambda cursor, addr: bidder.secret if addr == sender else None
        def send(src, dst, payload, valid, cursor, **options):
            require(src == sender and dst == offer.addr_from and options["message_nets"] == "nostr",
                    "Stock bid intent addressed to a different maker or network")
            return sendNostrMsg(peer, net, src, dst, bytes.fromhex(payload), valid, cursor,
                                timestamp=options["timestamp"],
                                pubkey_to=offer.pk_from, sign_privkey=route.secret)
        peer.sendMessage = send
        peer.sendADSBidIntentMessage(bid, offer, None)
        [reply] = outgoing
        peer.active_networks = [{"type": "smsg"}]
        try:
            peer.selectMessageNetString([MessageNetworks.SMSG], offer.message_nets)
        except RuntimeError as error:
            require("Unable to select network" in str(error), "Unexpected stock SMSG routing error")
        else:
            raise RuntimeError("Unexpected SMSG-only return route")
        peer.now += offer.time_valid
        require(peer.listOffers() == [], "Expired offer still visible in stock active order book")
    peer.db.close()
    return reply


if __name__ == "__main__":
    main()
