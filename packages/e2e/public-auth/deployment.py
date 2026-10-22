"""Read retained Fleet completion through its exact owning contracts. No host calls or writes."""
import hashlib
import types
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
from datetime import datetime, timezone

FORWARD_REPAIR_SCHEMA = 'wownerogue-forward-entropy-repair/v1'
FORWARD_REPAIR_PHASES = ('admitted', 'policy_intent', 'policy_applied', 'candidate_started', 'verified', 'reopen_intent', 'complete')


def require(ok):
    if not ok:
        raise ValueError('deployment_evidence_refused')


def private(path, exact_mode=None):
    path = Path(path)
    require(path.is_absolute() and path.resolve(strict=True) == path)
    parent = path.parent.stat()
    require(parent.st_uid == os.getuid() and stat.S_IMODE(parent.st_mode) == 0o700)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        before = os.fstat(fd)
        mode = stat.S_IMODE(before.st_mode)
        require(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid() and before.st_nlink == 1 and
                (mode == exact_mode if exact_mode is not None else mode in (0o400, 0o600)) and
                0 < before.st_size <= 2000000)
        raw = os.read(fd, 2000001)
        stable = lambda item: (item.st_dev, item.st_ino, item.st_size, item.st_mtime_ns, item.st_ctime_ns, item.st_mode, item.st_uid, item.st_gid, item.st_nlink)
        require(stable(before) == stable(os.fstat(fd)) and len(raw) == before.st_size)
        return raw
    finally:
        os.close(fd)


def forward_phase_records(complete_path, phases):
    """Read the fixed adjacent repair prefix from one held private directory."""
    complete_path = Path(complete_path)
    require(complete_path.is_absolute() and complete_path.name == 'complete.json')
    directory = complete_path.parent
    require(directory.resolve(strict=True) == directory)
    dir_fd = os.open(directory, os.O_RDONLY | os.O_NOFOLLOW | getattr(os, 'O_DIRECTORY', 0))
    try:
        before_dir = os.fstat(dir_fd)
        require(stat.S_ISDIR(before_dir.st_mode) and before_dir.st_uid == os.getuid() and
                stat.S_IMODE(before_dir.st_mode) == 0o700)

        def identity(value):
            return (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns, value.st_ctime_ns,
                    value.st_mode, value.st_uid, value.st_gid, value.st_nlink)

        records, opened = {}, {}
        for phase in phases:
            require(isinstance(phase, str) and re.fullmatch(r'[a-z_]+', phase))
            name = phase + '.json'
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=dir_fd)
            try:
                before = os.fstat(fd)
                require(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid() and before.st_nlink == 1 and
                        stat.S_IMODE(before.st_mode) == 0o600 and 0 < before.st_size <= 2000000)
                raw = bytearray()
                while len(raw) <= 2000000:
                    block = os.read(fd, min(65536, 2000001 - len(raw)))
                    if not block:
                        break
                    raw.extend(block)
                after = os.fstat(fd)
                require(identity(before) == identity(after) and len(raw) == before.st_size)
                records[phase] = bytes(raw)
                opened[name] = identity(after)
            finally:
                os.close(fd)

        require(set(records) == set(phases) and before_dir.st_ino == os.fstat(dir_fd).st_ino and
                identity(before_dir) == identity(os.fstat(dir_fd)))
        for name, expected in opened.items():
            current = os.stat(name, dir_fd=dir_fd, follow_symlinks=False)
            require(identity(current) == expected)
        require(identity(before_dir) == identity(os.fstat(dir_fd)))
        current_path = os.lstat(directory)
        require(directory.resolve(strict=True) == directory and identity(current_path) == identity(before_dir))
        return records
    finally:
        os.close(dir_fd)


def verify(owner, plan, complete, raw_complete, expected):
    # A source-validated, independently hashed actual complete effect supplies retained binding.
    # This archival observation is not authority to apply or reconstruct Fleet's phase prefix.
    binding = {'schema': owner.SCHEMA, 'plan_sha256': expected['planSha256'], 'fleet_commit': plan['fleet_commit']}
    phase_binding = {**binding, 'candidate': expected['candidate']}
    validated = owner.phase_payload('complete', complete['evidence'], phase_binding)
    require(complete == validated and raw_complete == owner.canonical(validated) and
            hashlib.sha256(raw_complete).hexdigest() == expected['completionSha256'])
    actual_binding = {key: complete['binding'][key] for key in ('schema', 'plan_sha256', 'fleet_commit')}
    owner.verify_plan(plan, expected['planSha256'], datetime.now(timezone.utc), actual_binding)
    require(complete['evidence']['installed_sha256'] == plan['observed']['candidate_tree_sha256'])
    require(plan['request']['host'] == 'deb' and plan['request']['reopen'] is True and
            plan['request']['candidate_commit'] == expected['candidate'] and
            plan['request']['release_id'] == 'git-' + expected['candidate'][:12] and
            plan['request']['artifact_sha256'] == expected['artifactSha256'])
    return {'deploymentVerified': True, 'planSha256': expected['planSha256'], 'completionSha256': expected['completionSha256']}


