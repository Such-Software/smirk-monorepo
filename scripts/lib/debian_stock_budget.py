"""Exact Mac budget grants for the dedicated Debian BTC/XMR stock peer."""
import ast
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

NAMESPACE = 'smirk-btc-stock-budget-v1'
PRINCIPAL = 'smirk-mac-stock-budget'
HANDOFF_NAMESPACE = 'smirk-btc-xmr-pre-accept-v1'
HANDOFF_MAX_SECONDS = 180
ORIGINAL_INVENTORY = '56e706bcc1a7c5a9cb014c57cfe84913d2f75ee43686f5893fbe57b85f263a9e'
SOURCE = 'd9313b20fc131251b50a4cf1cbcabeefbb006656'
# A future protected selection binds the exact case, signer file and original
# inventory. A matching external review or signed message alone opens no capability.
CASE_SELECTION_SHA256 = '6386cd923ee69675b97a09038456c89bfcc303cdeaeb3df3d2b1eb46a0a416f2'
# Bind the future exact published offer separately from publication authority.
FOURTH_ACCEPT_OFFER = '000000006b06a5ccd04cf9bc306d2407b3c236b8a85ad41a2ab3db31'
_FOURTH_CASE = '9356bbb2956ec6903f0cd52866dbe826de0e1d7787a953d5025045b3b2816aa4'
HERE = Path(__file__).resolve().parent
SELECTOR = HERE / 'debian_stock_budget_selection.json'
OPERATIONS = ('publish', 'accept')
# Enable only with a reviewed future successor and a positive, retained expiry receipt.
RETAINED_OBSOLETE = {'successorCase32': '9356bbb2956ec6903f0cd52866dbe826de0e1d7787a953d5025045b3b2816aa4', 'expiryProofSha256': '8baffc7178edc0bad6f50a1a9919d59365d2e3084cf2abf94a9428de1b9af707', 'btcFeeSource': 'electrum'}
_OBSOLETE_CASE = 'be7ead09492658fa47955cc8d5b8cf063e170645a6d2bbb2b142873eb9ee046f'
_OBSOLETE_OFFER = '000000006b060d6fd5c745ea2a30d4dca472e5dbdb1aaf1f7987bbbb'
_OBSOLETE_DETAIL = 'fda0313204577985db9a74e89e2413492201339945db848cedf4a3f6cc3cec6d'
_OBSOLETE_RELAY_PROOF = 'e470cab7d20be7aca04c39ec8af2f1499f14157e6e8a1a360ae689c15e7007f2'
_OBSOLETE_EXPIRES = 1795573165
_OBSOLETE_PATH = Path('/home/jw/Build/smirk-p8-deb-20261121/btc-xmr-be7ead09-fee-drift-revoke/expiry-proof.json')
# Only the exact clean, pre-journal publication retirement can reach a fresh maker.
PUBLICATION_RESUME = (
    'be7ead09492658fa47955cc8d5b8cf063e170645a6d2bbb2b142873eb9ee046f',
    '5c1f41149a233b7c1d037daae889af6e3198d10e16eee6e99b20bd8eb3d38d81',
    '57dce5d26e11f49286f482ee704c33a2c4b9d55f45000dad7a176e2c582db47b',
)

FOURTH_PUBLICATION_RESUME = (
    '9356bbb2956ec6903f0cd52866dbe826de0e1d7787a953d5025045b3b2816aa4',
    '5981e1c147dc48fe0e4d03fd309a19508d857706c157d65caa128ff75d00f4f9',
    '5d7c4d73982f2fa26c052ad277634292dc8335796035a07a5ee8ab443f9c1e71',
)


# A distinct successor and independently observed final receipt must be selected together.
RETAINED_F15 = {'successorCase32': '9356bbb2956ec6903f0cd52866dbe826de0e1d7787a953d5025045b3b2816aa4', 'terminalSha256': '83d114992ae5c7e5cfd012ba9f66e5a56748421b368fb19fd20c6da86529c301'}
_F15_TERMINAL_PATH = Path('/home/jw/Build/smirk-p8-deb-20261121/btc-xmr-f15-pre-go-expiry/offer-observation.json')
_F15_SOURCE = 'd8369ee9ef949ff6d8123b941b87beede252d64e'
_F15_OFFER = '000000006b06567d3006476a1e48f8caed06a38cc97b60005e5f4234'
_F15_BID = '000000006b0667297ad3c635b0faefab97830afe01891fd16ec31a17'
_F15_OFFER_PATH = '/json/offers/' + _F15_OFFER + '?with_extra_info=true'
_F15_BID_PATH = '/json/bids/' + _F15_BID


class Refusal(Exception):
    pass


def require(condition, cause):
    if not condition:
        raise Refusal(cause)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def hex_digest(value, size=64):
    return type(value) is str and re.fullmatch('[0-9a-f]{' + str(size) + '}', value) and value != '0' * size


def published_accept_case(selection):
    case = selection.get('case32')
    if case == _F15_CASE:
        return FOURTH_ACCEPT_OFFER is None
    return (case == _FOURTH_CASE and hex_digest(FOURTH_ACCEPT_OFFER, 56)
            and FOURTH_ACCEPT_OFFER not in (_F15_OFFER, _OBSOLETE_OFFER)
            and selection.get('publishedOfferId28') == FOURTH_ACCEPT_OFFER
            and RETAINED_F15 == {'successorCase32': case,
                                 'terminalSha256': '83d114992ae5c7e5cfd012ba9f66e5a56748421b368fb19fd20c6da86529c301'})


def read_selection(read):
    require(hex_digest(CASE_SELECTION_SHA256), 'debian_stock_financial_selection_closed')
    raw = read(SELECTOR, maximum=4096)
    require(digest(raw) == CASE_SELECTION_SHA256, 'debian_stock_financial_selection_changed')
    row = json.loads(raw)
    fields = {'schema', 'operation', 'controllerSha256', 'case32', 'caseSha256', 'stockPlanSha256', 'allowedSignersSha256',
              'originalInventorySha256', 'preflightSha256', 'validUntil'}
    handoff = {'acceptTemplateSha256'}
    published_accept = (set(row) == fields | handoff | {'publishedOfferId28'} and row.get('schema') == 2
                  and row.get('operation') == 'accept' and published_accept_case(row)
                  and hex_digest(row.get('acceptTemplateSha256'))
                  and hex_digest(row.get('publishedOfferId28'), 56)) if type(row) is dict else False
    require(type(row) is dict and type(row.get('schema')) is int and ((set(row) == fields and row['schema'] == 1)
            or (set(row) == fields | handoff and row['schema'] == 2 and row['operation'] == 'publish'
                and all(hex_digest(row[key]) for key in handoff)) or published_accept)
            and (row.get('case32') != _FOURTH_CASE or row.get('operation') != 'accept' or published_accept)
            and all(hex_digest(row[k]) for k in ('controllerSha256', 'case32', 'caseSha256', 'stockPlanSha256', 'allowedSignersSha256', 'preflightSha256'))
            and row['operation'] in OPERATIONS
            and row['originalInventorySha256'] == ORIGINAL_INVENTORY, 'debian_stock_financial_selection_scope')
    require(type(row['validUntil']) is int and time.time() < row['validUntil'], 'debian_stock_financial_selection_expired')
    return row


