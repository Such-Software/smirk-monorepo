#!/usr/bin/env python3
"""Generate public bid and received-offer fixtures through pinned stock SQLite.

No BasicSwap instance is imported or constructed. Constructor flags are read
from its AST; unchanged saveBidInSession, DBMethods.queryOne and describeBid
operate only on independent in-memory databases and inert public coin views.
"""
import argparse
import ast
import errno
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import urllib.parse
from types import SimpleNamespace

sys.dont_write_bytecode = True
PIN = '277b46b0278f1cc76199f7e847988647a1b36e38'
ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'crates/basicswap-desktop-engine/tests/fixtures/stock-bid-roles.json'
SOURCES = ('basicswap/db.py', 'basicswap/basicswap.py', 'basicswap/ui/util.py',
           'basicswap/basicswap_util.py', 'basicswap/chainparams.py', 'basicswap/util/__init__.py',
           'basicswap/js_server.py', 'basicswap/interface/base.py',
           'basicswap/interface/ltc/ltc.py', 'basicswap/interface/ltc/chainparams.py',
           'basicswap/interface/wow/wow.py', 'basicswap/interface/wow/chainparams.py')
ROLE_FIELDS = ('was_sent', 'was_received', 'in_progress')
WIRE_FIELDS = ('offer_id', 'coin_from', 'coin_to', 'amt_from', 'amt_to', 'addr_from',
               'bid_state_ind', 'created_at', 'expired_at', 'was_sent', 'was_received',
               'reverse_bid', 'message_nets')
OBSERVER_FIELDS = WIRE_FIELDS + ('ticker_from', 'ticker_to', 'bid_state',
    'created_at_timestamp', 'state_time_timestamp', 'initiate_tx', 'initiate_conf',
    'participate_tx', 'participate_conf')


class Refusal(Exception):
    pass


