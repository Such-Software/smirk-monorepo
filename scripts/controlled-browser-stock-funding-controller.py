#!/usr/bin/env python3
"""Closed Mac parent for one reviewed Alice assessment or funding operation in RAM."""
from __future__ import annotations

import contextlib
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import resource
import selectors
import signal
import shlex
import subprocess
import sys
import time

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
READER = ROOT / 'scripts/mac-alice-outbox-custody.py'
CONSUMER = ROOT / 'scripts/controlled-browser-stock-funding-owner.mjs'
NODE = Path('/Users/jw/.local/node-v24.19.0-darwin-arm64/bin/node')
PYTHON = Path('/Users/jw/src/such-fleet/.venv/bin/python')
GO = Path('/Users/jw/.local/sdk/go/bin/go')
PURPOSE = 'mac-alice-funding-readonly-assessment'
FUNDING_PURPOSE = 'mac-alice-funding-outbox-key'
BASE = Path('/Users/jw/Build/smirk-mac-alice-outbox-custody-20261109')
RUN_ID = re.compile('[0-9a-f]{32}')
# Source selection, never argv or environment activation.
SELECTION_PATH = ROOT / 'scripts/controlled-browser-stock-funding-selection.json'
HEX = re.compile('[0-9a-f]{64}')
CANCELED = False
PHASE_A = '''set -euo pipefail
set +x
source "$1/scripts/lib/reviewed-production-preflight.sh"
such_fleet_run_reviewed_smirk_test_wallet_custody_phase_a "$1" such-gitea master "$1/scripts/enroll-smirk-test-wallet-custody.py" "$2"
'''
GATE = '''import os,sys
fd=int(sys.argv[1])
value=os.read(fd,2)
os.close(fd)
if value != b'1': raise SystemExit(125)
os.execvpe(sys.argv[2],sys.argv[2:],os.environ)
'''


class Refusal(Exception):
    def __init__(self, cause):
        super().__init__('Mac assessment coordination refused.')
        self.cause = cause


def need(condition, cause):
    if not condition:
        raise Refusal(cause)


def check_canceled():
    need(not CANCELED, 'operator_canceled')


@contextlib.contextmanager
def cancellation():
    global CANCELED
    CANCELED = False
    old = {}
    def stop(_number, _frame):
        global CANCELED
        CANCELED = True
    try:
        for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            old[number] = signal.signal(number, stop)
        yield
    finally:
        for number, handler in old.items():
            signal.signal(number, handler)


def clean_environment(*, include_ssh=False, include_go=False):
    keep = ('HOME', 'LANG', 'LC_ALL', 'TERM', 'USER', 'LOGNAME', 'SSL_CERT_FILE')
    env = {k: os.environ[k] for k in keep if k in os.environ}
    env.update(PATH=str(NODE.parent) + ':' + str(PYTHON.parent)
               + ':/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin',
               PYTHONDONTWRITEBYTECODE='1', PYTHONNOUSERSITE='1')
    if include_go:
        env['PATH'] = str(GO.parent) + ':' + env['PATH']
    if include_ssh and 'SSH_AUTH_SOCK' in os.environ:
        env['SSH_AUTH_SOCK'] = os.environ['SSH_AUTH_SOCK']
    return env


# The reviewed runtime uses one fixed alias; neither caller PATH nor APP_TENANT_BW selects a CLI.
FIXED_CLI = NODE.with_name('bw')
READER_PUBLIC_CAUSES = frozenset(('source_closed', 'source_operation_not_selected', 'mac_owner_required',
    'review_changed', 'review_purpose_binding', 'source_clean', 'consumer_source', 'reader_source',
    'fleet_source', 'fleet_remote', 'fleet_owner', 'profile_module_already_loaded', 'profile_module_changed',
    'enrollment_changed', 'enrollment_binding', 'enrollment_alice', 'cli_binding', 'file_path',
    'file_custody', 'file_changed', 'private_path', 'private_path_changed', 'private_path_permissions',
    'private_acl_platform', 'private_acl_present_or_unknown', 'private_acl_unknown', 'review_expired',
    'review_shape', 'review_scope', 'review_digest', 'review_paths', 'review_cli', 'review_consumer',
    'review_id', 'prepared_owner_required', 'session_cli', 'session_locked', 'bounded_session_required',
    'reader_deadline', 'retirement_unproven', 'private_channel', 'frame_bound', 'frame_shape',
    'frame_short', 'channel_changed', 'source_changed', 'source_git', 'json_fields', 'json_number',
    'item_changed', 'item_identity', 'alice_fingerprint', 'alice_scope', 'alice_spec', 'mnemonic_bound',
    'mnemonic_shape', 'cli_readonly', 'cli_version'))


def known_reader_failure(reader, error, owner=None):
    if type(error) is reader.Refusal and type(error.cause) is str:
        fleet = frozenset('fleet_' + phase.replace('-', '_') + '_' + cause.replace('-', '_')
            for phase, causes in reader.FLEET_PUBLIC_FAILURES.items() for cause in causes)
        suffixes = ('', '_cleanup_failed')
        errnos = ('', *('_errno_' + str(value) for value in reader.PUBLIC_NATIVE_ERRNOS))
        allowed = READER_PUBLIC_CAUSES | frozenset(base + suffix + errno
            for base in fleet for suffix in suffixes for errno in errnos) | frozenset('native_errno_' + str(value) for value in reader.PUBLIC_NATIVE_ERRNOS)
        if error.cause in allowed:
            return 'reader_' + error.cause
    if owner is not None:
        cause = reader.public_owner_failure(owner, error)
        if cause is not None:
            return 'reader_' + cause
    if type(error) in (OSError, FileNotFoundError, PermissionError, NotADirectoryError):
        number = OSError.errno.__get__(error)
        if type(number) is int and number in reader.PUBLIC_NATIVE_ERRNOS:
            return 'reader_native_errno_' + str(number)
    return None


