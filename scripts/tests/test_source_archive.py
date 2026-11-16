import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest
import zipfile

SCRIPT = Path(__file__).resolve().parents[1] / 'verify-source-archive.py'
spec = importlib.util.spec_from_file_location('source_archive', SCRIPT)
owner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(owner)


class SourceArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='source-archive-test-')
        self.root = Path(self.temp.name) / 'source'
        self.root.mkdir()
        self.archive = Path(self.temp.name) / 'source.zip'
        self.git('init', '-q')
        self.put('.gitattributes', '\n'.join(p + ' export-ignore' for p in sorted(owner.BASE_EXCLUSIONS))
                 + '\n*.ps1 text eol=crlf\n' + owner.BEGIN + '\n'
                 + ''.join(p + ' export-ignore\n' for p in owner.SSH_SOURCE_OWNERS) + owner.END + '\n')
        self.destination = 'fixture-user' + '@' + 'private-fixture.invalid'
        for name in owner.SSH_SOURCE_OWNERS:
            self.put(name, 'target = ' + repr(self.destination) + '\n')
        self.put('packages/core/src/ledger.ts', 'export const state = "retained";\n')
        self.put('crates/swap-core/src/lib.rs', 'pub fn unchanged() {}\n')
        self.put('package.json', '{"private":true}\n')
        self.put('scripts/public-input.py', 'value = 1\n')
        self.commit()
        self.pack()

    def tearDown(self):
        self.temp.cleanup()

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.root), *args], stderr=subprocess.DEVNULL)

    def put(self, name, value):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value)

    def commit(self):
        self.git('add', '.')
        self.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'test: fixture')

    def pack(self):
        self.git('archive', '--format=zip', '--output=' + str(self.archive), 'HEAD')

    def rewrite(self, transform):
        with zipfile.ZipFile(self.archive) as z:
            rows = [(i, z.read(i)) for i in z.infolist()]
        with zipfile.ZipFile(self.archive, 'w') as z:
            for info, data in transform(rows):
                # zipfile supplies Unix permissions when Git's DOS attribute is
                # zero. Preserve that original metadata unless the test changes it.
                external_attr = info.external_attr
                z.writestr(info, data)
                info.external_attr = external_attr

    def refuses(self, cause):
        with self.assertRaisesRegex(owner.Refusal, cause):
            owner.verify(self.root, self.archive)

    def test_canonical_blobs_complete_without_private_source_or_git_ancestry(self):
        result = owner.verify(self.root, self.archive)
        self.assertEqual(result['canonicalCommit'], self.git('rev-parse', 'HEAD').decode().strip())
        self.assertIn(owner.SSH_SOURCE_OWNERS[0], result['excludedPaths'])
        self.assertFalse(result['gitAncestryIncluded'])
        self.assertFalse(result['compiledBuildVerified'])
        self.assertNotIn(self.destination, json.dumps(result))
        with zipfile.ZipFile(self.archive) as z:
            self.assertEqual(z.read('crates/swap-core/src/lib.rs'), (self.root / 'crates/swap-core/src/lib.rs').read_bytes())
            self.assertEqual(z.read('packages/core/src/ledger.ts'), (self.root / 'packages/core/src/ledger.ts').read_bytes())
            self.assertNotIn(owner.SSH_SOURCE_OWNERS[0], z.namelist())
            self.assertTrue(all('.git' not in Path(n).parts for n in z.namelist()))

    def test_only_source_owned_powershell_crlf_projection_is_admitted(self):
        self.put('scripts/example.ps1', 'Write-Output "fixture"\n')
        self.commit(); self.pack()
        result = owner.verify(self.root, self.archive)
        projection = next(row for row in result['sourceOwnedCrlfProjections'] if row['path'] == 'scripts/example.ps1')
        self.assertEqual(projection['gitBlobOid'], self.git('rev-parse', 'HEAD:scripts/example.ps1').decode().strip())
        self.assertEqual(len(projection['archiveSha256']), 64)
        self.rewrite(lambda rows: [(i, b.replace(b'\r\n', b'\n') if i.filename.endswith('.ps1') else b) for i, b in rows])
        self.refuses('powershell-line-endings')

    def test_root_ci_only_is_omitted_and_nested_vendor_license_is_retained(self):
        self.put('.github/workflows/private.yml', 'root CI fixture\n')
        self.put('.gitea/workflows/private.yml', 'root CI fixture\n')
        self.put('crates/vendor/.github/LICENSE', 'vendor license fixture\n')
        self.commit(); self.pack()
        owner.verify(self.root, self.archive)
        with zipfile.ZipFile(self.archive) as z:
            self.assertNotIn('.github/workflows/private.yml', z.namelist())
            self.assertNotIn('.gitea/workflows/private.yml', z.namelist())
            self.assertEqual(z.read('crates/vendor/.github/LICENSE'), b'vendor license fixture\n')
        attrs = self.root / '.gitattributes'
        attrs.write_text(attrs.read_text().replace('/.github export-ignore', '.github export-ignore'))
        self.commit(); self.pack()
        self.refuses('base-archive-policy-changed')

    def test_omitted_runtime_input_refuses(self):
        self.rewrite(lambda rows: [(i, b) for i, b in rows if i.filename != 'packages/core/src/ledger.ts'])
        self.refuses('source-file-missing')

    def test_modified_runtime_bytes_refuse(self):
        self.rewrite(lambda rows: [(i, b + b'changed' if i.filename.endswith('ledger.ts') else b) for i, b in rows])
        self.refuses('source-bytes-differ')

    def test_new_canonical_home_path_refuses_without_echo(self):
        self.put('scripts/public.py', repr('/Users/' + 'fixture-owner/private'))
        self.commit(); self.pack()
        self.refuses('private-content')

    def test_unrelated_public_fixture_email_is_not_private_ssh_authority(self):
        self.put('scripts/public.py', 'email = "fixture@example.invalid"\n')
        self.commit(); self.pack()
        owner.verify(self.root, self.archive)

    def test_private_ssh_token_relocated_to_canonical_public_file_refuses(self):
        self.put('scripts/public.py', repr(self.destination))
        self.commit(); self.pack()
        self.refuses('private-content')

    def test_literal_middle_of_public_fixture_path_is_not_a_home(self):
        self.put('scripts/public.py', repr('/public/home/Library/fixture'))
        self.commit(); self.pack()
        owner.verify(self.root, self.archive)

    def test_private_file_reintroduced_refuses(self):
        def add(rows):
            i = zipfile.ZipInfo(owner.SSH_SOURCE_OWNERS[0]); i.external_attr = 0o100644 << 16
            return rows + [(i, b'not even its original bytes')]
        self.rewrite(add)
        self.refuses('membership')

    def test_duplicate_entry_refuses(self):
        self.rewrite(lambda rows: rows + [next(row for row in rows if row[0].filename.endswith('ledger.ts'))])
        self.refuses('duplicate')

    def test_traversal_and_git_metadata_refuse(self):
        for name in ('../outside', '.git/objects/fixture', '/absolute'):
            self.pack()
            def add(rows):
                i = zipfile.ZipInfo(name); i.external_attr = 0o100644 << 16
                return rows + [(i, b'fixture')]
            self.rewrite(add)
            self.refuses('path-or-duplicate')

    def test_symlink_archive_input_refuses(self):
        link = Path(self.temp.name) / 'link.zip'; link.symlink_to(self.archive)
        with self.assertRaises(OSError): owner.verify(self.root, link)

    def test_zip_symlink_entry_refuses(self):
        def change(rows):
            for i, b in rows:
                if i.filename.endswith('ledger.ts'): i.external_attr = 0o120777 << 16
            return rows
        self.rewrite(change)
        self.refuses('link-or-encryption')

    def test_runtime_exclusion_policy_refuses(self):
        path = self.root / '.gitattributes'
        path.write_text(path.read_text().replace(owner.END, 'packages/core/src/ledger.ts export-ignore\n' + owner.END))
        self.commit(); self.pack()
        self.refuses('policy-scope')

    def test_nested_export_policy_refuses(self):
        self.put('packages/.gitattributes', 'core export-ignore\n')
        self.commit(); self.pack()
        self.refuses('nested-archive-policy')

    def test_changed_executable_mode_refuses(self):
        def change(rows):
            for i, b in rows:
                if i.filename.endswith('ledger.ts'):
                    i.create_system = 3
                    i.external_attr = 0o100755 << 16
            return rows
        self.rewrite(change)
        self.refuses('mode-differs')

    def test_directory_payload_and_special_file_modes_refuse(self):
        for mutation in ('directory-payload', 'fifo', 'socket', 'directory-as-file'):
            with self.subTest(mutation=mutation):
                self.pack()
                def change(rows):
                    result = []
                    for i, data in rows:
                        if mutation == 'directory-payload' and i.filename == 'packages/':
                            data = b'untracked payload'
                        elif mutation in ('fifo', 'socket') and i.filename.endswith('ledger.ts'):
                            kind = stat.S_IFIFO if mutation == 'fifo' else stat.S_IFSOCK
                            i.external_attr = (kind | 0o644) << 16
                        elif mutation == 'directory-as-file' and i.filename == 'packages/':
                            i.external_attr = (stat.S_IFREG | 0o755) << 16
                        result.append((i, data))
                    return result
                self.rewrite(change)
                self.refuses('directory-type-or-payload|special-file-type')

    def test_directory_of_only_excluded_files_is_not_retained_input(self):
        attrs = self.root / '.gitattributes'
        attrs.write_text(attrs.read_text().replace(owner.END, 'scripts/omitted/only.py export-ignore\n' + owner.END))
        self.put('scripts/omitted/only.py', 'private qualification fixture\n')
        self.commit(); self.pack()
        self.refuses('unexpected-directory')

    def test_empty_private_parent_cannot_hide_a_new_public_file(self):
        self.put('scripts/__tests__/fixtures/public.py', 'public fixture\n')
        self.commit(); self.pack()
        self.refuses('empty-private-directory-has-unreviewed-source')

    def test_raw_canonical_identity_rejects_nonentry_channels(self):
        for mutation in ('archive-comment', 'entry-comment', 'entry-extra', 'trailing', 'compressed-tail'):
            with self.subTest(mutation=mutation):
                self.pack()
                if mutation == 'archive-comment':
                    with zipfile.ZipFile(self.archive, 'a') as z:
                        z.comment += b'untracked comment'
                elif mutation == 'trailing':
                    with self.archive.open('ab') as stream:
                        stream.write(b'untracked trailing bytes')
                elif mutation == 'compressed-tail':
                    # Insert unused bytes immediately before the central directory,
                    # adjusting its location so ordinary ZIP entry reads still work.
                    import struct
                    raw = self.archive.read_bytes()
                    eocd = raw.rfind(b'PK\x05\x06')
                    offset = struct.unpack_from('<I', raw, eocd + 16)[0]
                    tail = b'untracked compressed tail'
                    changed = bytearray(raw[:offset] + tail + raw[offset:])
                    struct.pack_into('<I', changed, eocd + len(tail) + 16, offset + len(tail))
                    self.archive.write_bytes(changed)
                else:
                    def change(rows):
                        for i, data in rows:
                            if i.filename.endswith('ledger.ts'):
                                if mutation == 'entry-comment': i.comment = b'untracked entry comment'
                                else: i.extra += b'\xfe\xca\x03\x00xyz'
                        return rows
                    self.rewrite(change)
                self.refuses('noncanonical-bytes')

    def test_actual_packer_refuses_unsafe_source_before_make(self):
        source_root = SCRIPT.parent.parent
        shutil.copyfile(source_root / 'scripts/pack-release.sh', self.root / 'scripts/pack-release.sh')
        shutil.copyfile(SCRIPT, self.root / 'scripts/verify-source-archive.py')
        self.put('scripts/public.py', repr('/Users/' + 'fixture-owner/private'))
        self.commit()
        tools = Path(self.temp.name) / 'tools'; tools.mkdir()
        marker = Path(self.temp.name) / 'make-entered'
        (tools / 'node').write_text('#!/bin/sh\nexit 0\n')
        (tools / 'make').write_text('#!/bin/sh\ntouch "$MAKE_MARKER"\nexit 0\n')
        for path in tools.iterdir(): path.chmod(0o755)
        env = {**os.environ, 'PATH': str(tools) + os.pathsep + os.environ['PATH'],
               'SMIRK_PUBLIC_RELEASE': '1', 'MAKE_MARKER': str(marker)}
        env.pop('SMIRK_PRIVATE_DESKTOP_CANDIDATE', None)
        result = subprocess.run(['bash', 'scripts/pack-release.sh', '0.3.2'],
                                cwd=self.root, env=env, capture_output=True, timeout=30)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'archive-private-content', result.stderr)
        self.assertFalse(marker.exists(), 'unsafe ZIP must refuse before any build')
        self.assertFalse((self.root / 'packages/extension/releases/smirk-wallet-source-v0.3.2.zip').exists())

    def test_receipt_create_only_and_finite_cli_failure(self):
        receipt = Path(self.temp.name) / 'receipt.json'
        args = ['python3', '-B', str(SCRIPT), '--root', str(self.root), '--archive', str(self.archive), '--receipt', str(receipt)]
        first = subprocess.run(args, capture_output=True)
        self.assertEqual(first.returncode, 0)
        original = receipt.read_bytes()
        second = subprocess.run(args, capture_output=True)
        self.assertNotEqual(second.returncode, 0)
        self.assertEqual(receipt.read_bytes(), original)
        self.assertNotIn(self.destination.encode(), first.stdout + first.stderr + second.stdout + second.stderr)


if __name__ == '__main__':
    unittest.main()
