#!/usr/bin/env python3
"""Public synthetic sources, sockets and disposable databases; no live wallets."""
import ast
import copy
from datetime import datetime, timezone
import errno
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
ORIGINAL_SOURCE = Path(__file__).resolve().parents[1] / 'observe-basicswap-wallet-inventory.py'
_helper_name = 'smirk_historical_stock_fixture'
if _helper_name not in sys.modules:
    _helper_spec = importlib.util.spec_from_file_location(_helper_name, Path(__file__).with_name('historical_stock_fixture.py'))
    _helper = importlib.util.module_from_spec(_helper_spec); sys.modules[_helper_name] = _helper; _helper_spec.loader.exec_module(_helper)
SOURCE = sys.modules[_helper_name].historical_source('observe-basicswap-wallet-inventory.py')


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


i = load('wallet_inventory', SOURCE)
f = load('retirement_fixture', ORIGINAL_SOURCE.parent / 'tests/test_basicswap_unstarted_retirement.py')
CANARY = 'SYNTHETIC_SECRET_CANARY_NEVER_OUTPUT'
OFFER, BID = 'cd' * 28, 'ef' * 28


def address(program):
    # Independent encoder used only for public synthetic witness programs.
    alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
    acc, bits, values = 0, 0, [0]
    for byte in program:
        acc = (acc << 8) | byte; bits += 8
        while bits >= 5:
            bits -= 5; values.append((acc >> bits) & 31)
    if bits:
        values.append((acc << (5 - bits)) & 31)
    expanded = [ord(c) >> 5 for c in 'ltc'] + [0] + [ord(c) & 31 for c in 'ltc']
    check = 1
    for value in expanded + values + [0] * 6:
        top = check >> 25; check = ((check & 0x1ffffff) << 5) ^ value
        for bit, generator in enumerate((0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3)):
            if (top >> bit) & 1:
                check ^= generator
    check ^= 1
    return 'ltc1' + ''.join(alphabet[v] for v in values + [(check >> (5 * (5 - n))) & 31 for n in range(6)])


def raw_parent(script, amount=400, marker=1):
    raw = b'\x02\x00\x00\x00\x01' + bytes([marker]) * 32 + bytes(4) + b'\x00' + b'\xff' * 4
    raw += b'\x01' + amount.to_bytes(8, 'little') + bytes([len(script)]) + script + bytes(4)
    return hashlib.sha256(hashlib.sha256(raw).digest()).digest()[::-1].hex(), raw.hex()


class FakeStream:
    def __init__(self, response=b'', chunks=None, send_error=None):
        self.response, self.sent, self.closed = bytearray(response), bytearray(), False
        self.chunks, self.send_error = chunks, send_error
    def settimeout(self, value): pass
    def send(self, data):
        if self.send_error:
            raise self.send_error
        count = len(data) if self.chunks is None else min(self.chunks, len(data))
        self.sent.extend(data[:count]); return count
    def recv(self, maximum):
        value = bytes(self.response[:maximum]); del self.response[:maximum]; return value
    def close(self): self.closed = True
    def getpeercert(self, binary_form=False): return b'PUBLIC SYNTHETIC CERTIFICATE'


def http_response(value):
    return b'HTTP/1.0 200 OK\r\nContent-Type: application/json\r\n\r\n' + i.canonical(value)


