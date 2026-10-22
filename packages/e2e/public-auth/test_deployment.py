"""Synthetic delegation tests, no actual operational receipts or source/network admission."""
import hashlib
import importlib.util
import io
import os
from pathlib import Path
import json
import tempfile
import types
import unittest
from unittest import mock

SPEC = importlib.util.spec_from_file_location('deployment', Path(__file__).with_name('deployment.py'))
M = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(M)


class SyntheticOwner:
    SCHEMA = 'synthetic-owner-only'
    calls = []
    @staticmethod
    def canonical(value):
        return (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()
    @classmethod
    def verify_plan(cls, plan, expected, now, retained):
        cls.calls.append(retained)
        if retained['plan_sha256'] != expected:
            raise ValueError('refused')
    @classmethod
    def phase_payload(cls, phase, evidence, binding):
        if phase != 'complete' or evidence.get('reopened') is not True or set(evidence) != {'reopened', 'installed_sha256'}:
            raise ValueError('refused')
        return {'schema': cls.SCHEMA, 'phase': phase, 'kind': 'effect', 'binding': binding, 'evidence': evidence}


class SyntheticNormalV3Owner(SyntheticOwner):
    SCHEMA = 'wownerogue-free-auth-update-v3'


class SyntheticForwardOwner:
    SCHEMA = M.FORWARD_REPAIR_SCHEMA
    OLD_SOURCE = '67b89d0cb84532f9038803178effb3ddb07b2889'
    CANDIDATE = '6fca51695b941f3ef495912cc77b73790b490888'
    ARTIFACT = '5ddea3d39c987641561bac8368b0a22b446efd546c0925b1ca8f93cf64df26e1'
    PHASES = ('admitted', 'policy_intent', 'policy_applied', 'candidate_started', 'verified', 'reopen_intent', 'complete')
    calls = []

    @staticmethod
    def verify_completion(plan, expected, records):
        SyntheticForwardOwner.calls.append((expected, tuple(records)))
        if set(records) != set(SyntheticForwardOwner.PHASES):
            raise ValueError('refused')
        values = {}
        for name, raw in records.items():
            value = json.loads(raw)
            if SyntheticOwner.canonical(value) != raw:
                raise ValueError('refused')
            values[name] = value
        evidence = values['complete']['evidence']
        return {'schema': SyntheticForwardOwner.SCHEMA, 'plan_sha256': expected,
            'fleet_commit': plan['fleet_commit'], 'original_plan_sha256': plan['original']['plan_sha256'],
            'candidate': SyntheticForwardOwner.CANDIDATE, 'installed_sha256': evidence['installed_sha256'],
            'policy_files_sha256': evidence['policy_files_sha256'], 'verified_proof_sha256': '77' * 32,
            'complete_sha256': hashlib.sha256(records['complete']).hexdigest(), 'reopened': evidence['reopened']}


class DeploymentDelegation(unittest.TestCase):
    def test_retained_completion_uses_owner_validation_and_exact_source_artifact_binding(self):
        expected = {'planSha256': 'ab' * 32, 'candidate': 'cd' * 20, 'artifactSha256': 'ef' * 32}
        plan = {'fleet_commit': '12' * 20, 'created_at': '2001-01-01T00:00:00Z',
                'observed': {'candidate_tree_sha256': '78' * 32}, 'request': {
            'host': 'deb', 'reopen': True, 'candidate_commit': expected['candidate'],
            'release_id': 'git-' + expected['candidate'][:12], 'artifact_sha256': expected['artifactSha256']}}
        binding = {'schema': SyntheticOwner.SCHEMA, 'plan_sha256': expected['planSha256'], 'fleet_commit': plan['fleet_commit'], 'candidate': expected['candidate']}
        complete = SyntheticOwner.phase_payload('complete', {'reopened': True, 'installed_sha256': plan['observed']['candidate_tree_sha256']}, binding)
        raw = SyntheticOwner.canonical(complete)
        expected['completionSha256'] = hashlib.sha256(raw).hexdigest()
        self.assertTrue(M.verify(SyntheticOwner, plan, complete, raw, expected)['deploymentVerified'])
        self.assertEqual(SyntheticOwner.calls[-1], {key: binding[key] for key in ('schema', 'plan_sha256', 'fleet_commit')})
        for key, value in [('host', 'other'), ('reopen', False), ('candidate_commit', '34' * 20), ('artifact_sha256', '56' * 32)]:
            changed = {**plan, 'request': {**plan['request'], key: value}}
            with self.assertRaises(ValueError):
                M.verify(SyntheticOwner, changed, complete, raw, expected)
        for changed in [{**complete, 'kind': 'intent'}, {**complete, 'evidence': {'reopened': False}}, {**complete, 'extra': True}]:
            with self.assertRaises(ValueError):
                M.verify(SyntheticOwner, plan, changed, SyntheticOwner.canonical(changed), expected)
        with self.assertRaises(ValueError):
            M.verify(SyntheticOwner, plan, complete, raw + b' ', expected)
        # A valid, independently hashed complete effect must prove the installed
        # bytes named by this plan, rather than another syntactically valid tree.
        changed = {**complete, 'evidence': {**complete['evidence'], 'installed_sha256': '90' * 32}}
        changed_raw = SyntheticOwner.canonical(changed)
        changed_expected = {**expected, 'completionSha256': hashlib.sha256(changed_raw).hexdigest()}
        with self.assertRaises(ValueError):
            M.verify(SyntheticOwner, plan, changed, changed_raw, changed_expected)

    def test_forward_v1_uses_exact_fleet_completion_verifier_and_target_bindings(self):
        plan_sha = 'ab' * 32
        installed, policy = '12' * 32, '34' * 32
        plan = {'schema': SyntheticForwardOwner.SCHEMA, 'sha256': plan_sha, 'fleet_commit': '56' * 20,
            'original': {'plan_sha256': '78' * 32, 'fleet_commit': SyntheticForwardOwner.OLD_SOURCE,
                'request': {'host': 'deb', 'reopen': True, 'candidate_commit': SyntheticForwardOwner.CANDIDATE,
                    'release_id': 'git-' + SyntheticForwardOwner.CANDIDATE[:12], 'artifact_sha256': SyntheticForwardOwner.ARTIFACT}},
            'observed': {'target': {'installed_sha256': installed, 'corrected_files_sha256': policy}}}
        records = {name: SyntheticOwner.canonical({'phase': name}) for name in SyntheticForwardOwner.PHASES}
        records['complete'] = SyntheticOwner.canonical({'phase': 'complete', 'evidence': {
            'reopened': True, 'installed_sha256': installed, 'policy_files_sha256': policy}})
        expected = {'planSha256': plan_sha, 'completionSha256': hashlib.sha256(records['complete']).hexdigest(),
            'candidate': SyntheticForwardOwner.CANDIDATE, 'artifactSha256': SyntheticForwardOwner.ARTIFACT}
        SyntheticForwardOwner.calls.clear()
        self.assertTrue(M.verify_forward(SyntheticNormalV3Owner, SyntheticForwardOwner, plan, records, expected)['deploymentVerified'])
        self.assertEqual(SyntheticForwardOwner.calls, [(plan_sha, SyntheticForwardOwner.PHASES)])

        for changed_expected in [
            {**expected, 'candidate': '9a' * 20},
            {**expected, 'artifactSha256': '9b' * 32},
            {**expected, 'completionSha256': '9c' * 32},
        ]:
            with self.subTest(binding=next(key for key in changed_expected if changed_expected[key] != expected[key])):
                with self.assertRaises(ValueError):
                    M.verify_forward(SyntheticNormalV3Owner, SyntheticForwardOwner, plan, records, changed_expected)
        for key, value in [('reopen', False), ('candidate_commit', '9d' * 20), ('artifact_sha256', '9e' * 32)]:
            changed = {**plan, 'original': {**plan['original'], 'request': {**plan['original']['request'], key: value}}}
            with self.subTest(request=key):
                with self.assertRaises(ValueError):
                    M.verify_forward(SyntheticNormalV3Owner, SyntheticForwardOwner, changed, records, expected)
        changed_records = dict(records)
        changed_records['complete'] = SyntheticOwner.canonical({'phase': 'complete', 'evidence': {
            'reopened': True, 'installed_sha256': '9f' * 32, 'policy_files_sha256': policy}})
        changed_expected = {**expected, 'completionSha256': hashlib.sha256(changed_records['complete']).hexdigest()}
        with self.assertRaises(ValueError):
            M.verify_forward(SyntheticNormalV3Owner, SyntheticForwardOwner, plan, changed_records, changed_expected)
        changed_records = dict(records)
        changed_records['verified'] = records['verified'] + b' '
        with self.assertRaises(ValueError):
            M.verify_forward(SyntheticNormalV3Owner, SyntheticForwardOwner, plan, changed_records, expected)

    @unittest.skipUnless(os.environ.get('SUCH_FLEET_SOURCE'), 'set SUCH_FLEET_SOURCE for actual Fleet contract integration')
    def test_actual_fleet_forward_completion_contract_accepts_its_synthetic_transaction(self):
        """Exercise Fleet's implementation, using its own entirely synthetic transaction fixture."""
        fleet_root = Path(os.environ['SUCH_FLEET_SOURCE'])
        self.assertTrue(fleet_root.is_absolute() and fleet_root.resolve(strict=True) == fleet_root)
        role = fleet_root / 'roles/wownerogue_free_auth_update'
        source_test = role / 'tests/test_forward_repair.py'
        self.assertTrue(source_test.is_file())

        # Fleet's test creates a temporary synthetic predecessor and runs its real
        # repair producer with inert effects. Nothing calls a host or service.
        import sys
        test_dir = str(source_test.parent)
        inserted = test_dir not in sys.path
        if inserted:
            sys.path.insert(0, test_dir)
        try:
            spec = importlib.util.spec_from_file_location('fleet_forward_repair_test_fixture', source_test)
            fixture_module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(fixture_module)
            fixture = fixture_module.ForwardRepairProperties()
            try:
                fixture.setUp()
                fixture.run_repair()
                phase_dir = fixture_module.F._paths(fixture.original)[1]
                records = {name: (phase_dir / (name + '.json')).read_bytes()
                           for name in fixture_module.R.PHASES}
                plan = fixture.plan
                expected = {
                    'planSha256': plan['sha256'],
                    'completionSha256': hashlib.sha256(records['complete']).hexdigest(),
                    'candidate': fixture_module.R.CANDIDATE,
                    'artifactSha256': fixture_module.R.ARTIFACT,
                }
                actual_completion = fixture_module.R.verify_completion(plan, plan['sha256'], records)
                self.assertTrue(actual_completion['reopened'])
                self.assertTrue(M.verify_forward(fixture_module.C, fixture_module.R,
                                                 plan, records, expected)['deploymentVerified'])
            finally:
                fixture.doCleanups()
        finally:
            if inserted:
                sys.path.remove(test_dir)

    def test_forward_phase_records_are_adjacent_private600_files(self):
        with tempfile.TemporaryDirectory(prefix='public-auth-forward-phases-', dir=os.path.realpath(tempfile.gettempdir())) as temp:
            directory = Path(temp); directory.chmod(0o700)
            for name in SyntheticForwardOwner.PHASES:
                path = directory / (name + '.json')
                path.write_bytes(SyntheticOwner.canonical({'phase': name}))
                path.chmod(0o600)
            records = M.forward_phase_records(directory / 'complete.json', SyntheticForwardOwner.PHASES)
            self.assertEqual(set(records), set(SyntheticForwardOwner.PHASES))
            self.assertEqual(records['complete'], (directory / 'complete.json').read_bytes())

            (directory / 'verified.json').chmod(0o400)
            with self.assertRaises(ValueError):
                M.forward_phase_records(directory / 'complete.json', SyntheticForwardOwner.PHASES)
            (directory / 'verified.json').chmod(0o600)
            os.link(directory / 'policy_applied.json', directory / 'extra-link')
            with self.assertRaises(ValueError):
                M.forward_phase_records(directory / 'complete.json', SyntheticForwardOwner.PHASES)
            (directory / 'extra-link').unlink()
            (directory / 'verified-alias.json').symlink_to(directory / 'verified.json')
            (directory / 'verified.json').unlink()
            (directory / 'verified-alias.json').rename(directory / 'verified.json')
            with self.assertRaises(OSError):
                M.forward_phase_records(directory / 'complete.json', SyntheticForwardOwner.PHASES)
            (directory / 'verified.json').unlink()
            (directory / 'verified.json').write_bytes(SyntheticOwner.canonical({'phase': 'verified'}))
            (directory / 'verified.json').chmod(0o600)
            (directory / 'reopen_intent.json').unlink()
            with self.assertRaises(FileNotFoundError):
                M.forward_phase_records(directory / 'complete.json', SyntheticForwardOwner.PHASES)

    def test_forward_phase_directory_path_must_still_name_the_held_inode(self):
        with tempfile.TemporaryDirectory(prefix='public-auth-forward-swap-', dir=os.path.realpath(tempfile.gettempdir())) as temp:
            parent = Path(temp)
            directory = parent / 'phases'
            directory.mkdir(mode=0o700)
            for name in SyntheticForwardOwner.PHASES:
                path = directory / (name + '.json')
                path.write_bytes(SyntheticOwner.canonical({'phase': name}))
                path.chmod(0o600)
            held = parent / 'held-phases'
            original_stat = os.stat
            swapped = False

            def replace_path_after_open(*args, **kwargs):
                nonlocal swapped
                if kwargs.get('dir_fd') is not None and not swapped:
                    directory.rename(held)
                    directory.mkdir(mode=0o700)
                    swapped = True
                return original_stat(*args, **kwargs)

            with mock.patch.object(M.os, 'stat', side_effect=replace_path_after_open):
                with self.assertRaises(ValueError):
                    M.forward_phase_records(directory / 'complete.json', SyntheticForwardOwner.PHASES)
            self.assertTrue(swapped)
            self.assertTrue(held.is_dir())
            self.assertTrue(directory.is_dir())

    def test_unprotected_plan_is_refused_before_any_fleet_source_module_load(self):
        with tempfile.TemporaryDirectory(prefix='public-auth-unprotected-plan-', dir=os.path.realpath(tempfile.gettempdir())) as temp:
            base = Path(temp)
            base.chmod(0o700)
            root = base / 'fleet'
            root.mkdir(mode=0o700)
            plan_path = base / 'plan.json'
            plan_path.write_text(json.dumps({'fleet_commit': 'ab' * 20}), encoding='ascii')
            plan_path.chmod(0o600)
            payload = {
                'fleetSource': str(root), 'deploymentPlan': str(plan_path), 'completion': str(base / 'complete.json'),
                'planSha256': '12' * 32, 'completionSha256': '34' * 32,
                'candidate': '56' * 20, 'artifactSha256': '78' * 32,
            }
            calls = []

            def git_run(command, **kwargs):
                calls.append(tuple(command[-3:]))
                if command[-3:] == ['remote', 'get-url', 'such-gitea']:
                    output = b'ssh://such-git@git.such.software:2222/such-gitea/such-fleet.git\n'
                elif command[-2:] == ['rev-parse', 'HEAD']:
                    output = b'ab' * 20 + b'\n'
                elif command[-2:] == ['--porcelain', '--untracked-files=all']:
                    output = b''
                elif command[-3:] == ['--quiet', 'such-gitea', 'refs/heads/master:refs/remotes/such-gitea/master']:
                    output = b''
                elif command[-1:] == ['refs/remotes/such-gitea/master']:
                    output = (b'cd' * 20) + b'\n'
                else:
                    self.fail('unexpected Git preflight operation')
                return types.SimpleNamespace(returncode=0, stdout=output)

            with mock.patch.object(M.sys, 'stdin', io.StringIO(json.dumps(payload))), \
                    mock.patch.object(M.subprocess, 'run', side_effect=git_run), \
                    mock.patch.object(M.types, 'ModuleType', side_effect=AssertionError('untrusted Fleet source loaded')) as factory:
                with self.assertRaises(ValueError):
                    M.main()
            self.assertEqual(len(calls), 5)
            factory.assert_not_called()


if __name__ == '__main__':
    unittest.main()
