#!/usr/bin/env python3
"""Default-closed dedicated stock receive-offer identity setup.

One stock RECV_OFFER address, then separately reviewed peer SEND_OFFER import.
No seed/private-key export or funding.
The unchanged stock wallet derives and stores the local key. The separate
import admits only the reviewed public destination; neither action authorizes
a trade or establishes tested peer connectivity.
Default check reads supplied public source/review metadata only.
"""
import argparse
import hashlib
import http.client
import importlib.util
import json
import os
from pathlib import Path
import pwd
import re
import resource
import signal
import stat
import sys
import time
import base64

MAKER_SHA = '992a9ae3898fea9fe2c30ac4a0e982272743b2b073273880e13f1ba565fdee7a'
MAKER_PATH = Path(__file__).resolve().with_name('control-basicswap-stock-maker.py')
# This is committed public source, not an operator-supplied executable.
_source = MAKER_PATH.read_bytes()
if hashlib.sha256(_source).hexdigest() != MAKER_SHA:
    raise SystemExit('reviewed maker support source changed')
_spec = importlib.util.spec_from_file_location('reviewed_maker_support', MAKER_PATH)
m = importlib.util.module_from_spec(_spec)
sys.dont_write_bytecode = True
exec(compile(_source, str(MAKER_PATH), 'exec'), m.__dict__)
Refusal, need, sha, canonical = m.Refusal, m.need, m.sha, m.canonical
read_bytes, exact, integer, absolute, decode = m.read_bytes, m.exact, m.integer, m.absolute, m.decode
MODERN_MESSAGING_ADMISSION = {'schema':1,'kind':'modern-stock-local-identity-v1','stockPlanSha256':'7f8b7dba00c86a21b5d4c1ffade0adc273db65b349541cc05e5006d311342af8','peer':'peer-a','operations':['new']}
MODERN_OBSERVER_SHA = '61dbb3fad4e5647072b93b91623066f2a50ca4fa0cc79aa96f29d1db3771437d'
LIMIT = 65536
PUBKEY = re.compile(r'0[23][0-9a-f]{64}\Z')


def directory_for(review, home=None):
    home = Path(pwd.getpwuid(os.getuid()).pw_dir) if home is None else Path(home)
    return home / 'Library/Application Support' / ('Smirk-stock-messaging-' + review['sources']['stock_plan_sha256'] + '-' + review['setup']['peer'])


def validate(review, now=None):
    now = int(time.time()) if now is None else now
    exact(review, ('schema', 'sources', 'setup', 'action'))
    modern=review.get('schema')==2
    need(type(review['schema']) is int and review['schema'] in (1,2), 'unsupported_messaging_review_schema')
    sources, setup = review['sources'], review['setup']
    exact(sources, ('self_sha256', 'observer_path', 'observer_sha256', 'helper_path', 'helper_sha256', 'stock_plan_path', 'stock_plan_sha256'))
    for name in ('self_sha256', 'observer_sha256', 'helper_sha256', 'stock_plan_sha256'):
        need(isinstance(sources[name], str) and m.HEX.fullmatch(sources[name]), 'source_digest_required')
    for name in ('observer_path', 'helper_path', 'stock_plan_path'):
        absolute(sources[name])
    exact(setup, ('setup_id', 'review_id', 'source_commit', 'peer', 'engine_pid', 'valid_until', 'expected_network_address', 'ltc_address_sha256', 'wow_address_sha256'))
    for name in ('setup_id', 'review_id', 'ltc_address_sha256', 'wow_address_sha256'):
        need(isinstance(setup[name], str) and m.HEX.fullmatch(setup[name]), 'setup_public_digest_required')
    row=m.modern_reference().reference() if modern else {'sourceCommit':m.PIN}
    need(setup['source_commit'] == row['sourceCommit'] and (setup['peer']==row['peer'] if modern else setup['peer'] in ('peer-a','peer-b')), 'pinned_dedicated_peer_required')
    integer(setup['engine_pid'], 2, (1 << 31) - 1)
    integer(setup['valid_until'], now + 1, now + 86400)
    address(setup['expected_network_address'])
    if modern:need(setup['expected_network_address']==m.modern_reference().discovery_address(), 'modern_discovery_context_required')
    action = review['action']
    need(isinstance(action, dict) and action.get('operation') in (('new','add-peer','add-native-peer') if modern else ('new','add-peer')), 'named_messaging_operation_required')
    exact(action, ('operation',) if action['operation']=='new' else ('operation','own_receipt_sha256','peer_receipt_sha256','peer_address','peer_pubkey') + (('native_facts_path','max_ltc_balance_atoms','max_wow_balance_atoms') if action['operation']=='add-native-peer' else ()))
    if action['operation'] in ('add-peer','add-native-peer'):
        for name in ('own_receipt_sha256', 'peer_receipt_sha256'):
            need(isinstance(action[name], str) and m.HEX.fullmatch(action[name]), 'retained_identity_receipt_digest_required')
        address(action['peer_address'])
        need(isinstance(action['peer_pubkey'], str) and PUBKEY.fullmatch(action['peer_pubkey']), 'peer_public_key_shape_invalid')
        if action['operation']=='add-native-peer':
            absolute(action['native_facts_path'])
            for coin in ('ltc','wow'):m.amount(action['max_'+coin+'_balance_atoms'])
            need(action['peer_address']==m.modern_reference().smsg_address(action['peer_pubkey']), 'native_public_sender_address_mismatch')
    return review


