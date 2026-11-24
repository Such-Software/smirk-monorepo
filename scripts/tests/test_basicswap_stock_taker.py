#!/usr/bin/env python3
"""Public inert fixtures only; no peer, credentials, wallet or network."""
import copy
import ast
from datetime import datetime, timezone
import subprocess
import errno
import importlib.util
import json
import os
from pathlib import Path
import signal
import sqlite3
import stat
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
SOURCE = Path(__file__).resolve().parents[1] / 'control-basicswap-stock-taker.py'
spec = importlib.util.spec_from_file_location('stock_taker', SOURCE)
t = importlib.util.module_from_spec(spec)
spec.loader.exec_module(t)
OFFER, BID = 'a' * 56, 'b' * 56
CASE, REVIEW = 'c' * 64, 'd' * 64
CANARY = 'PRIVATE_CANARY_DO_NOT_REFLECT'
REFERENCE = None
OBSERVER_REFERENCE = None
if '--observer-source' in sys.argv:
    index = sys.argv.index('--observer-source')
    if index + 1 == len(sys.argv):raise SystemExit('explicit pinned observer source required')
    OBSERVER_REFERENCE = Path(sys.argv[index+1]).resolve();del sys.argv[index:index+2]
INVENTORY_REFERENCE = SOURCE.with_name('observe-basicswap-wallet-inventory.py')
if '--inventory-source' in sys.argv:
    index = sys.argv.index('--inventory-source')
    INVENTORY_REFERENCE = Path(sys.argv[index + 1]).resolve()
    del sys.argv[index:index + 2]
if '--reference' in sys.argv:
    index = sys.argv.index('--reference')
    REFERENCE = Path(sys.argv[index + 1]).resolve()
    del sys.argv[index:index + 2]


class StockAcceptReadbackTest(unittest.TestCase):
    def test_exact_five_wires_create_readback_and_never_create_acknowledgement(self):
        with tempfile.TemporaryDirectory() as directory:
            profile = Path(directory).resolve()
            db = profile / 'db.sqlite'
            con = sqlite3.connect(db)
            self.addCleanup(con.close)
            db.chmod(0o600)
            con.executescript('''
                CREATE TABLE bids (bid_id, offer_id, state, was_received, was_sent,
                                   protocol_version, created_at, expire_at, bid_addr);
                CREATE TABLE message_links (linked_id, linked_type, msg_type, active_ind,
                                            msg_sequence, msg_id, created_at);
                CREATE TABLE direct_message_routes (active_ind, network_id, smsg_addr_local, smsg_addr_remote);
            ''')
            sender = 'RemotePublicAddress'
            local = 'LocalPublicAddress'
            bid = bytes.fromhex(BID)
            con.execute('INSERT INTO bids VALUES (?,?,?,?,?,?,?,?,?)',
                        (bid, bytes.fromhex(OFFER), 30, 1, 0, 8, 150, 300, sender))
            con.execute('INSERT INTO direct_message_routes VALUES (1,3,?,?)', (local, sender))
            con.executemany('INSERT INTO message_links VALUES (?,2,13,1,?,?,200)',
                            [(bid, i, bytes([i + 1]) * 28) for i in range(5)])
            con.commit()
            helper = t.private_stock_module('lib/basicswap_ltc_accept_readback.py')
            info = db.stat()
            history = {'device': info.st_dev, 'inode': info.st_ino}
            channel = SimpleNamespace(phase='spent', observe_bid=True, review_digest=REVIEW, check=lambda: None)
            owner = SimpleNamespace(profile=profile, check=lambda: None)
            journal_data = {'accept.intent.json': {'review_sha256': REVIEW, 'path': '/json/bids/'+BID, 'body': {'accept': True}}}
            journal = SimpleNamespace(read=journal_data.__getitem__, exists=journal_data.__contains__,
                                      write=journal_data.__setitem__, uncertain=True)
            review = {'schema': 5, 'case': {'case_id': CASE, 'peer': 'peer-a', 'protocol': 8,
                      'stock_side': 'Maker', 'pairId': 'ltc-wow', 'direction': 'WowForLtc',
                      'local_messaging_address': local},
                      'action': {'operation': 'accept', 'offer_id': OFFER, 'bid_id': BID}}
            def request(method, endpoint):
                self.assertEqual((method, endpoint), ('GET','/json/bids/'+BID))
                return {'addr_from': sender, 'created_at': 150, 'expired_at': 300}
            with patch.object(t.m, 'bid_check') as check:
                args = (t.m, channel, owner, journal, review, SimpleNamespace(check=lambda: 220), request, sender, history)
                result = helper.observe(*args)
                self.assertEqual(result['bid_id'], BID)
                self.assertEqual(result['accept_readback_sha256'], t.m.sha(t.m.canonical(journal_data['accept.readback.json'])))
                self.assertNotIn('accept.receipt.json', journal_data)
                self.assertFalse(journal_data['accept.readback.json']['acknowledgementRetained'])
                check.assert_called_once()
                journal.uncertain = True
                journal_data.pop('accept.readback.json')
                con.execute('DELETE FROM message_links WHERE msg_sequence=4')
                con.commit()
                with self.assertRaises(t.m.Refusal): helper.observe(*args)
                self.assertNotIn('accept.readback.json', journal_data)
                self.assertTrue(journal.uncertain)
            con.close()


class StockBidObservationDeadlineTest(unittest.TestCase):
    def test_status_outlives_command_limit_and_preserves_absolute_case_expiry(self):
        with patch.object(t.time,'time',return_value=1000) as wall, patch.object(t.time,'monotonic',return_value=25) as mono:
            command = t.m.Deadline(1600)
            observation = t.stock_bid_observation_deadline(1600)
            wall.return_value, mono.return_value = 1091, 116
            with self.assertRaises(t.m.Refusal):
                command.check()
            self.assertEqual(observation.check(),1091)
            wall.return_value, mono.return_value = 1600, 625
            with self.assertRaises(t.m.Refusal):
                observation.check()

    def test_status_cannot_extend_past_four_monotonic_hours(self):
        with patch.object(t.time,'time',return_value=1000), patch.object(t.time,'monotonic',return_value=25) as mono:
            observation = t.stock_bid_observation_deadline(1000 + 5 * 60 * 60)
            mono.return_value = 25 + 4 * 60 * 60
            with self.assertRaises(t.m.Refusal):
                observation.check()


class PrivateP8ContinuationTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        profile = Path(directory.name).resolve()
        database = profile / 'db.sqlite'
        self.connection = sqlite3.connect(database)
        self.addCleanup(self.connection.close)
        database.chmod(0o600)
        con = self.connection
        con.executescript('''
            CREATE TABLE kv_int (key, value);
            INSERT INTO kv_int VALUES ('db_version', 42), ('db_data_version', 11);
            CREATE TABLE offers (offer_id, state, active_ind, was_sent, protocol_version,
                                 created_at, expire_at, coin_from, coin_to, bid_reversed);
            CREATE TABLE bids (bid_id, offer_id, state, active_ind, was_sent, was_received,
                               in_progress, protocol_version, created_at, expire_at);
            CREATE TABLE sentoffers (offer_id);
            CREATE TABLE xmr_offers (offer_id);
            CREATE TABLE xmr_swaps (bid_id);
        ''')
        for table in ('actions', 'transactions', 'prefunded_transactions',
                      'wallet_locked_utxos', 'wallet_pending_txs', 'automationlinks'):
            con.execute('CREATE TABLE ' + table + ' (id)')
        prior_offer, live_offer, original_bid, expired_bid, incoming_bid = (
            bytes.fromhex(value * 56) for value in '12345')
        old = (prior_offer, 4, 1, 1, 8, 1, 100, 9, 3, 1)
        live = (live_offer, 1, 1, 1, 8, 110, 500, 9, 3, 1)
        original = (original_bid, prior_offer, 21, 1, 0, 1, 0, 8, 2, 99)
        expired = (expired_bid, live_offer, 31, 1, 0, 1, None, 8, 120, 150)
        incoming = (incoming_bid, live_offer, 3, 1, 0, 1, None, 8, 160, 250)
        con.executemany('INSERT INTO offers VALUES (?,?,?,?,?,?,?,?,?,?)', (old, live))
        con.executemany('INSERT INTO bids VALUES (?,?,?,?,?,?,?,?,?,?)', (original, expired, incoming))
        for table in ('sentoffers', 'xmr_offers'):
            con.executemany('INSERT INTO ' + table + ' VALUES (?)', [(prior_offer,), (live_offer,)])
        con.executemany('INSERT INTO xmr_swaps VALUES (?)', [(original_bid,), (expired_bid,), (incoming_bid,)])
        con.commit()
        node = database.stat()
        self.channel = SimpleNamespace(check=lambda: None)
        self.owner = SimpleNamespace(check=lambda: None, profile=profile)
        self.action = {'operation':'accept', 'bid_id':incoming_bid.hex(), 'offer_id':live_offer.hex()}
        normalize = lambda row: [v.hex() if isinstance(v,bytes) else v for v in row]
        self.history = {'device':node.st_dev, 'inode':node.st_ino,
                        'rowsSha256':t.m.sha(t.m.canonical([normalize(old), normalize(original)])),
                        'expiredBidSha256':t.m.sha(t.m.canonical(normalize(expired)))}

    def check_history(self):
        t.private_p8_quiet_history(self.channel, self.owner, self.action, 200, self.history)

    def test_exact_expired_bid_allows_received_bid_with_unset_progress(self):
        self.check_history()
        self.connection.execute('UPDATE bids SET in_progress=1 WHERE bid_id=?',
                                (bytes.fromhex(self.action['bid_id']),))
        self.connection.commit()
        with self.assertRaises(t.Refusal):
            self.check_history()

    def test_exact_abandoned_bid_can_coexist_with_expired_and_current_bids(self):
        abandoned_id = '6' * 56
        row = [abandoned_id, self.action['offer_id'], 22, 1, 0, 1, 0, 8, 155, 275]
        self.history['abandonedBidSha256'] = t.m.sha(t.m.canonical(row))
        self.connection.execute('INSERT INTO bids VALUES (?,?,?,?,?,?,?,?,?,?)',
                                (bytes.fromhex(row[0]), bytes.fromhex(row[1]), *row[2:]))
        self.connection.execute('INSERT INTO xmr_swaps VALUES (?)', (bytes.fromhex(row[0]),))
        self.connection.commit()
        self.check_history()
        self.connection.execute('UPDATE bids SET in_progress=1 WHERE bid_id=?', (bytes.fromhex(row[0]),))
        self.connection.commit()
        with self.assertRaises(t.Refusal):
            self.check_history()

    def test_live_previous_bid_or_pending_transaction_refuses(self):
        self.connection.execute('UPDATE bids SET state=3 WHERE state=31')
        self.connection.commit()
        with self.assertRaises(t.Refusal):
            self.check_history()
        self.connection.execute('UPDATE bids SET state=31 WHERE state=3 AND expire_at=150')
        self.connection.execute('INSERT INTO transactions VALUES (1)')
        self.connection.commit()
        with self.assertRaises(t.Refusal):
            self.check_history()


    def test_exact_terminal_snapshot_admits_one_new_offer_and_received_bid(self):
        con = self.connection
        con.execute('UPDATE offers SET state=4, expire_at=170 WHERE state=1')
        con.execute('UPDATE bids SET state=21, in_progress=0, expire_at=180 WHERE state=3')
        con.execute('DROP TABLE transactions')
        columns = ('bid_id,tx_type,state,txid,vout,script,tx_data,chain_height,conf,spend_txid,'
                   'spend_n,block_hash,block_height,block_time,state_time,states,tx_fee')
        con.execute('CREATE TABLE transactions (' + columns + ')')
        planned_lock = (bytes.fromhex(self.action['bid_id']), 7, 1, b'x' * 32, 0, b's',
                        None, None, None, None, None, None, None, None, 160, b'u', None)
        con.execute('INSERT INTO transactions VALUES (' + ','.join('?' for _ in planned_lock) + ')', planned_lock)
        con.commit()

        normalize = lambda rows: [[v.hex() if isinstance(v, bytes) else v for v in row] for row in rows]
        snapshot = [normalize(con.execute(query).fetchall()) for query in (
            'SELECT * FROM offers ORDER BY offer_id', 'SELECT * FROM bids ORDER BY bid_id',
            'SELECT ' + columns + ' FROM transactions ORDER BY bid_id, tx_type')]
        self.history.pop('rowsSha256')
        self.history.pop('expiredBidSha256')
        self.history['terminalSnapshot'] = {'offerCount': 2, 'bidCount': 3, 'transactionCount': 1,
                                            'sha256': t.m.sha(t.m.canonical(snapshot)),
                                            'refundedOfferId28': self.action['offer_id'],
                                            'refundedBidId28': self.action['bid_id']}
        expected = {'num_sent_offers': 2, 'num_recv_bids': 3}
        self.assertEqual(t.private_p8_quiet_history(self.channel, self.owner,
                                                  {'operation': 'publish'}, 200, self.history), expected)

        new_offer, new_bid = (bytes.fromhex(value * 56) for value in '67')
        con.execute('INSERT INTO offers VALUES (?,?,?,?,?,?,?,?,?,?)',
                    (new_offer, 1, 1, 1, 8, 190, 500, 9, 3, 1))
        con.execute('INSERT INTO bids VALUES (?,?,?,?,?,?,?,?,?,?)',
                    (new_bid, new_offer, 3, 1, 0, 1, None, 8, 195, 250))
        for table, identifier in (('sentoffers', new_offer), ('xmr_offers', new_offer), ('xmr_swaps', new_bid)):
            con.execute('INSERT INTO ' + table + ' VALUES (?)', (identifier,))
        con.commit()
        self.action = {'operation': 'accept', 'offer_id': new_offer.hex(), 'bid_id': new_bid.hex()}
        self.assertEqual(t.private_p8_quiet_history(self.channel, self.owner, self.action, 200, self.history), expected)
        actual_offer = self.history['terminalSnapshot']['refundedOfferId28']
        self.history['terminalSnapshot']['refundedOfferId28'] = new_offer.hex()
        with self.assertRaises(t.Refusal):
            self.check_history()
        self.history['terminalSnapshot']['refundedOfferId28'] = actual_offer

        for update, revert in (
            ('UPDATE transactions SET state=2', 'UPDATE transactions SET state=1'),
            ("UPDATE transactions SET tx_data=X'66'", 'UPDATE transactions SET tx_data=NULL'),
            ('INSERT INTO actions VALUES (1)', 'DELETE FROM actions'),
            ('UPDATE bids SET in_progress=1 WHERE state=31', 'UPDATE bids SET in_progress=NULL WHERE state=31'),
        ):
            con.execute(update)
            con.commit()
            with self.subTest(update=update), self.assertRaises(t.Refusal):
                self.check_history()
            con.execute(revert)
            con.commit()

    def test_retained_unsigned_snapshot_only_accepts_the_bound_state22_tx_none(self):
        support = t.private_stock_module('lib/basicswap_ltc_accept_readback.py')
        refund, held = b'r' * 28, b'h' * 28
        offer, old_offer = b'o' * 28, b'p' * 28
        offers = [(offer, 4, 1, 1, 8, 90, 160, 9, 3, 1), (old_offer, 4, 1, 1, 8, 95, 165, 9, 3, 1)]
        bids = [(held, offer, 22, 1, 0, 1, 0, 8, 111, 170),
                (refund, old_offer, 21, 1, 0, 1, 0, 8, 110, 171)]
        txs = [(held, 7, 1, b'w' * 32, 0, b'x', None, None, None, None, None, None, None, None, 150, b'y', None)]
        normalize = lambda records: [[value.hex() if isinstance(value, bytes) else value for value in row] for row in records]
        connection = SimpleNamespace(execute=lambda _query: SimpleNamespace(fetchall=lambda: txs))
        digest = lambda: t.m.sha(t.m.canonical([normalize(rows) for rows in (offers, bids, txs)]))
        row_hash = t.m.sha(t.m.canonical(normalize([txs[0][1:]])[0]))
        support.C09_TERMINAL_LOCK = (held.hex(), row_hash)
        base = {'offerCount': 2, 'bidCount': 2, 'transactionCount': 1,
                'refundedOfferId28': old_offer.hex(), 'refundedBidId28': refund.hex()}
        scope = base | {'retainedUnsignedBidId28': held.hex(), 'retainedUnsignedLockRowSha256': row_hash}
        run = lambda selected: support.terminal_snapshot(t.m, t.need, connection, offers, bids, 200,
                                                         selected | {'sha256': digest()})
        self.assertEqual(run(scope), ({offer, old_offer}, {refund, held}))
        with self.assertRaises(t.Refusal):
            run(base)
        with self.assertRaises(t.Refusal):
            run(scope | {'retainedUnsignedBidId28': refund.hex()})
        initial = txs[0]
        txs[0] = (*initial[:3], b'z' * 32, *initial[4:])
        with self.assertRaises(t.Refusal):
            run(scope)
        txs[0] = initial
        bids[0] = (*bids[0][:2], 21, *bids[0][3:])
        with self.assertRaises(t.Refusal):
            run(scope)



