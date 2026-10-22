#!/usr/bin/env python3
"""Retire one expired unbid native Maker root, never stop or resume it.

Default check reads evidence only. Explicit exact-digest execute requires the
separately reviewed no-accept writer exit, current native absence, both original
peer lifetimes and exact accumulated SQL history. Opaque bytes are retained by
one nonreplacement rename under both native locks. Unknown outcomes never retry.
"""
import argparse
import fcntl
import importlib.util
import os
from pathlib import Path
import pwd
import resource
import signal
import subprocess
import sys
import time

sys.dont_write_bytecode = True
SOURCE = Path(__file__).resolve()
HISTORY_SHA = '0caaac0c8661d2d25cd4a91a0fb4a5e18da4f868b26a9bbd23a0c4414259a5f0'

def support():
    import hashlib
    path = SOURCE.with_name('verify-basicswap-case-history.py')
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != HISTORY_SHA:
        raise RuntimeError('expired_retirement_history_source_changed')
    spec = importlib.util.spec_from_file_location('expired_retirement_history', path)
    module = importlib.util.module_from_spec(spec)
    exec(compile(raw, str(path), 'exec'), module.__dict__)
    return module

q = support()
h, need, exact, canonical, sha, Refusal = q.h, q.need, q.exact, q.canonical, q.sha, q.Refusal
SECONDS = 30


class Budget:
    def __init__(self):
        self.end = time.monotonic() + SECONDS
    def check(self):
        need(time.monotonic() < self.end, 'expired_retirement_deadline')
        return min(2, max(.001, self.end - time.monotonic()))


def process_check(a, expected, metadata, budget):
    budget.check()
    q.metadata_reference(metadata)
    a.r.process(expected)
    a.r.referenced(metadata, private=False, maximum=256 * 1024 * 1024)
    result = subprocess.run([metadata['path'], str(expected['pid'])], stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=budget.check(), env={'PATH': '/usr/bin:/bin'})
    need(result.returncode == 0 and len(result.stdout) <= 8192, 'expired_retirement_process_unknown')
    actual = a.m.decode(result.stdout)
    need(canonical(actual) == canonical({k: v for k, v in expected.items() if k != 'executable_sha256'}), 'expired_retirement_peer_lifetime_changed')
    a.r.referenced({'path': expected['executable'], 'sha256': expected['executable_sha256']}, private=False, maximum=256 * 1024 * 1024)
    budget.check()


def reconcile(review, inputs, budget):
    a, old, _, stock, rows, _, _ = inputs
    i = q.imported(SOURCE.with_name('observe-basicswap-wallet-inventory.py'), q.INVENTORY_SHA, 'expired_retirement_sql')
    for peer in q.PEERS:
        for kind in ('supervisor', 'engine'):
            process_check(a, old['peers'][peer][kind], review['writer']['metadata'], budget)
        # WAL-aware mode=ro/query_only transaction. No immutable live snapshot.
        with i.readonly_database(stock / peer, old['peers'][peer]['profile_node'], budget) as connection:
            actual = h.support(a, a.public_rows, connection)
            need(canonical(actual) == canonical(rows[peer]), 'expired_retirement_history_changed')
        for kind in ('engine', 'supervisor'):
            process_check(a, old['peers'][peer][kind], review['writer']['metadata'], budget)
    budget.check()


def owners_current(review, inputs, budget):
    a, old = inputs[:2]
    for peer in q.PEERS:
        for kind in ('supervisor', 'engine'):
            process_check(a, old['peers'][peer][kind], review['writer']['metadata'], budget)


def absent(review, a):
    h.support(a, a.r.require_writer_absent, review['writer']['identity']['pid'])
    h.support(a, a.r.require_native_absent, {'native': review['native']})


