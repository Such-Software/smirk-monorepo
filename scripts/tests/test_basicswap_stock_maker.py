#!/usr/bin/env python3
"""Fundless public fixtures only; no process metadata, HTTP or credentials."""
import copy
import errno
import importlib.util
import json
import os
import sys
from pathlib import Path
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / 'control-basicswap-stock-maker.py'
spec = importlib.util.spec_from_file_location('stock_maker', SOURCE)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
OFFER, BID = 'a' * 56, 'b' * 56


def fixture(directory):
    return {'schema': 2, 'sources': {name: '1' * 64 for name in ('self_sha256', 'observer_sha256', 'helper_sha256', 'stock_plan_sha256')} | {name: '/public/' + name for name in ('observer_path', 'helper_path', 'stock_plan_path')}, 'case': {'case_id': '2' * 64, 'review_id': '3' * 64, 'source_commit': m.PIN, 'peer': 'peer-b', 'engine_pid': 424242, 'valid_until': int(time.time()) + 3600, 'directory': str(directory), 'local_messaging_address': 'Local' + 'A' * 30, 'peer_messaging_address': 'Remote' + 'B' * 30, 'ltc_atoms': '200000', 'wow_atoms': '300000000000', 'ltc_fee_reserve_atoms': '1000', 'max_ltc_fee_rate': '10000', 'max_wow_fee_rate': '1000000', 'ltc_fee_rate': '1000', 'wow_fee_rate': '500000', 'offer_ttl_secs': 1800, 'lock_secs': 7200, 'ltc_address_sha256': '4' * 64, 'wow_address_sha256': '5' * 64}, 'action': {'operation': 'publish'}}


