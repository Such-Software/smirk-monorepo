"""Fundless pure tests; no wallet, profile, database or network."""
import copy
import importlib.util
import json
from pathlib import Path
import socket
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).with_name('basicswap-wow-reconciliation.py')
SPEC = importlib.util.spec_from_file_location('wow_reconciliation', SOURCE)
m = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(m)
LOCK_ID, SWEEP_ID, FOREIGN_ID = '11' * 32, '22' * 32, '33' * 32
MAIN, DEPOSIT = 'W' + 'a' * 96, 'W' + 'b' * 96
MAIN_SHA, DEPOSIT_SHA = m.address_hash(MAIN), m.address_hash(DEPOSIT)
CANARY = 'PRIVATE_FIELD_NEVER_PROJECT_OR_LOG'
TRADE, LOCK_FEE, SWEEP_FEE = 100000, 700, 500


def primary(address=MAIN):
    return {'address': address, 'addresses': [{'address': address, 'address_index': 0,
                                              'label': CANARY}]}


def daemon():
    return {'status': 'OK', 'untrusted': False, 'private': CANARY,
            'txs': [{'tx_hash': identifier, 'in_pool': False, 'double_spend_seen': False,
                     'block_height': height, 'confirmations': 5,
                     'as_json': json.dumps({'version': 2, 'unlock_time': 0,
                                           'rct_signatures': {'type': 8, 'txnFee': fee},
                                           'private': CANARY}),
                     'as_hex': CANARY, 'pruned_as_hex': CANARY}
                    for identifier, fee, height in [(LOCK_ID, LOCK_FEE, 100),
                                                     (SWEEP_ID, SWEEP_FEE, 103)]]}


def incoming():
    return {'in': [{'txid': SWEEP_ID, 'type': 'in', 'address': MAIN,
                    'subaddr_index': {'major': 0, 'minor': 0},
                    'amount': TRADE - SWEEP_FEE, 'fee': SWEEP_FEE,
                    'height': 103, 'confirmations': 4, 'locked': False, 'unlock_time': 0,
                    'note': CANARY, 'payment_id': CANARY, 'tx_key': CANARY,
                    'destinations': [{'address': CANARY}]}], 'unknown': CANARY}


def expectation():
    return {'lock_txid': LOCK_ID, 'sweep_txid': SWEEP_ID,
            'main_address_sha256': MAIN_SHA, 'trade_amount_atoms': TRADE,
            'required_confirmations': 3, 'max_lock_fee_atoms': LOCK_FEE,
            'max_sweep_fee_atoms': SWEEP_FEE}


def assert_receipt(chain=None, before=None, transfers=None, after=None, expected=None):
    return m.assert_wow_receipt(daemon() if chain is None else chain,
                               primary() if before is None else before,
                               incoming() if transfers is None else transfers,
                               primary() if after is None else after,
                               **(expectation() if expected is None else expected))


class JsonTests(unittest.TestCase):
    def test_duplicate_nonfinite_malformed_and_oversized_json_refuse(self):
        for value in ('{"status":"OK","status":"' + CANARY + '"}',
                      '{"fee":NaN}', '{"fee":Infinity}', '{"fee":' + CANARY,
                      '\ud800', b'\xff', ' ' * (m.MAX_JSON + 1)):
            with self.subTest(kind=type(value).__name__), self.assertRaises(m.Refusal) as caught:
                m.decode_json(value)
            self.assertNotIn(CANARY, str(caught.exception))

    def test_utf8_bound_is_bytes_and_deep_json_has_static_refusal(self):
        raw = json.dumps({'label': 'é' * 30}, ensure_ascii=False)
        self.assertLess(len(raw), 60)
        with self.assertRaises(m.Refusal):
            m.decode_json(raw, 60)
        self.assertEqual(m.decode_json('{"ok":true}'), {'ok': True})
        with self.assertRaises(m.Refusal):
            m.decode_json('[' * 1500 + '0' + ']' * 1500)