def address(value):
    need(isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9]{26,128}', value), 'public_messaging_address_required')
    return value


def check_sources(review):
    sources = review['sources']
    need(sha(read_bytes(Path(__file__))) == sources['self_sha256'], 'messaging_source_changed')
    need(sha(read_bytes(MAKER_PATH, maximum=1024 * 1024)) == MAKER_SHA, 'maker_support_source_changed')
    for field in ('observer', 'helper', 'stock_plan'):
        need(sha(read_bytes(Path(sources[field + '_path']), private=field == 'stock_plan', maximum=1024 * 1024)) == sources[field + '_sha256'], 'reviewed_dependency_changed_' + field)


def stable_binding(review):
    setup = {k: v for k, v in review['setup'].items() if k not in ('review_id', 'engine_pid', 'valid_until')}
    return {'schema': 1, 'case_sha256': sha(canonical({'setup': setup, 'stock_plan_sha256': review['sources']['stock_plan_sha256']}))}


class MessagingJournal(m.Journal):
    """Fixed per-profile new/peer slots, with the qualified lease primitives.

    Only an acknowledged new identity can admit a separately reviewed peer
    import. An uncertain or completed slot can never be attempted again.
    """
    journal_directory = staticmethod(directory_for)

    def __init__(self, review, home=None):
        self.path = self.journal_directory(review, home)
        self.fd, self.leased, self.uncertain = None, False, False
        m.no_links(self.path.parent)
        parent = self.path.parent.stat()
        need(parent.st_uid == os.getuid() and not parent.st_mode & 0o022, 'private_messaging_parent_required')
        fresh = review['action']['operation'] == 'new'
        if fresh:
            try:
                self.path.mkdir(mode=0o700)
            except FileExistsError:
                raise Refusal('messaging_setup_already_attempted_requires_reconciliation') from None
            fd = os.open(self.path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        m.no_links(self.path)
        info = self.path.lstat()
        need(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700 and info.st_uid == os.getuid(), 'private_messaging_directory_required')
        self.fd = os.open(self.path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        self.identity = (info.st_dev, info.st_ino)
        self.binding = stable_binding(review)
        try:
            self.check()
            known = {'binding.json', 'new.intent.json', 'new.receipt.json', 'peer.intent.json', 'peer.receipt.json', 'author.lease'}
            need(set(os.listdir(self.fd)) <= known, 'unknown_messaging_state_requires_reconciliation')
            if fresh:
                self.write('binding.json', self.binding)
            else:
                need(self.read('binding.json') == self.binding, 'messaging_profile_binding_changed')
                own = public_identity(self.read('new.receipt.json'), review['setup']['peer'], review['sources']['stock_plan_sha256'])
                intent = self.read('new.intent.json')
                exact(intent, ('schema', 'case_sha256', 'operation', 'path', 'body', 'body_sha256', 'review_sha256', 'state'))
                need(type(intent['schema']) is int and intent['schema'] == 1, 'creation_intent_schema_unknown')
                for field in ('case_sha256', 'body_sha256', 'review_sha256'):
                    need(isinstance(intent[field], str) and m.HEX.fullmatch(intent[field]), 'creation_intent_digest_unknown')
                need(intent['review_sha256'] == own['review_sha256'], 'creation_review_binding_changed')
                need(own.get('case_sha256') == intent.get('case_sha256') == self.binding['case_sha256'] and intent.get('operation') == 'new' and intent.get('path') == '/json/smsgaddresses/new' and intent.get('state') == 'submission_may_occur' and intent.get('body_sha256') == sha(canonical(intent.get('body'))), 'own_creation_intent_or_receipt_unknown')
                need(intent['body'] == {'addressnote': own.get('note')}, 'own_creation_note_unknown')
                need(not self.exists('peer.intent.json') and not self.exists('peer.receipt.json'), 'peer_import_already_attempted_requires_reconciliation')
            self.lease_identity = self.write('author.lease', {'pid': os.getpid()})
            self.leased = True
            self.check()
        except BaseException:
            os.close(self.fd)
            self.fd = None
            raise


def allowed(method, path):
    return (method=='GET' and re.fullmatch(r'/json/offers/[0-9a-f]{56}\?with_extra_info=true',path) is not None) or (method == 'GET' and path in ('/json', '/json/updatestatus', '/json/networks', '/json/wallets/LTC', '/json/wallets/WOW', '/json/smsgaddresses')) or (method == 'POST' and path in ('/json/smsgaddresses/new', '/json/smsgaddresses/add'))


def exchange(owner, authorization, deadline, method, path, body=None):
    need(allowed(method, path) and ((method == 'GET') == (body is None)), 'fixed_messaging_endpoint_required')
    if method == 'POST':
        exact(body, ('addressnote',) if path.endswith('/new') else ('addressnote', 'addresspubkey'))
        prefix = 'recv' if path.endswith('/new') else 'peer'
        need(isinstance(body['addressnote'], str) and re.fullmatch('smirk-' + prefix + r'-[0-9a-f]{64}-(peer-[ab]|native)', body['addressnote']), 'fixed_messaging_note_required')
        if path.endswith('/add'):
            need(isinstance(body['addresspubkey'], str) and PUBKEY.fullmatch(body['addresspubkey']), 'fixed_peer_public_key_required')
    deadline.check()
    class OneAttemptConnection(http.client.HTTPConnection):
        def send(self, data):
            deadline.check()
            need(self.sock is not None, 'connected_stock_socket_required')
            return super().send(data)
    connection = OneAttemptConnection('127.0.0.1', owner.port, timeout=10)
    connection.auto_open = 0
    prior = signal.signal(signal.SIGALRM, lambda *_: (_ for _ in ()).throw(Refusal('messaging_http_deadline')))
    signal.setitimer(signal.ITIMER_REAL, min(10, max(.001, deadline.end - time.monotonic())))
    try:
        connection.connect()
        owner.connected(connection.sock)
        deadline.check()
        header = authorization()  # No auth file read precedes accepted-FD proof.
        owner.check()
        deadline.check()
        connection.request(method, path, body=None if body is None else canonical(body), headers={'Authorization': header, 'Accept': 'application/json', 'Content-Type': 'application/json', 'Connection': 'close'})
        response = connection.getresponse()
        need(response.status == 200, 'stock_http_status_' + str(response.status))
        need(response.getheader('Content-Type', '').split(';')[0].strip() == 'application/json', 'stock_response_type_refused')
        data = response.read(LIMIT + 1)
        need(len(data) <= LIMIT, 'stock_response_too_large')
        value = decode(data)
        if isinstance(value, dict) and any(k in value for k in ('error', 'Error')):
            raise Refusal('stock_wallet_locked' if value.get('locked') is True else 'stock_reported_refusal')
        return value
    except (OSError, http.client.HTTPException, ValueError, UnicodeError) as error:
        raise Refusal(m.cause(error)) from None
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, prior)
        connection.close()


def baseline(rows, setup):
    need(isinstance(rows, list) and len(rows) == 1 and isinstance(rows[0], dict), 'only_reviewed_shared_network_address_allowed')
    row = rows[0]
    need(row.get('addr') == setup['expected_network_address'] and type(row.get('type')) is int and row['type'] == 1 and type(row.get('active_ind')) is int and row['active_ind'] == 1, 'shared_network_address_role_mismatch')


def verified_new(result, rows, setup, note):
    exact(result, ('new_address', 'pubkey'))
    new_address = address(result['new_address'])
    need(new_address != setup['expected_network_address'] and isinstance(result['pubkey'], str) and PUBKEY.fullmatch(result['pubkey']), 'distinct_public_receive_identity_required')
    need(isinstance(rows, list) and len(rows) == 2 and all(isinstance(r, dict) for r in rows), 'exact_post_creation_address_inventory_required')
    shared = [r for r in rows if r.get('addr') == setup['expected_network_address']]
    baseline(shared, setup)
    created = [r for r in rows if r.get('addr') == new_address]
    need(len(created) == 1, 'created_receive_identity_missing_or_ambiguous')
    row = created[0]
    need(type(row.get('type')) is int and row['type'] == 3 and type(row.get('active_ind')) is int and row['active_ind'] == 1 and row.get('pubkey') == result['pubkey'] and row.get('note') == note, 'created_receive_identity_role_or_key_mismatch')
    return {'address': new_address, 'pubkey': result['pubkey'], 'type': 3, 'active_ind': 1, 'note': note}


def public_identity(receipt, expected_peer, stock_plan_sha256):
    exact(receipt, ('schema', 'case_sha256', 'operation', 'state', 'address', 'pubkey', 'type', 'active_ind', 'note', 'peer', 'setup_id', 'stock_plan_sha256', 'source_sha256', 'review_sha256'))
    need(type(receipt['schema']) is int and receipt['schema'] == 1 and receipt['operation'] == 'new' and receipt['state'] == 'unverified_stock_acknowledgement' and receipt['peer'] == expected_peer and receipt['stock_plan_sha256'] == stock_plan_sha256, 'retained_identity_receipt_role_mismatch')
    for name in ('case_sha256', 'setup_id', 'source_sha256', 'review_sha256'):
        need(isinstance(receipt[name], str) and m.HEX.fullmatch(receipt[name]), 'retained_identity_digest_required')
    address(receipt['address'])
    need(isinstance(receipt['pubkey'], str) and PUBKEY.fullmatch(receipt['pubkey']) and type(receipt['type']) is int and receipt['type'] == 3 and type(receipt['active_ind']) is int and receipt['active_ind'] == 1, 'retained_receive_identity_invalid')
    need(receipt['note'] == 'smirk-recv-' + receipt['setup_id'] + '-' + expected_peer, 'retained_receive_identity_note_mismatch')
    return receipt


def native_identity(review):
    """Exact reviewed existing ordinary Session maker facts, not a caller key."""
    action=review['action'];raw=read_bytes(Path(action['native_facts_path']),private=True)
    need(sha(raw)==action['peer_receipt_sha256'], 'native_public_case_receipt_changed')
    facts=decode(raw)
    need(canonical(facts)==raw, 'canonical_native_public_case_required')
    exact(facts,('schema','kind','role','direction','offer','phase','submittedBid','acceptedBid','economicAmounts','walletFingerprint','backendIdentity32','relayUrls','source','clientSourceCommit40','financialAuthority','stockReceiptVerified'))
    need(type(facts['schema'])is int and facts['schema']==1 and facts['kind']=='native-ordinary-stock-case'
         and facts['role'] in ('forward-maker-leader','reverse-maker-follower') and facts['financialAuthority'] is False
         and facts['stockReceiptVerified'] is False and facts['submittedBid'] is None and facts['acceptedBid'] is None,
         'original_native_maker_public_case_required')
    reverse=facts['role']=='reverse-maker-follower'
    need(facts['direction']==('WowForLtc' if reverse else 'LtcForWow'), 'native_maker_direction_mismatch')
    offer=facts['offer'];exact(offer,('schema','kind','digest32','eventId32','offerId28','sender33','route32','validUntil','proposal'))
    need(type(offer['schema'])is int and offer['schema']==1 and offer['kind']=='offer' and offer['sender33']==action['peer_pubkey'], 'native_maker_sender_mismatch')
    for key in ('digest32','eventId32','route32'):
        need(type(offer[key])is str and m.HEX.fullmatch(offer[key]) and offer[key]!='0'*64, 'native_maker_offer_digest_required')
    need(type(offer['offerId28'])is str and m.ID.fullmatch(offer['offerId28']) and offer['offerId28']!='0'*56, 'native_maker_offer_identity_required')
    need(type(offer['validUntil'])is str and re.fullmatch('[1-9][0-9]{0,15}',offer['validUntil']) and int(offer['validUntil'])>=review['setup']['valid_until'], 'native_maker_offer_expiry_changed')
    proposal=offer['proposal'];need(type(proposal)is dict and proposal.get('protocol_version')=='8' and proposal.get('coin_from')==('9' if reverse else '3') and proposal.get('coin_to')==('3' if reverse else '9') and proposal.get('message_nets')=='nostr', 'native_maker_offer_protocol_changed')
    return {'address':action['peer_address'],'pubkey':offer['sender33'],'facts':facts}


def identity_receipts(review, home=None):
    action, setup = review['action'], review['setup']
    own_path = directory_for(review, home) / 'new.receipt.json'
    other_peer = 'peer-b' if setup['peer'] == 'peer-a' else 'peer-a'
    other = {'sources': review['sources'], 'setup': {**setup, 'peer': other_peer}}
    peer_path = directory_for(other, home) / 'new.receipt.json'
    if action['operation']=='add-native-peer':
        raw=read_bytes(own_path,private=True)
        need(sha(raw)==action['own_receipt_sha256'], 'retained_identity_receipt_changed')
        own=public_identity(decode(raw),setup['peer'],review['sources']['stock_plan_sha256'])
        need(own['case_sha256']==stable_binding(review)['case_sha256'] and own['setup_id']==setup['setup_id'], 'own_identity_setup_binding_mismatch')
        peer=native_identity(review)
        need(peer['address']!=own['address'] and peer['pubkey']!=own['pubkey'], 'exact_distinct_peer_identity_required')
        return own,peer
    identities = []
    for path, digest, peer in ((own_path, action['own_receipt_sha256'], setup['peer']), (peer_path, action['peer_receipt_sha256'], other_peer)):
        raw = read_bytes(path, private=True)
        need(sha(raw) == digest, 'retained_identity_receipt_changed')
        identities.append(public_identity(decode(raw), peer, review['sources']['stock_plan_sha256']))
    own, peer = identities
    need(own['case_sha256'] == stable_binding(review)['case_sha256'] and own['setup_id'] == setup['setup_id'], 'own_identity_setup_binding_mismatch')
    need(peer['address'] == action['peer_address'] and peer['pubkey'] == action['peer_pubkey'] and peer['address'] != own['address'] and peer['pubkey'] != own['pubkey'], 'exact_distinct_peer_identity_required')
    return own, peer


def import_inventory(rows, setup, own, peer=None, note=None):
    need(isinstance(rows, list) and len(rows) == (2 if peer is None else 3) and all(isinstance(r, dict) for r in rows), 'exclusive_messaging_inventory_required')
    baseline([r for r in rows if r.get('addr') == setup['expected_network_address']], setup)
    local = [r for r in rows if r.get('addr') == own['address']]
    need(len(local) == 1 and type(local[0].get('type')) is int and local[0]['type'] == 3 and type(local[0].get('active_ind')) is int and local[0]['active_ind'] == 1 and local[0].get('pubkey') == own['pubkey'], 'own_receive_identity_not_active_or_changed')
    if peer is not None:
        remote = [r for r in rows if r.get('addr') == peer['address']]
        need(len(remote) == 1 and type(remote[0].get('type')) is int and remote[0]['type'] == 4 and type(remote[0].get('active_ind')) is int and remote[0]['active_ind'] == 1 and remote[0].get('pubkey') == peer['pubkey'] and remote[0].get('note') == note, 'imported_peer_send_identity_not_active_or_changed')


def check_readiness(review, request, project_networks, relays, identities=None):
    setup = review['setup']
    native=review['schema']==2 and review['action']['operation']=='add-native-peer'
    summary = request('GET', '/json')
    need(isinstance(summary, dict) and summary.get('network') == 'mainnet', 'stock_network_unknown')
    for name in ('num_swapping', 'num_network_offers', 'num_sent_offers', 'num_sent_active_offers', 'num_recv_bids', 'num_sent_bids', 'num_sent_active_bids', 'num_recv_active_bids', 'num_available_bids', 'num_watched_outputs'):
        need(type(summary.get(name)) is int and summary[name] == (1 if native and name=='num_network_offers' else 0), 'funded_or_previous_swap_work_present')
    version = request('GET', '/json/updatestatus')
    need(isinstance(version, dict) and version.get('current_version') == ('0.19.2' if review['schema']==2 else '0.19.0'), 'pinned_stock_version_required')
    networks = request('GET', '/json/networks')
    projected = project_networks(networks, relays)
    need(projected['enabled'] and projected['active'] and not projected['key_pending_restart'] and not projected['restart_required'] and projected['relays_receiving'] > 0 and all(r['connected'] and r['receiving'] for r in projected['relays']), 'isolated_nostr_readiness_unknown')
    need(all(n.get('type') == 'nostr' or n.get('enabled') is False for n in networks), 'other_message_network_enabled')
    for coin, places in (('LTC', 8), ('WOW', 11)):
        raw = request('GET', '/json/wallets/' + coin)
        need(isinstance(raw, dict) and raw.get('expected_seed') is True and raw.get('locked') is False and isinstance(raw.get('deposit_address'), str), 'owned_unlocked_wallet_unknown')
        need(sha(raw['deposit_address'].encode()) == setup[coin.lower() + '_address_sha256'], 'owned_wallet_address_changed')
        blocks = integer(raw.get('blocks'), 1, (1 << 63) - 1)
        balance=m.atoms(raw.get('balance'),places);unconfirmed=m.atoms(raw.get('unconfirmed'),places)
        if native:
            need(0<=balance and 0<=unconfirmed and balance+unconfirmed<=m.amount(review['action']['max_'+coin.lower()+'_balance_atoms']), 'native_import_wallet_balance_exceeds_review')
        else:need(balance==0 and unconfirmed==0, 'messaging_setup_requires_zero_wallets')
        if coin == 'LTC':
            need(raw.get('connection_type') == 'electrum', 'reviewed_ltc_electrum_connection_required')
        else:
            need(integer(raw.get('wallet_blocks'), 1, (1 << 63) - 1) >= blocks, 'wow_wallet_sync_unknown')
    if native:
        facts=native_identity(review)['facts'];offer=facts['offer'];terms=offer['proposal'];reverse=facts['direction']=='WowForLtc'
        rows=request('GET','/json/offers/'+offer['offerId28']+'?with_extra_info=true')
        need(type(rows)is list and len(rows)==1 and type(rows[0])is dict, 'selected_native_offer_inventory_required')
        row=rows[0]
        need(row.get('offer_id')==offer['offerId28'] and row.get('addr_from')==review['action']['peer_address']
             and row.get('addr_to')==m.modern_reference().discovery_address() and row.get('message_nets')=='nostr'
             and m.flag(row.get('is_public')) and not m.flag(row.get('is_own_offer')) and not m.flag(row.get('is_expired')) and not m.flag(row.get('is_revoked'))
             and row.get('swap_type')==5 and row.get('coin_from')==('Wownero' if reverse else 'Litecoin') and row.get('coin_to')==('Litecoin' if reverse else 'Wownero'), 'selected_native_offer_identity_changed')
        for key,places in (('amount_from',11 if reverse else 8),('amount_to',8 if reverse else 11),('min_bid_amount',11 if reverse else 8)):
            need(m.atoms(row.get(key),places)==m.amount(terms[key]), 'selected_native_offer_terms_changed')
        sequence=((m.amount(terms['lock_value'])+511)//512)|(1<<22)
        need(row.get('lock_time_1')==row.get('lock_time_2')==sequence and row.get('feerate_from')==m.amount(terms['fee_from']) and row.get('feerate_to')==m.amount(terms['fee_to'])
             and row.get('expire_at')==int(offer['validUntil']) and row.get('created_at')==int(offer['validUntil'])-m.amount(terms['time_valid']), 'selected_native_offer_terms_changed')
    rows = request('GET', '/json/smsgaddresses')
    if identities is None:
        baseline(rows, setup)
    else:
        import_inventory(rows, setup, identities[0])


def create_identity(review, review_sha256, journal, request, deadline):
    need(not journal.exists('new.intent.json'), 'messaging_creation_never_replayed')
    setup = review['setup']
    baseline(request('GET', '/json/smsgaddresses'), setup)
    note = 'smirk-recv-' + setup['setup_id'] + '-' + setup['peer']
    body = {'addressnote': note}
    deadline.check()
    journal.begin('new', '/json/smsgaddresses/new', body, review_sha256)
    deadline.check()
    result = request('POST', '/json/smsgaddresses/new', body)
    public = verified_new(result, request('GET', '/json/smsgaddresses'), setup, note)
    public.update(peer=setup['peer'], setup_id=setup['setup_id'], stock_plan_sha256=review['sources']['stock_plan_sha256'], source_sha256=review['sources']['self_sha256'], review_sha256=review_sha256)
    journal.finish('new', public)
    return {'receipt': str(journal.path / 'new.receipt.json'), 'receipt_sha256': sha(read_bytes(journal.path / 'new.receipt.json', private=True)), 'private_key_exported': False, 'peer_enrollment_complete': False, 'funding_authority': False}


def add_peer(review, review_sha256, journal, request, deadline, identities):
    own, peer = identities
    need(not journal.exists('peer.intent.json'), 'peer_import_never_replayed')
    import_inventory(request('GET', '/json/smsgaddresses'), review['setup'], own)
    other = 'native' if review['action']['operation']=='add-native-peer' else ('peer-b' if review['setup']['peer']=='peer-a' else 'peer-a')
    note = 'smirk-peer-' + review['setup']['setup_id'] + '-' + other
    body = {'addressnote': note, 'addresspubkey': peer['pubkey']}
    deadline.check()
    journal.begin('peer', '/json/smsgaddresses/add', body, review_sha256)
    deadline.check()
    result = request('POST', '/json/smsgaddresses/add', body)
    exact(result, ('added_address', 'pubkey'))
    need(result['added_address'] == peer['address'] and result['pubkey'] == peer['pubkey'], 'peer_import_acknowledgement_mismatch')
    import_inventory(request('GET', '/json/smsgaddresses'), review['setup'], own, peer, note)
    journal.finish('peer', {'own_receipt_sha256': review['action']['own_receipt_sha256'], 'peer_receipt_sha256': review['action']['peer_receipt_sha256'], 'address': peer['address'], 'pubkey': peer['pubkey'], 'type': 4, 'active_ind': 1, 'note': note, 'source_sha256': review['sources']['self_sha256'], 'review_sha256': review_sha256})
    return {'receipt': str(journal.path / 'peer.receipt.json'), 'receipt_sha256': sha(read_bytes(journal.path / 'peer.receipt.json', private=True)), 'private_key_exported': False, 'peer_enrollment_complete': False, 'funding_authority': False}


def validate_modern_messaging_selection(review, selected):
    sources, setup = review['sources'], review['setup']
    need(type(selected)is dict, 'modern_messaging_source_closed')
    if selected.get('kind')=='modern-stock-local-identity-v1':
        exact(selected,('schema','kind','stockPlanSha256','peer','operations'))
        need(type(selected['schema'])is int and selected['schema']==1
             and selected['stockPlanSha256']==sources['stock_plan_sha256']
             and selected['peer']==setup['peer']=='peer-a' and selected['operations']==['new']
             and review['action']['operation']=='new', 'modern_messaging_selection_changed')
    else:
        exact(selected,('schema','kind','stockPlanSha256','peer','operations','nativeSource','clientSourceCommit40','maxBalances'))
        need(type(selected['schema'])is int and selected['schema']==1 and selected['kind']=='modern-stock-messaging-v1'
             and selected['stockPlanSha256']==sources['stock_plan_sha256'] and selected['peer']==setup['peer']=='peer-a'
             and selected['operations']==['new','add-native-peer'] and review['action']['operation'] in selected['operations'], 'modern_messaging_selection_changed')
        exact(selected['maxBalances'],('LTC','WOW'))
        for asset,cap in (('LTC',10000000),('WOW',100000000000000)):
            need(0<m.amount(selected['maxBalances'][asset])<=cap, 'modern_messaging_campaign_cap')
        exact(selected['nativeSource'],('nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'))
        need(all(type(v)is str and m.HEX.fullmatch(v) and v!='0'*64 for v in selected['nativeSource'].values())
             and type(selected['clientSourceCommit40'])is str and re.fullmatch('[0-9a-f]{40}',selected['clientSourceCommit40']), 'modern_messaging_native_source_required')
        if review['action']['operation']=='add-native-peer':
            facts=native_identity(review)['facts']
            need(facts['source']==selected['nativeSource'] and facts['clientSourceCommit40']==selected['clientSourceCommit40'], 'modern_messaging_native_source_changed')
            for asset in ('LTC','WOW'):
                need(m.amount(review['action']['max_'+asset.lower()+'_balance_atoms'])<=m.amount(selected['maxBalances'][asset]), 'modern_messaging_campaign_cap')
    return selected


def runtime(review, journal=None, identities=None):
    sources, setup = review['sources'], review['setup']
    modern=review['schema']==2
    if modern:
        validate_modern_messaging_selection(review, MODERN_MESSAGING_ADMISSION)
    helper = m.load_module('reviewed_stock_lifecycle', sources['helper_path'])
    observer = m.load_module('reviewed_stock_public_observer', sources['observer_path'])
    check_sources(review)
    m.REVIEWED_REFUSAL_TYPES = (helper.Refusal, observer.Refusal)
    need(observer.HELPER_SHA == sources['helper_sha256'] and (modern or observer.PLAN_SHA == sources['stock_plan_sha256']), 'observer_dependency_binding_mismatch')
    plan = decode(read_bytes(Path(sources['stock_plan_path']), private=True))
    helper.check(plan)
    if modern:
        need(sources['helper_sha256']==m.modern_reference().reference()['configuration']['helperSha256'] and sources['observer_sha256']==MODERN_OBSERVER_SHA, 'modern_messaging_runtime_source_changed')
    owner = observer.ConnectedOwner(helper, plan, setup['peer'], setup['engine_pid'])
    profile = Path(plan['directory']) / setup['peer']
    deadline = m.Deadline(setup['valid_until'])
    state = {'journal': journal, 'post_used': False, 'requests': 0}
    def current():
        deadline.check()
        check_sources(review)
        if identities is not None:
            need(identity_receipts(review) == identities, 'identity_receipts_changed_during_admission')
        if state['journal'] is None:
            need(not os.path.lexists(directory_for(review)), 'messaging_setup_already_attempted_requires_reconciliation')
        else:
            state['journal'].check()
    hidden = m.prepare_operator_auth(owner, helper, profile, sources['stock_plan_sha256'], deadline, current) if modern else None
    def authorization():
        current()
        helper.validate_retained_config(profile, sources['stock_plan_sha256'])
        auth = helper.read_private(profile / 'local-controller-auth.json')
        if hidden is not None:
            need(auth == {'mode':'operator-hidden-password'} and any(value is hidden for value in m._HIDDEN_AUTH), 'stock_auth_marker_invalid')
            return 'Basic ' + base64.b64encode(b':' + bytes(hidden)).decode()
        password = auth.get('http_password')
        need(isinstance(password, str) and 20 <= len(password) <= 128 and password.isascii(), 'generated_controller_auth_invalid')
        return 'Basic ' + base64.b64encode((':' + password).encode()).decode()
    def request(method, path, body=None):
        current()
        state['requests'] += 1
        need(state['requests'] <= 12, 'messaging_request_bound_exceeded')
        if method == 'POST':
            journal = state['journal']
            need(journal is not None and journal.uncertain and not state['post_used'], 'fresh_durable_messaging_intent_required')
            intent = journal.read(('new' if review['action']['operation'] == 'new' else 'peer') + '.intent.json')
            need(intent['path'] == path and intent['body'] == body and intent['body_sha256'] == sha(canonical(body)), 'messaging_intent_request_mismatch')
            state['post_used'] = True  # A connect/response failure never grants a retry.
        return exchange(owner, authorization, deadline, method, path, body)
    if modern:
        actual={'schema':5,'sources':sources,'case':{'case_id':setup['setup_id'],'source_commit':setup['source_commit'],'protocol':8,'peer':setup['peer'],'engine_pid':setup['engine_pid'],'valid_until':setup['valid_until']}}
        original_request=request
        def recheck():
            return m.modern_reference().actual_projection(actual,owner,helper,plan,original_request)
        recheck()
        def request(method,path,body=None):
            if method!='GET':recheck()
            return original_request(method,path,body)
    return owner, deadline, state, request, lambda: check_readiness(review, request, observer.project_networks, plan['relays'], identities)


def run(argv=None):
    class Parser(argparse.ArgumentParser):
        def error(self, message): raise Refusal('invalid_public_arguments')
    parser = Parser(description=__doc__)
    parser.add_argument('--review', required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--execute', action='store_true')
    parser.add_argument('--expect-review')
    args = parser.parse_args(argv)
    raw = read_bytes(absolute(args.review), private=True)
    review = validate(decode(raw))
    need(canonical(review) == raw, 'canonical_review_required')
    if review['schema']==2:
        validate_modern_messaging_selection(review, MODERN_MESSAGING_ADMISSION)
    if args.execute:
        need(args.expect_review == sha(raw), 'exact_messaging_review_required')
        need(sys.platform == 'darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0] == 0, 'macos_with_disabled_core_dumps_required')
        if review['action']['operation'] == 'new':
            need(not os.path.lexists(directory_for(review)), 'messaging_setup_already_attempted_requires_reconciliation')
    check_sources(review)
    if review['action']['operation'] in ('add-peer','add-native-peer'):
        identity_receipts(review)  # Public receipts only, including default check.
    if not args.execute:
        return {'ok': True, 'phase': 'public_check_only', 'review_sha256': sha(raw), 'private_auth_read': False, 'http_requested': False, 'durable_state_changed': False, 'funding_authority': False}
    journal = None
    try:
        identities = None
        if review['action']['operation'] in ('add-peer','add-native-peer'):
            identities = identity_receipts(review)
            journal = MessagingJournal(review)
        _, deadline, state, request, ready = runtime(review, journal, identities)
        ready()
        if journal is None:
            journal = MessagingJournal(review)
            state['journal'] = journal
        if identities is None:
            result = create_identity(review, sha(raw), journal, request, deadline)
        else:
            # Re-read exact public receipts under the lease immediately before import.
            need(identity_receipts(review) == identities, 'identity_receipts_changed_during_admission')
            result = add_peer(review, sha(raw), journal, request, deadline, identities)
        return {'ok': True, 'phase': 'receive_identity_acknowledged' if identities is None else 'peer_public_key_import_acknowledged', 'peer': review['setup']['peer'], **result}
    finally:
        try:
            if journal is not None:
                journal.close()
        finally:
            m.clear_hidden_auth()



if __name__ == '__main__':
    try:
        print(json.dumps(run(), sort_keys=True))
    except BaseException as error:
        if isinstance(error, SystemExit): raise
        print(json.dumps({'ok': False, 'cause': m.cause(error), **({'terminal_cleanup_unknown':True} if vars(error).get('stock_tty_cleanup_unknown') else {}), 'funding_authority': False}))
        raise SystemExit(1)