class InventoryFixture:
    def __init__(self, home):
        self.home, self.f = home, f.Fixture(home)
        f.RetirementTests.prebid(SimpleNamespace(f=self.f))
        self.now = self.f.now
        self.addresses, self.mains, self.deposits = {}, {}, {}
        for n, name in enumerate(i.PEERS):
            self.addresses[name] = [address(bytes([n * 2 + value]) * 20) for value in (1, 2)]
            self.mains[name], self.deposits[name] = ('W' if n == 0 else 'X') * 97, ('Y' if n == 0 else 'Z') * 97
            peer = self.f.review['peers'][name]
            peer['ltc_address_sha256'] = i.sha(self.addresses[name][0].encode())
            peer['wow_address_sha256'] = i.sha(self.deposits[name].encode())
        self.f.save()
        self.original = copy.deepcopy(self.f.original)
        self.original['schema'] = 3
        self.original['case'].update(case_id='4' * 64, review_id='5' * 64, valid_until=self.now - 10, directory=str(self.f.app / ('Smirk-stock-maker-' + '4' * 64)), ltc_address_sha256=self.f.review['peers']['peer-b']['ltc_address_sha256'], wow_address_sha256=self.f.review['peers']['peer-b']['wow_address_sha256'])
        self.original['case']['retired_offer'] = {'source': {'path': str(i.RETIRE_PATH), 'sha256': i.RETIRE_SHA}, 'review': {'path': str(self.f.review_path), 'sha256': self.f.digest}, 'intent': f.write(home / 'prior-intent.json', {'public': True}), 'completion': f.write(home / 'prior-completion.json', {'public': True})}
        plan = {'directory': str(self.f.stock), 'peers': {'peer-a': 1000, 'peer-b': 2000}, 'electrum': {'host': 'electrum.example.invalid', 'port': 50002, 'certificate_sha256': '9' * 64}}
        plan_ref = f.write(Path(self.f.plan['path']), plan)
        self.original['sources']['stock_plan_sha256'] = plan_ref['sha256']
        self.original_ref = f.write(home / 'completed-publication.json', self.original)
        case = self.original['case']
        binary = self.f.review['native']['author_executables'][0]
        launched = {'case_id': case['case_id'], 'review_id': case['review_id'], 'offer_id': OFFER, 'pid': 424300, 'binary_sha256': binary['sha256'], 'at': datetime.fromtimestamp(self.now - 600, timezone.utc).isoformat(), 'engine_stopped': False, 'automatic_retry': False}
        exited = {'pid': launched['pid'], 'at': datetime.fromtimestamp(self.now - 300, timezone.utc).isoformat(), 'exit_code': 0, 'engine_stopped': False, 'automatic_retry': False, 'settlement_verified': False}
        reservations = [{'intent': {'intentId': coin + '-public', 'asset': coin, 'amount': case[coin.lower() + '_atoms'], 'maxSourceFee': '1000', 'caseId': case['case_id']}} for coin in i.ASSETS]
        campaign = {'snapshot': {'campaign': {'network': 'mainnet', 'caps': i.CAPS}, 'reservations': reservations, 'cumulativeReserved': {coin: str(int(case[coin.lower() + '_atoms']) + 1000) for coin in i.ASSETS}}}
        self.review = {'schema': 1, 'operation': 'observe_known_wallet_inventory', 'self_sha256': i.sha(SOURCE.read_bytes()), 'reviewed_at': self.now - 1, 'valid_until': self.now + 3600, 'original_publication': self.original_ref, 'native': {'process': f.write(home / 'native-process.json', launched), 'exit': f.write(home / 'native-exit.json', exited), 'author_executables': [binary], 'production_app_exclusion': None}, 'campaign_snapshot': f.write(home / 'campaign-public.json', campaign), 'offer_id': OFFER, 'bid_id': BID, 'identities': {name: {'wow_main_address_sha256': i.sha(self.mains[name].encode()), 'ltc_required_address_sha256s': [i.sha(value.encode()) for value in self.addresses[name]]} for name in i.PEERS}, 'policy': {'max_wow_scan_lag': 0, 'max_observation_span_seconds': 90}, 'operator': {'native_launches_stopped': True, 'exclusive_maintenance': True, 'known_inventory_scope_only': True}}
        self.review_path = home / 'inventory-review.json'
        self.save()
        self.context = {'original': self.original, 'case': case, 'peers': self.f.review['peers'], 'predecessor': self.f.review, 'plan': plan, 'native_pid': launched['pid'], 'campaign': i.campaign_projection(campaign, case), 'campaign_ref': self.review['campaign_snapshot']}
        for name in i.PEERS:
            db = sqlite3.connect(self.f.stock / name / 'db.sqlite')
            db.execute('DROP TABLE bids')
            db.executescript('CREATE TABLE bids(bid_id BLOB,offer_id BLOB,state INTEGER,in_progress INTEGER,amount INTEGER,amount_to INTEGER,was_sent INTEGER,was_received INTEGER,recovered_secret BLOB);CREATE TABLE kv_string(key TEXT,value TEXT);CREATE TABLE wallet_addresses(record_id INTEGER,coin_type INTEGER,derivation_index INTEGER,is_internal INTEGER,address TEXT,scripthash TEXT,pubkey BLOB,is_funded INTEGER,cached_balance INTEGER);CREATE TABLE wallet_locked_utxos(coin_type INTEGER,txid TEXT,vout INTEGER);CREATE TABLE wallet_pending_txs(coin_type INTEGER,txid TEXT,confirmed_at INTEGER);CREATE TABLE wallet_watch_only(private_key_encrypted BLOB);')
            self.populate(db, name)
            db.commit(); db.close()

    def save(self):
        self.ref = f.write(self.review_path, self.review)

    def populate(self, c, name, empty=False):
        case = self.original['case']
        if empty:
            c.executemany('INSERT INTO kv_int(key,value) VALUES(?,?)', [('db_version', 40), ('db_data_version', 10)])
            c.execute('INSERT INTO offers(offer_id,expire_at) VALUES(?,?)', (bytes.fromhex(self.f.review['original']['offer']['offer_id']), self.now - 3600))
            c.executemany('INSERT INTO smsgaddresses(addr,pubkey,use_type,active_ind) VALUES(?,?,?,?)', [tuple(v.values()) for v in self.f.inventories[name]])
        c.execute('INSERT INTO offers(offer_id,expire_at) VALUES(?,?)', (bytes.fromhex(OFFER), self.now - 600))
        sent, received = (1, None) if name == 'peer-a' else (None, 1)
        c.execute('INSERT INTO bids(bid_id,offer_id,state,in_progress,amount,amount_to,was_sent,was_received,recovered_secret) VALUES(?,?,?,?,?,?,?,?,?)', (bytes.fromhex(BID), bytes.fromhex(OFFER), 8, 0, int(case['ltc_atoms']), int(case['wow_atoms']), sent, received, CANARY.encode()))
        c.executemany('INSERT INTO kv_string(key,value) VALUES(?,?)', [('main_wallet_addr_wownero', self.mains[name]), ('receive_addr_wownero', self.deposits[name]), ('irrelevant_secret', CANARY)])
        for index, addr in enumerate(self.addresses[name]):
            script = b'\x00\x14' + bytes([(0 if name == 'peer-a' else 2) + index + 1]) * 20
            c.execute('INSERT INTO wallet_addresses(record_id,coin_type,derivation_index,is_internal,address,scripthash,pubkey,is_funded,cached_balance) VALUES(?,?,?,?,?,?,?,?,?)', (index + 1, 3, 0, index, addr, hashlib.sha256(script).digest()[::-1].hex(), CANARY.encode(), 0, 0))
        c.execute('INSERT INTO wallet_watch_only(private_key_encrypted) VALUES(?)', (CANARY.encode(),))

    def wow(self, name):
        return {'main_address': self.mains[name], 'deposit_address': self.deposits[name], 'balance': '0.9955228', 'unconfirmed': '0.1', 'expected_seed': True, 'locked': False, 'connection_type': 'rpc', 'wallet_blocks': 500, 'blocks': 500, 'known_block_count': 500, 'unknown_secret_field': CANARY}

    def summary(self, name):
        return {'network': 'mainnet', **{key: 0 for key in i.QUIET}, 'num_sent_offers': 2 if name == 'peer-b' else 0, 'num_recv_bids': int(name == 'peer-b'), 'num_sent_bids': int(name == 'peer-a'), 'unknown_secret': CANARY}


class InventoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='smirk-wallet-inventory-public-')
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name).resolve()
        self.fx = InventoryFixture(self.home)
        self.review, self.ctx = self.fx.review, self.fx.context
        self.enterContext(patch.object(i.r, 'OBSERVER_SHA', self.fx.f.observer['sha256']))
        self.enterContext(patch.object(i.r, 'LIFECYCLE_SHA', self.fx.f.lifecycle['sha256']))
        self.enterContext(patch.object(i.pwd, 'getpwuid', return_value=SimpleNamespace(pw_dir=str(self.home))))

    def snapshot(self, name='peer-a'):
        return i.database_snapshot(self.ctx, self.review, name, i.Budget())

    def test_default_check_no_live_or_durable_effects(self):
        campaign = Path(self.review['campaign_snapshot']['path']).read_bytes()
        with patch.object(i, 'observe') as execute, patch.object(i, 'database_snapshot') as db, patch.object(i, 'prepare_runtime') as runtime, patch.object(socket, 'socket') as network, patch.object(i.Slot, 'begin') as write, patch.object(i.r, 'require_native_absent') as census:
            result = i.run(['--review', str(self.fx.review_path)])
        self.assertTrue(result['ok']); self.assertFalse(result['auth_read']); self.assertFalse(result['wallet_maintenance_requested'])
        for item in (execute, db, runtime, network, write, census): item.assert_not_called()
        self.assertEqual(campaign, Path(self.review['campaign_snapshot']['path']).read_bytes())

    def test_wrong_digest_refuses_before_sources_or_effects(self):
        with patch.object(i, 'validate') as validate, self.assertRaises(i.Refusal):
            i.run(['--review', str(self.fx.review_path), '--observe', '--expect-review', '0' * 64])
        validate.assert_not_called()

    def test_missing_or_changed_review_evidence_refuses(self):
        original = copy.deepcopy(self.review)
        for mutate in (lambda v: v.update(bid_id='bad'), lambda v: v.update(valid_until=self.fx.now - 1), lambda v: v.update(self_sha256='0' * 64), lambda v: v['operator'].update(exclusive_maintenance=False), lambda v: v['identities']['peer-a'].update(ltc_required_address_sha256s=[]), lambda v: v.update(unknown=CANARY)):
            value = copy.deepcopy(original); mutate(value)
            with self.assertRaises(i.Refusal): i.validate(value, self.home, self.fx.now)
        Path(self.review['native']['exit']['path']).write_bytes(b'{}')
        with self.assertRaises(i.Refusal): i.validate(self.review, self.home, self.fx.now)

    def test_historical_expiry_does_not_create_financial_authority(self):
        result = i.validate(self.review, self.home, self.fx.now)
        self.assertLess(result['case']['valid_until'], self.fx.now)
        self.assertEqual(result['case'], self.ctx['case'])

    def test_campaign_caps_and_all_reservations_retained(self):
        wrapper = i.read_ref(self.review['campaign_snapshot'])
        for mutate in (lambda v: v['snapshot']['campaign']['caps'].update(WOW='1000000000000000'), lambda v: v['snapshot']['cumulativeReserved'].update(LTC='0'), lambda v: v['snapshot']['reservations'].pop(), lambda v: v['snapshot']['reservations'][0]['intent'].update(caseId='bad')):
            value = copy.deepcopy(wrapper); mutate(value)
            with self.assertRaises(i.Refusal): i.campaign_projection(value, self.ctx['case'])

    def test_named_sql_includes_unfunded_internal_addresses_and_omits_secrets(self):
        snap = self.snapshot()
        self.assertEqual({row['internal'] for row in snap['derived']}, {True, False})
        self.assertEqual({row['address_sha256'] for row in snap['derived']}, set(self.review['identities']['peer-a']['ltc_required_address_sha256s']))
        self.assertNotIn(CANARY, repr(snap))
        with sqlite3.connect(':memory:') as db:
            db.execute('CREATE TABLE wallet_watch_only(private_key_encrypted TEXT)')
            db.set_authorizer(i.sql_authorizer)
            with self.assertRaises(sqlite3.DatabaseError): db.execute('SELECT private_key_encrypted FROM wallet_watch_only').fetchall()

    def mutate_db(self, sql, params=()):
        c = sqlite3.connect(self.fx.f.stock / 'peer-a/db.sqlite')
        c.execute(sql, params); c.commit(); c.close()

    def test_ltc_deposit_uses_derived_external_zero_without_optional_cache(self):
        before = self.snapshot()
        deposit = before['ltc_deposit']
        self.assertEqual(deposit['source_kind'], 'derived_wallet_address_external_index_zero')
        self.assertEqual((deposit['coin_type'], deposit['derivation_index'], deposit['is_internal']), (3, 0, False))
        self.assertEqual(deposit['address_sha256'], self.ctx['peers']['peer-a']['ltc_address_sha256'])
        self.assertNotIn('receive_addr_litecoin', before['hashes'])
        self.mutate_db('INSERT INTO kv_string(key,value) VALUES(?,?)', ('receive_addr_litecoin', self.fx.addresses['peer-b'][0]))
        self.assertEqual(self.snapshot()['snapshot_sha256'], before['snapshot_sha256'])
        self.mutate_db("UPDATE kv_string SET value=? WHERE key='receive_addr_litecoin'", (CANARY.encode(),))
        after = self.snapshot()
        self.assertEqual(after['snapshot_sha256'], before['snapshot_sha256'])
        self.assertNotIn(CANARY, repr(after))

    def test_ltc_deposit_index_internal_and_original_peer_cannot_change(self):
        path = self.fx.f.stock / 'peer-a/db.sqlite'
        original = path.read_bytes()
        for sql in ('UPDATE wallet_addresses SET is_internal=1-is_internal',
                    'UPDATE wallet_addresses SET derivation_index=1 WHERE is_internal=0',
                    'DELETE FROM wallet_addresses WHERE is_internal=0'):
            self.mutate_db(sql)
            with self.assertRaises(i.Refusal): self.snapshot()
            path.write_bytes(original)
        wrong_peer = copy.deepcopy(self.ctx)
        wrong_peer['peers']['peer-a']['ltc_address_sha256'] = self.ctx['peers']['peer-b']['ltc_address_sha256']
        with self.assertRaises(i.Refusal): i.database_snapshot(wrong_peer, self.review, 'peer-a', i.Budget())

    def test_pending_future_actions_and_wrong_bid_or_main_refuse(self):
        for sql in ('INSERT INTO actions(active_ind) VALUES(0)', 'UPDATE bids SET state=15', "UPDATE kv_string SET value='WRONGPUBLICADDRESSVALUE' WHERE key='main_wallet_addr_wownero'", 'UPDATE bids SET was_received=1'):
            path = self.fx.f.stock / 'peer-a/db.sqlite'; prior = path.read_bytes()
            self.mutate_db(sql)
            with self.assertRaises(i.Refusal): self.snapshot()
            path.write_bytes(prior)

    def test_bad_derived_scope_and_extra_rows_refuse(self):
        snapshot = self.snapshot()
        rows = []
        for n, addr in enumerate(self.fx.addresses['peer-a']):
            rows.append((n + 1, 3, 0, n, addr, snapshot['derived'][n]['scripthash']))
        for bad in ([rows[0], rows[0]], [rows[0][:-1] + ('0' * 64,)], [rows[0][:4] + (rows[0][4].upper(), rows[0][5])], rows * 65):
            with self.assertRaises(i.Refusal): i.derived_rows(bad, [])

    def test_private_sidecars_and_rollback_refuse_before_sql_connect(self):
        db = self.fx.f.stock / 'peer-a/db.sqlite'
        for suffix in ('-journal', '-wal'):
            path = Path(str(db) + suffix); path.write_bytes(b'PUBLIC TEST'); path.chmod(0o600)
            with patch.object(i.sqlite3, 'connect') as connect, self.assertRaises(i.Refusal): self.snapshot()
            connect.assert_not_called(); path.unlink()

    def test_wallet_decimals_and_locked_semantics(self):
        projected = i.wow_projection(self.fx.wow('peer-a'), self.snapshot(), 0)
        self.assertEqual(projected['unlocked_atoms'], '99552280000')
        self.assertEqual(projected['locked_or_unavailable_atoms'], '10000000000')
        self.assertEqual(projected['reported_total_atoms'], '109552280000')
        self.assertFalse(projected['current_primary_independently_checked'])
        self.assertEqual(i.decimal_atoms('0'), 0)
        for value in (0, 0.1, '1e2', '-1', '01', '0.000000000001', '18446744073709551616'):
            with self.assertRaises(i.Refusal): i.decimal_atoms(value)

    def test_wow_unknown_identity_seed_height_bootstrap_refuses(self):
        original = self.fx.wow('peer-a'); snap = self.snapshot()
        for mutate in (lambda v: v.update(main_address=CANARY), lambda v: v.update(deposit_address=self.fx.mains['peer-a']), lambda v: v.update(expected_seed=1), lambda v: v.update(locked=True), lambda v: v.pop('known_block_count'), lambda v: v.update(wallet_blocks=499), lambda v: v.update(bootstrapping=True), lambda v: v.update(bootstrapping=None), lambda v: v.update(error=CANARY)):
            value = copy.deepcopy(original); mutate(value)
            with self.assertRaises(i.Refusal): i.wow_projection(value, snap, 0)
        self.assertNotIn(CANARY, json.dumps(i.wow_projection(original, snap, 0)))

    def test_controller_owner_precedes_auth_and_one_exact_get(self):
        events = []
        stream = FakeStream(http_response({'public': True}))
        owner = SimpleNamespace(port=13700, connected=lambda s: events.append('owner'), check=lambda: events.append('check'))
        def auth(): events.append('auth'); return 'Basic UFVCTElD'
        with patch.object(i.socket, 'create_connection', return_value=stream):
            result = i.controller_get(owner, auth, '/json/wallets/WOW', i.Budget(), lambda: None)
        self.assertEqual(result, {'public': True})
        self.assertEqual(events[:3], ['owner', 'auth', 'owner'])
        self.assertEqual(stream.sent.count(b'GET '), 1)
        self.assertTrue(stream.sent.startswith(b'GET /json/wallets/WOW HTTP/1.0\r\n'))
        self.assertTrue(stream.sent.endswith(b'\r\n\r\n')); self.assertTrue(stream.closed)

    def test_owner_denial_and_wrong_path_never_read_auth_or_write(self):
        stream = FakeStream()
        owner = SimpleNamespace(port=13700, connected=lambda _: (_ for _ in ()).throw(i.Refusal('connected_engine_ownership_not_confirmed')))
        with patch.object(i.socket, 'create_connection', return_value=stream), patch('builtins.input') as auth:
            with self.assertRaises(i.Refusal): i.controller_get(owner, auth, '/json/wallets/WOW', i.Budget(), lambda: None)
            auth.assert_not_called()
        self.assertEqual(stream.sent, b'')
        with patch.object(i.socket, 'create_connection') as connect, self.assertRaises(i.Refusal): i.controller_get(owner, lambda: '', '/json/wallets/WOW?refresh=true', i.Budget(), lambda: None)
        connect.assert_not_called()

    def test_partial_write_deadline_prevents_followup_bytes(self):
        stream = FakeStream(chunks=2)
        count = 0
        def guard():
            nonlocal count
            count += 1
            if count > 1: raise i.Refusal('inventory_total_deadline')
        with self.assertRaises(i.Refusal): i.send_all(stream, b'PUBLIC', i.Budget(), guard)
        self.assertEqual(stream.sent, b'PU')

    def test_http_bounds_status_and_secret_errors_are_not_exported(self):
        for response in (b'HTTP/1.0 302 Found\r\nLocation: ' + CANARY.encode() + b'\r\n\r\n', b'HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n{}', b'X' * (i.HTTP_HEADERS + 1), http_response({'error': CANARY}), http_response({}) + b'X' * i.HTTP_BODY):
            with self.assertRaises(Exception) as caught: i.read_stock_response(FakeStream(response), i.Budget())
            self.assertNotIn(CANARY, i.m.cause(caught.exception))

    def test_network_aggregate_and_total_deadline(self):
        budget = i.Budget(); budget.calls = i.MAX_CALLS
        with self.assertRaises(i.Refusal): budget.call()
        budget = i.Budget(); budget.bytes = i.MAX_BYTES
        with self.assertRaises(i.Refusal): budget.add(b'x')
        budget = i.Budget(); budget.end = time.monotonic() - 1
        with self.assertRaises(i.Refusal): budget.check()
        prior = signal.getsignal(signal.SIGALRM)
        with i.Budget(): pass
        self.assertEqual(signal.getsignal(signal.SIGALRM), prior)
        self.assertEqual(signal.getitimer(signal.ITIMER_REAL), (0.0, 0.0))
        with patch.object(i.signal, 'getitimer', return_value=(1.0, 0.0)), patch.object(i.signal, 'signal') as setter, self.assertRaises(i.Refusal):
            with i.Budget(): pass
        setter.assert_not_called()

    def test_slow_drip_response_still_has_total_deadline(self):
        clock = [0.0]
        class Drip(FakeStream):
            def recv(self, maximum):
                clock[0] += .4
                return b'x'
        with patch.object(i.time, 'monotonic', side_effect=lambda: clock[0]):
            budget = i.Budget(); budget.end = 1.0
            with self.assertRaises(i.Refusal) as caught:
                i.read_stock_response(Drip(), budget)
        self.assertIn('deadline', str(caught.exception))

    def test_new_sql_sidecar_is_unknown_not_silent_success(self):
        profile = self.fx.f.stock / 'peer-a'
        with self.assertRaises(i.Refusal):
            with i.readonly_database(profile, self.ctx['peers']['peer-a']['profile_node'], i.Budget()):
                sidecar = profile / 'db.sqlite-journal'
                sidecar.write_bytes(b'PUBLIC SYNTHETIC JOURNAL'); sidecar.chmod(0o600)

    def electrum_request(self, snapshot, delta=0, wrong_value=False, missing=False):
        calls, parents, rows = [], {}, {}
        for n, row in enumerate(snapshot['derived']):
            identifier, raw = raw_parent(row['script'], 400, n + 1)
            parents[identifier] = raw
            rows[row['scripthash']] = {'tx_hash': identifier, 'tx_pos': 0, 'value': 401 if wrong_value else 400, 'height': 100}
        def request(method, params):
            calls.append((method, params))
            if method == 'blockchain.headers.subscribe': return {'height': 110, 'hex': '00' * 80}
            if method == 'blockchain.scripthash.get_balance': return None if missing else {'confirmed': 400, 'unconfirmed': delta}
            if method == 'blockchain.scripthash.listunspent': return [copy.deepcopy(rows[params[0]])]
            if method == 'blockchain.transaction.get': return parents[params[0]]
            raise AssertionError('unexpected method')
        return request, calls, rows

    def test_ltc_all_addresses_raw_value_checks_and_reservations(self):
        snap = self.snapshot(); request, calls, rows = self.electrum_request(snap)
        point = next(iter(rows.values())); snap['reserved'] = [(point['tx_hash'], 0)]
        value = i.ltc_projection(request, snap)
        self.assertEqual(value['deposit'], snap['ltc_deposit'])
        self.assertEqual(value['confirmed_atoms'], '800')
        self.assertEqual(value['locally_reserved_atoms'], '400')
        self.assertEqual(value['known_locally_unreserved_confirmed_atoms'], '400')
        self.assertEqual({params[0] for method, params in calls if method == 'blockchain.scripthash.get_balance'}, {row['scripthash'] for row in snap['derived']})
        self.assertFalse(value['private_key_control_verified']); self.assertFalse(value['affordability_verified'])

    def test_ltc_negative_unconfirmed_and_unknown_reservation_stay_unknown(self):
        snap = self.snapshot(); request, _, _ = self.electrum_request(snap, delta=-10)
        value = i.ltc_projection(request, snap)
        self.assertEqual(value['unconfirmed_delta_atoms'], '-20')
        self.assertIsNone(value['known_locally_unreserved_confirmed_atoms'])
        snap['reserved'] = [('0' * 64, 9)]
        request, _, _ = self.electrum_request(snap)
        value = i.ltc_projection(request, snap)
        self.assertIsNone(value['locally_reserved_atoms']); self.assertIsNone(value['known_locally_unreserved_confirmed_atoms'])
        snap['reserved'] = []; snap['pending'] = [('1' * 64, None)]
        request, _, _ = self.electrum_request(snap)
        self.assertIsNone(i.ltc_projection(request, snap)['known_locally_unreserved_confirmed_atoms'])

    def test_ltc_missing_or_deflated_prevout_cannot_pass(self):
        snap = self.snapshot()
        for options in ({'wrong_value': True}, {'missing': True}):
            request, _, _ = self.electrum_request(snap, **options)
            with self.assertRaises(i.Refusal): i.ltc_projection(request, snap)

    def test_electrum_response_binding_size_and_no_retry(self):
        endpoint = self.ctx['plan']['electrum']
        for value in ({'id': 2, 'result': {}}, {'id': 1, 'error': {'message': CANARY}}, {'id': 1, 'result': None}):
            stream = FakeStream(i.canonical(value) + b'\n')
            client = i.Electrum(endpoint, i.Budget(), lambda: None); client.stream = stream
            if value.get('result', 'absent') is None:
                self.assertIsNone(client.request('blockchain.headers.subscribe', []))
            else:
                with self.assertRaises(i.Refusal) as caught: client.request('blockchain.headers.subscribe', [])
                self.assertNotIn(CANARY, str(caught.exception))
            self.assertEqual(stream.sent.count(b'\n'), 1)
        client = i.Electrum(endpoint, i.Budget(), lambda: None); client.stream = FakeStream(b'x' * (i.ELECTRUM_LINE + 1))
        with self.assertRaises(i.Refusal): client.request('blockchain.headers.subscribe', [])
        with self.assertRaises(i.Refusal): client.request('blockchain.transaction.broadcast', ['0' * 64])

    def test_tls_pin_refuses_without_rpc_and_hostname_is_required(self):
        raw, tls = FakeStream(), FakeStream()
        seen = []
        def wrap(stream, server_hostname): seen.append(server_hostname); return tls
        with patch.object(i.socket, 'create_connection', return_value=raw), patch.object(i.ssl, 'create_default_context', return_value=SimpleNamespace(wrap_socket=wrap)), self.assertRaises(i.Refusal):
            with i.Electrum(self.ctx['plan']['electrum'], i.Budget(), lambda: None): pass
        self.assertEqual(seen, [self.ctx['plan']['electrum']['host']]); self.assertEqual(tls.sent, b''); self.assertTrue(tls.closed)

    def collection(self, request_failure=None, snapshot_change=False, slow_storage=False):
        budget, events = i.Budget(), []
        slot = i.Slot(self.home, self.ctx['case']['case_id'], self.fx.ref['sha256'])
        self.addCleanup(slot.close)
        snapshots = {name: self.snapshot(name) for name in i.PEERS}
        requests = {}
        for name in i.PEERS:
            def get(path, name=name):
                events.append((name, path))
                if path == '/json': return self.fx.summary(name)
                self.assertTrue((slot.path / 'intent.json').exists())
                self.assertTrue((slot.path / (name + '.intent.json')).exists())
                if request_failure == name: raise TimeoutError(CANARY)
                return self.fx.wow(name)
            requests[name] = get
        owners = {name: SimpleNamespace(check=lambda: None) for name in i.PEERS}
        counter = {name: 0 for name in i.PEERS}
        def snapshot(context, review, name, unused):
            counter[name] += 1
            result = copy.deepcopy(snapshots[name])
            if snapshot_change and name == 'peer-a' and counter[name] > 1: result['snapshot_sha256'] = '0' * 64
            return result
        test = self
        class Client:
            calls = 0
            def __init__(self, endpoint, budget, guard):
                name = i.PEERS[Client.calls]; Client.calls += 1
                self.request = test.electrum_request(snapshots[name])[0]
            def __enter__(self): return self
            def __exit__(self, *_): pass
        if slow_storage:
            real_arm = slot.arm
            def arm(name): real_arm(name); budget.end = time.monotonic() - 1
            slot.arm = arm
        return lambda: i.collect(self.ctx, self.review, owners, requests, slot, budget, budget.check, snapshot, Client), slot, events

    def test_complete_flow_four_pairs_private_records_and_unchanged_campaign(self):
        prior = Path(self.review['campaign_snapshot']['path']).read_bytes()
        collect, slot, events = self.collection()
        value = collect()
        self.assertEqual({(v['peer'], v['asset']) for v in value['observations']}, {(peer, asset) for peer in i.PEERS for asset in i.ASSETS})
        self.assertEqual([item for item in events if item[1] == '/json/wallets/WOW'], [('peer-a', '/json/wallets/WOW'), ('peer-b', '/json/wallets/WOW')])
        self.assertEqual(Path(self.review['campaign_snapshot']['path']).read_bytes(), prior)
        self.assertNotIn(CANARY, json.dumps(value)); self.assertFalse(value['affordability_verified'])
        self.assertEqual((slot.path / 'completion.json').stat().st_mode & 0o777, 0o600)
        with self.assertRaises(i.Refusal): i.Slot(self.home, self.ctx['case']['case_id'], '0' * 64).unused()

    def test_unknown_maintenance_freezes_and_never_retries(self):
        collect, slot, events = self.collection(request_failure='peer-a')
        with self.assertRaises(TimeoutError): collect()
        self.assertTrue((slot.path / 'peer-a.intent.json').exists())
        self.assertFalse((slot.path / 'completion.json').exists())
        self.assertNotIn(('peer-b', '/json/wallets/WOW'), events)
        with patch.object(i, 'prepare_runtime') as runtime, patch.object(i.r, 'require_writer_absent') as census, patch.object(i.sys, 'platform', 'darwin'), patch.object(i.resource, 'getrlimit', return_value=(0, 0)), self.assertRaises(i.Refusal):
            i.observe(self.review, self.ctx, self.fx.ref['sha256'], self.home)
        runtime.assert_not_called(); census.assert_not_called()

    def test_changed_cache_after_maintenance_freezes_without_receipt(self):
        collect, slot, events = self.collection(snapshot_change=True)
        with self.assertRaises(i.Refusal): collect()
        self.assertTrue((slot.path / 'peer-a.intent.json').exists())
        self.assertFalse((slot.path / 'peer-a.receipt.json').exists())
        self.assertNotIn(('peer-b', '/json/wallets/WOW'), events)

    def test_slow_intent_fsync_expires_before_maintenance(self):
        collect, slot, events = self.collection(slow_storage=True)
        with self.assertRaises(i.Refusal): collect()
        self.assertTrue((slot.path / 'peer-a.intent.json').exists())
        self.assertFalse(any(path == '/json/wallets/WOW' for _, path in events))

    def test_slot_replacement_and_write_failure_never_cleanup(self):
        slot = i.Slot(self.home, self.ctx['case']['case_id'], self.fx.ref['sha256']); self.addCleanup(slot.close)
        slot.begin(self.ctx)
        with patch.object(i.os, 'fsync', side_effect=OSError(errno.EIO, CANARY)), self.assertRaises(OSError): slot.arm('peer-a')
        self.assertTrue((slot.path / 'intent.json').exists()); self.assertTrue((slot.path / 'peer-a.intent.json').exists())
        with self.assertRaises(i.Refusal): slot.check()
        with self.assertRaises(i.Refusal): i.Slot(self.home, self.ctx['case']['case_id'], '0' * 64).unused()

    def test_mixed_scope_times_or_missing_pair_cannot_complete(self):
        collect, _, _ = self.collection(); value = collect(); rows = value['observations']
        for mutate in (lambda x: x.pop(), lambda x: x.__setitem__(0, x[1]), lambda x: x[0].update(case_id='0' * 64), lambda x: x[0].update(profile_node={'device': '1', 'inode': '2'}), lambda x: x[0].update(observed_at='1970-01-01T00:00:00+00:00'), lambda x: x[0].update(complete_wallet_inventory=True)):
            changed = copy.deepcopy(rows); mutate(changed)
            with self.assertRaises(i.Refusal): i.assemble(changed, self.ctx, self.review)

    def test_safe_failure_causes_do_not_export_untrusted_values(self):
        for error in (RuntimeError(CANARY), OSError(errno.EACCES, CANARY), json.JSONDecodeError(CANARY, CANARY, 0)):
            self.assertNotIn(CANARY, i.m.cause(error))
        self.assertIn('eacces', i.m.cause(OSError(errno.EACCES, CANARY)))


