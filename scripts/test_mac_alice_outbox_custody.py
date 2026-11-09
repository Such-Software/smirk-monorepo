"""Synthetic source and channel checks. No Vault, wallet, or campaign access."""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

PATH = Path(__file__).with_name('mac-alice-outbox-custody.py')
spec = importlib.util.spec_from_file_location('mac_alice_custody_test', PATH)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
GUID = '00000000-0000-0000-0000-000000000001'
# Public BIP39 test vector only, never an operational wallet.
PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'


def review():
    return {'schema': 1, 'reviewId': 'a' * 32, 'purpose': m.PURPOSE, 'createdAt': 100, 'expiresAt': 200,
            'organizationId': GUID, 'collectionId': GUID, 'reviewedAdminIds': [GUID],
            'walletFingerprint': '1' * 64, 'cliSha256': '2' * 64, 'cliVersion': '2026.1.0',
            'enrollmentPath': str(m.REVIEW_PATH.parent / 'original-enrollment.json'),
            'enrollmentSha256': '3' * 64, 'consumerPath': str(m.ROOT / 'scripts/controlled-browser-stock-funding-owner.mjs'),
            'consumerSha256': '4' * 64, 'controllerPath': str(m.ROOT / 'scripts/controlled-browser-stock-funding-controller.py'),
            'controllerSha256': '5' * 64, 'runDirectory': str(m.BASE / 'runs' / ('a' * 32))}


class ModeledOwner:
    PURPOSES = {'alice': {'title': m.TITLE, 'collection': m.COLLECTION,
                         'fields': ('mnemonic', 'native_profile_password_v1')}}
    def __init__(self):
        self.events = []
        self.item = {'id': GUID, 'revisionDate': '2026-11-09T00:00:00Z',
                     'fields': {'mnemonic': PHRASE, 'native_profile_password_v1': 'synthetic-unused-password'}}
        self.changed = False
        self.scope_ok = True
    def guarded_scope(self, call, row, collection):
        self.events.append('scope')
        m.need(self.scope_ok and collection == row['collectionId'], 'modeled_scope')
        return {'aclQualified': True, 'collection': {'name': m.COLLECTION}}
    def target_item(self, call, spec, scope):
        self.events.append('target')
        m.need(spec['title'] == m.TITLE and spec['metadata'] == m.public_metadata('1' * 64), 'modeled_spec')
        return copy.deepcopy(self.item)
    def exact_item(self, item, spec, scope, values=None):
        self.events.append('exact')
        m.need(set(item['fields']) == set(spec['fields']), 'modeled_fields')
        if values is not None: m.need(item['fields'] == values, 'modeled_values_changed')
        return dict(item['fields'])
    def public_fingerprint(self, phrase):
        m.need(phrase == PHRASE, 'modeled_phrase')
        return '1' * 64
    @staticmethod
    def decode(raw): return json.loads(raw)
    def call(self, args):
        self.events.append('independent-get')
        m.need(args == ['get', 'item', GUID], 'modeled_command')
        item = copy.deepcopy(self.item)
        if self.changed: item['revisionDate'] = '2026-11-09T00:00:01Z'
        return json.dumps(item).encode()


