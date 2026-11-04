"""Disposable lockfiles only; no Cargo, network, source or runtime mutations."""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[1] / 'check-cargo-fixture-lock-parity.py'
spec = importlib.util.spec_from_file_location('lock_parity', SOURCE)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


def package(name='sample', version='1.2.3', source='registry+https://example.invalid/index', checksum='a' * 64):
    fields = {'name': name, 'version': version, 'source': source, 'checksum': checksum}
    return '[[package]]\n' + ''.join(f'{key} = {json.dumps(value)}\n' for key, value in fields.items() if value is not None)


class ParityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.workspace = self.write('workspace.lock', package())
        self.fixture = self.write('fixture.lock', package())

    def write(self, name, text):
        p = self.root / name
        p.write_text('version = 4\n' + text)
        return p

    def refused(self, cause, role='fixture'):
        with self.assertRaises(m.Refusal) as caught:
            m.check(self.workspace, [self.fixture])
        self.assertEqual(caught.exception.cause, cause)
        self.assertEqual(caught.exception.role, role)

    def test_multiple_versions_and_explicit_fixtures(self):
        self.workspace.write_text(package() + package(version='2.0.0', checksum='b' * 64))
        other = self.write('other.lock', package(version='2.0.0', checksum='b' * 64))
        before = {p: p.read_bytes() for p in [self.workspace, self.fixture, other]}
        self.assertTrue(m.check(self.workspace, [self.fixture, other])['ok'])
        self.assertTrue(all(p.read_bytes() == contents for p, contents in before.items()))

    def test_missing_workspace_and_fixture(self):
        self.workspace.unlink()
        self.refused('lockfile_missing', 'workspace')
        self.workspace.write_text(package())
        self.fixture.unlink()
        self.refused('lockfile_missing')

    def test_missing_version_in_either_role(self):
        self.fixture.write_text(package(version=None))
        self.refused('package_version_missing')
        self.fixture.write_text(package())
        self.workspace.write_text(package(version=None))
        self.refused('package_version_missing', 'workspace')

    def test_new_version_is_not_adopted(self):
        self.fixture.write_text(package(version='1.2.4'))
        self.refused('registry_version_mismatch')

    def test_unknown_registry_package_refuses(self):
        self.fixture.write_text(package(name='foreign'))
        self.refused('registry_package_missing_from_workspace')

    def test_missing_checksum_in_either_role(self):
        self.fixture.write_text(package(checksum=None))
        self.refused('registry_checksum_missing_or_invalid')
        self.fixture.write_text(package())
        self.workspace.write_text(package(checksum=None))
        self.refused('registry_checksum_missing_or_invalid', 'workspace')

    def test_changed_or_malformed_checksum(self):
        self.fixture.write_text(package(checksum='b' * 64))
        self.refused('registry_checksum_mismatch')
        self.fixture.write_text(package(checksum='not-a-checksum'))
        self.refused('registry_checksum_missing_or_invalid')

    def test_missing_source_in_either_role(self):
        self.fixture.write_text(package(source=None))
        self.refused('registry_source_missing')
        self.fixture.write_text(package())
        self.workspace.write_text(package(source=None))
        self.refused('registry_source_missing', 'workspace')

    def test_changed_registry_or_git_source_cannot_hide_registry(self):
        for source in ['registry+https://different.invalid/index', 'git+https://example.invalid/sample']:
            self.fixture.write_text(package(source=source))
            self.refused('registry_source_mismatch')

    def test_local_path_and_unrelated_git_are_outside_scope(self):
        self.fixture.write_text(package() + package(name='fixture', source=None, checksum=None)
                                + package(name='git-only', source='git+https://example.invalid/git', checksum=None))
        self.assertTrue(m.check(self.workspace, [self.fixture])['ok'])

    def test_parse_failure_is_fixed_diagnostic(self):
        self.fixture.write_text('private-canary = [broken')
        self.refused('lockfile_parse_failed')

    def test_cli_requires_explicit_paths_and_does_not_echo_unknown_input(self):
        p = subprocess.run([sys.executable, str(SOURCE), '--private-canary'], capture_output=True, text=True)
        self.assertNotEqual(p.returncode, 0)
        self.assertNotIn('private-canary', p.stdout + p.stderr)
        self.assertEqual(json.loads(p.stdout)['cause'], 'invalid_arguments')

    def test_wrong_field_types_refuse_without_traceback(self):
        for text, cause in [(package(checksum=123), 'registry_checksum_missing_or_invalid'),
                            (package(source=123), 'package_source_invalid'),
                            (package(version=123), 'package_version_missing')]:
            self.fixture.write_text(text)
            self.refused(cause)

    def test_empty_package_graph_refuses(self):
        self.fixture.write_text('version = 4\npackage = []\n')
        self.refused('packages_missing')

    def test_actual_phase2_fixture_matches_workspace(self):
        repo = SOURCE.parent.parent
        self.assertTrue(m.check(repo / 'Cargo.lock', [repo / 'crates/swap-core/tests/wasm-dleag-arithmetic/Cargo.lock'])['ok'])


if __name__ == '__main__':
    unittest.main()
