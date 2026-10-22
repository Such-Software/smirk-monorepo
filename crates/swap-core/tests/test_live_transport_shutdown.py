"""Fundless shutdown properties, including a real blocked socket reader."""
import errno
import socket
import threading
import time
import unittest
from types import SimpleNamespace
from live_transport_peer import stop_transport, TransportShutdownError


class FinishedThread:
    def is_alive(self):
        return False

    def join(self, timeout=None):
        pass


class Reader(threading.Thread):
    def __init__(self, late=False):
        super().__init__(daemon=True)
        self.delay_event = threading.Event()
        self._resub_timer = None
        self.ws = None
        self.ready = threading.Event()
        self.late = late
        self.local, self.remote = socket.socketpair()

    def cancelResubscribe(self):
        if self._resub_timer is not None:
            self._resub_timer.cancel()
            self._resub_timer = None

    def run(self):
        if self.late:
            self.delay_event.wait()
            time.sleep(0.03)  # Model run_forever creating a socket after stop's first snapshot.
        self.ws = SimpleNamespace(sock=SimpleNamespace(sock=self.local, connected=False),
                                  keep_running=True, ping_thread=None)
        self.ready.set()
        try:
            self.local.recv(1)
        finally:
            self.local.close()

    def dispose(self):
        self.remote.close()
        self.join(timeout=1)
        self.local.close()


class Client:
    def __init__(self, relay):
        self.abort_event = threading.Event()
        self._stop_event = threading.Event()
        self._publish_wake = threading.Event()
        self._publisher = FinishedThread()
        self.relays = [relay]

    def stop(self):
        self._stop_event.set()
        self._publish_wake.set()
        for relay in self.relays:
            relay.delay_event.set()
            relay.cancelResubscribe()
            app = relay.ws
            if app is not None:
                app.keep_running = False
                # Match websocket-client's early close return in the closing state.
                if app.sock is not None and app.sock.connected:
                    app.sock.sock.shutdown(socket.SHUT_RDWR)
                app.sock = None

    def join(self, timeout=None):
        for relay in self.relays:
            relay.join(timeout=timeout)
        self._publisher.join(timeout=timeout)