class DaemonTests(unittest.TestCase):
    def project(self, value, **kwargs):
        return m.project_wow_daemon(value, lock_txid=LOCK_ID, sweep_txid=SWEEP_ID, **kwargs)

    def test_empty_vector_omission_preserves_exact_found_ids(self):
        raw = daemon()
        raw['untrusted'] = True
        projected = self.project(raw)
        self.assertEqual([row['txid'] for row in projected['transactions']], [LOCK_ID, SWEEP_ID])
        self.assertEqual(projected['transactions'][0]['fee_atoms'], str(LOCK_FEE))
        self.assertIs(projected['untrusted'], True)
        for row in projected['transactions']:
            self.assertFalse(row['transaction_hash_independently_verified'])
            self.assertFalse(row['canonical_chain_independently_verified'])
        self.assertNotIn(CANARY, json.dumps(projected))

    def test_missing_transactions_are_unknown_and_never_zero_fee(self):
        for value in ({'status': 'OK', 'untrusted': False, 'missed_tx': [LOCK_ID, SWEEP_ID]},
                      {**daemon(), 'txs': [daemon()['txs'][0]], 'missed_tx': [SWEEP_ID]}):
            projected = self.project(value)
            row = projected['transactions'][1]
            self.assertEqual(row['txid'], SWEEP_ID)
            self.assertIsNone(row['fee_atoms'])
            self.assertIsNone(row['confirmations'])
            with self.assertRaises(m.Refusal):
                assert_receipt(chain=value)

    def test_null_duplicate_foreign_overlap_and_incomplete_coverage_refuse(self):
        changes = [lambda x: x.update(txs=None), lambda x: x.update(missed_tx=None),
                   lambda x: x.update(txs=[]), lambda x: x.pop('txs'),
                   lambda x: x.update(missed_tx=[SWEEP_ID]),
                   lambda x: x.update(missed_tx=[FOREIGN_ID]),
                   lambda x: x.update(txs=[], missed_tx=[LOCK_ID, LOCK_ID]),
                   lambda x: x['txs'][1].update(tx_hash=LOCK_ID),
                   lambda x: x['txs'][1].update(tx_hash=FOREIGN_ID)]
        for change in changes:
            raw = daemon()
            change(raw)
            with self.subTest(change=changes.index(change)), self.assertRaises(m.Refusal):
                self.project(raw)

    def test_pool_or_double_spend_projects_but_cannot_satisfy_receipt(self):
        for field in ('in_pool', 'double_spend_seen'):
            value = daemon()
            value['txs'][1][field] = True
            result = self.project(value)
            self.assertEqual(result['transactions'][1]['txid'], SWEEP_ID)
            with self.subTest(field=field), self.assertRaises(m.Refusal):
                assert_receipt(chain=value)

    def test_scalar_flags_heights_fees_and_decoded_bounds_are_strict(self):
        for field, value in [('in_pool', 0), ('double_spend_seen', 0),
                             ('block_height', True), ('block_height', 0),
                             ('confirmations', -1), ('confirmations', m.U64 + 1),
                             ('as_json', None), ('as_json', ' ' * (m.MAX_DECODED_TX + 1))]:
            raw = daemon()
            raw['txs'][0][field] = value
            with self.subTest(field=field), self.assertRaises(m.Refusal):
                self.project(raw)
        for fee in (-1, True, '500', 0.5, m.U64 + 1):
            raw = daemon()
            tx = json.loads(raw['txs'][0]['as_json'])
            tx['rct_signatures']['txnFee'] = fee
            raw['txs'][0]['as_json'] = json.dumps(tx)
            with self.subTest(fee=fee), self.assertRaises(m.Refusal):
                self.project(raw)

    def test_expected_ids_and_response_status_are_not_inferred(self):
        for lock, sweep in [(True, SWEEP_ID), (LOCK_ID, LOCK_ID), (LOCK_ID, CANARY)]:
            with self.assertRaises(m.Refusal):
                m.project_wow_daemon(daemon(), lock_txid=lock, sweep_txid=sweep)
        for key, value in [('status', 'BUSY'), ('untrusted', 0)]:
            raw = daemon()
            raw[key] = value
            with self.assertRaises(m.Refusal):
                self.project(raw)

    def test_lock_only_is_a_projection_not_a_complete_receipt(self):
        raw = daemon()
        raw['txs'].pop()
        result = m.project_wow_daemon(raw, lock_txid=LOCK_ID)
        self.assertEqual(result['transactions'][0]['txid'], LOCK_ID)
        with self.assertRaises(m.Refusal):
            assert_receipt(chain=raw)


