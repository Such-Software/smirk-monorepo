#!/usr/bin/env python3
"""Synthetic public files, in-memory HTTP and disposable SQLite only."""
import copy
from datetime import datetime, timezone
import errno
import importlib.util
import os
from pathlib import Path
import sqlite3
import stat
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
# Historical positive cases retain the exact reviewed source bytes and pins.
_helper_name = 'smirk_historical_stock_fixture'
if _helper_name not in sys.modules:
    _helper_spec = importlib.util.spec_from_file_location(_helper_name, Path(__file__).with_name('historical_stock_fixture.py'))
    _helper = importlib.util.module_from_spec(_helper_spec); sys.modules[_helper_name] = _helper; _helper_spec.loader.exec_module(_helper)
SOURCE = sys.modules[_helper_name].historical_source('retire-basicswap-unstarted-case.py')
spec = importlib.util.spec_from_file_location('unstarted_retirement', SOURCE)
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)


def write(path, value):
    raw = value if isinstance(value, bytes) else r.canonical(value)
    path.write_bytes(raw)
    path.chmod(0o600)
    return {'path': str(path), 'sha256': r.sha(raw)}


def mkdir(path):
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    path.chmod(0o700)


class Fixture:
    def __init__(self, home):
        self.home, self.now = home, int(time.time())
        self.app = home / 'Library/Application Support'
        mkdir(self.app)
        mkdir(self.app / r.APP_ID)
        self.root = r.root_path(home)
        mkdir(self.root)
        self.stock = self.app / 'Smirk-stock-public-fixture'
        mkdir(self.stock)
        self.observer = write(home / 'observer.public', b'PUBLIC OBSERVER SOURCE FIXTURE')
        self.lifecycle = write(home / 'lifecycle.public', b'PUBLIC LIFECYCLE SOURCE FIXTURE')
        self.plan = write(home / 'stock-plan.json', {'directory': str(self.stock), 'peers': {'peer-a': 1000, 'peer-b': 2000}})
        case_id, review_id = '2' * 64, '3' * 64
        case_path = self.app / ('Smirk-stock-maker-' + case_id)
        mkdir(case_path)
        self.case = {'case_id': case_id, 'review_id': review_id, 'source_commit': r.m.PIN, 'peer': 'peer-b', 'engine_pid': 424242, 'valid_until': self.now - 3600, 'directory': str(case_path), 'local_messaging_address': 'B' * 34, 'peer_messaging_address': 'A' * 34, 'ltc_atoms': '110000', 'wow_atoms': '100000000000', 'ltc_fee_reserve_atoms': '1000', 'max_ltc_fee_rate': '10000', 'max_wow_fee_rate': '1000000', 'ltc_fee_rate': '1000', 'wow_fee_rate': '500000', 'offer_ttl_secs': 1800, 'lock_secs': 7200, 'ltc_address_sha256': r.sha(b'peer-b-ltc'), 'wow_address_sha256': r.sha(b'peer-b-wow')}
        sources = {'self_sha256': r.MAKER_SHA}
        for name, ref in (('observer', self.observer), ('helper', self.lifecycle), ('stock_plan', self.plan)):
            sources.update({name + '_path': ref['path'], name + '_sha256': ref['sha256']})
        self.original = {'schema': 2, 'sources': sources, 'case': self.case, 'action': {'operation': 'publish'}}
        old_ref = write(home / 'original-review.json', self.original)
        binding = {'schema': 1, 'case_sha256': r.sha(r.canonical({'case': self.case, 'sources': sources}))}
        binding_ref = write(case_path / 'binding.json', binding)
        body = r.m.offer_body(self.case, self.case['valid_until'] - self.case['offer_ttl_secs'])
        intent_ref = write(case_path / 'publish.intent.json', binding | {'operation': 'publish', 'path': '/json/offers/new', 'body': body, 'body_sha256': r.sha(r.canonical(body)), 'review_sha256': old_ref['sha256'], 'state': 'submission_may_occur'})
        lease_ref = write(case_path / 'author.lease', {'pid': 424200})
        self.completed = self.now - 7200
        refusal_ref = write(home / 'refusal.json', {'schema': 1, 'at': datetime.fromtimestamp(self.completed, timezone.utc).isoformat(), 'automatic_retry': False, 'exit_code': 1, 'result': {'ok': False, 'cause': 'public_synthetic_fee_refusal', 'settlement_verified': False}, 'review_sha256': old_ref['sha256']})
        peers, self.responses, self.owners = {}, {}, {}
        self.inventories = {}
        for index, name in enumerate(('peer-a', 'peer-b')):
            profile = self.stock / name
            mkdir(profile)
            local, remote = ('A' * 34, 'B' * 34) if index == 0 else ('B' * 34, 'A' * 34)
            inventory = sorted([{'addr': 'S' * 34, 'pubkey': None, 'use_type': 1, 'active_ind': 1}, {'addr': local, 'pubkey': ('02' + '1' * 64) if index == 0 else ('03' + '2' * 64), 'use_type': 3, 'active_ind': 1}, {'addr': remote, 'pubkey': ('03' + '2' * 64) if index == 0 else ('02' + '1' * 64), 'use_type': 4, 'active_ind': 1}], key=lambda v: v['addr'])
            self.inventories[name] = inventory
            db = profile / 'db.sqlite'
            connection = sqlite3.connect(db)
            connection.executescript('CREATE TABLE kv_int(key TEXT,value INTEGER);CREATE TABLE offers(id INTEGER);CREATE TABLE bids(id INTEGER);CREATE TABLE actions(active_ind INTEGER);CREATE TABLE smsgaddresses(addr TEXT,pubkey TEXT,use_type INTEGER,active_ind INTEGER);')
            connection.executemany('INSERT INTO kv_int VALUES (?,?)', [('db_version', 40), ('db_data_version', 10)])
            connection.executemany('INSERT INTO smsgaddresses VALUES (?,?,?,?)', [tuple(row.values()) for row in inventory])
            connection.commit()
            connection.close()
            db.chmod(0o600)
            engine = {'pid': 424241 + index, 'ppid': 424201 + index, 'uid': os.getuid(), 'ruid': os.getuid(), 'started_seconds': self.now - 8000, 'started_micros': 7, 'executable': '/public/python3', 'executable_sha256': 'a' * 64}
            supervisor = engine | {'pid': engine['ppid'], 'ppid': 424100, 'started_micros': 3}
            peers[name] = {'engine': engine, 'supervisor': supervisor, 'profile_node': r.node(profile.stat()), 'ltc_address_sha256': r.sha((name + '-ltc').encode()), 'wow_address_sha256': r.sha((name + '-wow').encode()), 'ltc_atoms': '0' if index == 0 else '200000', 'wow_atoms': '200000000000' if index == 0 else '0', 'identity_inventory_sha256': r.sha(r.canonical(inventory))}
            responses = {'/json': {'network': 'mainnet'} | {key: 0 for key in r.SUMMARY_FIELDS}, '/json/updatestatus': {'current_version': '0.19.0'}}
            for coin, places in (('ltc', 8), ('wow', 11)):
                atoms = int(peers[name][coin + '_atoms'])
                amount = str(atoms // 10**places) + '.' + str(atoms % 10**places).zfill(places)
                wallet = {'expected_seed': True, 'locked': False, 'deposit_address': name + '-' + coin, 'blocks': 100, 'unconfirmed': '0', 'balance': amount}
                wallet.update({'connection_type': 'electrum'} if coin == 'ltc' else {'wallet_blocks': 100})
                responses['/json/wallets/' + coin.upper()] = wallet
            self.responses[name] = responses
            self.owners[name] = SimpleNamespace(engine=engine, supervisor=supervisor, profile=profile, port=13700 + index * 1000, check=lambda: None)
        expected = peers['peer-a']['engine']
        profile = {'schema': 1, 'applicationIdentifier': r.APP_ID, 'reviewId': review_id, 'walletFingerprint': 'public-test-fingerprint', 'mandate': {'case_id': list(bytes.fromhex(case_id)), 'backend_base_url': 'https://public.invalid', 'backend_identity_digest': [1] * 32, 'direction': 'LtcForWow', 'side': 'Taker', 'peer_messaging_address': self.case['local_messaging_address'], 'valid_until': self.case['valid_until']} | {key: int(self.case[key]) for key in ('ltc_atoms', 'wow_atoms', 'offer_ttl_secs', 'lock_secs', 'max_ltc_fee_rate', 'max_wow_fee_rate')}, 'admission': {'instance_id': [4] * 32, 'evidence_digest': list(bytes.fromhex(review_id)), 'case_id': list(bytes.fromhex(case_id)), 'endpoint': '127.0.0.1:13700', 'source_commit': r.m.PIN, 'version': '0.19.0', 'network': 'mainnet', 'protocol_version': 7, 'local_messaging_address': self.case['peer_messaging_address'], 'dedicated_wallets': True, 'exclusive_case': True, 'valid_until': self.case['valid_until']}, 'exposure': {'ltc': '200000', 'wow': '200000000000'}, 'process': {'pid': expected['pid'], 'uid': expected['uid'], 'startedSeconds': expected['started_seconds'], 'startedMicros': expected['started_micros'], 'executable': expected['executable'], 'executableSha256': expected['executable_sha256']}}
        profile_ref = write(self.root / 'active-case.json', profile)
        enroll_ref = write(self.root / 'enrollment-intent.json', {'schema': 1, 'caseId': case_id, 'reviewId': review_id, 'account': case_id + '/' + review_id, 'profileSha256': profile_ref['sha256'], 'profileBytes': r.canonical(profile).decode(), 'admittedAt': self.now - 8000})
        write(self.root / 'enrollment-receipt.json', {'schema': 1, 'status': 'enrolled-not-financially-qualified', 'intentSha256': enroll_ref['sha256'], 'caseId': case_id, 'reviewId': review_id})
        write(self.root / 'enrollment.lock', b'')
        executable = write(home / 'public-native-executable', b'PUBLIC EXECUTABLE FIXTURE, NOT EXECUTABLE')
        self.review = {'schema': 1, 'self_sha256': r.sha(SOURCE.read_bytes()), 'valid_until': self.now + 3600, 'original': {'review': old_ref, 'maker_source': {'path': str(r.MAKER_PATH), 'sha256': r.MAKER_SHA}, 'binding_sha256': binding_ref['sha256'], 'intent_sha256': intent_ref['sha256'], 'lease_sha256': lease_ref['sha256'], 'directory_node': r.node(case_path.stat()), 'refusal': refusal_ref}, 'native': {'root_node': r.node(self.root.stat()), 'files': {name: r.sha((self.root / name).read_bytes()) for name in r.NATIVE_FILES}, 'exposure': profile['exposure'], 'author_executables': [executable], 'production_app_exclusion': None}, 'peers': peers, 'evidence': {'funding': write(home / 'funding.public', b'PUBLIC FUNDING EVIDENCE FIXTURE'), 'budget': write(home / 'budget.public', b'PUBLIC IMMUTABLE BUDGET SCOPE FIXTURE')}, 'operator': {'native_launches_stopped': True, 'exclusive_control': True}}
        self.review_path = home / 'retirement-review.json'
        self.save()
        self.calls = []

    def save(self):
        write(self.review_path, self.review)
        self.digest = r.sha(self.review_path.read_bytes())

    def requests(self):
        def request(name):
            def get(method, path, body=None):
                self.calls.append((name, method, path, body))
                if method != 'GET' or body is not None:
                    raise AssertionError('mutating HTTP forbidden')
                return copy.deepcopy(self.responses[name][path])
            return r.read_only_request(get)
        return {name: request(name) for name in self.responses}


class RetirementTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='smirk-retirement-public-')
        self.home = Path(self.temp.name).resolve()
        self.f = Fixture(self.home)
        self.boundary_guard = r.installation_boundary
        def synthetic_boundary(info, expected):
            projected = SimpleNamespace(st_dev=info.st_dev, st_ino=info.st_ino, st_mode=stat.S_IFDIR | 0o775, st_uid=0, st_gid=80)
            return self.boundary_guard(projected, expected)
        self.patches = [patch.object(r, 'installation_boundary', side_effect=synthetic_boundary), patch.object(r, 'OBSERVER_SHA', self.f.observer['sha256']), patch.object(r, 'LIFECYCLE_SHA', self.f.lifecycle['sha256']), patch.object(r.pwd, 'getpwuid', return_value=SimpleNamespace(pw_dir=str(self.home))), patch.object(r, 'native_process_paths', return_value=[]), patch.object(r, 'require_writer_absent'), patch.object(r.resource, 'getrlimit', return_value=(0, 0))]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.temp.cleanup()

    def check(self):
        return r.check_evidence(self.f.review, self.home, self.f.now)

    def open(self):
        return r.Retirement(self.f.review, self.f.original, self.f.digest, self.home)

    def execute(self):
        with patch.object(r, 'require_operational_platform'), patch.object(r, 'prepare_peers', return_value=(self.f.owners, self.f.requests())):
            return r.execute(self.f.review, self.f.digest, self.home)

    def prebid(self):
        f = self.f
        f.review['schema'] = 2
        old = f.review['original']
        del old['lease_sha256'], old['refusal']
        stock = Path(f.case['directory'])
        (stock / 'author.lease').unlink()
        offer = {'offer_id': 'ab' * 28, 'created_at': f.now - 7200, 'expire_at': f.now - 5400}
        old['offer'] = offer
        old['peer_offer_views'] = {name: {key: offer[key] for key in ('created_at', 'expire_at')} | {'amount_negotiable': 0} for name in ('peer-a', 'peer-b')}
        binding = r.m.decode((stock / 'binding.json').read_bytes())
        old['receipt_sha256'] = write(stock / 'publish.receipt.json', binding | {'operation': 'publish', 'offer_id': offer['offer_id'], 'state': 'unverified_stock_acknowledgement'})['sha256']
        evidence = {key: write(f.home / (key + '.public'), b'PUBLIC SYNTHETIC EVIDENCE') for key in ('operator_source', 'engine_source', 'wire_source', 'launch_intent', 'exit', 'stdout', 'stderr')}
        old['prebid_refusal'] = write(f.home / 'prebid-refusal.json', {'schema': 1, 'case_id': f.case['case_id'], 'review_id': f.case['review_id'], 'offer_id': offer['offer_id'], 'operator_pid': 424299, 'before_command_intent_reviewed': True, 'evidence': evidence})
        journal = f.root / ('case-' + f.case['case_id'])
        mkdir(journal)
        # Arbitrary opaque bytes, deliberately not an authenticated checkpoint.
        write(journal / 'checkpoint', b'opaque ciphertext, meaning deliberately unknown')
        write(journal / 'lock', b'')
        f.review['native']['opaque_journal'] = {'directory_node': r.node(journal.stat()), 'files': {name: r.sha((journal / name).read_bytes()) for name in ('checkpoint', 'lock')}}
        for name in ('peer-a', 'peer-b'):
            connection = sqlite3.connect(f.stock / name / 'db.sqlite')
            connection.execute('DROP TABLE offers')
            fields = ('offer_id BLOB,active_ind INTEGER,protocol_version INTEGER,coin_from INTEGER,coin_to INTEGER,amount_from INTEGER,amount_to INTEGER,min_bid_amount INTEGER,time_valid INTEGER,lock_type INTEGER,lock_value INTEGER,swap_type INTEGER,addr_from TEXT,addr_to TEXT,created_at INTEGER,expire_at INTEGER,amount_negotiable INTEGER,rate_negotiable INTEGER,was_sent INTEGER,bid_reversed INTEGER,auto_accept_type INTEGER,message_nets TEXT')
            connection.execute('CREATE TABLE offers(' + fields + ')')
            values = (bytes.fromhex(offer['offer_id']), 1, 7, 3, 9, 110000, 100000000000, 110000, 1800, 2, 7200, 5, f.case['local_messaging_address'], f.case['peer_messaging_address'], offer['created_at'], offer['expire_at'], 0, 0, int(name == 'peer-b'), 0, 0 if name == 'peer-b' else None, 'nostr')
            connection.execute('INSERT INTO offers VALUES (' + ','.join('?' for _ in values) + ')', values)
            for table in ('transactions', 'prefunded_transactions', 'xmr_swaps'):
                connection.execute('CREATE TABLE ' + table + '(id INTEGER)')
            connection.execute('CREATE TABLE xmr_offers(offer_id BLOB,a_fee_rate INTEGER,b_fee_rate INTEGER,lock_time_1 INTEGER,lock_time_2 INTEGER)')
            seq = ((7200 + 511) // 512) | (1 << 22)
            connection.execute('INSERT INTO xmr_offers VALUES(?,?,?,?,?)', (values[0], 1000, 500000, seq, seq))
            connection.execute('CREATE TABLE sentoffers(offer_id BLOB)')
            if name == 'peer-b':
                connection.execute('INSERT INTO sentoffers VALUES(?)', (values[0],))
                f.responses[name]['/json']['num_sent_offers'] = 1
            connection.commit()
            connection.close()
        f.save()
        return journal

    def test_prebid_lane_archives_opaque_bytes_without_claiming_empty(self):
        journal = self.prebid()
        before = {name: (journal / name).read_bytes() for name in ('checkpoint', 'lock')}
        r.validate(self.f.review, now=self.f.now)
        self.check()
        result = self.execute()
        self.assertFalse(result['financial_authority'])
        _, _, archive = r.slots(self.home, self.f.case)
        for name, data in before.items():
            self.assertEqual((archive / journal.name / name).read_bytes(), data)
        self.assertTrue(r.recognize(self.f.review, self.f.digest, self.home, self.f.now)['retired'])

    def test_prebid_offline_check_never_reads_database_or_auth(self):
        self.prebid()
        with patch.object(r, 'database_snapshot', side_effect=AssertionError('database')), patch.object(r, 'prepare_peers', side_effect=AssertionError('auth')):
            self.assertFalse(r.run(['--review', str(self.f.review_path)])['http_requested'])

    def test_prebid_expiry_margin_strict_and_receipt_bound(self):
        self.prebid()
        expiry = self.f.review['original']['offer']['expire_at']
        with self.assertRaises(r.Refusal):
            r.predecessor_check(self.f.review, self.home, expiry + 600)
        r.predecessor_check(self.f.review, self.home, expiry + 601)
        self.f.review['original']['offer']['offer_id'] = 'cd' * 28
        with self.assertRaises(r.Refusal):
            self.check()

    def test_prebid_unknown_or_modified_journal_refuses(self):
        journal = self.prebid()
        checkpoint = (journal / 'checkpoint').read_bytes()
        write(journal / 'checkpoint', checkpoint + b'changed')
        with self.assertRaises(r.Refusal):
            self.check()
        write(journal / 'checkpoint', checkpoint)
        write(journal / 'pending', b'unknown command')
        with self.assertRaises(r.Refusal):
            self.check()

    def test_prebid_history_checks_every_peer_and_inactive_work(self):
        self.prebid()
        for name in ('peer-a', 'peer-b'):
            profile = self.f.stock / name
            retained = {'case': self.f.case, 'offer': self.f.review['original']['offer'], 'peer_offer_views': self.f.review['original']['peer_offer_views']}
            for table in ('bids', 'actions', 'transactions', 'prefunded_transactions', 'xmr_swaps'):
                connection = sqlite3.connect(profile / 'db.sqlite')
                connection.execute('INSERT INTO ' + table + ' VALUES(0)')
                connection.commit()
                with self.subTest(peer=name, table=table), self.assertRaises(r.Refusal):
                    r.database_snapshot(profile, self.f.review['peers'][name]['profile_node'], retained, name)
                connection.execute('DELETE FROM ' + table)
                connection.commit()
                connection.close()

    def test_prebid_unknown_terms_identity_fee_or_offer_refuses(self):
        self.prebid()
        profile = self.f.stock / 'peer-a'
        retained = {'case': self.f.case, 'offer': self.f.review['original']['offer'], 'peer_offer_views': self.f.review['original']['peer_offer_views']}
        for field, value in (('coin_from', 2), ('addr_from', 'C' * 34), ('amount_to', 1), ('auto_accept_type', 1), ('was_sent', 1), ('expire_at', self.f.now + 1), ('offer_id', bytes.fromhex('cd' * 28))):
            connection = sqlite3.connect(profile / 'db.sqlite')
            before = connection.execute('SELECT ' + field + ' FROM offers').fetchone()[0]
            connection.execute('UPDATE offers SET ' + field + '=?', (value,))
            connection.commit()
            with self.subTest(field=field), self.assertRaises(r.Refusal):
                r.database_snapshot(profile, self.f.review['peers']['peer-a']['profile_node'], retained, 'peer-a')
            connection.execute('UPDATE offers SET ' + field + '=?', (before,))
            connection.commit()
            connection.close()

    def test_prebid_active_network_offer_is_never_baseline(self):
        self.prebid()
        self.f.responses['peer-a']['/json']['num_network_offers'] = 1
        with self.assertRaises(r.Refusal):
            r.reconcile(self.f.review, self.f.original, self.f.owners, self.f.requests())

    def test_peer_specific_retained_times_and_full_minimum_negotiable_flag(self):
        self.prebid()
        views = self.f.review['original']['peer_offer_views']
        for name in ('peer-a', 'peer-b'):
            views[name]['amount_negotiable'] = 1
            if name == 'peer-b':
                views[name]['created_at'] -= 1
                views[name]['expire_at'] -= 1
            connection = sqlite3.connect(self.f.stock / name / 'db.sqlite')
            connection.execute('UPDATE offers SET created_at=?,expire_at=?,amount_negotiable=?', tuple(views[name][key] for key in ('created_at', 'expire_at', 'amount_negotiable')))
            connection.commit()
            connection.close()
        self.f.save()
        r.validate(self.f.review, now=self.f.now)
        self.check()
        r.reconcile(self.f.review, self.f.original, self.f.owners, self.f.requests())
        retained = {'case': self.f.case, 'offer': self.f.review['original']['offer'], 'peer_offer_views': views}
        profile = self.f.stock / 'peer-b'
        connection = sqlite3.connect(profile / 'db.sqlite')
        connection.execute('UPDATE offers SET amount_negotiable=0')
        connection.commit()
        with self.assertRaises(r.Refusal):
            r.database_snapshot(profile, self.f.review['peers']['peer-b']['profile_node'], retained, 'peer-b')
        connection.execute('UPDATE offers SET amount_negotiable=1,min_bid_amount=1')
        connection.commit()
        with self.assertRaises(r.Refusal):
            r.database_snapshot(profile, self.f.review['peers']['peer-b']['profile_node'], retained, 'peer-b')
        connection.close()

    def test_peer_views_are_explicit_typed_and_both_expiry_margins_apply(self):
        self.prebid()
        original = self.f.review['original']
        for value in (None, True, 2):
            changed = copy.deepcopy(self.f.review)
            changed['original']['peer_offer_views']['peer-a']['amount_negotiable'] = value
            with self.assertRaises(r.Refusal):
                r.validate(changed, now=self.f.now)
        later = original['peer_offer_views']['peer-b']
        later['created_at'] += 1
        later['expire_at'] += 1
        r.validate(self.f.review, now=self.f.now)
        with self.assertRaises(r.Refusal):
            r.predecessor_check(self.f.review, self.home, original['offer']['expire_at'] + 601)
        r.predecessor_check(self.f.review, self.home, later['expire_at'] + 601)
        later['created_at'] += 601
        with self.assertRaises(r.Refusal):
            r.validate(self.f.review, now=self.f.now)

    def baseline(self):
        self.prebid()
        self.execute()
        _, slot, _ = r.slots(self.home, self.f.case)
        refs = {'source': {'path': str(SOURCE), 'sha256': r.sha(SOURCE.read_bytes())}, 'review': {'path': str(self.f.review_path), 'sha256': self.f.digest}, 'intent': {'path': str(slot / 'intent.json'), 'sha256': r.sha((slot / 'intent.json').read_bytes())}, 'completion': {'path': str(slot / 'completion.json'), 'sha256': r.sha((slot / 'completion.json').read_bytes())}}
        case = copy.deepcopy(self.f.case)
        case.update(case_id='4' * 64, review_id='5' * 64, valid_until=self.f.now + 3600, directory=str(self.f.app / ('Smirk-stock-maker-' + '4' * 64)), retired_offer=refs)
        return refs, case

    def test_retained_baseline_requires_exact_completion_and_preserves_new_root(self):
        refs, case = self.baseline()
        mkdir(self.f.root)
        write(self.f.root / 'new-case.public', b'NEW ROOT IS NOT RETIREMENT INPUT')
        r.retained_offer_baseline(refs, case, self.home, self.f.now)
        self.assertEqual((self.f.root / 'new-case.public').read_bytes(), b'NEW ROOT IS NOT RETIREMENT INPUT')
        completion = Path(refs['completion']['path'])
        completion.unlink()
        with self.assertRaises((r.Refusal, OSError)):
            r.retained_offer_baseline(refs, case, self.home, self.f.now)

    def test_retained_baseline_cannot_reuse_identity_or_change_scope(self):
        refs, case = self.baseline()
        for key, value in (('case_id', self.f.case['case_id']), ('review_id', self.f.case['review_id']), ('engine_pid', 99), ('ltc_atoms', '1'), ('wow_fee_rate', '1'), ('peer_messaging_address', 'C' * 34)):
            changed = case | {key: value}
            with self.subTest(key=key), self.assertRaises(r.Refusal):
                r.retained_offer_baseline(refs, changed, self.home, self.f.now)

    def test_schema3_maker_baseline_requires_completed_archive_before_auth(self):
        refs, case = self.baseline()
        value = copy.deepcopy(self.f.original)
        value.update(schema=3, case=case)
        r.m.validate(value, now=self.f.now, home=self.home)
        # Use the loaded same source module so test dependency overrides remain
        # confined to this disposable fixture, never operational dependencies.
        with patch.object(r.m, 'load_module', return_value=r):
            self.assertIsNotNone(r.m.retained_offer_support(case))
            refs['completion']['sha256'] = '0' * 64
            with self.assertRaises(r.m.Refusal):
                r.m.retained_offer_support(case)
        value['schema'] = 2
        with self.assertRaises(r.m.Refusal):
            r.m.validate(value, now=self.f.now, home=self.home)

    def test_retained_accept_allows_only_named_new_bid_and_no_other_history(self):
        self.prebid()
        profile = self.f.stock / 'peer-b'
        retained = {'case': self.f.case, 'offer': self.f.review['original']['offer'], 'peer_offer_views': self.f.review['original']['peer_offer_views']}
        current = {'offer_id': 'cd' * 28, 'bid_id': 'ef' * 28}
        connection = sqlite3.connect(profile / 'db.sqlite')
        row = list(connection.execute('SELECT * FROM offers').fetchone())
        row[0] = bytes.fromhex(current['offer_id'])
        connection.execute('INSERT INTO offers VALUES (' + ','.join('?' for _ in row) + ')', row)
        connection.execute('INSERT INTO xmr_offers SELECT ?,a_fee_rate,b_fee_rate,lock_time_1,lock_time_2 FROM xmr_offers', (row[0],))
        connection.execute('INSERT INTO sentoffers VALUES (?)', (row[0],))
        connection.execute('DROP TABLE bids')
        connection.execute('CREATE TABLE bids(bid_id BLOB,offer_id BLOB)')
        connection.execute('INSERT INTO bids VALUES (?,?)', (bytes.fromhex(current['bid_id']), row[0]))
        connection.execute('DROP TABLE xmr_swaps')
        connection.execute('CREATE TABLE xmr_swaps(bid_id BLOB)')
        connection.execute('INSERT INTO xmr_swaps VALUES (?)', (bytes.fromhex(current['bid_id']),))
        connection.commit()
        peer = self.f.review['peers']['peer-b']
        r.database_snapshot(profile, peer['profile_node'], retained, 'peer-b', current)
        with self.assertRaises(r.Refusal):
            r.database_snapshot(profile, peer['profile_node'], retained, 'peer-b')
        connection.execute('UPDATE bids SET bid_id=?', (bytes.fromhex('ab' * 28),))
        connection.commit()
        with self.assertRaises(r.Refusal):
            r.database_snapshot(profile, peer['profile_node'], retained, 'peer-b', current)
        connection.close()

    def test_prebid_journal_lock_must_be_unowned(self):
        journal = self.prebid()
        with (journal / 'lock').open('rb') as handle:
            r.fcntl.flock(handle, r.fcntl.LOCK_EX | r.fcntl.LOCK_NB)
            with self.assertRaises(r.Refusal):
                self.open()

    def test_default_check_is_offline_and_does_not_create_any_slot(self):
        before = set(self.f.root.parent.iterdir())
        with patch.object(r, 'prepare_peers', side_effect=AssertionError('runtime')), patch.object(r, 'Retirement', side_effect=AssertionError('journal')), patch.object(r, 'database_snapshot', side_effect=AssertionError('live database')), patch.object(r.m.http.client, 'HTTPConnection', side_effect=AssertionError('network')):
            result = r.run(['--review', str(self.f.review_path)])
        self.assertTrue(result['ok'])
        self.assertFalse(result['http_requested'])
        self.assertFalse(result['private_auth_read'])
        self.assertFalse(result['runtime_facts_checked'])
        self.assertEqual(before, set(self.f.root.parent.iterdir()))

    def test_expired_original_financial_mandate_is_historical_only(self):
        self.assertLess(self.f.case['valid_until'], self.f.now)
        original, _, earliest, _, _ = self.check()
        self.assertEqual(original['case']['valid_until'], self.f.case['valid_until'])
        self.assertLess(earliest, self.f.now)
        changed = copy.deepcopy(self.f.review)
        changed['valid_until'] = self.f.now
        with self.assertRaises(r.Refusal):
            r.validate(changed, now=self.f.now)
        r.validate(changed, now=self.f.now, fresh=False)

    def test_expiry_margin_is_completion_plus_full_original_ttl(self):
        threshold = self.f.completed + self.f.case['offer_ttl_secs'] + 600
        with self.assertRaises(r.Refusal):
            r.predecessor_check(self.f.review, self.home, threshold)
        r.predecessor_check(self.f.review, self.home, threshold + 1)

    def test_exact_review_required_before_execution_or_recognition(self):
        for mode in ('--execute', '--recognize'):
            with self.subTest(mode=mode), patch.object(r, 'execute', side_effect=AssertionError('effect')), patch.object(r, 'recognize', side_effect=AssertionError('recognition')), self.assertRaises(r.Refusal):
                r.run(['--review', str(self.f.review_path), mode, '--expect-review', '0' * 64])

    def test_unknown_fields_or_inferred_quiescence_refuse(self):
        for mutate in (lambda v: v.update(extra=True), lambda v: v['operator'].update(exclusive_control=1), lambda v: v['peers']['peer-a'].update(ltc_atoms='1'), lambda v: v['native']['root_node'].update(inode='01'), lambda v: v['peers']['peer-b']['engine'].update(started_micros=True)):
            changed = copy.deepcopy(self.f.review)
            mutate(changed)
            with self.assertRaises(r.Refusal):
                r.validate(changed, now=self.f.now)

    def test_original_scope_and_native_profile_are_independent_exact_bindings(self):
        targets = [self.f.root / 'active-case.json', Path(self.f.case['directory']) / 'publish.intent.json', Path(self.f.review['evidence']['funding']['path']), Path(self.f.review['original']['refusal']['path'])]
        for target in targets:
            original = target.read_bytes()
            write(target, original + b' ')
            with self.subTest(target=target.name), self.assertRaises(r.Refusal):
                self.check()
            write(target, original)

    def test_native_command_directory_or_unfinished_enrollment_refuses(self):
        for name in ('case-' + self.f.case['case_id'], 'case-foreign', 'enrollment-profile.pending'):
            path = self.f.root / name
            mkdir(path)
            with self.subTest(name=name), self.assertRaises(r.Refusal):
                self.check()
            path.rmdir()

    def test_native_author_census_rejects_exact_and_known_executable_names(self):
        for path in (self.f.review['native']['author_executables'][0]['path'], '/other/smirk-local-swap-enroll', '/other/smirk-desktop'):
            with self.subTest(path=path), self.assertRaises(r.Refusal):
                r.require_native_absent(self.f.review, [path])
        r.require_native_absent(self.f.review, ['/public/unrelated'])

    def test_get_wrapper_cannot_admit_a_stock_write_or_extra_endpoint(self):
        seen = []
        get = r.read_only_request(lambda *args: seen.append(args))
        for args in (('POST', '/json/offers/new', {}), ('GET', '/json/bids/private'), ('GET', '/json', {})):
            with self.assertRaises(r.Refusal):
                get(*args)
        self.assertFalse(seen)
        get('GET', '/json')
        self.assertEqual(seen, [('GET', '/json')])

    def test_full_database_history_rejects_inactive_and_old_rows(self):
        profile = self.f.stock / 'peer-a'
        peer = self.f.review['peers']['peer-a']
        self.assertEqual(r.database_snapshot(profile, peer['profile_node']), self.f.inventories['peer-a'])
        for table, value in (('offers', 1), ('bids', 1), ('actions', 0), ('actions', None)):
            connection = sqlite3.connect(profile / 'db.sqlite')
            connection.execute('INSERT INTO ' + table + ' VALUES (?)', (value,))
            connection.commit()
            with self.subTest(table=table, value=value), self.assertRaises(r.Refusal):
                r.database_snapshot(profile, peer['profile_node'])
            connection.execute('DELETE FROM ' + table)
            connection.commit()
            connection.close()

    def test_database_unknown_schema_or_replaced_identity_refuses(self):
        profile = self.f.stock / 'peer-a'
        peer = self.f.review['peers']['peer-a']
        connection = sqlite3.connect(profile / 'db.sqlite')
        connection.execute("UPDATE kv_int SET value=41 WHERE key='db_version'")
        connection.commit()
        connection.close()
        with self.assertRaises(r.Refusal):
            r.database_snapshot(profile, peer['profile_node'])
        with self.assertRaises(r.Refusal):
            r.database_snapshot(profile, peer['profile_node'] | {'inode': '1'})

    def test_both_peer_lifetimes_wallets_identities_and_summary_are_required(self):
        r.reconcile(self.f.review, self.f.original, self.f.owners, self.f.requests())
        for name in ('peer-a', 'peer-b'):
            for field, value in (('num_swapping', 1), ('num_watched_outputs', None), ('num_recv_bids', True)):
                summary = self.f.responses[name]['/json']
                previous = summary[field]
                summary[field] = value
                with self.subTest(peer=name, field=field), self.assertRaises(r.Refusal):
                    r.reconcile(self.f.review, self.f.original, self.f.owners, self.f.requests())
                summary[field] = previous
            wallet = self.f.responses[name]['/json/wallets/LTC']
            wallet['balance'] = '0.123'
            with self.assertRaises(r.Refusal):
                r.reconcile(self.f.review, self.f.original, self.f.owners, self.f.requests())
            wallet['balance'] = '0' if name == 'peer-a' else '0.002'
            expected = self.f.owners[name].engine
            self.f.owners[name].engine = expected | {'started_micros': expected['started_micros'] + 1}
            with self.assertRaises(r.Refusal):
                r.reconcile(self.f.review, self.f.original, self.f.owners, self.f.requests())
            self.f.owners[name].engine = expected
        self.assertTrue(all(call[1] == 'GET' and call[3] is None for call in self.f.calls))

    def test_success_preserves_every_original_inode_and_byte(self):
        original = {p.name: (r.node(p.stat()), p.read_bytes()) for p in self.f.root.iterdir()}
        other = {p: p.read_bytes() for p in Path(self.f.case['directory']).iterdir()}
        budget = Path(self.f.review['evidence']['budget']['path']).read_bytes()
        result = self.execute()
        root, slot, archive = r.slots(self.home, self.f.case)
        self.assertTrue(result['retired'])
        self.assertFalse(result['financial_authority'])
        self.assertFalse(root.exists())
        self.assertEqual(r.node(archive.stat()), self.f.review['native']['root_node'])
        self.assertEqual(original, {p.name: (r.node(p.stat()), p.read_bytes()) for p in archive.iterdir()})
        self.assertEqual(other, {p: p.read_bytes() for p in other})
        self.assertEqual(budget, Path(self.f.review['evidence']['budget']['path']).read_bytes())
        self.assertTrue((slot / 'intent.json').exists())
        self.assertTrue((slot / 'completion.json').exists())
        recognized = r.recognize(self.f.review, self.f.digest, self.home, self.f.now + 86400)
        self.assertTrue(recognized['recovery_only'])
        self.assertFalse(recognized['durable_state_changed'])

    def test_duplicate_or_changed_retirement_review_never_reauthors(self):
        self.execute()
        with self.assertRaises((r.Refusal, FileNotFoundError)):
            self.execute()
        changed = copy.deepcopy(self.f.review)
        changed['valid_until'] += 1
        with self.assertRaises(r.Refusal):
            r.recognize(changed, r.sha(r.canonical(changed)), self.home, self.f.now)

    def test_missing_original_root_is_not_a_success_without_exact_retained_intent(self):
        handle = self.open()
        try:
            handle.begin()
            handle.move()
        finally:
            handle.close()
        recognized = r.recognize(self.f.review, self.f.digest, self.home, self.f.now)
        self.assertTrue(recognized['retired'])
        self.assertFalse(recognized['completion_recorded'])
        _, slot, _ = r.slots(self.home, self.f.case)
        intent = r.m.decode((slot / 'intent.json').read_bytes())
        intent['case_id'] = '4' * 64
        write(slot / 'intent.json', intent)
        with self.assertRaises(r.Refusal):
            r.recognize(self.f.review, self.f.digest, self.home, self.f.now)

    def test_preexisting_empty_archive_is_never_replaced(self):
        root, _, archive = r.slots(self.home, self.f.case)
        mkdir(archive)
        identity = r.node(archive.stat())
        with self.assertRaises(r.Refusal):
            self.open()
        fd = os.open(root.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            with self.assertRaises(FileExistsError):
                r.rename_exclusive(fd, root.name, archive.name)
        finally:
            os.close(fd)
        self.assertEqual(identity, r.node(archive.stat()))
        self.assertTrue(root.exists())

    def test_uncertain_rename_never_removes_intent_or_retries(self):
        handle = self.open()
        real_rename = r.rename_exclusive
        def uncertain(*args):
            real_rename(*args)
            raise OSError(errno.EIO, 'public synthetic uncertainty')
        try:
            handle.begin()
            with patch.object(r, 'rename_exclusive', side_effect=uncertain), self.assertRaises(OSError):
                handle.move()
        finally:
            handle.close()
        root, slot, archive = r.slots(self.home, self.f.case)
        self.assertFalse(root.exists())
        self.assertTrue(archive.exists())
        self.assertTrue((slot / 'intent.json').exists())
        self.assertFalse((slot / 'completion.json').exists())
        self.assertTrue(r.recognize(self.f.review, self.f.digest, self.home, self.f.now)['retired'])
        with self.assertRaises((r.Refusal, FileNotFoundError)):
            self.open()

    def test_failed_intent_sync_leaves_blocking_slot_and_no_rename(self):
        handle = self.open()
        try:
            with patch.object(r.os, 'fsync', side_effect=OSError(errno.EIO, 'synthetic')), self.assertRaises(OSError):
                handle.begin()
        finally:
            handle.close()
        root, slot, archive = r.slots(self.home, self.f.case)
        self.assertTrue(root.exists())
        self.assertTrue(slot.exists())
        self.assertFalse(archive.exists())
        with self.assertRaises(r.Refusal):
            self.open()

    def test_intent_and_parent_are_synced_before_rename(self):
        handle = self.open()
        synced = []
        real_sync, real_rename = r.os.fsync, r.rename_exclusive
        def sync(fd):
            synced.append(r.node(os.fstat(fd)))
            return real_sync(fd)
        def rename(*args):
            intent = r.node((handle.slot / 'intent.json').stat())
            self.assertIn(intent, synced)
            self.assertIn(r.node(handle.slot.stat()), synced)
            self.assertIn(r.node(handle.root.parent.stat()), synced)
            return real_rename(*args)
        try:
            with patch.object(r.os, 'fsync', side_effect=sync), patch.object(r, 'rename_exclusive', side_effect=rename):
                handle.begin()
                handle.move()
        finally:
            handle.close()

    def test_new_command_between_intent_and_rename_is_retained_refusal(self):
        handle = self.open()
        try:
            handle.begin()
            mkdir(handle.root / ('case-' + self.f.case['case_id']))
            with self.assertRaises(r.Refusal):
                handle.move()
        finally:
            handle.close()
        self.assertTrue(handle.root.exists())
        self.assertTrue((handle.slot / 'intent.json').exists())
        self.assertFalse(handle.archive.exists())

    def test_native_command_appearing_during_rename_is_never_success(self):
        handle = self.open()
        real_rename = r.rename_exclusive
        def changed(*args):
            real_rename(*args)
            mkdir(handle.archive / ('case-' + self.f.case['case_id']))
        try:
            handle.begin()
            with patch.object(r, 'rename_exclusive', side_effect=changed), self.assertRaises(r.Refusal):
                handle.move()
        finally:
            handle.close()
        self.assertTrue((handle.slot / 'intent.json').exists())
        self.assertFalse((handle.slot / 'completion.json').exists())
        with self.assertRaises(r.Refusal):
            r.recognize(self.f.review, self.f.digest, self.home, self.f.now)

    def test_root_recreation_after_rename_refuses_completion(self):
        handle = self.open()
        try:
            handle.begin()
            handle.move()
            mkdir(handle.root)
            with self.assertRaises(r.Refusal):
                handle.finish()
        finally:
            handle.close()
        self.assertFalse((handle.slot / 'completion.json').exists())

    def test_retirement_slot_is_checked_again_at_write_boundary(self):
        handle = self.open()
        try:
            handle.begin()
            handle.slot.rename(handle.slot.with_name('synthetic-replaced-slot'))
            mkdir(handle.slot)
            with self.assertRaises(r.Refusal):
                handle.write('completion.json', {})
        finally:
            handle.close()
        self.assertFalse((handle.slot / 'completion.json').exists())

    def test_prepared_runtime_is_get_only_and_never_changes_financial_terms(self):
        seen = []
        checked = []
        def prepare(scope, guard):
            seen.append(copy.deepcopy(scope))
            guard.check()
            return self.f.owners[scope['case']['peer']], lambda *args: args, lambda *_: (_ for _ in ()).throw(AssertionError('author readiness called')), None
        before = copy.deepcopy(self.f.original)
        with patch.object(r.m, 'prepare_runtime', side_effect=prepare), patch.object(r.m, 'Journal', side_effect=AssertionError('authoring journal')):
            _, requests = r.prepare_peers(self.f.review, self.f.original, lambda: checked.append(True))
        self.assertEqual(self.f.original, before)
        self.assertEqual({value['case']['peer'] for value in seen}, {'peer-a', 'peer-b'})
        self.assertTrue(checked)
        self.assertTrue(all(value['case']['valid_until'] == self.f.review['valid_until'] for value in seen))
        for request in requests.values():
            with self.assertRaises(r.Refusal):
                request('POST', '/json/offers/new', {})

    def test_live_enrollment_lock_blocks_without_creating_retirement_state(self):
        fd = os.open(self.f.root / 'enrollment.lock', os.O_RDONLY)
        try:
            r.fcntl.flock(fd, r.fcntl.LOCK_EX | r.fcntl.LOCK_NB)
            with self.assertRaises(r.Refusal):
                self.open()
        finally:
            os.close(fd)
        _, slot, archive = r.slots(self.home, self.f.case)
        self.assertFalse(slot.exists())
        self.assertFalse(archive.exists())

    def test_symlink_or_hardlinked_enrollment_file_refuses(self):
        target = self.f.root / 'enrollment.lock'
        backup = self.home / 'public-lock-backup'
        target.rename(backup)
        target.symlink_to(backup)
        with self.assertRaises(r.Refusal):
            self.check()
        target.unlink()
        os.link(backup, target)
        with self.assertRaises(r.Refusal):
            self.check()

    def test_new_peer_work_after_intent_freezes_without_rename(self):
        calls = []
        real = r.reconcile
        def reconcile(*args):
            calls.append(True)
            if len(calls) > 1:
                self.f.responses['peer-b']['/json']['num_recv_bids'] = 1
            return real(*args)
        with patch.object(r, 'reconcile', side_effect=reconcile), self.assertRaises(r.Refusal):
            self.execute()
        root, slot, archive = r.slots(self.home, self.f.case)
        self.assertTrue(root.exists())
        self.assertTrue((slot / 'intent.json').exists())
        self.assertFalse(archive.exists())

    def test_post_rename_author_observation_keeps_intent_without_completion(self):
        observations = iter(([], [], [], ['/other/smirk-local-swap-enroll']))
        with patch.object(r, 'native_process_paths', side_effect=lambda: next(observations)), self.assertRaises(r.Refusal):
            self.execute()
        root, slot, archive = r.slots(self.home, self.f.case)
        self.assertFalse(root.exists())
        self.assertTrue(archive.exists())
        self.assertTrue((slot / 'intent.json').exists())
        self.assertFalse((slot / 'completion.json').exists())

    def test_same_content_lock_inode_replacement_refuses(self):
        handle = self.open()
        try:
            handle.begin()
            lock = self.f.root / 'enrollment.lock'
            lock.rename(self.home / 'retained-original-lock')
            write(lock, b'')
            with self.assertRaises(r.Refusal):
                handle.move()
        finally:
            handle.close()
        self.assertTrue(handle.root.exists())
        self.assertFalse(handle.archive.exists())

    def test_slow_intent_durability_cannot_extend_retirement_deadline(self):
        deadline = r.m.Deadline(self.f.review['valid_until'])
        begin = r.Retirement.begin
        def slow_begin(handle):
            begin(handle)
            deadline.end = time.monotonic() - 1
        with patch.object(r.m, 'Deadline', return_value=deadline), patch.object(r.Retirement, 'begin', slow_begin), self.assertRaises(r.Refusal):
            self.execute()
        root, slot, archive = r.slots(self.home, self.f.case)
        self.assertTrue(root.exists())
        self.assertTrue((slot / 'intent.json').exists())
        self.assertFalse(archive.exists())

    def test_first_peer_owner_refusal_keeps_cause_before_http_or_rename(self):
        class FirstPeerRefusal(Exception):
            pass
        class SecondPeerRefusal(Exception):
            pass
        code = 'connected_engine_ownership_not_confirmed'
        def deny():
            raise FirstPeerRefusal(code)
        self.f.owners['peer-a'].check = deny
        def prepare(scope, guard):
            name = scope['case']['peer']
            r.m.REVIEWED_REFUSAL_TYPES = (FirstPeerRefusal if name == 'peer-a' else SecondPeerRefusal,)
            return self.f.owners[name], self.f.requests()[name], None, None
        with patch.object(r, 'require_operational_platform'), patch.object(r.m, 'REVIEWED_REFUSAL_TYPES', ()), patch.object(r.m, 'prepare_runtime', side_effect=prepare):
            with self.assertRaises(FirstPeerRefusal) as caught:
                r.execute(self.f.review, self.f.digest, self.home)
            self.assertEqual(r.m.cause(caught.exception), code)
        root, slot, archive = r.slots(self.home, self.f.case)
        self.assertTrue(root.exists())
        self.assertFalse(slot.exists())
        self.assertFalse(archive.exists())
        self.assertFalse(self.f.calls)

    def production_fixture(self):
        bundle = self.home / 'Applications/Smirk Wallet.app'
        mkdir(bundle / 'Contents/MacOS')
        executable = write(bundle / 'Contents/MacOS/smirk-desktop', b'PUBLIC SYNTHETIC PRODUCTION EXECUTABLE')
        plist = write(bundle / 'Contents/Info.plist', r.plistlib.dumps({'CFBundleIdentifier': r.PRODUCTION_APP_ID, 'CFBundleExecutable': 'smirk-desktop', 'CFBundleShortVersionString': '0.3.1', 'CFBundleVersion': '0.3.1'}))
        source_commit, tree, archive_sha = 'a' * 40, 'b' * 40, 'c' * 64
        provenance = write(self.home / 'release-provenance.json', {'schema': 'smirk-release-artifacts-v2', 'version': '0.3.1', 'platform': 'macos', 'source_commit': source_commit, 'source_tree': tree, 'artifacts': [{'name': 'Smirk Wallet.app.tar.gz', 'sha256': archive_sha}]})
        source_files = {}
        for name in ('Cargo.toml', 'src/browser_plugin.rs', 'src/main.rs', 'tauri.conf.json'):
            source_files['packages/desktop/src-tauri/' + name] = write(self.home / ('retained-' + name.replace('/', '-')), b'PUBLIC REVIEWED SOURCE FIXTURE')
        observation = write(self.home / 'source-observation.json', {'schema': 1, 'application_identifier': r.PRODUCTION_APP_ID, 'source_commit': source_commit, 'source_tree': tree, 'version': '0.3.1', 'executable': executable, 'info_plist': plist, 'release_provenance': provenance, 'archive': {'path': str(self.home / 'public-archive-not-opened.tar.gz'), 'sha256': archive_sha}, 'archive_member': 'Smirk Wallet.app/Contents/MacOS/smirk-desktop', 'archive_member_sha256': executable['sha256'], 'source_files': source_files, 'source_directory_inventory': ['packages/desktop/src-tauri/src/browser_plugin.rs', 'packages/desktop/src-tauri/src/main.rs']})
        evidence = write(self.home / 'production-admission.json', {'schema': 1, 'application_identifier': r.PRODUCTION_APP_ID, 'source_commit': source_commit, 'executable_sha256': executable['sha256'], 'info_plist_sha256': plist['sha256'], 'qualification_authoring_absent': True, 'build_provenance': provenance, 'source_review': observation})
        self.f.review['native']['production_app_exclusion'] = {'executable': executable, 'info_plist': plist, 'evidence': evidence, 'applications_node': r.node(bundle.parent.stat())}
        return bundle, executable, plist, evidence, observation, provenance

    def test_exact_reviewed_production_app_is_excluded_without_ignoring_authors(self):
        bundle, executable, _, _, _, _ = self.production_fixture()
        with patch.object(r, 'PRODUCTION_BUNDLE', bundle):
            r.validate(self.f.review, now=self.f.now)
            r.require_native_absent(self.f.review, [executable['path']])
            for other in ('/elsewhere/smirk-desktop', '/elsewhere/smirk-local-swap-enroll', self.f.review['native']['author_executables'][0]['path']):
                with self.assertRaises(r.Refusal):
                    r.require_native_absent(self.f.review, [executable['path'], other])

    def test_production_exclusion_rechecks_artifact_and_evidence_at_every_census(self):
        bundle, executable, plist, evidence, observed, provenance = self.production_fixture()
        with patch.object(r, 'PRODUCTION_BUNDLE', bundle):
            r.require_native_absent(self.f.review, [executable['path']])
            for ref in (executable, plist, evidence, observed, provenance):
                path = Path(ref['path'])
                old = path.read_bytes()
                write(path, old + b' ')
                with self.subTest(path=path.name), self.assertRaises(r.Refusal):
                    r.require_native_absent(self.f.review, [executable['path']])
                write(path, old)

    def test_author_path_or_hash_can_never_be_excluded_as_production(self):
        bundle, executable, _, _, _, _ = self.production_fixture()
        author = copy.deepcopy(self.f.review['native']['author_executables'][0])
        with patch.object(r, 'PRODUCTION_BUNDLE', bundle):
            for key in ('path', 'sha256'):
                self.f.review['native']['author_executables'][0] = author | {key: executable[key]}
                with self.assertRaises(r.Refusal):
                    r.validate(self.f.review, now=self.f.now)
                with self.assertRaises(r.Refusal):
                    r.require_native_absent(self.f.review, [executable['path']])

    def test_production_filename_or_plist_alone_cannot_grant_exclusion(self):
        bundle, executable, plist, evidence, _, _ = self.production_fixture()
        with patch.object(r, 'PRODUCTION_BUNDLE', bundle):
            Path(evidence['path']).unlink()
            with self.assertRaises(FileNotFoundError):
                r.require_native_absent(self.f.review, [executable['path']])
            self.f.review['native']['production_app_exclusion'] = None
            with self.assertRaises(r.Refusal):
                r.require_native_absent(self.f.review, [executable['path']])

    def test_rehashed_production_claims_cannot_override_concrete_identity_bindings(self):
        for mutation in ('wrong_app_id', 'wrong_source', 'wrong_member', 'missing_native_source'):
            bundle, executable, plist, evidence, observation, _ = self.production_fixture()
            exclusion = self.f.review['native']['production_app_exclusion']
            admission = r.m.decode(Path(evidence['path']).read_bytes())
            if mutation == 'wrong_app_id':
                value = r.plistlib.loads(Path(plist['path']).read_bytes())
                value['CFBundleIdentifier'] = r.APP_ID
                exclusion['info_plist'] = write(Path(plist['path']), r.plistlib.dumps(value))
                admission['info_plist_sha256'] = exclusion['info_plist']['sha256']
            elif mutation == 'wrong_source':
                admission['source_commit'] = 'd' * 40
            else:
                observed = r.m.decode(Path(observation['path']).read_bytes())
                if mutation == 'wrong_member':
                    observed['archive_member_sha256'] = 'd' * 64
                else:
                    del observed['source_files']['packages/desktop/src-tauri/src/main.rs']
                admission['source_review'] = write(Path(observation['path']), observed)
            exclusion['evidence'] = write(Path(evidence['path']), admission)
            with self.subTest(mutation=mutation), patch.object(r, 'PRODUCTION_BUNDLE', bundle), self.assertRaises(r.Refusal):
                r.require_native_absent(self.f.review, [executable['path']])

    def test_installation_boundary_exception_is_exact_root_admin_775_and_inode(self):
        expected = {'device': '10', 'inode': '20'}
        baseline = dict(st_dev=10, st_ino=20, st_mode=stat.S_IFDIR | 0o775, st_uid=0, st_gid=80)
        self.boundary_guard(SimpleNamespace(**baseline), expected)
        for change in ({'st_uid': 501}, {'st_gid': 20}, {'st_mode': stat.S_IFDIR | 0o777}, {'st_mode': stat.S_IFLNK | 0o775}, {'st_ino': 21}):
            with self.subTest(change=change), self.assertRaises(r.Refusal):
                self.boundary_guard(SimpleNamespace(**(baseline | change)), expected)

    def test_fixed_reader_keeps_all_child_and_leaf_permissions_strict(self):
        bundle, executable, _, _, _, _ = self.production_fixture()
        boundary = self.f.review['native']['production_app_exclusion']['applications_node']
        with patch.object(r, 'PRODUCTION_BUNDLE', bundle):
            for path in (bundle, bundle / 'Contents', bundle / 'Contents/MacOS', Path(executable['path'])):
                old = stat.S_IMODE(path.stat().st_mode)
                path.chmod(old | 0o020)
                with self.subTest(path=path.name), self.assertRaises(r.Refusal):
                    r.production_artifact(executable, boundary)
                path.chmod(old)
            with self.assertRaises(r.Refusal):
                r.production_artifact(executable | {'path': str(self.home / 'other-file')}, boundary)
            with self.assertRaises(r.Refusal):
                r.production_artifact(executable, boundary | {'inode': '1'})

    def test_fixed_reader_refuses_child_symlink_and_hardlinked_leaf(self):
        bundle, executable, _, _, _, _ = self.production_fixture()
        boundary = self.f.review['native']['production_app_exclusion']['applications_node']
        macos = bundle / 'Contents/MacOS'
        retained = self.home / 'retained-public-MacOS'
        macos.rename(retained)
        macos.symlink_to(retained)
        with patch.object(r, 'PRODUCTION_BUNDLE', bundle), self.assertRaises(r.Refusal):
            r.production_artifact(executable, boundary)
        macos.unlink()
        retained.rename(macos)
        os.link(executable['path'], self.home / 'linked-public-binary')
        with patch.object(r, 'PRODUCTION_BUNDLE', bundle), self.assertRaises(r.Refusal):
            r.production_artifact(executable, boundary)

    def test_fixed_reader_rechecks_path_and_fd_after_artifact_read(self):
        bundle, executable, _, _, _, _ = self.production_fixture()
        boundary = self.f.review['native']['production_app_exclusion']['applications_node']
        original_read = r.os.read
        moved = False
        def replace_after_read(fd, size):
            nonlocal moved
            result = original_read(fd, size)
            if result and not moved:
                moved = True
                old = Path(executable['path'])
                old.rename(self.home / 'retained-public-binary')
                write(old, result)
            return result
        with patch.object(r, 'PRODUCTION_BUNDLE', bundle), patch.object(r.os, 'read', side_effect=replace_after_read), self.assertRaises(r.Refusal):
            r.production_artifact(executable, boundary)

    def test_shared_reader_stays_closed_at_writable_installation_boundary(self):
        bundle, executable, _, _, _, _ = self.production_fixture()
        bundle.parent.chmod(0o775)
        boundary = self.f.review['native']['production_app_exclusion']['applications_node']
        with self.assertRaises(r.Refusal):
            r.m.read_bytes(Path(executable['path']))
        with patch.object(r, 'PRODUCTION_BUNDLE', bundle):
            raw = r.production_artifact(executable, boundary)
        self.assertEqual(r.sha(raw), executable['sha256'])

    def test_launchd_adopted_supervisors_preserve_exact_engine_parent_binding(self):
        for peer in self.f.review['peers'].values():
            peer['supervisor']['ppid'] = 1
        r.validate(self.f.review, now=self.f.now)
        self.check()
        for role, field, value in (('supervisor', 'pid', 0), ('supervisor', 'pid', 1), ('supervisor', 'ppid', 0), ('engine', 'pid', 0), ('engine', 'pid', 1), ('engine', 'ppid', 0), ('engine', 'ppid', 1)):
            changed = copy.deepcopy(self.f.review)
            changed['peers']['peer-a'][role][field] = value
            with self.subTest(role=role, field=field, value=value), self.assertRaises(r.Refusal):
                r.validate(changed, now=self.f.now)

    def test_failure_diagnostics_do_not_echo_unknown_error_payloads(self):
        marker = 'PRIVATE_SENTINEL_NEVER_AN_ACTUAL_CREDENTIAL'
        for error in (RuntimeError(marker), ValueError(marker), OSError(errno.EACCES, marker)):
            self.assertNotIn(marker, r.m.cause(error))
        self.assertIn('eacces', r.m.cause(OSError(errno.EACCES, marker)))


def qualify_reference(path):
    """Exercise the exact queries against the pinned upstream full DB schema."""
    import subprocess
    head = subprocess.check_output(['git', '-C', path, 'rev-parse', 'HEAD'], text=True).strip()
    if head != r.m.PIN:
        raise AssertionError('unexpected reference source')
    sys.path.insert(0, path)
    from basicswap.db import create_db
    test = RetirementTests()
    test.setUp()
    try:
        test.prebid()
        for name in ('peer-a', 'peer-b'):
            view = test.f.review['original']['peer_offer_views'][name]
            view['amount_negotiable'] = 1
            if name == 'peer-b':
                view['created_at'] -= 1
                view['expire_at'] -= 1
            connection = sqlite3.connect(test.f.stock / name / 'db.sqlite')
            connection.execute('UPDATE offers SET created_at=?,expire_at=?,amount_negotiable=?', tuple(view[key] for key in ('created_at', 'expire_at', 'amount_negotiable')))
            connection.commit()
            connection.close()
        for name in ('peer-a', 'peer-b'):
            profile = test.f.stock / name
            db = profile / 'db.sqlite'
            connection = sqlite3.connect(db)
            tables = ('kv_int', 'offers', 'bids', 'actions', 'transactions', 'prefunded_transactions', 'xmr_swaps', 'xmr_offers', 'sentoffers', 'smsgaddresses')
            data = {}
            for table in tables:
                query = connection.execute('SELECT * FROM ' + table)
                data[table] = ([column[0] for column in query.description], query.fetchall())
            connection.close()
            db.unlink()
            create_db(str(db), None)
            db.chmod(0o600)
            connection = sqlite3.connect(db)
            for table, (columns, rows) in data.items():
                if rows:
                    connection.executemany('INSERT INTO ' + table + '(' + ','.join(columns) + ') VALUES (' + ','.join('?' for _ in columns) + ')', rows)
            connection.commit()
            connection.close()
        r.reconcile(test.f.review, test.f.original, test.f.owners, test.f.requests())
        print(r.canonical({'ok': True, 'reference_commit': head, 'actual_upstream_database_schema': True, 'both_peers_exact_expired_offer': True, 'peer_specific_timestamp_and_negotiable_views': True, 'stock_instances': 0, 'network_requests': 0}).decode())
    finally:
        test.tearDown()


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--reference':
        qualify_reference(sys.argv[2])
    else:
        unittest.main()
