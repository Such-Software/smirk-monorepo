#!/usr/bin/env python3
"""Verify the public ZIP against canonical source without exporting Git history.

This checks archive structure, exact retained Git blobs, and known private binding
classes. It does not replace the required project-pattern scan or a build.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import zipfile
import warnings

MAX_FILE = 16 * 1024 * 1024
MAX_TOTAL = 128 * 1024 * 1024
MAX_ENTRIES = 10000
BASE_EXCLUSIONS = frozenset(('/.github', '/.gitea', 'packages/extension/releases',
                             'packages/smoke-tests', 'scripts/secret-scan.sh',
                             '/scripts/__tests__/fixtures'))
SSH_SOURCE_OWNERS = ('scripts/controlled-browser-stock-funding-controller.py',
                     'scripts/controlled-browser-stock-funding-ssh.mjs')
BEGIN = '# BEGIN PRIVATE SOURCE ARCHIVE EXCLUSIONS'
END = '# END PRIVATE SOURCE ARCHIVE EXCLUSIONS'
HOME = re.compile(rb'(?<![A-Za-z0-9_/])/(?:Users|home)/[A-Za-z0-9_.-]+')
SSH_DESTINATION = re.compile(rb'(?<![A-Za-z0-9_.+-])[A-Za-z0-9_.-]+@[A-Za-z0-9][A-Za-z0-9.-]*(?![A-Za-z0-9_.-])')


class Refusal(Exception):
    pass


def need(condition, cause):
    if not condition:
        raise Refusal(cause)


def git(root, *args):
    try:
        value = subprocess.run(['git', '-C', str(root), *args], check=True,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                               timeout=30, env={**os.environ, 'GIT_OPTIONAL_LOCKS': '0',
                               'GIT_NO_REPLACE_OBJECTS': '1', 'GIT_CONFIG_NOSYSTEM': '1',
                               'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_TERMINAL_PROMPT': '0'}).stdout
    except (subprocess.SubprocessError, OSError) as error:
        raise Refusal('canonical-source-read-failed') from error
    need(len(value) <= MAX_TOTAL, 'canonical-source-output-bound')
    return value


def valid_name(name):
    p = PurePosixPath(name)
    return (bool(name) and not p.is_absolute() and '\\' not in name
            and all(c not in ('', '.', '..') and c.lower() != '.git' for c in name.split('/'))
            and not any(ord(c) < 32 for c in name))


def policy(attributes):
    lines = attributes.decode('utf8').splitlines()
    need(lines.count(BEGIN) == lines.count(END) == 1, 'private-exclusion-policy-missing')
    start, end = lines.index(BEGIN), lines.index(END)
    need(start < end, 'private-exclusion-policy-order')
    private = set()
    for line in lines[start + 1:end]:
        fields = line.split()
        need(len(fields) == 2 and fields[1] == 'export-ignore', 'private-exclusion-policy-entry')
        name = fields[0]
        need(valid_name(name) and not re.search(r'[*?\[\]]', name)
             and name.startswith(('scripts/', 'packages/e2e/scripts/'))
             and '/src/' not in name, 'private-exclusion-policy-scope')
        need(name not in private, 'private-exclusion-policy-duplicate')
        private.add(name)
    need(private, 'private-exclusion-policy-empty')
    exports = set()
    for line in lines[:start] + lines[end + 1:]:
        if not line or line.startswith('#'):
            continue
        fields = line.split()
        need('export-subst' not in fields, 'source-substitution-refused')
        if 'export-ignore' in fields:
            need(len(fields) == 2 and fields[1] == 'export-ignore', 'archive-policy-unsupported')
            exports.add(fields[0])
    need(exports == BASE_EXCLUSIONS, 'base-archive-policy-changed')
    need(lines.count('*.ps1 text eol=crlf') == 1, 'powershell-line-ending-policy-changed')
    return private, {name.removeprefix('/') for name in exports} | private


def source(root):
    commit = git(root, 'rev-parse', 'HEAD').decode().strip()
    need(re.fullmatch('[0-9a-f]{40}', commit), 'canonical-source-identity')
    tree = git(root, 'rev-parse', commit + '^{tree}').decode().strip()
    entries = {}
    for row in git(root, 'ls-tree', '-rz', '--full-tree', commit).split(b'\0'):
        if not row:
            continue
        meta, raw_name = row.split(b'\t', 1)
        mode, kind, oid = meta.decode().split()
        name = raw_name.decode('utf8')
        need(valid_name(name) and kind == 'blob' and mode in ('100644', '100755'), 'source-entry-unsupported')
        entries[name] = (mode, oid)
    private, exclusions = policy(git(root, 'show', commit + ':.gitattributes'))
    need(private <= entries.keys(), 'private-exclusion-source-missing')
    need({p for p in entries if p.startswith('scripts/__tests__/fixtures/')} <= private,
         'empty-private-directory-has-unreviewed-source')
    for name in entries:
        if name.endswith('/.gitattributes'):
            attrs = git(root, 'show', commit + ':' + name)
            need(not re.search(rb'\bexport-(?:ignore|subst)\b', attrs), 'nested-archive-policy-refused')
    excluded = {n for n in entries if any(n == e or n.startswith(e + '/') for e in exclusions)}
    # Derive known private destination bytes only from the excluded, canonical
    # operational closure. No local pattern, environment, profile, or key file is read.
    destinations = set()
    for name in SSH_SOURCE_OWNERS:
        need(name in private, 'private-ssh-owner-not-excluded')
        found = SSH_DESTINATION.findall(git(root, 'show', commit + ':' + name))
        need(found, 'private-ssh-owner-destination-missing')
        destinations.update(found)
    need(destinations, 'private-destination-inventory-empty')
    return commit, tree, entries, excluded, destinations


def verify(root, archive):
    commit, tree, entries, excluded, destinations = source(root)
    expected = {p: v for p, v in entries.items() if p not in excluded}
    fd = os.open(archive, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
    try:
        before = os.fstat(fd)
        need(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and 0 < before.st_size <= MAX_TOTAL,
             'archive-file-bound')
        with os.fdopen(os.dup(fd), 'rb') as stream:
            raw = stream.read(MAX_TOTAL + 1)
        after, named = os.fstat(fd), os.lstat(archive)
        need(not stat.S_ISLNK(named.st_mode) and len(raw) == before.st_size
             and all(tuple(getattr(s, k) for k in ('st_dev', 'st_ino', 'st_size', 'st_mtime_ns', 'st_ctime_ns'))
                     == tuple(getattr(before, k) for k in ('st_dev', 'st_ino', 'st_size', 'st_mtime_ns', 'st_ctime_ns'))
                     for s in (after, named)), 'archive-changed')
    finally:
        os.close(fd)
    retained = {}
    crlf_projections = []
    with zipfile.ZipFile(io.BytesIO(raw)) as archive_zip:
        infos = archive_zip.infolist()
        need(0 < len(infos) <= MAX_ENTRIES and sum(i.file_size for i in infos) <= MAX_TOTAL,
             'archive-expanded-bound')
        normalized = [i.filename[:-1] if i.is_dir() else i.filename for i in infos]
        need(len(normalized) == len(set(normalized)), 'archive-path-or-duplicate')
        seen = set()
        for info in infos:
            name = info.filename[:-1] if info.is_dir() else info.filename
            need(valid_name(name) and name not in seen, 'archive-path-or-duplicate')
            seen.add(name)
            need(not HOME.search(name.encode()) and not any(d in name.encode() for d in destinations),
                 'archive-private-filename')
            mode = info.external_attr >> 16
            need(not stat.S_ISLNK(mode) and not info.flag_bits & 1, 'archive-link-or-encryption')
            if info.is_dir():
                need(info.create_system == 0 and info.external_attr == 0x10
                     and info.file_size == 0 and archive_zip.read(info) == b'',
                     'archive-directory-type-or-payload')
                need(any(p.startswith(name + '/') for p in expected), 'archive-unexpected-directory')
                continue
            # Git uses DOS attributes for ordinary files and Unix attributes
            # for executable files. Neither encoding admits special file types.
            need((info.create_system == 0 and info.external_attr == 0)
                 or (info.create_system == 3 and stat.S_ISREG(mode)), 'archive-special-file-type')
            need(name in expected and 0 <= info.file_size <= MAX_FILE, 'archive-membership-or-file-bound')
            data = archive_zip.read(info)
            need(not HOME.search(data) and not any(d in data for d in destinations), 'archive-private-content')
            canonical = data
            if name.endswith('.ps1'):
                need(b'\0' not in data, 'archive-powershell-binary-refused')
                data.decode('utf8')
                canonical = data.replace(b'\r\n', b'\n')
                need(b'\r' not in canonical and canonical.replace(b'\n', b'\r\n') == data,
                     'archive-powershell-line-endings')
                if canonical != data:
                    crlf_projections.append({'path': name, 'gitBlobOid': expected[name][1],
                                             'archiveSha256': hashlib.sha256(data).hexdigest()})
            need(hashlib.sha1(b'blob ' + str(len(canonical)).encode() + b'\0' + canonical).hexdigest() == expected[name][1],
                 'archive-source-bytes-differ')
            need(bool(mode & 0o111) == (expected[name][0] == '100755'), 'archive-source-mode-differs')
            retained[name] = hashlib.sha256(data).hexdigest()
    need(retained.keys() == expected.keys(), 'archive-source-file-missing')
    # Authenticate the entire serialization, including directory data, comments,
    # extra fields, compressed tails and bytes outside the ZIP entry inventory.
    # The captured commit fixes Git's archive timestamp and provenance comment.
    canonical_archive = git(root, 'archive', '--format=zip', commit)
    need(raw == canonical_archive, 'archive-noncanonical-bytes')
    need(git(root, 'rev-parse', 'HEAD').decode().strip() == commit, 'canonical-source-moved')
    inventory = json.dumps(sorted(retained.items()), separators=(',', ':')).encode()
    return {'schema': 1, 'kind': 'verified-public-source-archive', 'canonicalCommit': commit,
            'canonicalTree': tree, 'archiveSha256': hashlib.sha256(raw).hexdigest(),
            'retainedFileCount': len(retained), 'excludedPaths': sorted(excluded),
            'sourceOwnedCrlfProjections': sorted(crlf_projections, key=lambda row: row['path']),
            'retainedInventorySha256': hashlib.sha256(inventory).hexdigest(),
            'retainedGitBlobInventorySha256': hashlib.sha256(json.dumps(sorted(expected.items()), separators=(',', ':')).encode()).hexdigest(),
            'gitAncestryIncluded': False, 'knownPrivateBindingsAbsent': True,
            'rawCanonicalArchiveMatched': True,
            'compiledBuildVerified': False, 'projectPatternScanReplaced': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True)
    parser.add_argument('--archive', required=True)
    parser.add_argument('--receipt', required=True)
    args = parser.parse_args()
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', UserWarning)
            result = verify(Path(args.root), Path(args.archive))
        with open(args.receipt, 'x', encoding='utf8') as output:
            json.dump(result, output, indent=2)
            output.write('\n')
        print('Public source archive verified; canonical bytes retained, known private bindings absent.')
    except Refusal as error:
        parser.exit(1, 'source-archive: ' + str(error) + '\n')
    except (OSError, ValueError, UnicodeError, zipfile.BadZipFile, NotImplementedError, RuntimeError, UserWarning):
        parser.exit(1, 'source-archive: malformed-or-unreadable-input; values withheld\n')


if __name__ == '__main__':
    main()