def fixture():
    now = int(time.time())
    ref = {'path': '/public/fixture.json', 'sha256': 'e' * 64}
    review = {'schema': 1, 'operation': 'take_ltc_for_wow_once', 'self_sha256': t.m.sha(SOURCE.read_bytes()),
              'history_sha256': 'e' * 64, 'reviewed_at': now, 'valid_until': now + 3600,
              'completed': {key: dict(ref) for key in ('source', 'review', 'intent', 'completion')},
              'successor': {'case_id': CASE, 'review_id': REVIEW, 'native_peer': 'peer-a', 'root_node': {'device': '1', 'inode': '2'},
                            **{key: dict(ref) for key in ('profile', 'enrollment_intent', 'enrollment_receipt')}},
              'context': {'case_id': CASE, 'review_id': REVIEW, 'offer_id': OFFER, 'bid_id': None,
                          'peer_offer_views': {peer: {'created_at': now - 10, 'expire_at': now + 1800, 'amount_negotiable': 1} for peer in t.PEERS},
                          'fee_rates': {'ltc': 1000, 'wow': 2500}}, 'publication': dict(ref),
              'budget': {'allocation': dict(ref), 'ltc_fee_reserve_atoms': '1000', 'wow_fee_reserve_atoms': '2000'},
              'inventory': {key: dict(ref) for key in ('source', 'review', 'intent', 'completion')} | {'max_age_seconds': 600}}
    profile = {'mandate': {'side': 'Maker', 'direction': 'LtcForWow', 'valid_until': now + 3600,
                          'backend_base_url': 'https://public.invalid', 'ltc_atoms': 10000000, 'wow_atoms': 200000000000,
                          'max_ltc_fee_rate': 2000, 'max_wow_fee_rate': 5000,
                          'selected_fee_rates': {'ltc': 1000, 'wow': 2000},
                          'lock_secs': 7200, 'offer_ttl_secs': 3600, 'peer_messaging_address': 'B' * 34},
               'admission': {'valid_until': now + 3600, 'local_messaging_address': 'A' * 34},
               'walletFingerprint': 'PUBLIC-WALLET-FINGERPRINT', 'exposure': {'ltc': '12000000', 'wow': '240000000000'},
               'reviewed': {key: True for key in ('fundedReadinessReviewed', 'boundedDedicatedWalletFunding', 'recoveryBackupsVerified', 'continuousEngineSupervision', 'exactProcessSourceAndListener', 'peerNetworkAndProtocol')}}
    peers = {peer: {'engine': {'pid': index + 2}, 'supervisor': {'pid': index + 10},
                   'ltc_address_sha256': t.m.sha((peer + '-ltc').encode()), 'wow_address_sha256': t.m.sha((peer + '-wow').encode()), 'profile_node': {'device': '1', 'inode': str(index + 20)}}
             for index, peer in enumerate(t.PEERS)}
    baseline = SimpleNamespace(profile=profile, review={'peers': peers, 'original': {'publication_review': dict(ref)}, 'offer_id': '1' * 56, 'bid_id': '2' * 56}, original={'sources': {}, 'case': {'case_id': '1' * 64, 'review_id': '2' * 64}}, stock_directory=Path('/public/stock'))
    baseline.archive = SimpleNamespace(r=SimpleNamespace(directory=lambda path: t.m.no_links(path)))
    return review, baseline


