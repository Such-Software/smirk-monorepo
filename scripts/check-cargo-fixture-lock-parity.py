#!/usr/bin/env python3
"""Read-only registry dependency parity for explicitly named Cargo fixture locks.

Run before fixture builds. Registry package name/version/source/checksum must
match a workspace entry. Multiple workspace versions are supported. Path and
Git dependencies are outside this registry check; this is not a lock generator
or source-provenance admission. Python3.11+ stdlib only, no Cargo/network calls.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys
import tomllib


class Refusal(Exception):
    def __init__(self, cause, role, package=None):
        super().__init__(cause)
        self.cause, self.role, self.package = cause, role, package


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Refusal('invalid_arguments', 'arguments')


def need(ok, cause, role, package=None):
    if not ok:
        raise Refusal(cause, role, package)


def read_lock(path, role):
    try:
        with path.open('rb') as stream:
            data = stream.read(8 * 1024 * 1024 + 1)
    except FileNotFoundError:
        raise Refusal('lockfile_missing', role) from None
    except OSError:
        raise Refusal('lockfile_unreadable', role) from None
    need(len(data) <= 8 * 1024 * 1024, 'lockfile_size_exceeded', role)
    try:
        parsed = tomllib.loads(data.decode('utf-8'))
    except (UnicodeError, tomllib.TOMLDecodeError):
        raise Refusal('lockfile_parse_failed', role) from None
    packages = parsed.get('package')
    need(isinstance(packages, list) and bool(packages), 'packages_missing', role)
    for entry in packages:
        need(isinstance(entry, dict), 'package_invalid', role)
        name = entry.get('name')
        need(isinstance(name, str) and re.fullmatch(r'[A-Za-z0-9_-]+', name), 'package_name_invalid', role)
        need(isinstance(entry.get('version'), str) and bool(entry['version']), 'package_version_missing', role, name)
        source = entry.get('source')
        need(source is None or isinstance(source, str) and bool(source), 'package_source_invalid', role, name)
        if source and source.startswith('registry+'):
            checksum = entry.get('checksum')
            need(isinstance(checksum, str) and re.fullmatch(r'[0-9a-f]{64}', checksum) is not None,
                 'registry_checksum_missing_or_invalid', role, name)
    return packages, hashlib.sha256(data).hexdigest()


def check(workspace, fixtures):
    reference, workspace_sha = read_lock(workspace, 'workspace')
    by_name = {}
    for entry in reference:
        by_name.setdefault(entry['name'], []).append(entry)
    reports = []
    for path in fixtures:
        packages, fixture_sha = read_lock(path, 'fixture')
        checked = 0
        for entry in packages:
            name, version, source = entry['name'], entry['version'], entry.get('source')
            candidates = by_name.get(name, [])
            registry = [p for p in candidates if p.get('source', '').startswith('registry+')]
            # Missing/changed fixture source cannot hide a registry dependency.
            if not source:
                if registry and not any(p['version'] == version and not p.get('source') for p in candidates):
                    raise Refusal('registry_source_missing', 'fixture', name)
                continue
            if not source.startswith('registry+'):
                if registry and not any(p['version'] == version and p.get('source') == source for p in candidates):
                    raise Refusal('registry_source_mismatch', 'fixture', name)
                continue
            checked += 1
            need(bool(candidates), 'registry_package_missing_from_workspace', 'fixture', name)
            versions = [p for p in candidates if p['version'] == version]
            need(bool(versions), 'registry_version_mismatch', 'fixture', name)
            need(any(p.get('source') for p in versions), 'registry_source_missing', 'workspace', name)
            same_source = [p for p in versions if p.get('source') == source]
            need(bool(same_source), 'registry_source_mismatch', 'fixture', name)
            need(any(p.get('checksum') == entry['checksum'] for p in same_source),
                 'registry_checksum_mismatch', 'fixture', name)
        reports.append({'path': str(path), 'sha256': fixture_sha, 'registry_packages_checked': checked})
    return {'ok': True, 'workspace': {'path': str(workspace), 'sha256': workspace_sha},
            'fixtures': reports, 'scope': 'Registry name/version/source/checksum membership only; no mutation or build.'}


def main(argv=None):
    parser = Parser(description=__doc__)
    parser.add_argument('--workspace-lock', required=True, type=Path)
    parser.add_argument('--fixture-lock', required=True, action='append', type=Path)
    args = parser.parse_args(argv)
    return check(args.workspace_lock, args.fixture_lock)


if __name__ == '__main__':
    try:
        result = main()
    except Refusal as error:
        result = {'ok': False, 'cause': error.cause, 'role': error.role}
        if error.package:
            result['package'] = error.package
    print(json.dumps(result, sort_keys=True))
    sys.exit(0 if result['ok'] else 1)
