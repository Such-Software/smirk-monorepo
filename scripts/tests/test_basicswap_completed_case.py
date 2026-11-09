#!/usr/bin/env python3
"""Fundless completed archive tests. No production profiles or network."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
# Historical positive cases retain the exact reviewed source bytes and pins.
_helper_name = 'smirk_historical_stock_fixture'
if _helper_name not in sys.modules:
    _helper_spec = importlib.util.spec_from_file_location(_helper_name, Path(__file__).with_name('historical_stock_fixture.py'))
    _helper = importlib.util.module_from_spec(_helper_spec); sys.modules[_helper_name] = _helper; _helper_spec.loader.exec_module(_helper)
SOURCE = sys.modules[_helper_name].historical_source('archive-basicswap-completed-case.py')
spec = importlib.util.spec_from_file_location('completed_archive', SOURCE)
a = importlib.util.module_from_spec(spec)
spec.loader.exec_module(a)
spec = importlib.util.spec_from_file_location('retirement_test_fixture', Path(__file__).with_name('test_basicswap_unstarted_retirement.py'))
f = importlib.util.module_from_spec(spec)
spec.loader.exec_module(f)
CANARY = 'SYNTHETIC_PRIVATE_VALUE_MUST_NOT_APPEAR'
BID, OFFER, PRIOR = 'aa' * 28, 'bb' * 28, 'cc' * 28
TX = [('%02x' % i) * 32 for i in range(1, 7)]


def proofs():
    case = {'case_id': '1' * 64, 'review_id': '2' * 64, 'ltc_atoms': '110000', 'wow_atoms': '100000000000', 'max_ltc_fee_rate': '10000', 'wow_address_sha256': '4' * 64}
    common = {'schema': 1, 'case_id': case['case_id'], 'review_id': case['review_id'], 'offer_id': OFFER, 'bid_id': BID, 'financial_authority': False, 'settlement_verified': False}
    inclusion = {'status': 'merkle_and_scrypt_pow_verified', 'canonical_chain_independently_verified': False, 'chainwork_verified': False, 'height': 100, 'confirmations_from_reviewed_server_tip': 10}
    shared = {'inclusion': inclusion, 'fee_status': 'decoded_input_minus_output', 'fee_rate_atoms_per_kb_ceiling': 2000, 'destination_sha256': '3' * 64}
    ltc = common | {'source_sha256': a.LTC_SOURCE_SHA, 'accepted_owner_checked': True, 'ltc': [shared | {'type': 'XMR_SWAP_A_LOCK', 'txid': TX[0], 'fee_atoms': '250', 'bound_lock_output_matches_trade_amount': True, 'bound_lock_output_atoms': '110000'}, shared | {'type': 'XMR_SWAP_A_LOCK_SPEND', 'txid': TX[1], 'fee_atoms': '162', 'destination_received_atoms': '109838', 'spends_bound_lock_outpoint': True, 'redemption_matches_intended_destination': True}, {'type': 'XMR_SWAP_A_LOCK_REFUND', 'txid': TX[2], 'availability': 'unknown_not_retrievable', 'broadcast_verified': False}]}
    ds = {'status': 'daemon_reports_block_inclusion', 'double_spend_seen': False, 'transaction_hash_independently_verified': False, 'canonical_chain_independently_verified': False, 'confirmations': 4, 'block_height': 200, 'fee_atoms': '447720000'}
    wow = common | {'source_sha256': a.WOW_SOURCE_SHA, 'address_scope_receipt_sha256': '9' * 64, 'main_address_sha256': '5' * 64, 'deposit_address_sha256': '4' * 64, 'wallet_accepted_owner_checked': True, 'main_wallet_identity_before_and_after_checked': True, 'daemon': {'untrusted': False, 'transactions': [ds | {'type': 'XMR_SWAP_B_LOCK', 'txid': TX[3]}, ds | {'type': 'XMR_SWAP_B_LOCK_SPEND', 'txid': TX[4]}]}, 'recipient': {'status': 'cached_confirmed_recipient_entry', 'locked': False, 'txid': TX[4], 'recipient_address_sha256': '5' * 64, 'block_height': 200, 'wallet_confirmations': 4, 'received_atoms': '99552280000'}, 'recipient_and_daemon_height_agree': True, 'net_recipient_plus_sweep_fee_matches_trade': True}
    address = common | {'source_sha256': a.ADDRESS_SOURCE_SHA, 'accepted_owner_checked': True, 'database_mode': 'ro_query_only', 'peer': 'peer-b', 'address_scope': {'main_address_sha256': '5' * 64, 'deposit_address_sha256': '4' * 64, 'main_source': 'main_wallet_addr_wownero', 'deposit_source': 'receive_addr_wownero', 'dest_bl': 'default_cached_main', 'destination_override_present': False, 'main_equals_deposit': False}}
    policy = {'ltc_confirmations': 2, 'wow_confirmations': 3, 'address_receipt_sha256': '9' * 64}
    return copy.deepcopy((ltc, wow, address, case, policy))


class SettlementTests(unittest.TestCase):
    def test_source_scoped_partial_proofs_with_explicit_limits(self):
        ltc, wow, addr, case, policy = proofs()
        value = a.settlement(ltc, wow, addr, case, BID, OFFER, policy)
        self.assertEqual(value['ltc_redeem'], TX[1])
        self.assertEqual(value['wow_sweep'], TX[4])
        self.assertNotIn('settlement_verified', value)

    def test_terminal_exit_or_positive_booleans_do_not_replace_projections(self):
        ltc, wow, addr, case, policy = proofs()
        for value in ({'state': 8}, {'exit_code': 0}, {'settlement_verified': True}):
            with self.assertRaises(a.Refusal):
                a.settlement(value, wow, addr, case, BID, OFFER, policy)

    def test_ltc_inclusion_link_recipient_and_fee_mutations_refuse(self):
        for change in (
            lambda x: x['ltc'][0]['inclusion'].update(status='daemon_reports_block_inclusion'),
            lambda x: x['ltc'][0]['inclusion'].update(confirmations_from_reviewed_server_tip=0),
            lambda x: x['ltc'][1].update(spends_bound_lock_outpoint=False),
            lambda x: x['ltc'][1].update(redemption_matches_intended_destination=False),
            lambda x: x['ltc'][1].update(destination_received_atoms='109839'),
            lambda x: x['ltc'][1].update(fee_rate_atoms_per_kb_ceiling=10001),
            lambda x: x['ltc'][1].update(fee_atoms='-1'),
            lambda x: x['ltc'][1].update(fee_status='estimated'),
            lambda x: x['ltc'][2].update(broadcast_verified=True),
            lambda x: x['ltc'].append(copy.deepcopy(x['ltc'][0])),
            lambda x: x.update(source_sha256='f' * 64),
            lambda x: x.update(case_id='0' * 64),
        ):
            ltc, wow, addr, case, policy = proofs()
            change(ltc)
            with self.assertRaises(a.Refusal):
                a.settlement(ltc, wow, addr, case, BID, OFFER, policy)

    def test_wow_private_link_not_claimed_and_identity_or_pool_refused(self):
        for change in (
            lambda x: x['recipient'].update(locked=True),
            lambda x: x['recipient'].pop('locked'),
            lambda x: x['recipient'].update(recipient_address_sha256='4' * 64),
            lambda x: x['recipient'].update(txid=TX[3]),
            lambda x: x['recipient'].update(received_atoms='100000000000'),
            lambda x: x['daemon']['transactions'][0].update(status='in_pool'),
            lambda x: x['daemon']['transactions'][1].update(double_spend_seen=True),
            lambda x: x['daemon']['transactions'][1].update(confirmations=0),
            lambda x: x.update(main_wallet_identity_before_and_after_checked=False),
            lambda x: x.update(address_scope_receipt_sha256='0' * 64),
        ):
            ltc, wow, addr, case, policy = proofs()
            change(wow)
            with self.assertRaises(a.Refusal):
                a.settlement(ltc, wow, addr, case, BID, OFFER, policy)

    def test_default_destination_and_distinct_main_required(self):
        for change in (lambda x: x.update(dest_bl='override'), lambda x: x.update(destination_override_present=True), lambda x: x.update(main_source='receive_addr_wownero'), lambda x: x.update(main_equals_deposit=True)):
            ltc, wow, addr, case, policy = proofs()
            change(addr['address_scope'])
            with self.assertRaises(a.Refusal):
                a.settlement(ltc, wow, addr, case, BID, OFFER, policy)

    def test_archive_residual_inventory_stays_explicitly_unknown(self):
        value = {'status': 'unknown', 'credits_or_releases': False,
                 'affordability_verified': False, 'funding_authorized': False,
                 'return_authorized': False, 'successor_authorized': False,
                 'reuse_authorized': False}
        a.residual_unknown(value)
        for key in value:
            bad = value | {key: 'known' if key == 'status' else True}
            with self.assertRaises(a.Refusal):
                a.residual_unknown(bad)
        with self.assertRaises(a.Refusal):
            a.residual_unknown(value | {'confirmed_atoms': '0'})
        with self.assertRaises(a.Refusal):
            a.residual_unknown(value | {'reuse_authorized': 0})


    def test_campaign_preserves_all_reservations_and_original_ceiling(self):
        _, _, _, case, _ = proofs()
        rows = [{'intent': {'intentId': 'case-' + coin, 'caseId': case['case_id'], 'asset': coin, 'amount': amount, 'maxSourceFee': reserve}} for coin, amount, reserve in [('LTC', '110000', '90000'), ('WOW', '100000000000', '100000000000')]]
        snap = {'version': 1, 'campaign': {'network': 'mainnet', 'caps': {'LTC': '10000000', 'WOW': '100000000000000'}}, 'reservations': rows, 'cumulativeReserved': {'LTC': '200000', 'WOW': '200000000000'}}
        allocation = {'ok': True, 'snapshot': snap, 'reservations': [{'status': 'reserved', 'reservationPersisted': True, 'sendPermission': False, 'budgetEvidenceOnly': True, 'reservation': row} for row in rows]}
        current = {'snapshot': copy.deepcopy(snap)}
        exposure = {'ltc': '200000', 'wow': '200000000000'}
        self.assertEqual(a.campaign(allocation, current, case, exposure)['LTC'], 200000)
        for change in (lambda x: x['campaign']['caps'].update(WOW='1000000000000000'), lambda x: x['reservations'].pop(), lambda x: x['cumulativeReserved'].update(LTC='0')):
            value = copy.deepcopy(current)
            change(value['snapshot'])
            with self.assertRaises(a.Refusal):
                a.campaign(allocation, value, case, exposure)


def connection_fixture():
    connection = sqlite3.connect(':memory:')
    connection.execute('CREATE TABLE kv_int(key TEXT,value INTEGER)')
    connection.executemany('INSERT INTO kv_int VALUES(?,?)', [('db_version', 40), ('db_data_version', 10)])
    for table, cols in a.COLUMNS.items():
        connection.execute('CREATE TABLE ' + table + '(' + ','.join(cols) + ',private_secret TEXT)')
    for table in ('actions', 'prefunded_transactions'):
        connection.execute('CREATE TABLE ' + table + '(private_secret TEXT)')
    return connection


def terminal_history(peer='peer-a'):
    ltc, wow, address, case, policy = proofs()
    case.update(offer_ttl_secs=3600, lock_secs=7680, ltc_fee_rate='1000', max_wow_fee_rate='2000000000', local_messaging_address='A' * 30, peer_messaging_address='B' * 30)
    txs = a.settlement(ltc, wow, address, case, BID, OFFER, policy)
    rows = {table: [] for table in a.COLUMNS}
    for identity, created in ((PRIOR, 6000), (OFFER, 7000)):
        row = dict(zip(a.COLUMNS['offers'], (identity, 1, 7, 3, 9, 110000, 100000000000, 110000, 1000, 2, 7680, 5, case['local_messaging_address'], case['peer_messaging_address'], created, created + 1000, 1, 0, int(peer == 'peer-b'), 0, 0 if peer == 'peer-b' else None, 'nostr')))
        rows['offers'].append(row)
        rows['xmr_offers'].append(dict(zip(a.COLUMNS['xmr_offers'], (identity, 1000, 260000000, 4194319, 4194319))))
    rows['sentoffers'] = [{'offer_id': i} for i in sorted((PRIOR, OFFER))] if peer == 'peer-b' else []
    rows['bids'] = [dict(zip(a.COLUMNS['bids'], (BID, OFFER, 8, 0, 110000, 100000000000, 1 if peer == 'peer-a' else None, 1 if peer == 'peer-b' else None)))]
    rows['transactions'] = [dict(zip(a.COLUMNS['transactions'], (BID, 7, TX[0], 0, TX[1])))]
    rows['xmr_swaps'] = [dict(zip(a.COLUMNS['xmr_swaps'], (BID, TX[0], 0, TX[2], None, TX[1], TX[3])))]
    for name in rows:
        rows[name] = sorted(rows[name], key=a.canonical)
    return rows, case, txs


class HistoryTests(unittest.TestCase):
    def test_completed_history_preserves_roles_and_rejects_unknown_work(self):
        for peer in a.PEERS:
            rows, case, txs = terminal_history(peer)
            a.history_shape(rows, peer, case, BID, OFFER, PRIOR, txs, 10000)
            a.offer_terms(rows, peer, case, OFFER)
            changes = [lambda x: x['bids'][0].update(state=5), lambda x: x['bids'][0].update(in_progress=1), lambda x: x['bids'][0].update(state=True), lambda x: x['bids'].append(copy.deepcopy(x['bids'][0])), lambda x: x['offers'][0].update(offer_id='dd' * 28), lambda x: x['transactions'][0].update(txid=TX[1]), lambda x: x['transactions'][0].update(tx_type=14), lambda x: x['transactions'][0].update(spend_txid=TX[3]), lambda x: x['xmr_swaps'][0].update(b_lock_tx_id=TX[0])]
            for change in changes:
                value = copy.deepcopy(rows)
                change(value)
                with self.assertRaises(a.Refusal):
                    a.history_shape(value, peer, case, BID, OFFER, PRIOR, txs, 10000)
            with self.assertRaises(a.Refusal):
                a.history_shape(rows, peer, case, BID, OFFER, PRIOR, txs, 8600)


    def test_sql_reads_only_explicit_public_columns(self):
        c = connection_fixture()
        c.execute('INSERT INTO bids(bid_id,private_secret) VALUES(?,?)', (bytes.fromhex(BID), CANARY))
        def authorizer(action, table, column, *unused):
            if action == sqlite3.SQLITE_READ and column == 'private_secret':
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK
        c.set_authorizer(authorizer)
        rows = a.public_rows(c)
        self.assertEqual(rows['bids'][0]['bid_id'], BID)
        self.assertNotIn(CANARY, json.dumps(rows))
        c.close()

    def test_actions_including_future_or_inactive_never_hidden(self):
        for table in ('actions', 'prefunded_transactions'):
            c = connection_fixture()
            c.execute('INSERT INTO ' + table + ' VALUES(?)', (CANARY,))
            with self.assertRaises(a.Refusal):
                a.public_rows(c)
            c.close()

    def test_bounded_projection_rejects_unknown_schema_and_overflow(self):
        c = connection_fixture()
        c.execute("UPDATE kv_int SET value=41 WHERE key='db_version'")
        with self.assertRaises(a.Refusal):
            a.public_rows(c)
        c.execute("UPDATE kv_int SET value=40 WHERE key='db_version'")
        c.executemany('INSERT INTO offers(offer_id) VALUES(?)', [(b'x',)] * 65)
        with self.assertRaises(a.Refusal):
            a.public_rows(c)
        c.close()

    def test_summary_separates_history_from_active_work(self):
        rows = {'sentoffers': [{}, {}], 'bids': [{'was_sent': None, 'was_received': 1}]}
        summary = {'network': 'mainnet', **{key: 0 for key in a.QUIET}, 'num_sent_offers': 2, 'num_sent_bids': 0, 'num_recv_bids': 1}
        a.quiet_summary(summary, rows)
        for key in a.QUIET:
            with self.assertRaises(a.Refusal):
                a.quiet_summary(summary | {key: 1}, rows)
            with self.assertRaises(a.Refusal):
                a.quiet_summary(summary | {key: False}, rows)
        with self.assertRaises(a.Refusal):
            a.quiet_summary(summary | {'num_recv_bids': 2}, rows)


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='smirk-completed-synthetic-')
        self.home = Path(self.temp.name).resolve()
        self.fixture = f.Fixture(self.home)
        self.original = self.fixture.original
        self.review = self.fixture.review
        journal = self.fixture.root / ('case-' + self.fixture.case['case_id'])
        f.mkdir(journal)
        f.write(journal / 'checkpoint', b'opaque synthetic ciphertext; never decrypt')
        f.write(journal / 'lock', b'')
        self.review['native']['opaque_journal'] = {'directory_node': a.r.node(journal.stat()), 'files': {k: a.sha((journal / k).read_bytes()) for k in ('checkpoint', 'lock')}}
        self.digest = 'f' * 64
        self.original_tree = {str(p.relative_to(self.fixture.root)): (p.stat().st_ino, p.read_bytes()) for p in self.fixture.root.rglob('*') if p.is_file()}

    def tearDown(self):
        self.temp.cleanup()

    def open(self):
        return a.Archive(self.review, self.original, self.digest, self.home)

    def test_archive_preserves_ciphertext_inodes_and_creates_no_authority(self):
        archive = self.open()
        try:
            archive.begin()
            archive.move()
            archive.finish()
            self.assertFalse(self.fixture.root.exists())
            for name, (inode, data) in self.original_tree.items():
                p = archive.archive / name
                self.assertEqual(p.stat().st_ino, inode)
                self.assertEqual(p.read_bytes(), data)
            result = a.recognize(self.review, self.original, self.digest, self.home)
            self.assertTrue(result['completion_recorded'])
            self.assertFalse(result['financial_authority'])
            self.assertFalse(result['durable_state_changed'])
        finally:
            archive.close()

    def test_interrupted_move_recognizes_without_writing_completion(self):
        archive = self.open()
        try:
            archive.begin()
            archive.move()
            before = set(archive.slot.iterdir())
            result = a.recognize(self.review, self.original, self.digest, self.home)
            self.assertFalse(result['completion_recorded'])
            self.assertEqual(before, set(archive.slot.iterdir()))
        finally:
            archive.close()

    def test_retained_intent_prevents_retry_before_or_after_rename(self):
        archive = self.open()
        try:
            archive.begin()
            with self.assertRaises(a.Refusal):
                self.open()
            archive.move()
            with self.assertRaises(a.Refusal):
                self.open()
        finally:
            archive.close()

    def test_changed_ciphertext_refuses_before_rename(self):
        archive = self.open()
        try:
            archive.begin()
            p = self.fixture.root / ('case-' + self.fixture.case['case_id']) / 'checkpoint'
            p.write_bytes(b'changed')
            with self.assertRaises(a.Refusal):
                archive.move()
            self.assertTrue(self.fixture.root.exists())
            self.assertFalse(archive.archive.exists())
        finally:
            archive.close()

    def test_parent_fsync_failure_after_rename_is_recognition_only(self):
        archive = self.open()
        try:
            archive.begin()
            retained_intent = (archive.slot / 'intent.json').read_bytes()
            real_fsync = os.fsync
            def parent_fsync(fd):
                if fd == archive.parent_fd:
                    # The real kernel rename already succeeded. Inject loss of
                    # its parent durability acknowledgement, not a failed move.
                    self.assertTrue(archive.archive.exists())
                    self.assertFalse(archive.root.exists())
                    raise OSError('synthetic parent fsync uncertainty')
                return real_fsync(fd)
            with patch.object(a.os, 'fsync', side_effect=parent_fsync):
                with self.assertRaises(OSError):
                    archive.move()
            self.assertFalse(archive.root.exists())
            self.assertFalse((archive.slot / 'completion.json').exists())
            self.assertEqual((archive.slot / 'intent.json').read_bytes(), retained_intent)
            for name, (inode, data) in self.original_tree.items():
                self.assertEqual((archive.archive / name).stat().st_ino, inode)
                self.assertEqual((archive.archive / name).read_bytes(), data)
            with self.assertRaises(a.Refusal):
                self.open()
            before = {p.name: p.read_bytes() for p in archive.slot.iterdir()}
            result = a.recognize(self.review, self.original, self.digest, self.home)
            self.assertTrue(result['archived'])
            self.assertFalse(result['completion_recorded'])
            self.assertFalse(result['durable_state_changed'])
            self.assertEqual(before, {p.name: p.read_bytes() for p in archive.slot.iterdir()})
        finally:
            archive.close()

    def test_database_sidecar_refusals_precede_connection(self):
        profile = self.fixture.stock / 'peer-a'
        db = profile / 'db.sqlite'
        for kind in ('rollback', 'missing_shm', 'unsafe_shm', 'linked_shm'):
            with self.subTest(kind=kind):
                for suffix in ('-journal', '-wal', '-shm'):
                    path = Path(str(db) + suffix)
                    if os.path.lexists(path):
                        path.unlink()
                if kind == 'rollback':
                    f.write(Path(str(db) + '-journal'), b'SYNTHETIC')
                else:
                    f.write(Path(str(db) + '-wal'), b'SYNTHETIC')
                    shm = Path(str(db) + '-shm')
                    if kind == 'unsafe_shm':
                        f.write(shm, b'SYNTHETIC')
                        shm.chmod(0o644)
                    elif kind == 'linked_shm':
                        shm.symlink_to(db)
                with patch.object(a.sqlite3, 'connect') as connect:
                    with self.assertRaises(a.Refusal):
                        a.database_snapshot(profile, a.r.node(profile.stat()))
                    connect.assert_not_called()

    def test_reviewed_causes_survive_without_secret_details(self):
        import errno
        class ReviewedGuard(Exception):
            pass
        with patch.object(a.m, 'REVIEWED_REFUSAL_TYPES', (ReviewedGuard,)):
            known = 'supported_python_runtime_required'
            self.assertEqual(a.failure(ReviewedGuard(known))['cause'], known)
            for error in (ReviewedGuard(CANARY), RuntimeError(CANARY), OSError(errno.EACCES, CANARY, CANARY)):
                result = a.failure(error)
                self.assertFalse(result['ok'])
                self.assertFalse(result['financial_authority'])
                self.assertNotIn(CANARY, json.dumps(result))
            self.assertIn(errno.errorcode[errno.EACCES].lower(), a.failure(OSError(errno.EACCES, CANARY))['cause'])


    def test_journal_lock_and_unsafe_replacement_refuse(self):
        import fcntl
        lock = self.fixture.root / ('case-' + self.fixture.case['case_id']) / 'lock'
        with lock.open('rb') as handle:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaises(a.Refusal):
                self.open()
        p = self.fixture.root / 'enrollment.lock'
        p.unlink()
        p.symlink_to(lock)
        with self.assertRaises(a.Refusal):
            self.open()

    def test_failure_at_intent_fsync_keeps_exact_native_root(self):
        archive = self.open()
        try:
            with patch.object(a.os, 'fsync', side_effect=OSError('synthetic fsync failure')):
                with self.assertRaises(OSError):
                    archive.begin()
            self.assertTrue(archive.root.exists())
            self.assertFalse(archive.archive.exists())
            self.assertFalse((archive.slot / 'completion.json').exists())
            with self.assertRaises(a.Refusal):
                self.open()
        finally:
            archive.close()

    def test_reconciliation_get_owner_admission_precedes_public_sql(self):
        rows = {peer: terminal_history(peer)[0] for peer in a.PEERS}
        review = {'peers': self.review['peers'], 'history': rows}
        order = []
        def request(peer):
            def get(method, path):
                self.assertEqual((method, path), ('GET', '/json'))
                order.append('get-' + peer)
                return {'network': 'mainnet', **{key: 0 for key in a.QUIET}, 'num_sent_offers': len(rows[peer]['sentoffers']), 'num_sent_bids': int(peer == 'peer-a'), 'num_recv_bids': int(peer == 'peer-b')}
            return get
        def snapshot(path, node):
            peer = Path(path).name
            self.assertIn('get-' + peer, order)
            order.append('sql-' + peer)
            return rows[peer]
        with patch.object(a, 'database_snapshot', side_effect=snapshot):
            a.reconcile(review, self.original, self.fixture.owners, {peer: request(peer) for peer in a.PEERS})
        self.assertIn('sql-peer-a', order)
        self.assertIn('sql-peer-b', order)
        with patch.object(a, 'database_snapshot') as database:
            with self.assertRaises(a.Refusal):
                a.reconcile(review, self.original, self.fixture.owners, {peer: lambda *unused: {'network': 'mainnet'} for peer in a.PEERS})
            database.assert_not_called()


    def test_busy_existing_native_lock_refuses(self):
        import fcntl
        with (self.fixture.root / 'enrollment.lock').open('rb') as handle:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaises(a.Refusal):
                self.open()

    def test_execute_rechecks_quiet_before_rename_and_never_calls_wallets(self):
        self.review['self_sha256'] = a.sha(SOURCE.read_bytes())
        exit_ref = f.write(self.home / 'natural-exit.json', {'pid': 424299})
        self.review['original'] = {'native_exit': exit_ref}
        requests = {name: lambda *args: None for name in a.PEERS}
        stages = []
        def quiet(review, original, owners, guarded):
            for request in guarded.values():
                with self.assertRaises(a.Refusal):
                    request('GET', '/json/wallets/WOW')
                with self.assertRaises(a.Refusal):
                    request('POST', '/json')
            stages.append('read')
        with patch.object(a.r, 'require_operational_platform'), patch.object(a.r, 'require_writer_absent'), patch.object(a.r, 'require_native_absent'), patch.object(a.r, 'prepare_peers', return_value=(self.fixture.owners, requests)), patch.object(a, 'validate', return_value=(self.original, {})), patch.object(a, 'reconcile', side_effect=quiet):
            result = a.execute(self.review, self.original, self.digest, self.home)
        self.assertTrue(result['archived'])
        self.assertGreaterEqual(len(stages), 2)
        self.assertFalse(result['keychain_changed'])
        self.assertFalse(result['reservations_released'])

    def test_work_appearing_after_intent_preserves_root_and_intent(self):
        self.review['self_sha256'] = a.sha(SOURCE.read_bytes())
        self.review['original'] = {'native_exit': f.write(self.home / 'natural-exit.json', {'pid': 424299})}
        with patch.object(a.r, 'require_operational_platform'), patch.object(a.r, 'require_writer_absent'), patch.object(a.r, 'require_native_absent'), patch.object(a.r, 'prepare_peers', return_value=(self.fixture.owners, {})), patch.object(a, 'validate', return_value=(self.original, {})), patch.object(a, 'reconcile', side_effect=[None, a.Refusal('new_work')]):
            with self.assertRaises(a.Refusal):
                a.execute(self.review, self.original, self.digest, self.home)
        root, slot, archive = a.paths(self.home, self.original['case'])
        self.assertTrue(root.exists())
        self.assertTrue((slot / 'intent.json').exists())
        self.assertFalse(archive.exists())
        self.assertFalse((slot / 'completion.json').exists())

    def test_rename_and_completion_failures_never_replay_or_remove(self):
        archive = self.open()
        try:
            archive.begin()
            with patch.object(a.r, 'rename_exclusive', side_effect=OSError('synthetic')):
                with self.assertRaises(OSError):
                    archive.move()
            self.assertTrue(archive.root.exists())
            self.assertTrue((archive.slot / 'intent.json').exists())
            archive.move()
            with patch.object(archive, 'write', side_effect=OSError('synthetic')):
                with self.assertRaises(OSError):
                    archive.finish()
            self.assertTrue(archive.archive.exists())
            self.assertFalse(archive.root.exists())
            self.assertFalse((archive.slot / 'completion.json').exists())
        finally:
            archive.close()


    def complete_review(self):
        import datetime
        original = copy.deepcopy(self.original)
        original['schema'] = 3
        predecessor = f.write(self.home / 'predecessor.public', b'QUALIFIED DEPENDENCY STUB')
        original['case']['retired_offer'] = {key: predecessor for key in ('source', 'review', 'intent', 'completion')}
        original['case']['retired_offer']['source'] = {'path': str(a.RETIRE_PATH), 'sha256': a.RETIRE_SHA}
        case = original['case']
        source_refs = {key: f.write(self.home / (key + '-projection.py'), ('SYNTHETIC PURE ' + key).encode()) for key in ('ltc', 'wow', 'address')}
        patches = [patch.object(a, name, source_refs[key]['sha256']) for key, name in (('ltc', 'LTC_SOURCE_SHA'), ('wow', 'WOW_SOURCE_SHA'), ('address', 'ADDRESS_SOURCE_SHA'))]
        for item in patches:
            item.start()
            self.addCleanup(item.stop)
        ltc, wow, address, _, policy = proofs()
        observed = datetime.datetime.fromtimestamp(self.fixture.now - 10, datetime.timezone.utc).isoformat()
        for value in (ltc, wow, address):
            value.update(case_id=case['case_id'], review_id=case['review_id'], observed_at=observed)
        address['address_scope']['deposit_address_sha256'] = case['wow_address_sha256']
        wow['deposit_address_sha256'] = case['wow_address_sha256']
        address.update({k: self.review['peers']['peer-b'][k] for k in ('engine', 'supervisor', 'profile_node')})
        addr_ref = f.write(self.home / 'address-observation.json', address)
        policy['address_receipt_sha256'] = addr_ref['sha256']
        wow['address_scope_receipt_sha256'] = addr_ref['sha256']
        proofs_by_key = {'ltc': ltc, 'wow': wow, 'address': address}
        evidence = {key: {'source': source_refs[key], 'receipt': f.write(self.home / (key + '-observation.json'), value)} for key, value in proofs_by_key.items()}
        original_refs = {'publication_review': f.write(self.home / 'completed-publish-review.json', original)}
        for key, op in (('publication', 'publish'), ('acceptance', 'accept')):
            original_refs[key] = f.write(self.home / (key + '.json'), {'ok': True, 'operation': op, 'case_id': case['case_id'], 'review_id': case['review_id'], 'offer_id': OFFER, 'bid_id': BID})
        original_refs['enrollment'] = f.write(self.home / 'enrolled-public.json', {'ok': True, 'case_id': case['case_id'], 'review_id': case['review_id'], 'profile_sha256': self.review['native']['files']['active-case.json'], 'native_binary_sha256': self.review['native']['author_executables'][0]['sha256']})
        original_refs['native_process'] = f.write(self.home / 'process-public.json', {'case_id': case['case_id'], 'review_id': case['review_id'], 'offer_id': OFFER, 'binary_sha256': self.review['native']['author_executables'][0]['sha256'], 'pid': 424299, 'at': observed, 'engine_stopped': False, 'automatic_retry': False})
        original_refs['native_exit'] = f.write(self.home / 'exit-public.json', {'exit_code': 0, 'pid': 424299, 'engine_stopped': False, 'automatic_retry': False, 'settlement_verified': False, 'at': observed})
        reserves = [{'intent': {'intentId': 'closed-' + coin, 'caseId': case['case_id'], 'asset': coin, 'amount': case[coin.lower() + '_atoms'], 'maxSourceFee': str(int(self.review['native']['exposure'][coin.lower()]) - int(case[coin.lower() + '_atoms']))}} for coin in ('LTC', 'WOW')]
        snap = {'version': 1, 'campaign': {'network': 'mainnet', 'caps': {'LTC': '10000000', 'WOW': '100000000000000'}}, 'reservations': reserves, 'cumulativeReserved': {key.upper(): value for key, value in self.review['native']['exposure'].items()}}
        evidence['allocation'] = f.write(self.home / 'allocation.json', {'ok': True, 'snapshot': snap, 'reservations': [{'status': 'reserved', 'reservationPersisted': True, 'sendPermission': False, 'budgetEvidenceOnly': True, 'reservation': row} for row in reserves]})
        evidence['campaign'] = f.write(self.home / 'campaign.json', {'snapshot': snap})
        histories = {}
        for peer in a.PEERS:
            rows, _, _ = terminal_history(peer)
            for row in rows['offers']:
                row.update(lock_value=case['lock_secs'], addr_from=case['local_messaging_address'], addr_to=case['peer_messaging_address'])
            seq = ((case['lock_secs'] + 511) // 512) | (1 << 22)
            for row in rows['xmr_offers']:
                row.update(a_fee_rate=int(case['ltc_fee_rate']), b_fee_rate=int(case['wow_fee_rate']), lock_time_1=seq, lock_time_2=seq)
            rows['smsgaddresses'] = self.fixture.inventories[peer]
            histories[peer] = rows
        previous = {'case': copy.deepcopy(case), 'offer': {'offer_id': PRIOR}, 'peer_offer_views': {p: {'created_at': 6000, 'expire_at': 7000, 'amount_negotiable': 1} for p in a.PEERS}}
        prior_review = {'peers': self.review['peers']}
        dependency = patch.object(a.m, 'retained_offer_support', return_value=(a.r, prior_review, previous))
        dependency.start()
        self.addCleanup(dependency.stop)
        review = {'schema': 1, 'operation': 'archive_completed_wow_ltc_success', 'self_sha256': a.sha(SOURCE.read_bytes()), 'reviewed_at': self.fixture.now, 'valid_until': self.fixture.now + 3600, 'original': original_refs, 'native': self.review['native'], 'peers': self.review['peers'], 'evidence': evidence, 'policy': policy, 'history': histories, 'offer_id': OFFER, 'bid_id': BID, 'operator': {'native_launches_stopped': True, 'exclusive_control': True}, 'residual_inventory': {'status': 'unknown', 'credits_or_releases': False, 'affordability_verified': False, 'funding_authorized': False, 'return_authorized': False, 'successor_authorized': False, 'reuse_authorized': False}}
        return review

    def historical_pair(self, review):
        original = a.read_ref(review['original']['publication_review'])
        folder = self.home / 'original-reviewed-worktree' / 'scripts'
        folder.mkdir(parents=True, mode=0o700)
        folder.parent.chmod(0o700)
        f.write(folder / a.RETIRE_PATH.name, a.RETIRE_PATH.read_bytes())
        f.write(folder / a.r.MAKER_PATH.name, a.r.MAKER_PATH.read_bytes())
        original['case']['retired_offer']['source']['path'] = str(folder / a.RETIRE_PATH.name)
        review['original']['publication_review'] = f.write(Path(review['original']['publication_review']['path']), original)
        return original, folder

    def test_original_source_location_validates_without_rebinding_review(self):
        review = self.complete_review()
        original, folder = self.historical_pair(review)
        before = a.canonical(original)
        refs = copy.deepcopy(original['case']['retired_offer'])
        # The inherited current-worktree guard really refuses this historical
        # location. The correction must not remove or rewrite that guard.
        with self.assertRaises(a.Refusal):
            a.r.historical_review(original, self.home)
        historical = a.historical_support(original)
        self.assertEqual(Path(historical.__file__), folder / a.RETIRE_PATH.name)
        self.assertEqual(historical.MAKER_PATH, folder / a.r.MAKER_PATH.name)
        self.assertEqual(historical.historical_review(original, self.home), original)
        dependency = a.m.retained_offer_support(original['case'])
        # Only the pre-existing predecessor archive proof is a stub. Execute
        # actual historical maker validation and every new archive parser.
        with patch.object(historical.m, 'retained_offer_support', return_value=dependency), patch.object(a, 'historical_support', return_value=historical):
            admitted, _ = a.validate(review, self.home, self.fixture.now)
        self.assertEqual(admitted, original)
        self.assertEqual(original['case']['retired_offer'], refs)
        self.assertEqual(a.canonical(original), before)
        self.assertEqual(a.r.referenced(review['original']['publication_review']), before)

    def test_historical_pair_integrity_refuses_before_compilation(self):
        review = self.complete_review()
        original, folder = self.historical_pair(review)
        retire = folder / a.RETIRE_PATH.name
        maker = folder / a.r.MAKER_PATH.name
        for kind in ('retirement_changed', 'maker_changed', 'maker_symlink', 'maker_oversize', 'retirement_digest'):
            f.write(retire, a.RETIRE_PATH.read_bytes())
            f.write(maker, a.r.MAKER_PATH.read_bytes())
            value = copy.deepcopy(original)
            if kind == 'retirement_changed':
                retire.write_bytes(b'raise RuntimeError("' + CANARY.encode() + b'")')
            elif kind == 'maker_changed':
                maker.write_bytes(b'raise RuntimeError("' + CANARY.encode() + b'")')
            elif kind == 'maker_symlink':
                maker.unlink()
                maker.symlink_to(a.r.MAKER_PATH)
            elif kind == 'maker_oversize':
                with maker.open('r+b') as stream:
                    stream.truncate(a.m.LIMIT + 1)
            else:
                value['case']['retired_offer']['source']['sha256'] = '0' * 64
            with self.subTest(kind=kind), patch('builtins.compile') as compile_source:
                with self.assertRaises(a.Refusal):
                    a.historical_support(value)
                compile_source.assert_not_called()
            if maker.is_symlink():
                maker.unlink()

    def test_native_executable_bound_accepts_realistic_size_and_refuses_oversize(self):
        review = self.complete_review()
        ref = review['native']['author_executables'][0]
        path = Path(ref['path'])
        data = b'PUBLIC SYNTHETIC EXECUTABLE BYTES ' * 4096
        self.assertGreater(len(data), a.m.LIMIT)
        new_ref = f.write(path, data)
        ref.update(new_ref)
        for key, field in (('enrollment', 'native_binary_sha256'), ('native_process', 'binary_sha256')):
            value = a.read_ref(review['original'][key])
            value[field] = ref['sha256']
            review['original'][key] = f.write(Path(review['original'][key]['path']), value)
        a.validate(review, self.home, self.fixture.now)
        # Sparse fixture, rejected from stat before opening or hashing it.
        with path.open('r+b') as stream:
            stream.truncate(a.EXECUTABLE_LIMIT + 1)
        real_open = a.os.open
        def guarded_open(target, *args, **kwargs):
            self.assertNotEqual(str(target), str(path), 'oversized executable was opened')
            return real_open(target, *args, **kwargs)
        with patch.object(a.os, 'open', side_effect=guarded_open):
            with self.assertRaises(a.Refusal):
                a.validate(review, self.home, self.fixture.now)


    def test_complete_review_parser_and_natural_exit(self):
        # Only the already-qualified predecessor archive dependency is stubbed.
        # All new receipt parsers, canonical files, source bindings and economic
        # arithmetic execute against owner-only synthetic files.
        review = self.complete_review()
        original, txs = a.validate(review, self.home, self.fixture.now)
        self.assertEqual(original['case']['case_id'], self.fixture.case['case_id'])
        self.assertEqual(txs['ltc_redeem'], TX[1])
        a.validate(review, self.home, review['valid_until'] + 10000, fresh=False)
        with self.assertRaises(a.Refusal):
            a.validate(review, self.home, review['valid_until'])
        for mutate in (lambda x: x['peers']['peer-a']['engine'].update(pid=999), lambda x: x['policy'].update(ltc_confirmations=100), lambda x: x['history']['peer-b']['bids'][0].update(was_received=None), lambda x: x['history']['peer-a']['offers'][0].update(addr_from='Z' * 34), lambda x: x['native']['files'].update(**{'active-case.json': '0' * 64}), lambda x: x['residual_inventory'].update(reuse_authorized=True), lambda x: x['operator'].update(exclusive_control=False)):
            value = copy.deepcopy(review)
            mutate(value)
            with self.assertRaises(a.Refusal):
                a.validate(value, self.home, self.fixture.now)


    def test_default_check_never_invokes_operational_boundary(self):
        review = {'self_sha256': a.sha(SOURCE.read_bytes())}
        with patch.object(a.m, 'read_bytes', side_effect=lambda path, **unused: SOURCE.read_bytes() if path == SOURCE else a.canonical(review)), patch.object(a, 'validate', return_value=(self.fixture.owners, {})), patch.object(a, 'execute') as execute, patch.object(a, 'recognize') as recognize, patch.object(a, 'database_snapshot') as db, patch.object(a.r, 'native_process_paths') as census:
            result = a.run(['--review', '/public/synthetic-review.json'])
        self.assertFalse(result['network'])
        for mock in (execute, recognize, db, census):
            mock.assert_not_called()

    def test_wrong_expected_review_refuses_before_execute(self):
        review = {'self_sha256': a.sha(SOURCE.read_bytes())}
        with patch.object(a.m, 'read_bytes', side_effect=lambda path, **unused: SOURCE.read_bytes() if path == SOURCE else a.canonical(review)), patch.object(a, 'validate', return_value=(self.fixture.owners, {})), patch.object(a, 'execute') as execute:
            with self.assertRaises(a.Refusal):
                a.run(['--review', '/public/synthetic-review.json', '--execute', '--expect-review', '0' * 64])
            execute.assert_not_called()


if '--reference' in sys.argv:
    index = sys.argv.index('--reference')
    if index + 1 >= len(sys.argv):
        raise SystemExit('explicit reference directory required')
    reference = Path(sys.argv[index + 1]).resolve()
    del sys.argv[index:index + 2]
    if not (3, 11) <= sys.version_info[:2] < (3, 14):
        raise SystemExit('reference lane requires Python3.11 through3.13')
    for command, expected in ((['rev-parse', 'HEAD'], '277b46b0278f1cc76199f7e847988647a1b36e38'), (['status', '--porcelain'], '')):
        actual = subprocess.check_output(['git', '-C', str(reference), *command], stderr=subprocess.DEVNULL, timeout=5).decode().strip()
        if actual != expected:
            raise SystemExit('clean pinned BasicSwap reference required')
    pins = {'basicswap/db.py': 'fba72f320f7670f8dfe35a64e490352198576dd6d1c860c0090236d5f2d80fa0', 'basicswap/db_wallet.py': 'ec7eb5480cf6ab9b4df4b197542791218f0b2891ccc00c2ba11e65096b24d967'}
    for name, digest in pins.items():
        if a.sha((reference / name).read_bytes()) != digest:
            raise SystemExit('pinned reference schema source changed')
    sys.path.insert(0, str(reference))
    from basicswap.db import create_db_

    class ActualReferenceTests(unittest.TestCase):
        def test_actual_schema_projection_omits_keys_and_allows_terminal_history(self):
            c = sqlite3.connect(':memory:')
            create_db_(c, None)
            c.executemany('INSERT INTO kv_int(key,value) VALUES(?,?)', [('db_version', 40), ('db_data_version', 10)])
            rows, case, txs = terminal_history()
            for table, records in rows.items():
                for row in records:
                    values = [bytes.fromhex(value) if isinstance(value, str) and (name.endswith('_id') or name in ('txid', 'spend_txid')) else value for name, value in row.items()]
                    c.execute('INSERT INTO ' + table + '(' + ','.join(row) + ') VALUES(' + ','.join('?' for _ in row) + ')', values)
            c.execute('UPDATE bids SET recovered_secret=?', (CANARY.encode(),))
            c.execute('UPDATE xmr_swaps SET vkbv=?,vkbsf=?', (CANARY.encode(), CANARY.encode()))
            def authorizer(action, table, column, *unused):
                if action == sqlite3.SQLITE_READ and (column not in a.COLUMNS.get(table, ()) and (table, column) not in {('kv_int', 'key'), ('kv_int', 'value'), ('actions', ''), ('prefunded_transactions', '')}):
                    return sqlite3.SQLITE_DENY
                return sqlite3.SQLITE_OK
            c.set_authorizer(authorizer)
            projected = a.public_rows(c)
            a.history_shape(projected, 'peer-a', case, BID, OFFER, PRIOR, txs, 10000)
            a.offer_terms(projected, 'peer-a', case, OFFER)
            self.assertNotIn(CANARY, json.dumps(projected))
            self.assertEqual(projected['bids'][0]['was_received'], None)
            c.close()


if __name__ == '__main__':
    unittest.main()