def offer(review, baseline, peer):
    mandate = baseline.profile['mandate']
    sequence = ((mandate['lock_secs'] + 511) // 512) | (1 << 22)
    return [{'offer_id': OFFER, 'coin_from': 'Litecoin', 'coin_to': 'Wownero', 'swap_type': 5,
             'addr_from': 'A' * 34, 'addr_to': 'B' * 34, 'message_nets': 'nostr',
             'amount_from': t.m.decimal(str(mandate['ltc_atoms']), 8), 'min_bid_amount': t.m.decimal(str(mandate['ltc_atoms']), 8),
             'amount_to': t.m.decimal(str(mandate['wow_atoms']), 11), 'is_own_offer': peer == 'peer-a',
             'is_expired': False, 'is_revoked': False, 'rate_negotiable': False, 'is_public': False,
             'amount_negotiable': True, 'auto_accept_type': 0 if peer == 'peer-a' else None,
             'lock_time_1': sequence, 'lock_time_2': sequence, 'feerate_from': 1000, 'feerate_to': 2500,
             'local_automation_strat_id': 0, 'tracking_mode': 1, 'tracking_max_fills': 1,
             'tracking_total_budget': t.m.decimal(str(mandate['ltc_atoms']), 8), **review['context']['peer_offer_views'][peer]}]


def bid(baseline, ttl, **changes):
    now = int(time.time())
    return {'offer_id': OFFER, 'coin_from': 'Litecoin', 'coin_to': 'Wownero', 'addr_from': 'B' * 34,
            'message_nets': 'nostr', 'amt_from': t.m.decimal(str(baseline.profile['mandate']['ltc_atoms']), 8),
            'amt_to': t.m.decimal(str(baseline.profile['mandate']['wow_atoms']), 11),
            'was_sent': True, 'was_received': None, 'reverse_bid': False, 'bid_state_ind': 1,
            'created_at': now, 'expired_at': now + ttl, **changes}


def write_public(path, value):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    path.write_bytes(t.m.canonical(value)); path.chmod(0o600)
    return {'path': str(path), 'sha256': t.m.sha(path.read_bytes())}


def inventory_fixture(home, review, baseline, source=None, assemble=None):
    now = time.time()
    old = baseline.original['case']
    if source is None:
        source = home / 'observe-basicswap-wallet-inventory.py'
        source.write_bytes(b'# inert public source fixture, never executed\n'); source.chmod(0o600)
    source_ref = {'path': str(source), 'sha256': t.m.sha(source.read_bytes())}
    review['inventory']['source'] = source_ref
    iv = {'schema': 1, 'operation': 'observe_known_wallet_inventory', 'self_sha256': source_ref['sha256'], 'reviewed_at': int(now) - 20, 'valid_until': int(now) + 3600,
          'original_publication': baseline.review['original']['publication_review'], 'native': {},
          'campaign_snapshot': write_public(home / 'inventory-campaign.json', {'public_scope_only': True}),
          'offer_id': baseline.review['offer_id'], 'bid_id': baseline.review['bid_id'], 'identities': {},
          'policy': {'max_wow_scan_lag': 2, 'max_observation_span_seconds': 90},
          'operator': {'native_launches_stopped': True, 'exclusive_maintenance': True, 'known_inventory_scope_only': True}}
    rows = []
    for peer in t.PEERS:
        hashes = baseline.review['peers'][peer]
        iv['identities'][peer] = {'wow_main_address_sha256': t.m.sha((peer + '-main').encode()), 'ltc_required_address_sha256s': [hashes['ltc_address_sha256']]}
        for asset in ('LTC', 'WOW'):
            count = baseline.profile['mandate'][asset.lower() + '_atoms'] + int(review['budget'][asset.lower() + '_fee_reserve_atoms'])
            amount = count if (peer, asset) in (('peer-a', 'LTC'), ('peer-b', 'WOW')) else 0
            row = {'peer': peer, 'asset': asset, 'case_id': old['case_id'], 'review_id': old['review_id'], 'offer_id': iv['offer_id'], 'bid_id': iv['bid_id'],
                   'profile_node': hashes['profile_node'], 'database_snapshot_sha256': 'a' * 64, 'started_at': datetime.fromtimestamp(now - 10, timezone.utc).isoformat(),
                   'observed_at': datetime.fromtimestamp(now - 1, timezone.utc).isoformat(), 'financial_authority': False, 'complete_wallet_inventory': False}
            if asset == 'LTC':
                row.update(source_kind='derived_public_sql_and_pinned_electrum',
                    deposit={'source_kind': 'derived_wallet_address_external_index_zero', 'coin_type': 3, 'derivation_index': 0, 'is_internal': False, 'record_id': 1, 'address_sha256': hashes['ltc_address_sha256'], 'scripthash': 'a' * 64},
                    confirmed_atoms=str(amount), unconfirmed_delta_atoms='0', locally_reserved_atoms='0', unresolved_local_reservation_count=0,
                    pending_local_transaction_count=0, known_locally_unreserved_confirmed_atoms=str(amount), utxos=[])
            else:
                row.update(source_kind='stock_owned_main_wallet_update_assertion', main_address_sha256=iv['identities'][peer]['wow_main_address_sha256'], deposit_address_sha256=hashes['wow_address_sha256'], account_index=0,
                    unlocked_atoms=str(amount), locked_or_unavailable_atoms='0', reported_total_atoms=str(amount), daemon_bootstrap_reported=False,
                    expected_seed_reported=True, wallet_update_requested=True, current_primary_independently_checked=False)
            rows.append(row)
    campaign = {'live_ledger_checked': False, 'reservation_release': False}
    if assemble:
        result = assemble(rows, {'case': old, 'peers': baseline.review['peers'], 'campaign': campaign}, iv)
    else:
        result = {'schema': 1, 'case_id': old['case_id'], 'review_id': old['review_id'], 'offer_id': iv['offer_id'], 'bid_id': iv['bid_id'], 'source_sha256': source_ref['sha256'], 'observations': rows,
                  'campaign_snapshot': campaign, 'campaign_snapshot_sha256': iv['campaign_snapshot']['sha256'], 'stock_wow_maintenance_requested': True,
                  **dict.fromkeys(('financial_authority', 'settlement_verified', 'affordability_verified', 'successor_authorized', 'return_authorized', 'complete_wallet_inventory'), False)}
    review['inventory']['review'] = write_public(home / 'inventory-review.json', iv)
    slot = home / 'Library/Application Support' / ('Smirk-stock-wallet-inventory-' + old['case_id'])
    slot.mkdir(mode=0o700, parents=True, exist_ok=True)
    intent = {'schema': 1, 'case_id': old['case_id'], 'review_sha256': review['inventory']['review']['sha256'], 'operation': 'observe_known_wallet_inventory',
              'maintenance': {peer: 'one_GET_json_wallets_WOW' for peer in t.PEERS}, 'campaign_snapshot': iv['campaign_snapshot'], 'state': 'maintenance_may_occur_no_retry', 'financial_authority': False}
    review['inventory']['intent'] = write_public(slot / 'intent.json', intent)
    review['inventory']['completion'] = write_public(slot / 'completion.json', result)
    for peer in t.PEERS:
        write_public(slot / (peer + '.intent.json'), {'schema': 1, 'review_sha256': review['inventory']['review']['sha256'], 'peer': peer, 'path': '/json/wallets/WOW', 'state': 'maintenance_may_occur_no_retry'})
        write_public(slot / (peer + '.receipt.json'), next(row for row in rows if row['peer'] == peer and row['asset'] == 'WOW'))
    return iv, result, slot


def pending_fixture(home, review, baseline):
    iv, result, slot = inventory_fixture(home, review, baseline)
    source = home / 'pending-observer.py'
    source.write_bytes(b'# synthetic public observation producer, never imported\n')
    source.chmod(0o600)
    source_ref = {'path': str(source), 'sha256': t.m.sha(source.read_bytes())}
    proof = {'case_id': baseline.original['case']['case_id'], 'review_id': baseline.original['case']['review_id'],
             'offer_id': iv['offer_id'], 'bid_id': iv['bid_id'], 'source_sha256': 'e' * 64,
             'accepted_owner_checked': True, 'financial_authority': False,
             'observed_at': datetime.fromtimestamp(time.time() - 30, timezone.utc).isoformat(), 'ltc': []}
    observation = {'schema': 1, 'ok': True, 'mode': 'observe', 'source_sha256': source_ref['sha256'],
                   'at': datetime.now(timezone.utc).isoformat(), 'observations': [],
                   **dict.fromkeys(('financial_authority', 'availability_reconciled', 'pending_marked_confirmed', 'automatic_retry'), False)}
    baseline.review['history'] = {}
    baseline.review['policy'] = {'ltc_confirmations': 2}
    for i, peer in enumerate(t.PEERS):
        txid = str(i + 3) * 64
        row = next(row for row in result['observations'] if row['peer'] == peer and row['asset'] == 'LTC')
        # Both peers retain a real positive output. The fixture otherwise has
        # zero non-giving balance; this small change remains within exposure.
        if peer == 'peer-b':
            row['confirmed_atoms'] = '100'
        row['pending_local_transaction_count'] = 1
        row['known_locally_unreserved_confirmed_atoms'] = None
        row['utxos'] = [{'txid': txid, 'vout': i, 'height': 100 + i, 'value_atoms': row['confirmed_atoms']}]
        key = 'a_lock_spend_tx_id' if i == 0 else 'a_lock_tx_id'
        baseline.review['history'][peer] = {'xmr_swaps': [{'bid_id': iv['bid_id'], key: txid}]}
        proof['ltc'].append({'type': 'XMR_SWAP_A_LOCK_SPEND' if i == 0 else 'XMR_SWAP_A_LOCK', 'txid': txid,
                            'inclusion': {'status': 'merkle_and_scrypt_pow_verified', 'height': 100 + i, 'confirmations_from_reviewed_server_tip': 3},
                            'destination_received_atoms': row['confirmed_atoms'], 'destination_match_output_indexes': [0],
                            'output_total_atoms': str(int(row['confirmed_atoms']) + 50), 'bound_lock_output_atoms': '50', 'trade_amount_output_indexes': [0]})
        observation['observations'].append({'peer': peer, 'database_snapshot_sha256': row['database_snapshot_sha256'],
                                            'pending': [{'txid': txid, 'confirmed_at': 0}]})
    baseline.review['evidence'] = {'ltc': {'source': {'sha256': proof['source_sha256']}, 'receipt': write_public(home / 'proof.json', proof)}}
    review['inventory']['completion'] = write_public(slot / 'completion.json', result)
    observation['inventory_completion'] = review['inventory']['completion']
    review['inventory']['pending_reconciliation'] = {'source': source_ref, 'observation': write_public(home / 'pending-observation.json', observation)}
    return result, observation, proof, source_ref['sha256']


class StockTakerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='smirk-stock-taker-public-')
        self.home = Path(self.temp.name).resolve()
        (self.home / 'Library/Application Support').mkdir(mode=0o700, parents=True)
        self.review, self.baseline = fixture()

    def tearDown(self):
        self.temp.cleanup()

    def pending_check(self):
        return t.inventory_check(self.review, self.baseline, self.home)

    def test_pending_reconciliation_is_opt_in_and_does_not_change_raw_inventory(self):
        result, observation, proof, pending_sha = pending_fixture(self.home, self.review, self.baseline)
        source_sha = self.review['inventory']['source']['sha256']
        before = copy.deepcopy(result)
        with patch.object(t, 'INVENTORY_SHA', source_sha), patch.object(t, 'PENDING_OBSERVER_SHA', pending_sha):
            admitted = self.pending_check()
            self.assertEqual(admitted['reconciled_pending_available_atoms']['peer-a'], result['observations'][0]['confirmed_atoms'])
            self.assertFalse(admitted['financial_authority'])
            del self.review['inventory']['pending_reconciliation']
            with self.assertRaises(t.Refusal): self.pending_check()
        self.assertEqual(result, before)
        self.assertIsNone(result['observations'][0]['known_locally_unreserved_confirmed_atoms'])

    def test_pending_reconciliation_rejects_foreign_refund_duplicate_and_changed_snapshot(self):
        result, observation, proof, pending_sha = pending_fixture(self.home, self.review, self.baseline)
        source_sha = self.review['inventory']['source']['sha256']
        def changed_tx(v): v['observations'][0]['pending'][0]['txid'] = 'f' * 64
        def changed_snapshot(v): v['observations'][0]['database_snapshot_sha256'] = 'f' * 64
        def duplicate(v): v['observations'][0]['pending'].append(dict(v['observations'][0]['pending'][0]))
        def wrong_completion(v): v['inventory_completion'] = {'path': '/different', 'sha256': 'f' * 64}
        def authority(v): v['pending_marked_confirmed'] = True
        def future(v): v['at'] = datetime.fromtimestamp(time.time()+100, timezone.utc).isoformat()
        with patch.object(t, 'INVENTORY_SHA', source_sha), patch.object(t, 'PENDING_OBSERVER_SHA', pending_sha):
            for mutate in (changed_tx, changed_snapshot, duplicate, wrong_completion, authority, future):
                with self.subTest(mutate=mutate.__name__):
                    value = copy.deepcopy(observation); mutate(value)
                    self.review['inventory']['pending_reconciliation']['observation'] = write_public(self.home/'pending-observation.json', value)
                    with self.assertRaises(t.Refusal): self.pending_check()

    def test_pending_reconciliation_requires_actual_archived_inclusion_not_peer_terminal(self):
        result, observation, proof, pending_sha = pending_fixture(self.home, self.review, self.baseline)
        source_sha = self.review['inventory']['source']['sha256']
        with patch.object(t, 'INVENTORY_SHA', source_sha), patch.object(t, 'PENDING_OBSERVER_SHA', pending_sha):
            for field, value in (('status', 'peer_terminal'), ('height', 0), ('confirmations_from_reviewed_server_tip', 1)):
                altered = copy.deepcopy(proof); altered['ltc'][0]['inclusion'][field] = value
                self.baseline.review['evidence']['ltc']['receipt'] = write_public(self.home/'proof.json', altered)
                with self.assertRaises(t.Refusal): self.pending_check()

    def test_pending_reconciliation_rejects_changed_fresh_utxo_and_unresolved_reservations(self):
        result, observation, proof, pending_sha = pending_fixture(self.home, self.review, self.baseline)
        source_sha = self.review['inventory']['source']['sha256']
        mutations = [lambda r: r['utxos'][0].update(height=0), lambda r: r['utxos'][0].update(height=999),
                     lambda r: r['utxos'][0].update(txid='f'*64), lambda r: r['utxos'][0].update(value_atoms='1'),
                     lambda r: r['utxos'].append(dict(r['utxos'][0])), lambda r: r.update(unresolved_local_reservation_count=1),
                     lambda r: r.update(unconfirmed_delta_atoms='1'), lambda r: r.update(pending_local_transaction_count=True)]
        with patch.object(t, 'INVENTORY_SHA', source_sha), patch.object(t, 'PENDING_OBSERVER_SHA', pending_sha):
            for mutate in mutations:
                altered = copy.deepcopy(result); mutate(altered['observations'][0])
                self.review['inventory']['completion'] = write_public(Path(self.review['inventory']['completion']['path']), altered)
                observation['inventory_completion'] = self.review['inventory']['completion']
                self.review['inventory']['pending_reconciliation']['observation'] = write_public(self.home/'pending-observation.json', observation)
                with self.assertRaises(t.Refusal): self.pending_check()

    def test_pending_reconciliation_still_obeys_original_inventory_age_and_caps(self):
        result, observation, proof, pending_sha = pending_fixture(self.home, self.review, self.baseline)
        source_sha = self.review['inventory']['source']['sha256']
        with patch.object(t, 'INVENTORY_SHA', source_sha), patch.object(t, 'PENDING_OBSERVER_SHA', pending_sha):
            with self.assertRaises(t.Refusal):
                t.inventory_check(self.review, self.baseline, self.home, now=time.time()+601)
            self.baseline.profile['exposure']['ltc'] = '1'
            with self.assertRaises(t.Refusal): self.pending_check()

    def journal(self):
        return t.TakeJournal(CASE, 'e' * 64, self.home)

    def take(self, journal, post_error=None, response=None, bid_changes=None, ready=None, deadline=None):
        calls, bodies = [], []
        def get(peer, method, path):
            calls.append((peer, method, path))
            return offer(self.review, self.baseline, peer) if '/offers/' in path else bid(self.baseline, bodies[0]['valid_for_seconds'], **(bid_changes or {}))
        def post(body):
            calls.append(('peer-b', 'POST', '/json/bids/new'))
            bodies.append(body)
            if post_error:
                raise post_error
            return {'bid_id': BID} if response is None else response
        result = t.execute_action(self.review, self.baseline, journal,
                                  {peer: lambda method, path, peer=peer: get(peer, method, path) for peer in t.PEERS},
                                  post, ready or (lambda *_: None), deadline or t.m.Deadline(self.review['valid_until']))
        return result, calls, bodies

    def test_default_check_has_no_auth_database_journal_or_network(self):
        path = self.home / 'review.json'
        path.write_bytes(t.m.canonical(self.review)); path.chmod(0o600)
        with patch.object(t, 'load_inputs', return_value=(object(), self.baseline)), patch.object(t, 'TakeJournal', side_effect=AssertionError('journal')), patch.object(t, 'prepare_runtime', side_effect=AssertionError('runtime')):
            result = t.run(['--review', str(path)])
        self.assertEqual(result['mode'], 'check')
        for key in ('private_auth_read', 'http_requested', 'database_read', 'durable_state_changed', 'financial_authority'):
            self.assertFalse(result[key])

    def test_invalid_review_and_execute_digest_refuse_before_support(self):
        path = self.home / 'review.json'
        for change in ({'operation': 'accept'}, {'schema': True}, {'valid_until': 1}, {'context': self.review['context'] | {'bid_id': BID}}):
            path.write_bytes(t.m.canonical(self.review | change)); path.chmod(0o600)
            with patch.object(t, 'load_inputs', side_effect=AssertionError('support')), self.assertRaises(t.Refusal):
                t.run(['--review', str(path)])
        path.write_bytes(t.m.canonical(self.review))
        with patch.object(t, 'load_inputs', side_effect=AssertionError('support')), self.assertRaises(t.Refusal):
            t.run(['--review', str(path), '--execute', '--expect-review', '0' * 64])

    def test_one_post_after_durable_exact_intent_is_acknowledgement_only(self):
        journal = self.journal()
        try:
            def ready(stage, context):
                self.assertIn(stage, ('new_offer_only', 'new_sent_bid'))
                if stage == 'new_sent_bid':
                    self.assertEqual(context['bid_id'], BID)
                    self.assertTrue((journal.path / 'take.intent.json').exists())
                    self.assertFalse((journal.path / 'take.receipt.json').exists())
            result, calls, bodies = self.take(journal, ready=ready)
            self.assertEqual(sum(method == 'POST' for _, method, _ in calls), 1)
            self.assertEqual(set(bodies[0]), {'offer_id', 'addr_from', 'amount_from', 'amount_to', 'valid_for_seconds'})
            intent = journal.read('take.intent.json')
            self.assertEqual(intent['body'], bodies[0])
            self.assertEqual(intent['state'], 'submission_may_occur')
            self.assertEqual(intent['body_sha256'], t.m.sha(t.m.canonical(bodies[0])))
            self.assertFalse(result['settlement_verified'])
            self.assertFalse(result['maker_receipt_verified'])
            self.assertEqual(journal.read('take.receipt.json')['bid_id'], BID)
            with self.assertRaises(t.Refusal):
                t.execute_action(self.review, self.baseline, journal, {}, lambda *_: self.fail('POST'), lambda *_: self.fail('HTTP'), t.m.Deadline(self.review['valid_until']))
        finally:
            journal.close()
        with self.assertRaises(t.Refusal):
            self.journal()

    def test_unknown_post_and_unexpected_ack_freeze_without_receipt_or_replay(self):
        for index, kwargs in enumerate(({'post_error': TimeoutError(CANARY)}, {'response': {}}, {'response': {'bid_id': BID, 'extra': CANARY}},
                                         *({'bid_changes': {'bid_state_ind': state}} for state in (3, 5, 8, 23, 34)))):
            self.home = Path(self.temp.name).resolve() / str(index)
            (self.home / 'Library/Application Support').mkdir(mode=0o700, parents=True)
            journal = self.journal()
            try:
                with self.assertRaises(Exception):
                    self.take(journal, **kwargs)
                self.assertTrue(journal.exists('take.intent.json'))
                self.assertFalse(journal.exists('take.receipt.json'))
            finally:
                journal.close()
            self.assertTrue((journal.path / 'author.lease').exists())
            with self.assertRaises(t.Refusal):
                self.journal()

    def test_fsync_failure_prevents_post(self):
        journal = self.journal()
        original = journal.write
        try:
            def fail(name, value):
                if name == 'take.intent.json':
                    raise OSError(errno.EIO, CANARY)
                return original(name, value)
            with patch.object(journal, 'write', fail), self.assertRaises(OSError):
                self.take(journal)
            self.assertFalse(journal.exists('take.receipt.json'))
        finally:
            journal.close()
        self.assertTrue((journal.path / 'author.lease').exists())

    def test_offer_policy_peer_rates_own_and_nullable_remote_automation(self):
        now = int(time.time())
        for peer in t.PEERS:
            raw = offer(self.review, self.baseline, peer)
            t.offer_check(raw, peer, self.baseline, self.review['context'], now)
            for change in ({'addr_from': 'X' * 34}, {'addr_to': 'X' * 34}, {'amount_from': '0.20000000'},
                           {'auto_accept_type': 1}, {'feerate_from': 999}, {'feerate_to': 6000},
                           {'created_at': now}, {'is_own_offer': peer != 'peer-a'}, {'rate_negotiable': True}, {'message_nets': 'smsg'}):
                with self.assertRaises(t.Refusal):
                    t.offer_check([raw[0] | change], peer, self.baseline, self.review['context'], now)
            if peer == 'peer-a':
                with self.assertRaises(t.Refusal):
                    t.offer_check([raw[0] | {'auto_accept_type': None}], peer, self.baseline, self.review['context'], now)
            else:
                missing = dict(raw[0]); del missing['auto_accept_type']
                with self.assertRaises(t.Refusal):
                    t.offer_check([missing], peer, self.baseline, self.review['context'], now)

    def test_bid_exact_economics_identity_role_ttl_and_state(self):
        body = {'valid_for_seconds': 600}
        raw = bid(self.baseline, 600)
        t.bid_check(raw, BID, self.baseline, self.review['context'], body, int(time.time()))
        for key in ('was_sent', 'was_received'):
            missing = dict(raw); del missing[key]
            with self.assertRaises(t.Refusal):
                t.bid_check(missing, BID, self.baseline, self.review['context'], body, int(time.time()))
        for change in ({'was_sent': None}, {'was_received': True}, {'reverse_bid': True}, {'addr_from': 'X' * 34},
                       {'offer_id': 'f' * 56}, {'amt_to': '3.00000000000'}, {'expired_at': int(time.time()) + 601}):
            with self.assertRaises(t.Refusal):
                t.bid_check(raw | change, BID, self.baseline, self.review['context'], body, int(time.time()))

    def test_deadline_after_durable_intent_prevents_post_without_replay(self):
        journal = self.journal()
        deadline = t.m.Deadline(self.review['valid_until'])
        original = journal.begin_take
        def expire(body):
            original(body)
            deadline.end = time.monotonic() - 1
        try:
            requests = {peer: lambda *_args, peer=peer: offer(self.review, self.baseline, peer) for peer in t.PEERS}
            with patch.object(journal, 'begin_take', expire), self.assertRaises(t.Refusal):
                t.execute_action(self.review, self.baseline, journal, requests, lambda _: self.fail('POST after expiry'), lambda *_: None, deadline)
            self.assertTrue(journal.exists('take.intent.json'))
            self.assertFalse(journal.exists('take.receipt.json'))
        finally:
            journal.close()
        self.assertTrue((journal.path / 'author.lease').exists())

    def test_inventory_execution_deadline_does_not_shorten_bid_ttl(self):
        journal = self.journal()
        deadline = t.m.Deadline(self.review['valid_until'])
        financial_until = deadline.valid_until
        t.bound_inventory_deadline(deadline, time.time() + 30)
        self.assertEqual(deadline.valid_until, financial_until)
        self.assertLessEqual(deadline.end, time.monotonic() + 30)
        try:
            _, _, bodies = self.take(journal, deadline=deadline)
            # The bid retains the full reviewed remaining offer lifetime, not
            # the short local inventory/command execution time bound.
            self.assertGreaterEqual(bodies[0]['valid_for_seconds'], 600)
            self.assertGreater(bodies[0]['valid_for_seconds'], 30)
        finally:
            journal.close()

    def test_actual_generated_sent_bid_preserves_nullable_inactive_role(self):
        generated = t.m.decode((SOURCE.parents[1] / 'crates/basicswap-desktop-engine/tests/fixtures/stock-bid-roles.json').read_bytes())
        raw = generated['roles']['Taker']['wire']
        self.assertIsNone(raw['was_received'])
        context = self.review['context'] | {'offer_id': raw['offer_id']}
        self.baseline.profile['mandate']['peer_messaging_address'] = raw['addr_from']
        t.bid_check(raw, generated['roles']['Taker']['bid_id'], self.baseline, context, {'valid_for_seconds': 3600}, 1001)
        with self.assertRaises(t.Refusal):
            t.bid_check(raw | {'was_sent': None}, BID, self.baseline, context, {'valid_for_seconds': 3600}, 1001)

    def test_readiness_has_no_wallet_endpoints_and_preserves_history_process_network_checks(self):
        histories = {'num_sent_offers': 2, 'num_sent_bids': 1, 'num_recv_bids': 1}
        owners = {peer: SimpleNamespace(**self.baseline.review['peers'][peer], check=lambda: None) for peer in t.PEERS}
        replies = {peer: {'/json': dict(histories, network='mainnet', num_network_offers=1, num_sent_active_offers=int(peer == 'peer-a'), num_swapping=0, num_watched_outputs=0, num_sent_active_bids=0, num_recv_active_bids=0, num_available_bids=0),
                         '/json/updatestatus': {'current_version': '0.19.0'}, '/json/networks': [{'type': 'nostr'}]} for peer in t.PEERS}
        for peer in t.PEERS: replies[peer]['/json']['num_sent_offers'] += int(peer == 'peer-a')
        checked = []
        h = SimpleNamespace(snapshot=lambda _base, peer: checked.append(('snapshot', peer)) or {'public': True},
                            check_delta=lambda _base, peer, stage, rows, context: checked.append((stage, peer)) or {'historical_counts': histories.copy()})
        projection = {'enabled': True, 'active': True, 'key_pending_restart': False, 'restart_required': False, 'relays_receiving': 1, 'relays': [{'connected': True, 'receiving': True}]}
        observer = SimpleNamespace(project_networks=lambda *_: projection)
        def check():
            requests = {peer: lambda method, path, peer=peer: replies[peer][path] for peer in t.PEERS}
            t.readiness(self.review, self.baseline, h, owners, requests, observer, {'relays': ['ws://127.0.0.1:1234']}, 'new_offer_only', self.review['context'])
        check()
        for peer in t.PEERS: self.assertIn(('new_offer_only', peer), checked)
        for peer, path, change in (
            ('peer-a', '/json', {'num_swapping': 1}), ('peer-a', '/json', {'num_watched_outputs': 1}),
            ('peer-b', '/json', {'num_sent_bids': 2}), ('peer-b', '/json', {'num_network_offers': 2}),
            ('peer-b', '/json/updatestatus', {'current_version': 'unknown'})):
            old = replies[peer][path]; replies[peer][path] = old | change
            try:
                with self.assertRaises(t.Refusal): check()
            finally: replies[peer][path] = old
        with patch.dict(projection, {'active': False}), self.assertRaises(t.Refusal): check()
        with patch.object(h, 'check_delta', side_effect=t.Refusal('history_changed')), self.assertRaises(t.Refusal): check()
        owners['peer-b'].engine = {'pid': 100}
        with self.assertRaises(t.Refusal): check()

    def test_public_causes_never_reflect_untrusted_messages(self):
        for error in (RuntimeError(CANARY), OSError(errno.EACCES, CANARY), t.Refusal(CANARY), t.Refusal('untrusted_lowercase_marker')):
            self.assertNotIn(CANARY, t.public_cause(error))
            self.assertNotIn('untrusted_lowercase_marker', t.public_cause(error))
        self.assertIn('eacces', t.public_cause(OSError(errno.EACCES, CANARY)))

    def test_replaced_lease_refuses_and_cleanup_keeps_replacement(self):
        journal = self.journal()
        lease = journal.path / 'author.lease'
        lease.rename(journal.path / 'retained-original.lease')
        lease.write_bytes(t.m.canonical({'pid': os.getpid()})); lease.chmod(0o600)
        inode = lease.stat().st_ino
        with self.assertRaises(t.Refusal):
            self.take(journal)
        with self.assertRaises(t.Refusal):
            journal.close()
        self.assertEqual(lease.stat().st_ino, inode)