class RecipientTests(unittest.TestCase):
    def project(self, value):
        return m.project_wow_incoming(value, sweep_txid=SWEEP_ID,
                                     main_address_sha256=MAIN_SHA, trade_amount_atoms=TRADE)

    def test_distinct_deposit_is_never_used_as_primary(self):
        self.assertNotEqual(MAIN_SHA, DEPOSIT_SHA)
        m.check_primary_address(primary(), MAIN_SHA)
        with self.assertRaises(m.Refusal):
            m.check_primary_address(primary(DEPOSIT), MAIN_SHA)
        raw = incoming()
        raw['in'][0]['address'] = DEPOSIT
        with self.assertRaises(m.Refusal):
            self.project(raw)

    def test_primary_top_and_indexed_identity_must_both_match(self):
        for change in [lambda x: x['addresses'][0].update(address=DEPOSIT),
                       lambda x: x['addresses'][0].update(address_index=False),
                       lambda x: x['addresses'][0].update(address_index=1),
                       lambda x: x.update(addresses=[]), lambda x: x.update(addresses=None)]:
            raw = primary()
            change(raw)
            with self.assertRaises(m.Refusal):
                m.check_primary_address(raw, MAIN_SHA)

    def test_exact_primary_incoming_and_filtered_projection(self):
        result = self.project(incoming())
        self.assertEqual(result['received_atoms'], str(TRADE - SWEEP_FEE))
        self.assertEqual(result['recipient_address_sha256'], MAIN_SHA)
        self.assertIs(result['locked'], False)
        self.assertFalse(result['spendability_verified'])
        serialized = json.dumps(result)
        for secret in (CANARY, MAIN, DEPOSIT):
            self.assertNotIn(secret, serialized)

    def test_missing_recipient_stays_unknown(self):
        for raw in ({}, {'in': []}, {'in': [{**incoming()['in'][0], 'txid': FOREIGN_ID}]}):
            value = self.project(raw)
            self.assertIsNone(value['received_atoms'])
            with self.assertRaises(m.Refusal):
                assert_receipt(transfers=raw)

    def test_outgoing_address_and_unconfirmed_categories_never_prove_receipt(self):
        raw = incoming()
        raw['in'][0]['type'] = 'out'
        with self.assertRaises(m.Refusal):
            self.project(raw)
        for category in ('out', 'pending', 'failed', 'pool'):
            raw = incoming()
            raw[category] = raw.pop('in')
            with self.subTest(category=category), self.assertRaises(m.Refusal):
                self.project(raw)

    def test_scalar_index_duplicate_and_inventory_limits_refuse(self):
        fields = [('amount', 0), ('amount', TRADE + 1), ('amount', True), ('fee', -1),
                  ('locked', 0), ('height', 0), ('confirmations', True), ('unlock_time', None),
                  ('subaddr_index', {'major': False, 'minor': 0}),
                  ('subaddr_index', {'major': 0, 'minor': 1})]
        for field, value in fields:
            raw = incoming()
            raw['in'][0][field] = value
            with self.subTest(field=field), self.assertRaises(m.Refusal):
                self.project(raw)
        for n in (2, m.MAX_INCOMING + 1):
            raw = incoming()
            raw['in'] *= n
            with self.assertRaises(m.Refusal):
                self.project(raw)


