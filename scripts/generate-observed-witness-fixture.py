#!/usr/bin/env python3
"""Generate public BIP143 vectors using a reviewed BasicSwap source checkout."""
import hashlib
import importlib
import io
import json
from pathlib import Path
import sys

reference = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(reference))
script = importlib.import_module('basicswap.contrib.test_framework.script')
messages = importlib.import_module('basicswap.contrib.test_framework.messages')
pub1 = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
pub2 = '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'
# Public test scripts only; no wallet or service is accessed.
witness_script = bytes.fromhex('5221' + pub1 + '21' + pub2 + '52ae')
base = '0200000001' + '11' * 32 + '020000000001004000'
outputs = '02a086010000000000160014' + '22' * 20 + '8813000000000000160014' + '33' * 20
rows = []
for suffix in [outputs, '00']:
    raw = bytes.fromhex(base + suffix + '00000000')
    tx = messages.CTransaction()
    tx.deserialize(io.BytesIO(raw))
    digests = [script.SegwitV0SignatureHash(witness_script, tx, 0, flag, 110000) for flag in range(256)]
    rows.append({'transactionHex': raw.hex(), 'witnessScriptHex': witness_script.hex(),
                 'prevoutAmount': 110000, 'all256HashesSha256': hashlib.sha256(b''.join(digests)).hexdigest(),
                 'standardHashes': {str(flag): digests[flag].hex() for flag in [1, 2, 3, 129, 130, 131]}})
inputs = ['basicswap/contrib/test_framework/script.py', 'basicswap/contrib/test_framework/messages.py', 'basicswap/util/crypto.py']
result = {'schema': 1, 'oracle': 'BasicSwap Bitcoin Core-derived SegwitV0SignatureHash',
          'oracleSourceSha256': {p: hashlib.sha256((reference / p).read_bytes()).hexdigest() for p in inputs},
          'scope': 'Synthetic signature-hash differential only, not Litecoin consensus or chain execution.', 'vectors': rows}
out = Path(__file__).resolve().parents[1] / 'crates/swap-core/tests/fixtures/observed-witness/bip143.json'
out.write_text(json.dumps(result, indent=2, sort_keys=True) + '\n')
print('Wrote synthetic observed-witness BIP143 vectors.')
