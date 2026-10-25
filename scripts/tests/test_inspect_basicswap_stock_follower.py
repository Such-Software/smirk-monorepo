#!/usr/bin/env python3
"""Synthetic metadata and inert transports; no live profile or credential access."""
import copy
import hashlib
import http.client
import io
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

SOURCE = Path(__file__).resolve().parents[1] / 'inspect-basicswap-stock-follower.py'
spec = importlib.util.spec_from_file_location('passive_follower', SOURCE)
p = importlib.util.module_from_spec(spec); spec.loader.exec_module(p)


def review():
    process = {'pid': 21, 'ppid': 20, 'uid': os.getuid(), 'ruid': os.getuid(),
               'started_seconds': 10, 'started_micros': 2, 'executable': '/fixture/python', 'executable_sha256': '1' * 64}
    stock = {'peer': 'peer-b', 'reference': '/fixture/stock', 'plan': {'path': '/fixture/plan.json', 'sha256': p.STOCK_PLAN_SHA},
             'profile': '/fixture/profiles/peer-b', 'profile_node': {'device': '1', 'inode': '2'},
             'configuration_complete': {'path': '/fixture/profiles/peer-b/configuration-complete.json', 'sha256': '3' * 64},
             'main_address_sha256': p.sha(b'public-primary'), 'deposit_address_sha256': p.sha(b'public-deposit'),
             'engine': dict(process), 'supervisor': dict(process, pid=20, ppid=1),
             'wallet': dict(process, pid=22, executable='/fixture/wallet'), 'wallet_port': 38798}
    return {'schema': 1, 'operation': 'inspect_passive_stock_follower', 'source_sha256': '4' * 64,
            'reviewed_at': 100, 'valid_until': 200,
            'native_case': {'case_id': '5' * 64, 'source_commit': '6' * 40, 'wasm_sha256': '7' * 64,
                            'backend_identity32': '8' * 64, 'direction': 'LtcForWow', 'ltc_atoms': '101000',
                            'wow_atoms': '10000000000', 'max_wow_source_fee_atoms': '1000000000'},
            'stock': stock, 'sources': {k: {'path': '/fixture/' + k + '.py', 'sha256': v} for k, v in p.SUPPORT.items()},
            'history': {'e655_completion': {'path': '/fixture/e655.json', 'sha256': '9' * 64}},
            'campaign_snapshot': {'path': '/fixture/campaign.json', 'sha256': 'a' * 64}}


def address():
    return {'address': 'public-primary', 'addresses': [{'address_index': 0, 'address': 'public-primary'},
                                                       {'address_index': 1, 'address': 'public-deposit'}]}


def tip(height=40, block='b' * 64):
    return {'status': 'OK', 'nettype': 'mainnet', 'untrusted': False, 'height': height, 'top_block_hash': block}


class Answers:
    def __init__(self, sequence, answers):
        self.sequence, self.answers, self.calls = sequence, answers, []
    def call(self, method, params):
        assert (method, params) == self.sequence[len(self.calls)]
        self.calls.append((method, params))
        return copy.deepcopy(self.answers[len(self.calls) - 1])


def inputs(unlocked=15000000000, height=40, final=None):
    wallet = Answers(p.WALLET_CALLS, [address(), {'balance': 20000000000, 'unlocked_balance': unlocked},
                                     {'height': height}, address()])
    daemon = Answers(p.DAEMON_CALLS, [tip(), {'status': 'OK', 'fee': 260000000, 'quantization_mask': 10000}, final or tip()])
    return wallet, daemon


