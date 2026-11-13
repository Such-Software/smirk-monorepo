import importlib.util
import json
import os
from pathlib import Path
import stat
import struct
import unittest
from types import SimpleNamespace
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('reader', Path(__file__).resolve().parents[1] / 'stock-hidden-tty-reader.py')
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)


class ReaderTests(unittest.TestCase):
    def fixture(self, payload, *, restore_failure=False, flush_failure=False, write_failure=False):
        self.output = bytearray()
        self.buffers = []
        self.enterContext(patch.object(r.sys, 'argv', ['stock-hidden-tty-reader.py']))
        self.enterContext(patch.object(r.resource, 'setrlimit'))
        self.enterContext(patch.object(r.os, 'isatty', return_value=True))
        self.enterContext(patch.object(r.os, 'fstat', side_effect=lambda fd: SimpleNamespace(st_mode=stat.S_IFCHR if fd == 3 else stat.S_IFIFO)))
        self.enterContext(patch.object(r.os, 'set_blocking'))
        self.enterContext(patch.object(r.termios, 'tcgetattr', side_effect=lambda _: [0, 0, 0, r.termios.ECHO, 0, 0, []]))
        count = 0
        def restore(*_):
            nonlocal count
            count += 1
            if restore_failure and count > 1:
                raise OSError(5, 'withheld')
        self.enterContext(patch.object(r.termios, 'tcsetattr', side_effect=restore))
        self.enterContext(patch.object(r.termios, 'tcflush', side_effect=OSError(5, 'withheld') if flush_failure else None))
        self.enterContext(patch.object(r.signal, 'signal', return_value=r.signal.SIG_DFL))
        self.enterContext(patch.object(r.select, 'select', side_effect=lambda readers, writers, *_: (readers, writers, [])))
        values = iter(bytes([c]) for c in payload)
        self.enterContext(patch.object(r.os, 'read', side_effect=lambda *_: next(values, b'')))
        def write(fd, value):
            if fd == 1:
                if write_failure:
                    raise BrokenPipeError(32, 'withheld')
                self.output.extend(value)
            return len(value)
        self.enterContext(patch.object(r.os, 'write', side_effect=write))
        original_wipe = r.wipe
        def wipe(value):
            self.buffers.append(value)
            original_wipe(value)
        self.enterContext(patch.object(r, 'wipe', side_effect=wipe))

    def test_short_unicode_uses_only_private_frame_and_wipes_owned_buffers(self):
        payload = 'x\u03bb'.encode()
        self.fixture(payload + b'\n')
        r.run()
        self.assertEqual(self.output, struct.pack('>I', len(payload)) + payload)
        self.assertTrue(self.buffers)
        self.assertTrue(all(not any(b) for b in self.buffers))

    def test_empty_input_keeps_primary_and_reports_restore_failure(self):
        self.fixture(b'\n', restore_failure=True)
        with self.assertRaises(r.Refusal) as caught:
            r.run()
        self.assertEqual(caught.exception.cause, 'stock_hidden_input_empty')
        self.assertTrue(any(item['cause'] == 'stock_hidden_tty_restore_unknown' for item in caught.exception.cleanup))
        self.assertFalse(self.output)
        self.assertTrue(all(not any(b) for b in self.buffers))

    def test_cleanup_failure_after_good_input_prevents_secret_frame(self):
        self.fixture(b'fixture\n', flush_failure=True)
        with self.assertRaises(r.Refusal) as caught:
            r.run()
        self.assertEqual(caught.exception.cause, 'stock_hidden_tty_flush_unknown')
        self.assertTrue(caught.exception.cleanup)
        self.assertFalse(self.output)

    def test_invalid_utf8_is_fixed_refusal_without_output(self):
        self.fixture(b'\xff\n')
        with self.assertRaises(r.Refusal) as caught:
            r.run()
        self.assertEqual(caught.exception.cause, 'stock_hidden_input_utf8')
        self.assertFalse(self.output)

    def test_overflow_is_fixed_refusal_and_flushes_before_echo_restore(self):
        self.fixture(b'x' * 1025 + b'\n')
        with self.assertRaises(r.Refusal) as caught:
            r.run()
        self.assertEqual(caught.exception.cause, 'stock_hidden_input_bound')
        r.termios.tcflush.assert_called_once()
        self.assertFalse(self.output)

    def test_private_write_failure_reports_errno_and_wipes(self):
        self.fixture(b'fixture\n', write_failure=True)
        with self.assertRaises(r.Refusal) as caught:
            r.run()
        self.assertEqual(caught.exception.cause, 'stock_hidden_output_failed')
        self.assertEqual(caught.exception.native_errno, 32)
        self.assertTrue(all(not any(b) for b in self.buffers))

    def test_diagnostic_has_no_exception_text_or_secret(self):
        values = []
        failure = r.Refusal('stock_hidden_input_empty', None, [{'cause': 'stock_hidden_tty_restore_unknown', 'nativeErrno': 5}])
        with patch.object(r.os, 'write', side_effect=lambda fd, value: values.append((fd, value)) or len(value)):
            r.report(failure)
        self.assertEqual(len(values), 1)
        self.assertEqual(values[0][0], 2)
        value = json.loads(values[0][1])
        self.assertEqual(set(value), {'schema', 'kind', 'cause', 'nativeErrno', 'cleanupFailed', 'cleanup'})
        self.assertTrue(value['cleanupFailed'])
        self.assertLess(len(values[0][1]), 1024)
        self.assertEqual(r.mapped(ValueError('synthetic private canary'), 'stock_hidden_reader_failure').cause, 'stock_hidden_reader_failure')


if __name__ == '__main__':
    unittest.main()
