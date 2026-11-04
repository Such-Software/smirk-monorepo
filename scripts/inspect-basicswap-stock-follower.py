#!/usr/bin/env python3
"""Inspect one existing stock WOW follower, with no wallet maintenance or spend API.

Default check reads reviewed public metadata only. Explicit observation uses the
already-open account-zero wallet and the selected daemon, with accepted-socket
ownership before credential borrowing. Results grant no financial authority.
"""
import argparse
import ast
from datetime import datetime, timezone
import hashlib
import http.client
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import re
import resource
import signal
import socket
import stat
import subprocess
import sys
import time
from types import SimpleNamespace
from urllib.parse import urlsplit

sys.dont_write_bytecode = True
PIN = '277b46b0278f1cc76199f7e847988647a1b36e38'
E655 = 'e655b17ab7770bd16dd8331223cd6877fa8f7013acc6a0803ff7aad9d9fd94b5'
SUPPORT_CAUSES = []
STOCK_PLAN_SHA = 'c3c61b7ddeb845a9917f3bf5e9939c99de82ce345766905330bd1cb0ebf0190a'
SUPPORT = {
    'lifecycle': '04af22fc9803840711cf3703d8853f104a9de36e7a4daf9433214eabe6c9bf5a',
    'observer': 'cdb1ad6e241fbeaeb42f6eb04821e9cb4c843d32d84dad31977f011e4a7061c0',
    'cached_reader': '75140c381cc8e95d445a136aba2ad6758cd6510593d192c6e907930c2db13e73',
    'http_reader': '6002fc4949ad405569bc65a001edcd1aa3c7aa537e784873abe1f0a9921f2d8e',
}
HEX = re.compile(r'[0-9a-f]{64}\Z')
DECIMAL = re.compile(r'0|[1-9][0-9]{0,19}\Z')
MAX_BYTES, MAX_SECONDS, MAX_REQUESTS = 2 * 1024 * 1024, 30, 11
PROCESS = {'pid', 'ppid', 'uid', 'ruid', 'started_seconds', 'started_micros', 'executable', 'executable_sha256'}
WALLET_CALLS = (('get_address', {'account_index': 0}), ('get_balance', {'account_index': 0}),
                ('get_height', {}), ('get_address', {'account_index': 0}))
DAEMON_CALLS = (('get_info', {}), ('get_fee_estimate', {'grace_blocks': 10}), ('get_info', {}))


class Refusal(Exception):
    pass


def need(value, cause):
    if not value:
        raise Refusal(cause)


def exact(value, keys):
    need(type(value) is dict and set(value) == set(keys), 'closed_metadata_shape_required')


def uint(value, minimum=0, maximum=2**64 - 1):
    need(type(value) is int and minimum <= value <= maximum, 'bounded_unsigned_integer_required')
    return value


def atoms(value):
    need(type(value) is str and DECIMAL.fullmatch(value), 'canonical_atoms_required')
    return uint(int(value))


def digest(value):
    need(type(value) is str and HEX.fullmatch(value), 'public_digest_required')
    return value


def sha(value):
    return hashlib.sha256(value).hexdigest()


def decode(raw):
    def pairs(values):
        result = {}
        for key, value in values:
            need(key not in result, 'duplicate_json_field')
            result[key] = value
        return result
    try:
        return json.loads(raw, object_pairs_hook=pairs, parse_constant=lambda _: (_ for _ in ()).throw(Refusal('nonfinite_json')))
    except (ValueError, UnicodeError, RecursionError):
        raise Refusal('bounded_json_required') from None


def no_links(path):
    path = Path(path)
    need(path.is_absolute() and str(path) == os.path.abspath(path), 'absolute_owned_path_required')
    for item in (*reversed(path.parents), path):
        info = item.lstat()
        need(not stat.S_ISLNK(info.st_mode) and info.st_uid in (0, os.getuid())
             and (not info.st_mode & 0o022 or item == Path('/private/tmp') and info.st_uid == 0
                  and info.st_mode & stat.S_ISVTX), 'unsafe_source_or_metadata_path')


def identity(info):
    return (info.st_dev, info.st_ino, info.st_nlink, info.st_uid, info.st_mode,
            info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def read_bytes(path, private=True, maximum=256 * 1024):
    path = Path(path); no_links(path); before = path.lstat()
    need(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_size <= maximum,
         'bounded_owned_file_required')
    need(not private or before.st_uid == os.getuid() and stat.S_IMODE(before.st_mode) == 0o600,
         'private_metadata_mode_required')
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, 'rb') as stream:
        opened = os.fstat(stream.fileno()); raw = stream.read(maximum + 1); after = os.fstat(stream.fileno())
    need(identity(before) == identity(opened) == identity(after) == identity(path.lstat())
         and len(raw) == before.st_size <= maximum, 'metadata_changed_during_read')
    return raw


def reference(value, maximum=256 * 1024):
    exact(value, ('path', 'sha256')); digest(value['sha256'])
    raw = read_bytes(Path(value['path']), private=False, maximum=maximum)
    need(sha(raw) == value['sha256'], 'reviewed_metadata_digest_changed')
    return raw


