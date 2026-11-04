"""Pure R8 public hints, not source admission, custody or financial authority.

The caller supplies the original exported case, returned stock bid receipt and
the existing pinned public transaction projection. Its snapshot producer and
chain transports must already be admitted. This module never opens a database,
reads credentials, performs RPC, publishes files or treats peer heights as proof.
WOW confirmations are reviewed-daemon assertions; LTC confirmations use the
existing Merkle/scrypt verifier and reviewed server tip, not verified chainwork.
Missing typed IDs refuse. Native owners still verify the complete swap evidence.
"""
import importlib.util
from pathlib import Path
import re

CASE32 = '47ddd89dc2d1562c57ee9da7d9e56cefb61cefd9caab2a78fa3c376e9b3ee4e4'
REFERENCE = '277b46b0278f1cc76199f7e847988647a1b36e38'


class CandidateRefusal(Exception):
    """Static causes only; input values never enter errors."""


def need(condition, cause):
    if not condition:
        raise CandidateRefusal(cause)


def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


wow = load('basicswap-wow-reconciliation')
ltc = load('basicswap-ltc-reconciliation-v2')


def identifier(value, size):
    need(type(value) is str and re.fullmatch('[0-9a-f]{' + str(size) + '}', value) is not None,
         'public_identity_shape')
    return value


def context(public_case, stock_bid, observation, observed_at):
    need(all(type(value) is dict for value in (public_case, stock_bid, observation)), 'public_context')
    need(type(public_case.get('schema')) is int and public_case['schema'] == 1
         and public_case.get('kind') == 'native-first-leader-public-case'
         and public_case.get('case32') == CASE32 and public_case.get('network') == 'mainnet'
         and public_case.get('direction') == 'LtcForWow'
         and public_case.get('financialAuthority') is False
         and public_case.get('stockReceiptVerified') is False, 'fixed_case_required')
    offer = public_case.get('offer')
    need(type(offer) is dict, 'public_offer_required')
    offer_id = identifier(offer.get('offerId28'), 56)
    bid_id = identifier(stock_bid.get('bidId28'), 56)
    need(type(stock_bid.get('schema')) is int and stock_bid['schema'] == 1
         and stock_bid.get('kind') == 'stock-native-leader-bid'
         and stock_bid.get('offerId28') == offer_id
         and stock_bid.get('stockAcknowledgementOnly') is True
         and stock_bid.get('financialAuthority') is False
         and stock_bid.get('settlementVerified') is False, 'original_stock_bid_required')
    need(observation.get('source') == 'basicswap-v0.19.0-schema40-public-projection'
         and observation.get('referenceCommit') == REFERENCE
         and observation.get('offerId') == offer_id and observation.get('bidId') == bid_id
         and (observation.get('coinFrom'), observation.get('coinTo')) == ('LTC', 'WOW'),
         'stock_projection_association')
    need(type(observed_at) is int and 0 <= observed_at <= 9007199254740991, 'observation_time')
    rows = observation.get('transactions')
    need(type(rows) is dict and len(rows) <= 12, 'bounded_public_transactions')
    return offer_id, bid_id, rows


def recorded_id(rows, kind):
    row = rows.get(kind)
    need(type(row) is dict and row.get('evidence') == 'recorded_only', 'typed_transaction_missing')
    return identifier(row.get('txid'), 64)


def daemon_confirmations(raw, lock_id, sweep_id=None):
    projected = wow.project_wow_daemon(raw, lock_txid=lock_id, sweep_txid=sweep_id)
    need(projected['untrusted'] is False, 'daemon_untrusted')
    row = projected['transactions'][-1]
    need(row['status'] == 'daemon_reports_block_inclusion'
         and row['double_spend_seen'] is False, 'daemon_inclusion_required')
    return row['confirmations']


def candidate(public_case, stock_bid, observation, *, kind, chain, observed_at):
    """Return exactly the eight R8 hint fields; no file or command is emitted.

    For WOW, chain is the admitted get_transactions response. For LTC, chain
    contains proof, header_hex, height and tip_height from the admitted public
    chain reader. The selected stock claim ID is passed into the real verifier.
    """
    offer_id, bid_id, rows = context(public_case, stock_bid, observation, observed_at)
    need(kind in ('wow-deposit', 'ltc-claim') and type(chain) is dict, 'candidate_kind_or_chain')
    transaction = recorded_id(rows, 'wow_lock' if kind == 'wow-deposit' else 'ltc_claim')
    if kind == 'wow-deposit':
        confirmations = daemon_confirmations(chain, transaction)
        minimum = 10
    else:
        need(set(chain) == {'proof', 'header_hex', 'height', 'tip_height'}, 'ltc_chain_fields')
        inclusion = ltc.merkle_inclusion(transaction, chain['proof'], chain['header_hex'],
                                         chain['height'], chain['tip_height'])
        confirmations = inclusion['confirmations_from_reviewed_server_tip']
        minimum = 6
    need(type(confirmations) is int and minimum <= confirmations <= 1000000, 'chain_confirmation_floor')
    return {'schema': 1, 'kind': kind, 'case32': CASE32, 'offerId28': offer_id,
            'bidId28': bid_id, 'transaction32': transaction,
            'confirmations': confirmations, 'observedAt': observed_at}


def sweep_observation(public_case, stock_bid, observation, *, chain, observed_at):
    """Public final WOW inclusion only, never recipient credit or settlement.

    A stock wow_redeem row must actually exist. Never infer it from the lock
    spender, Completed, or a native submission acknowledgement without a txid.
    """
    offer_id, bid_id, rows = context(public_case, stock_bid, observation, observed_at)
    lock_id, sweep_id = recorded_id(rows, 'wow_lock'), recorded_id(rows, 'wow_redeem')
    confirmations = daemon_confirmations(chain, lock_id, sweep_id)
    need(type(confirmations) is int and 10 <= confirmations <= 1000000, 'chain_confirmation_floor')
    return {'schema': 1, 'kind': 'first-native-wow-sweep-observation', 'case32': CASE32,
            'offerId28': offer_id, 'bidId28': bid_id, 'transaction32': sweep_id,
            'confirmations': confirmations, 'observedAt': observed_at,
            'confirmationEvidence': 'reviewed-daemon-inclusion-assertion',
            'recipientCreditVerified': False, 'settlementQualified': False, 'financialAuthority': False}
