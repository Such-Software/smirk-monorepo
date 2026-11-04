#!/usr/bin/env python3
"""Loopback qualification of pinned BasicSwap Nostr transport and route handlers.

Wallet lookup, command dispatch and SQLite lifetime are test adapters. This is
not BasicSwap.start(), a coin daemon, an offer validator or a settlement service.
Keys and the upstream SQLite schema remain in memory. Pipes carry public results.
"""
import argparse
import errno
import json
import logging
from pathlib import Path
import secrets
import sqlite3
import socket
import subprocess
import sys
import threading
import time
from types import SimpleNamespace
from urllib.parse import urlsplit

REFERENCE = "277b46b0278f1cc76199f7e847988647a1b36e38"
PREFIX = 118


class TransportShutdownError(RuntimeError):
    def __init__(self, code, error_number=None, cause_class=None):
        self.code = code
        self.error_number = error_number
        self.cause_class = cause_class
        super().__init__(code)


def stop_transport(client, timeout=3):
    """Wake and join readers before destructive close, within one global deadline."""
    deadline = time.monotonic() + timeout
    client.abort_event.set()
    client._stop_event.set()
    client._publish_wake.set()
    caller = threading.current_thread()
    owned = {client._publisher, *client.relays}
    stop_failure = []
    wake_failed = False
    wake_error = None

    def wake_readers():
        nonlocal wake_failed, wake_error
        for relay in client.relays:
            relay.delay_event.set()
            timer = relay._resub_timer
            if isinstance(timer, threading.Timer):
                owned.add(timer)
                timer.cancel()
            app = relay.ws
            if app is None:
                continue
            app.keep_running = False
            stop_ping = getattr(app, "stop_ping", None)
            if stop_ping is not None:
                stop_ping.set()
            ping = app.ping_thread
            if ping is not None:
                owned.add(ping)
            connection = app.sock
            raw_socket = connection.sock if connection is not None else None
            if raw_socket is not None:
                try:
                    # WebSocket.close can return early once connected is false
                    # while its reader still waits. Wake the raw socket even in
                    # that state. Recheck because run_forever can create it late.
                    raw_socket.shutdown(socket.SHUT_RDWR)
                except OSError as error:
                    if error.errno not in (errno.EBADF, errno.ENOTCONN):
                        wake_failed = True
                        wake_error = error.errno

    def request_cancel(relay):
        try:
            # Upstream cancellation takes a lock. Keep that wait inside an
            # owned worker and the same deadline as socket and thread cleanup.
            relay.cancelResubscribe()
        except Exception as error:
            stop_failure.append((type(error).__name__, error.errno if isinstance(error, OSError) else None))

    def request_stop():
        try:
            client.stop()
        except Exception as error:
            stop_failure.append((type(error).__name__, error.errno if isinstance(error, OSError) else None))

    wake_readers()
    for relay in client.relays:
        cancellation = threading.Thread(target=request_cancel, args=(relay,), daemon=True)
        owned.add(cancellation)
        cancellation.start()
    stopper = None
    while True:
        wake_readers()
        # This dedicated fixture process owns every background thread. Track
        # actual threads, including callbacks whose upstream owner refs cleared.
        owned.update(thread for thread in threading.enumerate() if thread is not caller)
        alive = [thread for thread in owned if thread.is_alive()]
        if not alive:
            # A final snapshot catches a child started just as its owner exited.
            owned.update(thread for thread in threading.enumerate() if thread is not caller)
            alive = [thread for thread in owned if thread.is_alive()]
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            code = "transport_threads_alive" if alive else "transport_shutdown_deadline"
            raise TransportShutdownError(code, wake_error if wake_failed else None)
        if not alive:
            if stopper is None:
                # WebSocketApp.close clears app.sock and closes its descriptor.
                # Keep the reader's handle available for repeated wakeups until
                # every reader and ping/callback owner has exited, then run
                # normal upstream stop.
                stopper = threading.Thread(target=request_stop, daemon=True)
                owned.add(stopper)
                stopper.start()
                continue
            break
        alive[0].join(timeout=min(0.02, remaining))
    if stop_failure:
        cause_class, error_number = stop_failure[0]
        raise TransportShutdownError("transport_stop_failed", error_number, cause_class)
    if wake_failed:
        raise TransportShutdownError("transport_socket_shutdown_failed", wake_error)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", required=True, type=Path)
    parser.add_argument("--relay", required=True)
    args = parser.parse_args()
    url = urlsplit(args.relay)
    if (url.scheme != "ws" or url.hostname != "127.0.0.1" or not url.port
            or url.username or url.password or url.query or url.fragment or url.path not in ("", "/")):
        raise ValueError("peer requires a literal IPv4 loopback relay without credentials")
    ref = args.reference.resolve()
    head = subprocess.check_output(["git", "-C", str(ref), "rev-parse", "HEAD"], text=True).strip()
    dirty = subprocess.check_output(["git", "-C", str(ref), "status", "--porcelain"], text=True)
    if head != REFERENCE or dirty:
        raise RuntimeError("reference checkout must be clean at the pinned commit")

    # Constrain dependency-initiated sockets as well as the explicit relay URL.
    def audit(event, arguments):
        if event == "socket.connect" and arguments[1] != ("127.0.0.1", url.port):
            raise RuntimeError("reference socket destination is outside the loopback fixture")
    sys.addaudithook(audit)
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(ref))
    logging.disable(logging.CRITICAL)
    from coincurve import PrivateKey
    from basicswap.basicswap_util import MessageNetworks
    from basicswap.chainparams import Coins
    from basicswap.db import DBMethods, DirectMessageRoute, Offer, create_db_
    from basicswap.messages_npb import OfferMessage, ConnectReqMessage
    from basicswap.network.nostr.client import NostrClient
    from basicswap.network.nostr.nostr import readNostrMsgs, sendNostrMsg
    from basicswap.network.nostr.routes import (
        prepareNostrMessageRoute, processNostrConnectRequest, processConnectRequestAck,
    )
    from basicswap.util.address import pubkeyToAddress, toWIF
    from basicswap.util import ensure

    class Peer(DBMethods):
        SMSG_SECONDS_IN_HOUR = 3600
        debug = False
        num_nostr_messages_sent = 0
        num_nostr_messages_received = 0

        def __init__(self):
            self.log = SimpleNamespace(**{name: lambda *args: None for name in
                ("info", "debug", "warning", "error")}, id=lambda _: "fixture")
            self.key, discovery, route = PrivateKey(), PrivateKey(), PrivateKey()
            self.address = pubkeyToAddress(PREFIX, self.key.public_key.format())
            self.network_key = toWIF(239, discovery.secret)
            self.network_addr = pubkeyToAddress(PREFIX, discovery.public_key.format())
            self.client = NostrClient([args.relay], route.secret, self.log)
            self.network = {"type": "nostr", "client": self.client}
            self.delay_event = self.client.abort_event
            self.db = sqlite3.connect(":memory:")
            create_db_(self.db, self.log)
            self.db.commit()
            self.offer = None
            self.expected_offer = None
            self.remote_public = None
            self.requests = self.acks = self.dispatched = self.refused = 0

        def getTime(self):
            return int(time.time())

        def logIDB(self, _):
            return "fixture"

        def openDB(self, cursor=None):
            return cursor if cursor is not None else self.db.cursor()

        def closeDB(self, cursor, commit=True):
            if commit:
                self.db.commit()
            cursor.close()

        def ci(self, coin):
            ensure(coin == Coins.PART, "fixture only supplies messaging address conversion")
            return SimpleNamespace(pubkey_to_address=lambda key: pubkeyToAddress(PREFIX, key))

        def getPrivkeyForAddress(self, cursor, address):
            ensure(address == self.address, "fixture has no private key for this address")
            return self.key.secret

        def getPubkeyForAddress(self, cursor, address):
            ensure(self.remote_public is not None
                   and address == pubkeyToAddress(PREFIX, self.remote_public), "unknown fixture recipient")
            return self.remote_public

        def getActiveNetwork(self, network):
            ensure(network == MessageNetworks.NOSTR, "fixture only supports Nostr")
            return self.network

        def getMessageRoute(self, network, local, remote, cursor=None):
            own = cursor is None
            cursor = self.openDB(cursor)
            try:
                return self.queryOne(DirectMessageRoute, cursor, {
                    "network_id": network, "smsg_addr_local": local, "smsg_addr_remote": remote})
            finally:
                if own:
                    self.closeDB(cursor)

        def checkConnectRequestRateLimit(self, _):
            ensure(self.requests < 8, "fixture connection request limit reached")

        def dispatchPendingRouteBids(self, route_id, cursor):
            # Observe the callback without constructing or dispatching a funded bid.
            self.dispatched += 1

        def sendMessage(self, sender, recipient, payload, valid, cursor, **options):
            ensure(options.pop("message_nets") == "nostr", "fixture requires Nostr-only messaging")
            return sendNostrMsg(self, self.network, sender, recipient, bytes.fromhex(payload), valid, cursor, **options)

        def processMsg(self, msg):
            try:
                payload = bytes.fromhex(msg["hex"])
                ensure(payload[0] == 14, "fixture only dispatches connection messages")
                request = ConnectReqMessage()
                request.from_bytes(payload[1:])
                data = json.loads(request.request_data)
                ensure(data["offer_id"] == self.expected_offer, "unexpected fixture offer")
                if request.request_type == 2:
                    processConnectRequestAck(self, msg, request, data)
                    self.acks += 1
                else:
                    ensure(request.request_type == 1 and request.network_type == 3, "unexpected request type")
                    ensure(self.offer and self.offer.expire_at > self.getTime(), "fixture offer is unavailable")
                    ensure(msg["from"] == data["bsx_address"] and msg["to"] == self.offer.addr_from, "request address mismatch")
                    ensure(data["amount_from"] == 10_000_000_000 and data["amount_to"] == 100_000_000, "request amount mismatch")
                    cursor = self.openDB()
                    try:
                        processNostrConnectRequest(self, self.network, msg, data, self.offer, cursor)
                    finally:
                        self.closeDB(cursor)
                    self.requests += 1
            except Exception:
                self.refused += 1
                raise

        def offer_to(self, recipient):
            ensure(self.expected_offer is None, "fixture already has an exchange")
            self.remote_public = bytes.fromhex(recipient)
            offer = OfferMessage(protocol_version=7, coin_from=9, coin_to=3,
                amount_from=10_000_000_000, amount_to=100_000_000, min_bid_amount=10_000_000_000,
                time_valid=3600, lock_type=2, lock_value=3600, swap_type=5, message_nets="nostr")
            cursor = self.openDB()
            try:
                offer_id = sendNostrMsg(self, self.network, self.address,
                    pubkeyToAddress(PREFIX, self.remote_public), b"\x01" + offer.to_bytes(), 3600, cursor)
                self.expected_offer = offer_id.hex()
                self.offer = Offer(offer_id=offer_id, active_ind=1, was_sent=1,
                    addr_from=self.address, expire_at=self.getTime() + 3600)
                self.add(self.offer, cursor)
            finally:
                self.closeDB(cursor)
            return {"offerId": self.expected_offer}

        def request_to(self, recipient):
            ensure(self.expected_offer is None, "fixture already has an exchange")
            self.remote_public = bytes.fromhex(recipient)
            # This tests ACK transport, not Smirk offer publication or maker consent.
            self.expected_offer = secrets.token_hex(28)
            cursor = self.openDB()
            try:
                prepareNostrMessageRoute(self, self.network, {"offer_id": self.expected_offer,
                    "amount_from": 10_000_000_000, "amount_to": 100_000_000},
                    self.address, pubkeyToAddress(PREFIX, self.remote_public), cursor, 3600, "nostr")
            finally:
                self.closeDB(cursor)
            return {"offerId": self.expected_offer}

        def status(self):
            readNostrMsgs(self, self.network)
            cursor = self.openDB()
            try:
                routes = [{"active": row.active_ind == 1,
                           "localKey": json.loads(row.route_data)["local_pubkey"],
                           "remoteKey": json.loads(row.route_data).get("remote_pubkey")}
                          for row in self.query(DirectMessageRoute, cursor)]
            finally:
                self.closeDB(cursor)
            return {"connected": self.client.numConnected(), "receiving": self.client.numReceiving(),
                    "requests": self.requests, "acks": self.acks, "dispatched": self.dispatched,
                    "refused": self.refused, "routes": routes,
                    "received": self.client.num_messages_received,
                    "sent": self.client.num_messages_sent,
                    "frames": sum(relay.num_events_received for relay in self.client.relays)}

    peer = Peer()
    peer.client.start()
    try:
        for line in iter(lambda: sys.stdin.readline(4097), ""):
            if len(line) > 4096:
                raise RuntimeError("reference command exceeds size limit")
            command = json.loads(line)
            operation = command["operation"]
            if operation == "status":
                result = peer.status()
            elif operation == "offer":
                result = peer.offer_to(command["recipient"])
            elif operation == "request":
                result = peer.request_to(command["recipient"])
            elif operation == "stop":
                break
            else:
                raise ValueError("unsupported reference command")
            print(json.dumps(result), flush=True)
    finally:
        try:
            stop_transport(peer.client)
        finally:
            peer.db.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        code = error.code if isinstance(error, TransportShutdownError) else "fixture_exception"
        diagnostic = {"fixture_error": type(error).__name__, "code": code}
        if isinstance(error, TransportShutdownError) and error.error_number is not None:
            diagnostic["errno"] = error.error_number
        if isinstance(error, TransportShutdownError) and error.cause_class is not None:
            diagnostic["cause_class"] = error.cause_class
        print(json.dumps(diagnostic), file=sys.stderr)
        sys.exit(1)