def verify_forward(owner, forward, plan, records, expected):
    # The current fixed repair schema has its own pure Fleet verifier. Never
    # reinterpret these phases as a normal update completion or historical v2.
    require(forward.SCHEMA == FORWARD_REPAIR_SCHEMA and
            plan.get('schema') == forward.SCHEMA and plan['sha256'] == expected['planSha256'] and
            owner.SCHEMA == 'wownerogue-free-auth-update-v3')
    require(expected['candidate'] == forward.CANDIDATE and expected['artifactSha256'] == forward.ARTIFACT and
            plan['fleet_commit'] != forward.OLD_SOURCE)
    request = plan['original']['request']
    require(request['candidate_commit'] == forward.CANDIDATE and
            request['release_id'] == 'git-' + forward.CANDIDATE[:12] and
            request['artifact_sha256'] == forward.ARTIFACT and request['reopen'] is True)
    complete_raw = records.get('complete')
    require(isinstance(complete_raw, bytes) and hashlib.sha256(complete_raw).hexdigest() == expected['completionSha256'])
    completion = forward.verify_completion(plan, expected['planSha256'], records)
    target = plan['observed']['target']
    require(completion['schema'] == forward.SCHEMA and completion['plan_sha256'] == expected['planSha256'] and
            completion['fleet_commit'] == plan['fleet_commit'] and completion['candidate'] == forward.CANDIDATE and
            completion['reopened'] is True and completion['installed_sha256'] == target['installed_sha256'] and
            completion['policy_files_sha256'] == target['corrected_files_sha256'] and
            completion['complete_sha256'] == expected['completionSha256'])
    return {'deploymentVerified': True, 'planSha256': expected['planSha256'],
            'completionSha256': expected['completionSha256']}


def main():
    data = json.loads(sys.stdin.read(65537))
    require(set(data) == {'fleetSource', 'deploymentPlan', 'completion', 'planSha256', 'completionSha256', 'candidate', 'artifactSha256'})
    require(all(isinstance(data[key], str) and re.fullmatch(r'[0-9a-f]{64}', data[key]) for key in ('planSha256', 'completionSha256', 'artifactSha256')))
    require(isinstance(data['candidate'], str) and re.fullmatch(r'[0-9a-f]{40}', data['candidate']))
    plan_raw = private(data['deploymentPlan'])
    plan = json.loads(plan_raw)
    require(re.fullmatch(r'[0-9a-f]{40}', plan.get('fleet_commit', '')))
    root = Path(data['fleetSource'])
    require(root.is_absolute() and root.resolve(strict=True) == root)
    # Import no source before its canonical checkout identity and surface are admitted.
    git_env = {'PATH': '/usr/bin:/bin', 'PYTHONDONTWRITEBYTECODE': '1'}
    if os.environ.get('SSH_AUTH_SOCK'):
        git_env['SSH_AUTH_SOCK'] = os.environ['SSH_AUTH_SOCK']
    def git(*args):
        result = subprocess.run(['/usr/bin/git', '-c', 'core.hooksPath=/dev/null', '-C', str(root), *args],
                                env=git_env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30, check=False)
        require(result.returncode == 0)
        return result.stdout.decode('ascii').strip()
    require(git('remote', 'get-url', 'such-gitea') == 'ssh://such-git@git.such.software:2222/such-gitea/such-fleet.git')
    require(git('rev-parse', 'HEAD') == plan['fleet_commit'] and not git('status', '--porcelain', '--untracked-files=all'))
    git('fetch', '--quiet', 'such-gitea', 'refs/heads/master:refs/remotes/such-gitea/master')
    protected_history = set(git('rev-list', '--first-parent', '--max-count=100000', 'refs/remotes/such-gitea/master').splitlines())
    require(plan['fleet_commit'] in protected_history)

    class Git:
        def run(self, args, check=True):
            result = subprocess.run(['/usr/bin/git', '-c', 'core.hooksPath=/dev/null', *args],
                                    env=git_env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60, check=False)
            require(not check or result.returncode == 0)
            return result
    exact_git = Git()
    def committed_module(name, relative):
        # Bootstrap from the exact protected Git blob, never execute unchecked live bytes.
        raw = exact_git.run(['-C', str(root), 'show', plan['fleet_commit'] + ':' + relative]).stdout
        value = types.ModuleType(name)
        value.__file__ = str(root / relative)
        sys.modules[name] = value
        exec(compile(raw, value.__file__, 'exec'), value.__dict__)
        return value
    filesystem = committed_module('wownerogue_atomic', 'scripts/lib/fleet_source_runtime.py')
    # Reuse the owning full byte/mode/ignored-output/index-mask proof before any other owner import.
    filesystem.repository_tree(exact_git, root, plan['fleet_commit'], os.getuid())
    common = committed_module('public_auth_owning_source', 'roles/wowngeon_candidate_validate/files/plan.py')
    require(common.source_commit() == plan['fleet_commit'])
    owner = committed_module('wownerogue_update_contracts', 'roles/wownerogue_free_auth_update/files/contracts.py')
    if plan.get('schema') == owner.SCHEMA:
        require(owner.SCHEMA == 'wownerogue-free-auth-update-v3')
        require(plan_raw == owner.canonical(plan))
        complete_raw = private(data['completion'])
        complete = json.loads(complete_raw)
        result = verify(owner, plan, complete, complete_raw, data)
    elif plan.get('schema') == FORWARD_REPAIR_SCHEMA:
        forward = committed_module('wownerogue_update_forward_repair_contracts',
            'roles/wownerogue_free_auth_update/files/forward-repair-contracts.py')
        require(forward.SCHEMA == FORWARD_REPAIR_SCHEMA and tuple(forward.PHASES) == FORWARD_REPAIR_PHASES and
                forward.OLD_SOURCE in protected_history)
        require(plan_raw == forward.canonical(plan))
        records = forward_phase_records(data['completion'], forward.PHASES)
        result = verify_forward(owner, forward, plan, records, data)
    else:
        require(False)
    filesystem.repository_tree(exact_git, root, plan['fleet_commit'], os.getuid())
    print(json.dumps(result, separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Never surface raw parser, Git, path, receipt, traceback or imported exception values.
        print('Public auth retained deployment evidence refused; private values withheld.', file=sys.stderr)
        sys.exit(1)
