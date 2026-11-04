#!/usr/bin/env python3
"""Fundless stock MSG3 oracle. Synthetic entropy is stdin-only, never retained.

No BasicSwap instance, wallets, databases, network, files or real keys. The actual
unmodified handler runs with inert persistence/action hooks and actual LTC crypto.
The Python/C reference has no complete memory-erasure/side-channel claim. Secret
production here is test-only and does not implement the closed Rust providers.
"""
import hashlib
import hmac
import importlib.metadata
import json
import logging
from pathlib import Path
import resource
import signal
import subprocess
import sys
from types import SimpleNamespace

REFERENCE = '277b46b0278f1cc76199f7e847988647a1b36e38'


def require(ok):
    if not ok:
        raise ValueError('stock_capsule_reference_refused')


def main():
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    signal.alarm(30)
    sys.dont_write_bytecode = True
    require(len(sys.argv) in (2, 3) and (len(sys.argv) == 2 or sys.argv[2] == '--check-imports'))
    check_imports = len(sys.argv) == 3
    reference = Path(sys.argv[1]).resolve()
    require(subprocess.check_output(['git', '-C', str(reference), 'rev-parse', 'HEAD'], text=True).strip() == REFERENCE)
    require(not subprocess.check_output(['git', '-C', str(reference), 'status', '--porcelain'], text=True))
    require(importlib.metadata.version('coincurve') == '21.0.4')
    direct = json.loads(importlib.metadata.distribution('coincurve').read_text('direct_url.json'))
    require(direct['archive_info']['hashes']['sha256'] == '5a96faeeaf202c69ec8c1807086d5139541048dddf8b7f19a144ea9100a2f0be')
    sys.addaudithook(lambda event, args: require(event not in ('socket.connect', 'socket.bind', 'socket.getaddrinfo')))
    sys.path.insert(0, str(reference))
    logging.disable(logging.CRITICAL)
    from coincurve import PrivateKey
    from coincurve.dleag import dleag_prove, dleag_verify
    from basicswap.basicswap import BasicSwap
    from basicswap.basicswap_util import BidStates, KeyTypes, ActionTypes
    from basicswap.chainparams import Coins
    from basicswap.db import Bid, Offer, XmrSwap
    from basicswap.interface.base import Curves
    from basicswap.interface.ltc.ltc import LTCInterface
    from basicswap.messages_npb import XmrBidLockTxSigsMessage
    from basicswap.util.logging import BSXLogger
    if check_imports:
        print(json.dumps({'reference_imports_ready': True, 'proof_generated': False, 'stdin_read': False}))
        return
    data = bytearray(sys.stdin.buffer.read(250001))
    require(32 < len(data) <= 250000)
    entropy = bytes(data[:32])
    request = json.loads(data[32:])
    del data
    # These test-only keys are independent from the product signing derivation.
    kal = hashlib.sha256(entropy + b'ephemeral-stock-leader-signing').digest()
    kbsl = bytearray(hashlib.sha256(entropy + b'ephemeral-stock-leader-spend').digest())
    kbsl[0] &= 15
    require(int.from_bytes(kbsl, 'big') > 8)
    kbsl = bytes(kbsl)
    leader = PrivateKey(kal).public_key.format()
    encryption = PrivateKey(kbsl).public_key.format()
    if request['operation'] == 'keys':
        proof = dleag_prove(PrivateKey(kbsl), hashlib.sha256(entropy + b'one-test-proof-nonce').digest())
        require(dleag_verify(proof) and proof[:33] == encryption)
        print(json.dumps({'leader': leader.hex(), 'proof': proof.hex()}))
        return
    c = request['context']
    key_context = (bytes.fromhex(c['scope']) + bytes.fromhex(c['offer_id'])
                   + bytes.fromhex(c['leader_messaging_key']) + bytes.fromhex(c['follower_messaging_key'])
                   + bytes.fromhex(c['route_signer']) + c['deadline'].to_bytes(8, 'big'))
    for counter in range(1024):
        candidate = hmac.digest(entropy, b'Smirk/BasicSwap/v7/offline/follower/KAF/v1\0'
                                + key_context + counter.to_bytes(4, 'big'), 'sha256')
        try:
            kaf = PrivateKey(candidate)
            break
        except ValueError:
            pass
    else:
        raise ValueError('stock_capsule_reference_refused')
    require(kaf.public_key.format().hex() == request['follower'])
    ci = LTCInterface(dict(rpcport=0, rpcauth='none', blocks_confirmed=1,
                          conf_target=1, use_segwit=True, connection_type='rpc'), 'regtest')
    ci._log = BSXLogger('fundless-capsule-reference')
    def forbidden(*args, **kwargs):
        raise ValueError('external_effect_forbidden')
    ci.rpc = ci.rpc_wallet = ci.rpc_wallet_mweb = forbidden
    lock = bytes.fromhex(request['lock'])
    refund = bytes.fromhex(request['refund'])
    spend = bytes.fromhex(request['refund_spend'])
    lock_script = bytes.fromhex(request['lock_script'])
    refund_script = bytes.fromhex(request['refund_script'])
    amount = request['amount']
    refund_value = ci.loadTx(refund).vout[0].nValue
    leader_sig = ci.signTx(kal, refund, 0, lock_script, amount)
    adaptor = ci.signTxOtVES(kaf.secret, encryption, spend, 0, refund_script, refund_value)
    if request['operation'] == 'material':
        print(json.dumps({'leader_signature': leader_sig.hex(), 'adaptor': adaptor.hex()}))
        return
    require(request['operation'] == 'handler')
    wire = bytes.fromhex(request['msg3'])
    require(wire[0] == 8)
    parsed = XmrBidLockTxSigsMessage(init_all=False)
    parsed.from_bytes(wire[1:])
    require(parsed.bid_msg_id == bytes([1]) * 28 and parsed.to_bytes() == wire[1:])
    bid = Bid(bid_id=parsed.bid_msg_id, offer_id=bytes([2]) * 28, bid_addr='fundless-follower',
              amount=amount, created_at=1000, was_sent=False, was_received=True, state=int(BidStates.BID_ACCEPTED))
    offer = Offer(offer_id=bid.offer_id, coin_from=int(Coins.LTC), coin_to=int(Coins.WOW),
                  addr_from='fundless-leader', was_sent=True)
    swap = XmrSwap(bid_id=bid.bid_id, contract_count=1, pkaf=kaf.public_key.format(),
                   a_lock_tx=lock, a_lock_tx_script=lock_script,
                   a_lock_refund_tx=refund, a_lock_refund_tx_script=refund_script,
                   a_lock_refund_spend_tx=spend, a_swap_refund_value=refund_value,
                   al_lock_refund_tx_sig=leader_sig)
    events = []
    class Logger:
        def debug(self, *args): pass
        def info(self, *args): pass
        def error(self, *args): pass
        def id(self, value): return 'synthetic'
    def action(delay, kind, identifier):
        require(kind == ActionTypes.SEND_XMR_SWAP_LOCK_TX_A and identifier == bid.bid_id)
        events.append('inert_action')
    harness = SimpleNamespace(log=Logger(), debug=False, logIDB=lambda value:'synthetic',
        getSmsgMsgBytes=lambda msg:wire[1:], getXmrBid=lambda identifier:(bid,swap),
        getXmrOffer=lambda identifier:(offer,SimpleNamespace()), is_reverse_ads_bid=lambda a,b:False,
        ci=lambda coin:ci if coin == Coins.LTC else SimpleNamespace(curve_type=lambda:Curves.ed25519),
        getPathKey=lambda a,b,created,count,kind,*extra:kbsl if kind == KeyTypes.KBSL else kal,
        isBchXmrSwap=lambda offer:False, get_delay_event_seconds=lambda:1,
        createAction=action, saveBid=lambda *args,**kwargs:events.append('inert_save'),
        setBidError=lambda *args:events.append('refused'))
    BasicSwap.processXmrBidCoinALockSigs(harness, dict(msgid=bytes([3])*28, to=offer.addr_from, **{'from':bid.bid_addr}))
    require(events == ['inert_action', 'inert_save'] and bid.state == BidStates.XMR_SWAP_MSG_SCRIPT_LOCK_TX_SIGS)
    print(json.dumps({'handler_accepted': True, 'wallet_calls': False, 'dispatched_actions': False}))


if __name__ == '__main__':
    try:
        main()
    except ModuleNotFoundError as error:
        # Names are fixed public dependencies, never arbitrary exception values.
        allowed = {'zmq', 'jinja2', 'markupsafe', 'coincurve', 'Crypto', 'websocket', 'socks'}
        name = error.name if error.name in allowed else 'other_dependency'
        print('stock_capsule_reference_dependency_missing:' + name, file=sys.stderr)
        sys.exit(1)
    except BaseException:
        # No child exception/traceback/stdin/secret or server message is returned.
        print('stock_capsule_reference_refused', file=sys.stderr)
        sys.exit(1)