def verify_grant(grant, review, selection, now, *, observe=False):
    fields = {'schema', 'kind', 'sourceCommit', 'case32', 'caseSha256', 'stockPlanSha256',
              'originalInventorySha256', 'controllerSha256', 'reviewSha256', 'intentSha256',
              'endpoint', 'bodySha256', 'operation', 'createdAt', 'validUntil'}
    require(type(grant) is dict and set(grant) == fields and type(grant['schema']) is int and grant['schema'] == 1
            and grant['kind'] == 'mac-stock-before-post' and hex_digest(grant['sourceCommit'], 40)
            and all(hex_digest(grant[k]) for k in ('controllerSha256','reviewSha256','intentSha256','bodySha256')),
            'debian_stock_grant_fields')
    case, action = review['case'], review['action']
    require(review['schema'] == 5 and case['pairId'] == 'btc-xmr' and case['direction'] == 'XmrForBtc'
            and case['stock_side'] == 'Maker' and case['stock_role'] == 'Follower'
            and case['native_role'] == 'Leader' and case['network'] == 'mainnet'
            and case['protocol'] == 8 and case['source_commit'] == SOURCE
            and case['ltc_atoms'] == '100001' and case['wow_atoms'] == '1000000001'
            and case['case_id'] == selection['case32'] == grant['case32']
            and digest(canonical(case)) == selection['caseSha256'] == grant['caseSha256']
            and review['sources']['stock_plan_sha256'] == selection['stockPlanSha256'] == grant['stockPlanSha256']
            and grant['originalInventorySha256'] == selection['originalInventorySha256'] == ORIGINAL_INVENTORY
            and grant['controllerSha256'] == selection['controllerSha256'] == digest(canonical(review)), 'debian_stock_grant_scope')
    require(type(grant['createdAt']) is int and type(grant['validUntil']) is int
            and grant['createdAt'] <= now < selection['validUntil'] and now < case['valid_until']
            and grant['createdAt'] < grant['validUntil'] <= min(grant['createdAt'] + 90, case['valid_until'], selection['validUntil'])
            and (observe or now < grant['validUntil']), 'debian_stock_grant_expired')
    operation = action['operation']
    require(operation == selection['operation'] == grant['operation'] and operation in OPERATIONS, 'debian_stock_grant_action')
    if operation == 'publish':
        require(set(action) == {'operation'} and grant['endpoint'] == '/json/offers/new' and not observe,
                'debian_stock_publish_endpoint')
    else:
        require(set(action) == {'operation', 'offer_id', 'bid_id'} and hex_digest(action['bid_id'], 56)
                and hex_digest(action['offer_id'], 56) and grant['endpoint'] == '/json/bids/' + action['bid_id']
                and grant['bodySha256'] == digest(canonical({'accept': True})), 'debian_stock_accept_endpoint')


def sign_after_budget(maker, review, review_sha, journal, endpoint, body, commit, handoff_packet=None):
    """Only the existing fixed child can reach this after its parent sends pre-post GO."""
    require(sys.platform == 'darwin', 'debian_stock_mac_budget_required')
    selection = read_selection(maker.read_bytes)
    if selection.get('schema') == 2 and review['action']['operation'] == 'accept':
        require(handoff_packet is not None, 'debian_stock_handoff_review_required')
        selection = handoff_selection(review, selection)
        verify_handoff(handoff_packet['handoff'], review, selection, handoff_packet, commit, int(time.time()))
    else:
        require(handoff_packet is None, 'debian_stock_handoff_mode_closed')
    entry = sys.modules['__main__']
    channel = getattr(journal, 'channel', None)
    require(getattr(entry, '__file__', None) == str(HERE.parent / 'control-basicswap-stock-taker.py')
            and channel is not None and type(channel) is getattr(entry, 'OwnedStockChannel', None)
            and channel is getattr(entry, '_MV3_PARENT_CHANNEL', None)
            and channel.phase == 'spent' and channel.operation == review['action']['operation']
            and channel.case32 == review['case']['case_id'] and channel.review_digest == review_sha
            and channel.stock_plan_sha256 == selection['stockPlanSha256'], 'debian_stock_budget_go_required')
    channel.check()
    journal.check()
    operation = channel.operation
    intent = maker.read_bytes(journal.path / (operation + '.intent.json'), private=True)
    value = maker.decode(intent)
    require(value == journal.binding | {'operation': operation, 'path': endpoint, 'body': body,
            'body_sha256': digest(canonical(body)), 'review_sha256': review_sha, 'state': 'submission_may_occur'},
            'debian_stock_budget_intent_changed')
    now = int(time.time())
    grant = {'schema': 1, 'kind': 'mac-stock-before-post', 'sourceCommit': commit, 'case32': channel.case32,
             'caseSha256': selection['caseSha256'], 'stockPlanSha256': selection['stockPlanSha256'],
             'originalInventorySha256': ORIGINAL_INVENTORY, 'controllerSha256': digest(canonical(review)),
             'reviewSha256': review_sha, 'intentSha256': digest(intent), 'endpoint': endpoint,
             'bodySha256': digest(canonical(body)), 'operation': operation, 'createdAt': now,
             'validUntil': min(now + 90, review['case']['valid_until'], selection['validUntil'])}
    verify_grant(grant, review, selection, now)
    pubfile = Path.home()/'.ssh/suchssh.pub'
    key = maker.read_bytes(pubfile, maximum=4096).split()
    require(len(key) >= 2, 'debian_stock_signer_changed')
    public = b' '.join(key[:2]).decode('ascii')
    signer_bytes(public, selection)
    signed = subprocess.run(['/usr/bin/ssh-keygen', '-Y', 'sign', '-f', str(pubfile),
                             '-n', NAMESPACE, '-'], input=canonical(grant), stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, env=local_agent_environment(), timeout=10, check=False)
    require(signed.returncode == 0 and 0 < len(signed.stdout) <= 4096, 'debian_stock_budget_signature_unavailable')
    journal.check()
    channel.check()
    return {'grant': grant, 'signature': base64.b64encode(signed.stdout).decode('ascii'), 'publicKey': public}


def signer_bytes(public, selection):
    require(type(public) is str and len(public) <= 4096
            and re.fullmatch(r'(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256) [A-Za-z0-9+/]+=*', public),
            'debian_stock_signer_changed')
    data = (PRINCIPAL + ' ' + public + '\n').encode('ascii')
    require(digest(data) == selection['allowedSignersSha256'], 'debian_stock_signer_changed')
    return data


def check_signature(grant, signature, selection, public, *, handoff=False):
    data = signer_bytes(public, selection)
    namespace = HANDOFF_NAMESPACE if handoff else NAMESPACE
    require(type(signature) is str and 0 < len(signature) <= 5500, 'debian_stock_grant_signature_shape')
    raw = base64.b64decode(signature, validate=True)
    # SSH verification reads only these already-bound public bytes.
    with tempfile.TemporaryDirectory(prefix='smirk-stock-grant-') as directory:
        path = Path(directory)
        (path / 'signers').write_bytes(data)
        (path / 'request.sig').write_bytes(raw)
        verify = subprocess.run(['/usr/bin/ssh-keygen', '-Y', 'verify', '-f', str(path/'signers'),
                                 '-I', PRINCIPAL, '-n', namespace, '-s', str(path/'request.sig')],
                                input=canonical(grant), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                timeout=10, check=False)
    require(verify.returncode == 0, 'debian_stock_grant_signature_invalid')


