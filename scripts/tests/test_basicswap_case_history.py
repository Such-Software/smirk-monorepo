#!/usr/bin/env python3
"""Disposable public history and epoch properties, no live profile or service."""
import copy
from datetime import datetime, timezone
import hashlib
import importlib.util
import os
from pathlib import Path
import sqlite3
import sys
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
REFERENCE = None
if '--reference' in sys.argv:
    index = sys.argv.index('--reference')
    if index + 1 == len(sys.argv): raise SystemExit('explicit reference required')
    REFERENCE = Path(sys.argv[index + 1]).resolve()
    del sys.argv[index:index + 2]
ROOT = Path(__file__).resolve().parents[1]
def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module
q = load('case_history_test_support', ROOT / 'verify-basicswap-case-history.py')
f = load('completed_history_fixture', ROOT / 'tests/test_basicswap_completed_history.py')
a = f.a
CANARY = b'SYNTHETIC_OPAQUE_NOT_AN_EMPTY_JOURNAL_CLAIM'


class Fixture:
    def __init__(self, test):
        self.old = f.HistoryTests('test_new_root_does_not_rebind_or_resume_archived_case')
        self.old.setUp()
        test.addCleanup(self.old.doCleanups)
        test.enterContext(patch.object(q.h, 'load_archive', return_value=a))
        self.home, self.root = self.old.home, self.old.root
        self.now = self.old.now + 90000
        self.old.profile['mandate']['valid_until'] = self.old.now + 86400
        self.old.profile['admission']['valid_until'] = self.old.now + 86400
        self.old.save_successor()
        self.successor = self.old.successor
        self.ref = self.old.ref
        self.write = f.f.f.write
        self.write(self.root / 'enrollment.lock', b'')
        journal = self.root / ('case-' + self.successor['case_id'])
        self.write(journal / 'checkpoint', CANARY)
        self.write(journal / 'lock', b'')
        author = self.write(self.home / 'quiet-native-author', b'inert synthetic author image')
        metadata_dir = self.home / 'quiet-metadata'; metadata_dir.mkdir(mode=0o700)
        metadata = self.write(metadata_dir / 'process-public', b'inert public metadata fixture')
        test.enterContext(patch.object(q, 'METADATA_SHA', metadata['sha256']))
        self.native = {'files': {name: self.ref(self.root / name)['sha256'] for name in a.r.NATIVE_FILES}, 'opaque_journal': {'directory_node': a.r.node(journal.stat()), 'files': {name: self.ref(journal / name)['sha256'] for name in ('checkpoint', 'lock')}}, 'author_executables': [author], 'production_app_exclusion': None}
        writer = {'pid': 987654321, 'ppid': 1, 'uid': os.getuid(), 'ruid': os.getuid(), 'started_seconds': self.old.now, 'started_micros': 4, 'executable': author['path'], 'executable_sha256': author['sha256']}
        self.context = self.old.context
        self.rows = {p: self.old.rows(p) for p in q.PEERS}
        self.publication = self.write(self.home / 'quiet-publication.json', {'caseId': self.successor['case_id'], 'reviewId': self.successor['review_id'], 'offerId': self.context['offer_id'], 'side': 'maker', 'control': 'authoring', 'give': {'assetId': 'ltc', 'atoms': str(self.old.profile['mandate']['ltc_atoms'])}, 'receive': {'assetId': 'wow', 'atoms': str(self.old.profile['mandate']['wow_atoms'])}})
        observation_source = self.write(self.home / 'quiet-observer.py', b'inert qualified observation source')
        observation_review = self.write(self.home / 'quiet-observation-review.json', {'scope': 'synthetic public observation only'})
        processes = {p: {kind: {k: v for k, v in self.old.review['peers'][p][kind].items() if k != 'executable_sha256'} for kind in ('engine', 'supervisor')} for p in q.PEERS}
        processes['native'] = {k: v for k, v in writer.items() if k != 'executable_sha256'}
        observed_at = datetime.fromtimestamp(self.now - 10, timezone.utc).isoformat()
        observed = {'schema': 1, 'ok': True, 'stage': 'expired_unbid', 'source_sha256': observation_source['sha256'], 'review_sha256': observation_review['sha256'], 'completed_archive': self.old.refs, **{k: self.context[k] for k in ('case_id', 'review_id', 'offer_id', 'bid_id')}, 'processes': processes, 'peers': {p: {'rows': self.rows[p], 'history_sha256': q.sha(q.canonical(self.rows[p])), 'before_history_sha256': q.sha(q.canonical(self.rows[p])), 'history_stable_during_observation': True, 'actions_all_times': 0, 'prefunded_transactions': 0, 'profile_node': self.old.review['peers'][p]['profile_node']} for p in q.PEERS}, 'started_at': observed_at, 'completed_at': observed_at}
        observation = self.write(self.home / 'quiet-observation.json', observed)
        exit_ref = self.write(self.home / 'quiet-writer-exit.json', {'schema': 1, 'case_id': self.successor['case_id'], 'review_id': self.successor['review_id'], 'pid': writer['pid'], 'binary_sha256': author['sha256'], 'exit_code': 1, 'cause': 'maker_acceptance_input_closed_no_bid_accepted', 'automatic_retry': False, 'settlement_verified': False})
        source = ROOT / 'retire-basicswap-expired-unbid-case.py'
        self.review = {'schema': 1, 'operation': 'retire_expired_unbid_maker', 'self_sha256': self.ref(source)['sha256'], 'reviewed_at': self.now, 'valid_until': self.now + 86400, 'completed': self.old.refs, 'successor': self.successor, 'context': self.context, 'publication': self.publication, 'observation': {'source': observation_source, 'review': observation_review, 'result': observation}, 'native': self.native, 'writer': {'identity': writer, 'metadata': metadata, 'exit': exit_ref}, 'operator': {'native_launches_stopped': True, 'exclusive_control': True}}
        self.review_ref = self.write(self.home / 'quiet-retirement-review.json', self.review)

    def inputs(self):
        return q.retirement_inputs(self.review, self.home, self.now)

    def close(self):
        inputs = self.inputs()
        _, slot, archive = q.paths(self.home, self.successor)
        slot.mkdir(mode=0o700)
        intent = q.retirement_intent(self.review, self.review_ref['sha256'], inputs[5], archive)
        self.write(slot / 'intent.json', intent)
        self.root.rename(archive)
        self.write(slot / 'completion.json', {'schema': 1, 'intent_sha256': self.ref(slot / 'intent.json')['sha256'], 'state': 'expired_unbid_native_root_archived_no_new_authority'})
        refs = {'completed': self.old.refs, 'retired_unbid': {'source': self.ref(ROOT / 'retire-basicswap-expired-unbid-case.py'), 'review': self.review_ref, 'intent': self.ref(slot / 'intent.json'), 'completion': self.ref(slot / 'completion.json')}, 'epoch': None}
        return refs, archive, slot


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.fx = Fixture(self)

    def test_expired_case_and_original_completed_history_remain_distinct(self):
        inputs = self.fx.inputs()
        self.assertEqual(inputs[4], self.fx.rows)
        self.assertEqual(inputs[1], self.fx.old.review)
        self.assertIn(CANARY, (self.fx.root / ('case-' + self.fx.successor['case_id']) / 'checkpoint').read_bytes())
        with self.assertRaises(f.h.Refusal):
            f.h.check_delta(self.fx.old.baseline, 'peer-a', 'new_offer_only', self.fx.rows['peer-a'], self.fx.context, self.fx.now)

    def test_expiry_is_actual_not_a_substitute_history_clock(self):
        fx = self.fx
        end = max(v['expire_at'] for v in fx.context['peer_offer_views'].values())
        args = (a, fx.old.review['history']['peer-a'], fx.old.profile, fx.old.baseline.original, fx.context, 'peer-a', fx.rows['peer-a'])
        with self.assertRaises(q.Refusal): q.expired_rows(*args, end + 600)
        self.assertEqual(q.expired_rows(*args, end + 601), fx.rows['peer-a'])

    def test_unknown_changed_duplicate_or_missing_history_refuses(self):
        fx = self.fx
        for mutate in (lambda r: r['offers'].append(copy.deepcopy(r['offers'][0])), lambda r: r['transactions'].pop(), lambda r: r['bids'][0].update(state=7), lambda r: r['offers'][-1].update(amount_from=1), lambda r: r['smsgaddresses'][0].update(active_ind=0), lambda r: r['xmr_swaps'].append(copy.deepcopy(r['xmr_swaps'][0]))):
            rows = copy.deepcopy(fx.rows['peer-a']); mutate(rows)
            with self.assertRaises(q.Refusal): q.expired_rows(a, fx.old.review['history']['peer-a'], fx.old.profile, fx.old.baseline.original, fx.context, 'peer-a', rows, fx.now)

    def test_native_bytes_role_domain_and_process_must_be_exact(self):
        fx = self.fx
        for key, value in (('side', 'Taker'), ('direction', 'WowForLtc')):
            profile = copy.deepcopy(fx.old.profile); profile['mandate'][key] = value
            raw = q.canonical(profile); fx.write(fx.root / 'active-case.json', raw)
            with self.assertRaises(q.Refusal): fx.inputs()
            fx.write(fx.root / 'active-case.json', q.canonical(fx.old.profile))
        checkpoint = fx.root / ('case-' + fx.successor['case_id']) / 'checkpoint'
        checkpoint.write_bytes(b'changed')
        with self.assertRaises(q.Refusal): fx.inputs()

    def test_actual_native_financial_deadline_cannot_be_extended(self):
        fx = self.fx
        with self.assertRaises(q.Refusal): q.retirement_inputs(fx.review, fx.home, fx.old.now + 80000, fresh=False)
        self.assertEqual(fx.inputs()[6]['mandate']['valid_until'], fx.old.now + 86400)

    def test_no_accept_exit_is_explicit_not_generic_failure_or_terminal_claim(self):
        fx = self.fx
        path = Path(fx.review['writer']['exit']['path']); saved = path.read_bytes()
        for mutate in (lambda r: r.update(exit_code=0), lambda r: r.update(cause='unknown'), lambda r: r.update(settlement_verified=True), lambda r: r.update(pid=1), lambda r: r.update(automatic_retry=True)):
            record = q.h.decode(saved); mutate(record)
            fx.review['writer']['exit'] = fx.write(path, record)
            with self.assertRaises(q.Refusal): fx.inputs()
        fx.review['writer']['exit'] = fx.write(path, saved)
        self.assertIsNotNone(fx.inputs())

    def test_completed_closure_load_does_not_modify_old_review(self):
        fx = self.fx
        old = q.canonical(fx.old.review)
        refs, archive, _ = fx.close()
        ctx = q.load_quiet_history(refs, fx.home, fx.now)
        self.assertEqual(q.canonical(ctx.review), old)
        self.assertEqual(ctx.rows, fx.rows)
        self.assertEqual(ctx.current_peers, ctx.historical_peers)
        self.assertEqual((archive / ('case-' + fx.successor['case_id']) / 'checkpoint').read_bytes(), CANARY)
        q.check_quiet_rows(ctx, 'peer-a', fx.rows['peer-a'])
        self.assertFalse(q.check_quiet_rows(ctx, 'peer-b', fx.rows['peer-b'])['financial_authority'])

    def test_missing_completion_or_tampered_opaque_closure_refuses(self):
        fx = self.fx
        refs, archive, slot = fx.close()
        saved = (slot / 'completion.json').read_bytes(); (slot / 'completion.json').unlink()
        with self.assertRaises(q.Refusal): q.load_quiet_history(refs, fx.home, fx.now)
        fx.write(slot / 'completion.json', saved)
        (archive / ('case-' + fx.successor['case_id']) / 'checkpoint').write_bytes(b'changed')
        with self.assertRaises(q.Refusal): q.load_quiet_history(refs, fx.home, fx.now)

    def test_quiet_rows_are_multisets_not_order_and_no_future_rows_adopted(self):
        fx = self.fx
        refs, _, _ = fx.close(); ctx = q.load_quiet_history(refs, fx.home, fx.now)
        rows = copy.deepcopy(fx.rows['peer-a'])
        for values in rows.values(): values.reverse()
        q.check_quiet_rows(ctx, 'peer-a', rows)
        rows['bids'][0]['in_progress'] = 1
        with self.assertRaises(q.Refusal): q.check_quiet_rows(ctx, 'peer-a', rows)

    def test_author_check_is_explicit_and_does_not_read_profile_lease(self):
        refs, _, _ = self.fx.close(); ctx = q.load_quiet_history(refs, self.fx.home, self.fx.now)
        with patch.object(a.r, 'require_native_absent') as census:
            q.require_quiet_authors(ctx)
            census.assert_called_once_with(ctx.author_review)
        with patch.object(a.r, 'require_native_absent', side_effect=PermissionError(13, 'synthetic')):
            with self.assertRaises(q.Refusal): q.require_quiet_authors(ctx)

    def test_public_sql_projection_excludes_private_payload_and_refuses_pending_work(self):
        connection = f.f.connection_fixture()
        self.addCleanup(connection.close)
        for table, columns in a.COLUMNS.items():
            for row in self.fx.rows['peer-a'][table]:
                connection.execute('INSERT INTO ' + table + '(' + ','.join(columns) + ') VALUES (' + ','.join('?' for _ in columns) + ')', tuple(row[c] for c in columns))
        rows = a.public_rows(connection)
        self.assertNotIn(f.f.CANARY, repr(rows))
        q.expired_rows(a, self.fx.old.review['history']['peer-a'], self.fx.old.profile, self.fx.old.baseline.original, self.fx.context, 'peer-a', rows, self.fx.now)
        connection.execute('INSERT INTO actions(private_secret) VALUES (?)', ('synthetic',))
        with self.assertRaises(a.Refusal): a.public_rows(connection)

    def test_no_epoch_cannot_be_used_for_new_enrollment(self):
        refs, _, _ = self.fx.close()
        with self.assertRaises(q.Refusal): q.load_successor_history(refs, {}, self.fx.home, self.fx.now)

    def test_unrecognized_epoch_schema_cannot_rewrite_history(self):
        refs, _, _ = self.fx.close()
        epoch = self.fx.write(self.fx.home / 'quiet-epoch.json', {'schema': 1, 'operation': 'skip_recovery'})
        refs['epoch'] = {'source': self.fx.ref(ROOT / 'verify-basicswap-case-history.py'), 'review': epoch, 'completion': epoch}
        with self.assertRaises(q.Refusal): q.load_quiet_history(refs, self.fx.home, self.fx.now)