class PostTransportTests(unittest.TestCase):
    def test_owned_socket_precedes_auth_and_each_write_rechecks_current_binding(self):
        events = []
        class Connection:
            def __init__(self, host, port, timeout):
                self.sock = None
                self.auto_open = 1
                self.host = host
                self.port = port
            def connect(self):
                events.append('connect'); self.sock = object()
            def send(self, data):
                events.append('bytes')
            def request(self, method, path, body, headers):
                self_outer.assertEqual((method, path), ('POST', '/json/bids/new'))
                self_outer.assertEqual(self.auto_open, 0)
                self_outer.assertEqual(self.host, '127.0.0.1')
                self.send(b'public-header-fixture'); self.send(body)
            def getresponse(self):
                return SimpleNamespace(status=200, getheader=lambda *_: 'application/json', read=lambda *_: t.m.canonical({'bid_id': BID}))
            def close(self):
                events.append('close')
        self_outer = self
        body = {'offer_id': OFFER, 'addr_from': 'B' * 34, 'amount_from': '0.10000000', 'amount_to': '2.00000000000', 'valid_for_seconds': 600}
        owner = SimpleNamespace(port=12345, connected=lambda _: events.append('owned'), check=lambda: events.append('owner-check'))
        auth = lambda: events.append('auth') or 'PUBLIC INVALID AUTH MARKER'
        prior = signal.getsignal(signal.SIGALRM)
        with patch.object(t.http.client, 'HTTPConnection', Connection):
            result = t.post_bid(owner, auth, t.m.Deadline(int(time.time()) + 3600), body, lambda: events.append('current'))
        self.assertEqual(result['bid_id'], BID)
        self.assertLess(events.index('owned'), events.index('auth'))
        self.assertLess(events.index('auth'), events.index('bytes'))
        for index, event in enumerate(events):
            if event == 'bytes':
                self.assertEqual(events[index - 2:index], ['current', 'owner-check'])
        self.assertEqual(signal.getsignal(signal.SIGALRM), prior)
        self.assertEqual(signal.getitimer(signal.ITIMER_REAL), (0.0, 0.0))
        events.clear()
        def deny(_):
            events.append('denied')
            raise t.Refusal('connected_engine_ownership_unknown')
        owner.connected = deny
        with patch.object(t.http.client, 'HTTPConnection', Connection), self.assertRaises(t.Refusal):
            t.post_bid(owner, auth, t.m.Deadline(int(time.time()) + 3600), body, lambda: None)
        self.assertNotIn('auth', events)
        self.assertNotIn('bytes', events)
        owner.connected = lambda _: events.append('owned')
        for invalidation in ('profile', 'source', 'lease', 'expiry'):
            events.clear()
            def current():
                events.append('current')
                if 'auth' in events:
                    raise t.Refusal('synthetic_' + invalidation + '_changed')
            with patch.object(t.http.client, 'HTTPConnection', Connection), self.assertRaises(t.Refusal):
                t.post_bid(owner, auth, t.m.Deadline(int(time.time()) + 3600), body, current)
            self.assertIn('auth', events)
            self.assertNotIn('bytes', events)

    def test_expiry_during_owner_check_stops_before_application_bytes(self):
        events = []
        deadline = t.m.Deadline(int(time.time()) + 3600)
        class Connection:
            def __init__(self, *_args, **_kwargs): self.sock = None
            def connect(self): self.sock = object()
            def request(self, *_args, **_kwargs): self.send(b'PUBLIC')
            def send(self, _): events.append('bytes')
            def close(self): pass
        def check_owner():
            if 'auth' in events: deadline.end = time.monotonic() - 1
        owner = SimpleNamespace(port=12345, connected=lambda _: None, check=check_owner)
        body = {'offer_id': OFFER, 'addr_from': 'B' * 34, 'amount_from': '0.10000000', 'amount_to': '2.00000000000', 'valid_for_seconds': 600}
        with patch.object(t.http.client, 'HTTPConnection', Connection), self.assertRaises(t.Refusal):
            t.post_bid(owner, lambda: events.append('auth') or 'PUBLIC', deadline, body, lambda: None)
        self.assertNotIn('bytes', events)

    def test_http_refusals_are_bounded_do_not_follow_or_reflect_payload(self):
        events = []
        status, content_type, payload = 200, 'application/json', b'{}'
        class Connection:
            def __init__(self, *_args, **_kwargs): self.sock = None
            def connect(self): events.append('connect'); self.sock = object()
            def request(self, *_args, **_kwargs): self.send(b'PUBLIC')
            def send(self, _): events.append('bytes')
            def getresponse(self):
                return SimpleNamespace(status=status, getheader=lambda *_: content_type, read=lambda size: payload[:size])
            def close(self): events.append('close')
        owner = SimpleNamespace(port=12345, connected=lambda _: None, check=lambda: None)
        body = {'offer_id': OFFER, 'addr_from': 'B' * 34, 'amount_from': '0.10000000', 'amount_to': '2.00000000000', 'valid_for_seconds': 600}
        for status, content_type, payload in (
            (302, 'text/html', CANARY.encode()), (503, 'application/json', CANARY.encode()),
            (200, 'text/html', CANARY.encode()), (200, 'application/json', b'x' * (t.m.LIMIT + 1)),
            (200, 'application/json', b'{"bid_id":"a","bid_id":"b"}'),
            (200, 'application/json', t.m.canonical({'error': CANARY})),
            (200, 'application/json', t.m.canonical({'error': 'Fee rate too high, 10000 > 4000, electrum_default'}))):
            events.clear()
            with patch.object(t.http.client, 'HTTPConnection', Connection):
                try:
                    t.post_bid(owner, lambda: 'PUBLIC', t.m.Deadline(int(time.time()) + 3600), body, lambda: None)
                except Exception as error:
                    cause = t.public_cause(error)
                else: self.fail('invalid response admitted')
            self.assertNotIn(CANARY, cause)
            if status != 200: self.assertIn(str(status), cause)
            if b'Fee rate too high' in payload: self.assertIn('stock_fee_rate_too_high', cause)
            self.assertEqual(events.count('connect'), 1)
            self.assertEqual(events[-1], 'close')

    def test_extra_or_wrong_body_fields_refuse_before_connection(self):
        body = {'offer_id': OFFER, 'addr_from': 'B' * 34, 'amount_from': '0.10000000', 'amount_to': '2.00000000000', 'valid_for_seconds': 600}
        for change in ({'bypass_fee_checks': True}, {'offer_id': 'x'}, {'amount_from': '1e-8'}, {'amount_from': '0.00000000'}, {'offer_id': '0' * 56}, {'addr_from': '-1'}, {'valid_for_seconds': 1}):
            with patch.object(t.http.client, 'HTTPConnection', side_effect=AssertionError('connection')), self.assertRaises(t.Refusal):
                t.post_bid(None, None, t.m.Deadline(int(time.time()) + 3600), body | change, lambda: None)


class InventoryConsumerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='smirk-taker-inventory-public-')
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name).resolve()
        self.review, self.baseline = fixture()
        self.iv, self.result, self.slot = inventory_fixture(self.home, self.review, self.baseline)
        self.enterContext(patch.object(t, 'INVENTORY_SHA', self.review['inventory']['source']['sha256']))

    def check(self, result=None):
        if result is not None:
            self.review['inventory']['completion'] = write_public(self.slot / 'completion.json', result)
            for peer in t.PEERS:
                row = next((row for row in result['observations'] if row.get('peer') == peer and row.get('asset') == 'WOW'), None)
                if row: write_public(self.slot / (peer + '.receipt.json'), row)
        return t.inventory_check(self.review, self.baseline, self.home)

    def test_exact_four_scoped_rows_are_not_financial_or_complete_inventory_authority(self):
        value = self.check()
        self.assertFalse(value['financial_authority'])
        self.assertFalse(value['complete_wallet_inventory'])
        self.assertEqual(value['observed_totals']['ltc'], self.baseline.profile['mandate']['ltc_atoms'] + 1000)
        self.assertEqual(value['observed_totals']['wow'], self.baseline.profile['mandate']['wow_atoms'] + 2000)
        self.assertNotEqual(self.review['successor']['case_id'], self.result['case_id'])

    def test_every_pair_age_scope_and_identity_are_required(self):
        now = time.time()
        for pair in ((peer, asset) for peer in t.PEERS for asset in ('LTC', 'WOW')):
            for change in ({'case_id': CASE}, {'profile_node': {'device': '1', 'inode': '999'}},
                           {'started_at': datetime.fromtimestamp(now - 601, timezone.utc).isoformat()},
                           {'observed_at': datetime.fromtimestamp(now + 100, timezone.utc).isoformat()},
                           {'financial_authority': True}, {'complete_wallet_inventory': True}):
                result = copy.deepcopy(self.result)
                next(row for row in result['observations'] if (row['peer'], row['asset']) == pair).update(change)
                with self.subTest(pair=pair, fields=list(change)), self.assertRaises(t.Refusal): self.check(result)
        for peer, asset, change in (
            ('peer-a', 'LTC', {'deposit': {'source_kind': 'cached_kv'}}),
            ('peer-b', 'LTC', {'known_locally_unreserved_confirmed_atoms': None}),
            ('peer-b', 'WOW', {'main_address_sha256': 'f' * 64}), ('peer-a', 'WOW', {'deposit_address_sha256': 'f' * 64})):
            result = copy.deepcopy(self.result)
            next(row for row in result['observations'] if (row['peer'], row['asset']) == (peer, asset)).update(change)
            with self.assertRaises(t.Refusal): self.check(result)
        result = copy.deepcopy(self.result); result['observations'][1] = result['observations'][0]
        with self.assertRaises(t.Refusal): self.check(result)
        self.review['inventory']['max_age_seconds'] = 3601
        with self.assertRaises(t.Refusal): self.check(self.result)

    def test_pending_unknown_reservations_and_locked_gross_excess_refuse(self):
        for change in ({'unconfirmed_delta_atoms': '1'}, {'pending_local_transaction_count': 1}, {'unresolved_local_reservation_count': 1},
                       {'known_locally_unreserved_confirmed_atoms': None}, {'known_locally_unreserved_confirmed_atoms': '0', 'locally_reserved_atoms': '10001000'},
                       {'utxos': [{'height': 0}]}, {'locally_reserved_atoms': '1'}):
            result = copy.deepcopy(self.result)
            next(row for row in result['observations'] if row['peer'] == 'peer-a' and row['asset'] == 'LTC').update(change)
            with self.assertRaises(t.Refusal): self.check(result)
        result = copy.deepcopy(self.result)
        row = next(row for row in result['observations'] if row['peer'] == 'peer-b' and row['asset'] == 'WOW')
        # Unlocked giving funds still suffice; gross including locked exceeds cap.
        gross = int(self.baseline.profile['exposure']['wow']) + 1
        row['reported_total_atoms'] = str(gross)
        row['locked_or_unavailable_atoms'] = str(gross - int(row['unlocked_atoms']))
        with self.assertRaises(t.Refusal): self.check(result)
        result = copy.deepcopy(self.result)
        row = next(row for row in result['observations'] if row['peer'] == 'peer-b' and row['asset'] == 'LTC')
        row.update(confirmed_atoms='2000000', known_locally_unreserved_confirmed_atoms='2000000')
        # Residual opposite-peer capital remains in the new-case gross cap.
        with self.assertRaises(t.Refusal): self.check(result)

    def test_source_intent_completion_and_peer_receipts_are_exactly_linked(self):
        bad = copy.deepcopy(self.review)
        bad['inventory']['source']['sha256'] = 'f' * 64
        with self.assertRaises(t.Refusal): t.inventory_check(bad, self.baseline, self.home)
        original_intent = (self.slot / 'intent.json').read_bytes()
        for change in ({'review_sha256': 'f' * 64}, {'case_id': CASE}, {'financial_authority': True}):
            intent = t.m.decode(original_intent) | change
            self.review['inventory']['intent'] = write_public(self.slot / 'intent.json', intent)
            with self.assertRaises(t.Refusal): self.check()
        (self.slot / 'intent.json').write_bytes(original_intent)
        self.review['inventory']['intent']['sha256'] = t.m.sha(original_intent)
        for change in ({'case_id': CASE}, {'source_sha256': 'f' * 64}, {'successor_authorized': True}):
            with self.assertRaises(t.Refusal): self.check(self.result | change)
        self.check(self.result)
        write_public(self.slot / 'peer-a.receipt.json', {'foreign': True})
        with self.assertRaises(t.Refusal): self.check()
        self.check(self.result)
        write_public(self.slot / 'extra.json', {'foreign': True})
        with self.assertRaises(t.Refusal): self.check()

    def test_producer_authority_window_policy_and_operator_flags_remain_exact(self):
        for change in ({'valid_until': self.iv['reviewed_at'] + 1},
                       {'operator': self.iv['operator'] | {'exclusive_maintenance': False}},
                       {'operator': self.iv['operator'] | {'native_launches_stopped': 1}},
                       {'policy': self.iv['policy'] | {'max_wow_scan_lag': 3}},
                       {'policy': self.iv['policy'] | {'max_observation_span_seconds': 91}}):
            iv = self.iv | change
            self.review['inventory']['review'] = write_public(self.home / 'inventory-review.json', iv)
            digest = self.review['inventory']['review']['sha256']
            intent = t.m.decode((self.slot / 'intent.json').read_bytes()) | {'review_sha256': digest}
            self.review['inventory']['intent'] = write_public(self.slot / 'intent.json', intent)
            for peer in t.PEERS:
                value = t.m.decode((self.slot / (peer + '.intent.json')).read_bytes()) | {'review_sha256': digest}
                write_public(self.slot / (peer + '.intent.json'), value)
            with self.assertRaises(t.Refusal): self.check()
        # A successfully completed observation can outlive its producer review,
        # while remaining inside the separately reviewed consumer age bound.
        start = min(t.inventory_time(row['started_at']) for row in self.result['observations'])
        end = max(t.inventory_time(row['observed_at']) for row in self.result['observations'])
        iv = self.iv | {'valid_until': int(end) + 1}
        self.review['inventory']['review'] = write_public(self.home / 'inventory-review.json', iv)
        digest = self.review['inventory']['review']['sha256']
        intent = t.m.decode((self.slot / 'intent.json').read_bytes()) | {'review_sha256': digest}
        self.review['inventory']['intent'] = write_public(self.slot / 'intent.json', intent)
        for peer in t.PEERS:
            value = t.m.decode((self.slot / (peer + '.intent.json')).read_bytes()) | {'review_sha256': digest}
            write_public(self.slot / (peer + '.intent.json'), value)
        t.inventory_check(self.review, self.baseline, self.home, max(time.time(), iv['valid_until'] + 1))
        self.assertLess(start, end)

    def test_elapsed_file_reads_and_clock_rollback_are_rechecked_at_end(self):
        original = t.referenced
        for elapsed in (700, -1):
            clock = [time.time()]
            def read(ref, private=True):
                value = original(ref, private=private)
                if ref == self.review['inventory']['completion']: clock[0] += elapsed
                return value
            with patch.object(t.time, 'time', side_effect=lambda: clock[0]), patch.object(t, 'referenced', side_effect=read), self.assertRaises(t.Refusal):
                t.inventory_check(self.review, self.baseline, self.home)

    def test_owner_delay_after_inventory_check_hits_monotonic_send_deadline(self):
        events, clock = [], [100.0]
        class Connection:
            def __init__(self, *_args, **_kwargs): self.sock = None
            def connect(self): self.sock = object()
            def request(self, *_args, **_kwargs): self.send(b'PUBLIC')
            def send(self, _): events.append('bytes')
            def close(self): pass
        def owner_check():
            events.append('owner')
            if events.count('owner') == 2: clock[0] += 31
        owner = SimpleNamespace(port=12345, connected=lambda _: None, check=owner_check)
        body = {'offer_id': OFFER, 'addr_from': 'B' * 34, 'amount_from': '0.10000000', 'amount_to': '2.00000000000', 'valid_for_seconds': 600}
        self.review['inventory']['max_age_seconds'] = 40
        with patch.object(t.time, 'monotonic', side_effect=lambda: clock[0]):
            deadline = t.m.Deadline(int(time.time()) + 3600)
            financial_until = deadline.valid_until
            def current():
                proof = t.inventory_check(self.review, self.baseline, self.home)
                t.bound_inventory_deadline(deadline, proof['expires_at'])
            with patch.object(t.http.client, 'HTTPConnection', Connection), self.assertRaises(t.Refusal):
                t.post_bid(owner, lambda: events.append('auth') or 'PUBLIC', deadline, body, current)
            self.assertEqual(deadline.valid_until, financial_until)
        self.assertIn('auth', events)
        self.assertEqual(events.count('owner'), 2)
        self.assertNotIn('bytes', events)

    def test_inventory_age_is_rechecked_after_auth_before_request_bytes(self):
        self.review['inventory']['max_age_seconds'] = 15
        events, clock = [], [time.time()]
        class Connection:
            def __init__(self, *_args, **_kwargs): self.sock = None
            def connect(self): self.sock = object()
            def request(self, *_args, **_kwargs): self.send(b'PUBLIC')
            def send(self, _): events.append('bytes')
            def close(self): pass
        def auth():
            events.append('auth'); clock[0] += 30
            return 'PUBLIC'
        owner = SimpleNamespace(port=12345, connected=lambda _: None, check=lambda: None)
        body = {'offer_id': OFFER, 'addr_from': 'B' * 34, 'amount_from': '0.10000000', 'amount_to': '2.00000000000', 'valid_for_seconds': 600}
        with patch.object(t.http.client, 'HTTPConnection', Connection), self.assertRaises(t.Refusal):
            t.post_bid(owner, auth, t.m.Deadline(int(time.time()) + 3600), body, lambda: t.inventory_check(self.review, self.baseline, self.home, clock[0]))
        self.assertIn('auth', events)
        self.assertNotIn('bytes', events)