def mv3_error_cause(error):
    # Only literal guards and exact registered classes from pinned support cross this boundary.
    if any(type(error)is kind for kind,_ in SUPPORT_CAUSES):return cause(error)
    if type(error)is Refusal:
        code=error.args[0] if len(error.args)==1 else None
        guards={n.value for n in ast.walk(ast.parse(Path(__file__).read_text()))if isinstance(n,ast.Constant)and type(n.value)is str and re.fullmatch('[a-z][a-z0-9_]{1,127}',n.value)}
        if type(code)is str and code in guards:return code
        return 'current_stock_guard_refused'
    return cause(error)


def mv3_export(value, now):
    """Exact readonly exporter DTO. Matching this data never grants native custody."""
    exact(value, ('schema','kind','network','direction','case32','campaign32','allocationDigest32','clientSourceCommit40',
                  'source','descriptor','offer','proposal','discoveryRecipient33','relayUrls','publication','financialAuthority','stockReceiptVerified'))
    need(type(value['schema']) is int and value['schema'] == 1 and value['kind'] == 'native-first-leader-public-case'
         and value['network'] == 'mainnet' and value['direction'] == 'LtcForWow'
         and value['financialAuthority'] is False and value['stockReceiptVerified'] is False, 'current_public_native_case_required')
    for key in ('case32','campaign32','allocationDigest32'): digest(value[key]); need(value[key] != '0' * 64, 'nonzero_case_identity_required')
    need(type(value['clientSourceCommit40']) is str and re.fullmatch('[0-9a-f]{40}', value['clientSourceCommit40']), 'full_client_source_required')
    source = value['source']; exact(source, ('sourceCommit40','nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId'))
    need(type(source['sourceCommit40']) is str and re.fullmatch('[0-9a-f]{40}', source['sourceCommit40'])
         and source['algorithmId'] == 'BasicSwap/LTC-WOW/leader-settlement/v1', 'native_artifact_source_required')
    for key in ('nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'): digest(source[key])
    descriptor = value['descriptor']; exact(descriptor, ('schema','kdfVersion','codec','network','role','direction','walletScope32','approvalID32','approvalCommitment32','backendIdentity32','storeNamespace32'))
    need(type(descriptor['schema']) is int and type(descriptor['kdfVersion']) is int and descriptor['schema'] == descriptor['kdfVersion'] == 1 and descriptor['codec'] == 'owned-offer-v2'
         and descriptor['network'] == 'mainnet' and descriptor['role'] == 'leader' and descriptor['direction'] == 'ltc-for-wow', 'original_leader_descriptor_required')
    for key in ('walletScope32','approvalID32','approvalCommitment32','backendIdentity32','storeNamespace32'): digest(descriptor[key])
    terms = ('protocol_version','coin_from','coin_to','amount_from','amount_to','min_bid_amount','time_valid','lock_type','lock_value','swap_type','fee_from','fee_to','message_nets')
    proposal = value['proposal']; exact(proposal, terms + ('deadline',))
    for key in terms:
        if key != 'message_nets': atoms(proposal[key])
    deadline = atoms(proposal['deadline']); need(now < deadline <= 2**53 - 1, 'current_original_deadline_required')
    need(all(proposal[k] == v for k,v in {'protocol_version':'7','coin_from':'3','coin_to':'9','lock_type':'2','lock_value':'172800','swap_type':'5','message_nets':'nostr'}.items()), 'mainnet_ltc_wow_terms_required')
    need(atoms(proposal['amount_from']) > 100000 and atoms(proposal['amount_to']) > 100000000
         and proposal['min_bid_amount'] == proposal['amount_from'] and 600 <= atoms(proposal['time_valid']) <= 86400
         and 0 < atoms(proposal['fee_from']) <= 2**53-1 and 0 < atoms(proposal['fee_to']) <= 2000000000, 'bounded_full_offer_required')
    offer = value['offer']; exact(offer, ('schema','kind','digest32','eventId32','offerId28','sender33','route32','validUntil','proposal'))
    need(type(offer['schema']) is int and offer['schema'] == 1 and offer['kind'] == 'offer', 'authenticated_offer_projection_required')
    for key in ('digest32','eventId32','route32'): digest(offer[key])
    need(type(offer['offerId28']) is str and re.fullmatch('[0-9a-f]{56}', offer['offerId28']) and offer['offerId28'] != '0'*56, 'actual_smsg_offer_id_required')
    for pub in (offer['sender33'], value['discoveryRecipient33']):
        need(type(pub) is str and re.fullmatch('(02|03)[0-9a-f]{64}', pub), 'compressed_public_smsg_identity_required')
    need(offer['proposal'] == {k:proposal[k] for k in terms} and now < atoms(offer['validUntil']) <= deadline, 'offer_projection_terms_or_deadline_changed')
    relays = value['relayUrls']; need(type(relays) is list and 1 <= len(relays) <= 8 and all(type(x) is str for x in relays) and len(set(relays)) == len(relays), 'bounded_fixed_relays_required')
    for relay in relays:
        need(type(relay) is str and len(relay)<=2048, 'bounded_fixed_relays_required')
        try: endpoint=urlsplit(relay)
        except ValueError: raise Refusal('public_mainnet_nostr_relay_required') from None
        need(endpoint.scheme in ('ws','wss') and endpoint.hostname and endpoint.username is None and endpoint.password is None and not endpoint.query and not endpoint.fragment
             and (endpoint.scheme=='wss' or endpoint.hostname in ('127.0.0.1','::1')), 'public_mainnet_nostr_relay_required')
    publication=value['publication']; exact(publication, ('eventId32','outcome','relayAcknowledgements'))
    need(publication['eventId32'] == offer['eventId32'] and publication['outcome'] in ('submitted','unknown'), 'truthful_offer_submission_required')
    uint(publication['relayAcknowledgements'], 0, len(relays)); return value


