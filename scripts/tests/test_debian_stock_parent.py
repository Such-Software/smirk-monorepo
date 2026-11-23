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
                        '/json/wallets/XMR': wallet | {'wallet_blocks': 100, 'deposit_address': 'xmr-fixture', 'balance': '0.001100000001'}}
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