class ShutdownTests(unittest.TestCase):
    def test_closing_socket_reader_is_woken_and_joined(self):
        reader = Reader()
        client = Client(reader)
        reader.start()
        self.assertTrue(reader.ready.wait(1))
        try:
            stop_transport(client, timeout=0.5)
            self.assertFalse(reader.is_alive())
            self.assertTrue(client.abort_event.is_set())
            self.assertTrue(client._stop_event.is_set())
        finally:
            reader.dispose()

    def test_socket_created_after_initial_stop_is_still_woken(self):
        reader = Reader(late=True)
        client = Client(reader)
        reader.start()
        try:
            stop_transport(client, timeout=0.5)
            self.assertTrue(reader.ready.is_set())
            self.assertFalse(reader.is_alive())
        finally:
            reader.dispose()

    def test_destructive_close_waits_for_reader_and_cancellation(self):
        cancelled = threading.Event()
        close_while_reading = []

        class TeardownReader(Reader):
            def cancelResubscribe(self):
                cancelled.set()

            def run(self):
                self.ws = SimpleNamespace(sock=SimpleNamespace(sock=self.local, connected=False),
                                          keep_running=True, ping_thread=None)
                self.ready.set()
                try:
                    self.local.recv(1)
                    # Hold final reader teardown behind cancellation so the
                    # close-before-join interleaving is deterministic.
                    cancelled.wait()
                finally:
                    self.local.close()

        reader = TeardownReader()
        client = Client(reader)
        upstream_stop = client.stop

        def destructive_stop():
            close_while_reading.append(reader.is_alive())
            upstream_stop()

        client.stop = destructive_stop
        reader.start()
        self.assertTrue(reader.ready.wait(1))
        try:
            stop_transport(client, timeout=0.5)
            self.assertFalse(reader.is_alive())
            self.assertTrue(close_while_reading)
            self.assertFalse(any(close_while_reading))
        finally:
            cancelled.set()
            reader.dispose()

    def test_ping_wait_is_signalled_before_reader_teardown(self):
        reader = Reader()
        client = Client(reader)
        reader.start()
        self.assertTrue(reader.ready.wait(1))
        stop_ping = threading.Event()
        ping = threading.Thread(target=stop_ping.wait, daemon=True)
        reader.ws.stop_ping = stop_ping
        reader.ws.ping_thread = ping
        ping.start()
        try:
            stop_transport(client, timeout=0.5)
            self.assertTrue(stop_ping.is_set())
            self.assertFalse(ping.is_alive())
        finally:
            stop_ping.set()
            ping.join(timeout=1)
            reader.dispose()

    def test_live_owned_thread_refuses_at_one_deadline(self):
        reader = Reader()
        client = Client(reader)
        reader.start()
        self.assertTrue(reader.ready.wait(1))
        release = threading.Event()
        publisher = threading.Thread(target=release.wait, daemon=True)
        publisher.start()
        client._publisher = publisher
        started = time.monotonic()
        try:
            with self.assertRaises(TransportShutdownError) as refusal:
                stop_transport(client, timeout=0.05)
            self.assertEqual(refusal.exception.code, 'transport_threads_alive')
            self.assertTrue(publisher.is_alive())
            self.assertLess(time.monotonic() - started, 0.5)
        finally:
            release.set()
            publisher.join(timeout=1)
            reader.dispose()

    def test_running_timer_with_cleared_owner_reference_still_refuses(self):
        reader = Reader()
        client = Client(reader)
        reader.start()
        self.assertTrue(reader.ready.wait(1))
        entered = threading.Event()
        release = threading.Event()
        def callback():
            reader._resub_timer = None
            entered.set()
            release.wait()
        timer = threading.Timer(0, callback)
        reader._resub_timer = timer
        timer.start()
        self.assertTrue(entered.wait(1))
        try:
            with self.assertRaises(TransportShutdownError) as refusal:
                stop_transport(client, timeout=0.05)
            self.assertEqual(refusal.exception.code, 'transport_threads_alive')
            self.assertTrue(timer.is_alive())
        finally:
            release.set()
            timer.join(timeout=1)
            reader.dispose()

    def test_blocking_stop_cannot_escape_deadline(self):
        reader = Reader()
        client = Client(reader)
        reader.start()
        self.assertTrue(reader.ready.wait(1))
        release = threading.Event()
        stopped = threading.Event()
        def blocked_stop():
            release.wait()
            stopped.set()
        client.stop = blocked_stop
        started = time.monotonic()
        try:
            with self.assertRaises(TransportShutdownError):
                stop_transport(client, timeout=0.05)
            self.assertLess(time.monotonic() - started, 0.5)
        finally:
            release.set()
            self.assertTrue(stopped.wait(1))
            reader.dispose()

    def test_cancellation_lock_wait_runs_inside_deadline(self):
        reader = Reader()
        client = Client(reader)
        reader.start()
        self.assertTrue(reader.ready.wait(1))
        release = threading.Event()
        cancelled = threading.Event()
        def blocked_cancel():
            release.wait()
            cancelled.set()
        reader.cancelResubscribe = blocked_cancel
        started = time.monotonic()
        try:
            with self.assertRaises(TransportShutdownError):
                stop_transport(client, timeout=0.05)
            self.assertLess(time.monotonic() - started, 0.5)
        finally:
            release.set()
            self.assertTrue(cancelled.wait(1))
            reader.dispose()

    def test_stop_exception_retains_known_cause_class(self):
        reader = Reader()
        client = Client(reader)
        reader.start()
        self.assertTrue(reader.ready.wait(1))
        def broken_stop():
            raise TypeError('not public diagnostics')
        client.stop = broken_stop
        try:
            with self.assertRaises(TransportShutdownError) as refusal:
                stop_transport(client, timeout=0.5)
            self.assertEqual(refusal.exception.code, 'transport_stop_failed')
            self.assertEqual(refusal.exception.cause_class, 'TypeError')
        finally:
            reader.dispose()

    def test_socket_wakeup_failure_retains_numeric_cause(self):
        class BrokenSocket:
            def shutdown(self, _):
                raise OSError(errno.EIO, 'not public diagnostics')
        class Relay(FinishedThread):
            delay_event = threading.Event()
            _resub_timer = None
            def cancelResubscribe(self):
                pass
        for number in (errno.EIO, None):
            relay = Relay()
            broken = BrokenSocket()
            if number is None:
                def shutdown(_):
                    raise OSError('not public diagnostics')
                broken.shutdown = shutdown
            relay.ws = SimpleNamespace(sock=SimpleNamespace(sock=broken, connected=False),
                                       keep_running=True, ping_thread=None)
            client = Client(relay)
            with self.assertRaises(TransportShutdownError) as refusal:
                stop_transport(client, timeout=0.05)
            self.assertEqual(refusal.exception.code, 'transport_socket_shutdown_failed')
            self.assertEqual(refusal.exception.error_number, number)


if __name__ == '__main__':
    unittest.main()