def stock_smsg_address(public33):
    """Stock277 mainnet public-key address, never a Nostr route or funding address."""
    need(type(public33) is str and re.fullmatch('(02|03)[0-9a-f]{64}', public33), 'compressed_public_smsg_identity_required')
    payload = bytes([56]) + hashlib.new('ripemd160', hashlib.sha256(bytes.fromhex(public33)).digest()).digest()
    raw = payload + hashlib.sha256(hashlib.sha256(payload).digest()).digest()[:4]
    alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'; number=int.from_bytes(raw, 'big'); result=''
    while number: number, digit = divmod(number, 58); result=alphabet[digit]+result
    return '1'*(len(raw)-len(raw.lstrip(b'\0')))+result


MV3_CAPS = {'LTC':'10000000','WOW':'100000000000000'}
MV3_HISTORICAL = {'LTC':1402000,'WOW':1402000000000}
LEGACY_INVENTORY_SHA = '76aba3141b3fdbb902b121c8b990b8e95ef32bb7c2f3310e91a7ba1af9f84f81'


def mv3_intent(value):
    exact(value, ('intentId','caseId','asset','amount','maxSourceFee','sourceWalletScope','backend','targetIdentity'))
    for key in ('intentId','caseId','sourceWalletScope','backend','targetIdentity'):
        need(type(value[key]) is str and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,159}', value[key]), 'existing_budget_identifier_required')
    need(value['asset'] in MV3_CAPS and atoms(value['amount']) > 0, 'bounded_existing_budget_intent_required'); atoms(value['maxSourceFee'])
    return value


def mv3_budget(review, case):
    """campaign32 is existing reviewDigest, not a new campaignId hash or permit."""
    scope=review['budget_scope']; exact(scope, ('campaign','intents')); campaign=scope['campaign']
    exact(campaign, ('campaignId','reviewDigest','network','caps'))
    need(type(campaign['campaignId']) is str and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,159}', campaign['campaignId'])
         and campaign['network']=='mainnet' and campaign['caps']==MV3_CAPS
         and campaign['reviewDigest']==case['campaign32'], 'existing_campaign_scope_changed')
    checkpoint_path=Path(review['campaign_checkpoint']['path']); need(checkpoint_path.name=='checkpoint.json', 'actual_existing_checkpoint_required')
    reference(review['campaign_checkpoint']);checkpoint_raw=read_bytes(checkpoint_path,private=True);need(sha(checkpoint_raw)==review['campaign_checkpoint']['sha256'], 'current_checkpoint_digest_changed')
    directory=checkpoint_path.parent.lstat();need(stat.S_ISDIR(directory.st_mode) and directory.st_uid==os.getuid() and stat.S_IMODE(directory.st_mode)==0o700, 'actual_private_campaign_directory_required')
    checkpoint=decode(checkpoint_raw); exact(checkpoint, ('version','campaign','reservations'))
    need(type(checkpoint['version']) is int and checkpoint['version']==1 and checkpoint['campaign']==campaign, 'current_campaign_checkpoint_changed')
    snapshot=decode(reference(review['campaign_snapshot'])); need(type(snapshot) is dict and type(snapshot.get('snapshot')) is dict, 'existing_campaign_export_required')
    snapshot=snapshot['snapshot']; exact(snapshot, ('version','campaign','reservations','cumulativeReserved','sendPermission','chainConfirmation'))
    need(all(snapshot[k]==checkpoint[k] for k in checkpoint) and snapshot['sendPermission'] is False and snapshot['chainConfirmation']=='unknown', 'snapshot_checkpoint_readback_changed')
    rows=checkpoint['reservations']; need(type(rows) is list and 4<=len(rows)<=64, 'complete_bounded_campaign_rows_required')
    totals=dict.fromkeys(MV3_CAPS,0); historical=dict.fromkeys(MV3_CAPS,0); own={}; seen=set()
    for row in rows:
        exact(row, ('intent','reportedTransactionId')); intent=mv3_intent(row['intent']); asset=intent['asset']; key=intent['intentId']
        need(key not in seen, 'duplicate_budget_intent');seen.add(key)
        if row['reportedTransactionId'] is not None:digest(row['reportedTransactionId'])
        amount=atoms(intent['amount'])+atoms(intent['maxSourceFee']); need(amount<2**64, 'budget_sum_overflow'); totals[asset]+=amount
        if intent['caseId']==case['case32']:
            need(asset not in own and row['reportedTransactionId'] is None, 'current_initial_case_already_reported_or_duplicate');own[asset]=row
        else:historical[asset]+=amount
    need(set(own)==set(MV3_CAPS) and all(totals[a]<=int(MV3_CAPS[a]) and historical[a]>=MV3_HISTORICAL[a] for a in MV3_CAPS), 'campaign_caps_or_historical_holds_changed')
    need(snapshot['cumulativeReserved']=={a:str(totals[a]) for a in MV3_CAPS}, 'campaign_totals_changed')
    wanted=scope['intents']; need(type(wanted) is list and len(wanted)==2 and {mv3_intent(v)['asset'] for v in wanted}==set(MV3_CAPS)
         and all(own[v['asset']]['intent']==v for v in wanted), 'independent_requested_intents_changed')
    need(own['LTC']['intent']['amount']==case['proposal']['amount_from'] and own['WOW']['intent']['amount']==case['proposal']['amount_to'], 'case_principal_reservations_changed')
    # The WOW reserve result is written after LTC, so its totals include both current assets.
    need(review['allocation']['sha256']==case['allocationDigest32'], 'actual_allocation_bytes_changed')
    allocation=decode(reference(review['allocation'])); exact(allocation, ('status','reservationPersisted','reconciliationRequired','sendPermission','budgetEvidenceOnly','chainConfirmation','reservation','cumulativeReserved'))
    need(allocation['status']=='reserved' and allocation['reservationPersisted'] is True and allocation['reconciliationRequired'] is False
         and allocation['sendPermission'] is False and allocation['budgetEvidenceOnly'] is True and allocation['chainConfirmation']=='unknown'
         and allocation['reservation']==own['WOW'] and allocation['cumulativeReserved']==snapshot['cumulativeReserved'], 'existing_wow_reserve_readback_changed')
    return {'own':own,'totals':totals,'historical':historical,'live_lease_verified':False,'financial_authority':False}