def handoff_selection(review, selection):
    """Bind the exact template before the stock assigns an offer or a bid exists."""
    action = review['action']
    published_accept = (selection['operation'] == 'accept' and published_accept_case(selection)
                  and review.get('case', {}).get('case_id') == selection.get('case32')
                  and selection.get('publishedOfferId28') == action.get('offer_id'))
    require(selection.get('schema') == 2 and ((selection['operation'] == 'publish' and
            _FOURTH_CASE not in (selection.get('case32'), review.get('case', {}).get('case_id'))) or published_accept)
            and set(action) == {'operation', 'offer_id', 'bid_id'} and action['operation'] == 'accept'
            and hex_digest(action['offer_id'], 56) and hex_digest(action['bid_id'], 56)
            and digest(canonical(review | {'action': action | {'offer_id': None, 'bid_id': None}})) == selection['acceptTemplateSha256'],
            'debian_stock_handoff_template_changed')
    return selection | {'operation':'accept', 'controllerSha256': digest(canonical(review))}


def verify_handoff(approval, review, selection, packet, commit, now, *, observe=False):
    require(type(approval) is dict and set(approval) == {'receipt','independentReview','signature','publicKey'},
            'debian_stock_handoff_approval_shape')
    receipt = approval['receipt']
    require(type(receipt) is dict and set(receipt) == {'schema','kind','commit','case32','offerId28','bidId28',
            'controllerSha256','reviewSha256','factsSha256','senderSha256','observedAt','offerExpiresAt','bidExpiresAt',
            'nativeOfferValidUntil','validUntil'}
            and type(receipt['schema']) is int and receipt['schema'] == 1 and receipt['kind'] == 'debian-stock-pre-accept-bid'
            and receipt['commit'] == commit and receipt['case32'] == review['case']['case_id']
            and receipt['offerId28'] == review['action']['offer_id'] and receipt['bidId28'] == review['action']['bid_id']
            and receipt['controllerSha256'] == selection['controllerSha256']
            and receipt['reviewSha256'] == packet['reviewSha256'] and receipt['factsSha256'] == packet['factsSha256']
            and receipt['nativeOfferValidUntil'] == packet['nativeOfferValidUntil']
            and hex_digest(receipt['senderSha256']) and hex_digest(receipt['factsSha256']),
            'debian_stock_handoff_approval_binding')
    require(all(type(receipt[key]) is int for key in ('observedAt','offerExpiresAt','bidExpiresAt','nativeOfferValidUntil','validUntil'))
            and receipt['observedAt'] <= now and receipt['observedAt'] < receipt['validUntil'] == min(
                receipt['observedAt'] + HANDOFF_MAX_SECONDS, receipt['offerExpiresAt'], receipt['bidExpiresAt'],
                receipt['nativeOfferValidUntil'],
                selection['validUntil'], review['case']['valid_until']) and (observe or now < receipt['validUntil']),
            'debian_stock_handoff_expired')
    independent = approval['independentReview']
    require(type(independent) is dict and type(independent.get('schema')) is int and
            independent == {'schema':1, 'kind':'independent-stock-pre-accept-review', 'decision':'approved',
                            'reviewSha256':digest(canonical(receipt)), 'financialAuthority':False}
            and independent['financialAuthority'] is False, 'debian_stock_handoff_independent_review')
    # The existing owner attests to receipt of the separate technical review. The
    # signature distinguishes the action domain, while reviewer independence is procedural.
    payload = {'receipt':receipt, 'independentReview':independent}
    check_signature(payload, approval['signature'], selection, approval['publicKey'], handoff=True)
    return receipt


def observe_handoff(maker, review, request, deadline):
    case, action = review['case'], review['action']
    offer, bid = action['offer_id'], action['bid_id']
    offer_expires = maker.offer_check(request('GET', '/json/offers/' + offer + '?with_extra_info=true'), offer, case, deadline.check())
    received = request('GET', '/json/bids/' + bid)
    bid_expires = maker.bid_check(received, bid, offer, case, deadline.check(), True)
    return {'offerExpiresAt': offer_expires, 'bidExpiresAt': bid_expires,
            'senderSha256': digest(received['addr_from'].encode('ascii'))}


def wait_for_handoff(maker, review, journal, review_path, selection, packet, invoke, commit):
    observation = invoke('inspect-accept', packet)
    start = int(time.time())
    end = time.monotonic() + HANDOFF_MAX_SECONDS
    require(type(observation) is dict and type(observation.get('validUntil')) is int
            and start < observation['validUntil'] <= start + HANDOFF_MAX_SECONDS,
            'debian_stock_handoff_observation_window')
    # This directory was exclusively materialized by the Mac bridge before the stock child started.
    directory = review_path.parent
    proposal = directory / 'pre-accept-review.json'
    independent = directory / 'pre-accept-independent-review.json'
    approval = directory / 'pre-accept-approval.json'
    with os.fdopen(os.open(proposal, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), 'wb') as stream:
        stream.write(canonical(observation))
        stream.flush()
        os.fsync(stream.fileno())
    directory_fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(directory_fd)
    finally:
        os.close(directory_fd)
    while not os.path.lexists(approval):
        journal.check()
        require(start <= int(time.time()) < observation['validUntil'] and time.monotonic() < end,
                'debian_stock_handoff_expired')
        time.sleep(.25)
    raw = maker.read_bytes(approval, private=True, maximum=8192)
    accepted = maker.decode(raw)
    require(raw == canonical(accepted) and type(accepted) is dict and accepted.get('receipt') == observation
            and digest(maker.read_bytes(proposal, private=True)) == digest(canonical(observation)),
            'debian_stock_handoff_approval_changed')
    verify_handoff(accepted, review, selection, packet, commit, int(time.time()))
    independent_raw = maker.read_bytes(independent, private=True, maximum=4096)
    require(independent_raw == canonical(accepted['independentReview']), 'debian_stock_handoff_independent_review_changed')
    journal.public_refs.extend({'path':str(path), 'sha256':digest(data)} for path, data in
                               ((proposal, canonical(observation)), (independent, independent_raw), (approval, raw)))
    journal.check()
    return accepted


def operation_review(review, original, selection):
    case = review['case']
    require(hex_digest(case.get('case_id')) and case['case_id'] == selection['case32']
            and digest(canonical(case)) == selection['caseSha256']
            and review['sources']['stock_plan_sha256'] == selection['stockPlanSha256']
            and case['engine_pid'] == original['enginePid']
            and case['ltc_address_sha256'] == original['assets']['BTC']['addressSha256']
            and case['wow_address_sha256'] == original['assets']['XMR']['addressSha256'],
            'debian_stock_case_inventory_mismatch')
    require(case['pairId'] == 'btc-xmr' and case['protocol'] == 8 and case['source_commit'] == SOURCE
            and case['direction'] == 'XmrForBtc' and case['stock_side'] == 'Maker' and case['stock_role'] == 'Follower'
            and case['native_role'] == 'Leader' and case['network'] == 'mainnet'
            and case['ltc_atoms'] == '100001' and case['wow_atoms'] == '1000000001'
            and time.time() < case['valid_until'] <= selection['validUntil'], 'debian_stock_fresh_maker_case_required')
    action = review['action']
    require(type(action) is dict and action.get('operation') == selection['operation']
            and digest(canonical(review)) == selection['controllerSha256'], 'debian_stock_grant_action')
    require(action == {'operation': 'publish'} or type(action) is dict
            and set(action) == {'operation', 'offer_id', 'bid_id'} and action['operation'] == 'accept'
            and hex_digest(action['offer_id'], 56) and hex_digest(action['bid_id'], 56),
            'debian_stock_reviewed_maker_action_required')


