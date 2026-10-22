#!/usr/bin/env python3
"""Fundless completed-history and distinct-enrollment admission properties."""
import ast
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
REFERENCE = None
if '--reference' in sys.argv:
    index = sys.argv.index('--reference')
    if index + 1 == len(sys.argv): raise SystemExit('explicit pinned reference required')
    REFERENCE = Path(sys.argv[index + 1]).resolve()
    del sys.argv[index:index + 2]
SOURCE = Path(__file__).resolve().parents[1] / 'verify-basicswap-completed-history.py'
def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module
h = load('completed_history', SOURCE)
f = load('archive_fixture', SOURCE.parent / 'tests/test_basicswap_completed_case.py')
a = f.a
CASE, REVIEW, OFFER, BID = 'd' * 64, 'e' * 64, 'de' * 28, 'ef' * 28
CANARY = 'SYNTHETIC_NEW_JOURNAL_NEVER_READ'

class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.fx = f.ArchiveTests('test_complete_review_parser_and_natural_exit')
        self.fx.setUp()
        self.addCleanup(self.fx.tearDown)
        self.addCleanup(self.fx.doCleanups)
        self.home, self.now = self.fx.home, self.fx.fixture.now
        self.review = self.fx.complete_review()
        original = a.read_ref(self.review['original']['publication_review'])
        old_profile = a.m.decode((self.fx.fixture.root / 'active-case.json').read_bytes())
        review_ref = f.f.write(self.home / 'archive-review.json', self.review)
        archive = a.Archive(self.review, original, review_ref['sha256'], self.home)
        try:
            archive.begin(); archive.move(); archive.finish()
            self.archive, self.slot = archive.archive, archive.slot
        finally:
            archive.close()
        self.refs = {'source': {'path': str(f.SOURCE), 'sha256': h.ARCHIVE_SHA}, 'review': review_ref,
                     'intent': self.ref(self.slot / 'intent.json'), 'completion': self.ref(self.slot / 'completion.json')}
        self.profile = copy.deepcopy(old_profile)
        self.profile['reviewId'] = REVIEW
        self.profile['reviewed'] = {'synthetic_separately_reviewed': True}
        self.profile['mandate'].update(case_id=list(bytes.fromhex(CASE)), side='Maker', max_wow_fee_rate=2000000000, offer_ttl_secs=3600, ltc_atoms=60000, wow_atoms=50000000000, valid_until=self.now + 86400, selected_fee_rates={'ltc': 500, 'wow': 500000})
        self.profile['admission'].update(case_id=list(bytes.fromhex(CASE)), evidence_digest=list(bytes.fromhex(REVIEW)), valid_until=self.now + 86400)
        self.profile['mandate']['peer_messaging_address'] = original['case']['local_messaging_address']
        self.profile['admission']['local_messaging_address'] = original['case']['peer_messaging_address']
        plan = a.read_ref({'path': original['sources']['stock_plan_path'], 'sha256': original['sources']['stock_plan_sha256']})
        self.profile['admission']['endpoint'] = '127.0.0.1:' + str(12700 + plan['peers']['peer-a'])
        self.root = a.r.root_path(self.home); self.root.mkdir(mode=0o700)
        self.successor = {'case_id': CASE, 'review_id': REVIEW, 'native_peer': 'peer-a', 'root_node': a.r.node(self.root.stat())}
        self.save_successor()
        journal = self.root / ('case-' + CASE); journal.mkdir(mode=0o700)
        f.f.write(journal / 'checkpoint', CANARY.encode())
        self.enterContext(patch.object(h, 'load_archive', return_value=a))
        self.baseline = h.load_completed(self.refs, self.successor, self.home, self.now)
        self.context = {'case_id': CASE, 'review_id': REVIEW, 'offer_id': OFFER, 'bid_id': None,
            'peer_offer_views': {'peer-a': {'created_at': self.now - 1, 'expire_at': self.now + 3599, 'amount_negotiable': 1}, 'peer-b': {'created_at': self.now, 'expire_at': self.now + 3600, 'amount_negotiable': 1}},
            'fee_rates': {'ltc': 500, 'wow': 260000000}}

    def ref(self, path):
        return {'path': str(path), 'sha256': h.sha(path.read_bytes())}

    def save_successor(self):
        self.successor['profile'] = f.f.write(self.root / 'active-case.json', self.profile)
        raw = (self.root / 'active-case.json').read_bytes()
        intent = {'schema': 1, 'caseId': CASE, 'reviewId': REVIEW, 'account': CASE + '/' + REVIEW, 'profileSha256': h.sha(raw), 'profileBytes': raw.decode(), 'admittedAt': self.now}
        self.successor['enrollment_intent'] = f.f.write(self.root / 'enrollment-intent.json', intent)
        self.successor['enrollment_receipt'] = f.f.write(self.root / 'enrollment-receipt.json', {'schema': 1, 'status': 'enrolled-not-financially-qualified', 'intentSha256': self.successor['enrollment_intent']['sha256'], 'caseId': CASE, 'reviewId': REVIEW})

    def rows(self, peer, bid=False):
        rows = copy.deepcopy(self.review['history'][peer])
        view = self.context['peer_offer_views'][peer]
        mandate = self.profile['mandate']
        # Fixed synthetic stock-shaped offer, independently explicit columns.
        rows['offers'].append({'offer_id': OFFER, 'active_ind': 1, 'protocol_version': 7, 'coin_from': 3, 'coin_to': 9, 'amount_from': 60000, 'amount_to': 50000000000, 'min_bid_amount': 60000, 'time_valid': 3600, 'lock_type': 2, 'lock_value': mandate['lock_secs'], 'swap_type': 5, 'addr_from': self.baseline.original['case']['peer_messaging_address'], 'addr_to': self.baseline.original['case']['local_messaging_address'], 'created_at': view['created_at'], 'expire_at': view['expire_at'], 'amount_negotiable': 1, 'rate_negotiable': 0, 'was_sent': int(peer == 'peer-a'), 'bid_reversed': 0, 'auto_accept_type': 0 if peer == 'peer-a' else None, 'message_nets': 'nostr'})
        seq = ((mandate['lock_secs'] + 511) // 512) | (1 << 22)
        rows['xmr_offers'].append({'offer_id': OFFER, 'a_fee_rate': 500, 'b_fee_rate': 260000000, 'lock_time_1': seq, 'lock_time_2': seq})
        if peer == 'peer-a': rows['sentoffers'].append({'offer_id': OFFER})
        if bid:
            rows['bids'].append({'bid_id': BID, 'offer_id': OFFER, 'state': 1 if peer == 'peer-b' else 3, 'in_progress': None, 'amount': 60000, 'amount_to': 50000000000, 'was_sent': 1 if peer == 'peer-b' else None, 'was_received': 1 if peer == 'peer-a' else None})
            rows['xmr_swaps'].append({name: BID if name == 'bid_id' else None for name in a.COLUMNS['xmr_swaps']})
        return rows

    def check(self, rows, peer='peer-b', stage='new_offer_only', context=None):
        return h.check_delta(self.baseline, peer, stage, rows, self.context if context is None else context, self.now)

    def test_new_root_does_not_rebind_or_resume_archived_case(self):
        before = {str(p): (p.stat().st_ino, p.read_bytes()) for base in (self.archive, self.slot, self.root) for p in base.rglob('*') if p.is_file()}
        self.assertEqual(self.baseline.profile['mandate']['ltc_atoms'], 60000)
        self.assertNotIn(CANARY, repr(self.baseline))
        with self.assertRaises(a.Refusal): a.recognize(self.review, self.baseline.original, self.refs['review']['sha256'], self.home)
        h.load_completed(self.refs, self.successor, self.home, self.now)
        self.assertEqual(before, {str(p): (p.stat().st_ino, p.read_bytes()) for base in (self.archive, self.slot, self.root) for p in base.rglob('*') if p.is_file()})

    def test_missing_completion_and_opaque_tampering_refuse(self):
        path = self.slot / 'completion.json'; prior = path.read_bytes(); path.unlink()
        with self.assertRaises(h.Refusal): h.load_completed(self.refs, self.successor, self.home, self.now)
        f.f.write(path, prior)
        checkpoint = next(self.archive.glob('case-*/checkpoint')); checkpoint.write_bytes(b'changed ciphertext')
        with self.assertRaises(h.Refusal): h.load_completed(self.refs, self.successor, self.home, self.now)

    def test_canonical_intent_and_exact_completion_chain(self):
        for key in ('intent', 'completion'):
            path = Path(self.refs[key]['path']); old = path.read_bytes()
            value = json.loads(old); value['state'] = 'synthetic_other_state'
            changed = copy.deepcopy(self.refs); changed[key] = f.f.write(path, value)
            with self.assertRaises(h.Refusal): h.load_completed(changed, self.successor, self.home, self.now)
            f.f.write(path, old)

    def test_distinct_ids_inode_domain_and_role_required(self):
        for mutate in (lambda s: s.update(case_id=self.baseline.original['case']['case_id']), lambda s: s.update(review_id=self.baseline.original['case']['review_id']), lambda s: s.update(root_node=self.review['native']['root_node']), lambda s: s.update(native_peer='peer-b')):
            changed = copy.deepcopy(self.successor); mutate(changed)
            with self.assertRaises(h.Refusal): h.load_completed(self.refs, changed, self.home, self.now)
        for mutate in (lambda p: p.update(applicationIdentifier='cash.smirk.wallet'), lambda p: p['mandate'].update(side='Taker'), lambda p: p['process'].update(pid=123), lambda p: p['admission'].update(endpoint='127.0.0.1:1'), lambda p: p['mandate'].pop('selected_fee_rates'), lambda p: p['mandate']['selected_fee_rates'].update(ltc=0)):
            old = copy.deepcopy(self.profile); mutate(self.profile); self.save_successor()
            with self.assertRaises(h.Refusal): h.load_completed(self.refs, self.successor, self.home, self.now)
            self.profile = old; self.save_successor()

    def test_completion_schema_boolean_cannot_impersonate_integer(self):
        for key in ('intent', 'completion'):
            path = Path(self.refs[key]['path']); old = path.read_bytes()
            value = json.loads(old); value['schema'] = True
            refs = copy.deepcopy(self.refs); refs[key] = f.f.write(path, value)
            with self.assertRaises(h.Refusal): h.load_completed(refs, self.successor, self.home, self.now)
            f.f.write(path, old)

    def test_enrollment_receipt_not_merely_profile_assertion(self):
        path = Path(self.successor['enrollment_receipt']['path']); receipt = json.loads(path.read_bytes()); receipt['intentSha256'] = '0' * 64
        self.successor['enrollment_receipt'] = f.f.write(path, receipt)
        with self.assertRaises(h.Refusal): h.load_completed(self.refs, self.successor, self.home, self.now)

    def test_current_journal_is_never_read_and_no_effect_seams(self):
        original = a.r.referenced
        def read(ref, **kw):
            self.assertNotIn('/case-' + CASE + '/', ref['path']); return original(ref, **kw)
        with patch.object(a.r, 'referenced', side_effect=read), patch.object(a, 'database_snapshot') as sql, patch.object(a, 'execute') as mutate, patch.object(a.r, 'prepare_peers') as runtime:
            h.load_completed(self.refs, self.successor, self.home, self.now)
        for mock in (sql, mutate, runtime): mock.assert_not_called()

    def test_snapshot_uses_exact_old_peer_node_and_no_transport(self):
        with patch.object(a, 'database_snapshot', return_value={}) as sql:
            self.assertEqual(h.snapshot(self.baseline, 'peer-b'), {})
        sql.assert_called_once_with(self.baseline.stock_directory / 'peer-b', self.review['peers']['peer-b']['profile_node'])
        with patch.object(a, 'database_snapshot') as sql, self.assertRaises(h.Refusal): h.snapshot(self.baseline, 'unknown')
        sql.assert_not_called()

    def test_exact_old_rows_survive_all_stages(self):
        for peer in a.PEERS:
            rows = self.review['history'][peer]
            result = h.check_delta(self.baseline, peer, 'baseline_only', rows, None, self.now)
            self.assertFalse(result['financial_authority'])
            result = self.check(self.rows(peer), peer)
            self.assertEqual(result['historical_counts']['num_sent_offers'], 2 if peer == 'peer-b' else 0)
            ctx = self.context | {'bid_id': BID}
            self.check(self.rows(peer, True), peer, 'new_sent_bid' if peer == 'peer-b' else 'new_received_bid', ctx)

    def test_old_changes_missing_duplicates_and_boolean_coercion_refuse(self):
        for mutate in (lambda r: r['offers'].pop(0), lambda r: r['bids'][0].update(state=5), lambda r: r['offers'][0].update(active_ind=True), lambda r: r['xmr_swaps'][0].update(a_lock_tx_id='0'*64), lambda r: r['offers'].append(copy.deepcopy(r['offers'][0]))):
            rows = self.rows('peer-b'); mutate(rows)
            with self.assertRaises(h.Refusal): self.check(rows)

    def test_foreign_rows_and_pretake_activity_refuse(self):
        for mutate in (lambda r: r['transactions'].append(copy.deepcopy(r['transactions'][0]) | {'txid': 'a'*64}), lambda r: r['bids'].append(copy.deepcopy(r['bids'][0]) | {'bid_id': BID}), lambda r: r['smsgaddresses'].append(copy.deepcopy(r['smsgaddresses'][0]) | {'addr': 'UnknownPublicPeer'}), lambda r: r['offers'][-1].update(amount_from=60001), lambda r: r['offers'][-1].update(auto_accept_type=1), lambda r: r['xmr_offers'][-1].update(a_fee_rate=1000)):
            rows = self.rows('peer-b'); mutate(rows)
            with self.assertRaises(h.Refusal): self.check(rows)

    def test_context_ids_fees_expiry_and_peer_views_are_exact(self):
        for mutate in (lambda c: c.update(case_id='0'*64), lambda c: c.update(offer_id=f.OFFER), lambda c: c['fee_rates'].update(ltc=501), lambda c: c['fee_rates'].update(wow=2**64-1), lambda c: c['peer_offer_views']['peer-a'].update(expire_at=self.now), lambda c: c['peer_offer_views']['peer-b'].update(created_at=self.now+601)):
            context = copy.deepcopy(self.context); mutate(context)
            with self.assertRaises(h.Refusal): self.check(self.rows('peer-b'), context=context)

    def test_sent_ack_never_counts_as_received_on_other_peer(self):
        ctx = self.context | {'bid_id': BID}
        with self.assertRaises(h.Refusal): self.check(self.rows('peer-a', True), 'peer-a', 'new_sent_bid', ctx)
        with self.assertRaises(h.Refusal): self.check(self.rows('peer-b', True), 'peer-b', 'new_received_bid', ctx)
        with self.assertRaises(h.Refusal): self.check(self.rows('peer-b'), 'peer-b', 'new_sent_bid', ctx)

    def test_only_inactive_nulls_and_unfunded_swap_allowed(self):
        ctx = self.context | {'bid_id': BID}
        for mutate in (lambda r: r['bids'][-1].update(was_sent=None), lambda r: r['bids'][-1].pop('was_received'), lambda r: r['bids'][-1].update(was_received=True), lambda r: r['bids'][-1].update(in_progress=1), lambda r: r['bids'][-1].update(amount=True), lambda r: r['xmr_swaps'][-1].update(b_lock_tx_id='a'*64)):
            rows = self.rows('peer-b', True); mutate(rows)
            with self.assertRaises(h.Refusal): self.check(rows, 'peer-b', 'new_sent_bid', ctx)
        rows = self.rows('peer-b', True); rows['bids'][-1].update(was_received=0, in_progress=0)
        self.check(rows, 'peer-b', 'new_sent_bid', ctx)

    def test_pending_inactive_actions_refused_by_original_public_reader(self):
        c = f.connection_fixture()
        try:
            c.execute('INSERT INTO actions(private_secret) VALUES(?)', (CANARY,))
            with self.assertRaises(a.Refusal): a.public_rows(c)
        finally: c.close()

    def test_public_causes_do_not_include_untrusted_exception_values(self):
        for error in (RuntimeError(CANARY), h.Refusal(CANARY), OSError(13, CANARY)):
            self.assertNotIn(CANARY, h.public_cause(error))
        try: h.need(False, 'history_synthetic_fixed_guard')
        except h.Refusal as error: self.assertEqual(h.public_cause(error), 'history_synthetic_fixed_guard')

class SourceTests(unittest.TestCase):
    def test_public_json_duplicate_nonfinite_and_malformed_refuse(self):
        self.assertEqual(h.decode(b'{"public":1}'), {'public': 1})
        for raw in (b'{"public":1,"public":2}', b'{"x":NaN}', b'{"x":Infinity}', b'broken', b'\xff'):
            with self.assertRaises(h.Refusal): h.decode(raw)

    def test_exact_archive_pair_loaded_at_original_location(self):
        module = h.load_archive({'path': str(f.SOURCE), 'sha256': h.ARCHIVE_SHA})
        self.assertEqual(Path(module.__file__), f.SOURCE)
        self.assertEqual(module.RETIRE_SHA, h.RETIRE_SHA)
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name).resolve(); folder.chmod(0o700)
            for path in (f.SOURCE, a.RETIRE_PATH, a.r.MAKER_PATH): f.f.write(folder / path.name, path.read_bytes())
            captured = h.load_archive({'path': str(folder / f.SOURCE.name), 'sha256': h.ARCHIVE_SHA})
            self.assertEqual(Path(captured.__file__), folder / f.SOURCE.name)
            self.assertEqual(captured.RETIRE_PATH, folder / a.RETIRE_PATH.name)
            (folder / a.r.MAKER_PATH.name).write_bytes(b'changed')
            with patch.object(h, 'compile_module') as compile_, self.assertRaises(h.Refusal):
                h.load_archive({'path': str(folder / f.SOURCE.name), 'sha256': h.ARCHIVE_SHA})
            compile_.assert_not_called()