class PassiveTests(unittest.TestCase):
    def test_review_binds_new_case_amounts_source_and_exact_original_processes(self):
        valid = review(); p.validate(valid, '4' * 64, 150)
        for change in (lambda v: v['native_case'].update(ltc_atoms='100000'),
                       lambda v: v['native_case'].update(wow_atoms='100000000'),
                       lambda v: v['native_case'].update(max_wow_source_fee_atoms='0'),
                       lambda v: v['stock']['wallet'].update(ppid=99),
                       lambda v: v['stock']['engine'].update(uid=os.getuid() + 1),
                       lambda v: v['sources']['http_reader'].update(sha256='0' * 64),
                       lambda v: v.update(valid_until=140),
                       lambda v: v['native_case'].update(extra_authority=True)):
            changed = copy.deepcopy(valid); change(changed)
            with self.assertRaises(p.Refusal): p.validate(changed, '4' * 64, 150)

    def test_metadata_never_reads_a_credential_or_loads_a_runtime(self):
        value = review(); visited = []
        def public(ref, maximum=256 * 1024):
            visited.append(ref['path'])
            if ref == value['stock']['plan']:
                return json.dumps({'network': 'mainnet', 'reference': '/fixture/stock', 'directory': '/fixture/profiles',
                                   'wow_daemon': {'host': '127.0.0.1', 'port': 34568}}).encode()
            if ref == value['stock']['configuration_complete']:
                return json.dumps({'source': p.PIN, 'plan_sha256': p.STOCK_PLAN_SHA, 'profile_node': [1, 2],
                                   'config_sha256': {'wownero/wownero-wallet-rpc.conf': 'c' * 64}}).encode()
            if ref == value['history']['e655_completion']:
                return json.dumps({'case_id': p.E655, 'reference_case_conditions_met': True,
                                   'original_capital_reservations_retained': True}).encode()
            return b'{}'
        with patch.object(p, 'reference', side_effect=public), patch.object(p.subprocess, 'check_output', side_effect=[p.PIN.encode(), b'']), \
             patch.object(p, 'support_modules', side_effect=AssertionError('runtime imported')):
            result = p.metadata(value)
        self.assertEqual(result['config_sha256'], 'c' * 64)
        self.assertFalse(any(path.endswith('local-controller-auth.json') or path.endswith('wownero-wallet-rpc.conf') for path in visited))

    def test_default_cli_is_check_only_and_bad_expectation_refuses_before_metadata(self):
        value = review(); own = b'public-source'; value['source_sha256'] = p.sha(own)
        raw = json.dumps(value).encode()
        with patch.object(p, 'read_bytes', side_effect=[raw, own]), patch.object(p.time, 'time', return_value=150), \
             patch.object(p, 'metadata', return_value={}) as meta, patch.object(p, 'observe') as observe:
            result = p.run(['--review', '/fixture/review.json'])
            self.assertFalse(result['auth_read']); self.assertFalse(result['network_requested'])
            observe.assert_not_called(); meta.assert_called_once()
        with patch.object(p, 'read_bytes', side_effect=[raw, own]), patch.object(p.time, 'time', return_value=150), \
             patch.object(p, 'metadata') as meta:
            with self.assertRaises(p.Refusal): p.run(['--review', '/fixture/review.json', '--observe', '--expect-review', '0' * 64])
            meta.assert_not_called()

    def test_success_is_cached_coverage_not_financial_or_complete_affordability(self):
        wallet, daemon = inputs(); result = p.collect(wallet, daemon, review(), p.Budget(time.time() + 60))
        self.assertTrue(result['cached_unlocked_covers_requested_atoms'])
        self.assertFalse(result['affordability_verified']); self.assertFalse(result['engine_reservations_checked'])
        self.assertEqual(wallet.calls, list(p.WALLET_CALLS)); self.assertEqual(daemon.calls, list(p.DAEMON_CALLS))
        wallet, daemon = inputs(unlocked=100)
        self.assertFalse(p.collect(wallet, daemon, review(), p.Budget(time.time() + 60))['cached_unlocked_covers_requested_atoms'])

    def test_address_switch_locked_balance_stale_height_and_reorg_refuse(self):
        for change in (lambda w, d: w.answers[-1].update(address='other-public'),
                       lambda w, d: w.answers[1].update(unlocked_balance=30000000000),
                       lambda w, d: w.answers[1].update(multisig_import_needed=True),
                       lambda w, d: w.answers[2].update(height=30),
                       lambda w, d: d.answers[-1].update(top_block_hash='c' * 64),
                       lambda w, d: d.answers[1].update(fee=0),
                       lambda w, d: d.answers[-1].update(nettype='testnet')):
            wallet, daemon = inputs(); change(wallet, daemon)
            with self.assertRaises(p.Refusal): p.collect(wallet, daemon, review(), p.Budget(time.time() + 60))

    def test_small_forward_tip_advance_can_be_read_without_wallet_refresh(self):
        wallet, daemon = inputs(height=40, final=tip(41, 'c' * 64))
        result = p.collect(wallet, daemon, review(), p.Budget(time.time() + 60))
        self.assertEqual(result['daemon_height_count'], 41)
        self.assertTrue(all(method not in ('refresh', 'open_wallet', 'store', 'rescan_blockchain') for method, _ in wallet.calls))

    def test_budget_fences_time_reversal_expiry_bytes_and_requests(self):
        with patch.object(p.time, 'monotonic', return_value=100), patch.object(p.time, 'time', return_value=200):
            b = p.Budget(250); b.check()
        for mono, wall in ((99, 201), (131, 201), (101, 251), (101, 199)):
            with patch.object(p.time, 'monotonic', return_value=mono), patch.object(p.time, 'time', return_value=wall):
                with self.assertRaises(p.Refusal): b.check()
        with patch.object(p.time, 'monotonic', return_value=101), patch.object(p.time, 'time', return_value=201):
            b.total = p.MAX_BYTES + 1
            with self.assertRaises(p.Refusal): b.check()
            b.total = 0; b.requests = p.MAX_REQUESTS + 1
            with self.assertRaises(p.Refusal): b.check()

    def test_wire_stream_reads_at_most_one_detection_byte_past_remaining_budget(self):
        reads = []
        class Raw(io.BytesIO):
            def read(self, size=-1): reads.append(size); return super().read(size)
        class Response:
            def __init__(self): self.fp = Raw(b'public-response-body')
        budget = p.Budget(time.time() + 60); budget.total = p.MAX_BYTES - 3
        response = p.bounded_response(SimpleNamespace(BoundedResponse=Response), budget)()
        remaining = p.MAX_BYTES - budget.total
        with self.assertRaises(p.Refusal): response.fp.read(100)
        self.assertLessEqual(reads[0], remaining + 1)
        self.assertEqual(budget.total, p.MAX_BYTES + 1)
        with self.assertRaises(p.Refusal): response.fp.readline()
        self.assertEqual(len(reads), 1)

    def test_existing_timer_refuses_before_runtime_setup(self):
        with patch.object(p.sys, 'platform', 'darwin'), patch.object(p.resource, 'getrlimit', return_value=(0, 0)), \
             patch.object(p.signal, 'getitimer', return_value=(5.0, 0.0)), \
             patch.object(p, 'observe_inner') as inner, patch.object(p.signal, 'signal') as handler:
            with self.assertRaises(p.Refusal): p.observe({'valid_until': time.time() + 60}, {})
            inner.assert_not_called(); handler.assert_not_called()

    def test_current_fee_bands_are_retained_without_choosing_a_spend(self):
        wallet, daemon = inputs(); daemon.answers[1]['fees'] = [10, 20, 30, 40]
        result = p.collect(wallet, daemon, review(), p.Budget(time.time() + 60))
        self.assertEqual(result['fee_rate_bands_atoms_per_byte'], ['10', '20', '30', '40'])
        self.assertEqual(result['fee_per_byte_atoms'], '10')
        wallet, daemon = inputs(); daemon.answers[1]['fees'] = [10, False]
        with self.assertRaises(p.Refusal): p.collect(wallet, daemon, review(), p.Budget(time.time() + 60))

    def test_json_unknown_causes_never_reflect_payloads(self):
        for raw in (b'{"a":1,"a":2}', b'{"a":NaN}', b'not json'):
            with self.assertRaises(p.Refusal): p.decode(raw)
        value = object()
        self.assertEqual(p.cause(RuntimeError(value)), 'passive_result_unknown')
        class SupportRefusal(Exception): pass
        with patch.object(p, 'SUPPORT_CAUSES', [(SupportRefusal, {'wallet_not_open'})]):
            self.assertEqual(p.cause(SupportRefusal('wallet_not_open')), 'wallet_not_open')
            self.assertEqual(p.cause(SupportRefusal(value)), 'passive_result_unknown')

    def test_symlink_metadata_and_changed_contents_refuse(self):
        # Keep the fixture under owned source, outside world-writable temporary roots.
        with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent) as temp:
            root = Path(temp).resolve(); original = root / 'metadata.json'; original.write_bytes(b'{}'); original.chmod(0o600)
            link = root / 'link.json'; link.symlink_to(original)
            self.assertEqual(p.read_bytes(original), b'{}')
            with self.assertRaises(p.Refusal): p.read_bytes(link)
            with self.assertRaises(p.Refusal): p.reference({'path': str(original), 'sha256': '0' * 64})


