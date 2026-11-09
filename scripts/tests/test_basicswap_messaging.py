#!/usr/bin/env python3
"""Public fundless fixtures; never instantiate stock or access services/custody."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

_helper_name = 'smirk_historical_stock_fixture'
if _helper_name not in sys.modules:
    _helper_spec = importlib.util.spec_from_file_location(_helper_name, Path(__file__).with_name('historical_stock_fixture.py'))
    _helper = importlib.util.module_from_spec(_helper_spec)
    sys.modules[_helper_name] = _helper
    _helper_spec.loader.exec_module(_helper)
SOURCE = sys.modules[_helper_name].historical_source('prepare-basicswap-messaging.py')
spec = importlib.util.spec_from_file_location('messaging', SOURCE)
s = importlib.util.module_from_spec(spec)
spec.loader.exec_module(s)
ADDRESS_A, ADDRESS_B = 'PublicA' + 'a' * 30, 'PublicB' + 'b' * 30
PUB_A, PUB_B = '02' + '1' * 64, '03' + '2' * 64
NETWORK = 'SharedNetwork' + 'C' * 26


def review(peer='peer-a'):
    return {'schema': 1, 'sources': {k: '1' * 64 for k in ('self_sha256', 'observer_sha256', 'helper_sha256', 'stock_plan_sha256')} | {k: '/public/' + k for k in ('observer_path', 'helper_path', 'stock_plan_path')}, 'setup': {'setup_id': '2' * 64, 'review_id': '3' * 64, 'source_commit': s.m.PIN, 'peer': peer, 'engine_pid': 424242, 'valid_until': int(time.time()) + 3600, 'expected_network_address': NETWORK, 'ltc_address_sha256': '4' * 64, 'wow_address_sha256': '5' * 64}, 'action': {'operation': 'new'}}


def shared():
    return {'addr': NETWORK, 'type': 1, 'active_ind': 1, 'pubkey': None, 'note': 'shared'}


def row(identity):
    return {'addr': identity['address'], 'type': identity['type'], 'active_ind': identity['active_ind'], 'pubkey': identity['pubkey'], 'note': identity['note']}


class MessagingTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='smirk-messaging-public-')
        self.home = Path(self.temporary.name).resolve()
        (self.home / 'Library/Application Support').mkdir(parents=True, mode=0o700)
        self.r = review()

    def tearDown(self): self.temporary.cleanup()

    def create(self, peer='peer-a', override=None):
        r = review(peer)
        addr, key = (ADDRESS_A, PUB_A) if peer == 'peer-a' else (ADDRESS_B, PUB_B)
        journal = s.MessagingJournal(r, self.home)
        calls, inventory = [], [shared()]
        def request(method, path, body=None):
            calls.append((method, path, body))
            if method == 'POST':
                self.assertTrue(journal.exists('new.intent.json'))
                if override is not None: return override(journal, inventory, body)
                inventory.append({'addr': addr, 'type': 3, 'active_ind': 1, 'pubkey': key, 'note': body['addressnote']})
                return {'new_address': addr, 'pubkey': key}
            return inventory.copy()
        try:
            result = s.create_identity(r, '6' * 64, journal, request, s.m.Deadline(r['setup']['valid_until']))
            receipt = s.decode(s.read_bytes(journal.path / 'new.receipt.json', private=True))
            return r, receipt, result, calls
        finally: journal.close()

    def pair(self):
        r, own, _, _ = self.create('peer-a')
        _, peer, _, _ = self.create('peer-b')
        r['setup']['review_id'] = '7' * 64
        r['setup']['engine_pid'] += 1  # Separately reviewed live process may differ.
        r['action'] = {'operation': 'add-peer', 'own_receipt_sha256': s.sha(s.read_bytes(s.directory_for(r, self.home) / 'new.receipt.json', private=True)), 'peer_receipt_sha256': s.sha(s.read_bytes(s.directory_for(review('peer-b'), self.home) / 'new.receipt.json', private=True)), 'peer_address': peer['address'], 'peer_pubkey': peer['pubkey']}
        return r, own, peer

    def test_default_check_never_opens_runtime_auth_or_journal(self):
        sources = self.r['sources']
        sources['self_sha256'] = s.sha(SOURCE.read_bytes())
        for field in ('observer', 'helper', 'stock_plan'):
            path = self.home / (field + '.public')
            path.write_bytes(b'PUBLIC SOURCE FIXTURE'); path.chmod(0o600)
            sources[field + '_path'], sources[field + '_sha256'] = str(path), s.sha(path.read_bytes())
        path = self.home / 'review.json'
        path.write_bytes(s.canonical(self.r)); path.chmod(0o600)
        with patch.object(s, 'runtime', side_effect=AssertionError('runtime')), patch.object(s, 'MessagingJournal', side_effect=AssertionError('journal')), patch.object(s.http.client, 'HTTPConnection', side_effect=AssertionError('HTTP')):
            result = s.run(['--review', str(path)])
        self.assertTrue(result['ok'])
        self.assertFalse(result['private_auth_read'])
        self.assertFalse(result['http_requested'])
        self.assertFalse(result['durable_state_changed'])

    def test_explicit_schema_actor_and_action_binding(self):
        s.validate(self.r)
        for change in (lambda r: r['setup'].update(peer='foreign'), lambda r: r['setup'].update(source_commit='0' * 40), lambda r: r['setup'].update(valid_until=int(time.time()) - 1), lambda r: r['action'].update(operation='export'), lambda r: r.update(schema=True)):
            r = copy.deepcopy(self.r); change(r)
            with self.assertRaises(s.Refusal): s.validate(r)
        r = copy.deepcopy(self.r); r['action'] = {'operation': 'add-peer'}
        with self.assertRaises(s.Refusal): s.validate(r)

    def test_new_identity_one_post_and_verified_public_receipt(self):
        _, receipt, result, calls = self.create()
        self.assertEqual([c[1] for c in calls if c[0] == 'POST'], ['/json/smsgaddresses/new'])
        self.assertEqual(receipt['address'], ADDRESS_A)
        self.assertEqual(receipt['pubkey'], PUB_A)
        self.assertEqual(receipt['type'], 3)
        self.assertEqual(receipt['active_ind'], 1)
        self.assertFalse(result['private_key_exported'])
        self.assertFalse(result['peer_enrollment_complete'])
        self.assertFalse(result['funding_authority'])
        self.assertEqual(os.stat(result['receipt']).st_mode & 0o777, 0o600)

    def test_fixed_profile_directory_blocks_new_setup_id_replay(self):
        self.create()
        changed = review(); changed['setup']['setup_id'] = '9' * 64; changed['setup']['review_id'] = 'a' * 64
        self.assertEqual(s.directory_for(changed, self.home), s.directory_for(self.r, self.home))
        with self.assertRaises(s.Refusal): s.MessagingJournal(changed, self.home)

    def test_unknown_creation_preserves_intent_lease_and_freezes_new_and_import(self):
        def failure(*_): raise OSError('PRIVATE_CANARY')
        with self.assertRaises(OSError): self.create(override=failure)
        directory = s.directory_for(self.r, self.home)
        self.assertTrue((directory / 'new.intent.json').exists())
        self.assertTrue((directory / 'author.lease').exists())
        self.assertFalse((directory / 'new.receipt.json').exists())
        with self.assertRaises(s.Refusal): s.MessagingJournal(self.r, self.home)
        r = copy.deepcopy(self.r); r['action'] = {'operation': 'add-peer'}
        with self.assertRaises(FileNotFoundError): s.MessagingJournal(r, self.home)

    def test_wrong_listing_role_or_public_key_never_acknowledges_creation(self):
        for field, value in (('type', 1), ('active_ind', 0), ('pubkey', PUB_B), ('note', 'foreign')):
            with self.subTest(field=field):
                alternate_home = self.home / field
                (alternate_home / 'Library/Application Support').mkdir(parents=True, mode=0o700)
                old = self.home; self.home = alternate_home
                def bad(journal, inventory, body):
                    entry = {'addr': ADDRESS_A, 'type': 3, 'active_ind': 1, 'pubkey': PUB_A, 'note': body['addressnote']}; entry[field] = value
                    inventory.append(entry)
                    return {'new_address': ADDRESS_A, 'pubkey': PUB_A}
                try:
                    with self.assertRaises(s.Refusal): self.create(override=bad)
                    self.assertFalse((s.directory_for(self.r, self.home) / 'new.receipt.json').exists())
                finally: self.home = old

    def test_existing_receive_or_foreign_baseline_blocks_creation(self):
        for rows in ([], [shared(), {'addr': ADDRESS_A, 'type': 3, 'active_ind': 1}], [{**shared(), 'addr': ADDRESS_B}], [{**shared(), 'type': True}]):
            with self.assertRaises(s.Refusal): s.baseline(rows, self.r['setup'])

    def test_intent_storage_failure_prevents_creation_post(self):
        journal = s.MessagingJournal(self.r, self.home)
        original = journal.write
        def write(name, value):
            if name == 'new.intent.json': raise OSError('PRIVATE_CANARY')
            return original(name, value)
        try:
            with patch.object(journal, 'write', write), self.assertRaises(OSError):
                s.create_identity(self.r, '6' * 64, journal, lambda method, *args: self.fail('POST before durable intent') if method == 'POST' else [shared()], s.m.Deadline(self.r['setup']['valid_until']))
        finally: journal.close()
        self.assertTrue((s.directory_for(self.r, self.home) / 'author.lease').exists())

    def test_add_peer_separate_review_binds_two_exact_receipts(self):
        r, own, peer = self.pair()
        s.validate(r)
        self.assertEqual(s.identity_receipts(r, self.home), (own, peer))
        journal = s.MessagingJournal(r, self.home)
        inventory = [shared(), row(own)]; calls = []
        def request(method, path, body=None):
            calls.append((method, path))
            if method == 'POST':
                self.assertTrue(journal.exists('peer.intent.json'))
                self.assertEqual(body['addresspubkey'], peer['pubkey'])
                inventory.append({'addr': peer['address'], 'type': 4, 'active_ind': 1, 'pubkey': peer['pubkey'], 'note': body['addressnote']})
                return {'added_address': peer['address'], 'pubkey': peer['pubkey']}
            return inventory.copy()
        try: result = s.add_peer(r, '8' * 64, journal, request, s.m.Deadline(r['setup']['valid_until']), (own, peer))
        finally: journal.close()
        self.assertEqual([p for method, p in calls if method == 'POST'], ['/json/smsgaddresses/add'])
        self.assertFalse(result['peer_enrollment_complete'])
        self.assertFalse(result['funding_authority'])
        with self.assertRaises(s.Refusal): s.MessagingJournal(r, self.home)

    def test_import_review_hash_key_address_and_peer_binding_refuse(self):
        r, _, _ = self.pair()
        for field, value in (('own_receipt_sha256', '0' * 64), ('peer_receipt_sha256', '0' * 64), ('peer_address', ADDRESS_A), ('peer_pubkey', PUB_A)):
            changed = copy.deepcopy(r); changed['action'][field] = value
            with self.assertRaises(s.Refusal): s.identity_receipts(changed, self.home)
        changed = copy.deepcopy(r); changed['setup']['expected_network_address'] = ADDRESS_B
        with self.assertRaises(s.Refusal): s.identity_receipts(changed, self.home)
        own_path = s.directory_for(r, self.home) / 'new.receipt.json'
        data = own_path.read_bytes(); own_path.write_bytes(data + b' ')
        with self.assertRaises(s.Refusal): s.identity_receipts(r, self.home)

    def test_retained_creation_intent_unknown_fields_schema_and_review_binding_refuse(self):
        r, _, _ = self.pair()
        path = s.directory_for(r, self.home) / 'new.intent.json'
        original = path.read_bytes()
        for change in ({'schema': True}, {'unknown': 'PUBLIC'}, {'review_sha256': '0' * 64}, {'review_sha256': 'not-a-digest'}, {'body_sha256': '0' * 64}):
            changed = s.decode(original); changed.update(change); path.write_bytes(s.canonical(changed))
            with self.assertRaises(s.Refusal): s.MessagingJournal(r, self.home)
            self.assertFalse((path.parent / 'peer.intent.json').exists())
        path.write_bytes(original)

    def test_unknown_import_never_acknowledges_or_retries(self):
        r, own, peer = self.pair(); journal = s.MessagingJournal(r, self.home); posts = []
        def request(method, path, body=None):
            if method == 'POST': posts.append(path); raise OSError('PRIVATE_CANARY')
            return [shared(), row(own)]
        try:
            with self.assertRaises(OSError): s.add_peer(r, '8' * 64, journal, request, s.m.Deadline(r['setup']['valid_until']), (own, peer))
        finally: journal.close()
        self.assertEqual(posts, ['/json/smsgaddresses/add'])
        directory = s.directory_for(r, self.home)
        self.assertTrue((directory / 'peer.intent.json').exists())
        self.assertTrue((directory / 'author.lease').exists())
        self.assertFalse((directory / 'peer.receipt.json').exists())
        with self.assertRaises(s.Refusal): s.MessagingJournal(r, self.home)

    def test_import_inventory_requires_exact_active_own3_remote4_no_foreign(self):
        _, own, peer = self.pair()
        own_row, peer_row = row(own), {**row(peer), 'type': 4, 'note': 'reviewed-note'}
        s.import_inventory([shared(), own_row], self.r['setup'], own)
        s.import_inventory([shared(), own_row, peer_row], self.r['setup'], own, peer, 'reviewed-note')
        for rows in ([shared(), {**own_row, 'type': 1}], [shared(), own_row, row(peer)], [shared(), own_row, {**peer_row, 'pubkey': PUB_A}], [shared(), own_row, peer_row, {'addr': 'foreign'}]):
            with self.assertRaises(s.Refusal): s.import_inventory(rows, self.r['setup'], own, peer, 'reviewed-note')

    def test_inherited_lease_replacement_blocks_effect_and_preserves_foreign(self):
        journal = s.MessagingJournal(self.r, self.home)
        lease = journal.path / 'author.lease'; lease.rename(journal.path / 'retained.lease')
        lease.write_bytes(s.canonical({'pid': os.getpid()})); lease.chmod(0o600)
        inode = lease.stat().st_ino
        with self.assertRaises(s.Refusal): journal.check()
        with self.assertRaises(s.Refusal): journal.close()
        self.assertEqual(lease.stat().st_ino, inode)

    def test_messaging_transport_owner_before_auth_and_unknown_denial_no_bytes(self):
        events = []
        class Connection:
            def __init__(self, *args, **kwargs): self.sock = object()
            def connect(self): events.append('connected')
            def request(self, *args, **kwargs): events.append('HTTP')
            def getresponse(self): return SimpleNamespace(status=200, getheader=lambda *_: 'application/json', read=lambda _: b'{"public":true}')
            def close(self): pass
        owner = SimpleNamespace(port=15000, connected=lambda _: events.append('owned'), check=lambda: events.append('rechecked'))
        def authorization(): events.append('auth_read'); return 'Basic PUBLIC'
        with patch.object(s.http.client, 'HTTPConnection', Connection):
            s.exchange(owner, authorization, s.m.Deadline(int(time.time()) + 60), 'GET', '/json/smsgaddresses')
        self.assertLess(events.index('owned'), events.index('auth_read'))
        self.assertLess(events.index('auth_read'), events.index('HTTP'))
        events.clear(); owner.connected = lambda _: (_ for _ in ()).throw(s.Refusal('connected_engine_ownership_unknown'))
        with patch.object(s.http.client, 'HTTPConnection', Connection), self.assertRaises(s.Refusal):
            s.exchange(owner, authorization, s.m.Deadline(int(time.time()) + 60), 'GET', '/json/smsgaddresses')
        self.assertNotIn('auth_read', events)
        self.assertNotIn('HTTP', events)

    def test_per_write_deadline_blocks_second_write(self):
        writes = []; deadline = s.m.Deadline(int(time.time()) + 60)
        class Connection:
            def __init__(self, *args, **kwargs): self.sock = object()
            def connect(self): pass
            def send(self, data): writes.append(data)
            def request(self, *args, **kwargs):
                self.send(b'PUBLIC_HEADERS'); deadline.end = s.time.monotonic() - 1; self.send(b'PUBLIC_BODY')
            def close(self): pass
        owner = SimpleNamespace(port=15000, connected=lambda _: None, check=lambda: None)
        body = {'addressnote': 'smirk-recv-' + '2' * 64 + '-peer-a'}
        with patch.object(s.http.client, 'HTTPConnection', Connection), self.assertRaises(s.Refusal):
            s.exchange(owner, lambda: 'Basic PUBLIC', deadline, 'POST', '/json/smsgaddresses/new', body)
        self.assertEqual(writes, [b'PUBLIC_HEADERS'])

    def test_only_named_messaging_posts_allowed(self):
        for method, path in (('POST', '/json/smsgaddresses/edit'), ('POST', '/json/smsgaddresses/disableall'), ('POST', '/json/offers/new'), ('POST', '/json/smsgaddresses'), ('GET', '/json/smsgaddresses/new'), ('GET', '/json/smsgaddresses?exclude_inactive=false')):
            self.assertFalse(s.allowed(method, path))

    def test_zero_wallet_no_offer_no_bid_readiness_and_no_scan_height_fallback(self):
        r = self.r; ltc, wow = 'PUBLIC_LTC', 'PUBLIC_WOW'
        r['setup']['ltc_address_sha256'], r['setup']['wow_address_sha256'] = s.sha(ltc.encode()), s.sha(wow.encode())
        replies = {'/json': {'network': 'mainnet', **{key: 0 for key in ('num_swapping','num_network_offers','num_sent_offers','num_sent_active_offers','num_recv_bids','num_sent_bids','num_sent_active_bids','num_recv_active_bids','num_available_bids','num_watched_outputs')}}, '/json/updatestatus': {'current_version': '0.19.0'}, '/json/networks': [{'type': 'nostr'}], '/json/wallets/LTC': {'expected_seed': True,'locked':False,'deposit_address':ltc,'blocks':42,'connection_type':'electrum','balance':'0.00000000','unconfirmed':'0.00000000'}, '/json/wallets/WOW': {'expected_seed':True,'locked':False,'deposit_address':wow,'blocks':42,'wallet_blocks':42,'balance':'0.00000000000','unconfirmed':'0.00000000000'}, '/json/smsgaddresses': [shared()]}
        projected = {'enabled':True,'active':True,'key_pending_restart':False,'restart_required':False,'relays_receiving':1,'relays':[{'connected':True,'receiving':True}]}
        check = lambda values: s.check_readiness(r, lambda method,path: values[path], lambda raw,relays: projected, ['ws://127.0.0.1:49000'])
        check(replies)
        for path, change in (('/json',{'num_sent_offers':1}),('/json',{'num_sent_bids':1}),('/json/wallets/LTC',{'balance':'0.00000001'}),('/json/wallets/LTC',{'unconfirmed':'0.00000001'}),('/json/wallets/LTC',{'connection_type':None}),('/json/wallets/WOW',{'wallet_blocks':None}),('/json/wallets/WOW',{'balance':'0.00000000001'}),('/json/wallets/WOW',{'expected_seed':False})):
            changed = copy.deepcopy(replies); changed[path].update(change)
            with self.assertRaises(s.Refusal): check(changed)
        with patch.dict(projected, {'active':False}), self.assertRaises(s.Refusal): check(replies)




def qualify_reference(reference):
    """Actual pinned new/add methods and routers, with inert RPC/database seams."""
    import subprocess
    reference = Path(reference).resolve()
    head = subprocess.check_output(['git', '-C', str(reference), 'rev-parse', 'HEAD'], text=True).strip()
    assert head == s.m.PIN
    assert not subprocess.check_output(['git', '-C', str(reference), 'status', '--porcelain'], text=True).strip()
    sys.path.insert(0, str(reference))
    from basicswap import js_server
    from basicswap.basicswap import BasicSwap
    from basicswap.basicswap_util import AddressTypes
    from basicswap.chainparams import Coins, chainparams
    from basicswap.util.address import pubkeyToAddress
    public_a = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
    public_b = '0379be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
    version = chainparams[Coins.PART]['mainnet']['pubkey_address']
    addr_a = pubkeyToAddress(version, bytes.fromhex(public_a))
    addr_b = pubkeyToAddress(version, bytes.fromhex(public_b))
    events, records = [], []
    class Cursor:
        def execute(self, query, values):
            assert 'SELECT addr_id, addr, use_type, active_ind, created_at, note, pubkey FROM smsgaddresses' in query
            return [(i + 1, x.addr, int(x.use_type), x.active_ind, x.created_at, x.note, x.pubkey) for i, x in enumerate(records)]
    class Client:
        log = SimpleNamespace(info=lambda *_: None, addr=lambda value: value)
        def __init__(self): self.chain = None
        def checkSystemStatus(self): events.append('status_checked')
        def getTime(self): return int(time.time())
        def openDB(self, cursor=None): return Cursor()
        def closeDB(self, *args, **kwargs): pass
        def getStringKV(self, *args): return self.chain
        def setStringKV(self, key, value, cursor):
            assert key == 'smsg_chain_id'; self.chain = value
        def callrpc(self, method, args=None):
            events.append(method)
            if method == 'extkey':
                if args is None: return {}
                if args[0] == 'deriveAccount': return {'account': 'PUBLIC_ACCOUNT'}
                if args[0] == 'account': return {'chains': [{'id': 'PUBLIC_CHAIN', 'function': 'active_external'}]}
                if args[0] == 'key': return {'num_derives': 0}
                if args[0] == 'options': return None
            if method == 'deriverangekeys': return [addr_a]
            if method == 'getaddressinfo': return {'pubkey': public_a}
            if method in ('smsgaddlocaladdress', 'smsglocalkeys', 'smsgaddaddress'): return None
            raise AssertionError('unreviewed RPC method in actual source')
        def add(self, obj, cursor): records.append(obj)
        def newSMSGAddress(self, *args, **kwargs): return BasicSwap.newSMSGAddress(self, *args, **kwargs)
        def addSMSGAddress(self, *args, **kwargs): return BasicSwap.addSMSGAddress(self, *args, **kwargs)
        def listAllSMSGAddresses(self, *args, **kwargs): return BasicSwap.listAllSMSGAddresses(self, *args, **kwargs)
        def ci(self, coin):
            assert coin == Coins.PART
            return SimpleNamespace(pubkey_to_address=lambda key: pubkeyToAddress(version, key))
    client = Client()
    handler = SimpleNamespace(server=SimpleNamespace(swap_client=client))
    setup = review()['setup']
    note = 'smirk-recv-' + setup['setup_id'] + '-peer-a'
    with patch('socket.socket', side_effect=AssertionError('network prohibited')):
        route = js_server.js_url_to_function(['', 'json', 'smsgaddresses', 'new'])
        assert route is js_server.js_smsgaddresses
        result = s.decode(route(handler, ['', 'json', 'smsgaddresses', 'new'], s.canonical({'addressnote': note}), True))
        assert result == {'new_address': addr_a, 'pubkey': public_a}
        assert records[0].use_type == AddressTypes.RECV_OFFER and int(AddressTypes.RECV_OFFER) == 3
        assert records[0].active_ind == 1 and records[0].note == note
        listed = s.decode(route(handler, ['', 'json', 'smsgaddresses'], '', True))
        public = s.verified_new(result, [shared(), *listed], setup, note)
        assert public['type'] == 3
        assert events.index('status_checked') < events.index('deriverangekeys')
        assert not any(name in events for name in ('dumpprivkey', 'smsggetprivkey', 'extkeyimportmaster', 'sendtoaddress'))
        peer_note = 'smirk-peer-' + setup['setup_id'] + '-peer-b'
        result = s.decode(route(handler, ['', 'json', 'smsgaddresses', 'add'], s.canonical({'addressnote': peer_note, 'addresspubkey': public_b}), True))
        assert result == {'added_address': addr_b, 'pubkey': public_b}
        assert records[1].use_type == AddressTypes.SEND_OFFER and int(AddressTypes.SEND_OFFER) == 4
        listed = s.decode(route(handler, ['', 'json', 'smsgaddresses'], '', True))
        own = {'address': addr_a, 'pubkey': public_a, 'type': 3, 'active_ind': 1, 'note': note}
        peer = {'address': addr_b, 'pubkey': public_b}
        s.import_inventory([shared(), *listed], setup, own, peer, peer_note)
    print(json.dumps({'ok':True,'reference_commit':head,'actual_new_and_add_routes':True,'actual_new_and_add_stock_methods':True,'actual_public_listing_serializer':True,'new_type':3,'imported_type':4,'private_key_export_requested':False,'stock_instances':0,'network_requests':0}))

if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--reference': qualify_reference(sys.argv[2])
    else: unittest.main()
