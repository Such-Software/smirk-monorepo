"""Bounded Electrum reads with one outstanding request and no retries.

Only header subscription notifications may precede a response. They are checked
and discarded, never used as inventory or independent chain evidence.
"""
import hashlib
import json
import re
import socket
import ssl

MAX_LINE = 600000
MAX_NOTIFICATIONS = 8
MAX_NOTIFICATION_BYTES = 4096
METHODS = frozenset(('blockchain.headers.subscribe', 'blockchain.scripthash.get_balance',
                     'blockchain.scripthash.listunspent', 'blockchain.transaction.get'))
DIGEST = re.compile(r'[0-9a-f]{64}\Z')
CODES = frozenset(('fixed_electrum_read_required', 'fixed_electrum_parameters_required',
    'electrum_certificate_pin_mismatch', 'electrum_write_incomplete', 'electrum_response_incomplete',
    'electrum_response_bound_exceeded', 'electrum_invalid_json', 'electrum_duplicate_json_key',
    'electrum_nonfinite_json', 'electrum_response_binding_invalid', 'electrum_server_error_invalid',
    'electrum_notification_invalid', 'electrum_notification_bound_exceeded'))


class Refusal(Exception):
    pass


def need(value, code):
    if not value:
        raise Refusal(code)


def public_cause(error):
    if type(error) is Refusal and len(error.args) == 1:
        code = error.args[0]
        if type(code) is str and (code in CODES or re.fullmatch(r'electrum_server_error_code_-?[0-9]{1,10}', code)):
            return code
    return 'electrum_transport_refused'


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


def decode(raw):
    def pairs(values):
        result = {}
        for key, value in values:
            need(key not in result, 'electrum_duplicate_json_key')
            result[key] = value
        return result
    def nonfinite(_):
        raise Refusal('electrum_nonfinite_json')
    try:
        return json.loads(raw, object_pairs_hook=pairs, parse_constant=nonfinite)
    except (ValueError, UnicodeError, RecursionError):
        raise Refusal('electrum_invalid_json') from None


class Electrum:
    def __init__(self, endpoint, budget, guard):
        self.endpoint, self.budget, self.guard = endpoint, budget, guard
        self.stream, self.sequence, self.buffer = None, 0, bytearray()
        self.notifications, self.notification_bytes, self.subscribed = 0, 0, False

    def __enter__(self):
        self.guard()
        raw = socket.create_connection((self.endpoint['host'], self.endpoint['port']), timeout=self.budget.check())
        try:
            self.stream = ssl.create_default_context().wrap_socket(raw, server_hostname=self.endpoint['host'])
            need(hashlib.sha256(self.stream.getpeercert(binary_form=True)).hexdigest() == self.endpoint['certificate_sha256'],
                 'electrum_certificate_pin_mismatch')
            self.guard()
            self.budget.check()
            return self
        except BaseException:
            (self.stream or raw).close()
            raise

    def _send(self, data):
        offset = 0
        while offset < len(data):
            self.guard()
            self.stream.settimeout(self.budget.check())
            count = self.stream.send(data[offset:])
            need(type(count) is int and 0 < count <= len(data)-offset, 'electrum_write_incomplete')
            self.budget.add(data[offset:offset+count])
            offset += count

    def _line(self):
        while b'\n' not in self.buffer:
            self.guard()
            self.stream.settimeout(self.budget.check())
            data = self.stream.recv(min(4096, MAX_LINE+1-len(self.buffer)))
            need(data, 'electrum_response_incomplete')
            self.budget.add(data)
            self.buffer.extend(data)
            need(len(self.buffer) <= MAX_LINE, 'electrum_response_bound_exceeded')
        self.guard()
        self.budget.check()
        line, _, tail = self.buffer.partition(b'\n')
        self.buffer = bytearray(tail)
        return bytes(line)

    def _notification(self, value, size):
        need(self.subscribed and set(value) == {'jsonrpc', 'method', 'params'}
             and value['jsonrpc'] == '2.0' and value['method'] == 'blockchain.headers.subscribe',
             'electrum_notification_invalid')
        params = value['params']
        need(type(params) is list and len(params) == 1 and type(params[0]) is dict
             and set(params[0]) == {'height', 'hex'}, 'electrum_notification_invalid')
        header = params[0]
        need(type(header['height']) is int and 0 < header['height'] < 2**53
             and type(header['hex']) is str and re.fullmatch(r'[0-9a-fA-F]{160}', header['hex']),
             'electrum_notification_invalid')
        self.notifications += 1
        self.notification_bytes += size
        need(self.notifications <= MAX_NOTIFICATIONS and self.notification_bytes <= MAX_NOTIFICATION_BYTES,
             'electrum_notification_bound_exceeded')

    def request(self, method, params):
        need(method in METHODS, 'fixed_electrum_read_required')
        need(type(params) is list, 'fixed_electrum_parameters_required')
        if method == 'blockchain.headers.subscribe':
            need(params == [], 'fixed_electrum_parameters_required')
        else:
            need(len(params) == (2 if method == 'blockchain.transaction.get' else 1)
                 and type(params[0]) is str and DIGEST.fullmatch(params[0]), 'fixed_electrum_parameters_required')
            if method == 'blockchain.transaction.get':
                need(params[1] is False, 'fixed_electrum_parameters_required')
        self.guard()
        self.budget.call()
        self.sequence += 1
        self._send(canonical({'jsonrpc': '2.0', 'id': self.sequence, 'method': method, 'params': params})+b'\n')
        if method == 'blockchain.headers.subscribe':
            self.subscribed = True
        while True:
            line = self._line()
            value = decode(line)
            need(type(value) is dict, 'electrum_response_binding_invalid')
            if 'id' not in value:
                self._notification(value, len(line)+1)
                continue
            need(type(value['id']) is int and value['id'] == self.sequence
                 and value.get('jsonrpc', '2.0') == '2.0'
                 and not set(value)-{'jsonrpc', 'id', 'result', 'error'}, 'electrum_response_binding_invalid')
            if value.get('error') is not None:
                error = value['error']
                need(type(error) is dict and type(error.get('code')) is int
                     and -(2**31) <= error['code'] < 2**31 and value.get('result') is None,
                     'electrum_server_error_invalid')
                raise Refusal('electrum_server_error_code_'+str(error['code']))
            need('result' in value, 'electrum_response_binding_invalid')
            self.guard()
            self.budget.check()
            return value['result']

    def __exit__(self, *_):
        if self.stream is not None:
            self.stream.close()