def mv3_inputs(review, own_sha, now, operation):
    exact(review, ('schema','operation','source_sha256','reviewed_at','valid_until','case_export','allocation','campaign_checkpoint','campaign_snapshot','budget_scope','stock','sources','history','stock_history'))
    need(type(review['schema']) is int and review['schema']==2 and review['operation']==operation and review['source_sha256']==own_sha, 'fixed_current_stock_review_required')
    uint(review['reviewed_at'],1,now);uint(review['valid_until'],now+1,review['reviewed_at']+86400)
    case=mv3_export(decode(reference(review['case_export'])),now);need(review['valid_until']<=min(atoms(case['proposal']['deadline']),atoms(case['offer']['validUntil'])), 'stock_review_exceeds_original_offer')
    budget=mv3_budget(review,case)
    # This is only the existing stock-side observation view, no native engine or custody record is fabricated.
    inspection={'schema':1,'operation':'inspect_passive_stock_follower','source_sha256':own_sha,'reviewed_at':review['reviewed_at'],'valid_until':review['valid_until'],
                'native_case':{'case_id':case['case32'],'source_commit':case['clientSourceCommit40'],'wasm_sha256':case['source']['productWasmDigest32'],
                  'backend_identity32':case['descriptor']['backendIdentity32'],'direction':'LtcForWow','ltc_atoms':case['proposal']['amount_from'],'wow_atoms':case['proposal']['amount_to'],
                  'max_wow_source_fee_atoms':budget['own']['WOW']['intent']['maxSourceFee']},
                'stock':review['stock'],'sources':review['sources'],'history':review['history'],'campaign_snapshot':review['campaign_snapshot']}
    validate(inspection,own_sha,now);inputs=metadata(inspection)
    history=review['stock_history'];exact(history, ('source','review','intent','completion'))
    need(history['source']['sha256']==LEGACY_INVENTORY_SHA, 'original_inventory_history_source_required')
    extra=[review[k] for k in ('case_export','allocation','campaign_checkpoint')]+list(history.values())
    for ref in extra:reference(ref)
    inputs['additional_refs']=extra
    return {'review':review,'case':case,'budget':budget,'inspection':inspection,'inputs':inputs}


def validate(review, own_sha, now):
    exact(review, ('schema', 'operation', 'source_sha256', 'reviewed_at', 'valid_until', 'native_case',
                   'stock', 'sources', 'history', 'campaign_snapshot'))
    need(review['schema'] == 1 and type(review['schema']) is int
         and review['operation'] == 'inspect_passive_stock_follower', 'fixed_inspection_review_required')
    need(review['source_sha256'] == own_sha, 'reviewed_inspector_source_changed')
    uint(review['reviewed_at'], 1, now); uint(review['valid_until'], now + 1, review['reviewed_at'] + 86400)
    case = review['native_case']
    exact(case, ('case_id', 'source_commit', 'wasm_sha256', 'backend_identity32', 'direction',
                 'ltc_atoms', 'wow_atoms', 'max_wow_source_fee_atoms'))
    for key in ('case_id', 'wasm_sha256', 'backend_identity32'): digest(case[key])
    need(re.fullmatch('[0-9a-f]{40}', case['source_commit']) and case['direction'] == 'LtcForWow', 'native_leader_source_binding_required')
    need(atoms(case['ltc_atoms']) > 100000 and atoms(case['wow_atoms']) > 100000000, 'stock_strict_amount_minimum_required')
    need(0 < atoms(case['max_wow_source_fee_atoms']) <= atoms(case['wow_atoms'])
         and atoms(case['wow_atoms']) + atoms(case['max_wow_source_fee_atoms']) < 2**64, 'bounded_case_fee_allowance_required')
    stock = review['stock']
    exact(stock, ('peer', 'reference', 'plan', 'profile', 'profile_node', 'configuration_complete',
                  'main_address_sha256', 'deposit_address_sha256', 'engine', 'supervisor', 'wallet', 'wallet_port'))
    need(stock['peer'] == 'peer-b' and stock['plan'].get('sha256') == STOCK_PLAN_SHA, 'original_stock_follower_required')
    for key in ('main_address_sha256', 'deposit_address_sha256'): digest(stock[key])
    exact(stock['profile_node'], ('device', 'inode'))
    for value in stock['profile_node'].values(): atoms(value)
    uint(stock['wallet_port'], 1024, 65535)
    for key in ('engine', 'supervisor', 'wallet'):
        item = stock[key]; exact(item, PROCESS)
        uint(item['pid'], 2, 2**31 - 1); uint(item['ppid'], 1, 2**31 - 1)
        uint(item['uid']); uint(item['ruid']); uint(item['started_seconds'], 1); uint(item['started_micros'], 0, 999999)
        need(item['uid'] == item['ruid'] == os.getuid(), 'current_process_owner_required')
        digest(item['executable_sha256']); need(Path(item['executable']).is_absolute(), 'absolute_process_image_required')
    need(stock['wallet']['ppid'] == stock['engine']['ppid'] == stock['supervisor']['pid'], 'same_original_supervisor_required')
    need(len({stock[key]['pid'] for key in ('engine', 'supervisor', 'wallet')}) == 3, 'distinct_original_processes_required')
    exact(review['sources'], SUPPORT)
    for name, expected in SUPPORT.items():
        exact(review['sources'][name], ('path', 'sha256'))
        need(review['sources'][name]['sha256'] == expected, 'fixed_support_source_required')
    exact(review['history'], ('e655_completion',))
    return review