if '--reference' in sys.argv:
    index = sys.argv.index('--reference')
    if index + 1 >= len(sys.argv): raise SystemExit('explicit pinned reference required')
    reference = Path(sys.argv[index + 1]).resolve()
    del sys.argv[index:index + 2]
    for args, expected in ((['rev-parse', 'HEAD'], i.m.PIN), (['status', '--porcelain'], '')):
        actual = subprocess.check_output(['git', '-C', str(reference), *args], stderr=subprocess.DEVNULL, timeout=5).decode().strip()
        if actual != expected: raise SystemExit('clean pinned reference required')
    for name, digest in {'basicswap/db.py': 'fba72f320f7670f8dfe35a64e490352198576dd6d1c860c0090236d5f2d80fa0', 'basicswap/db_wallet.py': 'ec7eb5480cf6ab9b4df4b197542791218f0b2891ccc00c2ba11e65096b24d967', 'basicswap/basicswap.py': '9e3f1c04900ff7c98afdc92eac0e319fa531ce78e5956e0ad1033c7e8d5c502d', 'basicswap/wallet_manager.py': '9514c47e709fbbde098b67523c3a57fa7b7e3265be0c898632a6b3d50e6fd997'}.items():
        if i.sha((reference / name).read_bytes()) != digest: raise SystemExit('pinned reference schema changed')
    sys.path.insert(0, str(reference))
    from basicswap.db import create_db_
    from basicswap.contrib import segwit_addr

    class ActualReferenceTests(unittest.TestCase):
        def test_actual_backend_deposit_bypasses_kv_and_selects_external_zero(self):
            # Execute only these unchanged public lookup methods. No stock or
            # wallet instance is constructed and no key derivation is invoked.
            def method(filename, owner_name, name):
                path = reference / filename
                owner = next(node for node in ast.parse(path.read_bytes()).body if isinstance(node, ast.ClassDef) and node.name == owner_name)
                node = next(node for node in owner.body if isinstance(node, ast.FunctionDef) and node.name == name)
                module = ast.Module(body=[ast.ImportFrom(module='__future__', names=[ast.alias(name='annotations')], level=0), copy.deepcopy(node)], type_ignores=[])
                namespace = {'sqlite3': sqlite3}
                exec(compile(ast.fix_missing_locations(module), str(path), 'exec'), namespace)
                return namespace[name]
            cached = method('basicswap/basicswap.py', 'BasicSwap', 'getCachedAddressForCoin')
            deposit = method('basicswap/wallet_manager.py', 'WalletManager', 'getDepositAddress')
            address_lookup = method('basicswap/wallet_manager.py', 'WalletManager', 'getAddress')
            with tempfile.TemporaryDirectory(prefix='smirk-inventory-deposit-public-') as folder:
                fx = InventoryFixture(Path(folder).resolve())
                db = fx.f.stock / 'peer-a/db.sqlite'
                manager = SimpleNamespace(_swap_client=SimpleNamespace(sqlite_file=str(db)))
                calls = []
                def lookup(coin, index, internal):
                    calls.append((coin, index, internal))
                    return address_lookup(manager, coin, index, internal)
                manager.getAddress = lookup
                manager.getDepositAddress = lambda coin: deposit(manager, coin)
                def no_fallback(*args):
                    raise AssertionError('backend deposit must bypass KV and wallet generation')
                client = SimpleNamespace(ci=lambda _: SimpleNamespace(useBackend=lambda: True), _wallet_manager=manager,
                    openDB=no_fallback, getStringKV=no_fallback, getReceiveAddressForCoin=no_fallback,
                    setStringKV=no_fallback, closeDB=no_fallback)
                for stale in (None, fx.addresses['peer-b'][0]):
                    if stale is not None:
                        with sqlite3.connect(db) as connection:
                            connection.execute('INSERT INTO kv_string(key,value) VALUES(?,?)', ('receive_addr_litecoin', stale))
                    calls.clear()
                    actual = cached(client, 3)
                    self.assertEqual(actual, fx.addresses['peer-a'][0])
                    self.assertEqual(calls, [(3, 0, False)])
                    with sqlite3.connect(db) as connection:
                        projected = i.project_database(connection, fx.context, fx.review, 'peer-a', fx.now)
                    self.assertEqual(projected['ltc_deposit']['address_sha256'], i.sha(actual.encode()))

        def test_actual_schema_and_address_encoding_only_public_columns(self):
            with tempfile.TemporaryDirectory(prefix='smirk-inventory-schema-public-') as folder:
                fx = InventoryFixture(Path(folder).resolve())
                c = sqlite3.connect(':memory:'); create_db_(c, None)
                fx.populate(c, 'peer-a', empty=True)
                for program in (b'\x01' * 20, b'\x02' * 20):
                    encoded = segwit_addr.encode('ltc', 0, program)
                    self.assertEqual(i.p2wpkh_script(encoded), b'\x00\x14' + program)
                value = i.project_database(c, fx.context, fx.review, 'peer-a', fx.now)
                self.assertNotIn(CANARY, repr(value))
                self.assertEqual({row['internal'] for row in value['derived']}, {False, True})
                with self.assertRaises(sqlite3.DatabaseError): c.execute('SELECT pubkey FROM wallet_addresses').fetchall()
                c.close()


