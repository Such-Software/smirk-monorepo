#!/usr/bin/python3
"""One bounded native password read; stdout is an inherited private pipe."""
import json
import os
import resource
import select
import signal
import stat
import struct
import sys
import termios
import time


class Refusal(Exception):
    def __init__(self, cause, native_errno=None, cleanup=()):
        super().__init__(cause)
        self.cause, self.native_errno, self.cleanup = cause, native_errno, tuple(cleanup)


def need(value, cause):
    if not value:
        raise Refusal(cause)


def mapped(error, cause):
    if isinstance(error, Refusal):
        return error
    if isinstance(error, (KeyboardInterrupt, SystemExit)):
        return Refusal('stock_hidden_input_canceled')
    number = error.errno if isinstance(error, OSError) else (
        error.args[0] if type(error) is termios.error and error.args else None)
    return Refusal(cause, number if type(number) is int else None)


def wipe(value):
    value[:] = b'\0' * len(value)


def run():
    value, frame = bytearray(), bytearray()
    old, prior, primary, cleanup = None, None, None, []
    stage = 'stock_hidden_core_limit_failed'
    try:
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        stage = 'stock_hidden_arguments'
        need(len(sys.argv) == 1, stage)
        stage = 'stock_hidden_tty_unavailable'
        need(os.isatty(3) and stat.S_ISCHR(os.fstat(3).st_mode), stage)
        stage = 'stock_private_auth_channel_required'
        output = os.fstat(1)
        need(stat.S_ISSOCK(output.st_mode) or stat.S_ISFIFO(output.st_mode), stage)
        stage = 'stock_hidden_tty_unavailable'
        old = termios.tcgetattr(3)
        hidden = termios.tcgetattr(3)
        hidden[3] &= ~termios.ECHO
        prior = signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(Refusal('stock_hidden_input_canceled')))
        termios.tcsetattr(3, termios.TCSANOW, hidden)
        stage = 'stock_hidden_input_unavailable'
        os.write(3, b'Stock UI password: ')
        end = time.monotonic() + 60
        while True:
            left = end - time.monotonic()
            need(left > 0, 'stock_hidden_input_timeout')
            ready, _, _ = select.select([3], [], [], left)
            need(bool(ready), 'stock_hidden_input_timeout')
            part = os.read(3, 1)
            need(bool(part), 'stock_hidden_input_unavailable')
            if part in (b'\n', b'\r'):
                break
            value.extend(part)
            need(len(value) <= 1024, 'stock_hidden_input_bound')
        need(bool(value), 'stock_hidden_input_empty')
        try:
            value.decode('utf-8')
        except UnicodeError:
            raise Refusal('stock_hidden_input_utf8') from None
    except BaseException as error:
        primary = mapped(error, stage)
    finally:
        if old is not None:
            for cause, action in (
                ('stock_hidden_tty_flush_unknown', lambda: termios.tcflush(3, termios.TCIFLUSH)),
                ('stock_hidden_tty_restore_unknown', lambda: termios.tcsetattr(3, termios.TCSANOW, old)),
            ):
                try:
                    action()
                except BaseException as error:
                    failure = mapped(error, cause)
                    cleanup.append({'cause': failure.cause, 'nativeErrno': failure.native_errno})
        if prior is not None:
            try:
                signal.signal(signal.SIGTERM, prior)
            except BaseException as error:
                failure = mapped(error, 'stock_hidden_signal_restore_unknown')
                cleanup.append({'cause': failure.cause, 'nativeErrno': failure.native_errno})
    try:
        if primary is not None or cleanup:
            if primary is None:
                primary = Refusal(cleanup[0]['cause'], cleanup[0]['nativeErrno'])
            raise Refusal(primary.cause, primary.native_errno, cleanup) from None
        frame.extend(struct.pack('>I', len(value)))
        frame.extend(value)
        stage = 'stock_hidden_output_failed'
        os.set_blocking(1, False)
        end, offset = time.monotonic() + 2, 0
        while offset < len(frame):
            left = end - time.monotonic()
            need(left > 0, 'stock_hidden_output_timeout')
            _, ready, _ = select.select([], [1], [], left)
            need(bool(ready), 'stock_hidden_output_timeout')
            try:
                count = os.write(1, memoryview(frame)[offset:])
            except BlockingIOError:
                continue
            need(count > 0, stage)
            offset += count
    except BaseException as error:
        raise mapped(error, stage) from None
    finally:
        wipe(value)
        wipe(frame)


def report(error):
    failure = mapped(error, 'stock_hidden_reader_failure')
    diagnostic = {'schema': 1, 'kind': 'stock-hidden-input-refused',
                  'cause': failure.cause, 'nativeErrno': failure.native_errno,
                  'cleanupFailed': bool(failure.cleanup), 'cleanup': list(failure.cleanup)}
    try:
        os.write(2, (json.dumps(diagnostic, sort_keys=True, separators=(',', ':')) + '\n').encode('ascii'))
    except BaseException:
        pass


if __name__ == '__main__':
    try:
        run()
    except BaseException as error:
        report(error)
        raise SystemExit(1) from None
