import errno
from contextlib import ExitStack
import importlib.util
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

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
             patch.object(owner, 'source_identity', side_effect=AssertionError('should not read')):
            with self.assertRaisesRegex(owner.Refusal, 'source_selection_closed'): owner.main()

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
                                ('RECONCILIATION_ADMISSION', {'check_sha256': 'a' * 64})]:
                stack.enter_context(patch.object(owner, name, value))
            stack.enter_context(patch.object(owner, 'profile_and_singletons'))
            stack.enter_context(patch.object(owner, 'current_chromium_quiescence'))
            check = {'observed': owner.validate_state()}
            moves = owner.LocalMoves(check)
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