class HistoryIntegrationTests(unittest.TestCase):
    def test_real_completed_history_and_distinct_enrollment_bind_offline_check(self):
        fixture_path = SOURCE.parent / 'tests/test_basicswap_completed_history.py'
        spec = importlib.util.spec_from_file_location('stock_taker_history_fixture', fixture_path)
        f = importlib.util.module_from_spec(spec); spec.loader.exec_module(f)
        fx = f.HistoryTests('test_new_root_does_not_rebind_or_resume_archived_case')
        fx.setUp()
        self.addCleanup(fx.doCleanups)
        review, _ = fixture()
        review['successor'] = fx.successor
        review['completed'] = fx.refs
        review['context'] = fx.context
        review['history_sha256'] = t.HISTORY_SHA
        review['reviewed_at'], review['valid_until'] = fx.now, fx.now + 1800
        fx.profile['walletFingerprint'] = 'PUBLIC-SYNTHETIC-ENROLLED-WALLET'
        fx.profile['exposure'] = {'ltc': '100000', 'wow': '60000000000'}
        fx.profile['reviewed'] = fixture()[1].profile['reviewed']
        fx.save_successor()
        publication = {'caseId': f.CASE, 'reviewId': f.REVIEW, 'offerId': f.OFFER, 'side': 'maker', 'control': 'authoring', 'network': 'mainnet',
                       'backend': fx.profile['mandate']['backend_base_url'], 'walletFingerprint': fx.profile['walletFingerprint'],
                       'peerAddress': fx.profile['mandate']['peer_messaging_address'], 'give': {'assetId': 'ltc', 'atoms': '60000'},
                       'receive': {'assetId': 'wow', 'atoms': '50000000000'}, 'exposure': fx.profile['exposure'],
                       'feeRateLimits': {coin: str(fx.profile['mandate']['max_' + coin + '_fee_rate']) for coin in ('ltc', 'wow')},
                       'selectedFeeRates': {coin: str(fx.profile['mandate']['selected_fee_rates'][coin]) for coin in ('ltc', 'wow')},
                       'validUntil': fx.profile['mandate']['valid_until'], 'admissionValidUntil': fx.profile['admission']['valid_until']}
        review['publication'] = f.f.f.write(fx.home / 'maker-publication.json', publication)
        review['budget']['allocation'] = f.f.f.write(fx.home / 'new-case-allocation.json', {'reviewed_public_test_evidence': True, 'financial_authority': False})
        iv, _, _ = inventory_fixture(fx.home, review, f.h.load_completed(fx.refs, fx.successor, fx.home))
        self.enterContext(patch.object(t, 'INVENTORY_SHA', review['inventory']['source']['sha256']))
        path = fx.home / 'taker-review.json'
        f.f.f.write(path, review)
        with patch.object(t.m, 'load_module', return_value=f.h), patch.object(t.pwd, 'getpwuid', return_value=SimpleNamespace(pw_dir=str(fx.home))), patch.object(t, 'TakeJournal', side_effect=AssertionError('journal opened')), patch.object(t, 'prepare_runtime', side_effect=AssertionError('runtime opened')):
            result = t.run(['--review', str(path)])
            self.assertEqual(result['mode'], 'check')
            self.assertFalse(result['database_read'])
            self.assertFalse(result['private_auth_read'])
            for change in ({'offerId': 'f' * 56}, {'walletFingerprint': 'foreign'}, {'side': 'taker'}, {'bidId': BID}, {'selectedFeeRates': {'ltc': '1', 'wow': '1'}}, {'validUntil': review['valid_until'] + 1}, {'backend': 'https://foreign.invalid'}, {'exposure': {'ltc': '100001', 'wow': '60000000000'}}):
                review['publication'] = f.f.f.write(fx.home / 'maker-publication.json', publication | change)
                f.f.f.write(path, review)
                with self.assertRaises(t.Refusal): t.run(['--review', str(path)])
        # Actual current-binding closure uses only disposable files here. In a
        # live invocation its accepted-owner transport would follow these checks.
        review['publication'] = f.f.f.write(fx.home / 'maker-publication.json', publication)
        baseline = f.h.load_completed(fx.refs, fx.successor, fx.home)
        sources = baseline.original['sources']
        helper = SimpleNamespace(Refusal=type('LifecycleRefusal', (Exception,), {}), check=lambda _: None,
                                 validate_retained_config=lambda *_: self.fail('auth preflight'), read_private=lambda *_: self.fail('auth read'))
        observer = SimpleNamespace(Refusal=type('OwnerRefusal', (Exception,), {}), HELPER_SHA=sources['helper_sha256'], PLAN_SHA=sources['stock_plan_sha256'],
                                   ConnectedOwner=lambda _helper, _plan, peer, _pid: fx.fx.fixture.owners[peer])
        journal = t.TakeJournal(f.CASE, t.m.sha(t.m.canonical(review)), fx.home)
        try:
            with patch.object(t.m, 'load_module', side_effect=lambda name, _path: helper if name == 'stock_taker_lifecycle' else observer), patch.object(t.pwd, 'getpwuid', return_value=SimpleNamespace(pw_dir=str(fx.home))):
                requests, _, _, _ = t.prepare_runtime(review, baseline, f.h, journal)
                with patch.object(t.m, 'exchange', return_value={'public': True}) as http:
                    self.assertEqual(requests['peer-a']('GET', '/json'), {'public': True})
                    self.assertEqual(http.call_count, 1)
                    for peer in t.PEERS:
                        with self.assertRaises(t.Refusal): requests[peer]('GET', '/json/wallets/WOW')
                    self.assertEqual(http.call_count, 1)
                old_id = baseline.original['case']['case_id']
                checkpoint = fx.archive / ('case-' + old_id) / 'checkpoint'
                paths = [fx.root / 'active-case.json', checkpoint, journal.path / 'binding.json', Path(review['inventory']['completion']['path'])]
                for changed in paths:
                    raw = changed.read_bytes()
                    try:
                        changed.write_bytes(t.m.canonical(journal.binding | {'review_sha256': 'f' * 64}) if changed.name == 'binding.json' else raw + b' ')
                        with patch.object(t.m, 'exchange', side_effect=AssertionError('HTTP after binding changed')), self.assertRaises((t.Refusal, f.h.Refusal)):
                            requests['peer-a']('GET', '/json')
                    finally:
                        changed.write_bytes(raw)
        finally:
            journal.close()
        self.assertFalse((journal.path / 'take.intent.json').exists())


class ReferenceTests(unittest.TestCase):
    def test_actual_router_form_parser_and_stock_persistence(self):
        generator = SOURCE.with_name('generate-basicswap-bid-role-fixtures.py')
        # Keep the generator's permanent memory-only and network audit hook in its own process.
        subprocess.run([sys.executable, '-B', str(generator), '--reference', str(REFERENCE), '--check'],
                       check=True, timeout=60)
        fixture_path = SOURCE.parents[1] / 'crates/basicswap-desktop-engine/tests/fixtures/stock-bid-roles.json'
        actual = t.m.decode(fixture_path.read_bytes())
        # The pinned producer records zero at publish, but no production caller
        # invokes its confirmation updater. This is a cache defect, not evidence
        # of failed broadcast; only the separate inclusion/UTXO proof can admit it.
        wallet_tree = ast.parse((REFERENCE / 'basicswap/wallet_manager.py').read_text())
        manager = next(n for n in wallet_tree.body if isinstance(n, ast.ClassDef) and n.name == 'WalletManager')
        add = next(n for n in manager.body if isinstance(n, ast.FunctionDef) and n.name == 'addPendingTx')
        self.assertTrue(any(isinstance(n, ast.Assign) and isinstance(n.value, ast.Constant) and n.value.value == 0
                            and any(isinstance(v, ast.Attribute) and v.attr == 'confirmed_at' for v in n.targets)
                            for n in ast.walk(add)))
        for path in (REFERENCE / 'basicswap').rglob('*.py'):
            tree = ast.parse(path.read_text())
            self.assertFalse(any(isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
                                 and n.func.attr == 'markTxConfirmed' for n in ast.walk(tree)), str(path.relative_to(REFERENCE)))
        raw = INVENTORY_REFERENCE.read_bytes()
        self.assertEqual(t.m.sha(raw), t.INVENTORY_SHA)
        nodes = [node for node in ast.parse(raw).body if isinstance(node, ast.FunctionDef) and node.name in ('assemble', 'timestamp')]
        namespace = {'need': t.need, 'datetime': datetime, 'time': time, 'PEERS': t.PEERS, 'ASSETS': ('LTC', 'WOW'), 'Refusal': t.Refusal}
        exec(compile(ast.Module(body=nodes, type_ignores=[]), str(INVENTORY_REFERENCE), 'exec'), namespace)
        with tempfile.TemporaryDirectory(prefix='smirk-real-inventory-consumer-public-') as folder:
            home = Path(folder).resolve(); iv_review, iv_baseline = fixture()
            inventory_fixture(home, iv_review, iv_baseline, INVENTORY_REFERENCE, namespace['assemble'])
            t.inventory_check(iv_review, iv_baseline, home)
        sys.path.insert(0, str(REFERENCE))
        self.addCleanup(sys.path.remove, str(REFERENCE))
        from basicswap import js_server
        from basicswap.basicswap_util import SwapTypes
        from basicswap.chainparams import Coins
        from basicswap.util import make_int, format_amount
        review, baseline = fixture()
        captured = []
        class Coin:
            def __init__(self, places): self.places = places
            def exp(self): return self.places
            def make_int(self, value, r=0): return make_int(value, self.places, r=r)
            def format_amount(self, value): return format_amount(value, self.places)
        class Client:
            debug = False
            def checkSystemStatus(self): captured.append('status')
            def getOffer(self, selected):
                self_outer.assertEqual(selected.hex(), OFFER)
                return SimpleNamespace(coin_from=Coins.LTC, coin_to=Coins.WOW, swap_type=SwapTypes.XMR_SWAP)
            def ci(self, coin): return Coin(8 if coin == Coins.LTC else 11)
            def is_reverse_ads_bid(self, *_): return False
            def postXmrBid(self, selected, amount, **kwargs):
                captured.append((selected, amount, kwargs))
                return bytes.fromhex(BID)
            def postBid(self, *_args, **_kwargs): raise AssertionError('wrong protocol')
        self_outer = self
        handler = SimpleNamespace(server=SimpleNamespace(swap_client=Client()), path='/json/bids/new')
        body = {'offer_id': OFFER, 'addr_from': baseline.profile['mandate']['peer_messaging_address'], 'amount_from': '0.10000000', 'amount_to': '2.00000000000', 'valid_for_seconds': 600}
        with patch('socket.socket', side_effect=AssertionError('network prohibited')):
            route = js_server.js_url_to_function(['', 'json', 'bids', 'new'])
            self.assertIs(route, js_server.js_bids)
            result = t.m.decode(route(handler, ['', 'json', 'bids', 'new'], t.m.canonical(body), True))
        self.assertEqual(result, {'bid_id': BID})
        self.assertEqual(captured[0], 'status')
        self.assertEqual(captured[1], (bytes.fromhex(OFFER), 10000000, {'addr_send_from': body['addr_from'], 'extra_options': {'valid_for_seconds': 600, 'amount_to': 200000000000}}))
        raw = actual['roles']['Taker']['wire']
        baseline.profile['mandate']['peer_messaging_address'] = raw['addr_from']
        t.bid_check(raw, actual['roles']['Taker']['bid_id'], baseline, review['context'] | {'offer_id': raw['offer_id']}, {'valid_for_seconds': 3600}, 1001)


