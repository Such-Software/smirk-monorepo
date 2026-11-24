"""Exercise the same maker preflight with disposable public stock fixtures."""
import hashlib
import importlib.util
import json
from pathlib import Path
from unittest.mock import Mock, patch
import unittest

path = Path(__file__).resolve().parents[1] / 'check-btc-xmr-stock-parent.py'
spec = importlib.util.spec_from_file_location('stock_parent', path)
parent = importlib.util.module_from_spec(spec)
spec.loader.exec_module(parent)


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


class ParentTest(unittest.TestCase):
    def setUp(self):
        self.original = {'assets': {'BTC': {'addressSha256': digest('btc-fixture'), 'balanceAtoms': 0},
                                     'XMR': {'addressSha256': digest('xmr-fixture'), 'balanceAtoms': 1100000001}}}
        self.summary = dict.fromkeys(['num_swapping', 'num_sent_bids', 'num_sent_active_bids', 'num_watched_outputs',
                                      'num_sent_offers', 'num_sent_active_offers', 'num_recv_bids',
                                      'num_recv_active_bids', 'num_available_bids'], 0)
        self.summary['network'] = 'mainnet'
        relay = {'url': parent.RELAY, 'connected': True, 'receiving': True}
        self.net = [{'type': 'nostr', 'enabled': True, 'active': True, 'key_pending_restart': False,
                     'restart_required': False, 'relays': [parent.RELAY], 'relays_receiving': 1,
                     'relay_status': [relay]}]
        wallet = {'expected_seed': True, 'locked': False, 'blocks': 100, 'unconfirmed': '0'}
        self.answers = {'/json': self.summary, '/json/updatestatus': {'current_version': '0.19.2'},
                        '/json/networks': self.net,
                        '/json/wallets/BTC': wallet | {'connection_type': 'rpc', 'deposit_address': 'btc-fixture', 'balance': '0'},
                        '/json/wallets/XMR': wallet | {'wallet_blocks': 100, 'deposit_address': 'xmr-fixture',
                                                      'balance': '0.001100000001', 'max_lock_amount': '0.001025000001'}}
        self.owner = Mock()
        self.calls = []

    def request(self, method, path):
        self.assertEqual(method, 'GET')
        self.calls.append(path)
        return self.answers[path]

    def test_complete_checks_original_maker_wallet_and_stock_readiness(self):
        parent.check_inventory(self.original, self.owner, self.request)
        self.assertEqual(set(self.calls), set(self.answers))
        self.owner.check.assert_called_once_with()

    def test_confirmed_credit_requires_both_exact_growth_and_one_lock_capacity(self):
        wallet = self.answers['/json/wallets/XMR']
        wallet.update(balance='0.001250000001', max_lock_amount='0.001072790001')
        result = parent.check_inventory(self.original, self.owner, self.request, 'a' * 64)
        self.assertEqual(result['maxLockAmountAtoms'], '1072790001')
        self.assertEqual(result['balanceAtoms'], '1250000001')
        self.assertEqual(result['feeCeilingAtoms'], '250000000')
        self.assertEqual(result['predecessorCase32'], parent.PREDECESSOR)
        for field, invalid in [('balance', '0.001249999999'), ('max_lock_amount', '0.000922790001'),
                               ('max_lock_amount', None), ('unconfirmed', '0.000150000000')]:
            with self.subTest(field=field, invalid=invalid), patch.dict(wallet, {field: invalid}), self.assertRaises((parent.debian.reference.Refusal, parent.maker.Refusal)):
                parent.check_inventory(self.original, self.owner, self.request, 'a' * 64)

    def test_same_synced_wallet_with_exact_locked_shortfall_reports_aggregate_pending(self):
        self.original['assets']['XMR']['unconfirmedAtoms'] = 0
        wallet = self.answers['/json/wallets/XMR']
        wallet.update(unconfirmed='0.000150000000')
        with self.assertRaisesRegex(parent.debian.reference.Refusal, 'aggregate_pending_unlock'):
            parent.check_inventory(self.original, self.owner, self.request, 'a' * 64)
        self.owner.check.assert_called_once_with()
        for changed in [
            {'unconfirmed': '0.000149999999'}, {'wallet_blocks': 99},
            {'expected_seed': False}, {'deposit_address': 'foreign'}, {'locked': True},
        ]:
            with self.subTest(changed=changed), patch.dict(wallet, changed):
                with self.assertRaisesRegex(parent.debian.reference.Refusal, 'inventory_changed'):
                    parent.check_inventory(self.original, self.owner, self.request, 'a' * 64)

    def test_generic_fee_quote_cannot_substitute_for_actual_lock_capacity(self):
        with patch.dict(self.answers['/json/wallets/XMR'], {'max_lock_amount':'0.000922790001'}):
            with self.assertRaisesRegex(parent.debian.reference.Refusal, 'lock_capacity_insufficient'):
                parent.check_inventory(self.original, self.owner, self.request)

    def test_closed_or_unbound_credit_cannot_change_original_scope(self):
        with patch.object(parent, 'TOPUP_ACK_SHA256', None), patch.object(parent.maker, 'read_bytes') as read:
            with self.assertRaisesRegex(parent.debian.reference.Refusal, 'credit_selection_closed'):
                parent.checked_credit(self.original)
            read.assert_not_called()
        with patch.object(parent, 'TOPUP_ACK_SHA256', 'a' * 64), patch.object(parent.maker, 'read_bytes', return_value=b'{}'):
            with self.assertRaisesRegex(parent.debian.reference.Refusal, 'credit_receipt_changed'):
                parent.checked_credit(self.original)

    def test_new_bid_wallet_drift_external_relay_and_spoofed_coin_refuse(self):
        for record, field, invalid in [(self.summary, 'num_recv_bids', 1),
                                       (self.answers['/json/wallets/XMR'], 'balance', '0.001100000000'),
                                       (self.answers['/json/wallets/BTC'], 'deposit_address', 'other'),
                                       (self.net[0], 'relays', ['ws://other.invalid'])]:
            with self.subTest(field=field), patch.dict(record, {field: invalid}):
                with self.assertRaises((parent.debian.reference.Refusal, parent.maker.Refusal)):
                    parent.check_inventory(self.original, self.owner, self.request)
        self.owner.check.assert_not_called()

    def test_check_requires_exact_external_receipt_bytes(self):
        with self.assertRaisesRegex(parent.debian.reference.Refusal, 'original_inventory_changed'):
            parent.baseline(json.dumps(self.original).encode())

    def test_controller_secret_used_only_by_private_authorization_closure(self):
        with patch.object(parent.debian.reference, 'checked_bytes', return_value=b'{"http_password":"synthetic-not-a-real-secret"}'):
            self.assertTrue(parent.authenticate().startswith('Basic '))
        with patch.object(parent.debian.reference, 'checked_bytes', return_value=b'{"http_password":false}'):
            with self.assertRaises(parent.debian.reference.Refusal):
                parent.authenticate()


if __name__ == '__main__':
    unittest.main()