def checked_runtime(parent, original, review, selection):
    parent.no_core_dumps()
    operation_review(review, original, selection)
    owner = parent.debian.DebianStockOwner(expected_pid=original['enginePid'], expected_start_ticks=original['engineStartTicks'])
    def verify():
        owner.check()
        now = int(time.time())
        require(now < min(selection['validUntil'], review['case']['valid_until']), 'debian_stock_financial_selection_expired')
        raw = parent.debian.reference.checked_bytes(parent.debian.PROFILE / 'basicswap.json', private=True)
        require(digest(raw) == original['configSha256'], 'debian_stock_bound_configuration_changed')
    verify()
    return owner, verify


_BTC_FEE_SOURCES = frozenset(('override_feerate','min_relay_fee','electrum','electrum_default',
                             'estimatesmartfee','paytxfee','relayfee'))
_F15_CASE = 'f15b3eead20b621d5a1fbf0a5265fa4911c9b27a3bbda26bdcd76fb35ff01ebe'
_F15_EXPIRY_PROOF = '8baffc7178edc0bad6f50a1a9919d59365d2e3084cf2abf94a9428de1b9af707'


def btc_successor_scope(case32):
    scope = RETAINED_OBSOLETE
    require(type(scope) is dict and set(scope) == {'successorCase32','expiryProofSha256','btcFeeSource'}
            and scope['successorCase32'] == case32 and case32 != _OBSOLETE_CASE
            and hex_digest(case32) and hex_digest(scope['expiryProofSha256'])
            and type(scope['btcFeeSource']) is str and scope['btcFeeSource'] in _BTC_FEE_SOURCES,
            'debian_stock_retained_obsolete_scope')
    return scope


def verify_btc_publication_fee(case, quote):
    scope = btc_successor_scope(case['case_id'])
    requested, ceiling = case['ltc_fee_rate'], case['max_ltc_fee_rate']
    require(type(requested) is str and type(ceiling) is str
            and all(re.fullmatch('[1-9][0-9]{0,18}', value) for value in (requested,ceiling))
            and int(requested) <= int(ceiling), 'debian_stock_publication_fee_review')
    sources = (scope['btcFeeSource'],)
    if case['case_id'] == _F15_CASE:
        # The two observed Electrum paths agree at target 2 for this exact offer only.
        require(scope['expiryProofSha256'] == _F15_EXPIRY_PROOF and sources == ('electrum',)
                and requested == ceiling == '1000'
                and case.get('ltc_atoms') == '100001' and case.get('wow_atoms') == '1000000001'
                and case.get('wow_fee_rate') == case.get('max_wow_fee_rate') == '20000000',
                'debian_stock_f15_publication_terms_changed')
        sources = ('electrum', 'electrum_default')
    actual = quote()
    require(type(actual) is dict and set(actual) == {'target','source','rateAtoms'}
            and type(actual['target']) is int and actual['target'] == 2
            and actual['source'] in sources, 'debian_stock_publication_fee_basis_changed')
    require(type(actual['rateAtoms']) is int and actual['rateAtoms'] == int(requested),
            'debian_stock_publication_fee_rate_changed')


def retained_obsolete_offer(maker, case32, request, now):
    """One marked-old row only; an absent receipt cannot adjust readiness."""
    if RETAINED_OBSOLETE is None:
        return False
    scope = btc_successor_scope(case32)
    raw = maker.read_bytes(_OBSOLETE_PATH, private=True, maximum=4096)
    proof = maker.decode(raw)
    require(digest(raw) == scope['expiryProofSha256'] and canonical(proof) + b'\n' == raw
            and proof['kind'] == 'exact-btc-xmr-retained-obsolete-offer'
            and proof['case32'] == _OBSOLETE_CASE and proof['offerId28'] == _OBSOLETE_OFFER
            and proof['relayRevokeProofSha256'] == _OBSOLETE_RELAY_PROOF
            and proof['validUntil'] == _OBSOLETE_EXPIRES and _OBSOLETE_EXPIRES <= proof['observedAt'] <= now
            and proof['localStockExpired'] is True and proof['noBidsOrChainWork'] is True
            and proof['financialAuthority'] is False, 'debian_stock_retained_obsolete_proof')
    detail = request('GET','/json/offers/'+_OBSOLETE_OFFER+'?with_extra_info=true')
    require(type(detail) is list and len(detail) == 1 and type(detail[0]) is dict, 'debian_stock_retained_obsolete_shape')
    row = detail[0]
    historical = proof['retainedInactiveOwnOfferCount']
    require(type(historical) is int and row['offer_id'] == _OBSOLETE_OFFER
            and row['is_expired'] is True and type(row['is_revoked']) is bool
            and row['is_revoked'] is proof['localStockMarkedRevoked']
            and historical == (0 if row['is_revoked'] else 1)
            and digest(canonical([row | {'is_expired':False,'is_revoked':False}])) == _OBSOLETE_DETAIL,
            'debian_stock_retained_obsolete_exact_current_row')
    return historical == 1


def f15_readiness_request(maker, case32, request, clock):
    """Project the two authenticated, expired f15 rows out of cumulative totals only."""
    if RETAINED_F15 is None:
        return request
    scope = RETAINED_F15
    require(type(scope) is dict and set(scope) == {'successorCase32', 'terminalSha256'}
            and scope['successorCase32'] == case32 and hex_digest(case32)
            and case32 not in (_F15_CASE, _OBSOLETE_CASE) and hex_digest(scope['terminalSha256'])
            and btc_successor_scope(case32)['expiryProofSha256'] == _F15_EXPIRY_PROOF,
            'debian_stock_f15_history_scope')

    def wrapped(method, endpoint, *args):
        require(method == 'GET' and args in ((), (None,)), 'debian_stock_f15_history_get_only')
        result = request(method, endpoint, *args)
        if endpoint != '/json':
            return result
        raw = maker.read_bytes(_F15_TERMINAL_PATH, private=True, maximum=8192)
        require(digest(raw) == scope['terminalSha256'], 'debian_stock_f15_terminal_changed')
        proof = maker.decode(raw)
        require(type(proof) is dict and canonical(proof) + b'\n' == raw
                and proof.get('kind') == 'f15-original-offer-and-retained-books'
                and proof.get('financialAuthority') is False and proof.get('settlementVerified') is False,
                'debian_stock_f15_terminal_proof')
        row, history = proof.get('stock'), proof.get('history')
        require(type(row) is dict and type(history) is dict and row.get('protectedSource') == _F15_SOURCE
                and row.get('kind') == 'btc-xmr-f15-pre-go-offer-expiry-observed'
                and row.get('case32') == _F15_CASE and row.get('offerId28') == _F15_OFFER
                and row.get('bidId28') == _F15_BID and row.get('financialAuthority') is False
                and row.get('offerState') == 4 and row.get('bidState') == 31
                and (row.get('sqlOfferCount'), row.get('sqlBidCount'), row.get('sqlTransactionCount')) == (2, 1, 0)
                and type(row.get('observedAt')) is int and 1795591869 <= row['observedAt'] <= clock()
                and history.get('retirementSha256') == '4312bae6706f336ee588155bd203b451aca66f5740d1e7e766e6749aa736c767'
                and history.get('proposalSha256') == row.get('proposalSha256')
                == '88f406f26f07898774d1539c857499b98ab82114b1aec346f5cebff63eb9edc2'
                and history.get('checkpointSha256') == 'e8fc8098e413ff7788e7ebc64efe852000c9792c674165ea8ed3e543073fc38d'
                and history.get('priorBe7ExpirySha256') == _F15_EXPIRY_PROOF,
                'debian_stock_f15_terminal_proof')
        offers = request('GET', _F15_OFFER_PATH)
        bid = request('GET', _F15_BID_PATH)
        require(type(offers) is list and len(offers) == 1 and type(offers[0]) is dict
                and offers[0].get('offer_id') == _F15_OFFER and offers[0].get('is_own_offer') is True
                and offers[0].get('is_expired') is True and offers[0].get('is_revoked') is False
                and digest(canonical(offers[0])) == row.get('offerDetailSha256')
                and type(bid) is dict and bid.get('offer_id') == _F15_OFFER
                and bid.get('bid_state_ind') == 31 and digest(canonical(bid)) == row.get('bidDetailSha256'),
                'debian_stock_f15_terminal_rows_changed')
        require(type(result) is dict and all(type(result.get(key)) is int and result[key] >= 1
                for key in ('num_sent_offers', 'num_recv_bids')), 'debian_stock_f15_terminal_summary')
        return result | {'num_sent_offers': result['num_sent_offers'] - 1, 'num_recv_bids': result['num_recv_bids'] - 1}
    return wrapped


