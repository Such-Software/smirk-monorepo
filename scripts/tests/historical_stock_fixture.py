"""Materialize a bounded inert historical source closure without changing its pins."""
import atexit
import hashlib
import json
from pathlib import Path
import tempfile

ROOT=Path(__file__).resolve().parents[2]
FIXTURE=Path(__file__).resolve().parent/'fixtures/historical-stock-maker'
PINS = {'scripts/prepare-basicswap-messaging.py': 'e19b044fcce320cc3991db9da7b3b7fff761cc6e3c23159006c0576ca52020db',
 'scripts/recover-basicswap-stock-offer.py': '656662aa8b899ff8851427e944b48d0018964e043f112eb6e7bef1054d49f5eb',
 'scripts/control-basicswap-stock-maker.py': '1e4d3a133421ed110377804dfeb7a8816d7e7dfdfb271055c9e26252c6b6735d',
 'scripts/control-basicswap-stock-taker.py': '7bcd9c743dd3ec4b2b7359a986fcc63433fb776b3deb9e7b85ab7096b76bafb1',
 'scripts/retire-basicswap-unstarted-case.py': '333c5c6d4323557b79ac04a0a383fc74b62a68fa913f7c13363e42a7c7a939f2',
 'scripts/archive-basicswap-completed-case.py': 'b9036d03e2454d7f26f16ac2d240c8c17643afbf4b54e53d8d1144cb91a5e1c5',
 'scripts/observe-basicswap-wallet-inventory.py': 'e675b359480544ecf2cf163b36fb6b7c427c7e83db7e1a984fcf8cc20cdd258d',
 'scripts/inspect-basicswap-stock-follower.py': '6ab4e941dccc20f0b4a8bdc63ad771d3c3e4f3a677f8ecc779e8f5acbad27c7d',
 'scripts/verify-basicswap-completed-history.py': 'c2d310239e3b14da305269b3ff385bc44528731645b48370b5fbaed530210d04',
 'scripts/verify-basicswap-case-history.py': '0caaac0c8661d2d25cd4a91a0fb4a5e18da4f868b26a9bbd23a0c4414259a5f0',
 'packages/e2e/fixtures/basicswap-ltc-reconciliation.py': '3d03b4f35c6cd7e2a1555792d9c0b8e0b31e1f8911ff447f28d62fdb5132bdc2'}
_temp=None


def historical_source(name):
    global _temp
    if '/' not in name:name='scripts/'+name
    if name not in PINS:raise RuntimeError('Unknown historical test source')
    if _temp is None:
        manifest=json.loads((FIXTURE/'manifest.json').read_bytes())
        if manifest['sourceCommit']!='71f44a34e5842b92f7cb0e90ddd744d4a7b7d00d' or manifest['gitBlob']!='ae6f4606c6143c0f179e7af739c7b9f435ffaee6' or manifest['sha256']!=PINS['scripts/control-basicswap-stock-maker.py']:raise RuntimeError('Historical fixture provenance differs')
        raw={key:((FIXTURE/'maker.py.txt') if key=='scripts/control-basicswap-stock-maker.py' else (FIXTURE/'taker.py.txt') if key=='scripts/control-basicswap-stock-taker.py' else (FIXTURE/'retirement.py.txt') if key=='scripts/retire-basicswap-unstarted-case.py' else (FIXTURE/'messaging.py.txt') if key=='scripts/prepare-basicswap-messaging.py' else ROOT/key).read_bytes() for key in PINS}
        if any(hashlib.sha256(value).hexdigest()!=PINS[key] for key,value in raw.items()):raise RuntimeError('Historical source bytes differ')
        _temp=tempfile.TemporaryDirectory(prefix='smirk-inert-historical-source-');atexit.register(_temp.cleanup)
        for key,value in raw.items():
            path=Path(_temp.name).resolve()/key;path.parent.mkdir(parents=True,exist_ok=True,mode=0o700);path.write_bytes(value);path.chmod(0o600)
    path=Path(_temp.name).resolve()/name
    if hashlib.sha256(path.read_bytes()).hexdigest()!=PINS[name]:raise RuntimeError('Materialized historical source changed')
    return path