def mv3_sql_fixture():
    public=load('current_public_fixture',ORIGINAL_SOURCE.parent/'tests/test_inspect_basicswap_stock_follower.py');case=public.mv3_case();module=public.p
    db=sqlite3.connect(':memory:')
    db.executescript('CREATE TABLE kv_int(key TEXT,value INTEGER);CREATE TABLE actions(id INTEGER);CREATE TABLE prefunded_transactions(id INTEGER);CREATE TABLE offers(offer_id BLOB,expire_at INTEGER);CREATE TABLE bids(bid_id BLOB,offer_id BLOB,state INTEGER,in_progress INTEGER,amount INTEGER,amount_to INTEGER,was_sent INTEGER,was_received INTEGER);CREATE TABLE wallet_locked_utxos(coin_type INTEGER);CREATE TABLE wallet_pending_txs(coin_type INTEGER,confirmed_at INTEGER);CREATE TABLE smsgaddresses(addr TEXT,pubkey TEXT,use_type INTEGER,active_ind INTEGER);CREATE TABLE kv_string(key TEXT,value TEXT);CREATE TABLE private_watch(private_key_encrypted TEXT);')
    db.executemany('INSERT INTO kv_int VALUES(?,?)',[('db_version',40),('db_data_version',10)])
    db.executemany('INSERT INTO offers VALUES(?,?)',[(bytes.fromhex('a'*56),500),(bytes.fromhex('b'*56),500),(bytes.fromhex(case['offer']['offerId28']),4600)])
    db.execute('INSERT INTO bids VALUES(?,?,?,?,?,?,?,?)',(bytes.fromhex('c'*56),bytes.fromhex('a'*56),8,0,101000,50000000000,None,1))
    local='03'+case['offer']['sender33'][2:];remote='02'+case['discoveryRecipient33'][2:]
    identities=[{'addr':module.stock_smsg_address(case['discoveryRecipient33']),'pubkey':None,'use_type':1,'active_ind':1},
                {'addr':module.stock_smsg_address(local),'pubkey':local,'use_type':3,'active_ind':1},
                {'addr':module.stock_smsg_address(remote),'pubkey':remote,'use_type':4,'active_ind':1}];identities.sort(key=lambda x:x['addr'])
    db.executemany('INSERT INTO smsgaddresses VALUES(?,?,?,?)',[(v['addr'],v['pubkey'],v['use_type'],v['active_ind'])for v in identities])
    db.executemany('INSERT INTO kv_string VALUES(?,?)',[('main_wallet_addr_wownero','M'*40),('receive_addr_wownero','D'*40)])
    context={'module':module,'case':case,'history':{'offers':{'a'*56,'b'*56},'bid':'c'*56,'case':{'ltc_atoms':'101000','wow_atoms':'50000000000'},'peer':{'identity_inventory_sha256':i.sha(i.canonical(identities))}},
             'review':{'stock':{'main_address_sha256':i.sha(('M'*40).encode()),'deposit_address_sha256':i.sha(('D'*40).encode())}}}
    return db,context


