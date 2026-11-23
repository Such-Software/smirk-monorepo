"""Process and accepted-socket ownership for the dedicated Debian BTC/XMR stock peer."""
import argparse
import importlib.util
import itertools
import json
import os
from pathlib import Path
import pwd
import re
import socket
import stat
import sys
import time

PROFILE = Path('/home/jw/.local/share/smirk-test-custody/basicswap-btc-xmr-20261122')
RUNTIME = Path('/home/jw/Build/smirk-basicswap-btc-xmr-20261122')
SOURCE = 'd9313b20fc131251b50a4cf1cbcabeefbb006656'
PORT = 18830
LOOPBACK = '127.0.0.1'
TCP_LIMIT = 1024 * 1024
FD_LIMIT = 4096

# Isolated Python omits the script directory from sys.path.
spec = importlib.util.spec_from_file_location('stock_reference', Path(__file__).with_name('basicswap_stock_reference.py'))
reference = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reference)
need = reference.need


def proc_bytes(path, limit):
    with path.open('rb') as source:
        raw = source.read(limit + 1)
    need(len(raw) <= limit, 'debian_stock_proc_data_too_large')
    return raw


def start_ticks(proc):
    # comm is enclosed in parentheses and can itself contain spaces and parentheses.
    _, separator, tail = proc_bytes(proc / 'stat', 4096).rpartition(b') ')
    fields = tail.split()
    need(separator and len(fields) >= 20 and fields[0] not in (b'Z', b'X', b'x')
         and fields[19].isdigit() and int(fields[19]) > 0, 'debian_stock_process_lifetime_unknown')
    return int(fields[19])


def tcp_rows(proc):
    lines = proc_bytes(proc / 'net/tcp', TCP_LIMIT).splitlines()
    need(lines and lines[0].split()[:4] == [b'sl', b'local_address', b'rem_address', b'st'],
         'debian_stock_tcp_table_unknown')
    for line in lines[1:]:
        fields = line.split()
        need(len(fields) >= 10 and fields[7].isdigit() and fields[9].isdigit(),
             'debian_stock_tcp_row_unknown')
        yield fields[1], fields[2], fields[3], int(fields[7]), int(fields[9])


def socket_inodes(proc):
    inodes = set()
    with os.scandir(proc / 'fd') as entries:
        for index, entry in enumerate(itertools.islice(entries, FD_LIMIT + 1)):
            need(index < FD_LIMIT, 'debian_stock_fd_limit')
            try:
                target = os.readlink(entry.path)
            except FileNotFoundError:
                continue
            match = re.fullmatch(r'socket:\[([0-9]{1,24})\]', target)
            if match:
                inodes.add(int(match[1]))
    return inodes


def loopback_endpoint(port):
    return f'0100007F:{port:04X}'.encode('ascii')


def config_identity():
    path = PROFILE / 'basicswap.json'
    info = path.lstat()
    need(path.resolve() == path and stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()
         and info.st_nlink == 1 and info.st_mode & 0o077 == 0, 'debian_stock_configuration_custody')
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def engine_record():
    raw = reference.checked_bytes(PROFILE / 'owned-engine.json', private=True, maximum=1024)
    record = json.loads(raw)
    need(type(record) is dict and set(record) == {'pid', 'sourceCommit', 'port'}
         and record['sourceCommit'] == SOURCE and record['port'] == PORT
         and type(record['pid']) is int and 1 < record['pid'] < 2**31, 'debian_stock_engine_record')
    return record


class DebianStockOwner:
    port = PORT
    profile = PROFILE

    def __init__(self, *, expected_pid=None, expected_start_ticks=None):
        need(sys.platform == 'linux' and os.getuid() == os.geteuid() != 0
             and pwd.getpwuid(os.getuid()).pw_dir == '/home/jw', 'debian_stock_operator_required')
        record = engine_record()
        self.pid = record['pid']
        self.proc = Path('/proc') / str(self.pid)
        self.started = start_ticks(self.proc)
        if expected_pid is not None or expected_start_ticks is not None:
            need(type(expected_pid) is int and type(expected_start_ticks) is int
                 and (self.pid, self.started) == (expected_pid, expected_start_ticks),
                 'debian_stock_reviewed_lifetime_changed')
        self.config = config_identity()
        self.check()

    def check(self):
        need(engine_record()['pid'] == self.pid and self.proc.stat().st_uid == os.getuid()
             and start_ticks(self.proc) == self.started, 'debian_stock_process_changed')
        need(reference.checked_bytes(RUNTIME / 'source-commit', maximum=64).strip() == SOURCE.encode(),
             'debian_stock_source_marker_changed')
        python = RUNTIME / 'venv/bin/python'
        need((self.proc / 'exe').resolve(strict=True) == python.resolve(strict=True)
             and (self.proc / 'cwd').resolve(strict=True) == PROFILE, 'debian_stock_image_or_directory_changed')
        argv = [os.fsencode(python), b'-B', b'-c', b'from basicswap.bin.run import main; raise SystemExit(main())',
                b'--datadir=' + os.fsencode(PROFILE), b'--mainnet']
        need(proc_bytes(self.proc / 'cmdline', 4096) == b'\0'.join(argv) + b'\0',
             'debian_stock_command_changed')
        need(config_identity() == self.config, 'debian_stock_configuration_changed')
        table = list(tcp_rows(self.proc))
        bound = [row for row in table if row[0] == loopback_endpoint(PORT) and row[2] == b'0A']
        need(len(bound) == 1 and bound[0][3] == os.getuid() and bound[0][4] in socket_inodes(self.proc)
             and start_ticks(self.proc) == self.started, 'debian_stock_listener_not_owned')

    def connected(self, stream):
        """Check the server's accepted descriptor for this still-open IPv4 connection."""
        self.check()
        peer = stream.getpeername()
        local = stream.getsockname()
        need(stream.family == socket.AF_INET and stream.getsockopt(socket.SOL_SOCKET, socket.SO_TYPE) == socket.SOCK_STREAM
             and peer == (LOOPBACK, PORT) and local[0] == LOOPBACK and 0 < local[1] <= 65535,
             'debian_stock_connection_tuple')
        expected = (loopback_endpoint(PORT), loopback_endpoint(local[1]), b'01', os.getuid())
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            candidates = [row[4] for row in tcp_rows(self.proc) if row[:4] == expected]
            need(len(candidates) <= 1, 'debian_stock_accepted_socket_ambiguous')
            if candidates and candidates[0] in socket_inodes(self.proc):
                self.check()
                return
            time.sleep(.01)
        raise reference.Refusal('debian_stock_accepted_socket_not_owned')


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('--check', required=True, action='store_true')
    parser.parse_args()
    owner = DebianStockOwner()
    with socket.create_connection((LOOPBACK, PORT), timeout=2) as stream:
        owner.connected(stream)
    return {'pair': 'btc-xmr', 'enginePid': owner.pid, 'startTicks': owner.started,
            'acceptedSocketVerified': True, 'httpRequestSent': False, 'financialAuthority': False}


if __name__ == '__main__':
    try:
        print(json.dumps(main(), sort_keys=True))
    except (OSError, ValueError, reference.Refusal) as error:
        cause = str(error) if type(error) is reference.Refusal else type(error).__name__
        print('Debian stock owner check refused: ' + cause, file=sys.stderr)
        raise SystemExit(1)