def prepare_action(maker, parent, review, original, selection, request, deadline, fee_quote):
    operation_review(review, original, selection)
    case, action = review['case'], review['action']
    retained = retained_obsolete_offer(maker,case['case_id'],request,deadline.check())
    maker.check_readiness(case, action['operation'], request, parent.project_networks, [parent.RELAY],retained_checked=retained)
    if action['operation'] == 'publish':
        verify_btc_publication_fee(case, fee_quote)
        return '/json/offers/new', maker.offer_body(case, deadline.check())
    offer_id, bid_id = action['offer_id'], action['bid_id']
    maker.offer_check(request('GET', '/json/offers/' + offer_id + '?with_extra_info=true'), offer_id, case, deadline.check())
    maker.bid_check(request('GET', '/json/bids/' + bid_id), bid_id, offer_id, case, deadline.check(), True)
    return '/json/bids/' + bid_id, {'accept': True}


def checked_readback(record, case32, action, review_sha, intent_sha, now):
    keys = {'schema','kind','case32','reviewSha256','intentSha256','offerId28','bidId28',
            'bidState','observedAt','wireIdsSha256','acknowledgementRetained','settlementVerified'}
    require(type(record) is dict and set(record) == keys and record['schema'] == 1
            and record['kind'] == 'owned-stock-accept-readback' and record['case32'] == case32
            and record['reviewSha256'] == review_sha and record['intentSha256'] == intent_sha
            and record['offerId28'] == action['offer_id'] and record['bidId28'] == action['bid_id']
            and record['bidState'] == 30 and type(record['observedAt']) is int
            and 0 <= now-record['observedAt'] < 30 and hex_digest(record['wireIdsSha256'])
            and record['acknowledgementRetained'] is False and record['settlementVerified'] is False,
            'debian_stock_accept_readback_binding')