def offer(case):
    now = int(time.time())
    seq = ((case['lock_secs'] + 511) // 512) | (1 << 22)
    return [{'offer_id': OFFER, 'swap_type': 5, 'coin_from': 'Litecoin', 'coin_to': 'Wownero', 'addr_from': case['local_messaging_address'], 'addr_to': case['peer_messaging_address'], 'message_nets': 'nostr', 'amount_from': m.decimal(case['ltc_atoms'], 8), 'amount_to': m.decimal(case['wow_atoms'], 11), 'min_bid_amount': m.decimal(case['ltc_atoms'], 8), 'tracking_total_budget': m.decimal(case['ltc_atoms'], 8), 'is_own_offer': True, 'is_expired': False, 'is_revoked': False, 'rate_negotiable': False, 'is_public': False, 'auto_accept_type': 0, 'local_automation_strat_id': 0, 'tracking_mode': 1, 'tracking_max_fills': 1, 'lock_time_1': seq, 'lock_time_2': seq, 'feerate_from': int(case['ltc_fee_rate']), 'feerate_to': 1000000, 'created_at': now - 1, 'expire_at': now + 1200}]


def bid(case, state=3):
    now = int(time.time())
    return {'offer_id': OFFER, 'coin_from': 'Litecoin', 'coin_to': 'Wownero', 'addr_from': case['peer_messaging_address'], 'message_nets': 'nostr', 'amt_from': m.decimal(case['ltc_atoms'], 8), 'amt_to': m.decimal(case['wow_atoms'], 11), 'was_sent': None, 'was_received': True, 'reverse_bid': False, 'bid_state_ind': state, 'created_at': now - 1, 'expired_at': now + 900}


class MakerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='smirk-maker-public-')
        self.root = Path(self.temporary.name).resolve()
        self.review = fixture(self.root / 'case')

    def tearDown(self):
        self.temporary.cleanup()

    def publish(self, request=None):
        calls = []
        def fake(method, path, body=None):
            calls.append((method, path, body))
            return {'offer_id': OFFER} if method == 'POST' else offer(self.review['case'])
        journal = m.Journal(self.review)
        try:
            result = m.execute_action(self.review, '6' * 64, journal, request or fake, lambda _: None, m.Deadline(self.review['case']['valid_until']))
            return result, calls
        finally:
            journal.close()

    def test_default_check_reads_public_metadata_only(self):
        home = Path.home() / 'Library' / 'Application Support'
        self.review['case']['directory'] = str(home / ('Smirk-stock-maker-' + self.review['case']['case_id']))
        sources = self.review['sources']
        sources['self_sha256'] = m.sha(SOURCE.read_bytes())
        for field in ('observer', 'helper', 'stock_plan'):
            path = self.root / (field + '.public')
            path.write_bytes(b'PUBLIC SOURCE FIXTURE')
            path.chmod(0o600)
            sources[field + '_path'] = str(path)
            sources[field + '_sha256'] = m.sha(path.read_bytes())
        path = self.root / 'review.json'
        path.write_bytes(m.canonical(self.review))
        path.chmod(0o600)
        with patch.object(m, 'prepare_runtime', side_effect=AssertionError('runtime opened')), patch.object(m, 'Journal', side_effect=AssertionError('journal opened')), patch.object(m.http.client, 'HTTPConnection', side_effect=AssertionError('network opened')):
            result = m.run(['--review', str(path)])
        self.assertTrue(result['ok'])
        self.assertFalse(result['private_auth_read'])
        self.assertFalse(result['http_requested'])
        self.assertFalse(result['durable_state_changed'])

    def test_review_requires_exact_source_case_peer_and_action(self):
        r = copy.deepcopy(self.review)
        home = self.root
        r['case']['directory'] = str(home / 'Library' / 'Application Support' / ('Smirk-stock-maker-' + r['case']['case_id']))
        m.validate(r, home=home)
        for mutate in (lambda v: v['case'].update(peer='peer-a'), lambda v: v['case'].update(wow_atoms='3e11'), lambda v: v['case'].update(valid_until=int(time.time()) - 1), lambda v: v['case'].update(peer_messaging_address=v['case']['local_messaging_address']), lambda v: v['action'].update(operation='withdraw'), lambda v: v['case'].update(lock_secs=True)):
            changed = copy.deepcopy(r)
            mutate(changed)
            with self.assertRaises(m.Refusal):
                m.validate(changed, home=home)
        with self.assertRaises(m.Refusal):
            m.decode(b'{"operation":"publish","operation":"accept"}')

    def test_exact_units_automation_and_directed_offer_shape(self):
        body = m.offer_body(self.review['case'], int(time.time()))
        self.assertEqual(m.atoms(body['amt_from'], 8), int(self.review['case']['ltc_atoms']))
        self.assertEqual(m.atoms(body['amt_to'], 11), int(self.review['case']['wow_atoms']))
        self.assertEqual(body['amt_bid_min'], body['amt_from'])
        self.assertEqual(body['addr_to'], self.review['case']['peer_messaging_address'])
        self.assertEqual(body['automation_strat_id'], -1)
        self.assertEqual(body['offer_mode'], 'one_time')

    def test_nullable_inactive_bid_role_never_weakens_active_or_other_flags(self):
        case = self.review['case']
        value = bid(case)
        m.bid_check(value, BID, OFFER, case, int(time.time()), True)
        for field in ('was_sent', 'was_received'):
            changed = copy.deepcopy(value)
            del changed[field]
            with self.assertRaises(m.Refusal):
                m.bid_check(changed, BID, OFFER, case, int(time.time()), True)
        for field, invalid in (('was_received', None), ('was_received', False), ('was_sent', True), ('was_sent', 'false'), ('reverse_bid', None)):
            changed = copy.deepcopy(value)
            changed[field] = invalid
            with self.subTest(field=field, invalid=invalid), self.assertRaises(m.Refusal):
                m.bid_check(changed, BID, OFFER, case, int(time.time()), True)
        with self.assertRaises(m.Refusal):
            m.flag(None)

    def test_requested_rates_are_distinct_from_caps_and_bound_before_post(self):
        case = self.review['case']
        body = m.offer_body(case, int(time.time()))
        for coin, places, field in (('ltc', 8, 'fee_rate_from'), ('wow', 11, 'fee_rate_to')):
            self.assertEqual(m.atoms(body[field], places), int(case[coin + '_fee_rate']))
            self.assertLess(int(case[coin + '_fee_rate']), int(case['max_' + coin + '_fee_rate']))
            changed = copy.deepcopy(case)
            changed[coin + '_fee_rate'] = str(int(case['max_' + coin + '_fee_rate']) + 1)
            with self.assertRaises(m.Refusal):
                m.offer_body(changed, int(time.time()))
        changed = offer(case)
        changed[0]['feerate_from'] = int(case['ltc_fee_rate']) + 1
        with self.assertRaises(m.Refusal):
            m.offer_check(changed, OFFER, case, int(time.time()))

    def test_old_or_incomplete_review_has_no_implicit_fee_selection(self):
        home = self.root
        self.review['case']['directory'] = str(home / 'Library' / 'Application Support' / ('Smirk-stock-maker-' + self.review['case']['case_id']))
        for change in ('old_schema', 'missing_rate', 'excess_rate', 'noncanonical_rate'):
            value = copy.deepcopy(self.review)
            if change == 'old_schema':
                value['schema'] = 1
            elif change == 'missing_rate':
                del value['case']['ltc_fee_rate']
            elif change == 'excess_rate':
                value['case']['wow_fee_rate'] = str(int(value['case']['max_wow_fee_rate']) + 1)
            else:
                value['case']['ltc_fee_rate'] = '1e3'
            with self.subTest(change=change), self.assertRaises(m.Refusal):
                m.validate(value, home=home)

    def test_public_fee_refusals_preserve_cause_without_copying_unknown_text(self):
        for level, relation in (('high', '>'), ('low', '<')):
            result = m.stock_refusal({'error': f'Fee rate too {level}, 10000 {relation} 4000, electrum'})
            self.assertIn('actual=10000', result)
            self.assertIn('limit=4000', result)
            self.assertIn('source=electrum', result)
        private = 'PRIVATE_CANARY_MUST_NOT_ESCAPE'
        for value in ({'error': private}, {'Error': private}, {'error': 'Fee rate too high, 10000 > 4000, ' + private}, {'error': 'Fee rate too high, 10000 > 4000, electrum', 'private': private}):
            result = m.stock_refusal(value)
            self.assertNotIn(private, result)
            self.assertTrue(result.startswith('stock_reported_refusal_sha256_'))
            self.assertTrue(m.HEX.fullmatch(result.removeprefix('stock_reported_refusal_sha256_')))

    def test_peer_refusal_retains_intent_and_prevents_republication(self):
        class Connection:
            def __init__(self, *args, **kwargs): self.sock = object()
            def connect(self): pass
            def request(self, *args, **kwargs): pass
            def getresponse(self):
                return SimpleNamespace(status=200, getheader=lambda *_: 'application/json', read=lambda _: b'{"error":"Fee rate too high, 10000 > 4000, electrum"}')
            def close(self): pass
        owner = SimpleNamespace(port=15000, connected=lambda _: None, check=lambda: None)
        journal = m.Journal(self.review)
        try:
            def request(method, path, body=None):
                return m.exchange(owner, lambda: 'Basic PUBLIC', m.Deadline(self.review['case']['valid_until']), method, path, body)
            with patch.object(m.http.client, 'HTTPConnection', Connection), self.assertRaises(m.Refusal) as caught:
                m.execute_action(self.review, '6' * 64, journal, request, lambda _: None, m.Deadline(self.review['case']['valid_until']))
            self.assertIn('actual=10000', str(caught.exception))
        finally:
            journal.close()
        self.assertTrue((Path(self.review['case']['directory']) / 'publish.intent.json').exists())
        self.assertFalse((Path(self.review['case']['directory']) / 'publish.receipt.json').exists())
        with self.assertRaises(m.Refusal):
            m.Journal(self.review)

    def test_publish_once_then_exact_separately_reviewed_accept(self):
        result, calls = self.publish()
        self.assertEqual(result['offer_id'], OFFER)
        self.assertFalse(result['settlement_verified'])
        self.assertEqual([c[1] for c in calls if c[0] == 'POST'], ['/json/offers/new'])
        self.review['action'] = {'operation': 'accept', 'offer_id': OFFER, 'bid_id': BID}
        calls = []
        journal = m.Journal(self.review)
        def request(method, path, body=None):
            calls.append((method, path, body))
            if method == 'POST':
                self.assertEqual(body, {'accept': True})
                self.assertTrue(journal.exists('accept.intent.json'))
                return bid(self.review['case'], 5)
            return offer(self.review['case']) if '/offers/' in path else bid(self.review['case'])
        try:
            result = m.execute_action(self.review, '7' * 64, journal, request, lambda _: None, m.Deadline(self.review['case']['valid_until']))
            self.assertEqual(result['bid_id'], BID)
            self.assertFalse(result['settlement_verified'])
        finally:
            journal.close()
        self.assertEqual([c[1] for c in calls if c[0] == 'POST'], ['/json/bids/' + BID])

    def test_unaccepted_failure_or_advanced_postresponse_never_acknowledges_accept(self):
        for state in (3, 6, 22, 23, 25, 26, 31, 35):
            with self.subTest(state=state):
                self.review = fixture(self.root / ('public-state-' + str(state)))
                self.publish()
                self.review['action'] = {'operation': 'accept', 'offer_id': OFFER, 'bid_id': BID}
                journal = m.Journal(self.review)
                posts = []
                def request(method, path, body=None):
                    if method == 'POST':
                        posts.append(path)
                        return bid(self.review['case'], state)
                    return offer(self.review['case']) if '/offers/' in path else bid(self.review['case'])
                try:
                    with self.assertRaises(m.Refusal):
                        m.execute_action(self.review, '7' * 64, journal, request, lambda _: None, m.Deadline(self.review['case']['valid_until']))
                finally:
                    journal.close()
                self.assertEqual(posts, ['/json/bids/' + BID])
                root = Path(self.review['case']['directory'])
                self.assertTrue((root / 'accept.intent.json').exists())
                self.assertTrue((root / 'author.lease').exists())
                self.assertFalse((root / 'accept.receipt.json').exists())
                with self.assertRaises(m.Refusal):
                    m.Journal(self.review)

    def test_lost_or_unusable_acknowledgement_uses_one_bound_readback(self):
        for failure in ('timeout', 'unusable'):
            with self.subTest(failure=failure):
                self.review = fixture(self.root / failure)
                self.publish()
                self.review['action'] = {'operation': 'accept', 'offer_id': OFFER, 'bid_id': BID}
                journal = m.Journal(self.review)
                attempted = []
                result = {'operation': 'accept', 'offer_id': OFFER, 'bid_id': BID, 'accept_readback_sha256': '1' * 64}
                def request(method, endpoint, body=None):
                    if method == 'POST':
                        self.assertTrue(journal.exists('accept.intent.json'))
                        attempted.append(endpoint)
                        if failure == 'timeout':
                            raise m.AcceptanceResponseUncertain('stock_accept_response_deadline')
                        return bid(self.review['case'], 3)
                    return offer(self.review['case']) if '/offers/' in endpoint else bid(self.review['case'])
                def readback(sender):
                    self.assertEqual(sender, self.review['case']['peer_messaging_address'])
                    self.assertFalse(journal.exists('accept.receipt.json'))
                    return result
                try:
                    self.assertEqual(m.execute_action(self.review, '7' * 64, journal, request, lambda _: None,
                                     m.Deadline(self.review['case']['valid_until']), readback_acceptance=readback), result)
                    self.assertEqual(attempted, ['/json/bids/' + BID])
                    self.assertFalse(journal.exists('accept.receipt.json'))
                finally:
                    journal.close()

    def test_pre_request_refusal_cannot_trigger_acceptance_readback(self):
        self.publish()
        self.review['action'] = {'operation': 'accept', 'offer_id': OFFER, 'bid_id': BID}
        journal = m.Journal(self.review)
        def request(method, endpoint, body=None):
            if method == 'POST':
                raise m.Refusal('owner_authorization_unavailable')
            return offer(self.review['case']) if '/offers/' in endpoint else bid(self.review['case'])
        try:
            with self.assertRaises(m.Refusal):
                m.execute_action(self.review, '7' * 64, journal, request, lambda _: None,
                                 m.Deadline(self.review['case']['valid_until']),
                                 readback_acceptance=lambda _: self.fail('readback after pre-dispatch refusal'))
        finally:
            journal.close()

    def test_duplicate_operation_refuses_before_readiness_or_http(self):
        self.publish()
        journal = m.Journal(self.review)
        try:
            with self.assertRaises(m.Refusal):
                m.execute_action(self.review, '6' * 64, journal, lambda *_: self.fail('HTTP repeated'), lambda _: self.fail('auth/readiness repeated'), m.Deadline(self.review['case']['valid_until']))
        finally:
            journal.close()

    def test_unknown_post_retains_intent_and_lease_and_never_retries(self):
        calls = []
        def request(method, path, body=None):
            calls.append(path)
            self.assertTrue((Path(self.review['case']['directory']) / 'publish.intent.json').is_file())
            raise OSError(errno.ECONNRESET, 'PRIVATE_CANARY')
        with self.assertRaises(OSError):
            self.publish(request)
        self.assertEqual(calls, ['/json/offers/new'])
        root = Path(self.review['case']['directory'])
        self.assertTrue((root / 'publish.intent.json').is_file())
        self.assertTrue((root / 'author.lease').is_file())
        self.assertFalse((root / 'publish.receipt.json').exists())
        with self.assertRaises(m.Refusal):
            m.Journal(self.review)

    def test_durable_intent_failure_blocks_all_post_and_preserves_uncertainty(self):
        journal = m.Journal(self.review)
        original = journal.write
        def fail(name, value):
            if name.endswith('.intent.json'):
                raise OSError(errno.EIO, 'PRIVATE_CANARY')
            return original(name, value)
        try:
            with patch.object(journal, 'write', fail), self.assertRaises(OSError):
                m.execute_action(self.review, '6' * 64, journal, lambda *_: self.fail('HTTP before durable intent'), lambda _: None, m.Deadline(self.review['case']['valid_until']))
        finally:
            journal.close()
        self.assertTrue((Path(self.review['case']['directory']) / 'author.lease').exists())

    def test_publish_acknowledgement_mismatch_is_not_success(self):
        def request(method, path, body=None):
            if method == 'POST':
                return {'offer_id': OFFER}
            raw = offer(self.review['case'])
            raw[0]['addr_to'] = 'Foreign' + 'C' * 30
            return raw
        with self.assertRaises(m.Refusal):
            self.publish(request)
        self.assertFalse((Path(self.review['case']['directory']) / 'publish.receipt.json').exists())

    def test_accept_requires_retained_exact_offer_before_auth(self):
        self.publish()
        self.review['action'] = {'operation': 'accept', 'offer_id': 'c' * 56, 'bid_id': BID}
        journal = m.Journal(self.review)
        try:
            with self.assertRaises(m.Refusal):
                m.execute_action(self.review, '6' * 64, journal, lambda *_: self.fail('HTTP'), lambda _: self.fail('auth/readiness'), m.Deadline(self.review['case']['valid_until']))
        finally:
            journal.close()

    def test_bid_peer_amount_role_state_and_expiry_guard(self):
        now = int(time.time())
        for change in ({'addr_from': 'Foreign' + 'C' * 30}, {'amt_to': '4.00000000000'}, {'was_sent': True}, {'bid_state_ind': 5}, {'expired_at': now - 1}, {'reverse_bid': True}, {'offer_id': 'c' * 56}):
            with self.assertRaises(m.Refusal):
                m.bid_check(bid(self.review['case']) | change, BID, OFFER, self.review['case'], now, True)

    def test_offer_automation_fee_amount_and_identity_guard(self):
        for change in ({'auto_accept_type': 1}, {'tracking_max_fills': 2}, {'feerate_from': 10001}, {'amount_from': '0.00300000'}, {'is_own_offer': False}, {'message_nets': 'smsg'}, {'tracking_mode': True}):
            raw = offer(self.review['case'])
            raw[0].update(change)
            with self.assertRaises(m.Refusal):
                m.offer_check(raw, OFFER, self.review['case'], int(time.time()))

    def test_changed_case_and_concurrent_lease_refuse(self):
        first = m.Journal(self.review)
        try:
            with self.assertRaises(FileExistsError):
                m.Journal(self.review)
        finally:
            first.close()
        self.review['case']['ltc_atoms'] = '200001'
        with self.assertRaises(m.Refusal):
            m.Journal(self.review)

    def test_replaced_or_removed_lease_blocks_effects_and_cleanup_preserves_foreign_file(self):
        for replacement in ('regular', 'symlink', 'hardlink', 'removed', 'content'):
            with self.subTest(replacement=replacement):
                self.review = fixture(self.root / ('lease-' + replacement))
                journal = m.Journal(self.review)
                lease = Path(self.review['case']['directory']) / 'author.lease'
                if replacement == 'content':
                    lease.write_bytes(m.canonical({'pid': os.getpid() + 1}))
                else:
                    lease.rename(lease.with_name('retained-original.lease'))
                    if replacement != 'removed':
                        target = self.root / ('public-target-' + replacement)
                        target.write_bytes(m.canonical({'pid': os.getpid()}))
                        target.chmod(0o600)
                        if replacement == 'regular': lease.write_bytes(target.read_bytes()); lease.chmod(0o600)
                        elif replacement == 'symlink': lease.symlink_to(target)
                        else: os.link(target, lease)
                expected = lease.lstat().st_ino if replacement != 'removed' else None
                with self.assertRaises((m.Refusal, FileNotFoundError)):
                    m.execute_action(self.review, '6' * 64, journal, lambda *_: self.fail('HTTP'), lambda _: self.fail('auth/readiness'), m.Deadline(self.review['case']['valid_until']))
                with self.assertRaises((m.Refusal, FileNotFoundError)):
                    journal.close()
                if expected is None:
                    self.assertFalse(lease.exists())
                else:
                    self.assertEqual(lease.lstat().st_ino, expected)

    def test_directory_replacement_and_symlink_refuse(self):
        journal = m.Journal(self.review)
        old = Path(self.review['case']['directory'])
        old.rename(old.with_name('retained-original'))
        old.mkdir(mode=0o700)
        try:
            with self.assertRaises(m.Refusal):
                journal.check()
        finally:
            journal.uncertain = True
            journal.close()
        target = self.root / 'linked'
        target.symlink_to(old)
        self.review['case']['directory'] = str(target)
        with self.assertRaises(m.Refusal):
            m.Journal(self.review)

    def test_expiry_and_clock_rollback_refuse(self):
        deadline = m.Deadline(int(time.time()) + 30)
        with patch.object(m.time, 'time', return_value=deadline.last - 1), self.assertRaises(m.Refusal):
            deadline.check()
        deadline.end = m.time.monotonic() - 1
        with self.assertRaises(m.Refusal):
            deadline.check()
        deadline = m.Deadline(int(time.time()) + 30)
        with self.assertRaises(m.Refusal):
            deadline.narrow(int(time.time()) - 1)

    def test_http_owner_proof_precedes_even_auth_read_and_no_reconnect(self):
        events = []
        class Connection:
            def __init__(self, *args, **kwargs):
                self.sock = object()
            def connect(self): events.append('connected')
            def request(self, method, path, **kwargs): events.append('HTTP'); self_args.append((method, path, kwargs))
            def getresponse(self): return SimpleNamespace(status=200, getheader=lambda *_: 'application/json', read=lambda _: b'{"public":true}')
            def close(self): events.append('closed')
        self_args = []
        owner = SimpleNamespace(port=15000, connected=lambda _: events.append('owned'), check=lambda: events.append('rechecked'))
        def authorization(): events.append('auth_read'); return 'Basic PUBLIC'
        deadline = m.Deadline(int(time.time()) + 60)
        with patch.object(m.http.client, 'HTTPConnection', Connection):
            result = m.exchange(owner, authorization, deadline, 'POST', '/json/offers/new', {'public': True})
        self.assertTrue(result['public'])
        self.assertLess(events.index('owned'), events.index('auth_read'))
        self.assertLess(events.index('auth_read'), events.index('HTTP'))
        self.assertEqual(len(self_args), 1)
        events.clear()
        owner.connected = lambda _: (_ for _ in ()).throw(m.Refusal('connected_engine_ownership_unknown'))
        with patch.object(m.http.client, 'HTTPConnection', Connection), self.assertRaises(m.Refusal):
            m.exchange(owner, authorization, deadline, 'POST', '/json/offers/new', {'public': True})
        self.assertNotIn('auth_read', events)
        self.assertNotIn('HTTP', events)

    def test_true_readiness_checks_existing_wallet_identity_sync_and_exclusive_case(self):
        case = self.review['case']
        ltc_address, wow_address = 'PUBLIC_LTC_ADDRESS', 'PUBLIC_WOW_ADDRESS'
        case['ltc_address_sha256'] = m.sha(ltc_address.encode())
        case['wow_address_sha256'] = m.sha(wow_address.encode())
        replies = {'/json': {'network': 'mainnet', **{name: 0 for name in ('num_swapping', 'num_sent_bids', 'num_sent_active_bids', 'num_watched_outputs', 'num_sent_offers', 'num_sent_active_offers', 'num_recv_bids', 'num_recv_active_bids', 'num_available_bids')}}, '/json/updatestatus': {'current_version': '0.19.0'}, '/json/networks': [{'type': 'nostr'}], '/json/wallets/LTC': {'expected_seed': True, 'deposit_address': ltc_address, 'blocks': 42, 'connection_type': 'electrum', 'locked': False, 'unconfirmed': '0.00000000', 'balance': '0.00300000'}, '/json/wallets/WOW': {'expected_seed': True, 'deposit_address': wow_address, 'blocks': 42, 'wallet_blocks': 42, 'locked': False, 'balance': '0.00000000000'}}
        projected = {'enabled': True, 'active': True, 'key_pending_restart': False, 'restart_required': False, 'relays_receiving': 1, 'relays': [{'connected': True, 'receiving': True}]}
        def check(values, retained=False):
            def request(method, path):
                self.assertEqual(method, 'GET')
                return values[path]
            return m.check_readiness(case, 'publish', request, lambda raw, relays: projected, ['ws://127.0.0.1:49000'], retained)
        # Captured public projection has LTC.wallet_blocks:null; the pinned
        # getWalletInfo Electrum serializer omits that key. This fixture keeps
        # it absent and never substitutes chain height as a scan height.
        check(replies)
        self.assertNotIn('wallet_blocks', replies['/json/wallets/LTC'])
        retained = copy.deepcopy(replies)
        retained['/json']['num_sent_offers'] = 1
        check(retained, True)
        for key in ('num_sent_offers', 'num_sent_active_offers', 'num_recv_bids', 'num_swapping'):
            changed = copy.deepcopy(retained)
            changed['/json'][key] += 1
            with self.subTest(retained_field=key), self.assertRaises(m.Refusal):
                check(changed, True)
        for path, change in (('/json', {'num_swapping': 1}), ('/json', {'num_sent_offers': 1}), ('/json/updatestatus', {'current_version': 'unknown'}), ('/json/wallets/LTC', {'connection_type': None}), ('/json/wallets/LTC', {'connection_type': 'rpc'}), ('/json/wallets/LTC', {'blocks': None}), ('/json/wallets/LTC', {'unconfirmed': '0.00000001'}), ('/json/wallets/LTC', {'unconfirmed': None}), ('/json/wallets/LTC', {'locked': True}), ('/json/wallets/LTC', {'expected_seed': False}), ('/json/wallets/LTC', {'deposit_address': 'FOREIGN'}), ('/json/wallets/LTC', {'balance': '0.00200000'}), ('/json/wallets/WOW', {'wallet_blocks': None}), ('/json/wallets/WOW', {'wallet_blocks': 41})):
            changed = copy.deepcopy(replies)
            changed[path].update(change)
            with self.assertRaises(m.Refusal):
                check(changed)
        with patch.dict(projected, {'active': False}), self.assertRaises(m.Refusal):
            check(replies)

    def test_retained_record_corruption_prevents_future_commands(self):
        self.publish()
        path = Path(self.review['case']['directory']) / 'publish.intent.json'
        value = json.loads(path.read_bytes())
        value['body']['amt_to'] = '999.00000000000'
        path.write_bytes(m.canonical(value))
        self.review['action'] = {'operation': 'accept', 'offer_id': OFFER, 'bid_id': BID}
        with self.assertRaises(m.Refusal):
            m.Journal(self.review)

    def test_expiry_after_auth_still_blocks_http(self):
        events = []
        deadline = m.Deadline(int(time.time()) + 60)
        class Connection:
            def __init__(self, *args, **kwargs): self.sock = object()
            def connect(self): events.append('connected')
            def request(self, *args, **kwargs): events.append('HTTP')
            def close(self): pass
        owner = SimpleNamespace(port=15000, connected=lambda _: None, check=lambda: None)
        def authorization():
            deadline.end = m.time.monotonic() - 1
            return 'Basic PUBLIC'
        with patch.object(m.http.client, 'HTTPConnection', Connection), self.assertRaises(m.Refusal):
            m.exchange(owner, authorization, deadline, 'POST', '/json/offers/new', {'public': True})
        self.assertNotIn('HTTP', events)

    def test_deadline_is_rechecked_before_each_http_write(self):
        writes = []
        deadline = m.Deadline(int(time.time()) + 60)
        class Connection:
            def __init__(self, *args, **kwargs): self.sock = object()
            def connect(self): pass
            def send(self, data): writes.append(data)
            def request(self, *args, **kwargs):
                self.send(b'PUBLIC_HEADERS')
                deadline.end = m.time.monotonic() - 1
                self.send(b'PUBLIC_BODY')
            def close(self): pass
        owner = SimpleNamespace(port=15000, connected=lambda _: None, check=lambda: None)
        with patch.object(m.http.client, 'HTTPConnection', Connection), self.assertRaises(m.Refusal):
            m.exchange(owner, lambda: 'Basic PUBLIC', deadline, 'POST', '/json/offers/new', {'public': True})
        self.assertEqual(writes, [b'PUBLIC_HEADERS'])

    def test_reviewed_external_owner_denial_retains_safe_cause_and_never_reads_auth(self):
        class ReviewedRefusal(Exception): pass
        events = []
        class Connection:
            def __init__(self, *args, **kwargs): self.sock = object()
            def connect(self): pass
            def request(self, *args, **kwargs): events.append('HTTP')
            def close(self): pass
        owner = SimpleNamespace(port=15000, connected=lambda _: (_ for _ in ()).throw(ReviewedRefusal('connected_engine_ownership_unknown')), check=lambda: None)
        with patch.object(m, 'REVIEWED_REFUSAL_TYPES', (ReviewedRefusal,)), patch.object(m.http.client, 'HTTPConnection', Connection):
            try:
                m.exchange(owner, lambda: events.append('auth_read'), m.Deadline(int(time.time()) + 30), 'POST', '/json/offers/new', {'public': True})
            except ReviewedRefusal as error:
                self.assertEqual(m.cause(error), 'connected_engine_ownership_unknown')
            else:
                self.fail('owner denial admitted')
            self.assertNotIn('PRIVATE_', m.cause(ReviewedRefusal('PRIVATE_CANARY')))
            self.assertNotEqual(m.cause(ValueError('connected_engine_ownership_unknown')), 'connected_engine_ownership_unknown')
        self.assertEqual(events, [])

    def test_fixed_routes_and_safe_causes(self):
        for method, path in (('POST', '/json/wallets/LTC/withdraw'), ('POST', '/json/bids/new'), ('GET', '/json/'), ('GET', '/json/bids/' + BID + '?show_extra=true'), ('POST', '/json/offers/new?x=1')):
            self.assertFalse(m.allowed(method, path))
        self.assertIn('econnreset', m.cause(OSError(errno.ECONNRESET, 'PRIVATE_CANARY')))
        self.assertNotIn('PRIVATE_', m.cause(ValueError('PRIVATE_CANARY')))




