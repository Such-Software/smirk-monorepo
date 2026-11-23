"""Synthetic process and socket ownership checks. No wallet or stock peer is used."""
import importlib.util
import json
import os
from pathlib import Path
import socket
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

PATH = Path(__file__).resolve().parents[1] / 'lib/basicswap_debian_stock_owner.py'
spec = importlib.util.spec_from_file_location('debian_stock_owner', PATH)
stock = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stock)


class StockOwnerTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.proc = self.root / 'proc'
        self.profile = self.root / 'peer'
        self.runtime = self.root / 'runtime'
        for path in (self.proc / 'net', self.proc / 'fd', self.profile, self.runtime / 'venv/bin'):
            path.mkdir(parents=True)
        for key, value in (('PROFILE', self.profile), ('RUNTIME', self.runtime)):
            self.enter_patch(patch.object(stock, key, value))
        self.python = self.runtime / 'venv/bin/python'
        self.python.touch()
        (self.runtime / 'source-commit').write_text(stock.SOURCE + '\n')
        (self.profile / 'owned-engine.json').write_text(json.dumps({'pid': 67, 'sourceCommit': stock.SOURCE, 'port': stock.PORT}))
        (self.profile / 'owned-engine.json').chmod(0o600)
        (self.profile / 'basicswap.json').touch(mode=0o600)
        (self.proc / 'cwd').symlink_to(self.profile)
        (self.proc / 'exe').symlink_to(self.python)
        self.lifetime(783)
        argv = [os.fsencode(self.python), b'-B', b'-c', b'from basicswap.bin.run import main; raise SystemExit(main())',
                b'--datadir=' + os.fsencode(self.profile), b'--mainnet']
        (self.proc / 'cmdline').write_bytes(b'\0'.join(argv) + b'\0')
        self.owner = object.__new__(stock.DebianStockOwner)
        self.owner.pid, self.owner.proc, self.owner.started = 67, self.proc, 783
        self.owner.config = stock.config_identity()
        (self.proc / 'fd/3').symlink_to('socket:[9001]')
        (self.proc / 'fd/4').symlink_to('socket:[9002]')
        self.port = 44123
        self.listening = self.row('00000000:0000', '0A', 9001)
        self.accepted = self.row(stock.loopback_endpoint(self.port).decode(), '01', 9002)
        self.table(self.listening, self.accepted)
        self.stream = Mock(spec=socket.socket)
        self.stream.family = socket.AF_INET
        self.stream.getsockopt.return_value = socket.SOCK_STREAM
        self.stream.getpeername.return_value = (stock.LOOPBACK, stock.PORT)
        self.stream.getsockname.return_value = (stock.LOOPBACK, self.port)

    def enter_patch(self, context):
        self.addCleanup(context.stop)
        return context.start()

    def lifetime(self, ticks, state='S'):
        (self.proc / 'stat').write_text('67 (name with ) paren) ' + ' '.join([state] + ['0'] * 18 + [str(ticks)]))

    @staticmethod
    def row(peer, state, inode):
        return f'1: {stock.loopback_endpoint(stock.PORT).decode()} {peer} {state} 000:000 00:000 0 {os.getuid()} 0 {inode}'

    def table(self, *rows):
        (self.proc / 'net/tcp').write_text('\n'.join((' sl local_address rem_address st tx_queue rx_queue', *rows)) + '\n')

    def test_exact_live_lifetime_and_both_sockets(self):
        self.owner.connected(self.stream)

    def test_process_reuse_zombie_or_configuration_replacement(self):
        self.lifetime(784)
        with self.assertRaises(stock.reference.Refusal):
            self.owner.check()
        self.lifetime(783, 'Z')
        with self.assertRaises(stock.reference.Refusal):
            self.owner.check()
        self.lifetime(783)
        path = self.profile / 'basicswap.json'
        path.rename(path.with_suffix('.old'))
        path.touch(mode=0o600)
        with self.assertRaises(stock.reference.Refusal):
            self.owner.check()

    def test_listener_alone_never_proves_accepted_descriptor(self):
        (self.proc / 'fd/4').unlink()
        with patch.object(stock.time, 'monotonic', side_effect=[0., .01, 3.]), patch.object(stock.time, 'sleep'):
            with self.assertRaisesRegex(stock.reference.Refusal, 'accepted_socket_not_owned'):
                self.owner.connected(self.stream)

    def test_duplicate_connection_and_duplicate_listener_refuse(self):
        self.table(self.listening, self.accepted, self.accepted)
        with self.assertRaisesRegex(stock.reference.Refusal, 'accepted_socket_ambiguous'):
            self.owner.connected(self.stream)
        self.table(self.listening, self.listening)
        with self.assertRaisesRegex(stock.reference.Refusal, 'listener_not_owned'):
            self.owner.check()

    def test_wrong_client_address_or_server_port(self):
        self.stream.getsockname.return_value = ('127.0.0.2', self.port)
        with self.assertRaisesRegex(stock.reference.Refusal, 'connection_tuple'):
            self.owner.connected(self.stream)
        self.stream.getsockname.return_value = (stock.LOOPBACK, self.port)
        self.stream.getpeername.return_value = (stock.LOOPBACK, stock.PORT + 1)
        with self.assertRaisesRegex(stock.reference.Refusal, 'connection_tuple'):
            self.owner.connected(self.stream)

    def test_source_marker_cannot_be_retargeted(self):
        marker = self.runtime / 'source-commit'
        marker.rename(marker.with_suffix('.old'))
        marker.symlink_to(marker.with_suffix('.old'))
        with self.assertRaises(stock.reference.Refusal):
            self.owner.check()

    def test_mismatch_rejected_before_scanning_sockets(self):
        with patch.object(stock.sys, 'platform', 'linux'), patch.object(stock.pwd, 'getpwuid') as user, \
             patch.object(stock, 'start_ticks', return_value=self.owner.started), patch.object(stock, 'tcp_rows') as tcp:
            user.return_value.pw_dir = '/home/jw'
            with self.assertRaisesRegex(stock.reference.Refusal, 'reviewed_lifetime_changed'):
                stock.DebianStockOwner(expected_pid=68, expected_start_ticks=self.owner.started)
            tcp.assert_not_called()

    @unittest.skipUnless(sys.platform == 'linux', 'Linux procfs integration')
    def test_kernel_reports_connection_held_by_own_process(self):
        # Only this test's ephemeral listener and client. No product paths or HTTP.
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            listener.listen(1)
            port = listener.getsockname()[1]
            with socket.create_connection(('127.0.0.1', port), timeout=2) as client, listener.accept()[0] as server:
                proc = Path('/proc') / str(os.getpid())
                local = stock.loopback_endpoint(port)
                remote = stock.loopback_endpoint(client.getsockname()[1])
                matches = [row[4] for row in stock.tcp_rows(proc)
                           if row[:4] == (local, remote, b'01', os.getuid())]
                self.assertEqual(len(matches), 1)
                self.assertIn(matches[0], stock.socket_inodes(proc))
                self.assertEqual(server.getsockname()[1], port)


if __name__ == '__main__':
    unittest.main()