class Mv3TakerTests(unittest.TestCase):
    def context(self):
        spec = importlib.util.spec_from_file_location('public_mv3_inspector_fixture', SOURCE.parent / 'tests/test_inspect_basicswap_stock_follower.py')
        fixture_module = importlib.util.module_from_spec(spec); spec.loader.exec_module(fixture_module)
        case = fixture_module.mv3_case()
        helper = fixture_module.p
        proposal = case['proposal']
        offer = {'offer_id':case['offer']['offerId28'],'coin_from':'Litecoin','coin_to':'Wownero','swap_type':5,'message_nets':'nostr',
          'addr_from':helper.stock_smsg_address(case['offer']['sender33']),'addr_to':helper.stock_smsg_address(case['discoveryRecipient33']),
          'is_public':True,'is_own_offer':False,'is_expired':False,'is_revoked':False,'rate_negotiable':False,'amount_negotiable':False,'auto_accept_type':None,
          'amount_from':t.m.decimal(proposal['amount_from'],8),'min_bid_amount':t.m.decimal(proposal['amount_from'],8),'amount_to':t.m.decimal(proposal['amount_to'],11),
          'lock_time_1':((172800+511)//512)|(1<<22),'lock_time_2':((172800+511)//512)|(1<<22),
          'feerate_from':int(proposal['fee_from']),'feerate_to':int(proposal['fee_to']),'created_at':1000,'expire_at':4600}
        return {'case':case,'module':helper,'inventory':{'database':{'local_smsg_address':'public-local'}}},offer

    def test_current_preparation_binds_inventory_age_before_any_send(self):
        clock=[1000.0];events=[]
        with tempfile.TemporaryDirectory(prefix='smirk-public-current-age-') as folder:
            root=Path(folder);file=root/'public.json';file.write_text('{}');file.chmod(0o600)
            ref={'path':str(file),'sha256':t.m.sha(file.read_bytes())}
            helper=SimpleNamespace(check=lambda _:None,read_private=lambda *_:events.append('auth'),validate_retained_config=lambda *_:None)
            observer=SimpleNamespace(HELPER_SHA='public',PLAN_SHA=ref['sha256'],ConnectedOwner=lambda *_:SimpleNamespace(engine={'pid':123},supervisor={},check=lambda:None))
            public=SimpleNamespace(SUPPORT={'lifecycle':'public'},support_modules=lambda _: {'lifecycle':helper,'observer':observer},identity=lambda node:(node.st_dev,node.st_ino))
            review={'source_sha256':t.m.sha(SOURCE.read_bytes()),'valid_until':4600,'stock':{'plan':ref,'engine':{'pid':123},'supervisor':{},'configuration_complete':ref},'sources':{},'history':{'e655_completion':ref},'campaign_snapshot':ref}
            context={'case':{'relayUrls':[]},'review':review,'module':public,'inputs':{'plan':{'relays':[]},'additional_refs':[]},'inventory':{'database':{}},'inventory_module':object(),'inventory_expires_at':1002}
            with patch.object(t.sys,'platform','darwin'),patch.object(t.resource,'getrlimit',return_value=(0,0)),patch.object(t.time,'time',side_effect=lambda:clock[0]),patch.object(t.time,'monotonic',side_effect=lambda:clock[0]),patch.object(t.http.client,'HTTPConnection',side_effect=AssertionError('no connection')):
                _,post,_,deadline=t.prepare_mv3_runtime(context,object())
                self.assertEqual(deadline.valid_until,4600);self.assertLessEqual(deadline.end,1002)
                clock[0]=1003
                body={'offer_id':OFFER,'addr_from':'B'*34,'amount_from':'0.00101000','amount_to':'0.10000000000','valid_for_seconds':600}
                with self.assertRaises(t.Refusal):post(body)
                self.assertEqual(events,[])

    def test_real_distinct_inventory_guard_and_numeric_sqlite_cause_survive(self):
        helper_name='smirk_historical_stock_fixture'
        if helper_name not in sys.modules:
            spec=importlib.util.spec_from_file_location(helper_name,Path(__file__).with_name('historical_stock_fixture.py'))
            helper=importlib.util.module_from_spec(spec);sys.modules[helper_name]=helper;spec.loader.exec_module(helper)
        source=sys.modules[helper_name].historical_source('control-basicswap-stock-taker.py')
        spec=importlib.util.spec_from_file_location('historical_taker_projection',source)
        historical=importlib.util.module_from_spec(spec);spec.loader.exec_module(historical)
        module=historical.mv3_inventory_module();public=module.mv3_stock_module()
        self.assertIsNot(module.Refusal,historical.Refusal)
        for code in ('stock_pending_work_present','sqlite_5'):
            error=module.Refusal(code)
            self.assertEqual(historical.public_cause(error),code)
        class Refusal(Exception):pass
        self.assertNotIn(CANARY,historical.public_cause(Refusal(CANARY)))
        self.assertNotEqual(historical.public_cause(Refusal('stock_pending_work_present')),'stock_pending_work_present')
        self.assertNotEqual(module.mv3_failure_cause(module.Refusal('sqlite_99999999999')),'sqlite_99999999999')


    def test_public_discovery_and_actual_lock_are_required(self):
        context,offer=self.context(); self.assertEqual(t.mv3_offer_check([offer],context,1001),4600)
        for key,value in [('is_public',False),('is_own_offer',True),('addr_from',offer['addr_to']),('lock_time_1',172800),('feerate_to',True)]:
            changed=copy.deepcopy(offer);changed[key]=value
            with self.assertRaises(t.Refusal):t.mv3_offer_check([changed],context,1001)

    def test_durable_attempt_precedes_single_post_and_unknown_never_rearms(self):
        context,offer=self.context();events=[]
        class Journal:
            attempted=False
            def exists(self,name):return self.attempted and name=='take.intent.json'
            def begin_take(self,body):self.attempted=True;events.append('intent')
            def finish_take(self,*args):raise AssertionError('unknown must not complete')
        journal=Journal()
        class Deadline:
            valid_until=4600
            def check(self):return 1001
            def narrow(self,value):self.valid_until=min(self.valid_until,value)
        def post(body):
            self.assertTrue(journal.attempted);events.append('post');raise RuntimeError(CANARY)
        for attempt in range(2):
            with self.assertRaises((RuntimeError,t.Refusal)):
                t.execute_mv3_once(context,journal,lambda *_:[offer],post,lambda *_:None,Deadline())
        self.assertEqual(events,['intent','post'])

    def test_current_execution_pin_never_aliases_historical_bytes(self):
        actual=t.m.sha(INVENTORY_REFERENCE.read_bytes())
        self.assertEqual(actual,t.INVENTORY_SHA);self.assertNotEqual(actual,t.LEGACY_INVENTORY_SHA)
        t.qualified_inventory_source({'path':str(INVENTORY_REFERENCE),'sha256':actual})
        with self.assertRaises(t.Refusal):t.qualified_inventory_source({'path':str(INVENTORY_REFERENCE),'sha256':t.LEGACY_INVENTORY_SHA})

    def test_standalone_current_execute_refuses_before_transport(self):
        with tempfile.TemporaryDirectory(prefix='smirk-public-closed-current-') as folder:
            path=Path(folder)/'review.json';raw=t.m.canonical({'schema':2});path.write_bytes(raw);path.chmod(0o600)
            with patch.object(t,'mv3_take_context',return_value={}),patch.object(t,'prepare_mv3_runtime',side_effect=AssertionError('transport prohibited')):
                with self.assertRaises(t.Refusal):t.run(['--review',str(path),'--execute','--expect-review',t.m.sha(raw)])


class OwnedStockChildTests(unittest.TestCase):
    def test_actual_launcher_snapshot_survives_both_owned_channel_reads(self):
        parent = SOURCE.parents[1] / 'packages/e2e/scripts/basicswap-native-mainnet-leader.mjs'
        node = SimpleNamespace(st_mode=stat.S_IFSOCK | 0o600, st_uid=os.getuid(), st_dev=1, st_ino=2)
        channel_os = SimpleNamespace(
            getppid=lambda: 123, getsid=lambda _: os.getpid(), getpid=os.getpid,
            getuid=os.getuid, fstat=lambda _: node,
        )
        with (
            patch.object(t.sys, 'platform', 'darwin'),
            patch.object(t, 'os', channel_os),
            patch.object(t.select, 'select', return_value=([], [], [])),
            patch.object(t.OwnedStockChannel, 'observe_parent', return_value=('fixed-parent',)),
            patch.object(t.OwnedStockChannel, 'send'),
            patch.object(t.OwnedStockChannel, 'receive'),
        ):
            channel = t.OwnedStockChannel(Path('/owned/review.json'), REVIEW, CASE, 'inspect')
            self.assertEqual(channel.parent_source_digest, t.m.sha(parent.read_bytes()))
            channel.check()

    def test_actual_parent_command_refuses_wrong_entry_or_extra_arguments(self):
        channel=object.__new__(t.OwnedStockChannel);channel.parent=123
        channel.parent_source=SOURCE.parents[1]/'packages/e2e/scripts/basicswap-native-mainnet-leader.mjs'
        channel.review_path=Path('/owned/public-review.json');channel.review_digest='a'*64
        command=f"/owned/node {channel.parent_source} --review {channel.review_path} --expect-review {channel.review_digest}"
        result=SimpleNamespace(returncode=0,stdout=(str(os.getuid())+' Mon Oct 26 12:00:00 2026 '+command).encode())
        with patch.object(t.os,'getppid',return_value=123),patch.object(t.subprocess,'run',return_value=result):
            original=channel.observe_parent();self.assertEqual(original[-1][-1],channel.review_digest)
            for changed in [command+' --role anything',command.replace(str(channel.parent_source),'/foreign/entry.mjs'),command.replace('/owned/node','/owned/python')]:
                result.stdout=(str(os.getuid())+' Mon Oct 26 12:00:00 2026 '+changed).encode()
                with self.assertRaises(t.Refusal):channel.observe_parent()

    def test_private_parent_commands_bind_operation_and_review(self):
        channel=object.__new__(t.OwnedStockChannel);channel.parent=123
        channel.parent_source=SOURCE.parents[1]/'packages/e2e/scripts/basicswap-native-mainnet-leader.mjs'
        channel.review_path=Path('/owned/public-review.json');channel.review_digest='a'*64
        prefix=f"{os.getuid()} Mon Oct 26 12:00:00 2026 /owned/node {channel.parent_source}"
        review=f"--review {channel.review_path} --expect-review {channel.review_digest}"
        result=SimpleNamespace(returncode=0,stdout=b'')
        with patch.object(t.os,'getppid',return_value=123),patch.object(t.subprocess,'run',return_value=result):
            for operation,flag in [('publish','--private-p8-publish'),('accept','--private-p8-session')]:
                valid=f"{prefix} {flag} --pair ltc-wow {review}"
                channel.operation=operation
                result.stdout=valid.encode()
                self.assertEqual(channel.observe_parent()[-1][-1],channel.review_digest)
                for changed in (valid.replace('ltc-wow','unknown'), valid.replace(channel.review_digest,'b'*64), valid+' --extra'):
                    result.stdout=changed.encode()
                    with self.assertRaises(t.Refusal):channel.observe_parent()
                channel.operation='inspect'
                result.stdout=valid.encode()
                with self.assertRaises(t.Refusal):channel.observe_parent()

    def test_actual_channel_claims_one_boundary_and_refuses_duplicate_or_eof(self):
        channel=object.__new__(t.OwnedStockChannel);channel.review_digest='a'*64;channel.case32='b'*64;channel.phase='ready';channel.operation=None
        events=[];channel.check=lambda:events.append('check');channel.send=lambda value:events.append(value['phase'])
        channel.receive=lambda phase,digest:events.append(phase)
        with tempfile.TemporaryDirectory(dir=SOURCE.parent/'tests',prefix='owned-public-intent-') as folder:
            root=Path(folder);file=root/'take.intent.json';raw=t.m.canonical({'state':'submission_may_occur'});file.write_bytes(raw);file.chmod(0o600)
            journal=SimpleNamespace(path=root,take_intent_digest=t.m.sha(raw))
            channel.before_post(journal);self.assertEqual(channel.phase,'spent')
            with self.assertRaises(t.Refusal):channel.before_post(journal)
            self.assertEqual(events.count('pre-post'),1);self.assertEqual(events.count('go'),1)
        channel.buffer=b'';channel.bytes=0
        with patch.object(t.select,'select',return_value=([4],[],[])),patch.object(t.os,'read',return_value=b''):
            with self.assertRaises(t.Refusal):t.OwnedStockChannel.receive(channel,'go','c'*64)
        duplicate=t.m.canonical({'schema':1,'phase':'go','case32':channel.case32,'reviewSha256':channel.review_digest,'intentDigest32':'c'*64})+b'\n'
        with patch.object(t.select,'select',return_value=([4],[],[])),patch.object(t.os,'read',return_value=duplicate*2):
            with self.assertRaises(t.Refusal):t.OwnedStockChannel.receive(channel,'go','c'*64)

    def exercise_entry(self,unknown=False,cleanup_failure=False,known_primary=False,publication_failure=False):
        context,offer=Mv3TakerTests().context();context['inventory']['database']['local_smsg_address']='B'*34
        original_channel=t.OwnedStockChannel;events=[];frames=[];primary=t.Refusal('fixed_parent_revoked')if known_primary else RuntimeError('public synthetic unknown acknowledgement');cleanup=RuntimeError('public synthetic channel retirement');publication=RuntimeError('public synthetic publication failure')
        self_outer=self
        class Channel:
            before_post=original_channel.before_post
            complete=original_channel.complete
            def __init__(self,path,digest,case):self.operation=None;self.phase='ready';self.fd_open=True;self.case32=case;self.review_digest=digest;events.append('bound')
            def check(self):events.append('parent-current')
            def send(self,value):
                self_outer.assertTrue(self.fd_open);events.append(value['phase'])
                if publication_failure and value['phase']=='failure':raise publication
                frames.append(value)
            def receive(self,phase,digest):events.append(phase)
            def close(self):
                self.fd_open=False;events.append('channel-close')
                if cleanup_failure:raise cleanup
        class Deadline:
            valid_until=4600
            def check(self):return 1001
            def narrow(self,n):self.valid_until=min(self.valid_until,n)
        with tempfile.TemporaryDirectory(dir=SOURCE.parent/'tests',prefix='owned-public-child-') as folder:
            home=Path(folder);(home/'Library'/'Application Support').mkdir(parents=True,mode=0o700);(home/'Library').chmod(0o700)
            review=home/'review.json';raw=t.m.canonical({'schema':2});review.write_bytes(raw);review.chmod(0o600)
            journal_path=home/'Library'/'Application Support'/('Smirk-stock-taker-'+context['case']['case32'])
            def request(method,path):
                if '/offers/'in path:return [offer]
                return {'offer_id':context['case']['offer']['offerId28'],'coin_from':'Litecoin','coin_to':'Wownero','addr_from':'B'*34,'message_nets':'nostr','was_sent':True,'was_received':False,'reverse_bid':False,'bid_state_ind':1,'amt_from':offer['amount_from'],'amt_to':offer['amount_to'],'created_at':1001,'expired_at':4600}
            def post(body):
                self.assertTrue((journal_path/'take.intent.json').is_file());self.assertIn('go',events);events.append('POST')
                if unknown:raise primary
                return {'bid_id':'c'*56}
            with patch.object(t.sys,'platform','darwin'),patch.object(t.resource,'getrlimit',return_value=(0,0)),patch.object(t,'mv3_take_context',return_value=context),patch.object(t,'OwnedStockChannel',Channel),patch.object(t,'_MV3_PARENT_CHANNEL',None),patch.object(t.pwd,'getpwuid',return_value=SimpleNamespace(pw_dir=str(home))),patch.object(t,'prepare_mv3_runtime',return_value=(request,post,lambda *_:None,Deadline())):
                if unknown or cleanup_failure:
                    with self.assertRaises(t.OwnedStockRetirement) as caught:t.run_owned_mv3_child(['--owned-mv3-child',str(review),'--expect-review',t.m.sha(raw)])
                    if unknown:self.assertIs(caught.exception.primary,primary)
                    if cleanup_failure:self.assertIn(cleanup,caught.exception.cleanup)
                    if publication_failure:self.assertIn(publication,caught.exception.cleanup)
                else:
                    result=t.run_owned_mv3_child(['--owned-mv3-child',str(review),'--expect-review',t.m.sha(raw)]);self.assertFalse(result['financial_authority'])
                self.assertEqual(events.count('POST'),1);self.assertEqual(events.count('pre-post'),1);self.assertIn('channel-close',events)
                self.assertTrue((journal_path/'take.intent.json').exists())
                if unknown:self.assertFalse((journal_path/'take.receipt.json').exists())
                with self.assertRaises((t.OwnedStockRetirement,t.Refusal)):t.run_owned_mv3_child(['--owned-mv3-child',str(review),'--expect-review',t.m.sha(raw)])
                self.assertEqual(events.count('POST'),1)
        return events,frames

    def test_actual_private_entry_failure_is_published_before_owned_channel_closes(self):
        events,frames=self.exercise_entry(unknown=True,known_primary=True)
        self.assertLess(events.index('failure'),events.index('channel-close'))
        frame=next(value for value in frames if value['phase']=='failure')
        self.assertEqual(frame['cause'],'fixed_parent_revoked');self.assertFalse(frame['cleanupFailed'])

    def test_actual_entry_publication_failure_still_retires_and_preserves_first(self):
        events,frames=self.exercise_entry(unknown=True,known_primary=True,publication_failure=True)
        self.assertLess(events.index('failure'),events.index('channel-close'));self.assertFalse(any(value['phase']=='failure'for value in frames))

    def test_actual_final_failure_projection_keeps_unknown_first_and_known_cleanup_separate(self):
        unknown=object();known=t.Refusal('fixed_parent_revoked')
        frame=t.owned_child_failure_frame(True,unknown,[known])
        self.assertNotEqual(frame['cause'],'fixed_parent_revoked');self.assertTrue(frame['cleanupFailed'])

    def test_actual_private_entry_uses_real_journal_and_existing_one_post_body(self):self.exercise_entry()
    def test_actual_private_entry_unknown_post_preserves_primary_and_never_rearms(self):self.exercise_entry(unknown=True)
    def test_actual_private_entry_keeps_primary_separate_from_cleanup(self):self.exercise_entry(unknown=True,cleanup_failure=True)


if not REFERENCE:
    del ReferenceTests

class RelayRootIdentityTests(unittest.TestCase):
    def test_empty_root_matches_only_same_exact_authority_and_preserves_inputs(self):
        for original,actual in [(['ws://127.0.0.1:48767'],['ws://127.0.0.1:48767/']),
                                (['wss://relay.example'],['wss://relay.example/']),
                                (['wss://relay.example/a'],['wss://relay.example/a']),
                                (['ws://[::1]:48767'],['ws://[::1]:48767/'])]:
            saved=copy.deepcopy((original,actual))
            self.assertTrue(t.mv3_relay_urls_match(original,actual))
            self.assertEqual((original,actual),saved)
        for other in ['wss://127.0.0.1:48767/','ws://127.0.0.1:48768/','ws://localhost:48767/',
                      'ws://127.0.0.1:48767/path','ws://127.0.0.1:48767/?q=1','ws://127.0.0.1:48767/#x',
                      'ws://127.0.0.1:48767/?','ws://127.0.0.1:48767/#','ws://user@127.0.0.1:48767/',
                      'ws://127.0.0.1:48767/%2f','ws://127.0.0.1:48767//','WS://127.0.0.1:48767/',
                      'ws://127.0.0.1:48767/\n','ws://127.0.0.1:48767/\\other']:
            self.assertFalse(t.mv3_relay_urls_match(['ws://127.0.0.1:48767'],[other]))
        for original,actual in [(['wss://relay.example/a'],['wss://relay.example/a/']),
                                (['wss://relay.example'],['wss://relay.example:443/']),
                                (['wss://Relay.example'],['wss://relay.example/']),
                                (['wss://one.example','wss://two.example'],['wss://two.example/','wss://one.example/'])]:
            self.assertFalse(t.mv3_relay_urls_match(original,actual))

    def test_actual_runtime_checks_owner_and_root_equivalence_before_any_transport(self):
        class ReachedOwner(Exception):pass
        for actual,accepted in [('ws://127.0.0.1:48767/',True),('ws://127.0.0.1:48768/',False)]:
            plan={'relays':['ws://127.0.0.1:48767']}
            stock={'plan':{'sha256':'b'*64},'engine':{'pid':17}}
            helper=SimpleNamespace(check=lambda selected:self.assertIs(selected,plan))
            observer=SimpleNamespace(HELPER_SHA='a'*64,PLAN_SHA='b'*64,ConnectedOwner=lambda *args:None)
            public=SimpleNamespace(SUPPORT={'lifecycle':'a'*64},support_modules=lambda inputs:{'lifecycle':helper,'observer':observer})
            context={'review':{'stock':stock},'module':public,'inputs':{'plan':plan},'case':{'relayUrls':[actual]}}
            saved=copy.deepcopy(plan)
            with patch.object(t.sys,'platform','darwin'),patch.object(t.resource,'getrlimit',return_value=(0,0)),patch.object(observer,'ConnectedOwner',side_effect=ReachedOwner)as owner:
                if accepted:
                    with self.assertRaises(ReachedOwner):t.prepare_mv3_runtime(context,object())
                    owner.assert_called_once()
                else:
                    with self.assertRaises(t.Refusal)as caught:t.prepare_mv3_runtime(context,object())
                    self.assertEqual(t.public_cause(caught.exception),'original_stock_owner_or_relays_changed')
                    owner.assert_not_called()
                self.assertEqual(plan,saved)
                observer.HELPER_SHA='c'*64
                owner.reset_mock()
                with self.assertRaises(t.Refusal):t.prepare_mv3_runtime(context,object())
                owner.assert_not_called()


if OBSERVER_REFERENCE is not None:
    class RegisteredObserverTests(unittest.TestCase):
        def test_actual_registered_connected_owner_namespace_survives_both_boundaries(self):
            inventory=t.mv3_inventory_module();public=inventory.mv3_stock_module()
            raw=OBSERVER_REFERENCE.read_bytes();self.assertEqual(t.m.sha(raw),public.SUPPORT['observer'])
            module=public.support_modules({'sources':{'observer':(raw,OBSERVER_REFERENCE)}})['observer']
            with self.assertRaises(module.Refusal) as caught:
                module.ConnectedOwner(None,None,'peer-b',False)
            error=caught.exception;expected=public.cause(error)
            self.assertNotEqual(expected,'passive_result_unknown')
            self.assertEqual(inventory.mv3_failure_cause(error),expected)
            self.assertEqual(t.public_cause(error),expected)
            class Refusal(Exception):pass
            self.assertNotEqual(t.public_cause(Refusal(expected)),expected)
            unknown=object()
            with self.assertRaises(inventory.Mv3InventoryRetirement) as retired:
                with patch.object(inventory.os,'close',side_effect=[inventory.Refusal('stock_pending_work_present'),None]):
                    inventory.finish_mv3_slot(SimpleNamespace(fd=123,parent_fd=456),True,unknown)
            self.assertIs(retired.exception.primary,unknown)
            self.assertNotEqual(t.public_cause(retired.exception.primary),expected)


if __name__ == '__main__':
    unittest.main()