def qualify_reference(reference):
    """Run the actual pinned form parser, routers and public serializers.

    Only coin formatting and inert database-like objects are supplied. No
    BasicSwap instance, wallet, database, service or network is constructed.
    """
    import subprocess
    reference = Path(reference).resolve()
    head = subprocess.check_output(['git', '-C', str(reference), 'rev-parse', 'HEAD'], text=True).strip()
    assert head == m.PIN
    assert not subprocess.check_output(['git', '-C', str(reference), 'status', '--porcelain'], text=True).strip()
    sys.path.insert(0, str(reference))
    from basicswap import js_server
    from basicswap.basicswap_util import BidStates, TxLockTypes, TxStates
    from basicswap.chainparams import Coins, xmr_based_coins
    from basicswap.util import make_int, format_amount
    class Coin:
        _conf_target = 2
        def __init__(self, coin): self.coin = coin
        def exp(self): return 8 if self.coin == Coins.LTC else 11
        def COIN(self): return 10 ** self.exp()
        def make_int(self, value, r=0): return make_int(value, self.exp(), r=r)
        def format_amount(self, value): return format_amount(value, self.exp())
        def coin_name(self): return 'Litecoin' if self.coin == Coins.LTC else 'Wownero'
        def ticker(self): return 'LTC' if self.coin == Coins.LTC else 'WOW'
    case = fixture(Path('/public/not-created'))['case']
    interfaces = {coin: Coin(coin) for coin in (Coins.LTC, Coins.WOW)}
    events = []
    now = int(time.time())
    raw_offer = SimpleNamespace(offer_id=bytes.fromhex(OFFER), swap_type=5, addr_from=case['local_messaging_address'], addr_to=case['peer_messaging_address'], created_at=now, expire_at=now + 1200, coin_from=Coins.LTC, coin_to=Coins.WOW, amount_from=int(case['ltc_atoms']), rate=interfaces[Coins.LTC].make_int(int(case['wow_atoms']) / int(case['ltc_atoms']), r=1), min_bid_amount=int(case['ltc_atoms']), was_sent=True, active_ind=1, message_nets='nostr', auto_accept_type=0, amount_negotiable=True, rate_negotiable=False, lock_type=TxLockTypes.SEQUENCE_LOCK_TIME, lock_value=case['lock_secs'])
    raw_bid = SimpleNamespace(offer_id=bytes.fromhex(OFFER), amount=int(case['ltc_atoms']), amount_to=int(case['wow_atoms']), rate=None, bid_addr=case['peer_messaging_address'], state=BidStates.BID_RECEIVED, proof_address='', created_at=now, expire_at=now + 900, was_sent=None, was_received=True, initiate_tx=None, participate_tx=None, xmr_a_lock_tx=None, txns={}, states=None, message_nets='nostr', getITxState=lambda: TxStates.TX_NONE, getPTxState=lambda: TxStates.TX_NONE)
    captured = {}
    class Client:
        debug = debug_ui = False
        network_addr = 'PublicBroadcastNotTheDirectedRecipient'
        def ci(self, coin): return interfaces[coin]
        def checkSystemStatus(self): events.append('status_checked')
        def validateSwapType(self, *args): pass
        def is_reverse_ads_bid(self, coin_from, coin_to): return coin_from in xmr_based_coins
        def postOffer(self, *args, **kwargs):
            events.append('inert_post_offer')
            captured.update(args=args, kwargs=kwargs)
            return bytes.fromhex(OFFER)
        def listOffers(self, *args): return [raw_offer]
        def getTime(self): return now
        def getOfferTrackingSummary(self, *_):
            return {'mode': 1, 'mode_str': 'one_time', 'exhausted': False, 'fills_completed': 0, 'max_fills': 1, 'filled_amount': 0, 'total_budget': int(case['ltc_atoms']), 'in_flight_amount': 0, 'remaining': int(case['ltc_atoms']), 'min_wallet_reserve': 0}
        def getXmrOffer(self, *_):
            sequence = ((case['lock_secs'] + 511) // 512) | (1 << 22)
            return raw_offer, SimpleNamespace(lock_time_1=sequence, lock_time_2=sequence, a_fee_rate=int(case['ltc_fee_rate']), b_fee_rate=int(case['max_wow_fee_rate']))
        def getLinkedStrategy(self, *_): return None
        def acceptBid(self, selected):
            assert selected == bytes.fromhex(BID)
            events.append('inert_accept_bid')
            raw_bid.state = BidStates.BID_ACCEPTED
        def getXmrBidAndOffer(self, selected):
            assert selected == bytes.fromhex(BID)
            return raw_bid, None, raw_offer, None, []
        def getAddressLabel(self, *_): return ['']
    # Class body names resolve separately from function locals.
    Client.xmr_based_coins = xmr_based_coins
    client = Client()
    handler = SimpleNamespace(server=SimpleNamespace(swap_client=client), path='/json/offers/new')
    with patch('socket.socket', side_effect=AssertionError('network prohibited')):
        route = js_server.js_url_to_function(['', 'json', 'offers', 'new'])
        assert route is js_server.js_offers
        response = m.decode(route(handler, ['', 'json', 'offers', 'new'], m.canonical(m.offer_body(case, now)), True))
        assert response == {'offer_id': OFFER}
        assert events.index('status_checked') < events.index('inert_post_offer')
        args, options = captured['args'], captured['kwargs']['extra_options']
        assert args[0:3] == (Coins.LTC, Coins.WOW, int(case['ltc_atoms']))
        assert args[4] == int(case['ltc_atoms']) and options['amount_to'] == int(case['wow_atoms'])
        assert captured['kwargs']['addr_send_from'] == case['local_messaging_address']
        assert options['addr_send_to'] == case['peer_messaging_address']
        assert options['automation_id'] == -1 and options['offer_mode'] == 1
        assert options['from_fee_override'] == m.decimal(case['ltc_fee_rate'], 8)
        # Actual pinned parser compares a coin interface with a Coins list.
        # The request's WOW override is ignored; actual returned fee is checked.
        assert 'to_fee_override' not in options
        # Native maker uses the same public command fields in either direction.
        # Exercise the pinned parser on both pairs, with explicit lower requested
        # rates, so a future upstream fix must revisit the advertised-rate policy.
        offer_route = js_server.js_url_to_function(['', 'json', 'offers', 'new'])
        for coin_from, coin_to, amount_from, amount_to, fee_from, fee_to in (
            (Coins.LTC, Coins.WOW, '0.10000000', '2.00000000000', '0.00000500', '0.00000001000'),
            (Coins.WOW, Coins.LTC, '2.00000000000', '0.10000000', '0.00000001000', '0.00000500'),
        ):
            body = m.offer_body(case, now)
            body.update(coin_from=int(coin_from), coin_to=int(coin_to), amt_from=amount_from,
                        amt_to=amount_to, amt_bid_min=amount_from,
                        fee_rate_from=fee_from, fee_rate_to=fee_to)
            m.decode(offer_route(handler, ['', 'json', 'offers', 'new'], m.canonical(body), True))
            requested = captured['kwargs']['extra_options']
            assert captured['args'][0:2] == (coin_from, coin_to)
            assert requested['from_fee_override'] == fee_from
            assert 'to_fee_override' not in requested
        handler.path = '/json/offers/' + OFFER + '?with_extra_info=true'
        response = m.decode(js_server.js_offers(handler, ['', 'json', 'offers', OFFER], '', True))
        m.offer_check(response, OFFER, case, now)
        handler.path = '/json/bids/' + BID
        route = js_server.js_url_to_function(['', 'json', 'bids', BID])
        assert route is js_server.js_bids
        received = m.decode(route(handler, ['', 'json', 'bids', BID], '', True))
        m.bid_check(received, BID, OFFER, case, now, True)
        accepted = m.decode(route(handler, ['', 'json', 'bids', BID], m.canonical({'accept': True}), True))
        m.bid_check(accepted, BID, OFFER, case, now, False)
        assert events.count('inert_accept_bid') == 1
        assert accepted['bid_state_ind'] == int(BidStates.BID_ACCEPTED)
    from basicswap.interface.btc.btc import BTCInterface
    from basicswap.interface.utils import FeeValidator
    from basicswap.wallet_backend import ElectrumBackend
    from basicswap.db import Concepts
    from unittest.mock import Mock
    # Match the captured public estimate and configured relay floor. The actual
    # backend truncates sub-satoshi estimates; BTCInterface then uses its fallback.
    backend = SimpleNamespace(_cached_fee={}, _cached_fee_time={}, _fee_cache_ttl=60,
                              _call=lambda method, params: 0.00000998)
    backend.estimateFee = lambda target: ElectrumBackend.estimateFee(backend, target)
    settings = {'min_relay_fee': 0.00001}
    validator = SimpleNamespace(
        _sc=SimpleNamespace(settings={}, getChainClientSettings=lambda _: settings),
        _backend=backend, useBackend=lambda: True, coin_type=lambda: Coins.LTC,
        make_int=interfaces[Coins.LTC].make_int,
        format_amount=lambda value, *args: str(value),
        coin_name=lambda: 'Litecoin',
        _log=Mock(), ticker=lambda: 'LTC')
    validator.defaultMaxFeeRate = FeeValidator.defaultMaxFeeRate
    validator.makeIntFromSetting = lambda *args: FeeValidator.makeIntFromSetting(validator, *args)
    FeeValidator.updateFeeValidationSettings(validator, 'mainnet')
    validator.get_fee_rate = lambda target=2: BTCInterface.get_fee_rate(validator, target)
    validator.getHardMinFee = lambda: FeeValidator.getHardMinFee(validator)
    with patch('socket.socket', side_effect=AssertionError('network prohibited')):
        assert backend.estimateFee(2) == 0
        assert validator.get_fee_rate() == (0.00001, 'electrum_default')
        try:
            FeeValidator.validateFeeRate(validator, int(case['max_ltc_fee_rate']), Concepts.OFFER)
        except ValueError as error:
            diagnostic = m.stock_refusal({'error': str(error)})
            assert 'stock_fee_rate_too_high' in diagnostic
            assert 'source=electrum_default' in diagnostic
        else:
            raise AssertionError('ceiling incorrectly admitted as selected fee')
        FeeValidator.validateFeeRate(validator, int(case['ltc_fee_rate']), Concepts.OFFER)
        # The upstream minimum-relay exception applies to offers, not bids.
        settings['min_relay_fee'] = 0.00002
        assert validator.get_fee_rate() == (0.00002, 'min_relay_fee')
        FeeValidator.validateFeeRate(validator, int(case['max_ltc_fee_rate']), Concepts.OFFER)
        try:
            FeeValidator.validateFeeRate(validator, int(case['max_ltc_fee_rate']), Concepts.BID)
        except ValueError as error:
            diagnostic = m.stock_refusal({'error': str(error)})
            assert 'stock_fee_rate_too_high' in diagnostic and 'limit=8000' in diagnostic
        else:
            raise AssertionError('offer-only minimum-relay exception reached a bid')
    print(json.dumps({'ok': True, 'reference_commit': head, 'actual_offer_parser_and_router': True, 'actual_fee_validator_ceiling_regression': True, 'actual_electrum_estimate_conversion_and_floor': True, 'actual_offer_and_bid_serializers': True, 'actual_accept_router': True, 'wow_requested_fee_override_ignored_by_pinned_parser': True, 'stock_instances': 0, 'network_requests': 0}))

if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--reference':
        qualify_reference(sys.argv[2])
    else:
        unittest.main()