class Retirement:
    def __init__(self, review, digest, home, inputs):
        self.review, self.digest, self.home, self.inputs = review, digest, home, inputs
        self.a = inputs[0]
        self.root, self.slot, self.archive = q.paths(home, review['successor'])
        self.fds, self.slot_fd = [], None
        try:
            self.parent_node = self.a.r.node(self.a.r.directory(self.root.parent, private=False))
            self.parent_fd = os.open(self.root.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            self.fds.append(self.parent_fd)
            need(not os.path.lexists(self.slot) and not os.path.lexists(self.archive), 'expired_retirement_already_started')
            self.snapshot = inputs[5]
            for leaf in ('enrollment.lock', 'case-' + review['successor']['case_id'] + '/lock'):
                fd = os.open(self.root / leaf, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
                self.fds.append(fd)
                need(self.a.r.node(os.fstat(fd)) == {k: self.snapshot[leaf][k] for k in ('device', 'inode')}, 'expired_retirement_lock_replaced')
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    need(False, 'expired_retirement_native_state_in_use')
            self.check(False)
        except BaseException:
            self.close()
            raise

    def check(self, moved):
        r = self.a.r
        r.directory(self.root.parent, self.parent_node, private=False)
        need(r.node(os.fstat(self.parent_fd)) == self.parent_node, 'expired_retirement_parent_changed')
        need(not os.path.lexists(self.root if moved else self.archive), 'expired_retirement_destination_or_root_present')
        snapshot, _ = q.enrollment(self.a, self.inputs[1], self.inputs[2], self.review['successor'], self.review['native'], self.archive if moved else self.root)
        need(snapshot == self.snapshot, 'expired_retirement_opaque_or_enrollment_changed')

    def write(self, name, value):
        self.a.r.directory(self.slot, self.a.r.node(os.fstat(self.slot_fd)))
        raw = canonical(value)
        need(len(raw) <= h.LIMIT, 'expired_retirement_record_bound')
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=self.slot_fd)
        with os.fdopen(fd, 'wb') as stream:
            stream.write(raw); stream.flush(); os.fsync(stream.fileno())
        os.fsync(self.slot_fd)

    def begin(self):
        self.check(False)
        os.mkdir(self.slot.name, 0o700, dir_fd=self.parent_fd)
        os.fsync(self.parent_fd)
        self.slot_fd = os.open(self.slot.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=self.parent_fd)
        self.fds.append(self.slot_fd)
        self.intent = q.retirement_intent(self.review, self.digest, self.snapshot, self.archive)
        self.write('intent.json', self.intent)

    def move(self):
        self.check(False)
        need(q.value({'path': str(self.slot / 'intent.json'), 'sha256': sha(canonical(self.intent))}) == self.intent, 'expired_retirement_intent_changed')
        self.a.r.rename_exclusive(self.parent_fd, self.root.name, self.archive.name)
        os.fsync(self.parent_fd)
        self.check(True)

    def finish(self):
        self.check(True)
        self.write('completion.json', {'schema': 1, 'intent_sha256': sha(canonical(self.intent)), 'state': 'expired_unbid_native_root_archived_no_new_authority'})

    def close(self):
        for fd in reversed(self.fds):
            os.close(fd)
        self.fds = []


def execute(review, digest, home):
    need(sys.platform == 'darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0] == 0, 'expired_retirement_macos_core_zero_required')
    need(signal.getitimer(signal.ITIMER_REAL) == (0.0, 0.0), 'expired_retirement_existing_timer_refused')
    inputs = q.retirement_inputs(review, home, int(time.time()))
    a = inputs[0]
    absent(review, a)
    transaction = h.support(a, Retirement, review, digest, home, inputs)
    previous, budget = signal.getsignal(signal.SIGALRM), Budget()
    def timeout(_signum, _frame):
        need(False, 'expired_retirement_deadline')
    try:
        signal.signal(signal.SIGALRM, timeout)
        signal.setitimer(signal.ITIMER_REAL, SECONDS)
        def recheck():
            budget.check()
            need(sha(h.read(str(SOURCE))) == review['self_sha256'] and sha(h.read(str(q.SOURCE))) == HISTORY_SHA and sha(h.read(str(Path(h.__file__)))) == q.HISTORY_SHA, 'expired_retirement_source_changed')
            need(q.retirement_inputs(review, home, int(time.time()), fresh=False)[5] == inputs[5], 'expired_retirement_reviewed_bytes_changed')
            absent(review, a)
            h.support(a, transaction.check, False)
            h.support(a, owners_current, review, inputs, budget)
            budget.check()
        h.support(a, reconcile, review, inputs, budget)
        recheck()
        h.support(a, transaction.begin)
        h.support(a, reconcile, review, inputs, budget)
        recheck()
        h.support(a, transaction.move)
        absent(review, a)
        h.support(a, transaction.finish)
        return {'ok': True, 'mode': 'execute', 'retired': True, 'financial_authority': False, 'stock_changed': False, 'keychain_changed': False, 'reservations_released': False, 'opaque_command_history': 'not_decrypted_or_claimed_empty'}
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)
        transaction.close()


def recognize(review, digest, home):
    inputs = q.retirement_inputs(review, home, int(time.time()), fresh=False, archived=True)
    _, slot, archived = q.paths(home, review['successor'])
    inputs[0].r.directory(slot)
    need(inputs[0].r.names(slot) in ({'intent.json'}, {'intent.json', 'completion.json'}), 'expired_retirement_unknown_records')
    expected = q.retirement_intent(review, digest, inputs[5], archived)
    intent_ref = {'path': str(slot / 'intent.json'), 'sha256': sha(canonical(expected))}
    need(q.value(intent_ref) == expected, 'expired_retirement_retained_intent_changed')
    completed = os.path.lexists(slot / 'completion.json')
    if completed:
        need(q.value({'path': str(slot / 'completion.json'), 'sha256': sha(canonical({'schema': 1, 'intent_sha256': intent_ref['sha256'], 'state': 'expired_unbid_native_root_archived_no_new_authority'}))}), 'expired_retirement_completion_changed')
    need(not os.path.lexists(q.paths(home, review['successor'])[0]), 'expired_retirement_active_root_present')
    return {'ok': True, 'mode': 'recognize', 'retired': True, 'completion_recorded': completed, 'writes': False, 'financial_authority': False}


def run(argv=None):
    class Parser(argparse.ArgumentParser):
        def error(self, _):
            need(False, 'expired_retirement_invalid_public_arguments')
    parser = Parser(description=__doc__)
    parser.add_argument('--review', required=True)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--check', action='store_true'); modes.add_argument('--execute', action='store_true'); modes.add_argument('--recognize', action='store_true')
    parser.add_argument('--expect-review')
    args = parser.parse_args(argv)
    raw = h.read(args.review)
    review = h.decode(raw)
    need(canonical(review) == raw and review.get('self_sha256') == sha(h.read(str(SOURCE))), 'expired_retirement_canonical_source_review_required')
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    if args.recognize or args.execute:
        need(args.expect_review == sha(raw), 'expired_retirement_exact_review_required')
    else:
        need(args.expect_review is None, 'expired_retirement_check_is_not_execute')
    if args.recognize:
        return recognize(review, sha(raw), home)
    q.retirement_inputs(review, home, int(time.time()))
    if args.execute:
        return execute(review, sha(raw), home)
    return {'ok': True, 'mode': 'check', 'runtime_checked': False, 'auth_read': False, 'network': False, 'writes': False, 'financial_authority': False}


if __name__ == '__main__':
    try:
        print(canonical(run()).decode())
    except Exception as error:
        cause = 'expired_retirement_process_timeout' if isinstance(error, subprocess.TimeoutExpired) else h.public_cause(error)
        print(canonical({'ok': False, 'cause': cause, 'automatic_retry': False, 'financial_authority': False}).decode())
        sys.exit(1)