class EpochTests(unittest.TestCase):
    def setUp(self):
        self.fx = Fixture(self)
        self.refs, self.archive, _ = self.fx.close()
        self.context = q.load_quiet_history(self.refs, self.fx.home, self.fx.now)
        self.after = copy.deepcopy(self.context.current_peers)
        for index, peer in enumerate(q.PEERS):
            for offset, kind in enumerate(('engine', 'supervisor')):
                self.after[peer][kind].update(pid=10000 + index * 10 + offset, started_seconds=self.fx.now + 10, started_micros=0)
            self.after[peer]['engine']['ppid'] = self.after[peer]['supervisor']['pid']
            self.after[peer]['supervisor']['ppid'] = 1
        self.recovery = {}
        self.history_source = self.fx.ref(ROOT / 'verify-basicswap-case-history.py')
        for peer in q.PEERS:
            path = self.fx.home / ('epoch-' + peer); path.mkdir(mode=0o700)
            source = self.fx.write(path / 'backup-basicswap-mainnet-profile.py', b'inert independently reviewed recovery source')
            qualification = self.fx.write(path / 'qualification.json', {'source_sha256': source['sha256']})
            plan = self.fx.write(path / 'plan.json', {'context': {'profile_node': self.context.profile_nodes[peer], 'salt': peer}})
            admission = self.fx.write(path / 'admission.json', {'history': {'source': self.history_source, 'refs': self.refs}, 'peer': peer, 'source_sha256': source['sha256']})
            backup_data = {'schema': 2, 'scope_sha256': q.sha(q.canonical(q.value(plan)['context'])), 'plan_sha256': plan['sha256'], 'archive_sha256': 'a' * 64, 'manifest_sha256': 'b' * 64, 'profile_node': self.context.profile_nodes[peer], 'state': 'encrypted_data_complete', 'recovery_class': 'funded-quiescent-same-directory-content-only', 'admission_sha256': admission['sha256'], 'completed_at': self.fx.now + 1}
            backup = self.fx.write(path / 'backup.json', backup_data)
            restore = self.fx.write(path / 'restore.json', {k: v for k, v in backup_data.items() if k not in ('plan_sha256', 'completed_at')} | {'state': 'same_directory_content_verified', 'cold_restore_qualified': False, 'backup_receipt_sha256': backup['sha256'], 'verified_at': self.fx.now + 2})
            self.recovery[peer] = {'source': source, 'qualification': qualification, 'plan': plan, 'admission': admission, 'backup': backup, 'restore': restore}
        observed_source = self.fx.write(self.fx.home / 'epoch-observer.py', b'inert qualified epoch observation source')
        observed_review = self.fx.write(self.fx.home / 'epoch-observation-review.json', {'scope': 'same-directory-restarted-public-state'})
        stamp = datetime.fromtimestamp(self.fx.now + 20, timezone.utc).isoformat()
        observed = self.fx.write(self.fx.home / 'epoch-observation-result.json', {'schema': 1, 'source_sha256': observed_source['sha256'], 'review_sha256': observed_review['sha256'], 'started_at': stamp, 'completed_at': stamp, 'peers': self.after, 'rows': self.context.rows, 'runtime_watchers': 'unknown_not_observed', 'financial_authority': False})
        self.observation = {'source': observed_source, 'review': observed_review, 'result': observed}
        self.review = {'schema': 1, 'operation': 'verify_quiet_peer_epoch', 'history': self.refs, 'before_peers': self.context.current_peers, 'after_peers': self.after, 'recovery': self.recovery, 'observation': self.observation}
        self.refresh()

    def refresh(self):
        independent = self.fx.write(self.fx.home / 'epoch-independent-review.json', {'verdict': 'admit_same_directory_quiet_peer_epoch', 'history': self.refs, 'after_peers_sha256': q.sha(q.canonical(self.after)), 'recovery_sha256': q.sha(q.canonical(self.recovery)), 'observation': self.observation})
        self.review['independent_review'] = independent
        review_ref = self.fx.write(self.fx.home / 'epoch-review.json', self.review)
        complete_ref = self.fx.write(self.fx.home / 'epoch-completion.json', {'schema': 1, 'review_sha256': review_ref['sha256'], 'state': 'quiet_peer_epoch_verified_no_new_authority'})
        self.epoch_refs = {'source': self.history_source, 'review': review_ref, 'completion': complete_ref}

    def apply(self):
        return q.apply_epoch(self.context, self.epoch_refs, self.fx.now + 30)

    def test_epoch_changes_only_current_peers_and_preserves_immutable_baseline(self):
        before = q.canonical(self.context.review)
        result = self.apply()
        self.assertEqual(result.current_peers, self.after)
        self.assertEqual(result.historical_peers, self.context.historical_peers)
        self.assertEqual(q.canonical(result.review), before)
        self.assertEqual(result.rows, self.context.rows)
        loaded = q.load_quiet_history(self.refs | {'epoch': self.epoch_refs}, self.fx.home, self.fx.now + 30)
        self.assertEqual(loaded.current_peers, self.after)

    def test_wrong_inode_identity_source_or_lifetime_refuses_even_with_new_review(self):
        for mutate in (lambda p: p['profile_node'].update(inode='999'), lambda p: p['engine'].update(executable_sha256='0' * 64), lambda p: p['engine'].update(started_seconds=1), lambda p: p.update(wow_address_sha256='0' * 64)):
            old = copy.deepcopy(self.after); mutate(self.after['peer-a']); self.refresh()
            with self.assertRaises(q.Refusal): self.apply()
            self.after = old; self.review['after_peers'] = self.after
        self.refresh(); self.apply()

    def test_receipt_content_scope_or_hash_link_mismatch_refuses(self):
        ref = self.recovery['peer-a']['restore']; path = Path(ref['path']); original = path.read_bytes()
        for mutate in (lambda r: r.update(manifest_sha256='0' * 64), lambda r: r.update(backup_receipt_sha256='0' * 64), lambda r: r.update(cold_restore_qualified=True), lambda r: r.update(profile_node={'device': '1', 'inode': '2'}), lambda r: r.update(verified_at=self.fx.now + 100)):
            record = q.h.decode(original); mutate(record); self.recovery['peer-a']['restore'] = self.fx.write(path, record); self.refresh()
            with self.assertRaises(q.Refusal): self.apply()
        self.recovery['peer-a']['restore'] = self.fx.write(path, original); self.refresh(); self.apply()

    def test_new_work_after_restore_cannot_be_adopted_as_epoch(self):
        ref = self.observation['result']; record = q.value(ref); record['rows']['peer-a']['transactions'].pop()
        self.observation['result'] = self.fx.write(Path(ref['path']), record); self.refresh()
        with self.assertRaises(q.Refusal): self.apply()

    def test_missing_independent_review_or_future_observation_refuses(self):
        path = Path(self.review['independent_review']['path']); path.unlink()
        with self.assertRaises(FileNotFoundError): self.apply()
        self.refresh()
        with self.assertRaises(q.Refusal): q.apply_epoch(self.context, self.epoch_refs, self.fx.now)

    def test_successor_projection_uses_current_epoch_without_rewriting_old_review(self):
        quiet = self.apply()
        successor = copy.deepcopy(self.fx.successor)
        successor['case_id'], successor['review_id'], successor['root_node'] = '1' * 64, '2' * 64, {'device': '1', 'inode': '999'}
        profile = copy.deepcopy(self.fx.old.profile)
        profile['process']['pid'] = self.after['peer-a']['engine']['pid']
        with patch.object(q, 'load_quiet_history', return_value=quiet), patch.object(q.h, 'bind_successor', return_value=profile) as bind:
            result = q.load_successor_history(self.refs | {'epoch': self.epoch_refs}, successor, self.fx.home, self.fx.now + 30)
        self.assertEqual(result.review, quiet.review)
        self.assertEqual(result.projection.review['history'], quiet.rows)
        self.assertEqual(result.current_peers, self.after)
        self.assertEqual(bind.call_args.args[2]['peers'], self.after)
        with patch.object(q.h, 'check_delta', return_value={'financial_authority': False}) as check:
            self.assertFalse(q.check_delta(result, 'peer-a', 'new_offer_only', {}, {}, self.fx.now)['financial_authority'])
            self.assertIs(check.call_args.args[0], result.projection)


