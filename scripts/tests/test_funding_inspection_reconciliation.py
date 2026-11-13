import errno
from contextlib import ExitStack
from contextlib import redirect_stdout
import io
import json
import importlib.util
import os
from pathlib import Path
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch, MagicMock

SOURCE = Path(__file__).resolve().parents[1] / 'reconcile-funding-inspection.py'
spec = importlib.util.spec_from_file_location('funding_inspection_reconciliation', SOURCE)
owner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(owner)


class FakeMoves:
    def __init__(self, fail_at=None, error=None):
        self.events = []
        self.fail_at = fail_at
        self.error = error or owner.Refusal('snapshot_unknown')

    def mark(self, name):
        self.events.append(name)
        if self.fail_at == name:
            raise self.error

    def intent(self): self.mark('intent')
    def recheck(self, remaining): self.mark('check:' + str(len(remaining)))
    def move_addon(self, name): self.mark('move:' + name)
    def verify_original(self): self.mark('verify_original')
    def move_owner_last(self): self.mark('move_owner')
    def finish(self): self.mark('finish')


class ReconciliationOrderTests(unittest.TestCase):
    def setUp(self):
        owner.PROGRESS.update(phase='admission', mutation_state='none', observer_retirement='not_started', observer_cleanup='known')

    def test_success_keeps_owner_until_both_addons_and_original_verification(self):
        moves = FakeMoves()
        owner.apply_moves(moves)
        self.assertEqual(moves.events, ['intent', 'check:2', 'move:controlled-stock-funding.html',
                         'check:1', 'move:controlled-stock-funding.js', 'verify_original',
                         'check:0', 'move_owner', 'finish'])

    def test_unknown_snapshot_stops_before_first_move(self):
        moves = FakeMoves('check:2')
        with self.assertRaises(owner.Refusal): owner.apply_moves(moves)
        self.assertEqual(moves.events, ['intent', 'check:2'])

    def test_drift_after_first_move_preserves_owner_and_never_retries(self):
        moves = FakeMoves('check:1', owner.Refusal('placement_changed_since_check'))
        with self.assertRaises(owner.Refusal): owner.apply_moves(moves)
        self.assertEqual(moves.events, ['intent', 'check:2', 'move:controlled-stock-funding.html', 'check:1'])
        self.assertNotIn('move_owner', moves.events)

    def test_cross_device_and_noreplace_failures_preserve_owner(self):
        for number in (errno.EXDEV, errno.EEXIST):
            moves = FakeMoves('move:controlled-stock-funding.js', OSError(number, 'refused'))
            with self.assertRaises(OSError): owner.apply_moves(moves)
            self.assertNotIn('move_owner', moves.events)
            self.assertNotIn('finish', moves.events)

    def test_original_inventory_or_final_snapshot_unknown_keeps_owner(self):
        for stage in ('verify_original', 'check:0'):
            moves = FakeMoves(stage)
            with self.assertRaises(owner.Refusal): owner.apply_moves(moves)
            self.assertNotIn('move_owner', moves.events)

    def test_apply_is_closed_before_source_or_filesystem_reads(self):
        with patch.object(sys, 'argv', ['owner', '--apply', '--expect-check', 'a' * 64]), \
             patch.object(owner, 'RECONCILIATION_ADMISSION', None), \
             patch.object(owner, 'source_identity', side_effect=AssertionError('should not read')):
            with self.assertRaisesRegex(owner.Refusal, 'source_selection_closed'): owner.main()

    def test_wrong_case_refuses_before_source_or_sudo(self):
        with patch.object(sys, 'argv', ['owner', '--apply', '--expect-check', 'a' * 64]), \
             patch.object(sys, 'flags', SimpleNamespace(isolated=True)), patch.object(sys, 'dont_write_bytecode', True), \
             patch.dict(os.environ, {'BW_SESSION': '', 'SUCH_FLEET_OPERATOR_CONTEXT': ''}), \
             patch.object(owner, 'RECONCILIATION_ADMISSION', {'case_sha256': 'b' * 64, 'review_sha256': 'c' * 64}), \
             patch.object(owner, 'source_identity', side_effect=AssertionError('should not read')), \
             patch.object(owner, 'PrivilegedObservation', side_effect=AssertionError('should not prompt')):
            with self.assertRaisesRegex(owner.Refusal, 'source_selection_invalid'): owner.main()

    def test_cli_reports_partial_failure_and_native_errno_truthfully(self):
        moves = FakeMoves('move:controlled-stock-funding.js', OSError(errno.EXDEV, 'refused'))
        output = io.StringIO()
        with patch.object(owner, 'main', side_effect=lambda: owner.apply_moves(moves)), redirect_stdout(output):
            self.assertEqual(owner.run_cli(), 1)
        result = json.loads(output.getvalue())
        self.assertEqual(result['phase'], 'second_addon_move')
        self.assertEqual(result['native_errno'], errno.EXDEV)
        self.assertEqual(result['mutation_state'], 'possible_or_partial')
        self.assertIsNone(result['mutation_performed'])
        self.assertTrue(result['manual_reconciliation_required'])
        self.assertNotIn('move_owner', moves.events)

    def test_configured_case_matches_its_actual_bound_inputs(self):
        selected = owner.RECONCILIATION_ADMISSION
        if selected is None:
            self.skipTest('No custody case is selected.')
        self.assertEqual(selected['case_sha256'], owner.fixed_case_sha256())

    def test_observer_change_revokes_the_configured_case(self):
        selected = owner.RECONCILIATION_ADMISSION
        if selected is None:
            self.skipTest('No custody case is selected.')
        with patch.object(owner, 'OBSERVER_SHA', owner.sha(b'a different observer')):
            self.assertNotEqual(selected['case_sha256'], owner.fixed_case_sha256())

    def test_fixed_case_changes_when_a_bound_artifact_changes(self):
        expected = owner.fixed_case_sha256()
        with patch.object(owner, 'BASELINE_SHA', 'b' * 64):
            self.assertNotEqual(owner.fixed_case_sha256(), expected)

    def test_check_binds_actual_source_case_bytes_and_freshness(self):
        value = {'schema': 1, 'kind': 'funding-inspection-quiescence-check', 'source_commit': 'a' * 40,
                 'case_sha256': 'b' * 64, 'source_code_sha256': 'c' * 64,
                 'financial_authority': False, 'mutation_performed': False,
                 'checked_at_ms': 100, 'valid_until_ms': 200}
        raw = owner.canonical(value) + b'\n'
        self.assertEqual(owner.validate_check(raw, 'a' * 40, 'b' * 64, 'c' * 64, 150), value)
        for head, case, source, now in [('d' * 40, 'b' * 64, 'c' * 64, 150),
                                        ('a' * 40, 'd' * 64, 'c' * 64, 150),
                                        ('a' * 40, 'b' * 64, 'd' * 64, 150),
                                        ('a' * 40, 'b' * 64, 'c' * 64, 200)]:
            with self.assertRaises(owner.Refusal): owner.validate_check(raw, head, case, source, now)
        with self.assertRaises(owner.Refusal): owner.validate_check(raw + b' ', 'a' * 40, 'b' * 64, 'c' * 64, 150)
        with self.assertRaises(owner.Refusal): owner.validate_check(b'[]\n', 'a' * 40, 'b' * 64, 'c' * 64, 150)

    def test_marker_owner_must_be_absent_not_merely_unobservable(self):
        with patch.object(owner.os, 'kill', side_effect=ProcessLookupError):
            owner.marker_owner_absent()
        with patch.object(owner.os, 'kill', side_effect=PermissionError):
            with self.assertRaisesRegex(owner.Refusal, 'marker_owner_presence_unknown'): owner.marker_owner_absent()
        with patch.object(owner.os, 'kill', return_value=None):
            with self.assertRaisesRegex(owner.Refusal, 'marker_owner_live_or_reused'): owner.marker_owner_absent()

    def test_process_os_error_retains_safe_errno_without_process_details(self):
        output = io.StringIO()
        with patch.object(owner, 'OBSERVATION') as observation, \
             patch.object(owner, 'main', side_effect=owner.current_chromium_quiescence), redirect_stdout(output):
            observation.read.side_effect = owner.Refusal('process_metadata_unknown', errno.EACCES)
            self.assertEqual(owner.run_cli(), 1)
        result = json.loads(output.getvalue())
        self.assertEqual(result['cause'], 'process_metadata_unknown')
        self.assertEqual(result['native_errno'], errno.EACCES)
        self.assertFalse(result['mutation_performed'])

    def test_source_drift_refuses_before_any_live_state_or_move(self):
        check = {'source_code_sha256': owner.sha(SOURCE.read_bytes())}
        moves = owner.LocalMoves(check, Path('/qualified'), 'a' * 40)
        with patch.object(owner, 'source_identity', return_value=(Path('/qualified'), 'b' * 40)), \
             patch.object(owner, 'validate_state', side_effect=AssertionError('must refuse first')):
            with self.assertRaisesRegex(owner.Refusal, 'source_changed_since_admission'):
                moves.recheck(set())

    def test_privileged_channel_accepts_only_bounded_fixed_observations(self):
        record = {'schema': 1, 'kind': 'funding-inspection-privileged-observation', 'complete': True,
                  'declared_chromium_absent': True, 'samples': 2, 'checked_at_ms': 1,
                  'financial_authority': False, 'mutation_performed': False, 'historical_retirement_proven': False}
        read_fd, write_fd = os.pipe()
        os.write(write_fd, (json.dumps(record) + '\n').encode())
        os.close(write_fd)
        channel = owner.PrivilegedObservation.__new__(owner.PrivilegedObservation)
        channel.child = SimpleNamespace(stdin=io.BytesIO(), stdout=os.fdopen(read_fd, 'rb', buffering=0))
        channel.requests = 0
        channel.deadline = time.monotonic() + 2
        try:
            channel.read()
            self.assertEqual(channel.child.stdin.getvalue(), b'READ\n')
            channel.requests = 4
            with self.assertRaisesRegex(owner.Refusal, 'process_observation_count_bound'):
                channel.read()
        finally:
            channel.child.stdout.close()

    def test_privileged_channel_preserves_owned_deadline_refusal(self):
        record = {'schema': 1, 'complete': False, 'cause': 'channel_deadline_expired', 'native_errno': None,
                  'financial_authority': False, 'mutation_performed': False}
        read_fd, write_fd = os.pipe()
        os.write(write_fd, (json.dumps(record) + '\n').encode()); os.close(write_fd)
        channel = owner.PrivilegedObservation.__new__(owner.PrivilegedObservation)
        channel.child = SimpleNamespace(stdin=io.BytesIO(), stdout=os.fdopen(read_fd, 'rb', buffering=0))
        channel.requests = 0
        channel.deadline = time.monotonic() + 2
        try:
            with self.assertRaisesRegex(owner.Refusal, 'channel_deadline_expired'):
                channel.read()
        finally:
            channel.child.stdout.close()

    def test_privileged_channel_joins_child_even_after_refusal(self):
        channel = owner.PrivilegedObservation.__new__(owner.PrivilegedObservation)
        channel.child = MagicMock()
        channel.child.wait.return_value = 1
        channel.close(allow_failed=True)
        channel.child.stdin.close.assert_called_once()
        channel.child.wait.assert_called_once_with(timeout=125)
        channel.child.stdout.close.assert_called_once()

    def test_pipe_close_failure_still_joins_and_preserves_primary_failure(self):
        channel = owner.PrivilegedObservation.__new__(owner.PrivilegedObservation)
        channel.child = MagicMock()
        channel.child.stdin.close.side_effect = OSError(errno.EIO, 'withheld')
        channel.child.wait.return_value = 1
        with patch.object(owner, 'OBSERVATION', channel):
            owner.retire_observation(primary_active=True)
        channel.child.wait.assert_called_once_with(timeout=125)
        channel.child.stdout.close.assert_called_once()
        self.assertEqual(owner.PROGRESS['observer_cleanup'], 'unknown')
        self.assertEqual(owner.PROGRESS['observer_retirement'], 'joined')

    def test_known_chromium_refuses_before_privileged_launch(self):
        with patch.object(owner.sys, 'platform', 'linux'), patch.object(owner.os, 'getuid', return_value=owner.UID), \
             patch.object(owner.sys.stdin, 'isatty', return_value=True), patch.object(owner.sys.stdout, 'isatty', return_value=True), \
             patch.object(owner.os, 'listdir', return_value=['99']), \
             patch.object(owner.os, 'stat', return_value=SimpleNamespace(st_uid=owner.UID)), \
             patch.object(owner.os, 'open', return_value=7), patch.object(owner.os, 'read', return_value=b'chrome\n'), \
             patch.object(owner.os, 'close'), patch.object(owner.subprocess, 'Popen') as launch:
            with self.assertRaisesRegex(owner.Refusal, 'known_chromium_process_present'):
                owner.PrivilegedObservation(Path('/source'))
            launch.assert_not_called()

    @unittest.skipUnless(sys.platform == 'linux', 'Linux private fixture required')
    def test_check_receipt_is_digest_named_and_never_overwritten(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary) / 'checks'
            with patch.object(owner, 'UID', os.getuid()), patch.object(owner, 'CHECK_DIR', directory):
                value = {'schema': 1, 'financial_authority': False}
                digest = owner.retain_check(value)
                target = directory / (digest + '.json')
                self.assertEqual(owner.sha(target.read_bytes()), digest)
                with self.assertRaises(FileExistsError):
                    owner.retain_check(value)
                self.assertEqual(owner.sha(target.read_bytes()), digest)

    @unittest.skipUnless(sys.platform == 'linux', 'Linux renameat2 is required by the owner')
    def test_actual_noreplace_preserves_both_existing_files(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)
            (path / 'source').write_bytes(b'original')
            (path / 'occupied').write_bytes(b'keep')
            fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
            try:
                with self.assertRaises(OSError) as caught:
                    owner.rename_noreplace(fd, 'source', fd, 'occupied')
                self.assertEqual(caught.exception.errno, errno.EEXIST)
                self.assertEqual((path / 'source').read_bytes(), b'original')
                self.assertEqual((path / 'occupied').read_bytes(), b'keep')
            finally: os.close(fd)

    @unittest.skipUnless(sys.platform == 'linux', 'Linux renameat2 is required by the owner')
    def test_actual_fixed_archive_restores_original_before_moving_marker(self):
        with tempfile.TemporaryDirectory() as d, ExitStack() as stack:
            base = Path(d); extension = base / 'extension'; extension.mkdir()
            preimage = base / 'preimage'; preimage.mkdir()
            (extension / 'manifest').write_bytes(b'baseline')
            (preimage / 'manifest').write_bytes(b'baseline')
            files = {'controlled-stock-funding.html': (4, owner.sha(b'html')),
                     'controlled-stock-funding.js': (2, owner.sha(b'js'))}
            for name, raw in [('controlled-stock-funding.html', b'html'), ('controlled-stock-funding.js', b'js')]:
                (extension / name).write_bytes(raw)
            marker = base / 'recovery-owner.lock'; marker.write_bytes(b'marker'); marker.chmod(0o600)
            info = marker.stat()
            baseline = owner.sha(owner.canonical({'schema': 1, 'files': [
                {'path': 'manifest', 'bytes': 8, 'sha256': owner.sha(b'baseline')}]}))
            for name, value in [('UID', os.getuid()), ('EXTENSION', extension), ('PREIMAGE', preimage),
                                ('OWNER', marker), ('OWNER_NODE', (info.st_dev, info.st_ino)),
                                ('OWNER_SHA', owner.sha(b'marker')), ('BASELINE_SHA', baseline),
                                ('FILES', files), ('ARCHIVE', base / 'archive'),
                                ('RECONCILIATION_ADMISSION', {'case_sha256': 'a' * 64, 'review_sha256': 'b' * 64})]:
                stack.enter_context(patch.object(owner, name, value))
            stack.enter_context(patch.object(owner, 'profile_and_singletons'))
            stack.enter_context(patch.object(owner, 'marker_owner_absent'))
            stack.enter_context(patch.object(owner, 'current_chromium_quiescence'))
            inventory = owner.inventory
            stack.enter_context(patch.object(owner, 'inventory', side_effect=lambda root=None: inventory(extension if root is None else root)))
            stack.enter_context(patch.object(owner, 'source_identity', return_value=(base, 'a' * 40)))
            check = {'observed': owner.validate_state(), 'source_code_sha256': owner.sha(SOURCE.read_bytes()), 'check_sha256': 'a' * 64}
            moves = owner.LocalMoves(check, base, 'a' * 40)
            try: owner.apply_moves(moves)
            finally: moves.close()
            self.assertFalse(marker.exists())
            self.assertEqual((base / 'archive' / marker.name).read_bytes(), b'marker')
            self.assertEqual((base / 'archive' / 'controlled-stock-funding.html').read_bytes(), b'html')
            self.assertEqual((base / 'archive' / 'controlled-stock-funding.js').read_bytes(), b'js')
            self.assertEqual((extension / 'manifest').read_bytes(), b'baseline')
            self.assertTrue((base / 'archive' / 'intent.json').is_file())
            self.assertTrue((base / 'archive' / 'result.json').is_file())


if __name__ == '__main__':
    unittest.main()