class RpcTests(unittest.TestCase):
    def fixture(self, refuse=False):
        events = []
        class Guarded(http.client.HTTPConnection):
            def connect(self):
                events.append('connect')
                if refuse: raise p.Refusal('wallet_accepted_owner_unconfirmed')
                self.connected_socket = object(); self.sock = self.connected_socket; events.append('accepted')
            def check(self):
                p.need(self.sock is self.connected_socket and self.sock is not None, 'wallet_connection_changed')
            def close(self): self.sock = None; events.append('close')
        class Transport:
            def __init__(self, connection): self.connection = connection
        class Rpc:
            def __init__(self, url, transport): self.transport = transport
            def request_id(self): return 1
            def json_request(self, body, **kwargs):
                self.transport.connection.check(); self.transport.connection.requests += 1
                events.append('http'); return json.dumps({'jsonrpc': '2.0', 'id': 1, 'result': address()})
        def credential(accepted):
            accepted(); self.assertIn('accepted', events); self.assertNotIn('http', events); events.append('credential')
            return object(), object()
        old = SimpleNamespace(GuardedConnection=Guarded, FixedTransport=Transport, BoundedResponse=http.client.HTTPResponse,
                              rpc_result=lambda raw, request_id: raw['result'])
        cached = SimpleNamespace(response_class=lambda old, wire: http.client.HTTPResponse)
        rpc = p.CachedRpc(old, cached, SimpleNamespace(port=38798), credential, Rpc, p.Budget(time.time() + 60), lambda: None)
        return rpc, events

    def test_accepted_connection_precedes_borrow_and_http_and_closes(self):
        rpc, events = self.fixture(); rpc.call('get_address', {'account_index': 0})
        self.assertLess(events.index('accepted'), events.index('credential'))
        self.assertLess(events.index('credential'), events.index('http')); self.assertEqual(events[-1], 'close')

    def test_ownership_refusal_never_borrows_credentials_or_sends_request(self):
        rpc, events = self.fixture(refuse=True)
        with self.assertRaises(p.Refusal): rpc.call('get_address', {'account_index': 0})
        self.assertNotIn('credential', events); self.assertNotIn('http', events); self.assertEqual(events[-1], 'close')

    def test_no_method_parameter_changes_or_automatic_retry(self):
        for method, params in (('refresh', {}), ('get_balance', {'account_index': 0}), ('get_address', {'account_index': 1})):
            rpc, events = self.fixture()
            with self.assertRaises(p.Refusal): rpc.call(method, params)
            self.assertEqual(events, [])
        rpc, events = self.fixture(refuse=True)
        with self.assertRaises(p.Refusal): rpc.call('get_address', {'account_index': 0})
        self.assertEqual(events.count('connect'), 1)
        with self.assertRaises(p.Refusal): rpc.call('get_address', {'account_index': 0})
        self.assertEqual(events.count('connect'), 1)

    def test_daemon_rejects_non_read_methods_before_connection(self):
        client = p.DaemonRpc(None, None, {'host': '127.0.0.1', 'port': 1234}, p.Budget(time.time() + 60), lambda: None)
        with patch.object(http.client.HTTPConnection, 'connect', side_effect=AssertionError('network')):
            with self.assertRaises(p.Refusal): client.call('send_raw_transaction', {})


if __name__ == '__main__': unittest.main()