if REFERENCE is not None:
    generator = load('quiet_pinned_source_generator', ROOT / 'generate-basicswap-bid-role-fixtures.py')
    generator.pinned_sources(REFERENCE)
    sys.path.insert(0, str(REFERENCE))
    from basicswap import db
    if Path(db.__file__).resolve() != REFERENCE / 'basicswap/db.py':
        raise SystemExit('wrong reference database module')

    class ReferenceTests(unittest.TestCase):
        def test_exact_expired_history_against_full_actual_stock_schema(self):
            fx = Fixture(self)
            for peer in q.PEERS:
                connection = sqlite3.connect(':memory:')
                try:
                    db.create_db_(connection, None)
                    connection.executemany('INSERT INTO kv_int(key,value) VALUES(?,?)', [('db_version', 40), ('db_data_version', 10)])
                    for table, columns in a.COLUMNS.items():
                        for row in fx.rows[peer][table]:
                            connection.execute('INSERT INTO ' + table + '(' + ','.join(columns) + ') VALUES (' + ','.join('?' for _ in columns) + ')', tuple(row[c] for c in columns))
                    connection.execute('UPDATE xmr_swaps SET vkbvf=?', (CANARY,))
                    def authorizer(action, table, column, *_):
                        if action == sqlite3.SQLITE_READ and column and table in a.COLUMNS and column not in a.COLUMNS[table]:
                            return sqlite3.SQLITE_DENY
                        return sqlite3.SQLITE_OK
                    connection.set_authorizer(authorizer)
                    rows = a.public_rows(connection)
                    q.expired_rows(a, fx.old.review['history'][peer], fx.old.profile, fx.old.baseline.original, fx.context, peer, rows, fx.now)
                    self.assertNotIn(CANARY.decode(), repr(rows))
                    with self.assertRaises(sqlite3.DatabaseError): connection.execute('SELECT vkbvf FROM xmr_swaps').fetchall()
                    connection.set_authorizer(None)
                    connection.execute('INSERT INTO actions(active_ind) VALUES(1)')
                    with self.assertRaises(a.Refusal): a.public_rows(connection)
                finally:
                    connection.close()


if __name__ == '__main__':
    unittest.main()