def remote_action(parent, packet, commit, mode):
    """Only a fresh signature from the existing budget GO can reach the one stock POST."""
    require(mode in ('inspect-accept', 'prepare', 'execute', 'status') and type(packet) is dict, 'debian_stock_worker_mode')
    require(sys.platform == 'linux' and parent.source_commit() == commit
            and str(parent.ROOT) == parent.REMOTE_ROOT + commit, 'debian_stock_source_checkout')
    maker = parent.maker
    selection = read_selection(maker.read_bytes)
    review = packet.get('review')
    require(type(review) is dict and type(review.get('action')) is dict, 'debian_stock_worker_frame')
    handoff = selection.get('schema') == 2 and review['action'].get('operation') == 'accept'
    require(mode != 'inspect-accept' or handoff, 'debian_stock_handoff_mode_closed')
    fields = {'review', 'baseline', 'reviewSha256'} | ({'signed'} if mode in ('execute','status') else set())
    if handoff:
        fields |= {'factsSha256','nativeOfferValidUntil'} | ({'handoff'} if mode != 'inspect-accept' else set())
        selection = handoff_selection(review, selection)
    require(set(packet) == fields and hex_digest(packet['reviewSha256'])
            and (not handoff or hex_digest(packet['factsSha256']) and type(packet['nativeOfferValidUntil']) is int), 'debian_stock_worker_frame')
    if review['action'].get('operation') == 'publish':
        case = review.get('case')
        require(type(case) is dict and hex_digest(case.get('case_id')), 'debian_stock_worker_frame')
        btc_successor_scope(case['case_id'])
    approval = (verify_handoff(packet['handoff'], review, selection, packet, commit, int(time.time()), observe=mode=='status')
                if handoff and mode != 'inspect-accept' else None)
    original = parent.baseline(base64.b64decode(packet['baseline'], validate=True))
    owner, verify = checked_runtime(parent, original, review, selection)
    deadline = maker.Deadline(review['case']['valid_until'])
    if approval is not None and mode != 'status':
        deadline.narrow(approval['validUntil'])
    # The existing remote journal has the same selected case with its fixed Debian path.
    local_case = review['case'] | {'directory': str(parent.debian.PROFILE.parent / ('smirk-btc-stock-' + selection['case32']))}
    local_review = review | {'case': local_case}

    def fee_quote():
        verify()
        quote = parent.stock_publication_fee_basis(owner,deadline,original)
        verify()
        return quote

    def request(method, endpoint, body=None):
        require(method == 'GET' and body is None, 'debian_stock_prepare_read_only')
        verify()
        result = maker.exchange(owner, parent.authenticate, deadline, 'GET', endpoint)
        if endpoint == '/json/wallets/XMR' and review['action']['operation'] == 'publish':
            case = review['case']
            parent.confirmed_lock_capacity(result, int(case['wow_atoms']), int(case['wow_fee_reserve_atoms']))
        if approval is not None and mode != 'status':
            offer_id, bid_id = review['action']['offer_id'], review['action']['bid_id']
            if endpoint == '/json/offers/' + offer_id + '?with_extra_info=true':
                require(maker.offer_check(result, offer_id, local_case, deadline.check()) == approval['offerExpiresAt'],
                        'debian_stock_handoff_offer_changed')
            if endpoint == '/json/bids/' + bid_id:
                require(type(result) is dict and result.get('expired_at') == approval['bidExpiresAt']
                        and type(result.get('addr_from')) is str
                        and digest(maker.modern_reference().checked_smsg_address(result['addr_from']).encode('ascii')) == approval['senderSha256'],
                        'debian_stock_handoff_bid_changed')
        return result
    request = f15_readiness_request(maker, selection['case32'], request, deadline.check)
    if mode == 'inspect-accept':
        directory = Path(local_case['directory'])
        retained = maker.decode(maker.read_bytes(directory / 'publish.receipt.json', private=True))
        require(retained == {'schema':1, 'case_sha256':maker.case_binding(local_review), 'operation':'publish',
                             'offer_id':review['action']['offer_id'], 'state':'unverified_stock_acknowledgement'}
                and not os.path.lexists(directory / 'accept.intent.json'), 'debian_stock_prior_publication_required')
        retained = retained_obsolete_offer(maker,local_case['case_id'],request,deadline.check())
        maker.check_readiness(local_case, 'accept', request, parent.project_networks, [parent.RELAY],retained_checked=retained)
        stock = observe_handoff(maker, review, request, deadline)
        now = deadline.check()
        return {'schema':1, 'kind':'debian-stock-pre-accept-bid', 'commit':commit, 'case32':selection['case32'],
                'offerId28':review['action']['offer_id'], 'bidId28':review['action']['bid_id'],
                'controllerSha256':selection['controllerSha256'], 'reviewSha256':packet['reviewSha256'],
                'factsSha256':packet['factsSha256'], 'nativeOfferValidUntil':packet['nativeOfferValidUntil'],
                'observedAt':now, **stock, 'validUntil':min(
                    now + HANDOFF_MAX_SECONDS, stock['offerExpiresAt'], stock['bidExpiresAt'],
                    packet['nativeOfferValidUntil'], selection['validUntil'], local_case['valid_until'])}
    if mode == 'prepare':
        if local_review['action']['operation'] == 'publish':
            require(not os.path.lexists(local_case['directory']), 'debian_stock_publication_journal_present')
        endpoint, body = prepare_action(maker, parent, review, original, selection, request, deadline, fee_quote)
        return {'phase': 'prepared', 'case32': selection['case32'], 'endpoint': endpoint, 'body': body,
                'reviewSha256': packet['reviewSha256'], 'financialAuthority': False}

    signed = packet['signed']
    require(type(signed) is dict and set(signed) == {'grant', 'signature', 'publicKey'}, 'debian_stock_worker_signature_frame')
    grant = signed['grant']
    require(grant.get('sourceCommit') == commit and grant.get('reviewSha256') == packet['reviewSha256'],
            'debian_stock_worker_grant_identity')
    verify_grant(grant, review, selection, int(time.time()), observe=mode == 'status')
    check_signature(grant, signed['signature'], selection, signed['publicKey'])
    if mode == 'status':
        require(grant['operation'] == 'accept', 'debian_stock_accept_endpoint')
        directory = Path(local_case['directory'])
        marker = maker.decode(maker.read_bytes(directory.with_suffix('.accepted.json'), private=True))
        require(marker['grantSha256'] == digest(canonical(grant)), 'debian_stock_status_original_acceptance')
        if 'readbackSha256' in marker:
            raw = maker.read_bytes(directory / 'accept.readback.json', private=True)
            receipt = maker.decode(raw)
            require(digest(raw) == marker['readbackSha256'] and not os.path.lexists(directory / 'accept.receipt.json')
                    and receipt['offerId28'] == review['action']['offer_id'] and receipt['bidId28'] == review['action']['bid_id']
                    and receipt['case32'] == selection['case32'] and receipt['reviewSha256'] == grant['reviewSha256']
                    and receipt['acknowledgementRetained'] is False, 'debian_stock_status_original_acceptance')
        else:
            receipt = maker.decode(maker.read_bytes(directory / 'accept.receipt.json', private=True))
            require(receipt['offer_id'] == review['action']['offer_id'] and receipt['bid_id'] == review['action']['bid_id'],
                    'debian_stock_status_original_acceptance')
        raw = request('GET', grant['endpoint'])
        taker = parent.module('stock_taker_status', 'scripts/control-basicswap-stock-taker.py')
        return taker.public_bid_status(raw, review, review['action']['bid_id'], int(time.time()), marker['sender'])
    if grant['operation'] == 'publish':
        verify_btc_publication_fee(local_case,fee_quote)
    journal = maker.Journal(local_review)
    try:
        def ready(operation):
            require(operation == grant['operation'], 'debian_stock_worker_operation')
            retained = retained_obsolete_offer(maker,local_case['case_id'],request,deadline.check())
            maker.check_readiness(local_case, operation, request, parent.project_networks, [parent.RELAY],retained_checked=retained)
        def dispatch(method, endpoint, body=None):
            if method == 'GET':
                return request(method, endpoint, body)
            verify()
            verify_grant(grant, review, selection, int(time.time()))
            if approval is not None:
                deadline.check()
            require(method == 'POST' and endpoint == grant['endpoint'] and digest(canonical(body)) == grant['bodySha256'],
                    'debian_stock_budget_intent_changed')
            if grant['operation'] == 'publish':
                verify_btc_publication_fee(local_case,fee_quote)
            return maker.exchange(owner, parent.authenticate, deadline, method, endpoint, body)
        readback = {}
        def observe(sender):
            # execute_action calls this only after its one authenticated acceptance POST.
            verify()
            require(grant['operation'] == 'accept' and journal.uncertain, 'debian_stock_accept_readback_binding')
            taker = parent.module('stock_taker_readback', 'scripts/control-basicswap-stock-taker.py')
            shared = taker.private_stock_module('lib/basicswap_ltc_accept_readback.py')
            proof = shared.acceptance_wire_record(maker, owner, journal, local_review, deadline, request, sender,
                                                  {'device':2050, 'inode':67264421}, packet['reviewSha256'])
            verify()
            journal.write('accept.readback.json', proof)
            journal.uncertain = False
            readback['proof'] = proof
            return {'operation':'accept','offer_id':review['action']['offer_id'],
                    'bid_id':review['action']['bid_id'],'bid_sender_address':sender,'settlement_verified':False}

        result = maker.execute_action(local_review, packet['reviewSha256'], journal, dispatch, ready, deadline,
                                      readback_acceptance=observe if grant['operation']=='accept' else None)
        if result['operation'] == 'accept':
            path = Path(local_case['directory']).with_suffix('.accepted.json')
            sender = result['bid_sender_address']
            maker.modern_reference().checked_smsg_address(sender)
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, 'wb') as stream:
                marker = {'grantSha256': digest(canonical(grant)), 'sender': sender}
                if readback:
                    marker['readbackSha256'] = digest(canonical(readback['proof']))
                stream.write(canonical(marker))
                stream.flush()
                os.fsync(stream.fileno())
            directory = os.open(path.parent, os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        return {'phase': 'result', 'case32': selection['case32'], 'intentSha256': grant['intentSha256'],
                'operation': result['operation'], 'offerId28': result['offer_id'], 'bidId28': result.get('bid_id'),
                'stockAcknowledgementOnly': not readback, 'settlementVerified': False,
                **({'readback':readback['proof']} if readback else {})}
    finally:
        journal.close()


def checked_prepared_action(maker, review, review_sha, prepared, now):
    operation, case = review['action']['operation'], review['case']
    require(type(prepared) is dict and set(prepared) == {'phase','case32','endpoint','body','reviewSha256','financialAuthority'}
            and prepared['phase'] == 'prepared' and prepared['case32'] == case['case_id']
            and prepared['reviewSha256'] == review_sha and prepared['financialAuthority'] is False,
            'debian_stock_prepare_reply')
    endpoint, body = prepared['endpoint'], prepared['body']
    if operation == 'accept':
        require(endpoint == '/json/bids/' + review['action']['bid_id'] and body == {'accept': True},
                'debian_stock_accept_endpoint')
    else:
        ttl = body.get('valid_for_seconds') if type(body) is dict else None
        require(type(ttl) is int and 600 <= ttl <= min(case['offer_ttl_secs'], case['valid_until'] - now + 5)
                and endpoint == '/json/offers/new', 'debian_stock_publish_endpoint')
        # The stock engine recomputes the TTL immediately before POST. Require
        # its independently generated body to stay identical for this grant.
        require(ttl == case['offer_ttl_secs'] and case['valid_until'] - now >= ttl + 90,
                'debian_stock_publication_ttl_would_change')
        expected = maker.offer_body(case, now)
        require(body == expected | {'valid_for_seconds': ttl}, 'debian_stock_publication_terms_changed')
    return endpoint, body


def mac_action(parent, review, review_sha, journal, channel, original_raw, invoke, *, review_path=None, facts_sha=None, native_offer_expiry=None):
    """Run inside the genuine budget-owned child. Keep every unknown attempt in its original journal."""
    maker = parent.maker
    selection = read_selection(maker.read_bytes)
    original = parent.baseline(original_raw)
    handoff = selection.get('schema') == 2 and review['action']['operation'] == 'accept'
    if handoff:
        selection = handoff_selection(review, selection)
    operation_review(review, original, selection)
    require(journal.channel is channel, 'debian_stock_budget_child_required')
    maker.require_ordinary_plan_owner(review, journal)
    packet = {'baseline': base64.b64encode(original_raw).decode(), 'review': review, 'reviewSha256': review_sha}
    operation, case = review['action']['operation'], review['case']
    require(not journal.exists(operation+'.intent.json'), 'debian_stock_operation_already_attempted')
    if operation == 'accept':
        require(journal.read('publish.receipt.json').get('offer_id') == review['action']['offer_id'],
                'debian_stock_prior_publication_required')
    if handoff:
        require(isinstance(review_path, Path) and hex_digest(facts_sha)
                and type(native_offer_expiry) is str and re.fullmatch('[1-9][0-9]{0,13}', native_offer_expiry),
                'debian_stock_handoff_review_required')
        packet['factsSha256'] = facts_sha
        packet['nativeOfferValidUntil'] = int(native_offer_expiry)
        packet['handoff'] = wait_for_handoff(maker, review, journal, review_path, selection, packet, invoke, parent.source_commit())
    prepared = invoke('prepare', packet)
    endpoint, body = checked_prepared_action(maker, review, review_sha, prepared, int(time.time()))
    if handoff:
        verify_handoff(packet['handoff'], review, selection, packet, parent.source_commit(), int(time.time()))
    journal.begin(operation, endpoint, body, review_sha)
    channel.before_post(journal)
    signed = sign_after_budget(maker, review, review_sha, journal, endpoint, body, parent.source_commit(),
                               **({'handoff_packet':packet} if handoff else {}))
    result = invoke('execute', packet | {'signed': signed})
    fallback = type(result) is dict and 'readback' in result
    require(type(result) is dict and set(result) == ({'phase','case32','intentSha256','operation','offerId28','bidId28',
            'stockAcknowledgementOnly','settlementVerified'} | ({'readback'} if fallback else set())) and result['phase'] == 'result'
            and result['case32'] == case['case_id'] and result['operation'] == operation and hex_digest(result['offerId28'],56)
            and result['intentSha256'] == signed['grant']['intentSha256'] and result['stockAcknowledgementOnly'] is (not fallback)
            and result['settlementVerified'] is False, 'debian_stock_publication_or_acceptance_unknown')
    ids = {'offer_id': result['offerId28']}
    if operation == 'accept':
        require(ids['offer_id'] == review['action']['offer_id'] and result['bidId28'] == review['action']['bid_id'],
                'debian_stock_accept_result_changed')
        ids['bid_id'] = result['bidId28']
    else:
        require(result['bidId28'] is None, 'debian_stock_publication_result_changed')
    readback_digest = None
    if fallback:
        require(operation == 'accept' and channel.observe_bid and channel.phase == 'spent' and journal.uncertain
                and not journal.exists('accept.receipt.json'), 'debian_stock_accept_readback_binding')
        # The remote journal has its own case directory and consequently a different case digest.
        # Rebuild that exact signed review's local intent and bind both records to their own bytes.
        remote = review | {'case': case | {'directory': str(parent.debian.PROFILE.parent / ('smirk-btc-stock-' + case['case_id']))}}
        local_intent = journal.read('accept.intent.json')
        remote_intent = local_intent | {'case_sha256': maker.case_binding(remote)}
        proof = result['readback']
        checked_readback(proof, case['case_id'], review['action'], review_sha, digest(canonical(remote_intent)), int(time.time()))
        channel.check()
        require(digest(canonical(local_intent)) == signed['grant']['intentSha256'], 'debian_stock_accept_readback_binding')
        record = proof | {'intentSha256':signed['grant']['intentSha256']}
        journal.write('accept.readback.json',record)
        journal.uncertain = False
        readback_digest = digest(canonical(record))
    else:
        journal.finish(operation, ids)
    def status():
        require(operation == 'accept', 'debian_stock_accept_endpoint')
        journal.check()
        return invoke('status', packet | {'signed': signed})
    return {'operation': operation, **ids, 'settlement_verified': False,
            **({'accept_readback_sha256':readback_digest} if readback_digest else {})}, status


def uses_debian_reference(review, maker):
    linked = review.get('referenceEvidence', {})
    expected = maker.modern_reference().evidence_path(review['case']['case_id'])
    require(linked.get('path') == str(expected), 'debian_stock_reference_path')
    raw = maker.read_bytes(expected, private=True)
    require(maker.sha(raw) == linked.get('sha256'), 'debian_stock_reference_changed')
    return maker.decode(raw).get('platform') == 'debian-stock-peer'


def validate_controller(review, maker):
    reference = maker.modern_reference()
    home = Path.home()
    maker.exact(review, ('schema', 'case', 'action', 'sources', 'referenceEvidence'))
    case = review['case']
    require(review['schema'] == 5 and all(key in case for key in maker.PUBLIC_CASE_FIELDS),
            'debian_stock_fresh_maker_case_required')
    selection = read_selection(maker.read_bytes)
    require(case['case_id'] == selection['case32'] and digest(canonical(case)) == selection['caseSha256']
            and case['pairId'] == 'btc-xmr' and case['direction'] == 'XmrForBtc'
            and case['stock_side'] == 'Maker' and case['stock_role'] == 'Follower' and case['native_role'] == 'Leader'
            and case['network'] == 'mainnet' and case['protocol'] == 8 and case['source_commit'] == SOURCE
            and case['local_messaging_address'] != reference.discovery_address()
            and case['peer_messaging_address'] == reference.discovery_address()
            and hex_digest(case['case_id']) and hex_digest(case['review_id']), 'debian_stock_fresh_maker_case_required')
    base = {key: value for key, value in case.items() if key not in maker.PUBLIC_CASE_FIELDS and key != 'pairId'}
    maker._validate_base({'schema': 2, 'sources': review['sources'], 'case': base, 'action': review['action']},
                         home=home, modern=True)
    for coin in ('ltc','wow'):
        require(maker.amount(case[coin+'_atoms']) + maker.amount(case[coin+'_fee_reserve_atoms'])
                <= maker.amount(case['max_'+coin+'_exposure_atoms']), 'debian_stock_case_exposure')
    require(read_reference(review, home, maker.read_bytes, maker.decode, reference, None, False),
            'debian_stock_reference_scope')


def read_reference(review, home, read_bytes, decode, reference, now, retained):
    case = review['case']
    link = review['referenceEvidence']
    require(set(link) == {'path','sha256'} and hex_digest(link['sha256'])
            and Path(link['path']) == reference.evidence_path(case['case_id'], home), 'debian_stock_reference_path')
    raw = read_bytes(Path(link['path']), private=True)
    require(digest(raw) == link['sha256'], 'debian_stock_reference_changed')
    receipt = decode(raw)
    if type(receipt) is not dict or receipt.get('platform') != 'debian-stock-peer':
        return False
    s = read_selection(read_bytes)
    fields = {'schema','kind','platform','sourceCommit','version','protocol','peer','case32','observedAt',
              'validUntil','stockPlanSha256','preflight','financialAuthority'}
    require(raw == canonical(receipt) and set(receipt) == fields and receipt['schema'] == 1
            and receipt['kind'] == 'stock-reference-observation' and receipt['case32'] == case['case_id'] == s['case32']
            and (receipt['sourceCommit'], receipt['version'], receipt['protocol'], receipt['peer']) == (SOURCE,'0.19.2',8,'peer-a')
            and receipt['financialAuthority'] is False and case['pairId'] == 'btc-xmr'
            and receipt['stockPlanSha256'] == s['stockPlanSha256'] == review['sources']['stock_plan_sha256'],
            'debian_stock_reference_scope')
    proof = receipt['preflight']
    require(type(proof) is dict and digest(canonical(proof)) == s['preflightSha256'], 'debian_stock_preflight_changed')
    require(proof['kind'] == 'debian-btc-xmr-stock-preflight' and proof['pairId'] == 'btc-xmr'
            and proof['acceptedSocketVerified'] is True and proof['makerPublishReadiness'] is True
            and proof['enginePid'] == case['engine_pid'] and proof['originalInventorySha256'] == ORIGINAL_INVENTORY
            and proof['financialAuthority'] is False and proof['observedAt'] == receipt['observedAt'],
            'debian_stock_preflight_scope')
    now = int(time.time()) if now is None else now
    require(type(receipt['validUntil']) is int and type(receipt['observedAt']) is int
            and receipt['observedAt'] < case['valid_until'] <= receipt['validUntil'] <= min(s['validUntil'],receipt['observedAt']+86400)
            and (retained or receipt['observedAt'] <= now < receipt['validUntil']), 'debian_stock_preflight_window')
    return True


def local_agent_environment():
    import stat
    require(sys.platform == 'darwin', 'debian_stock_mac_budget_required')
    path = os.environ.get('SSH_AUTH_SOCK')
    if not path:
        result = subprocess.run(['/bin/launchctl', 'getenv', 'SSH_AUTH_SOCK'], stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=3, check=False)
        require(result.returncode == 0 and 0 < len(result.stdout) <= 4096, 'debian_stock_local_agent_unavailable')
        path = result.stdout.decode('ascii').strip()
    socket = Path(path)
    info = socket.lstat()
    require(socket.is_absolute() and info.st_uid == os.getuid() and stat.S_ISSOCK(info.st_mode),
            'debian_stock_local_agent_unavailable')
    return {'HOME': str(Path.home()), 'PATH': '/usr/bin:/bin:/usr/sbin:/sbin', 'SSH_AUTH_SOCK': str(socket)}


def invoke(parent, stage, packet):
    raw = canonical(packet)
    require(0 < len(raw) <= parent.LIMIT, 'debian_stock_worker_frame')
    cmd = parent.checked_command(parent.source_commit(), stage)
    result = subprocess.run(cmd, input=raw, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            env=local_agent_environment(), timeout=115, check=False)
    require(0 < len(result.stdout) <= 4096, 'debian_stock_worker_outcome_unknown')
    reply = parent.maker.decode(result.stdout)
    if result.returncode:
        cause = reply.get('cause') if type(reply) is dict else None
        if type(cause) is str and (cause in BUDGET_CAUSES or cause in parent.PUBLIC_CAUSES):
            raise Refusal(cause)
        raise Refusal('debian_stock_worker_outcome_unknown')
    return reply


def require_owned_maker_start(plan, review, review_sha, channel):
    case = review['case']
    require(case['stock_side'] == 'Maker' and not ('completed' in plan or 'retired' in plan)
            and channel.quiet_history is None, 'debian_stock_fresh_maker_only')
    if channel.pre_intent_resume is None:
        return
    require(review['schema'] == 5 and case['pairId'] == 'btc-xmr'
            and review['action'] == {'operation':'publish'} and channel.operation == 'publish'
            and (case['case_id'], review_sha, channel.pre_intent_resume) in (PUBLICATION_RESUME, FOURTH_PUBLICATION_RESUME)
            and not os.path.lexists(case['directory']), 'debian_stock_fresh_maker_only')


def run_owned_child(child, path, digest, plan, review, channel):
    maker = child.m
    journal = parent = None
    result = None
    primary = None
    cleanup = []
    try:
        require_owned_maker_start(plan, review, digest, channel)
        parent = child.debian_stock_module('check-btc-xmr-stock-parent.py')
        refs = [{'path': str(path), 'sha256': digest}, plan['controller'], review['referenceEvidence']]
        facts = None
        if plan['nativeFacts'] is not None:
            refs.append(plan['nativeFacts'])
            facts = maker.decode(maker.read_bytes(maker.absolute(plan['nativeFacts']['path']), private=True))
            require(child.mv3_relay_urls_match([parent.RELAY], facts['relayUrls']), 'owned_public_relays_changed')
        journal = child.PublicMakerJournal(review, channel, refs)
        original = maker.read_bytes(maker.absolute(review['sources']['stock_plan_path']), private=True)
        def checked_invoke(stage, packet):
            journal.check()
            maker.check_sources(review)
            return invoke(parent, stage, packet)
        result, status = mac_action(parent, review, digest, journal, channel, original, checked_invoke,
                                    review_path=path, facts_sha=None if facts is None else plan['nativeFacts']['sha256'],
                                    native_offer_expiry=None if facts is None else facts['offer'].get('validUntil'))
        channel.complete(result)
        if channel.observe_bid:
            require(review['action']['operation'] == 'accept', 'owned_status_modern_accept_required')
            deadline = child.stock_bid_observation_deadline(review['case']['valid_until'])
            for _ in range(5760):
                deadline.check()
                current = status()
                channel.send(current)
                if current['completed']:
                    break
                time.sleep(15)
            else:
                raise child.Refusal('public_status_observation_bound')
    except BaseException as error:
        primary = error
    if journal is not None:
        try:
            journal.close()
        except BaseException as error:
            cleanup.append(error)
    if primary is not None or cleanup:
        try:
            frame = child.owned_child_failure_frame(primary is not None, primary, cleanup)
            if type(primary) is Refusal and len(primary.args) == 1:
                cause = primary.args[0]
                if type(cause) is str and (cause in BUDGET_CAUSES or parent is not None and cause in parent.PUBLIC_CAUSES):
                    frame['cause'] = cause
            channel.send(frame)
        except BaseException as error:
            cleanup.append(error)
    try:
        channel.close()
    except BaseException as error:
        cleanup.append(error)
    if primary is not None or cleanup:
        raise child.OwnedStockRetirement(primary is not None, primary, cleanup)
    return result


# Bounded diagnostics can cross the SSH boundary even after a lost submit. An
# unacknowledged journal intent remains independently authoritative on both hosts.
BUDGET_CAUSES = {node.value for node in ast.walk(ast.parse(Path(__file__).read_bytes()))
                 if isinstance(node, ast.Constant) and type(node.value) is str
                 and re.fullmatch(r'debian_stock_[a-z0-9_]{1,90}', node.value)}