def need(value, cause):
    if not value:
        raise Refusal(cause)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def pinned_sources(reference):
    need(reference.is_dir() and reference.resolve() == reference, 'canonical_reference_directory_required')
    def git(*args):
        result = subprocess.run(['git', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-C', str(reference), *args], stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10)
        need(result.returncode == 0, 'reference_git_inspection_failed')
        return result.stdout
    need(git('rev-parse', 'HEAD').decode().strip() == PIN, 'wrong_reference_commit')
    need(not git('status', '--porcelain', '--untracked-files=all'), 'reference_must_be_clean')
    sources = {}
    for name in SOURCES:
        raw = (reference / name).read_bytes()
        need(raw == git('show', PIN + ':' + name), 'reference_source_changed')
        sources[name] = sha(raw)
    return sources


def constructor_flags(owner, method):
    functions = [node for node in owner.body if isinstance(node, ast.FunctionDef) and node.name == method]
    need(len(functions) == 1, 'unique_constructor_method_required')
    calls = [node for node in ast.walk(functions[0]) if isinstance(node, ast.Call)
             and isinstance(node.func, ast.Name) and node.func.id == 'Bid']
    if method == 'postXmrBid':
        calls = [call for call in calls if any(keyword.arg == 'amount'
                 and isinstance(keyword.value, ast.Name) and keyword.value.id == 'amount'
                 for keyword in call.keywords)]
    need(len(calls) == 1, 'unique_nonreverse_bid_constructor_required')
    flags = {}
    for keyword in calls[0].keywords:
        if keyword.arg not in ROLE_FIELDS:
            continue
        need(keyword.arg not in flags and isinstance(keyword.value, ast.Constant), 'literal_constructor_role_required')
        value = keyword.value.value
        need(value is None or type(value) is bool or type(value) is int and value in (0, 1), 'constructor_role_literal_invalid')
        flags[keyword.arg] = value
    return calls[0], flags


def received_offer_automation(owner, packet, raw_extension):
    methods = [node for node in owner.body if isinstance(node, ast.FunctionDef) and node.name == 'processOffer']
    need(len(methods) == 1, 'unique_received_offer_method_required')
    calls = [node for node in ast.walk(methods[0]) if isinstance(node, ast.Call)
             and isinstance(node.func, ast.Name) and node.func.id == 'Offer']
    need(len(calls) == 1, 'unique_received_offer_constructor_required')
    fields = [k.value for k in calls[0].keywords if k.arg == 'auto_accept_type']
    need(len(fields) == 1, 'received_offer_automation_expression_required')
    expr = ast.Expression(fields[0])
    allowed = (ast.Expression, ast.IfExp, ast.Compare, ast.In, ast.Constant, ast.Name, ast.Load, ast.Attribute)
    need(all(isinstance(node, allowed) for node in ast.walk(expr)), 'inert_offer_automation_expression_required')
    value = eval(compile(expr, '<stock-public-offer-expression>', 'eval'),
                 {'__builtins__': {}}, {'offer_data': packet, 'offer_bytes': raw_extension})
    need(value is None or type(value) is int and 0 <= value <= 0xffffffff, 'offer_automation_value_invalid')
    return calls[0], value


def received_offer_fixture(reference, owner, text, db, Coins, SwapTypes, Coin):
    call, automation = received_offer_automation(owner, SimpleNamespace(auto_accept_type=0), b'')
    row = db.Offer(offer_id=bytes([5]) * 28, active_ind=1, coin_from=Coins.LTC, coin_to=Coins.WOW,
                   swap_type=SwapTypes.XMR_SWAP, amount_from=10000000, amount_to=200000000000,
                   rate=2000000000000, min_bid_amount=10000000, created_at=1000, expire_at=4600,
                   addr_from='PublicPeerMessagingAddressMarker1', addr_to='PublicLocalMessagingAddressMarker1',
                   was_sent=False, amount_negotiable=True, rate_negotiable=False,
                   auto_accept_type=automation, message_nets='nostr')
    route_text = (reference / 'basicswap/js_server.py').read_text()
    route_tree = ast.parse(route_text)
    routes = [node for node in route_tree.body if isinstance(node, ast.FunctionDef) and node.name == 'js_offers']
    tracking = [node for node in owner.body if isinstance(node, ast.FunctionDef) and node.name == 'getOfferTrackingSummary']
    need(len(routes) == 1 and len(tracking) == 1, 'unique_stock_offer_projection_required')
    from basicswap.util import toBool
    from basicswap.ui.util import PAGE_LIMIT
    namespace = {'json': json, 'urllib': urllib, 'toBool': toBool, 'PAGE_LIMIT': PAGE_LIMIT, 'SwapTypes': SwapTypes}
    exec(compile(ast.Module(body=routes, type_ignores=[]), str(reference / 'basicswap/js_server.py'), 'exec'), namespace)
    tracking_namespace = {}
    exec(compile(ast.Module(body=tracking, type_ignores=[]), str(reference / 'basicswap/basicswap.py'), 'exec'), tracking_namespace)
    connection = sqlite3.connect(':memory:')
    try:
        cursor = connection.cursor()
        db.create_table(cursor, 'offers', db.extract_schema()['offers'])
        store = db.DBMethods()
        store.add(row, cursor)
        restored = store.queryOne(db.Offer, cursor, {'offer_id': row.offer_id})
        need(restored is not None, 'stock_offer_roundtrip_failed')
        client = SimpleNamespace(checkSystemStatus=lambda: None, ci=lambda coin: Coin(coin),
                                 getTime=lambda: 1001, network_addr='PublicSharedDiscoveryAddressMarker1',
                                 getXmrOffer=lambda _: (None, SimpleNamespace(lock_time_1=4194319, lock_time_2=4194319,
                                                                             a_fee_rate=1000, b_fee_rate=2000)))
        def list_offers(sent, filters):
            need(sent is False and filters['offer_id'] == restored.offer_id, 'public_offer_route_scope_changed')
            return [restored]
        client.listOffers = list_offers
        client.getOfferTrackingSummary = lambda offer: tracking_namespace['getOfferTrackingSummary'](client, offer)
        request = SimpleNamespace(server=SimpleNamespace(swap_client=client),
                                  path='/json/offers/' + row.offer_id.hex() + '?with_extra_info=true')
        wire = json.loads(namespace['js_offers'](request, ['', 'json', 'offers', row.offer_id.hex()], '', True))
        need(len(wire) == 1, 'one_public_offer_projection_required')
        return {'constructor_method': 'processOffer', 'constructor_sha256': sha(ast.get_source_segment(text, call).encode()),
                'serializer_sha256': sha(ast.get_source_segment(route_text, routes[0]).encode()),
                'extension_present': False, 'constructed_auto_accept_type': automation,
                'db_auto_accept_type': restored.auto_accept_type, 'wire': wire[0]}
    finally:
        connection.close()


def stock_amount_fixture(reference, owner, text, Coins):
    """Execute unchanged stock validators/accessors without coin initializers."""
    from basicswap.chainparams import chainparams
    from basicswap.util import ensure

    def methods(path, class_name, names, namespace):
        tree = ast.parse((reference / path).read_bytes())
        classes = [node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == class_name]
        need(len(classes) == 1, 'unique_stock_parameter_class_required')
        selected = [node for node in classes[0].body if isinstance(node, ast.FunctionDef) and node.name in names]
        need({node.name for node in selected} == set(names), 'stock_parameter_methods_required')
        exec(compile(ast.Module(body=selected, type_ignores=[]), str(reference / path), 'exec'), namespace)
        return {name: namespace[name] for name in names}

    accessors = methods('basicswap/interface/base.py', 'CoinInterface', ('min_amount', 'max_amount'),
                        {'chainparams': chainparams})
    Base = type('StockAmountParameters', (), accessors)
    interfaces = {}
    for coin, name in ((Coins.LTC, 'ltc'), (Coins.WOW, 'wow')):
        identity = methods(f'basicswap/interface/{name}/{name}.py', name.upper() + 'Interface',
                           ('coin_type',), {'Coins': Coins})
        Interface = type('Stock' + name.upper() + 'Parameters', (Base,), identity)
        interface = Interface()
        interface._network = 'mainnet'
        interfaces[coin] = {'interface': interface}
    names = ('ci', 'validateOfferAmounts')
    selected = [node for node in owner.body if isinstance(node, ast.FunctionDef) and node.name in names]
    need({node.name for node in selected} == set(names), 'stock_amount_validators_required')
    namespace = {'Coins': Coins, 'ensure': ensure}
    exec(compile(ast.Module(body=selected, type_ignores=[]), str(reference / 'basicswap/basicswap.py'), 'exec'), namespace)
    Validator = type('StockAmountValidator', (), {name: namespace[name] for name in names})
    validator = Validator()
    validator.coin_clients = interfaces
    bounds = {coin.name: {'min_exclusive': value['interface'].min_amount(),
                         'max_exclusive': value['interface'].max_amount()}
              for coin, value in interfaces.items()}
    cases = []
    for direction, coin_from, coin_to in (('LtcForWow', Coins.LTC, Coins.WOW),
                                        ('WowForLtc', Coins.WOW, Coins.LTC)):
        for asset in (Coins.LTC, Coins.WOW):
            low, high = bounds[asset.name]['min_exclusive'], bounds[asset.name]['max_exclusive']
            for atoms in (0, low - 1, low, low + 1, high - 1, high, high + 1):
                amounts = {coin: values['interface'].min_amount() + 1 for coin, values in interfaces.items()}
                amounts[asset] = atoms
                try:
                    validator.validateOfferAmounts(coin_from, coin_to, amounts[coin_from], amounts[coin_to], amounts[coin_from])
                    accepted = True
                except ValueError:
                    accepted = False
                cases.append({'direction': direction, 'ltc_atoms': amounts[Coins.LTC],
                              'wow_atoms': amounts[Coins.WOW], 'accepted': accepted})
    return {'bounds': bounds, 'cases': cases,
            'validator_sha256': sha(ast.get_source_segment(text, next(node for node in selected
                                        if node.name == 'validateOfferAmounts')).encode())}


def generate(reference):
    sources = pinned_sources(reference)
    text = (reference / 'basicswap/basicswap.py').read_text()
    tree = ast.parse(text)
    owners = [node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == 'BasicSwap']
    need(len(owners) == 1, 'unique_stock_source_class_required')
    owner = owners[0]
    methods = [node for node in owner.body if isinstance(node, ast.FunctionDef) and node.name == 'saveBidInSession']
    need(len(methods) == 1, 'unique_stock_persistence_method_required')

    def prohibit_effects(event, args):
        if event in ('socket.__new__', 'socket.connect', 'socket.getaddrinfo'):
            raise Refusal('network_prohibited')
        if event == 'sqlite3.connect' and args[0] != ':memory:':
            raise Refusal('only_memory_database_allowed')
        if event == 'import' and args[0] == 'basicswap.basicswap':
            raise Refusal('stock_instance_module_import_prohibited')
    sys.addaudithook(prohibit_effects)
    sys.path.insert(0, str(reference))
    from basicswap import db
    from basicswap.ui.util import describeBid
    from basicswap.basicswap_util import BidStates, SwapTypes
    from basicswap.chainparams import Coins
    from basicswap.util import format_amount
    need(Path(db.__file__).resolve() == reference / 'basicswap/db.py', 'wrong_stock_module_loaded')
    need(Path(describeBid.__code__.co_filename).resolve() == reference / 'basicswap/ui/util.py', 'wrong_stock_serializer_loaded')
    need(Path(db.DBMethods.queryOne.__code__.co_filename).resolve() == reference / 'basicswap/db.py', 'wrong_stock_query_loaded')
    namespace = {'Offer': db.Offer}
    exec(compile(ast.Module(body=methods, type_ignores=[]), str(reference / 'basicswap/basicswap.py'), 'exec'), namespace)

    class Store(db.DBMethods):
        saveBidInSession = namespace['saveBidInSession']
        def notifyBidChanged(self, *_):
            raise Refusal('stock_notification_prohibited')

    class Coin:
        def __init__(self, coin):
            self.coin = coin
        def coin_name(self):
            return 'Litecoin' if self.coin == Coins.LTC else 'Wownero'
        def ticker(self):
            return 'LTC' if self.coin == Coins.LTC else 'WOW'
        def COIN(self):
            return 10**8 if self.coin == Coins.LTC else 10**11
        def format_amount(self, value):
            return format_amount(value, 8 if self.coin == Coins.LTC else 11)

    client = SimpleNamespace(ci=lambda coin: Coin(coin), is_reverse_ads_bid=lambda *_: False,
                             getAddressLabel=lambda *_: [''], debug=False, debug_ui=False)
    ltc, wow = 10000000, 200000000000
    rate = wow * 10**8 // ltc
    offer = db.Offer(coin_from=Coins.LTC, coin_to=Coins.WOW, swap_type=SwapTypes.XMR_SWAP, rate=rate)
    roles = {}
    for role, method, state, address in (
        ('Taker', 'postXmrBid', BidStates.BID_SENT, 'PublicLocalMessagingAddressMarker1'),
        ('Maker', 'processXmrBid', BidStates.BID_RECEIVED, 'PublicPeerMessagingAddressMarker1'),
    ):
        call, flags = constructor_flags(owner, method)
        bid = db.Bid(bid_id=bytes([6]) * 28, offer_id=bytes([5]) * 28, active_ind=1,
                     amount=ltc, amount_to=wow, rate=rate, created_at=1000, expire_at=4600,
                     bid_addr=address, message_nets='nostr', **flags)
        bid.setState(state, 1000)
        constructed = {name: getattr(bid, name) for name in ROLE_FIELDS}
        # The same public identifiers live on separate native peers. Separate
        # databases prevent an upsert from inheriting the other peer's flags.
        connection = sqlite3.connect(':memory:')
        try:
            cursor = connection.cursor()
            db.create_table(cursor, 'bids', db.extract_schema()['bids'])
            store = Store()
            store.saveBidInSession(bid.bid_id, bid, cursor, notify=False)
            restored = store.queryOne(db.Bid, cursor, {'bid_id': bid.bid_id})
            need(restored is not None, 'pinned_bid_roundtrip_failed')
            wire = describeBid(client, restored, None, offer, None, [], False, False, for_api=True)
            need(all(name in wire for name in WIRE_FIELDS), 'required_public_bid_field_missing')
            need(all(name in wire for name in OBSERVER_FIELDS), 'required_public_observer_field_missing')
            roles[role] = {
                'constructor_method': method,
                'constructor_sha256': sha(ast.get_source_segment(text, call).encode()),
                'constructor_literal_flags': flags,
                'constructed': constructed,
                'db_roundtrip': {name: getattr(restored, name) for name in ROLE_FIELDS},
                'bid_id': restored.bid_id.hex(),
                'wire': {name: wire[name] for name in WIRE_FIELDS},
                'observer_wire': {name: wire[name] for name in OBSERVER_FIELDS},
            }
            if role == 'Maker':
                # The pinned acceptXmrBid transition enters BID_ACCEPTED. Persist
                # and serialize that public state through the same stock seam.
                restored.setState(BidStates.BID_ACCEPTED, 1001)
                store.saveBidInSession(restored.bid_id, restored, cursor, notify=False)
                accepted = store.queryOne(db.Bid, cursor, {'bid_id': restored.bid_id})
                need(accepted is not None, 'pinned_accepted_bid_roundtrip_failed')
                accepted_wire = describeBid(client, accepted, None, offer, None, [], False, False, for_api=True)
                need(all(name in accepted_wire for name in WIRE_FIELDS), 'required_accepted_bid_field_missing')
                roles[role]['accepted_wire'] = {name: accepted_wire[name] for name in WIRE_FIELDS}
        finally:
            connection.close()
    received_offer = received_offer_fixture(reference, owner, text, db, Coins, SwapTypes, Coin)
    stock_amounts = stock_amount_fixture(reference, owner, text, Coins)
    need(sources == pinned_sources(reference), 'reference_changed_during_generation')
    return {'schema': 1, 'reference_commit': PIN, 'source_sha256': sources,
            'generator_sha256': sha(Path(__file__).read_bytes()),
            'persistence_method_sha256': sha(ast.get_source_segment(text, methods[0]).encode()),
            'roles': roles, 'received_offer': received_offer, 'stock_amounts': stock_amounts, 'execution': {'database': ':memory:', 'network_calls': 0,
                                        'stock_instances': 0, 'operational_state_access': False}}


def main(argv=None):
    class Parser(argparse.ArgumentParser):
        def error(self, _):
            raise Refusal('invalid_public_arguments')
    parser = Parser(description=__doc__)
    parser.add_argument('--reference', type=Path, required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--write', action='store_true')
    mode.add_argument('--check', action='store_true')
    args = parser.parse_args(argv)
    data = (json.dumps(generate(args.reference), sort_keys=True, indent=2) + '\n').encode()
    if args.write:
        OUTPUT.parent.mkdir(parents=True, exist_ok=True)
        OUTPUT.write_bytes(data)
    else:
        need(OUTPUT.is_file() and OUTPUT.read_bytes() == data, 'generated_bid_role_fixture_differs')
    print(json.dumps({'ok': True, 'mode': 'write' if args.write else 'check', 'fixture_sha256': sha(data),
                      'network_calls': 0, 'stock_instances': 0, 'operational_state_access': False}, sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except Refusal as error:
        raise SystemExit('Bid-role fixture refused: ' + str(error)) from None
    except OSError as error:
        raise SystemExit('Bid-role fixture refused: os_' + errno.errorcode.get(error.errno, 'UNKNOWN').lower()) from None