class Mv3InventoryTests(unittest.TestCase):
    def test_single_original_stock_peer_sql_is_readonly_and_never_invents_native_or_peer_a(self):
        db,context=mv3_sql_fixture()
        try:
            value=i.mv3_database_projection(db,context,1000);self.assertEqual(value['known_offer_count'],3);self.assertEqual(value['known_bid_count'],1)
            self.assertFalse(value['complete_wallet_inventory']);self.assertFalse(value['financial_authority']);self.assertFalse(value['in_memory_reservations_checked'])
            with self.assertRaises(sqlite3.DatabaseError):db.execute('SELECT private_key_encrypted FROM private_watch').fetchall()
        finally:db.close()
    def test_unknown_rows_pending_spend_and_wrong_original_identity_refuse(self):
        for mutation in ('offer','pending','action','identity'):
            db,context=mv3_sql_fixture()
            try:
                if mutation=='offer':db.execute('INSERT INTO offers VALUES(?,?)',(bytes.fromhex('f'*56),500))
                if mutation=='pending':db.execute('INSERT INTO wallet_pending_txs VALUES(9,0)')
                if mutation=='action':db.execute('INSERT INTO actions VALUES(1)')
                if mutation=='identity':db.execute('UPDATE kv_string SET value=? WHERE key=?',('X'*40,'main_wallet_addr_wownero'))
                with self.assertRaises(i.Refusal):i.mv3_database_projection(db,context,1000)
            finally:db.close()
    def test_only_authenticated_current_sender_delta_and_exact_acknowledged_bid_allowed(self):
        db,context=mv3_sql_fixture()
        try:
            first=i.mv3_database_projection(db,context,1000);db.set_authorizer(None);offer=context['case']['offer'];address=context['module'].stock_smsg_address(offer['sender33'])
            db.execute('INSERT INTO smsgaddresses VALUES(?,?,4,1)',(address,offer['sender33']));second=i.mv3_database_projection(db,context,1000);self.assertNotEqual(first['sha256'],second['sha256'])
            db.set_authorizer(None);bid_id='e'*56;db.execute('INSERT INTO bids VALUES(?,?,?,?,?,?,?,?)',(bytes.fromhex(bid_id),bytes.fromhex(offer['offerId28']),1,0,101000,50000000000,1,None))
            with self.assertRaises(i.Refusal):i.mv3_database_projection(db,context,1000)
            i.mv3_database_projection(db,context,1000,bid_id)
            db.set_authorizer(None);db.execute('UPDATE bids SET in_progress=1 WHERE bid_id=?',(bytes.fromhex(bid_id),))
            with self.assertRaises(i.Refusal):i.mv3_database_projection(db,context,1000,bid_id)
        finally:db.close()
    def test_real_close_attempts_keep_falsy_first_exception_and_both_cleanup_causes(self):
        class Falsy(Exception):
            def __bool__(self):return False
        original=Falsy('PUBLIC SYNTHETIC PRIMARY');slot=SimpleNamespace(fd=21,parent_fd=22);calls=[]
        def close(fd):calls.append(fd);raise OSError(5,'PUBLIC SYNTHETIC CLOSE')
        with patch.object(i.os,'close',side_effect=close),self.assertRaises(i.Mv3InventoryRetirement)as caught:i.finish_mv3_slot(slot,True,original)
        self.assertIs(caught.exception.primary,original);self.assertTrue(caught.exception.primary_caught);self.assertEqual(calls,[21,22]);self.assertEqual(len(caught.exception.cleanup),2);self.assertIsNone(slot.fd);self.assertIsNone(slot.parent_fd)
    def test_current_inspector_pin_is_actual_changed_bytes_not_historical_inventory_receipt(self):
        current=SOURCE.with_name('inspect-basicswap-stock-follower.py').read_bytes();self.assertEqual(i.sha(current),i.MV3_INSPECTOR_SHA)
        self.assertNotEqual(i.sha(SOURCE.read_bytes()),i.mv3_stock_module().LEGACY_INVENTORY_SHA)
        with patch.object(i,'MV3_INSPECTOR_SHA','0'*64),self.assertRaises(SystemExit):i.mv3_stock_module()
        before=i.sha(i.canonical({'source_sha256':i.mv3_stock_module().LEGACY_INVENTORY_SHA,'case_id':'historical-case'}))
        i.mv3_stock_module();self.assertEqual(before,i.sha(i.canonical({'source_sha256':i.mv3_stock_module().LEGACY_INVENTORY_SHA,'case_id':'historical-case'})))


if __name__ == '__main__':
    unittest.main()
