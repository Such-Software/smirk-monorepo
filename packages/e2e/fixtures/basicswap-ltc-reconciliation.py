"""Pure bounded LTC transaction and inclusion projections for settlement E2E.

Raw transactions, scripts and witness stacks are in-memory inputs only. Decoded
objects are internal intermediate values and must never be logged or persisted;
only project_ltc and merkle_inclusion return public evidence projections.

Callers own authenticated source, exact bid/offer/destination and chain-context
bindings. This module grants no custody or financial authority, performs no I/O,
and never promotes a local destination or peer terminal state to settlement.
"""
import hashlib
import json
import re
HEX = re.compile('[0-9a-f]{64}\\Z')
MAX_RAW = 262144
MAX_INPUTS = 64
MAX_OUTPUTS = 128
MONEY = 84000000 * 100000000
LTC_TYPES = {7: 'XMR_SWAP_A_LOCK', 8: 'XMR_SWAP_A_LOCK_SPEND', 9: 'XMR_SWAP_A_LOCK_REFUND', 10: 'XMR_SWAP_A_LOCK_REFUND_SPEND', 11: 'XMR_SWAP_A_LOCK_REFUND_SWIPE'}

class Refusal(Exception):
    pass

def need(ok, code):
    if not ok:
        raise Refusal(code)

def integer(v, low=0, high=2 ** 53 - 1):
    need(type(v) is int and low <= v <= high, 'invalid_public_integer')
    return v

def txid(v):
    if isinstance(v, bytes):
        v = v.hex()
    need(isinstance(v, str) and HEX.fullmatch(v), 'invalid_public_txid')
    return v

def sha(b):
    return hashlib.sha256(b).hexdigest()

def dh(b):
    return hashlib.sha256(hashlib.sha256(b).digest()).digest()

def decode_json(raw):

    def pairs(items):
        out = {}
        for k, v in items:
            need(k not in out, 'duplicate_json_field')
            out[k] = v
        return out
    need(isinstance(raw, (str, bytes)) and len(raw) <= MAX_RAW * 2, 'bounded_json_required')
    try:
        return json.loads(raw, object_pairs_hook=pairs, parse_constant=lambda _: (_ for _ in ()).throw(Refusal('nonfinite_json')))
    except (ValueError, UnicodeError):
        raise Refusal('invalid_json') from None

class Cursor:

    def __init__(self, b):
        self.b = b
        self.i = 0

    def read(self, n):
        need(0 <= n <= len(self.b) - self.i, 'truncated_transaction')
        b = self.b[self.i:self.i + n]
        self.i += n
        return b

    def number(self, n):
        return int.from_bytes(self.read(n), 'little')

    def compact(self, maximum):
        n = self.number(1)
        if n >= 253:
            width = {253: 2, 254: 4, 255: 8}[n]
            v = self.number(width)
            need(v >= {253: 253, 254: 65536, 255: 2 ** 32}[n], 'noncanonical_compact_size')
            n = v
        need(n <= maximum, 'transaction_component_bound')
        return n

    def vector(self, maximum):
        return self.read(self.compact(maximum))

def compact(n):
    if n < 253:
        return bytes([n])
    if n <= 65535:
        return b'\xfd' + n.to_bytes(2, 'little')
    return b'\xfe' + n.to_bytes(4, 'little')

