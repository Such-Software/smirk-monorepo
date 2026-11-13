import importlib.util
import hashlib
from contextlib import ExitStack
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


class ImageFilterTests(unittest.TestCase):
    def run_image(self, *, payload=b'abcd', size=4, name='/public/tool', images=None,
                  fstats=None, identities=None, total_limit=None, links=None):
        info = SimpleNamespace(st_mode=stat.S_IFREG | 0o755, st_size=size, st_dev=1,
                               st_ino=2, st_mtime_ns=3, st_ctime_ns=4)
        identity = (1000, 1000, b'S', b'1', b'2')
        reads = []
        class FakeImage(io.BytesIO):
            def fileno(self): return 9
            def read(self, count=-1):
                reads.append(count)
                return super().read(count)
        with ExitStack() as stack:
            for obj, name_, kw in [
                (observer.sys, 'platform', {'new':'linux'}),
                (observer.os, 'geteuid', {'return_value':0}),
                (observer.os, 'listdir', {'return_value':['99']}),
                (observer.time, 'sleep', {'return_value':None}),
                (observer.os, 'readlink', {'side_effect':links} if links else {'return_value':name}),
                (observer.os, 'stat', {'return_value':info}),
            ]: stack.enter_context(patch.object(obj, name_, **kw))
            stack.enter_context(patch.object(observer, 'IMAGES', images or {hashlib.sha256(b'xxxx').hexdigest():4}))
            stack.enter_context(patch.object(observer, 'MAX_TOTAL', total_limit if total_limit is not None else observer.MAX_TOTAL))
            stack.enter_context(patch.object(observer, 'identity', **({'side_effect':identities} if identities else {'return_value':identity})))
            stack.enter_context(patch.object(observer.os, 'fstat', **({'side_effect':fstats} if fstats else {'return_value':info})))
            opened = stack.enter_context(patch('builtins.open', side_effect=lambda *a, **k: FakeImage(payload)))
            try:
                result = observer.collect(observer.time.monotonic() + 10)
                return result, reads, opened.call_count
            except observer.Refusal as exc:
                return exc.args[0], reads, opened.call_count

    def test_unrelated_large_images_skip_hash_and_budget(self):
        result, reads, _ = self.run_image(size=observer.MAX_IMAGE, total_limit=1)
        self.assertTrue(result['complete'])
        self.assertEqual(reads, [])

    def test_many_unique_unrelated_images_exceeding_budget_are_not_hashed(self):
        pids = list(range(90, 99))
        def info(pid):
            return SimpleNamespace(st_mode=stat.S_IFREG | 0o755, st_size=observer.MAX_IMAGE,
                                   st_dev=1, st_ino=int(pid), st_mtime_ns=3, st_ctime_ns=4)
        class Image(io.BytesIO):
            def __init__(self, pid): super().__init__(b''); self.pid = pid
            def fileno(self): return self.pid
            def read(self, count=-1): raise AssertionError('unrelated image was read')
        def pid_from(path): return int(Path(path).parent.name)
        with patch.object(observer.sys, 'platform', 'linux'), patch.object(observer.os, 'geteuid', return_value=0), \
             patch.object(observer.os, 'listdir', return_value=list(map(str,pids))), patch.object(observer.time, 'sleep'), \
             patch.object(observer, 'identity', return_value=(1000,1000,b'S',b'1',b'2')), \
             patch.object(observer.os, 'readlink', return_value='/public/tool'), \
             patch('builtins.open', side_effect=lambda path, *a, **k: Image(pid_from(path))), \
             patch.object(observer.os, 'fstat', side_effect=info), \
             patch.object(observer.os, 'stat', side_effect=lambda path: info(pid_from(path))):
            self.assertGreater(len(pids) * observer.MAX_IMAGE, observer.MAX_TOTAL)
            self.assertTrue(observer.collect(observer.time.monotonic() + 10)['complete'])

    def test_multiple_distinct_candidate_images_respect_total_budget(self):
        infos = [SimpleNamespace(st_mode=stat.S_IFREG | 0o755, st_size=4, st_dev=1,
                                 st_ino=n, st_mtime_ns=3, st_ctime_ns=4) for n in (1,2)]
        before=(1000,1000,b'S',b'1',b'2')
        class Image(io.BytesIO):
            def fileno(self): return 9
        with patch.object(observer.sys, 'platform', 'linux'), patch.object(observer.os, 'geteuid', return_value=0), \
             patch.object(observer.os, 'listdir', return_value=['90','91']), patch.object(observer.time, 'sleep'), \
             patch.object(observer, 'identity', return_value=before), patch.object(observer.os, 'readlink', return_value='/public/tool'), \
             patch.object(observer, 'IMAGES', {hashlib.sha256(b'xxxx').hexdigest():4}), patch.object(observer, 'MAX_TOTAL', 7), \
             patch('builtins.open', side_effect=lambda *a, **k: Image(b'abcd')), \
             patch.object(observer.os, 'fstat', side_effect=[infos[0],infos[0],infos[1]]), \
             patch.object(observer.os, 'stat', return_value=infos[0]):
            with self.assertRaisesRegex(observer.Refusal, 'process_image_total_bound'):
                observer.collect(observer.time.monotonic() + 10)

    def test_renamed_exact_target_is_detected(self):
        digest = hashlib.sha256(b'abcd').hexdigest()
        for name in ['/public/renamed', '/public/renamed (deleted)']:
            result, reads, _ = self.run_image(images={digest:4}, name=name)
            self.assertEqual(result, 'declared_chromium_process_present')
            self.assertTrue(reads)

    def test_same_size_other_image_is_hashed_and_cached(self):
        result, reads, _ = self.run_image()
        self.assertTrue(result['complete'])
        self.assertEqual(reads, [4])

    def test_named_chromium_and_deleted_chrome_refuse_before_open(self):
        for name in ['/a/chromium', '/a/chrome (deleted)']:
            result, reads, opened = self.run_image(name=name)
            self.assertEqual(result, 'unreviewed_chromium_image_present')
            self.assertEqual((reads, opened), ([], 0))

    def test_skipped_and_cached_images_refuse_metadata_drift(self):
        def info(size, mtime):
            return SimpleNamespace(st_mode=stat.S_IFREG | 0o755, st_size=size, st_dev=1,
                                   st_ino=2, st_mtime_ns=mtime, st_ctime_ns=4)
        result, _, _ = self.run_image(size=5, fstats=[info(5,3),info(5,5)])
        self.assertEqual(result, 'process_image_changed')
        result, _, _ = self.run_image(fstats=[info(4,3),info(4,3),info(4,3),info(4,5)])
        self.assertEqual(result, 'process_image_changed')

    def test_pid_start_change_refuses_even_for_skipped_image(self):
        before=(1000,1000,b'S',b'1',b'2'); after=(1000,1000,b'S',b'1',b'3')
        result, _, _ = self.run_image(size=5, identities=[before,after])
        self.assertEqual(result, 'process_identity_changed')

    def test_executable_link_change_refuses_even_for_skipped_image(self):
        result, _, _ = self.run_image(size=5, links=['/public/tool', '/public/chrome'])
        self.assertEqual(result, 'process_identity_changed')

    def test_candidate_budget_and_short_read_refuse(self):
        result, reads, _ = self.run_image(total_limit=3)
        self.assertEqual(result, 'process_image_total_bound')
        self.assertEqual(reads, [])
        result, _, _ = self.run_image(payload=b'ab')
        self.assertEqual(result, 'process_image_changed')


if __name__ == '__main__':
    unittest.main()
