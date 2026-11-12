import importlib.util
import io
import errno
import json
import os
import time
from pathlib import Path
from types import SimpleNamespace
import stat
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / 'funding-inspection-privileged-observation.py'
spec = importlib.util.spec_from_file_location('privileged_observation', SOURCE)
observer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(observer)


class ObservationChannelTests(unittest.TestCase):
    def run_channel(self, requests, result):
        output = io.StringIO()
        read_fd, write_fd = os.pipe()
        os.write(write_fd, requests)
        os.close(write_fd)
        with os.fdopen(read_fd, 'r') as stdin, patch.object(observer.sys, 'argv', ['observer', '--channel']), \
             patch.object(observer.sys, 'stdin', stdin), patch.object(observer.sys, 'stdout', output), \
             patch.object(observer, 'collect', side_effect=result):
            code = observer.main()
        return code, [json.loads(line) for line in output.getvalue().splitlines()]

    def test_only_four_fixed_requests_are_processed(self):
        code, rows = self.run_channel(b'READ\n' * 5, lambda _: {'complete': True})
        self.assertEqual(code, 0)
        self.assertEqual(len(rows), 4)

    def test_invalid_request_refuses_before_observation(self):
        with self.assertRaisesRegex(observer.Refusal, 'channel_request_invalid'):
            self.run_channel(b'OTHER\n', AssertionError('unexpected observation'))

    def test_partial_real_pipe_expires_without_writer_close(self):
        read_fd, write_fd = os.pipe()
        try:
            os.write(write_fd, b'R')
            with os.fdopen(read_fd, 'r') as stdin, patch.object(observer.sys, 'stdin', stdin):
                with self.assertRaisesRegex(observer.Refusal, 'channel_deadline_expired'):
                    observer.read_request(time.monotonic() + 0.05)
        finally:
            os.close(write_fd)

    def test_observation_refusal_preserves_safe_errno(self):
        code, rows = self.run_channel(b'READ\n', observer.Refusal('process_metadata_unknown', 13))
        self.assertEqual(code, 1)
        self.assertEqual(rows[0]['cause'], 'process_metadata_unknown')
        self.assertEqual(rows[0]['native_errno'], 13)
        self.assertFalse(rows[0]['mutation_performed'])

    def test_exited_process_only_continues_after_kernel_absence(self):
        with patch.object(observer.sys, 'platform', 'linux'), patch.object(observer.os, 'geteuid', return_value=0), \
             patch.object(observer.os, 'listdir', return_value=['99']), patch.object(observer.time, 'sleep'), \
             patch.object(observer, 'identity', side_effect=FileNotFoundError(errno.ENOENT, 'withheld')), \
             patch.object(observer.os, 'kill', side_effect=ProcessLookupError):
            self.assertTrue(observer.collect(observer.time.monotonic() + 10)['complete'])

    def test_missing_metadata_for_live_or_reused_pid_refuses(self):
        with patch.object(observer.sys, 'platform', 'linux'), patch.object(observer.os, 'geteuid', return_value=0), \
             patch.object(observer.os, 'listdir', return_value=['99']), \
             patch.object(observer, 'identity', side_effect=FileNotFoundError(errno.ENOENT, 'withheld')), \
             patch.object(observer.os, 'kill', return_value=None):
            with self.assertRaisesRegex(observer.Refusal, 'process_metadata_unknown'):
                observer.collect(observer.time.monotonic() + 10)

    def test_disappearance_between_status_and_stat_requires_absence(self):
        responses = [b'Uid:\t1000\t1000\t1000\t1000\n', FileNotFoundError(errno.ENOENT, 'withheld')] * 2
        with patch.object(observer.sys, 'platform', 'linux'), patch.object(observer.os, 'geteuid', return_value=0), \
             patch.object(observer.os, 'listdir', return_value=['99']), patch.object(observer.time, 'sleep'), \
             patch.object(observer, 'read_bounded', side_effect=responses), \
             patch.object(observer.os, 'kill', side_effect=ProcessLookupError):
            self.assertTrue(observer.collect(observer.time.monotonic() + 10)['complete'])

    def test_disappearance_after_executable_requires_same_absence_proof(self):
        info = SimpleNamespace(st_mode=stat.S_IFREG | 0o755, st_size=1, st_dev=1, st_ino=2, st_mtime_ns=3, st_ctime_ns=4)
        class FakeImage(io.BytesIO):
            def fileno(self): return 9
        with patch.object(observer.sys, 'platform', 'linux'), patch.object(observer.os, 'geteuid', return_value=0), \
             patch.object(observer.os, 'listdir', return_value=['99']), patch.object(observer.time, 'sleep'), \
             patch.object(observer, 'identity', return_value=(1000, 1000, b'S', b'1', b'2')), \
             patch.object(observer.os, 'readlink', return_value='/public/tool'), \
             patch('builtins.open', side_effect=lambda *a, **k: FakeImage(b'x')), \
             patch.object(observer.os, 'fstat', return_value=info), \
             patch.object(observer.os, 'stat', side_effect=FileNotFoundError(errno.ENOENT, 'withheld')), \
             patch.object(observer.os, 'kill', side_effect=ProcessLookupError):
            self.assertTrue(observer.collect(observer.time.monotonic() + 10)['complete'])


if __name__ == '__main__':
    unittest.main()