# Opt-in integration is required when invoked; a missing/wrong reference never
# silently skips. No BasicSwap instance, signing code or live database is used.
if REFERENCE is not None:
    reference = REFERENCE
    generator = load('history_pinned_generator', SOURCE.parent / 'generate-basicswap-bid-role-fixtures.py')
    generator.pinned_sources(reference)
    sys.path.insert(0, str(reference))
    from basicswap import db
    from basicswap.basicswap_util import BidStates
    if Path(db.__file__).resolve() != reference / 'basicswap/db.py': raise SystemExit('wrong reference database module')
    text = (reference / 'basicswap/basicswap.py').read_text()
    owner = next(n for n in ast.parse(text).body if isinstance(n, ast.ClassDef) and n.name == 'BasicSwap')
    save = next(n for n in owner.body if isinstance(n, ast.FunctionDef) and n.name == 'saveBidInSession')
    namespace = {'Offer': db.Offer}
    exec(compile(ast.Module(body=[save], type_ignores=[]), str(reference / 'basicswap/basicswap.py'), 'exec'), namespace)
    class Store(db.DBMethods):
        # Exact stock persistence method, injected into an inert memory-only
        # store. The source remains owned by the pinned reference.
        saveBidInSession = namespace['saveBidInSession']
        def notifyBidChanged(self, *_): raise AssertionError('notification prohibited')

    class ReferenceTests(unittest.TestCase):
        def test_real_nonreverse_constructor_save_query_and_public_projection(self):
            fixture = HistoryTests('test_exact_old_rows_survive_all_stages'); fixture.setUp()
            self.addCleanup(fixture.doCleanups)
            public_fields = set(a.COLUMNS['xmr_swaps']) - {'bid_id'}
            for method_name, peer, state, stage in (('postXmrBid', 'peer-b', BidStates.BID_SENT, 'new_sent_bid'), ('processXmrBid', 'peer-a', BidStates.BID_RECEIVED, 'new_received_bid')):
                method = next(n for n in owner.body if isinstance(n, ast.FunctionDef) and n.name == method_name)
                constructors = [n for n in ast.walk(method) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == 'XmrSwap']
                if method_name == 'postXmrBid':
                    parents = {child: parent for parent in ast.walk(method) for child in ast.iter_child_nodes(parent)}
                    constructors = [n for n in constructors if not n.args and not n.keywords and isinstance(parents.get(parents[n]), ast.Try)]
                self.assertEqual(len(constructors), 1, 'unique normal XmrSwap constructor')
                constructor = constructors[0]
                self.assertTrue(public_fields.isdisjoint({k.arg for k in constructor.keywords}))
                saves = [n for n in ast.walk(method) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == 'saveBidInSession' and n.lineno > constructor.lineno]
                self.assertTrue(saves)
                end = min(n.lineno for n in saves)
                writes = [n.attr for n in ast.walk(method) if isinstance(n, ast.Attribute) and isinstance(n.ctx, ast.Store) and isinstance(n.value, ast.Name) and n.value.id == 'xmr_swap' and constructor.lineno <= n.lineno < end]
                self.assertTrue(public_fields.isdisjoint(writes), 'initial normal branch must not populate funding/refund transaction fields')
                split_raw = (reference / 'basicswap/network/bsx_network.py').read_bytes()
                self.assertEqual(split_raw, subprocess.check_output(['git', '-C', str(reference), 'show', generator.PIN + ':basicswap/network/bsx_network.py']))
                split = next(n for n in ast.walk(ast.parse(split_raw)) if isinstance(n, ast.FunctionDef) and n.name == 'setMsgSplitInfo')
                self.assertTrue(public_fields.isdisjoint({n.attr for n in ast.walk(split) if isinstance(n, ast.Attribute) and isinstance(n.ctx, ast.Store)}))
                _, flags = generator.constructor_flags(owner, method_name)
                bid = db.Bid(bid_id=bytes.fromhex(BID), offer_id=bytes.fromhex(OFFER), amount=60000, amount_to=50000000000, **flags)
                bid.setState(state, fixture.now)
                swap = db.XmrSwap(bid_id=bid.bid_id)
                for name in public_fields: self.assertIsNone(getattr(swap, name))
                connection = sqlite3.connect(':memory:')
                try:
                    db.create_db_(connection, None)
                    connection.executemany('INSERT INTO kv_int(key,value) VALUES(?,?)', [('db_version', 40), ('db_data_version', 10)])
                    store = Store(); store.saveBidInSession(bid.bid_id, bid, connection.cursor(), swap, notify=False)
                    restored = store.queryOne(db.XmrSwap, connection.cursor(), {'bid_id': bid.bid_id})
                    for name in public_fields: self.assertIsNone(getattr(restored, name))
                    # A canary in an actual private column cannot enter the
                    # inherited explicitly allowlisted public SQL projection.
                    connection.execute('UPDATE xmr_swaps SET vkbvf=?', (CANARY.encode(),))
                    def authorizer(action, table, column, *_):
                        if action == sqlite3.SQLITE_READ and column and table in a.COLUMNS and column not in a.COLUMNS[table]: return sqlite3.SQLITE_DENY
                        return sqlite3.SQLITE_OK
                    connection.set_authorizer(authorizer)
                    projected = a.public_rows(connection)
                    self.assertNotIn(CANARY, repr(projected))
                    rows = fixture.rows(peer)
                    rows['bids'] += projected['bids']; rows['xmr_swaps'] += projected['xmr_swaps']
                    fixture.check(rows, peer, stage, fixture.context | {'bid_id': BID})
                    with self.assertRaises(sqlite3.DatabaseError): connection.execute('SELECT vkbvf FROM xmr_swaps').fetchall()
                finally: connection.close()

if __name__ == '__main__': unittest.main()