def metadata(review):
    """No profile credential, process probe, dylib load, wallet or network call."""
    sources = {}
    for name, ref in review['sources'].items():
        raw = reference(ref); sources[name] = (raw, Path(ref['path']))
    plan = decode(reference(review['stock']['plan']))
    need(plan.get('network') == 'mainnet' and plan.get('reference') == review['stock']['reference'], 'original_mainnet_plan_required')
    need(str(Path(plan['directory']) / 'peer-b') == review['stock']['profile'], 'original_profile_path_required')
    daemon = plan['wow_daemon']; exact(daemon, ('host', 'port'))
    try: ipaddress.ip_address(daemon['host'])
    except ValueError: raise Refusal('literal_selected_daemon_required') from None
    uint(daemon['port'], 1, 65535)
    stock = review['stock']; receipt = decode(reference(stock['configuration_complete']))
    need(stock['configuration_complete']['path'] == str(Path(stock['profile']) / 'configuration-complete.json')
         and receipt.get('source') == PIN and receipt.get('plan_sha256') == stock['plan']['sha256']
         and receipt.get('profile_node') == [int(stock['profile_node']['device']), int(stock['profile_node']['inode'])],
         'original_configuration_receipt_required')
    config_sha = digest(receipt.get('config_sha256', {}).get('wownero/wownero-wallet-rpc.conf'))
    old = decode(reference(review['history']['e655_completion']))
    need(old.get('case_id') == E655 and old.get('case_id') != review['native_case']['case_id'] and old.get('reference_case_conditions_met') is True
         and old.get('original_capital_reservations_retained') is True, 'distinct_case_and_retained_history_required')
    reference(review['campaign_snapshot'])  # Exact retained accounting, never a credit or spending permit.
    git_env = {'PATH': '/usr/bin:/bin', 'GIT_OPTIONAL_LOCKS': '0', 'GIT_CONFIG_NOSYSTEM': '1',
               'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_TERMINAL_PROMPT': '0'}
    try:
        head = subprocess.check_output(['git', '-C', stock['reference'], 'rev-parse', 'HEAD'], env=git_env, stderr=subprocess.DEVNULL, timeout=3)
        dirty = subprocess.check_output(['git', '-C', stock['reference'], 'status', '--porcelain'], env=git_env, stderr=subprocess.DEVNULL, timeout=3)
    except subprocess.TimeoutExpired: raise Refusal('stock_source_check_timeout') from None
    except subprocess.CalledProcessError: raise Refusal('stock_source_check_failed') from None
    need(head.decode().strip() == PIN and not dirty, 'clean_pinned_stock_source_required')
    return {'plan': plan, 'sources': sources, 'config_sha256': config_sha, 'receipt': receipt}


def support_modules(inputs):
    result = {}
    for name, (raw, path) in inputs['sources'].items():
        module = importlib.util.module_from_spec(importlib.util.spec_from_file_location('passive_follower_' + name, path))
        exec(compile(raw, str(path), 'exec'), module.__dict__); result[name] = module
        allowed = {node.value for node in ast.walk(ast.parse(raw)) if isinstance(node, ast.Constant)
                   and type(node.value) is str and re.fullmatch('[a-z][a-z0-9_]{1,95}', node.value)}
        SUPPORT_CAUSES.append((module.Refusal, allowed))
    return result


class Budget:
    def __init__(self, valid_until):
        self.started, self.wall, self.valid_until = time.monotonic(), time.time(), valid_until
        self.deadline = self.started + MAX_SECONDS
        self.total, self.requests = 0, 0
    def check(self):
        elapsed = time.monotonic() - self.started
        need(elapsed >= 0 and time.monotonic() < self.deadline and time.time() < self.valid_until
             and time.time() >= self.wall, 'passive_observation_expired')
        need(self.total <= MAX_BYTES and self.requests <= MAX_REQUESTS, 'passive_observation_resource_bound')


