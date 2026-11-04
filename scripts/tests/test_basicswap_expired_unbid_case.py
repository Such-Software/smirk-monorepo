#!/usr/bin/env python3
"""Fundless locks, retained rename and no-retry retirement regressions."""
import copy
import errno
import fcntl
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_basicswap_case_history as f
r = f.load('expired_retirement_test', f.ROOT / 'retire-basicswap-expired-unbid-case.py')


class RetirementTests(unittest.TestCase):
    def setUp(self):
        self.fx = f.Fixture(self)
        self.enterContext(patch.object(r, 'q', f.q))
        self.enterContext(patch.object(r, 'need', f.q.need))
        self.enterContext(patch.object(r, 'h', f.q.h))
        self.enterContext(patch.object(r.time, 'time', return_value=self.fx.now))

    def transaction(self):
        return r.Retirement(self.fx.review, self.fx.review_ref['sha256'], self.fx.home, self.fx.inputs())

    def test_one_move_preserves_every_private_byte_and_never_reuses_slot(self):
        fx = self.fx
        before = {str(p.relative_to(fx.root)): p.read_bytes() for p in fx.root.rglob('*') if p.is_file()}
        tx = self.transaction()
        try:
            tx.begin(); tx.move(); tx.finish()
            after = {str(p.relative_to(tx.archive)): p.read_bytes() for p in tx.archive.rglob('*') if p.is_file()}
            self.assertEqual(before, after)
            self.assertFalse(fx.root.exists())
            with self.assertRaises(f.q.Refusal): tx.move()
            result = r.recognize(fx.review, fx.review_ref['sha256'], fx.home)
            self.assertTrue(result['completion_recorded']); self.assertFalse(result['financial_authority'])
            with self.assertRaises(f.q.Refusal): self.transaction()
        finally: tx.close()

    def test_held_native_lock_refuses_before_any_intent(self):
        fx = self.fx
        for leaf in ('enrollment.lock', 'case-' + fx.successor['case_id'] + '/lock'):
            fd = os.open(fx.root / leaf, os.O_RDONLY)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                with self.assertRaises(f.q.Refusal): self.transaction()
                self.assertFalse(f.q.paths(fx.home, fx.successor)[1].exists())
            finally: os.close(fd)

    def test_interrupt_after_intent_never_grants_a_second_move(self):
        tx = self.transaction()
        try:
            tx.begin()
            with self.assertRaises(f.q.Refusal): self.transaction()
            self.assertTrue(tx.root.exists()); self.assertTrue((tx.slot / 'intent.json').exists())
            with self.assertRaises(f.q.Refusal): r.recognize(self.fx.review, self.fx.review_ref['sha256'], self.fx.home)
        finally: tx.close()

    def test_interrupt_after_move_is_read_only_recognition_not_completion_write(self):
        tx = self.transaction()
        try:
            tx.begin(); tx.move()
            result = r.recognize(self.fx.review, self.fx.review_ref['sha256'], self.fx.home)
            self.assertFalse(result['completion_recorded']); self.assertFalse(result['writes'])
            self.assertFalse((tx.slot / 'completion.json').exists())
        finally: tx.close()

    def test_replaced_lock_or_checkpoint_refuses_and_keeps_original_intent(self):
        tx = self.transaction()
        try:
            tx.begin()
            lock = tx.root / 'enrollment.lock'; lock.unlink(); self.fx.write(lock, b'')
            with self.assertRaises(f.q.Refusal): tx.move()
            self.assertTrue((tx.slot / 'intent.json').exists()); self.assertTrue(tx.root.exists())
        finally: tx.close()

    def test_live_or_reused_pid_and_permission_failure_are_not_absence(self):
        a = self.fx.inputs()[0]
        with patch.object(a.r.os, 'kill', return_value=None):
            with self.assertRaises(a.Refusal): a.r.require_writer_absent(123)
        with patch.object(a.r.os, 'kill', side_effect=PermissionError(errno.EPERM, 'synthetic')):
            with self.assertRaises(a.Refusal): a.r.require_writer_absent(123)
        with patch.object(a.r.os, 'kill', side_effect=ProcessLookupError(errno.ESRCH, 'synthetic')):
            a.r.require_writer_absent(123)
        with patch.object(a.r, 'native_process_paths', side_effect=a.Refusal('native_process_census_unknown')):
            with self.assertRaises(a.Refusal): a.r.require_native_absent({'native': self.fx.native})

    def test_unexpected_root_or_destination_is_never_overwritten(self):
        tx = self.transaction()
        try:
            tx.begin(); tx.archive.mkdir(mode=0o700)
            with self.assertRaises(f.q.Refusal): tx.move()
            self.assertTrue(tx.root.exists()); self.assertTrue(tx.archive.exists())
        finally: tx.close()

    def test_process_failure_cannot_be_quiet_or_start_a_child_with_credentials(self):
        a = self.fx.inputs()[0]
        def response(*args, **kwargs):
            self.assertEqual(kwargs['env'], {'PATH': '/usr/bin:/bin'})
            self.assertEqual(kwargs['stdin'], subprocess.DEVNULL)
            return subprocess.CompletedProcess(args[0], 1, b'')
        with patch.object(r.subprocess, 'run', side_effect=response), self.assertRaises(f.q.Refusal):
            r.process_check(a, self.fx.old.review['peers']['peer-a']['engine'], self.fx.review['writer']['metadata'], r.Budget())

    def test_default_check_never_runs_runtime_or_network(self):
        fx = self.fx
        with patch.object(r.q, 'retirement_inputs', return_value=fx.inputs()), patch.object(r.pwd, 'getpwuid') as owner, patch.object(r, 'execute') as execute, patch.object(r, 'reconcile') as reconcile:
            owner.return_value.pw_dir = str(fx.home)
            result = r.run(['--review', fx.review_ref['path']])
            self.assertFalse(result['runtime_checked']); self.assertFalse(result['network'])
            execute.assert_not_called(); reconcile.assert_not_called()


    def test_absence_unknown_refuses_before_opening_retirement_slot(self):
        with patch.object(r.sys, 'platform', 'darwin'), patch.object(r.resource, 'getrlimit', return_value=(0, 0)), patch.object(r, 'absent', side_effect=f.q.Refusal('synthetic_census_unknown')), patch.object(r, 'Retirement') as transaction:
            with self.assertRaises(f.q.Refusal): r.execute(self.fx.review, self.fx.review_ref['sha256'], self.fx.home)
            transaction.assert_not_called()
            self.assertFalse(f.q.paths(self.fx.home, self.fx.successor)[1].exists())

    def test_history_change_after_durable_intent_freezes_without_rename(self):
        calls = []
        def reconcile(*_):
            calls.append(True)
            if len(calls) > 1:
                f.q.need(False, 'synthetic_new_work_detected')
        with patch.object(r.sys, 'platform', 'darwin'), patch.object(r.resource, 'getrlimit', return_value=(0, 0)), patch.object(r, 'absent'), patch.object(r, 'reconcile', side_effect=reconcile), patch.object(r, 'owners_current'):
            with self.assertRaises(f.q.Refusal): r.execute(self.fx.review, self.fx.review_ref['sha256'], self.fx.home)
        root, slot, archive = f.q.paths(self.fx.home, self.fx.successor)
        self.assertTrue(root.exists()); self.assertTrue((slot / 'intent.json').exists())
        self.assertFalse(archive.exists()); self.assertFalse((slot / 'completion.json').exists())

    def test_safe_unknown_arguments_never_echo_foreign_input(self):
        canary = 'SYNTHETIC_FOREIGN_VALUE_NEVER_REPORT'
        result = subprocess.run([sys.executable, str(f.ROOT / 'retire-basicswap-expired-unbid-case.py'), '--review', '/does/not/exist', '--' + canary], stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={'PATH': '/usr/bin:/bin', 'PYTHONDONTWRITEBYTECODE': '1'}, timeout=5)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn(canary.encode(), result.stdout + result.stderr)
        self.assertIn(b'cause', result.stdout)


    def test_wrong_metadata_image_is_refused_before_any_child(self):
        a = self.fx.inputs()[0]
        bad = copy.deepcopy(self.fx.review['writer']['metadata']); bad['sha256'] = '0' * 64
        with patch.object(r.subprocess, 'run') as child, self.assertRaises(f.q.Refusal):
            r.process_check(a, self.fx.old.review['peers']['peer-a']['engine'], bad, r.Budget())
        child.assert_not_called()
        self.fx.review['writer']['metadata'] = bad
        with patch.object(f.q, 'completed') as archive, self.assertRaises(f.q.Refusal): self.fx.inputs()
        archive.assert_not_called()


if __name__ == '__main__': unittest.main()