class CustodyTests(unittest.TestCase):
    def test_default_and_arbitrary_selection_refuse_before_input(self):
        for selected in (None, {}, {'enabled': True}, review()):
            with self.subTest(selected=type(selected).__name__), patch.object(m, 'MAC_ALICE_OUTBOX_SELECTION', selected), \
                    patch.object(m, 'read_owned', side_effect=AssertionError('private input')), \
                    patch.object(m, 'load_owner', side_effect=AssertionError('owner input')):
                with self.assertRaises(m.Refusal): m.main(['--read'])

    def test_even_well_shaped_selection_needs_actual_local_parent(self):
        with patch.object(m, 'MAC_ALICE_OUTBOX_SELECTION', {'schema': 1, 'operations': [{'schema': 1, 'purpose': m.PURPOSE, 'reviewSha256': '1' * 64, 'reviewId': 'a' * 32}]}), \
                patch.object(m, 'read_owned', side_effect=AssertionError('private input')):
            with self.assertRaises(m.Refusal) as caught: m.main([])
            self.assertEqual(caught.exception.cause, 'local_parent_not_qualified')

    def test_review_platform_purpose_source_scope_and_original_window(self):
        row = review()
        self.assertIs(m.validate_review(row, platform='darwin', home=Path('/Users/jw'), now=150), row)
        for key, value in [('purpose', 'browser-password'), ('consumerPath', '/tmp/other.mjs'),
                           ('controllerPath', '/tmp/controller.py'), ('cliSha256', 'x' * 64),
                           ('collectionId', 'caller'), ('reviewedAdminIds', []), ('createdAt', 151),
                           ('expiresAt', 150), ('runDirectory', '/tmp/run')]:
            bad = dict(row, **{key: value})
            with self.subTest(key=key), self.assertRaises(m.Refusal):
                m.validate_review(bad, platform='darwin', home=Path('/Users/jw'), now=150)
        for platform, home in [('linux', Path('/Users/jw')), ('darwin', Path('/tmp/other'))]:
            with self.assertRaises(m.Refusal): m.validate_review(row, platform=platform, home=home, now=150)

    def test_assessment_purpose_is_explicit_and_outbox_is_not_implicitly_reused(self):
        row = dict(review(), purpose=m.ASSESSMENT_PURPOSE)
        self.assertIs(m.validate_review(row, platform='darwin', home=Path('/Users/jw'), now=150), row)
        chosen = {'schema': 1, 'operations': [{'schema': 1, 'purpose': m.ASSESSMENT_PURPOSE, 'reviewSha256': '1' * 64, 'reviewId': 'a' * 32}]}
        with patch.object(m, 'MAC_ALICE_OUTBOX_SELECTION', chosen):
            self.assertEqual(m.selection('a' * 32)['purpose'], m.ASSESSMENT_PURPOSE)
        with self.assertRaises(m.Refusal):
            m.validate_review(dict(row, purpose='any-seed-reader'), platform='darwin', home=Path('/Users/jw'), now=150)

    @unittest.skipUnless(sys.platform == 'darwin', 'macOS ACL API')
    def test_actual_extended_acl_refuses_private_directory_even_with_mode_0700(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory).resolve()
            os.chmod(path,0o700)
            m.private_path(path)
            subprocess.run(['/bin/chmod','+a','everyone allow read',str(path)],check=True)
            try:
                self.assertEqual(path.stat().st_mode & 0o777,0o700)
                with self.assertRaises(m.Refusal):m.private_path(path)
            finally:subprocess.run(['/bin/chmod','-N',str(path)],check=True)
            m.private_path(path)

    def test_private_acl_refuses_foreign_platform_before_metadata_command(self):
        with patch.object(m.sys, 'platform', 'linux'), patch.object(m.subprocess, 'run') as command:
            with self.assertRaises(m.Refusal): m.no_extended_acl(Path('/unused-private-path'))
            command.assert_not_called()

    def test_run_identity_selects_only_reviewed_operation_and_never_reuses_legacy_directory(self):
        rows = [{'schema': 1, 'purpose': purpose, 'reviewSha256': digit * 64, 'reviewId': digit * 32}
                for digit, purpose in [('a', m.PURPOSE), ('b', m.ASSESSMENT_PURPOSE)]]
        with patch.object(m, 'MAC_ALICE_OUTBOX_SELECTION', {'schema': 1, 'operations': rows}):
            for row in rows:
                self.assertEqual(m.selection(row['reviewId']), row)
                self.assertEqual(m.review_path(row['reviewId']), m.BASE / 'reviews' / (row['reviewId'] + '.json'))
            for invalid in (None, 'c' * 32, '../review', 'a' * 31):
                with self.assertRaises(m.Refusal): m.selection(invalid)
        for changed in (dict(review(), reviewId='b' * 32), dict(review(), runDirectory=str(m.BASE / 'run'))):
            with self.assertRaises(m.Refusal):
                m.validate_review(changed, platform='darwin', home=Path('/Users/jw'), now=150)

    def test_exact_getters_preserve_original_enrollment_and_do_not_deliver_password(self):
        owner = ModeledOwner()
        raw = m.read_alice_mnemonic(owner, owner.call, review())
        try:
            self.assertEqual(raw.decode(), PHRASE)
            self.assertNotIn(b'synthetic-unused-password', raw)
            self.assertEqual(owner.events, ['scope', 'target', 'exact', 'independent-get', 'exact', 'scope'])
            self.assertEqual(m.public_metadata('1' * 64)['source_host'], 'jw-laptop')
        finally: m.wipe(raw)
        self.assertFalse(any(raw))

    def test_changed_item_wrong_field_fingerprint_and_acl_refuse(self):
        for cause in ('revision', 'field', 'fingerprint', 'acl'):
            owner, row = ModeledOwner(), review()
            if cause == 'revision': owner.changed = True
            if cause == 'field': owner.item['fields']['extra'] = 'synthetic'
            if cause == 'fingerprint': row['walletFingerprint'] = '9' * 64
            if cause == 'acl': owner.scope_ok = False
            with self.subTest(cause=cause), self.assertRaises(m.Refusal):
                m.read_alice_mnemonic(owner, owner.call, row)

    def test_readonly_command_boundary(self):
        self.assertTrue(m.allowed_cli(['list', 'items', '--search', m.TITLE, '--organizationid', GUID], GUID))
        for args in (['get', 'password', GUID], ['create', 'item'], ['edit', 'item', GUID],
                     ['list', 'items', '--search', 'bob', '--organizationid', GUID], ['config', 'server', 'https://invalid']):
            self.assertFalse(m.allowed_cli(args, GUID))

    def test_real_private_fifo_writes_one_bounded_frame_and_refuses_regular_file(self):
        with tempfile.TemporaryDirectory() as directory:
            parent = Path(directory).resolve()
            os.chmod(parent, 0o700)
            path = parent / 'alice-mnemonic.fifo'
            os.mkfifo(path, 0o600)
            read_fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
            write_fd = os.open(path, os.O_WRONLY | os.O_NONBLOCK)
            phrase = bytearray(PHRASE.encode())
            try:
                m.deliver(write_fd, path, phrase, types.SimpleNamespace(check_canceled=lambda: None))
                actual = os.read(read_fd, 1029)
                self.assertEqual(actual, struct.pack('>I', len(phrase)) + phrase)
                regular = parent / 'regular'
                fd = os.open(regular, os.O_CREAT | os.O_WRONLY, 0o600)
                try:
                    with self.assertRaises(m.Refusal): m.deliver(fd, regular, phrase, None)
                    self.assertEqual(regular.stat().st_size, 0)
                finally: os.close(fd)
            finally:
                os.close(read_fd); os.close(write_fd); m.wipe(phrase)

    def test_wrong_channel_refuses_before_profile(self):
        owner = types.SimpleNamespace(require_protected_profile=lambda: self.fail('profile read'))
        with self.assertRaises(m.Refusal): m.read_in_session(owner, review(), {}, 1)

    def test_foreign_prepared_owner_and_wrong_profile_never_call_cli(self):
        class Owner:
            def require_protected_profile(self): raise m.Refusal('modeled_foreign_profile')
            def require_same_cli(self, record): raise AssertionError('CLI acquired before profile refusal')
        selected = {'schema': 1, 'operations': [{'schema': 1, 'purpose': m.PURPOSE, 'reviewSha256': '1' * 64, 'reviewId': 'a' * 32}]}
        owner, row = Owner(), review()
        record = {'reviewSha256': selected['operations'][0]['reviewSha256'], 'purpose': m.PURPOSE, 'cli': {}}
        with patch.object(m, 'MAC_ALICE_OUTBOX_SELECTION', selected):
            with self.assertRaises(m.Refusal) as caught: m.read_in_session(owner, row, record, 21)
            self.assertEqual(caught.exception.cause, 'prepared_owner_required')
            with tempfile.TemporaryDirectory() as directory:
                path = Path(directory).resolve()
                os.chmod(path, 0o700)
                row['runDirectory'] = str(path)
                os.mkfifo(path / 'alice-mnemonic.fifo', 0o600)
                read_fd = os.open(path / 'alice-mnemonic.fifo', os.O_RDONLY | os.O_NONBLOCK)
                write_fd = os.open(path / 'alice-mnemonic.fifo', os.O_WRONLY | os.O_NONBLOCK)
                try:
                    # Modeled private registration only. No production mint is exposed.
                    m._PREPARED[owner] = (row, record, json.dumps([row, record], sort_keys=True, separators=(',', ':')))
                    # This profile-order fixture models only macOS ACL absence.
                    # Actual path ownership, modes and FIFO identity remain real.
                    with patch.object(m, 'no_extended_acl') as acl, self.assertRaises(m.Refusal) as caught:
                        m.read_in_session(owner, row, record, write_fd)
                    self.assertTrue(acl.called)
                    self.assertEqual(caught.exception.cause, 'modeled_foreign_profile')
                    self.assertNotIn(owner, m._PREPARED)
                finally: os.close(read_fd); os.close(write_fd)

    def test_retirement_prerequisite_is_not_process_success_only(self):
        frame = bytearray(struct.pack('>I', len(PHRASE)) + PHRASE.encode())
        good = dict(wrapper_exit=0, group_known=True, group_present=False, forced=False, canceled=False)
        m.require_retired_delivery(frame, **good)
        for key, value in [('wrapper_exit', None), ('wrapper_exit', 1), ('group_known', False),
                           ('group_present', True), ('forced', True), ('canceled', True)]:
            with self.subTest(key=key), self.assertRaises(m.Refusal):
                m.require_retired_delivery(frame, **dict(good, **{key: value}))
        for wrong in (bytearray(), bytearray(b'\0\0\0\x02x'), bytearray(b'\0\0\0\x01\n')):
            with self.assertRaises(m.Refusal): m.require_retired_delivery(wrong, **good)
        m.wipe(frame)