def bounded_response(old, budget):
    """Keep the existing header/body framing checks and a tighter aggregate cap."""
    class Stream:
        def __init__(self, stream): self.stream = stream
        def take(self, method, bound):
            remaining = MAX_BYTES - budget.total + 1
            need(remaining > 0, 'passive_response_wire_bound')
            limit = remaining if bound is None or bound < 0 else min(bound, remaining)
            value = method(limit); budget.total += len(value)
            need(budget.total <= MAX_BYTES, 'passive_response_wire_bound')
            return value
        def read(self, bound=-1): return self.take(self.stream.read, bound)
        def readline(self, bound=-1): return self.take(self.stream.readline, bound)
        def __getattr__(self, name): return getattr(self.stream, name)
    class Response(old.BoundedResponse):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs); self.fp = Stream(self.fp)
    return Response


class CachedRpc:
    """Existing bounded digest transport with a new closed passive call sequence."""
    def __init__(self, old, cached, owner, credential, rpc_class, budget, guard):
        self.old, self.cached, self.owner, self.credential = old, cached, owner, credential
        self.rpc_class, self.budget, self.guard, self.calls = rpc_class, budget, guard, 0
    def call(self, method, params):
        need(self.calls < len(WALLET_CALLS) and (method, params) == WALLET_CALLS[self.calls], 'passive_wallet_sequence_required')
        self.calls += 1
        old, owner, budget, guard = self.old, self.owner, self.budget, self.guard
        response = bounded_response(old, budget)
        class Connection(old.GuardedConnection):
            response_class = response
            def __init__(self):
                http.client.HTTPConnection.__init__(self, '127.0.0.1', owner.port, timeout=3)
                self.owner, self.deadline, self.connected_socket, self.requests = owner, budget.deadline, None, 0
                self.auto_open = 0
            def check(self):
                guard(); super().check()
        class Transport(old.FixedTransport):
            def make_connection(self, host):
                need(host == '127.0.0.1:' + str(owner.port), 'fixed_wallet_endpoint_required')
                self.connection.check(); return self.connection
        connection = Connection()
        try:
            guard(); connection.connect(); connection.check()
            user, secret = self.credential(connection.check)
            connection.check()
            client = self.rpc_class('http://127.0.0.1:' + str(owner.port) + '/json_rpc', transport=Transport(connection))
            body = {'jsonrpc': '2.0', 'id': client.request_id(), 'method': method, 'params': params}
            raw = client.json_request(body, username=user, password=secret, timeout=3)
            del user, secret
            guard(); result = old.rpc_result(decode(raw), body['id'])
        finally:
            budget.requests += connection.requests; connection.close()
        budget.check(); return result


