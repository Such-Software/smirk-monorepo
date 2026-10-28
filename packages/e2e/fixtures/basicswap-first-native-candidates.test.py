"""Synthetic public mapping only. No wallet, snapshot, credential or network."""
import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('candidates', Path(__file__).with_name('basicswap-first-native-candidates.py'))
m = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(m)
OFFER, BID, LOCK, CLAIM, SWEEP = '11' * 28, '22' * 28, '33' * 32, '44' * 32, '55' * 32
CANARY = 'UNPROJECTED_SYNTHETIC_FIELD'


def inputs():
    case = {'schema': 1, 'kind': 'native-first-leader-public-case', 'case32': m.CASE32,
            'network': 'mainnet', 'direction': 'LtcForWow', 'offer': {'offerId28': OFFER},
            'financialAuthority': False, 'stockReceiptVerified': False}
    bid = {'schema': 1, 'kind': 'stock-native-leader-bid', 'offerId28': OFFER, 'bidId28': BID,
           'stockAcknowledgementOnly': True, 'financialAuthority': False, 'settlementVerified': False}
    projection = {'source': 'basicswap-v0.19.0-schema40-public-projection', 'referenceCommit': m.REFERENCE,
                  'offerId': OFFER, 'bidId': BID, 'coinFrom': 'LTC', 'coinTo': 'WOW',
                  'transactions': {kind: {'txid': txid, 'evidence': 'recorded_only',
                                          'recordedChainHeight': 999999, 'extra': CANARY}
                                   for kind, txid in [('wow_lock', LOCK), ('ltc_claim', CLAIM), ('wow_redeem', SWEEP)]}}
    return case, bid, projection


def daemon(sweep=False):
    return {'status': 'OK', 'untrusted': False,
            'txs': [{'tx_hash': txid, 'in_pool': False, 'double_spend_seen': False,
                     'block_height': 100, 'confirmations': 10, 'ignored': CANARY,
                     'as_json': json.dumps({'version': 2, 'unlock_time': 0,
                                           'rct_signatures': {'type': 8, 'txnFee': 10}})}
                    for txid in ([LOCK, SWEEP] if sweep else [LOCK])]}


def ltc_chain():
    header = b'\x00' * 36 + bytes.fromhex(CLAIM)[::-1] + b'\x00' * 4 + (504365055).to_bytes(4, 'little') + b'\x00' * 4
    return {'proof': {'block_height': 100, 'merkle': [], 'pos': 0},
            'header_hex': header.hex(), 'height': 100, 'tip_height': 105}


class CandidateTests(unittest.TestCase):
    def candidate(self, chain=None, args=None, kind='wow-deposit', observed_at=123):
        return m.candidate(*(inputs() if args is None else args), kind=kind,
                           chain=daemon() if chain is None else chain, observed_at=observed_at)

    def test_exact_r8_payload_uses_chain_not_peer_and_leaks_no_extra_fields(self):
        value = self.candidate()
        self.assertEqual(value, {'schema': 1, 'kind': 'wow-deposit', 'case32': m.CASE32,
                                'offerId28': OFFER, 'bidId28': BID, 'transaction32': LOCK,
                                'confirmations': 10, 'observedAt': 123})
        self.assertNotIn(CANARY, json.dumps(value))
        self.assertLess(len(json.dumps(value).encode()), 4096)

    def test_context_drift_and_foreign_stock_bid_refuse(self):
        for index, key, value in [(0, 'case32', '00' * 32), (0, 'network', 'testnet'),
                                  (1, 'offerId28', 'aa' * 28), (1, 'bidId28', 'bb' * 28),
                                  (2, 'bidId', 'cc' * 28), (2, 'referenceCommit', 'dd' * 20),
                                  (2, 'coinFrom', 'WOW')]:
            args = inputs()
            args[index][key] = value
            with self.subTest(key=key), self.assertRaises(m.CandidateRefusal):
                self.candidate(args=args)

    def test_missing_id_never_falls_back_to_spender_or_peer_state(self):
        args = inputs()
        args[2]['transactions']['wow_lock'] = {'txid': None, 'evidence': 'missing',
                                              'recordedSpenderTxid': LOCK, 'recordedState': 8}
        with self.assertRaises(m.CandidateRefusal):
            self.candidate(args=args)

    def test_wow_floor_pool_untrusted_double_spend_and_foreign_ids_refuse(self):
        for key, value in [('confirmations', 9), ('confirmations', True), ('in_pool', True),
                           ('double_spend_seen', True), ('tx_hash', 'aa' * 32)]:
            chain = daemon()
            chain['txs'][0][key] = value
            with self.subTest(key=key), self.assertRaises((m.CandidateRefusal, m.wow.Refusal)):
                self.candidate(chain)
        chain = daemon()
        chain['untrusted'] = True
        with self.assertRaises(m.CandidateRefusal):
            self.candidate(chain)

    def test_ltc_binds_selected_claim_to_real_merkle_verifier(self):
        # Only PoW cost is mocked, as in the existing portable proof vectors.
        # The real parser, Merkle root and exact claim ID checks still execute.
        with patch.object(m.ltc.hashlib, 'scrypt', return_value=b'\x00' * 32):
            value = self.candidate(ltc_chain(), kind='ltc-claim')
            self.assertEqual((value['transaction32'], value['confirmations']), (CLAIM, 6))
            wrong = inputs()
            wrong[2]['transactions']['ltc_claim']['txid'] = 'aa' * 32
            with self.assertRaises(m.ltc.Refusal):
                self.candidate(ltc_chain(), args=wrong, kind='ltc-claim')
            chain = ltc_chain()
            chain['tip_height'] = 104
            with self.assertRaises(m.CandidateRefusal):
                self.candidate(chain, kind='ltc-claim')

    def test_peer_confirmations_cannot_replace_chain_proof(self):
        for chain in ({'confirmations': 100}, {'peerConfirmations': 100}, {}):
            with self.assertRaises(m.CandidateRefusal):
                self.candidate(chain, kind='ltc-claim')
        for value in (True, -1, 9007199254740992):
            with self.assertRaises(m.CandidateRefusal):
                self.candidate(observed_at=value)

    def test_sweep_is_typed_observation_not_settlement_or_recipient_credit(self):
        value = m.sweep_observation(*inputs(), chain=daemon(True), observed_at=123)
        self.assertEqual(value['transaction32'], SWEEP)
        self.assertEqual(value['confirmations'], 10)
        for key in ('settlementQualified', 'financialAuthority', 'recipientCreditVerified'):
            self.assertIs(value[key], False)
        args = inputs()
        del args[2]['transactions']['wow_redeem']
        args[2]['transactions']['wow_lock']['recordedSpenderTxid'] = SWEEP
        with self.assertRaises(m.CandidateRefusal):
            m.sweep_observation(*args, chain=daemon(True), observed_at=123)
        chain = daemon(True)
        chain['txs'][1]['confirmations'] = 9
        with self.assertRaises(m.CandidateRefusal):
            m.sweep_observation(*inputs(), chain=chain, observed_at=123)


if __name__ == '__main__':
    unittest.main()