def decode_ltc(raw_hex, expected):
    """Bounded ordinary legacy/SegWit Litecoin decoder. MWEB/flags refuse.

    Mirrors standard serialization in pinned CTransaction, with explicit bounds
    before allocations and reads. Raw scripts/witnesses stay in memory only.
    """
    txid(expected)
    need(isinstance(raw_hex, str) and 20 <= len(raw_hex) <= MAX_RAW * 2 and (len(raw_hex) % 2 == 0) and re.fullmatch('[0-9a-fA-F]+', raw_hex), 'bounded_raw_transaction_required')
    raw = bytes.fromhex(raw_hex)
    c = Cursor(raw)
    version = c.read(4)
    need(int.from_bytes(version, 'little') in (1, 2), 'unsupported_ltc_transaction_version')
    witness = False
    if raw[c.i] == 0:
        need(c.read(2) == b'\x00\x01', 'unsupported_transaction_flags')
        witness = True
    nin = c.compact(MAX_INPUTS)
    need(nin > 0, 'empty_transaction_inputs')
    inputs = []
    serialized_inputs = []
    for _ in range(nin):
        start = c.i
        previous = c.read(32)[::-1].hex()
        index = c.number(4)
        c.vector(10000)
        c.read(4)
        inputs.append((previous, index))
        serialized_inputs.append(raw[start:c.i])
    need(len(set(inputs)) == len(inputs), 'duplicate_transaction_input')
    nout = c.compact(MAX_OUTPUTS)
    need(nout > 0, 'empty_transaction_outputs')
    outputs = []
    serialized_outputs = []
    for _ in range(nout):
        start = c.i
        value = c.number(8)
        integer(value, 0, MONEY)
        script = c.vector(10000)
        outputs.append((value, script))
        serialized_outputs.append(raw[start:c.i])
    need(sum((x[0] for x in outputs)) <= MONEY, 'transaction_output_sum_bound')
    any_witness = False
    if witness:
        for _ in inputs:
            count = c.compact(100)
            any_witness |= count > 0
            for _ in range(count):
                c.vector(10000)
        need(any_witness, 'superfluous_witness_encoding')
    locktime = c.read(4)
    need(c.i == len(raw), 'trailing_transaction_bytes')
    stripped = version + compact(nin) + b''.join(serialized_inputs) + compact(nout) + b''.join(serialized_outputs) + locktime
    need(dh(stripped)[::-1].hex() == expected, 'transaction_hash_mismatch')
    weight = len(stripped) * 3 + len(raw)
    return {'txid': expected, 'inputs': inputs, 'outputs': outputs, 'vsize': (weight + 3) // 4}

def ltc_fee(tx, previous):
    total = 0
    for identifier, index in tx['inputs']:
        need(identifier != '0' * 64, 'coinbase_fee_unknown')
        need(identifier in previous, 'previous_transaction_unavailable')
        prev = previous[identifier]
        need(prev['txid'] == identifier and index < len(prev['outputs']), 'previous_output_unavailable')
        total += prev['outputs'][index][0]
        need(total <= MONEY, 'transaction_input_sum_bound')
    fee = total - sum((x[0] for x in tx['outputs']))
    need(fee >= 0, 'negative_transaction_fee')
    return fee

def verify_header_pow(header):
    """Verify one 80-byte Litecoin scrypt header, not chainwork or membership."""
    need(isinstance(header, bytes) and len(header) == 80, 'exact_ltc_header_required')
    bits = int.from_bytes(header[72:76], 'little')
    exponent = bits >> 24
    mantissa = bits & 0x7fffff
    need(not bits & 0x800000 and 3 <= exponent <= 30 and (mantissa > 0), 'invalid_ltc_pow_target')
    target = mantissa << 8 * (exponent - 3)
    pow_limit = 0x0fffff << (8 * (0x1e - 3))
    need(target <= pow_limit, 'ltc_pow_limit_exceeded')
    value = int.from_bytes(hashlib.scrypt(header, salt=header, n=1024, r=1, p=1, dklen=32), 'little')
    need(value <= target, 'ltc_header_pow_invalid')
    return {'header_sha256d': dh(header)[::-1].hex(), 'pow': 'litecoin_scrypt', 'chainwork_verified': False}

def merkle_inclusion(identifier, proof, header_hex, height, tip_height):
    txid(identifier)
    integer(height, 1)
    integer(tip_height, height)
    need(isinstance(proof, dict) and integer(proof.get('block_height'), 1) == height, 'merkle_height_mismatch')
    branch = proof.get('merkle')
    need(isinstance(branch, list) and len(branch) <= 32, 'bounded_merkle_branch_required')
    pos = integer(proof.get('pos'), 0, (1 << len(branch)) - 1)
    need(isinstance(header_hex, str) and re.fullmatch('[0-9a-fA-F]{160}', header_hex), 'exact_ltc_header_required')
    header = bytes.fromhex(header_hex)
    root = bytes.fromhex(identifier)[::-1]
    duplicated_right_levels = []
    for level, sibling in enumerate(branch):
        sibling = bytes.fromhex(txid(sibling))[::-1]
        if sibling == root:
            # Litecoin duplicates an unpaired rightmost node. A branch alone
            # cannot distinguish that padding from an explicit duplicate pair.
            # An equal left sibling cannot be rightmost-node padding.
            need(not pos & 1, 'duplicate_left_merkle_sibling')
            duplicated_right_levels.append(level)
        root = dh(sibling + root if pos & 1 else root + sibling)
        pos >>= 1
    need(root == header[36:68], 'merkle_root_mismatch')
    verify_header_pow(header)
    return {'status': 'merkle_and_scrypt_pow_verified', 'height': height, 'header_sha256d': dh(header)[::-1].hex(), 'confirmations_from_reviewed_server_tip': tip_height - height + 1, 'duplicated_right_levels': duplicated_right_levels, 'merkle_tree_shape_independently_verified': False, 'chainwork_verified': False, 'canonical_chain_independently_verified': False}

def project_ltc(kind, tx, previous, destination, *, trade_amount_atoms, lock_outpoint=None):
    """Project values only; supplied destination binding is the caller's assertion."""
    integer(trade_amount_atoms, 1, MONEY)
    need(type(kind) is int and kind in LTC_TYPES, 'unsupported_ltc_transaction_type')
    if lock_outpoint is not None:
        need(isinstance(lock_outpoint, tuple) and len(lock_outpoint) == 2, 'invalid_lock_outpoint')
        txid(lock_outpoint[0])
        integer(lock_outpoint[1], 0, MAX_OUTPUTS - 1)
    need(isinstance(destination, bytes) and len(destination) == 20, 'exact_public_destination_required')
    expected_script = b'\x00\x14' + destination
    matched = [n for n, (value, script) in enumerate(tx['outputs']) if script == expected_script]
    missing = any((identifier not in previous for identifier, _ in tx['inputs']))
    fee = None if missing else ltc_fee(tx, previous)
    out = {'type': LTC_TYPES[kind], 'txid': tx['txid'], 'input_count': len(tx['inputs']), 'output_count': len(tx['outputs']), 'fee_atoms': None if fee is None else str(fee), 'fee_status': 'unknown_missing_previous_transaction' if missing else 'decoded_input_minus_output', 'vsize': tx['vsize'], 'fee_rate_atoms_per_kb_ceiling': None if fee is None else (fee * 1000 + tx['vsize'] - 1) // tx['vsize'], 'output_total_atoms': str(sum((v for v, _ in tx['outputs']))), 'destination_sha256': sha(destination), 'destination_match_output_indexes': matched, 'destination_received_atoms': str(sum((tx['outputs'][n][0] for n in matched))), 'destination_binding': 'caller-supplied intended public pubkey hash; wallet ownership not independently proved', 'settlement_verified': False}
    if kind == 7:
        out['trade_amount_output_indexes'] = [n for n, (v, _) in enumerate(tx['outputs']) if v == trade_amount_atoms]
        out['contract_script_verified'] = False
    if kind == 8:
        out['spends_bound_lock_outpoint'] = None if lock_outpoint is None else lock_outpoint in tx['inputs']
        out['redemption_matches_intended_destination'] = bool(matched)
    return out