class DaemonRpc:
    def __init__(self, old, cached, endpoint, budget, guard):
        self.old, self.cached, self.endpoint, self.budget, self.guard, self.calls = old, cached, endpoint, budget, guard, 0
    def call(self, method, params):
        need(self.calls < len(DAEMON_CALLS) and (method, params) == DAEMON_CALLS[self.calls], 'passive_daemon_sequence_required')
        self.calls += 1; budget, guard = self.budget, self.guard
        class Connection(http.client.HTTPConnection):
            response_class = bounded_response(self.old, budget)
            def send(self, data):
                guard(); need(self.sock is not None and len(data) <= 8192, 'daemon_reconnect_or_request_refused')
                self.sock.settimeout(min(3, max(.001, budget.deadline - time.monotonic())))
                return super().send(data)
        connection = Connection(self.endpoint['host'], self.endpoint['port'], timeout=3); connection.auto_open = 0
        try:
            guard(); connection.connect(); guard()
            budget.requests += 1; budget.check()
            # Stock rpc2 uses the daemon's fixed non-JSON-RPC get_info route.
            path = '/get_info' if method == 'get_info' else '/json_rpc'
            body = {} if method == 'get_info' else {'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params}
            connection.request('POST', path, json.dumps(body),
                               {'Content-Type': 'application/json', 'Accept': 'application/json', 'Connection': 'close'})
            response = connection.getresponse(); need(response.status == 200, 'selected_daemon_http_status_refused')
            raw = response.read(); guard()
            return decode(raw) if method == 'get_info' else self.old.rpc_result(decode(raw), 1)
        finally: connection.close()


def addresses(value, stock):
    need(type(value) is dict and type(value.get('address')) is str, 'cached_primary_address_unknown')
    main = value['address']; need(main.isascii() and 1 <= len(main) <= 256 and sha(main.encode()) == stock['main_address_sha256'], 'original_main_address_changed')
    rows = value.get('addresses'); need(type(rows) is list and 1 <= len(rows) <= 128, 'bounded_cached_addresses_required')
    seen = set()
    for row in rows:
        need(type(row) is dict and type(row.get('address')) is str and row['address'].isascii() and 1 <= len(row['address']) <= 256, 'cached_address_shape_unknown')
        uint(row.get('address_index'), 0, 2**32 - 1); seen.add(sha(row['address'].encode()))
    need(stock['deposit_address_sha256'] in seen, 'original_deposit_address_unknown')


def daemon_tip(value):
    need(type(value) is dict and value.get('status') == 'OK' and value.get('nettype') == 'mainnet'
         and value.get('untrusted') is False, 'selected_daemon_mainnet_unknown')
    return uint(value.get('height'), 1), digest(value.get('top_block_hash'))


def collect(wallet, daemon, review, budget):
    initial = daemon_tip(daemon.call('get_info', {}))
    addresses(wallet.call('get_address', {'account_index': 0}), review['stock'])
    balance = wallet.call('get_balance', {'account_index': 0})
    need(type(balance) is dict and balance.get('multisig_import_needed', False) is False, 'cached_balance_unknown')
    total, unlocked = uint(balance.get('balance')), uint(balance.get('unlocked_balance'))
    need(unlocked <= total, 'cached_balance_inconsistent')
    height = uint(wallet.call('get_height', {}).get('height'), 1)
    fee = daemon.call('get_fee_estimate', {'grace_blocks': 10})
    need(type(fee) is dict and fee.get('status') == 'OK', 'selected_daemon_fee_unknown')
    mask = uint(fee.get('quantization_mask'), 1)
    bands = fee.get('fees')
    if bands is not None:
        need(type(bands) is list and 1 <= len(bands) <= 16, 'bounded_fee_bands_required')
        bands = [uint(value, 1) for value in bands]; rate = bands[0]
    else:
        rate = uint(fee.get('fee'), 1); bands = [rate]
    addresses(wallet.call('get_address', {'account_index': 0}), review['stock'])
    final = daemon_tip(daemon.call('get_info', {}))
    need(final[0] >= initial[0] and final[0] - initial[0] <= 2
         and (final[0] != initial[0] or final[1] == initial[1]), 'selected_daemon_tip_changed')
    need(0 <= final[0] - height <= 2, 'cached_wallet_height_not_current')
    budget.check()
    return {'balance_atoms': str(total), 'unlocked_atoms': str(unlocked), 'wallet_height_count': height,
            'daemon_height_count': final[0], 'daemon_tip_sha256': final[1], 'fee_per_byte_atoms': str(rate),
            'fee_quantization_mask': str(mask), 'fee_rate_bands_atoms_per_byte': list(map(str, bands)), 'requested_principal_and_fee_atoms': str(atoms(review['native_case']['wow_atoms']) + atoms(review['native_case']['max_wow_source_fee_atoms'])),
            'cached_unlocked_covers_requested_atoms': unlocked >= atoms(review['native_case']['wow_atoms']) + atoms(review['native_case']['max_wow_source_fee_atoms']),
            'complete_wallet_inventory': False, 'engine_reservations_checked': False, 'affordability_verified': False}


def observe_inner(review, inputs, budget):
    need(sys.platform == 'darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0] == 0, 'macos_disabled_core_dumps_required')
    modules = support_modules(inputs); helper, observer, cached, old = (modules[k] for k in ('lifecycle', 'observer', 'cached_reader', 'http_reader'))
    helper.check(inputs['plan'])
    stock = review['stock']
    need(str(old.STOCK) == stock['reference'] and helper.PIN == old.STOCK_PIN == PIN
         and observer.HELPER_SHA == SUPPORT['lifecycle'] and observer.PLAN_SHA == stock['plan']['sha256'],
         'fixed_original_support_binding_changed')
    need(stock['wallet']['executable'] == inputs['plan']['executables']['wow_wallet_rpc']['path']
         and stock['wallet']['executable_sha256'] == inputs['plan']['executables']['wow_wallet_rpc']['sha256'],
         'original_wallet_image_binding_changed')
    profile = Path(stock['profile']); original_nodes = {}
    for value in list(review['sources'].values()) + [stock['plan'], stock['configuration_complete'], review['history']['e655_completion'], review['campaign_snapshot']] + inputs.get('additional_refs', []):
        path = Path(value['path']); original_nodes[path] = identity(path.lstat())
    def guard():
        budget.check()
        for ref in inputs.get('additional_refs', []): reference(ref)
        for path, node in original_nodes.items(): need(identity(path.lstat()) == node, 'inspection_inputs_changed')
        no_links(profile); node = profile.lstat()
        need(stat.S_ISDIR(node.st_mode) and stat.S_IMODE(node.st_mode) == 0o700 and node.st_uid == os.getuid()
             and stock['profile_node'] == {'device': str(node.st_dev), 'inode': str(node.st_ino)}, 'original_profile_identity_changed')
    guard()
    controller = observer.ConnectedOwner(helper, inputs['plan'], 'peer-b', stock['engine']['pid'])
    need(controller.engine == stock['engine'] and controller.supervisor == stock['supervisor'], 'original_controller_lifetime_changed')
    guard_receipt_path = Path(observer.__file__).parent / 'connected-owner-guard/build-qualification.json'
    guard_raw = read_bytes(guard_receipt_path, private=False)
    need(sha(guard_raw) == observer.GUARD_RECEIPT_SHA, 'reviewed_owner_guard_changed')
    native_guard = decode(guard_raw)
    scope = {'profile': profile, 'peer': {'profile_node': stock['profile_node'], 'engine': stock['engine'], 'supervisor': stock['supervisor']},
             'wallet': stock['wallet'], 'port': stock['wallet_port'], 'guard': native_guard, 'config_sha256': inputs['config_sha256']}
    facade = SimpleNamespace(no_links=no_links, decode=decode, read_bytes=read_bytes, sha=sha)
    def boundary(): guard(); controller.check()
    owner = cached.WalletOwner(facade, old, scope, boundary)
    credential = cached.credential_loader(facade, old, owner, {'wallet': scope, 'daemon': inputs['plan']['wow_daemon']}, boundary)
    rpc_class = cached.load_rpc_class(facade, old)
    wallet = CachedRpc(old, cached, owner, credential, rpc_class, budget, boundary)
    daemon = DaemonRpc(old, cached, inputs['plan']['wow_daemon'], budget, boundary)
    result = collect(wallet, daemon, review, budget); boundary(); owner.check(); budget.check()
    return {'ok': True, 'mode': 'observe', 'case_id': review['native_case']['case_id'], 'source_pin': PIN,
            'review_sha256': inputs['review_sha256'], 'source_sha256': review['source_sha256'],
            'native_case': dict(review['native_case']), 'profile_node': dict(stock['profile_node']),
            'owner': {key: dict(stock[key]) for key in ('engine', 'supervisor', 'wallet')},
            'address_sha256s': {key: stock[key] for key in ('main_address_sha256', 'deposit_address_sha256')},
            'retained_history_sha256': review['history']['e655_completion']['sha256'],
            'campaign_snapshot_sha256': review['campaign_snapshot']['sha256'],
            'observed_at': datetime.now(timezone.utc).isoformat(), 'wallet': result,
            'logical_wallet_calls': wallet.calls, 'logical_daemon_calls': daemon.calls, 'http_requests': budget.requests,
            'response_wire_bytes': budget.total, 'elapsed_ms': int((time.monotonic() - budget.started) * 1000),
            'accepted_socket_before_auth': True, 'wallet_maintenance_requested': False, 'financial_authority': False,
            'campaign_reservations_changed': False, 'cached_assertions_only': True}


def observe(review, inputs):
    need(sys.platform == 'darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0] == 0, 'macos_disabled_core_dumps_required')
    budget = Budget(review['valid_until'])
    previous_timer = signal.getitimer(signal.ITIMER_REAL)
    need(previous_timer == (0.0, 0.0), 'isolated_observation_timer_required')
    prior = signal.signal(signal.SIGALRM, lambda *_: (_ for _ in ()).throw(Refusal('passive_observation_deadline')))
    signal.setitimer(signal.ITIMER_REAL, MAX_SECONDS)
    try: return observe_inner(review, inputs, budget)
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0); signal.signal(signal.SIGALRM, prior)
        if previous_timer[0] > 0:
            remaining = max(.001, previous_timer[0] - (time.monotonic() - budget.started))
            signal.setitimer(signal.ITIMER_REAL, remaining, previous_timer[1])


def cause(error):
    if type(error) is Refusal and error.args and type(error.args[0]) is str:
        return error.args[0]
    # Closed constants are captured only from the exact pinned support bytes.
    for kind, allowed in SUPPORT_CAUSES:
        if type(error) is kind and error.args and type(error.args[0]) is str and error.args[0] in allowed:
            return error.args[0]
    if isinstance(error, TimeoutError): return 'passive_read_timeout_unknown'
    if isinstance(error, ConnectionRefusedError): return 'passive_connection_refused'
    if isinstance(error, FileNotFoundError): return 'required_metadata_missing'
    if isinstance(error, PermissionError): return 'required_metadata_permission_refused'
    if isinstance(error, OSError): return 'passive_io_unknown'
    if isinstance(error, http.client.HTTPException): return 'passive_http_unknown'
    return 'passive_result_unknown'


def run(argv=None):
    class Parser(argparse.ArgumentParser):
        def error(self, _): raise Refusal('invalid_public_arguments')
    parser = Parser(description=__doc__); parser.add_argument('--review', required=True, type=Path)
    mode = parser.add_mutually_exclusive_group(); mode.add_argument('--check', action='store_true'); mode.add_argument('--observe', action='store_true')
    parser.add_argument('--expect-review'); args = parser.parse_args(argv)
    raw = read_bytes(args.review); decoded=decode(raw); current=None
    if type(decoded)is dict and decoded.get('schema')==2:
        current=mv3_inputs(decoded,sha(read_bytes(Path(__file__), private=False)),int(time.time()),'inspect_mv3_stock_follower');review=current['inspection']
    else:review=validate(decoded,sha(read_bytes(Path(__file__), private=False)),int(time.time()))
    if args.observe: need(args.expect_review == sha(raw), 'exact_fresh_review_required')
    inputs = current['inputs'] if current else metadata(review); inputs['review_sha256'] = sha(raw)
    if not args.observe:
        return {'ok': True, 'mode': 'check', 'review_sha256': sha(raw), 'source_pin': PIN,
                'auth_read': False, 'process_checked': False, 'network_requested': False, 'wallet_maintenance_requested': False,
                'financial_authority': False, 'campaign_reservations_changed': False}
    return observe(review, inputs)


if __name__ == '__main__':
    try: print(json.dumps(run(), sort_keys=True))
    except BaseException as error:
        if isinstance(error, SystemExit): raise
        print(json.dumps({'ok': False, 'mode': 'refused', 'cause': cause(error), 'observation': 'unknown',
                          'financial_authority': False, 'wallet_maintenance_requested': False}, sort_keys=True))
        raise SystemExit(1)
