#!/usr/bin/env python3
"""Public reverse role vectors from the exact stock constructors, SQLite and serializer.

No engine is imported, no wallet is opened and no network connection is allowed.
The existing forward generator and its historical output remain unchanged.
"""
import argparse
import ast
import importlib.util
import json
from pathlib import Path
import sqlite3
import sys
from types import SimpleNamespace

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
HELPER = ROOT / 'scripts/generate-basicswap-bid-role-fixtures.py'
spec = importlib.util.spec_from_file_location('stock_forward_fixture_source', HELPER)
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)
g.SOURCES += ('basicswap/messages_npb.py', 'basicswap/util/integer.py')
OUTPUT = ROOT / 'crates/basicswap-desktop-engine/tests/fixtures/stock-reverse-bid-roles.json'


def generate(reference):
    sources = g.pinned_sources(reference)
    text = (reference / 'basicswap/basicswap.py').read_text()
    owner = next(n for n in ast.parse(text).body if isinstance(n, ast.ClassDef) and n.name == 'BasicSwap')
    save = next(n for n in owner.body if isinstance(n, ast.FunctionDef) and n.name == 'saveBidInSession')
    def prohibit(event, args):
        if event in ('socket.__new__', 'socket.connect', 'socket.getaddrinfo'):
            raise g.Refusal('network_prohibited')
        if event == 'sqlite3.connect' and args[0] != ':memory:':
            raise g.Refusal('only_memory_database_allowed')
        if event == 'import' and args[0] == 'basicswap.basicswap':
            raise g.Refusal('stock_instance_module_import_prohibited')
    sys.addaudithook(prohibit)
    sys.path.insert(0, str(reference))
    from basicswap import db
    from basicswap.ui.util import describeBid
    from basicswap.basicswap_util import BidStates, SwapTypes
    from basicswap.chainparams import Coins
    from basicswap.util import format_amount, make_int
    from basicswap.messages_npb import ADSBidIntentMessage
    intent_method = next(n for n in owner.body if isinstance(n, ast.FunctionDef) and n.name == 'getADSBidIntentMessage')
    intent_namespace = {'ADSBidIntentMessage': ADSBidIntentMessage}
    exec(compile(ast.Module(body=[intent_method], type_ignores=[]), str(reference / 'basicswap/basicswap.py'), 'exec'), intent_namespace)
    g.need(Path(describeBid.__code__.co_filename).resolve() == reference / 'basicswap/ui/util.py', 'wrong_serializer')
    namespace = {'Offer': db.Offer}
    exec(compile(ast.Module(body=[save], type_ignores=[]), str(reference / 'basicswap/basicswap.py'), 'exec'), namespace)
    class Store(db.DBMethods):
        saveBidInSession = namespace['saveBidInSession']
        def notifyBidChanged(self, *_):
            raise g.Refusal('notification_prohibited')
    class Coin:
        def __init__(self, coin): self.coin = coin
        def coin_name(self): return 'Litecoin' if self.coin == Coins.LTC else 'Wownero'
        def ticker(self): return 'LTC' if self.coin == Coins.LTC else 'WOW'
        def COIN(self): return 10 ** self.places()
        def places(self): return 8 if self.coin == Coins.LTC else 11
        def format_amount(self, value): return format_amount(value, self.places())
        def make_int(self, value, r=0): return make_int(value, self.places(), r=r)
    client = SimpleNamespace(ci=lambda c: Coin(c), is_reverse_ads_bid=lambda *_: True,
                             getAddressLabel=lambda *_: [''], debug=False, debug_ui=False)
    ltc, wow = 10000000, 200000000000
    offer = db.Offer(coin_from=Coins.WOW, coin_to=Coins.LTC, swap_type=SwapTypes.XMR_SWAP, rate=ltc * 10**11 // wow)
    roles = {}
    for role, method, state, address in (
        ('Taker', 'postXmrBid', BidStates.BID_REQUEST_SENT, 'PublicLocalMessagingAddressMarker1'),
        ('Maker', 'processADSBidReversed', BidStates.BID_RECEIVED, 'PublicPeerMessagingAddressMarker1')):
        fn = next(n for n in owner.body if isinstance(n, ast.FunctionDef) and n.name == method)
        calls = [n for n in ast.walk(fn) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == 'Bid']
        if role == 'Taker':
            calls = [c for c in calls if any(k.arg == 'amount' and isinstance(k.value, ast.Name) and k.value.id == 'amount_to' for k in c.keywords)]
        g.need(len(calls) == 1, 'unique_reverse_constructor_required')
        call = calls[0]
        amounts = {k.arg: ast.unparse(k.value) for k in call.keywords if k.arg in ('amount', 'amount_to')}
        expected = {'amount': 'amount_to', 'amount_to': 'amount'} if role == 'Taker' else {'amount': 'bid_data.amount_to', 'amount_to': 'bid_data.amount_from'}
        g.need(amounts == expected, 'stock_reverse_constructor_amount_order_changed')
        flags = {k.arg: ast.literal_eval(k.value) for k in call.keywords if k.arg in g.ROLE_FIELDS}
        # These are chain-normalized database amounts, deliberately unlike the offer order.
        row = db.Bid(protocol_version=7, bid_id=bytes([6])*28, offer_id=bytes([5])*28, active_ind=1,
                     amount=ltc, amount_to=wow, rate=wow * 10**8 // ltc, created_at=1000, expire_at=4600,
                     bid_addr=address, message_nets='nostr', **flags)
        row.setState(state, 1000)
        connection = sqlite3.connect(':memory:')
        try:
            cursor = connection.cursor(); db.create_table(cursor, 'bids', db.extract_schema()['bids'])
            store = Store(); store.saveBidInSession(row.bid_id, row, cursor, notify=False)
            restored = store.queryOne(db.Bid, cursor, {'bid_id': row.bid_id})
            wire = describeBid(client, restored, None, offer, None, [], False, False, for_api=True)
            entry = {'constructor_method': method, 'constructor_sha256': g.sha(ast.get_source_segment(text, call).encode()),
                     'constructor_flags': flags, 'stored_ltc_atoms': str(restored.amount), 'stored_wow_atoms': str(restored.amount_to),
                     'wire': {k: wire[k] for k in g.WIRE_FIELDS}}
            if role == 'Maker':
                restored.setState(BidStates.BID_REQUEST_ACCEPTED, 1001)
                store.saveBidInSession(row.bid_id, restored, cursor, notify=False)
                accepted = store.queryOne(db.Bid, cursor, {'bid_id': row.bid_id})
                accepted_wire = describeBid(client, accepted, None, offer, None, [], False, False, for_api=True)
                entry['accepted_wire'] = {k: accepted_wire[k] for k in g.WIRE_FIELDS}
            if role == 'Taker':
                packet = intent_namespace['getADSBidIntentMessage'](SimpleNamespace(), restored, offer)
                encoded = packet.to_bytes(); decoded = ADSBidIntentMessage(); decoded.from_bytes(encoded)
                g.need(decoded.amount_from == wow and decoded.amount_to == ltc and decoded.protocol_version == 7, 'actual_reverse_intent_amount_order_changed')
                entry['intent'] = {'protocol': decoded.protocol_version, 'amount_from': str(decoded.amount_from), 'amount_to': str(decoded.amount_to), 'wire_sha256': g.sha(encoded)}
            roles[role] = entry
        finally:
            connection.close()
    g.need(sources == g.pinned_sources(reference), 'reference_changed')
    return {'schema': 1, 'reference_commit': g.PIN, 'source_sha256': sources,
            'generator_sha256': g.sha(Path(__file__).read_bytes()), 'helper_sha256': g.sha(HELPER.read_bytes()),
            'roles': roles, 'execution': {'database': ':memory:', 'network_calls': 0, 'stock_instances': 0, 'operational_state_access': False}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reference', type=Path, required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--write', action='store_true'); mode.add_argument('--check', action='store_true')
    args = parser.parse_args()
    data = (json.dumps(generate(args.reference), sort_keys=True, indent=2) + '\n').encode()
    if args.write: OUTPUT.write_bytes(data)
    else: g.need(OUTPUT.read_bytes() == data, 'generated_reverse_fixture_differs')
    print(json.dumps({'ok': True, 'fixture_sha256': g.sha(data), 'network_calls': 0, 'stock_instances': 0}))


if __name__ == '__main__':
    main()
