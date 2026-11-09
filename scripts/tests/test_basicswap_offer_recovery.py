#!/usr/bin/env python3
"""Synthetic public records and local SQLite only; no peers or credentials."""
import copy
import ast
from datetime import datetime, timezone
from contextlib import contextmanager
import hashlib
import importlib.util
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module
_helper_name = 'smirk_historical_stock_fixture'
if _helper_name not in sys.modules:
    _helper_spec = importlib.util.spec_from_file_location(_helper_name, Path(__file__).with_name('historical_stock_fixture.py'))
    _helper = importlib.util.module_from_spec(_helper_spec)
    sys.modules[_helper_name] = _helper
    _helper_spec.loader.exec_module(_helper)
r = load('recovery', sys.modules[_helper_name].historical_source('recover-basicswap-stock-offer.py'))
m = r.m
fixtures = load('maker_fixtures', ROOT / 'tests/test_basicswap_stock_maker.py')


@contextmanager
def database(path):
    connection = sqlite3.connect(path)
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def put(path, data):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    path.write_bytes(data if isinstance(data, bytes) else m.canonical(data))
    path.chmod(0o600)
    return {'path': str(path), 'sha256': m.sha(path.read_bytes())}


def node(path):
    info = path.stat()
    return {'device': str(info.st_dev), 'inode': str(info.st_ino)}


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='smirk-offer-replacement-public-')
        self.home = Path(self.temp.name).resolve()
        self.appdata = self.home / 'Library/Application Support'
        self.appdata.mkdir(parents=True, mode=0o700)
        self.old_dir = self.appdata / ('Smirk-stock-maker-' + '2' * 64)
        self.old_dir.mkdir(mode=0o700)
        self.now = int(time.time())
        self.old = fixtures.fixture(self.old_dir)
        self.old['case'].update(getattr(self, 'public_case', {}))
        self.old['schema'] = 1
        for name in ('ltc_fee_rate', 'wow_fee_rate'):
            del self.old['case'][name]
        old_source = put(self.home / 'old-maker.py', b'PUBLIC PINNED HISTORICAL SOURCE')
        self.old['sources']['self_sha256'] = old_source['sha256']
        self.plan = {'directory': str(self.home / 'stock'), 'relays': ['ws://127.0.0.1:48767']}
        for field in ('observer', 'helper', 'stock_plan'):
            ref = put(self.home / (field + '.public'), self.plan if field == 'stock_plan' else b'PUBLIC SOURCE')
            self.old['sources'][field + '_path'] = ref['path']
            self.old['sources'][field + '_sha256'] = ref['sha256']
        old_ref = put(self.home / 'original-review.json', self.old)
        binding = {'schema': 1, 'case_sha256': m.sha(m.canonical({'case': self.old['case'], 'sources': self.old['sources']}))}
        normalized = r.old_review(self.old, self.now, self.home)
        body = m.offer_body(normalized['case'], self.old['case']['valid_until'] - self.old['case']['offer_ttl_secs'])
        intent = binding | {'operation': 'publish', 'path': '/json/offers/new', 'body': body, 'body_sha256': m.sha(m.canonical(body)), 'review_sha256': old_ref['sha256'], 'state': 'submission_may_occur'}
        refs = {name: put(self.old_dir / name, value) for name, value in [('binding.json', binding), ('publish.intent.json', intent), ('author.lease', {'pid': 424299})]}
        self.refusal_path = self.home / 'original-refusal.json'
        self.refusal = {'schema': 1, 'at': datetime.fromtimestamp(self.now - 4000, timezone.utc).isoformat(), 'automatic_retry': False, 'exit_code': 1, 'result': {'ok': False, 'cause': 'stock_reported_refusal', 'settlement_verified': False}, 'review_sha256': old_ref['sha256']}
        refusal_ref = put(self.refusal_path, self.refusal)
        self.maker = copy.deepcopy(normalized)
        self.maker['sources']['self_sha256'] = r.MAKER_SHA
        self.maker['case'].update(ltc_fee_rate='1000', wow_fee_rate='500000')
        peers = {}
        self.inventories = {}
        a_address, b_address = self.maker['case']['peer_messaging_address'], self.maker['case']['local_messaging_address']
        for peer, pid, supervisor, local, remote in [('peer-a', 424240, 424230, a_address, b_address), ('peer-b', 424242, 424232, b_address, a_address)]:
            profile = Path(self.plan['directory']) / peer
            profile.mkdir(parents=True, mode=0o700)
            identity = lambda pid, ppid: {'pid': pid, 'ppid': ppid, 'uid': os.getuid(), 'ruid': os.getuid(), 'started_seconds': 1000, 'started_micros': pid, 'executable': '/public/python', 'executable_sha256': '7' * 64}
            keys = {a_address: '02' + 'a' * 64, b_address: '03' + 'b' * 64, 'Discovery' + 'D' * 30: None}
            rows = sorted([{'addr': address, 'pubkey': keys[address], 'use_type': role, 'active_ind': 1} for address, role in [(local, 3), (remote, 4), ('Discovery' + 'D' * 30, 1)]], key=lambda row: row['addr'])
            self.inventories[peer] = rows
            peers[peer] = {'engine': identity(pid, supervisor), 'supervisor': identity(supervisor, 424200), 'profile_node': node(profile), 'ltc_address_sha256': m.sha((peer + '-LTC-PUBLIC').encode()), 'wow_address_sha256': m.sha((peer + '-WOW-PUBLIC').encode()), 'ltc_atoms': '0' if peer == 'peer-a' else str(int(self.maker['case']['ltc_atoms']) + int(self.maker['case']['ltc_fee_reserve_atoms'])), 'wow_atoms': str(int(self.maker['case']['wow_atoms']) + 200000000000) if peer == 'peer-a' else '0', 'identity_inventory_sha256': m.sha(m.canonical(rows))}
            self.create_database(profile, rows)
        self.maker['case'].update({coin + '_address_sha256': peers['peer-b'][coin + '_address_sha256'] for coin in ('ltc', 'wow')})
        self.old['case'].update({coin + '_address_sha256': peers['peer-b'][coin + '_address_sha256'] for coin in ('ltc', 'wow')})
        # Regenerate immutable synthetic predecessor bindings after public addresses.
        old_ref = put(Path(old_ref['path']), self.old)
        binding['case_sha256'] = m.sha(m.canonical({'case': self.old['case'], 'sources': self.old['sources']}))
        intent.update(case_sha256=binding['case_sha256'], review_sha256=old_ref['sha256'])
        refs['binding.json'] = put(self.old_dir / 'binding.json', binding)
        refs['publish.intent.json'] = put(self.old_dir / 'publish.intent.json', intent)
        self.refusal['review_sha256'] = old_ref['sha256']
        refusal_ref = put(self.refusal_path, self.refusal)
        exposure = {'ltc': peers['peer-b']['ltc_atoms'], 'wow': peers['peer-a']['wow_atoms']}
        native = r.native_root(self.home)
        native.mkdir(parents=True, mode=0o700)
        case = self.maker['case']
        process = peers['peer-a']['engine']
        self.profile = {'schema': 1, 'applicationIdentifier': r.APP_ID, 'reviewId': case['review_id'], 'walletFingerprint': 'public-test-wallet', 'mandate': {k: int(case[k]) for k in ('ltc_atoms', 'wow_atoms', 'offer_ttl_secs', 'lock_secs', 'max_ltc_fee_rate', 'max_wow_fee_rate', 'valid_until')} | {'case_id': list(bytes.fromhex(case['case_id'])), 'direction': 'LtcForWow', 'side': 'Taker', 'peer_messaging_address': case['local_messaging_address'], 'backend_base_url': 'https://fixture.invalid/api/v1'}, 'admission': {'case_id': list(bytes.fromhex(case['case_id'])), 'evidence_digest': list(bytes.fromhex(case['review_id'])), 'network': 'mainnet', 'source_commit': m.PIN, 'version': '0.19.0', 'valid_until': case['valid_until'], 'local_messaging_address': case['peer_messaging_address'], 'endpoint': '127.0.0.1:12701'}, 'exposure': exposure, 'process': {'pid': process['pid'], 'uid': process['uid'], 'startedSeconds': process['started_seconds'], 'startedMicros': process['started_micros'], 'executable': process['executable'], 'executableSha256': process['executable_sha256']}}
        profile_ref = put(native / 'active-case.json', self.profile)
        self.review = {'schema': 1, 'self_sha256': m.sha((ROOT / 'recover-basicswap-stock-offer.py').read_bytes()), 'maker': self.maker, 'predecessor': {'review': old_ref, 'maker_source': old_source, 'binding_sha256': refs['binding.json']['sha256'], 'intent_sha256': refs['publish.intent.json']['sha256'], 'lease_sha256': refs['author.lease']['sha256'], 'directory_node': node(self.old_dir), 'refusal': refusal_ref}, 'native': {'profile_sha256': profile_ref['sha256'], 'root_node': node(native), 'exposure': exposure}, 'peers': peers, 'evidence': {'funding': put(self.home / 'funding-public.json', {'fixture': 'dedicated funding review'}), 'budget': put(self.home / 'budget-public.json', {'fixture': 'immutable cumulative reservation review'})}}
        self.original = {p: p.read_bytes() for p in self.old_dir.iterdir()}

    def tearDown(self):
        self.assertTrue(all(p.read_bytes() == b for p, b in self.original.items()))
        self.temp.cleanup()

    def create_database(self, profile, rows):
        db = profile / 'db.sqlite'
        with database(db) as c:
            c.executescript('CREATE TABLE kv_int(key TEXT,value INTEGER);CREATE TABLE offers(offer_id BLOB,was_sent INTEGER);CREATE TABLE bids(bid_id BLOB,offer_id BLOB,was_sent INTEGER,was_received INTEGER,in_progress INTEGER,state INTEGER);CREATE TABLE actions(active_ind INTEGER);CREATE TABLE smsgaddresses(addr TEXT,pubkey TEXT,use_type INTEGER,active_ind INTEGER);')
            c.executemany('INSERT INTO kv_int VALUES(?,?)', [('db_version', 40), ('db_data_version', 10)])
            c.executemany('INSERT INTO smsgaddresses VALUES(?,?,?,?)', [tuple(row[k] for k in ('addr', 'pubkey', 'use_type', 'active_ind')) for row in rows])
        db.chmod(0o600)

    def checked(self, value=None):
        value = self.review if value is None else value
        r.validate(value, now=self.now, home=self.home)
        return r.check_evidence(value, self.home, self.now)

    def test_valid_review_is_metadata_only_and_preserves_original(self):
        with patch.object(m, 'prepare_runtime', side_effect=AssertionError('runtime')), patch.object(m, 'Journal', side_effect=AssertionError('journal')), patch.object(r.sqlite3, 'connect', side_effect=AssertionError('database')), patch.object(r.os, 'kill', side_effect=AssertionError('liveness')):
            pid, earliest = self.checked()
        self.assertGreater(earliest, self.now - 4000)
        self.assertGreater(pid, 1)
        self.assertFalse(Path(r.replacement_review(self.review)['case']['directory']).exists())

    def test_default_cli_is_offline_and_execution_needs_exact_digest(self):
        ref = put(self.home / 'replacement-review.json', self.review)
        with patch.object(r.pwd, 'getpwuid', return_value=SimpleNamespace(pw_dir=str(self.home))), patch.object(m, 'Journal', side_effect=AssertionError('journal')), patch.object(r, 'execute', side_effect=AssertionError('execute')), patch.object(r.sqlite3, 'connect', side_effect=AssertionError('database')):
            result = r.run(['--review', ref['path']])
            self.assertTrue(result['ok'])
            self.assertFalse(result['http_requested'] or result['durable_state_changed'] or result['private_auth_read'])
            with self.assertRaises(m.Refusal): r.run(['--review', ref['path'], '--execute'])

    def test_strict_expiry_margin_uses_completion_not_intent_or_review(self):
        completion = self.now - self.old['case']['offer_ttl_secs'] - 600 + .25
        self.refusal['at'] = datetime.fromtimestamp(completion, timezone.utc).isoformat()
        self.review['predecessor']['refusal'] = put(self.refusal_path, self.refusal)
        with self.assertRaises(m.Refusal): self.checked()
        _, earliest = r.predecessor_check(self.review, self.home, self.now + 1)
        self.assertGreater(earliest, completion + self.old['case']['offer_ttl_secs'] + 600)

    def test_original_terms_expiry_sources_and_caps_cannot_change(self):
        for field in ('case_id', 'review_id', 'engine_pid', 'valid_until', 'ltc_atoms', 'wow_atoms', 'max_ltc_fee_rate', 'max_wow_fee_rate', 'lock_secs', 'offer_ttl_secs', 'peer_messaging_address'):
            changed = copy.deepcopy(self.review)
            old = changed['maker']['case'][field]
            changed['maker']['case'][field] = old + 1 if type(old) is int else ('9' * 64 if field.endswith('_id') else str(int(old) + 1) if old.isdecimal() else old + 'X')
            with self.subTest(field=field), self.assertRaises(m.Refusal): self.checked(changed)
        changed = copy.deepcopy(self.review)
        changed['maker']['case']['directory'] += '-replacement'
        with self.assertRaises(m.Refusal): self.checked(changed)

    def test_each_predecessor_or_native_or_budget_change_refuses(self):
        files = list(self.original) + [self.refusal_path, Path(self.review['predecessor']['review']['path']), r.native_root(self.home) / 'active-case.json', Path(self.review['evidence']['budget']['path'])]
        for path in files:
            before = path.read_bytes()
            try:
                path.write_bytes(before + b' ')
                with self.subTest(path=path.name), self.assertRaises(m.Refusal): self.checked()
            finally: path.write_bytes(before)

    def test_review_cannot_expand_dedicated_capital_or_remove_reserves(self):
        for peer, coin in (('peer-a', 'wow'), ('peer-b', 'ltc'), ('peer-a', 'ltc'), ('peer-b', 'wow')):
            changed = copy.deepcopy(self.review)
            changed['peers'][peer][coin + '_atoms'] = str(int(changed['peers'][peer][coin + '_atoms']) + 1)
            with self.subTest(peer=peer, coin=coin), self.assertRaises(m.Refusal): r.validate(changed, now=self.now, home=self.home)
        changed = copy.deepcopy(self.review)
        changed['maker']['case']['ltc_fee_reserve_atoms'] = changed['peers']['peer-b']['ltc_atoms']
        with self.assertRaises(m.Refusal): r.validate(changed, now=self.now, home=self.home)

    def test_active_native_slot_or_changed_profile_identity_refuses(self):
        path = r.native_root(self.home) / ('case-' + self.maker['case']['case_id'])
        path.mkdir(mode=0o700)
        with self.assertRaises(m.Refusal): self.checked()
        path.rmdir()
        changed = copy.deepcopy(self.review)
        changed['native']['root_node']['inode'] = str(int(changed['native']['root_node']['inode']) + 1)
        with self.assertRaises(m.Refusal): self.checked(changed)

    def test_live_or_reused_predecessor_pid_never_grants_recovery(self):
        with patch.object(r.os, 'kill', return_value=None), self.assertRaises(m.Refusal): r.require_writer_absent(424299)
        with patch.object(r.os, 'kill', side_effect=PermissionError(1, 'PRIVATE_CANARY')), self.assertRaises(m.Refusal): r.require_writer_absent(424299)
        with patch.object(r.os, 'kill', side_effect=ProcessLookupError): r.require_writer_absent(424299)

    def test_full_database_history_and_future_actions_refuse(self):
        profile = Path(self.plan['directory']) / 'peer-a'
        for sql in ("INSERT INTO offers VALUES(X'01',0)", "INSERT INTO bids VALUES(X'01',X'02',0,0,0,3)", 'INSERT INTO actions VALUES(1)'):
            with database(profile / 'db.sqlite') as c: c.execute(sql)
            with self.subTest(sql=sql), self.assertRaises(m.Refusal): r.database_snapshot(profile, self.review['peers']['peer-a']['profile_node'])
            with database(profile / 'db.sqlite') as c:
                for table in ('offers', 'bids', 'actions'): c.execute('DELETE FROM ' + table)

    def test_wal_only_action_is_seen_without_changing_database_or_wal(self):
        profile = Path(self.plan['directory']) / 'peer-a'
        db = profile / 'db.sqlite'
        c = sqlite3.connect(db)
        try:
            c.execute('PRAGMA journal_mode=WAL')
            c.execute('INSERT INTO actions VALUES(1)'); c.commit()
            for suffix in ('-wal', '-shm'): Path(str(db) + suffix).chmod(0o600)
            paths = [db, Path(str(db) + '-wal')]
            before = {p: p.read_bytes() for p in paths}
            with self.assertRaises(m.Refusal): r.database_snapshot(profile, self.review['peers']['peer-a']['profile_node'])
            self.assertTrue(all(p.read_bytes() == b for p, b in before.items()))
        finally: c.close()

    def test_database_versions_and_identity_keys_are_bound(self):
        profile = Path(self.plan['directory']) / 'peer-a'
        counts, rows = r.database_snapshot(profile, self.review['peers']['peer-a']['profile_node'])
        self.assertFalse(any(counts.values()))
        local = copy.deepcopy(self.maker['case'])
        local['local_messaging_address'], local['peer_messaging_address'] = local['peer_messaging_address'], local['local_messaging_address']
        r.check_identities(rows, self.review['peers']['peer-a'], local)
        changed = copy.deepcopy(rows); changed[0]['pubkey'] = '02' + 'd' * 64
        with self.assertRaises(m.Refusal): r.check_identities(changed, self.review['peers']['peer-a'], local)
        with database(profile / 'db.sqlite') as c: c.execute("UPDATE kv_int SET value=41 WHERE key='db_version'")
        with self.assertRaises(m.Refusal): r.database_snapshot(profile, self.review['peers']['peer-a']['profile_node'])

    def test_real_reconciliation_checks_both_public_wallets_and_history(self):
        owners = {name: SimpleNamespace(engine=value['engine'], supervisor=value['supervisor'], check=lambda:None) for name, value in self.review['peers'].items()}
        replies = {}
        for name, peer in self.review['peers'].items():
            replies[name] = {'/json': {'network': 'mainnet', **{key: 0 for key in r.SUMMARY}}, '/json/updatestatus': {'current_version': '0.19.0'}, '/json/networks': [{'type': 'nostr'}]}
            for coin, places in (('ltc', 8), ('wow', 11)):
                atoms = int(peer[coin + '_atoms'])
                replies[name]['/json/wallets/' + coin.upper()] = {'expected_seed': True, 'locked': False, 'deposit_address': name + '-' + coin.upper() + '-PUBLIC', 'blocks': 42, 'wallet_blocks': 42, 'connection_type': 'electrum', 'balance': str(atoms // 10**places) + '.' + str(atoms % 10**places).zfill(places), 'unconfirmed': '0.00000000'}
        requests = {name: (lambda method, path, body=None, name=name: copy.deepcopy(replies[name][path])) for name in replies}
        projected = {'enabled': True, 'active': True, 'key_pending_restart': False, 'restart_required': False, 'relays_receiving': 1, 'relays': [{'connected': True, 'receiving': True}]}
        observer = SimpleNamespace(project_networks=lambda *_: projected)
        r.reconcile(self.review, owners, requests, self.plan, observer)
        for name in ('peer-a', 'peer-b'):
            replies[name]['/json']['num_watched_outputs'] = 1
            with self.assertRaises(m.Refusal): r.reconcile(self.review, owners, requests, self.plan, observer)
            replies[name]['/json']['num_watched_outputs'] = 0
        replies['peer-a']['/json/wallets/WOW']['balance'] = '0.00000000000'
        with self.assertRaises(m.Refusal): r.reconcile(self.review, owners, requests, self.plan, observer)

    def test_fresh_replacement_claim_is_exclusive_even_without_an_intent(self):
        derived = r.replacement_review(self.review)
        journal = r.replacement_journal(derived, True)
        journal.close()
        with self.assertRaises(m.Refusal): r.replacement_journal(derived, True)

    def runtime(self, post_error=None, change_before_post=False):
        calls = []
        deadlines = {}
        owners = {name: SimpleNamespace(engine=value['engine'], supervisor=value['supervisor'], port=12701 if name == 'peer-a' else 12702, check=lambda:None) for name, value in self.review['peers'].items()}
        def request_for(name, deadline):
            def request(method, path, body=None):
                if method == 'POST' and change_before_post:
                    Path(self.review['evidence']['budget']['path']).write_bytes(b'PUBLIC CHANGED BUDGET')
                deadline.check()
                calls.append((name, method, path))
                if method == 'POST':
                    if post_error: raise post_error
                    return {'offer_id': fixtures.OFFER}
                return fixtures.offer(self.maker['case'])
            return request
        def runtime(review, journal):
            name = review['case']['peer']; deadline = m.Deadline(review['case']['valid_until']); deadlines[name] = deadline
            return owners[name], request_for(name, deadline), lambda _:None, deadline
        observer = SimpleNamespace(ConnectedOwner=lambda *args: owners['peer-a'], Refusal=m.Refusal)
        with patch.object(r.sys, 'platform', 'darwin'), patch.object(r.resource, 'getrlimit', return_value=(0,0)), patch.object(r, 'require_writer_absent'), patch.object(m, 'prepare_runtime', side_effect=runtime), patch.object(m, 'load_module', return_value=observer), patch.object(r, 'reconcile', return_value=None):
            result = r.execute(self.review, '6' * 64, self.home)
        return result, calls

    def test_actual_journal_one_replacement_then_no_second_submission(self):
        result, calls = self.runtime()
        self.assertTrue(result['stock_acknowledgement_only'])
        self.assertTrue(any(method == 'POST' for _, method, _ in calls))
        replacement = Path(r.replacement_review(self.review)['case']['directory'])
        self.assertTrue((replacement / 'publish.intent.json').exists())
        self.assertTrue((replacement / 'publish.receipt.json').exists())
        with self.assertRaises(m.Refusal): self.runtime()

    def test_uncertain_replacement_freezes_its_own_slot_and_keeps_predecessor(self):
        with self.assertRaises(TimeoutError): self.runtime(post_error=TimeoutError('PRIVATE_CANARY'))
        replacement = Path(r.replacement_review(self.review)['case']['directory'])
        self.assertTrue((replacement / 'publish.intent.json').exists() and (replacement / 'author.lease').exists())
        self.assertFalse((replacement / 'publish.receipt.json').exists())
        with self.assertRaises(m.Refusal): self.runtime()

    def test_per_write_evidence_check_refuses_after_intent_before_post(self):
        with self.assertRaises(m.Refusal): self.runtime(change_before_post=True)
        replacement = Path(r.replacement_review(self.review)['case']['directory'])
        self.assertTrue((replacement / 'publish.intent.json').exists())
        self.assertFalse((replacement / 'publish.receipt.json').exists())

    def test_pinned_nullable_bid_constructors_match_both_peer_roles(self):
        for name, sent in (('peer-a', False), ('peer-b', True)):
            profile = Path(self.plan['directory']) / name
            with database(profile / 'db.sqlite') as c:
                c.execute('INSERT INTO offers VALUES(?,?)', (bytes.fromhex(fixtures.OFFER), int(sent)))
                c.execute('INSERT INTO bids VALUES(?,?,?,?,NULL,?)', (bytes.fromhex(fixtures.BID), bytes.fromhex(fixtures.OFFER), None if sent else 1, 1 if sent else None, 3 if sent else 1))
            r.database_snapshot(profile, self.review['peers'][name]['profile_node'], fixtures.OFFER, fixtures.BID, sent)
            with database(profile / 'db.sqlite') as c:
                c.execute('UPDATE bids SET in_progress=1')
            with self.assertRaises(m.Refusal): r.database_snapshot(profile, self.review['peers'][name]['profile_node'], fixtures.OFFER, fixtures.BID, sent)

    def test_acceptance_requires_only_exact_replacement_ids_and_roles(self):
        profile = Path(self.plan['directory']) / 'peer-b'
        with database(profile / 'db.sqlite') as c:
            c.execute('INSERT INTO offers VALUES(?,1)', (bytes.fromhex(fixtures.OFFER),))
            c.execute('INSERT INTO bids VALUES(?,?,NULL,1,NULL,3)', (bytes.fromhex(fixtures.BID), bytes.fromhex(fixtures.OFFER)))
        r.database_snapshot(profile, self.review['peers']['peer-b']['profile_node'], fixtures.OFFER, fixtures.BID, True)
        with self.assertRaises(m.Refusal): r.database_snapshot(profile, self.review['peers']['peer-b']['profile_node'], 'c'*56, fixtures.BID, True)
        with database(profile / 'db.sqlite') as c:
            c.execute('UPDATE bids SET was_sent=1')
        with self.assertRaises(m.Refusal): r.database_snapshot(profile, self.review['peers']['peer-b']['profile_node'], fixtures.OFFER, fixtures.BID, True)
        with database(profile / 'db.sqlite') as c:
            c.execute('UPDATE bids SET was_sent=NULL,state=5')
        with self.assertRaises(m.Refusal): r.database_snapshot(profile, self.review['peers']['peer-b']['profile_node'], fixtures.OFFER, fixtures.BID, True)
        with database(profile / 'db.sqlite') as c:
            c.execute('UPDATE bids SET state=3')
        with database(profile / 'db.sqlite') as c: c.execute('INSERT INTO offers VALUES(?,1)', (bytes.fromhex('d'*56),))
        with self.assertRaises(m.Refusal): r.database_snapshot(profile, self.review['peers']['peer-b']['profile_node'], fixtures.OFFER, fixtures.BID, True)


generator = load('bid_role_generator', ROOT / 'generate-basicswap-bid-role-fixtures.py')


class GeneratorGuardTests(unittest.TestCase):
    def test_ast_selects_normal_constructor_without_filling_omitted_flags(self):
        owner = ast.parse("class BasicSwap:\n def postXmrBid(self):\n  normal=Bid(amount=amount, was_sent=True)\n  reverse=Bid(amount=amount_to, was_sent=True, was_received=False)\n def processXmrBid(self):\n  received=Bid(amount=bid_data.amount, was_received=True)\n").body[0]
        call, flags = generator.constructor_flags(owner, 'postXmrBid')
        self.assertTrue(flags['was_sent'])
        self.assertNotIn('was_received', flags)
        self.assertTrue(any(k.arg == 'amount' and isinstance(k.value, ast.Name) and k.value.id == 'amount' for k in call.keywords))
        _, flags = generator.constructor_flags(owner, 'processXmrBid')
        self.assertTrue(flags['was_received'])
        self.assertNotIn('was_sent', flags)

    def test_nonliteral_or_missing_normal_constructor_refuses(self):
        for body in ('Bid(amount=amount, was_sent=some_flag)', 'Bid(amount=amount_to, was_sent=True)'):
            owner = ast.parse('class BasicSwap:\n def postXmrBid(self):\n  bid=' + body + '\n').body[0]
            with self.assertRaises(generator.Refusal): generator.constructor_flags(owner, 'postXmrBid')

    def test_received_offer_automation_uses_actual_extension_branch_without_normalization(self):
        owner = ast.parse("class BasicSwap:\n def processOffer(self):\n  offer=Offer(auto_accept_type=offer_data.auto_accept_type if b'\\xa0\\x01' in offer_bytes else None)\n").body[0]
        packet = SimpleNamespace(auto_accept_type=0)
        _, absent = generator.received_offer_automation(owner, packet, b'')
        _, present = generator.received_offer_automation(owner, packet, bytes([160, 1]))
        self.assertIsNone(absent)
        self.assertEqual(present, 0)
        unsafe = ast.parse('class BasicSwap:\n def processOffer(self):\n  offer=Offer(auto_accept_type=operational_call())\n').body[0]
        with self.assertRaises(generator.Refusal): generator.received_offer_automation(unsafe, packet, b'')

    def test_generation_mode_must_be_explicit(self):
        with patch.object(generator, 'generate', side_effect=AssertionError('generation started')), self.assertRaises(generator.Refusal):
            generator.main(['--reference', '/public/reference'])

    def test_wrong_or_dirty_reference_refuses_before_source_reads(self):
        with tempfile.TemporaryDirectory(prefix='smirk-bid-generator-public-') as tmp:
            path = Path(tmp).resolve()
            for responses in ([SimpleNamespace(returncode=0, stdout=b'0'*40)], [SimpleNamespace(returncode=0, stdout=(generator.PIN+'\n').encode()), SimpleNamespace(returncode=0, stdout=b'?? public-fixture')]):
                with patch.object(generator.subprocess, 'run', side_effect=responses), self.assertRaises(generator.Refusal): generator.pinned_sources(path)

    def test_check_mode_never_creates_missing_output(self):
        with tempfile.TemporaryDirectory(prefix='smirk-bid-generator-public-') as tmp:
            output = Path(tmp) / 'missing/fixture.json'
            with patch.object(generator, 'OUTPUT', output), patch.object(generator, 'generate', return_value={'public': True}), self.assertRaises(generator.Refusal):
                generator.main(['--reference', '/public/reference', '--check'])
            self.assertFalse(output.parent.exists())


ROLE_FIXTURE_PATH = ROOT.parent / 'crates/basicswap-desktop-engine/tests/fixtures/stock-bid-roles.json'
ROLE_FIXTURE = m.decode(ROLE_FIXTURE_PATH.read_bytes())


class ActualSerializedAcceptanceTests(unittest.TestCase):
    setUp = RecoveryTests.setUp
    tearDown = RecoveryTests.tearDown
    create_database = RecoveryTests.create_database
    public_case = {
        'ltc_atoms': str(m.atoms(ROLE_FIXTURE['roles']['Maker']['wire']['amt_from'], 8)),
        'wow_atoms': str(m.atoms(ROLE_FIXTURE['roles']['Maker']['wire']['amt_to'], 11)),
        'local_messaging_address': 'PublicLocalMessagingAddressMarker1',
        'peer_messaging_address': ROLE_FIXTURE['roles']['Maker']['wire']['addr_from'],
    }

    def acceptance(self, mutate=lambda _:None):
        self.assertEqual(ROLE_FIXTURE['reference_commit'], m.PIN)
        self.assertEqual(ROLE_FIXTURE['generator_sha256'], m.sha((ROOT / 'generate-basicswap-bid-role-fixtures.py').read_bytes()))
        response = copy.deepcopy(ROLE_FIXTURE['roles']['Maker']['wire'])
        # Only public fixture times move into this local command's clock window.
        # Constructor/DB/serializer role nulls are never filled or normalized.
        response.update(created_at=self.now - 1, expired_at=self.now + 900)
        self.assertIsNone(response['was_sent'])
        self.assertIs(response['was_received'], True)
        mutate(response)
        bid_id = ROLE_FIXTURE['roles']['Maker']['bid_id']
        offer_id = response['offer_id']
        derived = r.replacement_review(self.review)
        offer = fixtures.offer(derived['case'])
        offer[0]['offer_id'] = offer_id
        calls = []
        def request(method, path, body=None):
            calls.append((method, path))
            if path == '/json/offers/new': return {'offer_id': offer_id}
            if path.startswith('/json/offers/'): return offer
            if path == '/json/bids/' + bid_id:
                return response if method == 'GET' else response | {'bid_state_ind': 5}
            raise AssertionError('unexpected synthetic route')
        journal = r.replacement_journal(derived, True)
        try:
            deadline = m.Deadline(derived['case']['valid_until'])
            m.execute_action(derived, '6'*64, journal, request, lambda _:None, deadline)
            derived['action'] = {'operation': 'accept', 'offer_id': offer_id, 'bid_id': bid_id}
            return m.execute_action(derived, '7'*64, journal, request, lambda _:None, deadline)
        finally:
            self.accept_post_observed = any(method == 'POST' and path == '/json/bids/' + bid_id for method, path in calls)
            self.accept_intent_present = (journal.path / 'accept.intent.json').exists()
            journal.close()

    def test_actual_received_serializer_null_survives_successful_acceptance(self):
        result = self.acceptance()
        self.assertEqual(result['bid_id'], ROLE_FIXTURE['roles']['Maker']['bid_id'])
        self.assertFalse(result['settlement_verified'])
        self.assertTrue(self.accept_post_observed and self.accept_intent_present)

    def assert_refused_without_accept(self, mutate):
        with self.assertRaises(m.Refusal): self.acceptance(mutate)
        self.assertFalse(self.accept_post_observed or self.accept_intent_present)

    def test_missing_active_role_refuses_before_accept_post(self):
        self.assert_refused_without_accept(lambda wire: wire.pop('was_received'))

    def test_null_active_role_refuses_before_accept_post(self):
        self.assert_refused_without_accept(lambda wire: wire.update(was_received=None))

    def test_missing_inactive_role_is_not_treated_as_null(self):
        self.assert_refused_without_accept(lambda wire: wire.pop('was_sent'))

    def test_null_generic_reverse_flag_remains_invalid(self):
        self.assert_refused_without_accept(lambda wire: wire.update(reverse_bid=None))

    def test_missing_generic_reverse_flag_remains_invalid(self):
        self.assert_refused_without_accept(lambda wire: wire.pop('reverse_bid'))


if __name__ == '__main__': unittest.main()
