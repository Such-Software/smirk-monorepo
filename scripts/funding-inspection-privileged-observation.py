#!/usr/bin/python3
"""Fixed public process-image observation; no profile contents or arguments."""
import hashlib
import errno
import json
import os
from pathlib import Path
import re
import select
import stat
import sys
import time

UID = 1000
# Digest and exact byte length identify the reviewed Chromium image. Size only
# excludes nonmatches; every same-size image is still hashed regardless of name.
IMAGES = {'2d18db9d8608b052b6a552ee00ec1e830f93692e928b65ecc67d693bd33fe801': 278568152}
MAX_IMAGE = 512 * 1024 * 1024
MAX_TOTAL = 2 * 1024 * 1024 * 1024


class Refusal(Exception):
    def __init__(self, cause, number=None):
        super().__init__(cause)
        self.number = number if type(number) is int and 0 < number < 4096 else None


def need(ok, cause):
    if not ok:
        raise Refusal(cause)


def read_bounded(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        raw = bytearray()
        while True:
            part = os.read(fd, min(8192, limit + 1 - len(raw)))
            if not part:
                return bytes(raw)
            raw.extend(part)
            need(len(raw) <= limit, 'process_metadata_bound')
    finally:
        os.close(fd)


def identity(pid):
    base = Path('/proc') / str(pid)
    status = read_bounded(base / 'status', 65536)
    uids = re.search(rb'^Uid:\s+([0-9]+)\s+([0-9]+)\s+[0-9]+\s+[0-9]+\s*$', status, re.M)
    need(uids is not None, 'process_uid_unknown')
    raw = read_bounded(base / 'stat', 8192)
    end = raw.rfind(b')')
    need(raw.startswith(str(pid).encode() + b' (') and end > 0, 'process_stat_unknown')
    fields = raw[end + 2:].split()
    need(len(fields) >= 20 and fields[2].isdigit() and fields[19].isdigit(), 'process_stat_unknown')
    return int(uids[1]), int(uids[2]), fields[0], fields[2], fields[19]


def collect(deadline):
    need(sys.platform == 'linux' and os.geteuid() == 0, 'fixed_privileged_context_required')
    cache, total = {}, 0

    def sample():
        nonlocal total
        entries = [int(x) for x in os.listdir('/proc') if x.isdecimal()]
        need(len(entries) <= 65536, 'process_count_bound')
        for pid in entries:
            need(time.monotonic() < deadline, 'process_observation_timeout')
            try:
                before = identity(pid)
                if UID not in before[:2] or before[2] in (b'Z', b'X'):
                    continue
                path = Path('/proc') / str(pid) / 'exe'
                link = os.readlink(path)
                name = os.path.basename(link).removesuffix(' (deleted)')
                need(name not in ('chrome', 'chromium'), 'unreviewed_chromium_image_present')
                with open(path, 'rb', buffering=0) as image:
                    info = os.fstat(image.fileno())
                    need(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= MAX_IMAGE, 'process_image_unknown')
                    stamp = (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
                    if info.st_size in IMAGES.values() and stamp not in cache:
                        need(total + info.st_size <= MAX_TOTAL, 'process_image_total_bound')
                        digest = hashlib.sha256()
                        read = 0
                        while read < info.st_size:
                            part = image.read(min(1048576, info.st_size - read))
                            need(bool(part), 'process_image_changed')
                            read += len(part)
                            total += len(part)
                            need(total <= MAX_TOTAL, 'process_image_total_bound')
                            digest.update(part)
                            need(time.monotonic() < deadline, 'process_observation_timeout')
                        cache[stamp] = digest.hexdigest()
                    after = os.fstat(image.fileno())
                    need(stamp == (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns), 'process_image_changed')
                after = identity(pid)
                live = os.stat(path)
                need(os.readlink(path) == link, 'process_identity_changed')
                need(before[:2] == after[:2] and before[3:] == after[3:] and after[2] not in (b'Z', b'X')
                     and (live.st_dev, live.st_ino) == (info.st_dev, info.st_ino), 'process_identity_changed')
                if info.st_size in IMAGES.values():
                    need(cache[stamp] not in IMAGES, 'declared_chromium_process_present')
            except OSError as exc:
                if exc.errno in (errno.ENOENT, errno.ESRCH):
                    try:
                        os.kill(pid, 0)
                    except ProcessLookupError:
                        continue
                    except OSError as presence:
                        raise Refusal('process_metadata_unknown', presence.errno) from None
                raise Refusal('process_metadata_unknown', exc.errno) from None

    sample()
    time.sleep(2)
    sample()
    need(time.monotonic() < deadline, 'process_observation_timeout')
    return {'schema': 1, 'kind': 'funding-inspection-privileged-observation',
            'complete': True, 'declared_chromium_absent': True, 'samples': 2,
            'checked_at_ms': time.time_ns() // 1000000, 'financial_authority': False,
            'mutation_performed': False, 'historical_retirement_proven': False}


def read_request(deadline):
    raw = bytearray()
    while len(raw) < 6:
        remaining = deadline - time.monotonic()
        need(remaining > 0, 'channel_deadline_expired')
        ready, _, _ = select.select([sys.stdin.fileno()], [], [], remaining)
        need(bool(ready), 'channel_deadline_expired')
        part = os.read(sys.stdin.fileno(), 1)
        if not part:
            need(not raw, 'channel_request_invalid')
            return b''
        raw.extend(part)
        if part == b'\n':
            break
    return bytes(raw)


def main():
    need(sys.argv[1:] == ['--channel'], 'fixed_channel_required')
    deadline = time.monotonic() + 120
    for _ in range(4):
        request = read_request(deadline)
        if not request:
            return 0
        need(request == b'READ\n', 'channel_request_invalid')
        try:
            result = collect(deadline)
        except Refusal as exc:
            result = {'schema': 1, 'complete': False, 'cause': exc.args[0], 'native_errno': exc.number,
                      'financial_authority': False, 'mutation_performed': False}
        print(json.dumps(result, sort_keys=True, separators=(',', ':')), flush=True)
        if not result['complete']:
            return 1
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except Refusal as exc:
        print(json.dumps({'schema': 1, 'complete': False, 'cause': exc.args[0], 'native_errno': exc.number,
                          'financial_authority': False, 'mutation_performed': False}, separators=(',', ':')), flush=True)
        raise SystemExit(1)