def prepare_reader(reader, choice):
    # This process owns only public environment selectors; keep inherited BW_SESSION untouched.
    os.environ['PATH'] = clean_environment()['PATH']
    os.environ['APP_TENANT_BW'] = str(FIXED_CLI)
    try:
        owner, row, record = reader.prepare(choice['reviewId'])
    except BaseException as error:
        cause = known_reader_failure(reader, error)
        if cause is not None:
            raise Refusal(cause) from None
        raise
    need(type(record.get('cli')) is dict and record['cli'].get('selection') == str(FIXED_CLI), 'cli_selection_changed')
    return owner, row, record


def selected(run_id=None):
    try:
        fd = os.open(SELECTION_PATH, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            raw = os.read(fd, 4097)
            need(len(raw) <= 4096 and not os.read(fd, 1), 'source_selection_bound')
        finally: os.close(fd)
        value = json.loads(raw)
    except (OSError, ValueError, UnicodeError): raise Refusal('source_selection_invalid') from None
    need(type(value) is dict and set(value) == {'schema', 'operations'}
         and type(value['schema']) is int and value['schema'] == 1
         and type(value['operations']) is list and 0 < len(value['operations']) <= 4, 'source_closed')
    ids = set()
    for row in value['operations']:
        need(type(row) is dict and set(row) == {'schema', 'purpose', 'reviewId', 'readerReviewSha256',
             'assessmentReviewSha256', 'nodeSha256', 'pythonSha256'} and type(row['schema']) is int
             and row['schema'] == 1 and row['purpose'] in (PURPOSE, FUNDING_PURPOSE)
             and type(row['reviewId']) is str and RUN_ID.fullmatch(row['reviewId'])
             and row['reviewId'] not in ids and all(type(row[k]) is str and HEX.fullmatch(row[k])
             for k in ('readerReviewSha256', 'assessmentReviewSha256', 'nodeSha256', 'pythonSha256')), 'source_closed')
        ids.add(row['reviewId'])
    need(type(run_id) is str and run_id in ids, 'source_operation_not_selected')
    return dict(next(row for row in value['operations'] if row['reviewId'] == run_id))


def operation_review(choice):
    return BASE / 'reviews' / choice['reviewId'] / 'owner.json'


def funding(choice):
    return choice['purpose'] == FUNDING_PURPOSE


def load_reader():
    spec = importlib.util.spec_from_file_location('fixed_mac_assessment_reader', READER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class GroupObservation:
    """A vanished or uncertain group never regains signal authority."""
    def __init__(self, probe):
        self.probe, self.absent, self.uncertain, self.reappeared = probe, False, False, False
    def observe(self):
        try:
            present = self.probe()
            if type(present) is not bool:
                raise ValueError()
        except BaseException:
            self.uncertain = True
            return {'known': False, 'present': True, 'maySignal': False}
        if not present:
            self.absent = True
        elif self.absent:
            self.reappeared = True
        known = not self.uncertain and not self.reappeared
        return {'known': known, 'present': present,
                'maySignal': present and known and not self.absent}


class Child:
    """Reuse the recovery owner's bounded direct process-group lifecycle."""
    def __init__(self, argv, env, *, terminal=False, input_pipe=False, gated=False):
        gate_read = gate_write = None
        try:
            if gated:
                gate_read, gate_write = os.pipe()
                argv = [str(PYTHON), '-I', '-B', '-c', GATE, str(gate_read), *argv]
            self.process = subprocess.Popen(argv, env=env, stdin=subprocess.PIPE if input_pipe
                else (None if terminal else subprocess.DEVNULL), stdout=subprocess.PIPE,
                stderr=None if terminal else subprocess.PIPE, start_new_session=True,
                pass_fds=() if gate_read is None else (gate_read,))
        except BaseException:
            if gate_write is not None: os.close(gate_write)
            raise
        finally:
            if gate_read is not None: os.close(gate_read)
        self.gate_write = gate_write
        def probe():
            try: os.killpg(self.process.pid, 0)
            except ProcessLookupError: return False
            return True
        self.group = GroupObservation(probe)
        self.group.observe()
        self.selector = None
        self.buffers = {'out': bytearray(), 'err': bytearray()}
        self.total = 0
        try:
            self.selector = selectors.DefaultSelector()
            for stream, label in ((self.process.stdout, 'out'), (self.process.stderr, 'err')):
                if stream:
                    os.set_blocking(stream.fileno(), False)
                    self.selector.register(stream, selectors.EVENT_READ, label)
        except BaseException:
            terminal = self.retire()
            raise Refusal('child_setup_refused' if terminal['groupRetired']
                          else 'child_setup_retirement_unknown') from None
    def release(self):
        need(self.gate_write is not None, 'child_gate')
        try: need(os.write(self.gate_write, b'1') == 1, 'child_gate')
        finally:
            os.close(self.gate_write)
            self.gate_write = None
    def poll(self, wait=0.05):
        if self.selector is None:
            time.sleep(min(wait, 0.05))
            return
        for key, _ in self.selector.select(wait):
            raw = os.read(key.fd, 8192)
            if not raw:
                self.selector.unregister(key.fileobj)
                continue
            self.total += len(raw)
            need(self.total <= 65536, 'child_output_bound')
            self.buffers[key.data].extend(raw)
    def drained(self):
        return self.process.poll() is not None and (self.selector is None or not self.selector.get_map())
    def group_gone(self):
        self.process.poll()
        row = self.group.observe()
        return row['known'] and not row['present']
    def signal_owned(self, number):
        self.process.poll()
        row = self.group.observe()
        if not row['maySignal']: return False
        try: os.killpg(self.process.pid, number)
        except ProcessLookupError: self.group.absent = True
        except OSError:
            self.group.uncertain = True
            return False
        return True
    def wait(self, seconds):
        end = time.monotonic() + seconds
        while not self.drained():
            check_canceled()
            need(time.monotonic() < end, 'child_deadline')
            self.poll()
        need(self.group_gone(), 'child_group_retained')
        return self.process.returncode
    def retire(self):
        if self.gate_write is not None:
            os.close(self.gate_write)
            self.gate_write = None
        forced = self.process.poll() is None or not self.group_gone()
        if forced: self.signal_owned(signal.SIGTERM)
        end = time.monotonic() + 40
        while (self.process.poll() is None or not self.group_gone()) and time.monotonic() < end:
            if self.group.uncertain or self.group.reappeared: break
            try: self.poll()
            except BaseException: break
        if self.process.poll() is None or not self.group_gone():
            self.signal_owned(signal.SIGKILL)
            try: self.process.wait(timeout=5)
            except subprocess.TimeoutExpired: pass
        gone = self.process.poll() is not None and self.group_gone()
        for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
            if stream:
                try: stream.close()
                except OSError: gone = False
        if self.selector is not None: self.selector.close()
        for raw in self.buffers.values(): raw[:] = b'\0' * len(raw)
        return {'exit': self.process.returncode, 'groupKnown': not self.group.uncertain
                and not self.group.reappeared, 'groupRetired': gone, 'forced': forced}


def public_line(child, deadline):
    while b'\n' not in child.buffers['out']:
        check_canceled()
        need(time.monotonic() < deadline, 'public_frame_deadline')
        child.poll()
        need(len(child.buffers['out']) <= 4096, 'public_frame_bound')
        need(not child.drained() or b'\n' in child.buffers['out'], 'public_frame_eof')
    line, _, rest = child.buffers['out'].partition(b'\n')
    child.buffers['out'][:] = rest
    need(0 < len(line) <= 4096, 'public_frame_bound')
    return decode_public_frame(line)


def decode_public_frame(line):
    try:
        def pairs(rows):
            result = {}
            for key, value in rows:
                need(key not in result and key != '__proto__', 'public_frame_fields')
                result[key] = value
            return result
        value = json.loads(line, object_pairs_hook=pairs,
            parse_constant=lambda _: (_ for _ in ()).throw(Refusal('public_frame_number')))
    except (ValueError, UnicodeError): raise Refusal('public_frame_invalid') from None
    need(type(value) is dict, 'public_frame_shape')
    return value


def ready_matches(value, source, review_sha, purpose=PURPOSE):
    need(value == {'schema': 1, 'kind': 'controlled-stock-funding-owner-ready',
        'mode': 'funding' if purpose == FUNDING_PURPOSE else 'readonly-assessment', 'purpose': purpose, 'sourceCommit': source,
        'reviewSha256': review_sha, 'privateFrame': 'be32-utf8-mnemonic-v1',
        'financialAuthority': False} and type(value.get('schema')) is int and value.get('financialAuthority') is False, 'owner_ready_binding')


def result_matches(value, source, review_sha, result_path, purpose=PURPOSE, operation_ids=None):
    financial = purpose == FUNDING_PURPOSE
    authority = 'financialAuthority' if financial else 'fundingAuthority'
    fields = {'schema', 'kind', 'mode', 'purpose', 'sourceCommit', 'reviewSha256', 'ok', 'cause',
              'resultPath', 'resultSha256', authority, 'privateInputDropped', 'privateProcessExitRequired'}
    if financial: fields |= {'reports', 'settlementVerified'}
    need(set(value) == fields and type(value['schema']) is int and value['schema'] == 1
         and value['kind'] == 'controlled-stock-funding-owner-result'
         and value['mode'] == ('funding' if financial else 'readonly-assessment') and value['purpose'] == purpose
         and value['sourceCommit'] == source and value['reviewSha256'] == review_sha
         and type(value['ok']) is bool and value[authority] is False
         and value['privateInputDropped'] is True and value['privateProcessExitRequired'] is True,
         'owner_result_binding')
    if financial:
        need(value['settlementVerified'] is False and type(value['reports']) is list
             and len(value['reports']) <= 2, 'owner_report_binding')
        ids = set()
        for report in value['reports']:
            need(type(report) is dict and set(report) == {'operationId', 'status', 'txid'}
                 and type(report['operationId']) is str and re.fullmatch('[A-Za-z0-9._:-]{1,128}', report['operationId'])
                 and report['operationId'] not in ids
                 and report['status'] in ('submitted_unconfirmed', 'refused_or_unknown')
                 and (report['txid'] is None or type(report['txid']) is str and HEX.fullmatch(report['txid']))
                 and (report['status'] != 'submitted_unconfirmed' or report['txid'] is not None), 'owner_report_binding')
            ids.add(report['operationId'])
        need(type(operation_ids) is list and 0 < len(operation_ids) <= 2
             and [row['operationId'] for row in value['reports']] == operation_ids[:len(value['reports'])],
             'owner_report_order')
    if value['ok']:
        if financial:
            need(len(value['reports']) == len(operation_ids)
                 and all(row['status'] == 'submitted_unconfirmed' for row in value['reports']),
                 'funding_outcome_unconfirmed_or_unknown')
        need(value['cause'] == 'none' and value['resultPath'] == str(result_path)
             and type(value['resultSha256']) is str and HEX.fullmatch(value['resultSha256']), 'owner_result_binding')
    else:
        prefix = '(?:assessment|funding)' if financial else 'assessment'
        need(type(value['cause']) is str and re.fullmatch(prefix + '_[a-z0-9_]{1,80}', value['cause'])
             and value['resultPath'] is None and value['resultSha256'] is None, 'owner_result_binding')


def await_owner_ready(consumer, choice, record, assessment, operation_ids):
    """Admit only a bound READY or a terminal, typed pre-private-input refusal."""
    source, review_sha, purpose = record['sourceCommit40'], choice['assessmentReviewSha256'], choice['purpose']
    deadline = time.monotonic() + (20 * 60 if funding(choice) else 60)
    while b'\n' not in consumer.buffers['out'] and not consumer.drained():
        check_canceled()
        need(time.monotonic() < deadline, 'public_frame_deadline')
        consumer.poll()
        need(len(consumer.buffers['out']) <= 4096 and len(consumer.buffers['err']) <= 4096,
             'public_frame_bound')
    if consumer.buffers['out']:
        value = public_line(consumer, deadline)
        if value.get('kind') == 'controlled-stock-funding-owner-ready':
            need(not consumer.buffers['out'] and not consumer.buffers['err'], 'owner_ready_output')
            ready_matches(value, source, review_sha, purpose)
            return None
        result_matches(value, source, review_sha,
            Path(assessment['out']) / ('result.json' if funding(choice) else 'assessment.json'),
            purpose, operation_ids)
        need(value['ok'] is False and (not funding(choice) or value['reports'] == []),
             'owner_preflight_result')
        cause, channel = value['cause'], 'stdout-result'
        need(consumer.wait(30) == 1, 'owner_preflight_exit')
        need(not consumer.buffers['out'] and not consumer.buffers['err'], 'owner_preflight_output')
    else:
        # CLI errors have no self-asserted identity: the actual launched child and
        # the parent's captured source/review supply that binding before receipt.
        need(consumer.wait(30) == 1, 'owner_preflight_exit')
        raw = bytes(consumer.buffers['err'])
        need(0 < len(raw) <= 4096 and raw.endswith(b'\n') and raw.count(b'\n') == 1,
             'owner_preflight_stderr')
        value = decode_public_frame(raw[:-1])
        authority = 'financialAuthority' if funding(choice) else 'fundingAuthority'
        prefix = 'funding' if funding(choice) else 'assessment'
        need(set(value) == {'ok', 'cause', authority} and value['ok'] is False
             and value[authority] is False and type(value['cause']) is str
             and re.fullmatch(prefix + '_[a-z0-9_]{1,80}', value['cause']), 'owner_preflight_stderr')
        cause, channel = value['cause'], 'stderr-cli'
        consumer.buffers['err'].clear()
    return {'cause': cause, 'channel': channel}


def public_operations(reader, review):
    path = Path(review['publicReviewPath'])
    need(path.is_absolute() and BASE.parent in path.parents and '..' not in path.parts, 'public_review_path')
    raw = reader.read_owned(path, 65536, private=True)
    need(hashlib.sha256(raw).hexdigest() == review['publicReviewSha256'], 'public_review_changed')
    value = reader.decode(raw)
    need(json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode() == raw
         and type(value) is dict and type(value.get('policy')) is dict, 'public_review_shape')
    rows = value['policy'].get('operations')
    need(type(rows) is list and 0 < len(rows) <= 2, 'public_operation_scope')
    ids = []
    for row in rows:
        need(type(row) is dict and type(row.get('review')) is dict, 'public_operation_scope')
        identity = row['review'].get('operationId')
        need(type(identity) is str and re.fullmatch('[A-Za-z0-9._:-]{1,128}', identity), 'public_operation_identity')
        ids.append(identity)
    need(len(set(ids)) == len(ids), 'public_operation_duplicate')
    return ids


def artifact_matches(reader, raw, result, source, review_sha, review):
    value = reader.decode(raw)
    need(value == {'schema': 1, 'kind': 'controlled-stock-funding-result', 'sourceCommit': source,
         'reviewSha256': review_sha, 'publicReviewSha256': review['publicReviewSha256'],
         'inputAssessmentSha256': review['inputAssessmentSha256'], 'ok': result['ok'],
         'cause': result['cause'], 'reports': result['reports'], 'settlementVerified': False,
         'financialAuthority': False} and type(value.get('schema')) is int and value.get('ok') is result['ok']
         and value.get('financialAuthority') is False and value.get('settlementVerified') is False, 'funding_artifact_binding')


def progress_matches(value, source, review_sha, review):
    need(value == {'schema': 1, 'kind': 'controlled-stock-funding-owner-progress', 'mode': 'funding',
         'purpose': FUNDING_PURPOSE, 'sourceCommit': source, 'reviewSha256': review_sha,
         'stage': 'remote-password-required', 'remoteReviewSha256': review['remoteReviewSha256'],
         'privateInputDropped': True, 'financialAuthority': False}
         and type(value.get('schema')) is int and value.get('privateInputDropped') is True
         and value.get('financialAuthority') is False, 'owner_progress_binding')


def remote_unlock_command(review):
    # Only fixed public source/review paths admitted by the local reviewed operation.
    source, path, digest = (review[k] for k in ('remoteSourceDirectory', 'remoteReviewPath', 'remoteReviewSha256'))
    need(type(source) is str and re.fullmatch('/home/jw/src/[A-Za-z0-9._-]+', source)
         and type(path) is str and re.fullmatch('/home/jw/Build/[A-Za-z0-9._/-]+', path)
         and '..' not in Path(path).parts and type(digest) is str and HEX.fullmatch(digest), 'remote_review_binding')
    command = ['env', '-u', 'BW_SESSION', 'PYTHONDONTWRITEBYTECODE=1',
        '/home/jw/src/such-fleet/.venv/bin/python', '-I', '-B',
        source + '/scripts/controlled-browser-stock-funding-remote-controller.py',
        '--unlock-local', '--review', path, '--expect-review', digest]
    return shlex.join(['/usr/bin/ssh', '-F', '/dev/null', '-tt', '-p', '22',
        '-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oIdentitiesOnly=yes',
        '-i', '/Users/jw/.ssh/suchssh', '-oUserKnownHostsFile=/Users/jw/.ssh/known_hosts',
        '-oGlobalKnownHostsFile=/dev/null', '-oProxyCommand=none', '-oProxyJump=none',
        '-oPermitLocalCommand=no', '-oForwardAgent=no', '-oForwardX11=no',
        'jw@10.42.3.10', shlex.join(command)])


def await_owner_result(consumer, choice, record, review):
    deadline = time.monotonic() + review['maxRunMs'] / 1000 + 120
    if not funding(choice):
        return public_line(consumer, deadline)
    first = public_line(consumer, time.monotonic() + 120)
    # A local refusal can precede remote readiness. Preserve its typed result/cause.
    if first.get('kind') == 'controlled-stock-funding-owner-result':
        return first
    progress_matches(first, record['sourceCommit40'], choice['assessmentReviewSha256'], review)
    print('Funding owner is waiting. In a second terminal, run:', flush=True)
    print(remote_unlock_command(review), flush=True)
    return public_line(consumer, time.monotonic() + 40 * 60 + review['maxRunMs'] / 1000 + 120)


def write_record(path, value):
    raw = (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    try:
        need(os.write(fd, raw) == len(raw), 'public_record_write')
        os.fsync(fd)
    finally: os.close(fd)
    parent = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try: os.fsync(parent)
    finally: os.close(parent)


def selection_binding(reader, choice, record):
    raw = reader.read_owned(SELECTION_PATH, 4096)
    need(selected(choice['reviewId']) == choice and reader.git(ROOT, 'show',
         record['sourceCommit40'] + ':scripts/controlled-browser-stock-funding-selection.json')
         == raw, 'source_selection_changed')


def source_preflight(reader, choice):
    need(not os.environ.get('BW_SESSION'), 'outside_session_required')
    need(sys.platform == 'darwin' and Path.home() == Path('/Users/jw'), 'mac_owner_required')
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    owner, row, record = prepare_reader(reader, choice)  # Source, tools and enrollment metadata only.
    selection_binding(reader, choice, record)
    need(row['purpose'] == choice['purpose'] and record['purpose'] == choice['purpose']
         and record['reviewSha256'] == choice['readerReviewSha256'], 'reader_purpose_binding')
    raw = reader.read_owned(operation_review(choice), private=True)
    need(hashlib.sha256(raw).hexdigest() == choice['assessmentReviewSha256'], 'assessment_review_changed')
    assessment = reader.decode(raw)
    need(type(assessment) is dict and assessment.get('purpose') == choice['purpose']
         and type(assessment.get('out')) is str and Path(assessment['out']).is_absolute()
         and Path(assessment['out']) == operation_review(choice).parent / ('funding' if funding(choice) else 'assessment')
         and type(assessment.get('maxRunMs')) is int
         and 1000 <= assessment['maxRunMs'] <= 300000, 'assessment_review_binding')
    if funding(choice):
        remote_unlock_command(assessment)  # Cheap public path refusal before Vault.
        public_operations(reader, assessment)
    for path, field in ((NODE, 'nodeSha256'), (PYTHON.resolve(strict=True), 'pythonSha256')):
        need(hashlib.sha256(reader.read_owned(path, 128 * 1024 * 1024)).hexdigest() == choice[field], 'runtime_image')
    try:
        version = owner.bounded_cli(Path(record['cli']['path']), ['--version'], clean_environment())
    except BaseException as error:
        cause = known_reader_failure(reader, error, owner)
        if cause is not None:
            raise Refusal(cause) from None
        raise
    need(version.decode('ascii').strip() == row['cliVersion'], 'cli_version_preflight')
    return row, record, assessment


def phase_a_command(reader):
    return ['/bin/bash', '-c', PHASE_A, 'smirk-custody-phase-a',
            str(reader.FLEET), reader.FLEET_COMMIT]


def preflight_failure(argv, stderr, availability_path):
    # These fixed lines come from the pinned Fleet availability wrapper. Never echo its output.
    if availability_path is not None and argv == [str(availability_path), '--check-available', '--existing-account-only']:
        first = bytes(stderr).split(b'\n', 1)[0]
        known = {
            b'Refusing: another Vaultwarden operator batch is already active on this workstation.': 'preflight_operator_busy',
            b'This operation requires an existing enrolled Vaultwarden account; the protected profile is absent and no login was attempted.': 'preflight_profile_absent',
            b'The existing Vaultwarden account points at an unexpected server; no login or unlock was attempted.': 'preflight_account_server',
            b'The existing Vaultwarden account identity is missing or malformed; no login or unlock was attempted.': 'preflight_account_identity',
        }
        return known.get(first, 'preflight_exit')
    return 'preflight_exit'


def preflight_child(argv, env, seconds, *, availability_path=None):
    child, caught = Child(argv, env), None
    try:
        if child.wait(seconds) != 0:
            raise Refusal(preflight_failure(argv, child.buffers['err'], availability_path))
    except BaseException as error: caught = error
    terminal = child.retire()
    need(caught is None and terminal['groupRetired'] and not terminal['forced'],
         caught.cause if type(caught) is Refusal else 'preflight_retirement')


def process_identity(pid, *, include_image=True):
    need(type(pid) is int and pid > 1, 'process_identity')
    fields = 'pid=,uid=,lstart=,comm=' if include_image else 'pid=,uid=,lstart='
    result = subprocess.run(['/bin/ps', '-p', str(pid), '-o', fields],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        env=clean_environment(), timeout=5)
    need(result.returncode == 0 and 0 < len(result.stdout) <= 4096
         and not result.stderr, 'process_identity')
    text = result.stdout.decode('utf-8').strip()
    parts = text.split(None, 2)
    need(len(parts) == 3 and parts[0] == str(pid) and parts[1] == str(os.getuid()), 'process_identity')
    return text


def revalidate_delivery(reader, choice, row, record):
    selection_binding(reader, choice, record)
    need(reader.git(ROOT, 'rev-parse', 'HEAD').decode().strip() == record['sourceCommit40']
         and not reader.git(ROOT, 'status', '--porcelain', '--untracked-files=all')
         and hashlib.sha256(reader.read_owned(reader.review_path(choice['reviewId']), private=True)).hexdigest()
         == choice['readerReviewSha256']
         and hashlib.sha256(reader.read_owned(operation_review(choice), private=True)).hexdigest()
         == choice['assessmentReviewSha256'], 'delivery_source_changed')
    for path, digest, maximum in ((NODE, choice['nodeSha256'], 128 * 1024 * 1024),
            (CONSUMER, row['consumerSha256'], 512 * 1024),
            (Path(__file__).resolve(), row['controllerSha256'], 512 * 1024),
            (READER, record['readerSha256'], 128 * 1024)):
        need(hashlib.sha256(reader.read_owned(path, maximum)).hexdigest() == digest, 'delivery_source_changed')


def read_frame(reader, row, record, consumer, env):
    """Keep the only mnemonic frame private until the real wrapper has retired."""
    run = Path(row['runDirectory'])
    fifo = run / 'alice-mnemonic.fifo'
    reader.private_path(run)
    os.mkfifo(fifo, 0o600)
    reader.private_path(fifo)
    read_fd = os.open(fifo, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    # This keepalive prevents premature EOF; the private child opens its own descriptor.
    keepalive = os.open(fifo, os.O_WRONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    wrapper, frame, terminal = None, bytearray(), None
    try:
        argv = [str(reader.FLEET / 'scripts/vaultwarden-ops-session.sh'), '--existing-account-only',
            '--minutes', '5', '--', str(PYTHON), '-I', '-B', str(Path(__file__).resolve()), '--private-reader', '--run-id', row['reviewId']]
        wrapper = Child(argv, env, terminal=True, gated=True)
        grant = {'schema': 1, 'purpose': row['purpose'], 'parentPid': os.getpid(),
                 'wrapperPid': wrapper.process.pid, 'sourceCommit': record['sourceCommit40'],
                 'reviewSha256': record['reviewSha256'], 'parentIdentity': process_identity(os.getpid()),
                 'wrapperIdentity': process_identity(wrapper.process.pid, include_image=False)}
        write_record(run / 'reader-launch.json', grant)
        wrapper.release()
        # The pinned wrapper grants 30 minutes for hidden unlock, then five for the read.
        deadline = time.monotonic() + 30 * 60 + 300 + 120
        while not wrapper.drained():
            check_canceled()
            need(time.monotonic() < deadline, 'reader_wrapper_deadline')
            consumer.poll()
            need(consumer.process.poll() is None and not consumer.buffers['out']
                 and not consumer.buffers['err'], 'owner_not_waiting')
            wrapper.poll()
            try: raw = os.read(read_fd, 1029)
            except BlockingIOError: raw = b''
            frame.extend(raw)
            need(len(frame) <= 1028, 'private_frame_bound')
        os.close(keepalive)
        keepalive = None
        while True:
            try: raw = os.read(read_fd, 1029)
            except BlockingIOError: raise Refusal('private_writer_retained') from None
            if not raw: break
            frame.extend(raw)
            need(len(frame) <= 1028, 'private_frame_bound')
        need(not wrapper.buffers['out'], 'reader_stdout_refused')
        terminal = wrapper.retire()
        wrapper = None
        reader.require_retired_delivery(frame, wrapper_exit=terminal['exit'],
            group_known=terminal['groupKnown'], group_present=not terminal['groupRetired'],
            forced=terminal['forced'], canceled=CANCELED)
        return frame, terminal
    except BaseException:
        reader.wipe(frame)
        raise
    finally:
        if wrapper is not None: terminal = wrapper.retire()
        os.close(read_fd)
        if keepalive is not None: os.close(keepalive)
        if terminal is not None:
            write_record(run / 'reader-retirement.json', {'schema': 1, 'purpose': row['purpose'],
                'wrapper': terminal, 'cliRetirementProvenByReader': terminal['exit'] == 0
                    and terminal['groupRetired'] and not terminal['forced']})
        # Keep launch evidence and FIFO on uncertain retirement; never silently reconcile it.
        if terminal and terminal['groupRetired'] and not terminal['forced']:
            fifo.unlink()


def deliver(consumer, frame):
    need(consumer.process.poll() is None and not consumer.buffers['out']
         and not consumer.buffers['err'], 'owner_not_waiting')
    stream = consumer.process.stdin
    need(stream is not None, 'owner_private_input')
    os.set_blocking(stream.fileno(), False)
    end, offset = time.monotonic() + 10, 0
    while offset < len(frame):
        check_canceled()
        need(time.monotonic() < end, 'private_delivery_deadline')
        consumer.poll()
        need(consumer.process.poll() is None and not consumer.buffers['out']
             and not consumer.buffers['err'], 'owner_not_waiting')
        try: offset += os.write(stream.fileno(), memoryview(frame)[offset:])
        except BlockingIOError: continue
    stream.close()


def private_reader(reader, choice):
    # The admitted wrapper must have forwarded the same fixed alias before re-minting.
    need(os.environ.get('APP_TENANT_BW') == str(FIXED_CLI), 'reader_wrapper_cli_selection')
    # Re-mint only this process-local cheap source/tool binding; no gate or build inside Vault.
    owner, row, record = prepare_reader(reader, choice)
    selection_binding(reader, choice, record)
    need(row['purpose'] == choice['purpose'] and record['purpose'] == choice['purpose']
         and record['reviewSha256'] == choice['readerReviewSha256'], 'reader_purpose_binding')
    grant = reader.decode(reader.read_owned(Path(row['runDirectory']) / 'reader-launch.json', private=True))
    need(type(grant) is dict and set(grant) == {'schema', 'purpose', 'parentPid', 'wrapperPid',
         'sourceCommit', 'reviewSha256', 'parentIdentity', 'wrapperIdentity'} and type(grant['schema']) is int and grant['schema'] == 1
         and grant['purpose'] == choice['purpose'] and grant['sourceCommit'] == record['sourceCommit40']
         and grant['reviewSha256'] == record['reviewSha256'] and type(grant['parentPid']) is int
         and type(grant['wrapperPid']) is int and grant['parentPid'] > 1
         and grant['wrapperPid'] > 1 and os.getpgid(0) == grant['wrapperPid']
         and os.getpgid(grant['wrapperPid']) == grant['wrapperPid']
         and process_identity(grant['parentPid']) == grant['parentIdentity']
         and process_identity(grant['wrapperPid'], include_image=False) == grant['wrapperIdentity'], 'reader_parent_binding')
    # This is cooperative same-owner process custody, not an anti-hostile-user claim.
    os.kill(grant['parentPid'], 0)
    fd = os.open(Path(row['runDirectory']) / 'alice-mnemonic.fifo',
                 os.O_WRONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    try:
        try: reader.read_in_session(owner, row, record, fd)
        except BaseException as error:
            cause = known_reader_failure(reader, error, owner)
            if cause is not None:
                raise Refusal(cause) from None
            raise
    finally: os.close(fd)


def execute(reader, choice):
    row, record, assessment = source_preflight(reader, choice)
    need(sys.stdin.isatty() and sys.stderr.isatty(), 'operator_terminal_required')
    env = clean_environment()
    env['APP_TENANT_BW'] = record['cli']['selection']
    availability_path = reader.FLEET / 'scripts/vaultwarden-ops-session.sh'
    preflight_child([str(availability_path), '--check-available', '--existing-account-only'],
        env, 30, availability_path=availability_path)
    gate_env = clean_environment(include_ssh=True, include_go=True)
    preflight_child([str(reader.FLEET / 'scripts/verify-protected-green-ssh.sh'), '--target',
        'such-gitea/smirk-monorepo', '--commit', record['sourceCommit40'], '--source-repo', str(ROOT)], gate_env, 120)
    gate_env['APP_TENANT_BW'] = record['cli']['selection']
    preflight_child(phase_a_command(reader), gate_env, 600)
    need(reader.git(reader.FLEET, 'rev-parse', 'HEAD').decode().strip() == reader.FLEET_COMMIT
         and not reader.git(reader.FLEET, 'status', '--porcelain', '--untracked-files=all'), 'fleet_changed_after_phase_a')
    for relative, digest in reader.FLEET_FILES.items():
        need(hashlib.sha256(reader.read_owned(reader.FLEET / relative, 256 * 1024)).hexdigest()
             == digest, 'fleet_changed_after_phase_a')
    run = Path(row['runDirectory'])
    reader.read_owned(reader.review_path(choice['reviewId']), private=True)
    need(run.parent == reader.BASE / 'runs' and run.parent.resolve(strict=True) == run.parent, 'run_parent')
    reader.private_path(run.parent)
    os.mkdir(run, 0o700)  # Create-only. Never reuse an interrupted custody run implicitly.
    reader.private_path(run)
    consumer, terminal, frame, result = None, None, bytearray(), None
    try:
        consumer = Child([str(NODE), str(CONSUMER), '--fund' if funding(choice) else '--assess', '--review', str(operation_review(choice)),
            '--expect-review', choice['assessmentReviewSha256']],
            clean_environment(include_ssh=funding(choice)), input_pipe=True)
        failure = await_owner_ready(consumer, choice, record, assessment,
            public_operations(reader, assessment) if funding(choice) else None)
        if failure is not None:
            revalidate_delivery(reader, choice, row, record)
            terminal = consumer.retire()
            consumer = None
            need(terminal['exit'] == 1 and terminal['groupKnown'] and terminal['groupRetired']
                 and not terminal['forced'], 'owner_preflight_retirement')
            write_record(run / 'owner-preflight-refusal.json', {'schema': 1,
                'kind': 'controlled-stock-funding-owner-preflight-refusal',
                'purpose': choice['purpose'], 'sourceCommit': record['sourceCommit40'],
                'reviewSha256': choice['assessmentReviewSha256'], **failure, 'consumer': terminal,
                'privateReaderStarted': False, 'privateInputDelivered': False, 'financialAuthority': False})
            raise Refusal(failure['cause'])
        frame, custody = read_frame(reader, row, record, consumer, env)
        try:
            revalidate_delivery(reader, choice, row, record)
            deliver(consumer, frame)
        finally: reader.wipe(frame)
        result = await_owner_result(consumer, choice, record, assessment)
        result_matches(result, record['sourceCommit40'], choice['assessmentReviewSha256'],
                       Path(assessment['out']) / ('result.json' if funding(choice) else 'assessment.json'), choice['purpose'],
                       public_operations(reader, assessment) if funding(choice) else None)
        owner_exit = consumer.wait(30)
        need(not consumer.buffers['out'] and not consumer.buffers['err'], 'owner_terminal_output')
        terminal = consumer.retire()
        consumer = None
        need(terminal['groupRetired'] and not terminal['forced'], 'owner_retirement')
        if result['ok']:
            raw = reader.read_owned(Path(result['resultPath']), 2 * 1024 * 1024, private=True)
            need(hashlib.sha256(raw).hexdigest() == result['resultSha256'], 'assessment_artifact_changed')
            if funding(choice):
                artifact_matches(reader, raw, result, record['sourceCommit40'],
                                 choice['assessmentReviewSha256'], assessment)
        write_record(run / 'owner-result.json', {'schema': 1, 'purpose': row['purpose'],
            'result': result, 'custody': custody, 'consumer': terminal, 'financialAuthority': False})
        need(owner_exit == (0 if result['ok'] else 1),
             result['cause'] if not result['ok'] else 'owner_terminal_status')
        return result
    finally:
        reader.wipe(frame)
        if consumer is not None:
            terminal = consumer.retire()
            write_record(run / 'owner-retirement.json', {'schema': 1, 'purpose': row['purpose'],
                'consumer': terminal, 'financialAuthority': False})


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    run_id = argv[2] if len(argv) == 3 and argv[1] == '--run-id' else None
    choice = selected(run_id)  # Source closed before tools, profiles or private reads.
    need(len(argv) == 3 and argv[0] in ('--assess', '--fund', '--private-reader')
         and argv[1] == '--run-id', 'arguments')
    need(argv[0] == '--private-reader' or (argv[0] == '--fund') == funding(choice), 'operation_mode')
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    reader = load_reader()
    with cancellation():
        if argv[0] == '--private-reader':
            private_reader(reader, choice)
            return
        outcome = execute(reader, choice)
        need(outcome['ok'], outcome['cause'])
        print(json.dumps({'schema': 1, 'state': 'funding-operation-complete' if funding(choice)
              else 'readonly-assessment-complete', 'financialAuthority': False,
              'settlementVerified': False, 'credentialValuesIncluded': False}), flush=True)


if __name__ == '__main__':
    try: main()
    except BaseException as error:
        cause = error.cause if isinstance(error, Refusal) else 'coordination_or_custody_refused'
        print(json.dumps({'schema': 1, 'state': 'refused', 'cause': cause,
              'financialAuthority': False, 'credentialValuesIncluded': False}), file=sys.stderr)
        raise SystemExit(1) from None