class AccountingTests(unittest.TestCase):
    def test_complete_reported_receipt_has_exact_bounded_arithmetic(self):
        result = assert_receipt()
        self.assertEqual(result['total_observed_fee_atoms'], str(LOCK_FEE + SWEEP_FEE))
        self.assertEqual(result['trade_amount_atoms'], str(TRADE))
        self.assertTrue(result['net_recipient_plus_sweep_fee_matches_trade'])
        self.assertTrue(result['recipient_and_daemon_height_agree'])
        for key in ('private_lock_amount_verified', 'key_image_spend_linkage_verified',
                    'financial_authority', 'settlement_verified'):
            self.assertIs(result[key], False)
        self.assertNotIn(CANARY, json.dumps(result))

    def test_untrusted_daemon_projection_cannot_satisfy_strict_receipt(self):
        raw = daemon()
        raw['untrusted'] = True
        projected = m.project_wow_daemon(raw, lock_txid=LOCK_ID, sweep_txid=SWEEP_ID)
        self.assertIs(projected['untrusted'], True)
        with self.assertRaises(m.Refusal) as caught:
            assert_receipt(chain=raw)
        self.assertNotIn(CANARY, str(caught.exception))

    def test_both_primary_observations_are_required(self):
        for side in ('before', 'after'):
            with self.subTest(side=side), self.assertRaises(m.Refusal):
                assert_receipt(**{side: primary(DEPOSIT)})

    def test_locked_low_depth_height_or_accounting_mismatch_refuses(self):
        for field, value in [('locked', True), ('confirmations', 2), ('height', 102),
                             ('fee', SWEEP_FEE + 1), ('amount', TRADE - SWEEP_FEE - 1)]:
            raw = incoming()
            raw['in'][0][field] = value
            with self.subTest(field=field), self.assertRaises(m.Refusal):
                assert_receipt(transfers=raw)
        for index in (0, 1):
            raw = daemon()
            raw['txs'][index]['confirmations'] = 2
            with self.assertRaises(m.Refusal):
                assert_receipt(chain=raw)

    def test_fee_limits_and_explicit_policy_are_mandatory(self):
        fields = [('max_lock_fee_atoms', LOCK_FEE - 1), ('max_sweep_fee_atoms', SWEEP_FEE - 1),
                  ('max_lock_fee_atoms', True), ('required_confirmations', 0),
                  ('required_confirmations', 1001), ('trade_amount_atoms', None),
                  ('trade_amount_atoms', TRADE + 1), ('main_address_sha256', DEPOSIT_SHA)]
        for field, value in fields:
            expected = expectation()
            expected[field] = value
            with self.subTest(field=field), self.assertRaises(m.Refusal):
                assert_receipt(expected=expected)

    def test_functions_do_not_perform_io_or_modify_inputs(self):
        inputs = [daemon(), primary(), incoming(), primary()]
        saved = copy.deepcopy(inputs)
        with patch('builtins.open', side_effect=AssertionError('unexpected file read')), \
             patch.object(socket, 'socket', side_effect=AssertionError('unexpected socket')):
            value = m.assert_wow_receipt(*inputs, **expectation())
        self.assertEqual(inputs, saved)
        self.assertTrue(value['provided_primary_identities_match'])

    def test_amount_bound_is_parameterized_not_a_fixed_trade(self):
        raw = incoming()
        raw['in'][0]['amount'] = 2 * TRADE - SWEEP_FEE
        expected = expectation()
        expected['trade_amount_atoms'] = 2 * TRADE
        self.assertEqual(assert_receipt(transfers=raw, expected=expected)['trade_amount_atoms'],
                         str(2 * TRADE))


if __name__ == '__main__':
    unittest.main()