class PublicFleetFailureTests(unittest.TestCase):
    def test_only_known_fixed_fleet_tool_causes_and_bounded_errnos_are_projected(self):
        class FleetRefusal(Exception):
            def __init__(self, phase, cause, cleanup=False, native_errno=None): self.phase, self.cause, self.cleanup_failed, self.native_errno = phase, cause, cleanup, native_errno
        owner = types.SimpleNamespace(Refusal=FleetRefusal)
        for cause in ('foreign-cli-selection', 'cli-changed', 'cli-open-drift', 'cli-read-drift'):
            self.assertEqual(m.public_owner_failure(owner, FleetRefusal('tool', cause)), 'fleet_tool_' + cause.replace('-', '_'))
        self.assertEqual(m.public_owner_failure(owner, FleetRefusal('vault-child', 'timeout', True, 13)), 'fleet_vault_child_timeout_cleanup_failed_errno_13')
        self.assertIsNone(m.public_owner_failure(owner, FleetRefusal('tool', 'PRIVATE_CANARY')))
        self.assertIsNone(m.public_owner_failure(owner, FleetRefusal('session', 'cli-changed')))
        self.assertIsNone(m.public_owner_failure(owner, RuntimeError('PRIVATE_CANARY')))
        self.assertEqual(m.public_owner_failure(owner, FileNotFoundError(2, 'PRIVATE_CANARY')), 'native_errno_2')
        self.assertIsNone(m.public_owner_failure(owner, OSError(999, 'PRIVATE_CANARY')))

if __name__ == '__main__': unittest.main()
