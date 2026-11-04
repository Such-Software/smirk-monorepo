#!/usr/bin/env python3
"""Default-closed, one-operation stock-wallet return adapter for an owned host.

Signed wire and input/amount associations remain privacy-sensitive. They stay
in private AppData 0700/0600 profile storage, never Build/Git/log/stdout. This
is owner-only plaintext storage, with no encrypted-at-rest claim.
No seed, private transaction key/metadata, signer export or key provider. The
actual global campaign reserves reviewed maximum principal plus maximum fee
before preparation. Terminal evidence digests bind operator-reviewed evidence;
this helper does not independently verify the settlement graph or chain finality.
No credit, caller retry, rebuilt candidate or lease takeover.
Even a reported submission leaves the profile frozen for separate independent
recipient/chain observation and stock-wallet refresh/store reconciliation.
"""
import argparse
import copy
import contextlib
import hashlib
import http.client
import ipaddress
import errno
import importlib.util
import itertools
import json
import math
import os
from pathlib import Path
import re
import resource
import select
import signal
import sqlite3
import stat
import subprocess
import sys
import threading
import time
from urllib.parse import quote
sys.dont_write_bytecode=True
PIN='277b46b0278f1cc76199f7e847988647a1b36e38'
PEER_HELPER='04af22fc9803840711cf3703d8853f104a9de36e7a4daf9433214eabe6c9bf5a'
BRIDGE='e7e18f1126fe33e80cfd7150f107d81c1fddd6d100421365d8a2d672eed0719b'
MAX_WIRE=2*1024*1024
U64=2**64-1
HEX=re.compile('[0-9a-f]{64}\\Z')
ID=re.compile('[A-Za-z0-9][A-Za-z0-9._:-]{0,95}\\Z')
TERMINAL={8,17,18,36,38} # Pinned completed/refunded/swiped terminal states, not proof.
class Refusal(Exception):pass
def need(value,cause):
    if not value:raise Refusal(cause)
def sha(data):return hashlib.sha256(data).hexdigest()
def enc(v):return json.dumps(v,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()
def pairs(items):
    v={}
    for k,x in items:need(k not in v,'duplicate_json_field');v[k]=x
    return v
def dec(data):return json.loads(data,object_pairs_hook=pairs)
def exact(v,keys):need(type(v) is dict and set(v)==set(keys),'unexpected_record_fields')
def atoms(v,positive=False):
    need(type(v) is str and re.fullmatch('0|[1-9][0-9]{0,19}',v),'canonical_atomic_string_required');n=int(v);need((n>0 if positive else n>=0) and n<=U64,'atomic_amount_out_of_bounds');return n
def integer(v,positive=False):need(type(v) is int and (v>0 if positive else v>=0) and v<=U64,'integer_amount_out_of_bounds');return v
def digest(v):need(type(v) is str and HEX.fullmatch(v),'invalid_public_digest');return v
def identifier(v):need(type(v) is str and ID.fullmatch(v),'invalid_public_identity');return v
def address(v):need(type(v) is str and re.fullmatch('[A-Za-z0-9]{14,160}',v),'invalid_public_address_shape');return v
def path(v):
    need(type(v) is str and len(v.encode())<=2048,'invalid_path');p=Path(v);need(p.is_absolute() and str(p)==os.path.abspath(p),'canonical_absolute_path_required');return p
def safe(p):
    for x in [*reversed(p.parents),p]:
        s=x.lstat();need(not stat.S_ISLNK(s.st_mode) and s.st_uid in (0,os.getuid()),'unsafe_path_ancestor');need(not s.st_mode&0o022 or s.st_uid==0 and s.st_mode&stat.S_ISVTX,'writable_path_ancestor')
def read(p,maximum=65536,private=True):
    safe(p);s=p.lstat();need(stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_size<=maximum,'unsafe_regular_file')
    if private:need(s.st_uid==os.getuid() and stat.S_IMODE(s.st_mode)==0o600,'private_owner_mode_required')
    fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        before=os.fstat(fd);need((before.st_dev,before.st_ino)==(s.st_dev,s.st_ino),'file_identity_changed')
        with os.fdopen(fd,'rb',closefd=False) as f:data=f.read(maximum+1)
        after=os.fstat(fd);need(len(data)==s.st_size and (before.st_size,before.st_mtime_ns,before.st_ctime_ns)==(after.st_size,after.st_mtime_ns,after.st_ctime_ns),'file_changed');return data
    finally:os.close(fd)
def syncdir(p):
    fd=os.open(p,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)
def write(p,data):
    # Hold the exact private directory while creating and syncing its new leaf.
    safe(p.parent);initial=p.parent.lstat()
    need(stat.S_ISDIR(initial.st_mode) and initial.st_uid==os.getuid() and stat.S_IMODE(initial.st_mode)==0o700,'private_write_parent_required')
    directory=os.open(p.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        held=os.fstat(directory);need((held.st_dev,held.st_ino)==(initial.st_dev,initial.st_ino),'write_parent_identity_changed')
        fd=os.open(p.name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=directory)
        with os.fdopen(fd,'wb') as stream:stream.write(data);stream.flush();os.fsync(stream.fileno())
        os.fsync(directory);current=p.parent.lstat()
        need((current.st_dev,current.st_ino)==(held.st_dev,held.st_ino),'write_parent_identity_changed')
    finally:os.close(directory)

def jsonfile(p):
    raw=read(p);v=dec(raw);need(enc(v)==raw,'canonical_review_json_required');return v,sha(raw)
def load_peer_helper(p):
    need(sha(read(p,1024*1024,False))==PEER_HELPER,'peer_helper_source_changed')
    spec=importlib.util.spec_from_file_location('peer_owner',p);h=importlib.util.module_from_spec(spec);spec.loader.exec_module(h);return h

def validate_plan(p,fresh=True):
    exact(p,['schema','network','caseId','operationId','peer','peerPlan','peerHelper','profileNode','asset','recipient','expectedSourceAddress','maxPrincipalAtomic','maxSourceFeeAtomic','feeRateAtomicPerKb','campaignDirectory','campaign','sourceWalletScope','backendSha256','bridge','node','reviewedAt','validUntil','caseBidIds','terminalEvidenceSha256','secondaryReturn','ltcPrevouts','ltcPrevoutEvidenceSha256'])
    need(type(p['schema']) is int and p['schema']==1 and p['network']=='mainnet','mainnet_return_schema_required')
    for k in ['caseId','operationId']:identifier(p[k])
    need(p['peer'] in ('peer-a','peer-b') and p['asset'] in ('LTC','WOW'),'unsupported_return_scope')
    for k in ['recipient','expectedSourceAddress']:address(p[k])
    need(p['recipient']!=p['expectedSourceAddress'],'recipient_is_source')
    for k in ['peerPlan','peerHelper']:
        exact(p[k],['path','sha256']);path(p[k]['path']);digest(p[k]['sha256'])
    need(p['peerHelper']['sha256']==PEER_HELPER,'unreviewed_peer_helper')
    exact(p['profileNode'],['device','inode'])
    for v in p['profileNode'].values():need(type(v) is str and re.fullmatch('0|[1-9][0-9]{0,19}',v),'invalid_profile_identity')
    need(type(p['ltcPrevouts']) is dict and len(p['ltcPrevouts'])<=128,'bounded_reviewed_prevouts_required')
    for key,value in p['ltcPrevouts'].items():
        need(type(key) is str and re.fullmatch('[0-9a-f]{64}:(0|[1-9][0-9]{0,9})',key) and int(key.split(':')[1])<=0xffffffff,'canonical_reviewed_outpoint_required');atoms(value,True)
    if p['ltcPrevouts']:digest(p['ltcPrevoutEvidenceSha256'])
    else:need(p['ltcPrevoutEvidenceSha256'] is None,'empty_prevouts_require_null_evidence')
    need(p['asset']=='LTC' or not p['ltcPrevouts'],'wow_cannot_admit_ltc_prevouts')
    maximum=atoms(p['maxPrincipalAtomic'],True);fee=atoms(p['maxSourceFeeAtomic']);need(maximum+fee<=U64 and sum(atoms(v) for v in p['ltcPrevouts'].values())<=maximum,'allocation_sum_or_prevout_overflow')
    rate=atoms(p['feeRateAtomicPerKb']);need(rate>0 if p['asset']=='LTC' else rate==0,'explicit_fee_rate_required')
    path(p['campaignDirectory']);exact(p['campaign'],['campaignId','reviewDigest','network','caps']);identifier(p['campaign']['campaignId']);digest(p['campaign']['reviewDigest']);need(p['campaign']['network']=='mainnet','mainnet_campaign_required');exact(p['campaign']['caps'],['LTC','WOW'])
    for v in p['campaign']['caps'].values():atoms(v,True)
    need(maximum+fee<=atoms(p['campaign']['caps'][p['asset']]),'allocation_exceeds_campaign_cap')
    for k in ['sourceWalletScope','backendSha256']:digest(p[k])
    exact(p['bridge'],['path','sha256','budgetSourceSha256']);path(p['bridge']['path']);need(p['bridge']['sha256']==BRIDGE,'unreviewed_budget_bridge');digest(p['bridge']['budgetSourceSha256'])
    exact(p['node'],['path','sha256']);path(p['node']['path']);digest(p['node']['sha256'])
    need(type(p['reviewedAt']) is int and type(p['validUntil']) is int and 0<p['reviewedAt']<p['validUntil'] and p['validUntil']-p['reviewedAt']<=86400000,'bounded_review_time_required')
    if fresh:need(p['reviewedAt']<=time.time()*1000<p['validUntil'],'review_expired_or_future')
    need(type(p['caseBidIds']) is list and len(p['caseBidIds'])<=8 and len(set(p['caseBidIds']))==len(p['caseBidIds']) and all(type(v) is str and re.fullmatch('[0-9a-f]{56}',v) for v in p['caseBidIds']),'bounded_case_bid_ids_required')
    need(type(p['terminalEvidenceSha256']) is list and len(p['terminalEvidenceSha256'])<=16 and all(type(v) is str and HEX.fullmatch(v) for v in p['terminalEvidenceSha256']),'invalid_terminal_evidence_binding')
    secondary=p['secondaryReturn']
    if secondary is not None:
        exact(secondary,['operationId','asset','recipient','expectedSourceAddress','maxPrincipalAtomic','maxSourceFeeAtomic','feeRateAtomicPerKb','sourceWalletScope','backendSha256','ltcPrevouts','ltcPrevoutEvidenceSha256'])
        need(secondary['asset']!=p['asset'] and secondary['operationId']!=p['operationId'],'distinct_batch_assets_and_intents_required')
        validate_plan({**p,**secondary,'secondaryReturn':None},fresh=fresh)
    return p

def operation_plans(p):
    return [{**p,'secondaryReturn':None}]+([{**p,**p['secondaryReturn'],'secondaryReturn':None}] if p['secondaryReturn'] is not None else [])

def inspect(plan_path,owned_parent=None,lease_fd=None,returning=False):
    p,ph=jsonfile(plan_path);validate_plan(p,fresh=owned_parent is None);h=load_peer_helper(path(p['peerHelper']['path']))
    operator_raw=read(path(p['peerPlan']['path']));op=dec(operator_raw);oph=sha(operator_raw);need(oph==p['peerPlan']['sha256'],'peer_plan_changed');root=h.check(op);profile=root/p['peer'];h.node(profile,0o700,True)
    st=profile.stat();need({'device':str(st.st_dev),'inode':str(st.st_ino)}==p['profileNode'],'original_profile_inode_required')
    configuration_metadata(profile,oph,h);h.sinks(profile)
    bridge=path(p['bridge']['path']);need(sha(read(bridge,1024*1024,False))==BRIDGE,'budget_bridge_source_changed')
    budget=bridge.parent.parent/'packages/e2e/fixtures/basicswap-mainnet-budget.mjs';need(sha(read(budget,1024*1024,False))==p['bridge']['budgetSourceSha256'],'budget_source_changed')
    node=path(p['node']['path']);safe(node.resolve());s=node.resolve().stat();need(stat.S_ISREG(s.st_mode) and not s.st_mode&0o022 and s.st_mode&0o111 and sha(read(node.resolve(),256*1024*1024,False))==p['node']['sha256'],'node_image_changed')
    return_journal_admission(profile,{('return-'+item['operationId']) for item in operation_plans(p)} if owned_parent is not None and returning else set())
    if owned_parent is None:need(not os.path.lexists(profile/'supervisor.lease'),'existing_profile_lease_requires_reconciliation')
    else:lease_guard(profile,p,owned_parent,lease_fd)
    return p,ph,h,op,profile

def return_journal_admission(profile,allowed):
    # A missing lease never makes a retained return intent fresh again.
    with os.scandir(profile) as iterator:entries=list(itertools.islice(iterator,4097))
    need(len(entries)<=4096,'bounded_profile_metadata_required')
    journals={entry.name for entry in entries if entry.name.startswith('return-')}
    need(journals==allowed,'retained_return_requires_reconciliation')
    for name in journals:
        info=(profile/name).lstat();need(stat.S_ISDIR(info.st_mode) and info.st_uid==os.getuid() and stat.S_IMODE(info.st_mode)==0o700,'private_return_journal_required')

def configuration_metadata(profile,oph,h):
    # Default check reads public hash receipts and metadata only, not credentials.
    receipt=dec(read(profile/'configuration-complete.json',256*1024))
    need(receipt.get('plan_sha256')==oph and receipt.get('source')==PIN,'profile_plan_mismatch')
    info=profile.stat();need(receipt.get('profile_node')==[info.st_dev,info.st_ino],'retained_profile_identity_changed')
    hashes=receipt.get('config_sha256');need(type(hashes) is dict and set(hashes)==set(h.BOUND_CONFIG_FILES),'bound_configuration_receipt_required')
    for name,value in hashes.items():digest(value);h.node(profile/name,0o600)

def financial_return_admission(plan):
    # Empty bid IDs identify a reviewed return of unused funds, never a fake
    # terminal swap. The stopped and live DB gates must then prove no bid history.
    evidence=plan['terminalEvidenceSha256']
    need(type(evidence) is list and 1<=len(evidence)<=16 and all(type(value) is str and HEX.fullmatch(value) for value in evidence),'independent_terminal_or_unused_fund_abort_review_required')
    return not bool(plan['caseBidIds'])


def no_pending_work(profile,expected_bids,unused_funds=False):
    db=profile/'db.sqlite';safe(db);metadata=db.stat();need(stat.S_ISREG(metadata.st_mode) and metadata.st_uid==os.getuid() and metadata.st_nlink==1 and stat.S_IMODE(metadata.st_mode)==0o600 and metadata.st_size<=512*1024*1024,'unsafe_database_metadata')
    need(not any(os.path.lexists(Path(str(db)+s)) for s in ('-wal','-journal')),'database_not_quiesced')
    connection=sqlite3.connect('file:'+quote(str(db),safe='/')+'?mode=ro&immutable=1',uri=True,timeout=.5)
    try:
        connection.execute('PRAGMA query_only=ON');connection.set_progress_handler(lambda:1 if time.monotonic()>deadline else 0,1000);deadline=time.monotonic()+2
        check_work_rows(connection,expected_bids,unused_funds)
    finally:connection.close()

def check_work_rows(connection,expected_bids,unused_funds=False):
    versions=connection.execute("SELECT key,value FROM kv_int WHERE key IN ('db_version','db_data_version') LIMIT 3").fetchall()
    need(len(versions)==2 and dict(versions)=={'db_version':40,'db_data_version':10},'pinned_database_versions_required') # Pinned db.py:15-16.
    need(connection.execute('SELECT COUNT(*) FROM actions WHERE active_ind=1').fetchone()[0]==0,'pending_actions_including_future')
    offers=connection.execute('SELECT active_ind,state,expire_at FROM offers LIMIT 129').fetchall()
    need(len(offers)<=128 and all(type(active) is int and active in (1,2,3) and type(state) is int and state in (1,2,3,4) and type(expiry) is int and expiry>0 and (active!=1 or state in (1,2,4) and expiry<=int(time.time())) for active,state,expiry in offers),'live_or_unknown_offer_remains')
    rows=connection.execute('SELECT bid_id,in_progress,state FROM bids LIMIT 9').fetchall()
    need(len(rows)<=8 and all(type(r[0]) is bytes and len(r[0])==28 for r in rows) and len({r[0] for r in rows})==len(rows) and {r[0].hex() for r in rows}==set(expected_bids),'foreign_or_missing_case_bid')
    need(all(r[1]==0 and r[2] in TERMINAL for r in rows),'bid_not_terminal_review_required')
    if unused_funds:
        need(not expected_bids and not rows,'unused_funds_require_no_bid_history')
        need(all(active!=1 for active,_,_ in offers),'unused_funds_require_no_active_offer')

def projection(config):
    value=copy.deepcopy(config);need(bool(value.get('networks')),'explicit_network_list_required')
    value['networks']=[{**n,'enabled':False} for n in value['networks']]
    value.pop('htmlhost',None);value.pop('wshost',None);value.pop('p2p_host',None)
    value['amm_autostart']=False;value['fetchpricesthread']=False
    return value

def budget_request(p,ph):
    intent={'intentId':p['operationId'],'caseId':p['caseId'],'asset':p['asset'],'amount':p['maxPrincipalAtomic'],'maxSourceFee':p['maxSourceFeeAtomic'],'sourceWalletScope':p['sourceWalletScope'],'backend':p['backendSha256'],'targetIdentity':p['recipient']}
    return {'schema':1,'planSha256':ph,'campaignDirectory':p['campaignDirectory'],'campaign':p['campaign'],'intent':intent,'budgetSourceSha256':p['bridge']['budgetSourceSha256'],'reviewedAt':p['reviewedAt'],'validUntil':p['validUntil']}

def validate_grant(receipt,p,ph):
    request=budget_request(p,ph)
    exact(receipt,['ok','planSha256','status','intentSha256','campaignSha256'])
    need(receipt['ok'] is True and receipt['planSha256']==ph and receipt['status']=='reserved' and receipt['intentSha256']==sha(enc(request['intent'])) and receipt['campaignSha256']==sha(enc(request['campaign'])),'budget_receipt_scope_mismatch')
    return receipt

def reserve_budget(p,ph,h):
    request=enc(budget_request(p,ph));need(len(request)<=4096,'bounded_budget_request_required')
    process=subprocess.Popen([p['node']['path'],p['bridge']['path'],'--reserve','--expect-plan',ph],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env=h.clean_env(),start_new_session=True)
    data=bytearray();deadline=time.monotonic()+12
    try:
        process.stdin.write(request);process.stdin.close()
        while True:
            need(time.monotonic()<deadline,'budget_receipt_deadline')
            if select.select([process.stdout],[],[],.1)[0]:
                chunk=os.read(process.stdout.fileno(),2049-len(data))
                if not chunk:break
                data.extend(chunk);need(len(data)<=2048,'budget_receipt_too_large')
        process.wait(timeout=max(.01,deadline-time.monotonic()))
    finally:
        if process.stdin and not process.stdin.closed:process.stdin.close()
        if process.stdout:process.stdout.close()
        h.stop(process,grace=1,kill_grace=1)
    try:receipt=dec(data)
    except Exception:raise Refusal('budget_receipt_malformed') from None
    need(type(receipt) is dict,'budget_receipt_malformed')
    if process.returncode or receipt.get('ok') is not True:
        cause=receipt.get('cause');known={'return_budget_intent_requires_reconciliation','return_budget_storage_full','return_budget_storage_io_error','return_budget_review_expired'}
        raise Refusal(cause if cause in known else 'actual_campaign_reservation_refused')
    return validate_grant(receipt,p,ph)

def validate_wow(response,p,balance):
    exact(response,['tx_hash_list','tx_key_list','amount_list','amounts_by_dest_list','fee_list','weight_list','tx_blob_list','tx_metadata_list','multisig_txset','unsigned_txset','spent_key_images_list'])
    need(response['tx_key_list']==[] and response['tx_metadata_list']==[] and response['multisig_txset']=='' and response['unsigned_txset']=='','private_or_unsigned_transaction_export_refused')
    names=['tx_hash_list','amount_list','amounts_by_dest_list','fee_list','weight_list','tx_blob_list','spent_key_images_list']
    need(all(type(response[k]) is list and len(response[k])==1 for k in names),'pilot_requires_one_complete_transaction')
    txid=digest(response['tx_hash_list'][0]);wire=response['tx_blob_list'][0];need(type(wire) is str and 0<len(wire)<=MAX_WIRE*2 and re.fullmatch('(?:[0-9a-f]{2})+',wire),'invalid_public_signed_wire')
    balance=integer(balance,True);amount=integer(response['amount_list'][0],True);fee=integer(response['fee_list'][0]);integer(response['weight_list'][0],True)
    exact(response['amounts_by_dest_list'][0],['amounts']);need(response['amounts_by_dest_list'][0]['amounts']==[amount],'unexpected_destination_amounts')
    images=response['spent_key_images_list'][0];exact(images,['key_images']);need(type(images['key_images']) is list and 1<=len(images['key_images'])<=128 and len(set(images['key_images']))==len(images['key_images']),'invalid_source_input_inventory')
    for item in images['key_images']:digest(item)
    need(amount+fee<=U64 and amount<=atoms(p['maxPrincipalAtomic']) and fee<=atoms(p['maxSourceFeeAtomic']) and amount+fee==balance<=atoms(p['maxPrincipalAtomic']),'prepared_amount_fee_exceeds_reservation')
    return {'asset':'WOW','txid':txid,'txidSource':'pinned_local_wallet','wire':wire,'wireSha256':sha(bytes.fromhex(wire)),'amountAtomic':str(amount),'feeAtomic':str(fee),'grossAtomic':str(balance),'inputIds':images['key_images']}

def wow_address_inventory(response):
    need(type(response) is dict and type(response.get('addresses')) is list and 1<=len(response['addresses'])<=128,'bounded_account_zero_addresses_required')
    addresses=set();indices=set()
    for item in response['addresses']:
        need(type(item) is dict,'invalid_public_subaddress_record')
        value=address(item.get('address'));index=integer(item.get('address_index'))
        need(index<=0xffffffff and value not in addresses and index not in indices,'ambiguous_public_subaddress_inventory')
        addresses.add(value);indices.add(index)
    return addresses

def inventory_ltc(ci):
    wm=ci.getWalletManager();need(wm and ci.useBackend(),'stock_electrum_wallet_required');addresses=wm.getSignableAddresses(ci.coin_type());need(type(addresses) is dict and 1<=len(addresses)<=2048,'signable_wallet_inventory_required');found={}
    for addr,script_hash in addresses.items():
        for u in ci.getBackend()._server.call('blockchain.scripthash.listunspent',[script_hash]):
            txid=digest(u.get('tx_hash'));vout=integer(u.get('tx_pos'));need(vout<=0xffffffff,'outpoint_index_out_of_range');value=integer(u.get('value'),True)
            need(type(u.get('height')) is int and u['height']>0,'unconfirmed_source_input_refused');need(not wm.isUTXOLocked(ci.coin_type(),txid,vout),'source_input_reserved')
            key=txid+':'+str(vout);need(key not in found,'duplicate_source_input');found[key]=value
    need(len(found)<=128,'source_input_limit');return found,addresses

def validate_ltc(ci,unsigned,signed,prevouts,p):
    need(type(unsigned) is bytes and type(signed) is bytes and 0<len(unsigned)<=MAX_WIRE and 0<len(signed)<=MAX_WIRE,'invalid_public_signed_wire')
    for value in prevouts.values():integer(value,True)
    before=ci.loadTx(unsigned);after=ci.loadTx(signed)
    need(before.serialize()==unsigned and after.serialize()==signed and before.serialize_without_witness()==after.serialize_without_witness(),'signed_transaction_template_changed')
    inputs=[format(v.prevout.hash,'064x')+':'+str(v.prevout.n) for v in after.vin]
    need(bool(inputs) and len(inputs)==len(set(inputs)) and set(inputs)==set(prevouts),'prepared_input_inventory_mismatch')
    need(len(after.vout)==1 and bytes(after.vout[0].scriptPubKey)==bytes(ci.getDestForAddress(p['recipient'])),'unexpected_return_output')
    reviewed={key:atoms(value,True) for key,value in p['ltcPrevouts'].items()};need(prevouts==reviewed,'reviewed_prevout_value_mismatch')
    gross=sum(reviewed.values());amount=integer(after.vout[0].nValue,True);fee=gross-amount
    need(0<gross<=U64 and gross<=atoms(p['maxPrincipalAtomic']) and amount<=atoms(p['maxPrincipalAtomic']) and 0<=fee<=atoms(p['maxSourceFeeAtomic']),'prepared_amount_fee_exceeds_reservation')
    need(len(after.wit.vtxinwit)==len(inputs) and all(len(v.scriptWitness.stack)==2 for v in after.wit.vtxinwit),'native_wallet_witness_required')
    return {'asset':'LTC','txid':ci.getTxid(after).hex(),'txidSource':'local_transaction_parser','wire':signed.hex(),'wireSha256':sha(signed),'amountAtomic':str(amount),'feeAtomic':str(fee),'grossAtomic':str(gross),'inputIds':inputs}

def journal_prepare(directory,prepared,ph,grant):
    need(0<len(prepared['wire'])<=MAX_WIRE*2,'invalid_public_signed_wire')
    need(sha(bytes.fromhex(prepared['wire']))==prepared['wireSha256'],'wire_digest_mismatch')
    write(directory/'signed-transaction.hex',prepared['wire'].encode())
    public={k:v for k,v in prepared.items() if k!='wire'};record={'schema':1,'planSha256':ph,'budgetReceiptSha256':sha(enc(grant)),'prepared':public}
    write(directory/'prepared.json',enc(record));return record

def deadline_check(deadline):
    need(type(deadline) is float and math.isfinite(deadline) and time.monotonic()<deadline,'operation_deadline_profile_frozen')

def relay_once(directory,record,prepared,publisher,validate_result,deadline,guard):
    guard();deadline_check(deadline)
    need(read(directory/'signed-transaction.hex',MAX_WIRE*2)==prepared['wire'].encode() and dec(read(directory/'prepared.json'))==record,'durable_preparation_changed')
    write(directory/'relay-intent.json',enc({'schema':1,'planSha256':record['planSha256'],'txid':prepared['txid'],'wireSha256':prepared['wireSha256'],'state':'one_logical_submission_may_occur'}))
    guard();deadline_check(deadline) # Storage latency cannot extend the admitted operation.
    outcome='unknown'
    try:
        if validate_result(publisher(bytes.fromhex(prepared['wire']))):outcome='submitted_reported'
    except Exception:pass # Never retain a raw signer/RPC/backend exception.
    write(directory/'outcome.json',enc({'schema':1,'txid':prepared['txid'],'wireSha256':prepared['wireSha256'],'reportedOutcome':outcome,'settlementVerified':False,'requiresIndependentRecipientAndWalletReconciliation':True}))
    return {'ok':True,'phase':'awaiting_reconciliation','reportedOutcome':outcome,'txid':prepared['txid'],'wireSha256':prepared['wireSha256'],'profileFrozen':True,'settlementVerified':False}

PHASES=frozenset(('stock_imports','constructor','particl_start','particl_inbox','stock_start','stock_ready','runtime_gate','ltc_inventory','wow_refresh','wow_mutex_acquired','wow_open','wow_refresh_rpc','wow_balance','wow_addresses','wallets_ready','prepare_ltc','sign_ltc','relay_ltc','prepare_wow','relay_wow','stock_cleanup'))
LAST_PHASE=None

class ChildStatus:
    """Only fixed phase names and one sanitized result cross this bounded pipe."""
    def __init__(self,on_phase):
        self.buffer=bytearray();self.total=0;self.seen=set();self.result=None;self.on_phase=on_phase
    def feed(self,data):
        self.total+=len(data);need(self.total<=4096,'child_status_limit');self.buffer.extend(data)
        while b'\n' in self.buffer:
            line,_,tail=self.buffer.partition(b'\n');self.buffer=bytearray(tail)
            try:record=dec(line)
            except Exception:raise Refusal('child_status_malformed') from None
            need(self.result is None,'child_status_after_result')
            if type(record) is dict and record.get('kind')=='phase':
                exact(record,['kind','stage']);stage=record['stage'];need(type(stage) is str and stage in PHASES and stage not in self.seen,'unknown_or_repeated_child_phase');self.seen.add(stage);self.on_phase(stage)
            else:
                exact(record,['kind','value']);need(record['kind']=='result' and type(record['value']) is dict,'child_result_malformed');self.result=record['value']
    def finish(self):
        need(not self.buffer and self.result is not None,'child_status_incomplete');return self.result

def public_phase(stage,plan_sha256):
    global LAST_PHASE
    need(stage in PHASES,'unknown_child_phase');LAST_PHASE=stage
    print(json.dumps({'kind':'phase','stage':stage,'planSha256':plan_sha256,'settlementVerified':False},sort_keys=True),flush=True)

@contextlib.contextmanager
def database_owner(sc):
    # DBMethods interprets an already-owned mxDB as an existing live connection.
    # Let openDB establish that connection before nested stock DB calls.
    cursor=sc.openDB()
    try:yield cursor
    finally:sc.closeDB(cursor,commit=False)

def runtime_work(sc,expected,unused_funds=False):
    need(not sc.swaps_in_progress and not sc._pending_sweeps and not sc._electrum_spend_check_futures,'runtime_work_requires_reconciliation')
    need(all(not c['watched_outputs'] and not c['watched_scripts'] and not c['watched_transactions'] for c in sc.coin_clients.values()),'runtime_watched_outputs_remain')
    cursor=sc.openDB()
    try:check_work_rows(cursor,expected,unused_funds)
    finally:sc.closeDB(cursor,commit=False)

def empty_stock_inbox(sc,daemon,guard,deadline):
    # Particl 670d9f242b7b src/smsg/rpcsmessage.cpp:1568 count does not mark read.
    # BasicSwap.start scans inbox regardless of its enabled network projection.
    sc.setCoinRunParams(1) # Coins.PART, pinned enum, before any interface starts.
    for _ in range(40):
        guard();deadline_check(deadline);need(daemon.handle.poll() is None,'particl_exited_before_admission')
        try:response=sc.callrpc('smsginbox',['count','',{'unread_only':True,'updatestatus':False,'encoding':'none'}],timeout=min(2.,max(.1,deadline-time.monotonic())))
        except Exception:time.sleep(.25);continue
        need(type(response) is dict and response.get('result')=='Counted unread messages' and type(response.get('num_messages')) is int and response['num_messages']==0,'unread_stock_inbox_requires_reconciliation')
        return
    raise Refusal('stock_inbox_readiness_unknown')

def stock_operation(p,ph,h,op,profile,grants,action,deadline,guard,phase):
    """Unchanged stock constructors/start/coin methods; explicit start-return barrier."""
    unused_funds=financial_return_admission(p) if action=='return' else False
    guard();deadline_check(deadline)
    phase('stock_imports');prepare,run,_=h.stock_imports(op)
    from basicswap.chainparams import Coins
    from basicswap.basicswap import BasicSwap
    config=h.read_private(profile/'basicswap.json');value=projection(config)
    part=value['chainclients']['particl'];ltc=value['chainclients']['litecoin'];wow=value['chainclients']['wownero']
    need(ltc['connection_type']=='electrum' and not ltc.get('manage_daemon') and not wow['manage_daemon'] and not wow['manage_wallet_daemon'] and part['manage_daemon'],'reviewed_light_wallet_topology_required')
    need(all(c in ('particl','litecoin','wownero') or s.get('connection_type') in ('none',None) for c,s in value['chainclients'].items()),'unexpected_active_coin')
    sc=None;daemon=None;cleanup_bad=False
    try:
        phase('constructor');sc=BasicSwap(str(profile),value,'mainnet');run.logger=sc.log
        binary=run.getCoreBinName(Coins.PART,part,'particld');need((Path(part['bindir'])/binary).resolve()==Path(op['executables']['particld']['path']).resolve(),'particl_executable_scope_changed')
        phase('particl_start');daemon=run.startDaemon(part['datadir'],part['bindir'],binary,opts=run.getCoreBinArgs(Coins.PART,part),extra_config={'coin_name':'particl','stdout_to_file':True,'stdout_filename':'core_stdout.log'})
        sc.setDaemonPID(Coins.PART,daemon.handle.pid)
        phase('particl_inbox');empty_stock_inbox(sc,daemon,guard,deadline)
        guard();deadline_check(deadline)
        phase('stock_start');sc.start() # Only this successful RETURN is the lifecycle-ready barrier.
        deadline_check(deadline)
        phase('stock_ready');need(not sc.delay_event.is_set() and sc.fail_code==0,'stock_start_did_not_complete')
        need(not sc.active_networks and not sc._network and not any(getattr(t,'host_name',None) for t in sc.threads) and not sc.ws_server,'return_only_projection_started_listener')
        phase('runtime_gate')
        with database_owner(sc):
            runtime_work(sc,p['caseBidIds'],unused_funds);sc.checkSystemStatus();sc.checkCoinsReady(Coins.LTC,Coins.WOW)
            cl=sc.ci(Coins.LTC);cw=sc.ci(Coins.WOW)
            need(cl.knownWalletSeed() and cw.knownWalletSeed(),'expected_wallet_seeds_required')
            phase('ltc_inventory');inventory,addresses=inventory_ltc(cl)
            if p['asset']=='LTC':need(p['expectedSourceAddress'] in addresses,'source_wallet_address_mismatch')
            phase('wow_refresh')
            with cw._mx_wallet:
                phase('wow_mutex_acquired');phase('wow_open');cw.openWallet(cw._wallet_filename)
                phase('wow_refresh_rpc');cw.rpc_wallet('refresh')
                phase('wow_balance');balance=cw.rpc_wallet('get_balance');integer(balance['balance']);integer(balance['unlocked_balance'])
                need(balance['balance']==balance['unlocked_balance'],'locked_wow_balance_refused')
                phase('wow_addresses');source_wow=wow_address_inventory(cw.rpc_wallet('get_address',{'account_index':0}))
                for item in operation_plans(p):
                    need(item['expectedSourceAddress'] in (addresses if item['asset']=='LTC' else source_wow),'source_wallet_address_mismatch')
                phase('wallets_ready')
                if action=='probe':
                    need(not inventory and balance['balance']==0,'unfunded_probe_requires_zero_wallets')
                    return {'ok':True,'phase':'unfunded_lifecycle_ready','mainnet':True,'walletsZero':True,'noSubmission':True,'settlementVerified':False}
            items=operation_plans(p)
            need({item['asset'] for item in items}==({'LTC'} if inventory else set())|({'WOW'} if balance['balance'] else set()),'batch_must_cover_each_nonzero_pool')
            for item in items:
                if item['asset']=='LTC':
                    need(inventory=={key:atoms(value,True) for key,value in item['ltcPrevouts'].items()} and inventory,'reviewed_prevout_value_mismatch')
                    need(item['expectedSourceAddress'] in addresses,'source_wallet_address_mismatch')
                else:need(item['expectedSourceAddress'] in source_wow and 0<balance['balance']<=atoms(item['maxPrincipalAtomic']),'wow_source_scope_or_balance_mismatch')
            results=[]
            for item in operation_plans(p):
                journal=profile/('return-'+item['operationId']);grant=validate_grant(grants[item['operationId']],item,ph)
                if item['asset']=='WOW':
                    with cw._mx_wallet:
                        need(item['expectedSourceAddress'] in source_wow,'source_wallet_address_mismatch')
                        need(0<balance['balance']<=atoms(item['maxPrincipalAtomic']),'sweep_balance_exceeds_reservation')
                        guard();deadline_check(deadline)
                        phase('prepare_wow');response=cw.rpc_wallet('sweep_all',{'address':item['recipient'],'account_index':0,'subaddr_indices_all':True,'do_not_relay':True,'get_tx_hex':True,'get_tx_keys':False,'get_tx_metadata':False,'unlock_time':0,'priority':cw._fee_priority})
                        prepared=validate_wow(response,item,balance['balance']);guard();record=journal_prepare(journal,prepared,ph,grant)
                        phase('relay_wow');result=relay_once(journal,record,prepared,lambda wire:cw.rpc2('send_raw_transaction',{'tx_as_hex':wire.hex(),'do_not_relay':False}),lambda r:type(r) is dict and r.get('status')=='OK' and r.get('not_relayed') is False,deadline,guard)
                else:
                    with cl._utxo_reserve_lock:
                        current,_=inventory_ltc(cl);need(current==inventory,'source_inventory_changed')
                        need(item['expectedSourceAddress'] in addresses,'source_wallet_address_mismatch')
                        need(bool(inventory),'empty_source_wallet');gross=sum(inventory.values());need(gross<=atoms(item['maxPrincipalAtomic']),'sweep_balance_exceeds_reservation')
                        guard();deadline_check(deadline)
                        phase('prepare_ltc');unsigned=bytes.fromhex(cl.createRawFundedTransaction(item['recipient'],gross,sub_fee=True,lock_unspents=True,feerate=atoms(item['feeRateAtomicPerKb'],True)))
                        guard();deadline_check(deadline)
                        phase('sign_ltc');signed=cl.signTxWithWallet(unsigned);prepared=validate_ltc(cl,unsigned,signed,inventory,item);guard();record=journal_prepare(journal,prepared,ph,grant)
                        # One invocation, with stock bounded IDENTICAL-wire inner retries.
                        phase('relay_ltc');result=relay_once(journal,record,prepared,cl.publishTx,lambda txid:txid==prepared['txid'],deadline,guard)
                results.append({'operationId':item['operationId'],'asset':item['asset'],**result})
                if result['reportedOutcome']=='unknown':break
            return {'ok':True,'phase':'awaiting_reconciliation','returns':results,'profileFrozen':True,'settlementVerified':False}

    finally:
        try:phase('stock_cleanup')
        except BaseException:cleanup_bad=True
        if sc is not None:
            try:sc.stopRunning();sc.finalise()
            except BaseException:cleanup_bad=True
        if daemon is not None:
            try:daemon.handle.send_signal(signal.SIGINT);daemon.handle.wait(timeout=60)
            except BaseException:cleanup_bad=True
            for f in [daemon.handle.stdin,daemon.handle.stdout,daemon.handle.stderr,*daemon.files]:
                if f is not None:
                    try:f.close()
                    except Exception:cleanup_bad=True
        need(not cleanup_bad,'stock_cleanup_unknown_profile_frozen')


WOW_DAEMON_TIMEOUT=3.0

def check_wow_daemon(endpoint,deadline,connection_factory=None):
    """One unauthenticated endpoint answer, not mainnet/sync/identity evidence.

    Parent only, before lease/budget/services. Numeric addresses avoid an
    uninterruptible system resolver. HTTPConnection ignores proxy environment.
    ITIMER_REAL bounds the whole operation, including slow-drip headers/body.
    """
    deadline_check(deadline);exact(endpoint,['host','port'])
    need(type(endpoint['host']) is str and type(endpoint['port']) is int and 1<=endpoint['port']<=65535,'wow_daemon_endpoint_invalid')
    try:ipaddress.ip_address(endpoint['host'])
    except ValueError:raise Refusal('wow_daemon_numeric_endpoint_required') from None
    need('%' not in endpoint['host'],'wow_daemon_numeric_endpoint_required')
    need(threading.current_thread() is threading.main_thread(),'wow_daemon_single_threaded_admission_required')
    prior_timer=signal.getitimer(signal.ITIMER_REAL)
    need(prior_timer==(0.,0.),'wow_daemon_existing_timer_refused')
    prior_handler=signal.getsignal(signal.SIGALRM);connection=None
    def timeout(*_):raise Refusal('wow_daemon_readiness_timeout')
    duration=min(WOW_DAEMON_TIMEOUT,deadline-time.monotonic());need(duration>0,'operation_deadline_profile_frozen')
    try:
        signal.signal(signal.SIGALRM,timeout)
        signal.setitimer(signal.ITIMER_REAL,duration)
        factory=connection_factory or http.client.HTTPConnection
        connection=factory(endpoint['host'],endpoint['port'],timeout=duration)
        connection.request('POST','/get_height',body=b'{}',headers={'Content-Type':'application/json','Accept':'application/json','Connection':'close'})
        response=connection.getresponse();need(type(response.status) is int and 100<=response.status<=599,'wow_daemon_http_status_invalid')
        need(response.status==200,'wow_daemon_http_'+str(response.status))
        headers=response.getheaders();need(len(headers)<=32 and sum(len(key)+len(value) for key,value in headers)<=8192,'wow_daemon_headers_too_large')
        need(response.getheader('Content-Encoding','identity').lower()=='identity','wow_daemon_compressed_response_refused')
        length=response.getheader('Content-Length')
        if length is not None:need(re.fullmatch('0|[1-9][0-9]{0,4}',length) and 0<int(length)<=4096,'wow_daemon_body_size_refused')
        body=response.read(4097);need(0<len(body)<=4096,'wow_daemon_body_size_refused')
        try:value=dec(body)
        except (ValueError,UnicodeError,RecursionError,Refusal):raise Refusal('wow_daemon_response_invalid') from None
        need(type(value) is dict,'wow_daemon_response_invalid')
        need(value.get('status')=='OK','wow_daemon_status_not_ok')
        need(type(value.get('height')) is int and 0<value['height']<=U64,'wow_daemon_height_invalid')
        need(type(value.get('hash')) is str and HEX.fullmatch(value['hash']),'wow_daemon_tip_hash_invalid')
        need(type(value.get('untrusted')) is bool,'wow_daemon_trust_flag_invalid')
        return {'endpointAnswered':True,'height':value['height'],'hash':value['hash'],'untrusted':value['untrusted']}
    except Refusal:raise
    except TimeoutError:raise Refusal('wow_daemon_readiness_timeout') from None
    except ConnectionRefusedError:raise Refusal('wow_daemon_connection_refused') from None
    except OSError as error:
        names={errno.ENETUNREACH:'network_unreachable',errno.EHOSTUNREACH:'host_unreachable',errno.ENETDOWN:'network_down',errno.ENETRESET:'network_reset',errno.ECONNRESET:'connection_reset',errno.ECONNABORTED:'connection_aborted',errno.EPIPE:'connection_closed',errno.EACCES:'network_access_denied',errno.EPERM:'network_access_denied'}
        number=error.errno;fallback='os_error_'+str(number) if type(number) is int and 0<=number<=65535 else 'readiness_io_error'
        cause='wow_daemon_'+names.get(number,fallback)
        raise Refusal(cause) from None
    except (http.client.HTTPException,ValueError,UnicodeError):raise Refusal('wow_daemon_response_invalid') from None
    finally:
        try:
            if connection is not None:connection.close()
        finally:
            try:signal.setitimer(signal.ITIMER_REAL,0)
            finally:signal.signal(signal.SIGALRM,prior_handler)

def original_profile(profile,p):
    safe(profile);info=profile.lstat()
    need(stat.S_ISDIR(info.st_mode) and info.st_uid==os.getuid() and stat.S_IMODE(info.st_mode)==0o700 and {'device':str(info.st_dev),'inode':str(info.st_ino)}==p['profileNode'],'original_profile_inode_required')

def acquire_lease(profile):
    fd=os.open(profile/'supervisor.lease',os.O_RDWR|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    try:
        initial=os.fstat(fd);os.write(fd,str(os.getpid()).encode());os.fsync(fd);syncdir(profile)
        return fd,initial
    except BaseException:os.close(fd);raise

def lease_guard(profile,p,owner,fd):
    original_profile(profile,p)
    need(type(fd) is int and fd>=3,'inherited_owned_lease_required')
    initial=os.fstat(fd);current=(profile/'supervisor.lease').lstat()
    need(stat.S_ISREG(initial.st_mode) and stat.S_ISREG(current.st_mode) and initial.st_uid==current.st_uid==os.getuid() and initial.st_nlink==current.st_nlink==1 and stat.S_IMODE(initial.st_mode)==stat.S_IMODE(current.st_mode)==0o600 and (initial.st_dev,initial.st_ino)==(current.st_dev,current.st_ino) and os.pread(fd,64,0)==str(owner).encode(),'owned_profile_lease_changed')

def owned_run(checked,args):
    p,ph,h,op,profile=checked
    unused_funds=financial_return_admission(p) if args.action=='return' else False
    deadline_check(args.operation_deadline)
    original_profile(profile,p);return_journal_admission(profile,set());no_pending_work(profile,p['caseBidIds'],unused_funds)
    check_wow_daemon(op['wow_daemon'],args.operation_deadline)
    lease=profile/'supervisor.lease';lease_fd,lease_id=acquire_lease(profile);guard=lambda:lease_guard(profile,p,os.getpid(),lease_fd)
    wallet=None;child=None;inhibitor=None;fds=[];complete_probe=False;result=None;cleanup_bad=False
    try:
        guard()
        if args.action=='return':
            for item in operation_plans(p):
                target=profile/('return-'+item['operationId']);target.mkdir(mode=0o700);syncdir(profile);write(target/'operation-intent.json',enc({'schema':1,'planSha256':ph,'state':'reservation_or_preparation_may_start'}))
                guard();deadline_check(args.operation_deadline);grant=reserve_budget(item,ph,h);write(target/'budget-receipt.json',enc(grant))
        inhibitor=subprocess.Popen(['/usr/bin/caffeinate','-i','-s','-w',str(os.getpid())],env=h.clean_env(),stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
        for _ in range(20):
            try:h.assert_inhibitor(inhibitor);break
            except h.Refusal:need(inhibitor.poll() is None,'sleep_inhibitor_exited');time.sleep(.1)
        else:raise Refusal('sleep_inhibitor_not_ready')
        wallet=subprocess.Popen([op['executables']['wow_wallet_rpc']['path'],'--config-file='+str(profile/'wownero/wownero-wallet-rpc.conf')],cwd=profile,env=h.clean_env(),stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
        sys.path.insert(0,op['reference']);from basicswap.rpc_xmr import make_xmr_rpc_func
        config=h.read_private(profile/'basicswap.json');w=config['chainclients']['wownero'];rpc=make_xmr_rpc_func(w['walletrpcport'],(w['walletrpcuser'],w['walletrpcpassword']),host='127.0.0.1',default_timeout=2)
        for _ in range(40):
            need(wallet.poll() is None and inhibitor.poll() is None,'owned_dependency_exited')
            try:rpc('get_languages');break
            except Exception:time.sleep(.25)
        else:raise Refusal('wallet_rpc_readiness_unknown')
        reader,writer=os.pipe();fds=[reader,writer]
        command=[op['executables']['python']['path'],'-I','-B',str(Path(__file__).resolve()),'--plan',args.plan,'--action',args.action,'--expect-plan',ph,'--expect-source',args.expect_source,'--child-status-fd',str(writer),'--operation-deadline',repr(args.operation_deadline),'--lease-fd',str(lease_fd)]
        child=subprocess.Popen(command,cwd=profile,env=h.clean_env(),stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,pass_fds=(writer,lease_fd),start_new_session=True);os.close(writer);fds.remove(writer)
        status=ChildStatus(lambda stage:public_phase(stage,ph));end=args.operation_deadline;pipe_open=True;power_check=time.monotonic()+5
        while child.poll() is None:
            need(wallet.poll() is None and inhibitor.poll() is None,'owned_dependency_exited');need(time.monotonic()<end,'stock_operation_deadline_profile_frozen')
            if time.monotonic()>=power_check:h.assert_inhibitor(inhibitor);power_check=time.monotonic()+5
            if pipe_open and select.select([reader],[],[],.2)[0]:
                chunk=os.read(reader,4097-status.total);pipe_open=bool(chunk);status.feed(chunk)
            elif not pipe_open:time.sleep(.1)
        while select.select([reader],[],[],0)[0]:
            chunk=os.read(reader,4097-status.total)
            if not chunk:break
            status.feed(chunk)
        result=status.finish()
        if child.returncode!=0:
            cause=result.get('cause') if type(result) is dict else None
            need(type(cause) is str and re.fullmatch('[a-z][a-z0-9_]{0,100}',cause),'stock_operation_refused_profile_frozen');raise Refusal(cause)
        need(type(result) is dict and result.get('ok') is True and result.get('settlementVerified') is False,'child_status_refused')
        h.validate_retained_config(profile,p['peerPlan']['sha256'])
        if args.action=='probe':
            exact(result,['ok','phase','mainnet','walletsZero','noSubmission','settlementVerified']);need(result['phase']=='unfunded_lifecycle_ready' and result['mainnet'] is True and result['walletsZero'] is True and result['noSubmission'] is True,'unfunded_probe_receipt_refused');complete_probe=True
        else:
            exact(result,['ok','phase','returns','profileFrozen','settlementVerified']);need(result['phase']=='awaiting_reconciliation' and result['profileFrozen'] is True and type(result['returns']) is list and 1<=len(result['returns'])<=len(operation_plans(p)),'return_receipt_refused')
            for index,observed in enumerate(result['returns']):
                item=operation_plans(p)[index];exact(observed,['operationId','asset','ok','phase','reportedOutcome','txid','wireSha256','profileFrozen','settlementVerified'])
                need(observed['operationId']==item['operationId'] and observed['asset']==item['asset'] and observed['ok'] is True and observed['phase']=='awaiting_reconciliation' and observed['reportedOutcome'] in ('submitted_reported','unknown') and observed['profileFrozen'] is True and observed['settlementVerified'] is False,'return_receipt_refused');digest(observed['txid']);digest(observed['wireSha256'])
                need(observed['reportedOutcome']!='unknown' or index==len(result['returns'])-1,'batch_continued_after_unknown')
                persisted=dec(read(profile/('return-'+item['operationId'])/'outcome.json'));need(persisted['txid']==observed['txid'] and persisted['wireSha256']==observed['wireSha256'] and persisted['reportedOutcome']==observed['reportedOutcome'],'persisted_outcome_mismatch')
            need(len(result['returns'])==len(operation_plans(p)) or result['returns'][-1]['reportedOutcome']=='unknown','batch_result_missing')

    finally:
        for fd in fds:
            try:os.close(fd)
            except OSError:pass
        for owned in (child,wallet,inhibitor):
            if owned is not None:
                try:h.stop(owned)
                except BaseException:cleanup_bad=True
        try:
            need(not cleanup_bad,'owned_cleanup_unknown_profile_frozen')
            if complete_probe:
                guard();lease.unlink();syncdir(profile)
        finally:os.close(lease_fd)

    return result

def main():
    class Parser(argparse.ArgumentParser):
        def error(self,message):raise Refusal('invalid_public_arguments')
    parser=Parser(description=__doc__);parser.add_argument('--plan',required=True);parser.add_argument('--action',choices=['check','probe','return'],default='check');parser.add_argument('--expect-plan');parser.add_argument('--expect-source');parser.add_argument('--child-status-fd',type=int,help=argparse.SUPPRESS);parser.add_argument('--operation-deadline',type=float,help=argparse.SUPPRESS);parser.add_argument('--lease-fd',type=int,help=argparse.SUPPRESS)
    args=parser.parse_args();checked=inspect(path(args.plan),os.getppid() if args.child_status_fd is not None else None,args.lease_fd,args.action=='return');p,ph,h,op,profile=checked
    if args.action=='check':return {'ok':True,'phase':'check_only','planSha256':ph,'walletOperation':False,'settlementVerified':False}
    need(args.expect_plan==ph and args.expect_source==sha(read(Path(__file__).resolve(),1024*1024,False)),'exact_source_and_plan_review_required')
    if args.child_status_fd is None:
        need(args.operation_deadline is None,'caller_deadline_override_refused')
        args.operation_deadline=time.monotonic()+min(300,max(0,(p['validUntil']-time.time()*1000)/1000))
    else:
        deadline_check(args.operation_deadline);need(args.operation_deadline<=time.monotonic()+300,'unbounded_child_deadline')
    resource.setrlimit(resource.RLIMIT_CORE,(0,0));os.umask(0o077)
    h.validate_retained_config(profile,p['peerPlan']['sha256'])
    if args.child_status_fd is not None:
        need(args.child_status_fd>=3 and stat.S_ISFIFO(os.fstat(args.child_status_fd).st_mode),'owned_status_pipe_required')
        try:
            no_pending_work(profile,p['caseBidIds'],financial_return_admission(p) if args.action=='return' else False)
            grants={item['operationId']:validate_grant(dec(read(profile/('return-'+item['operationId'])/'budget-receipt.json')),item,ph) for item in operation_plans(p)} if args.action=='return' else {}
            def phase(stage):
                need(stage in PHASES,'unknown_child_phase');os.write(args.child_status_fd,enc({'kind':'phase','stage':stage})+b'\n')
            with h.silence():result=stock_operation(p,ph,h,op,profile,grants,args.action,args.operation_deadline,lambda:lease_guard(profile,p,os.getppid(),args.lease_fd),phase)
        except BaseException as error:
            os.write(args.child_status_fd,enc({'kind':'result','value':{'ok':False,'cause':failure_cause(error),'settlementVerified':False}})+b'\n');os.close(args.child_status_fd);raise SystemExit(1) from None
        os.write(args.child_status_fd,enc({'kind':'result','value':result})+b'\n');os.close(args.child_status_fd);return None
    signal.signal(signal.SIGTERM,lambda *_:(_ for _ in ()).throw(Refusal('operation_interrupted_profile_frozen')))
    return owned_run(checked,args)

def failure_cause(error):
    # Only locally controlled static refusals may cross the status boundary.
    if isinstance(error,Refusal):return str(error)
    if type(error).__module__=='peer_owner' and type(error).__name__=='Refusal' and re.fullmatch('[a-z][a-z0-9_]{0,100}',str(error)):return str(error)
    if isinstance(error,sqlite3.Error):return 'public_work_database_'+str(getattr(error,'sqlite_errorname','unavailable')).lower()
    return {2:'required_path_missing',13:'private_path_access_denied',17:'prior_state_requires_reconciliation',5:'storage_io_error',28:'storage_full'}.get(getattr(error,'errno',None),'stock_return_unknown_state_preserved')

if __name__=='__main__':
    try:result=main()
    except BaseException as e:
        if isinstance(e,SystemExit):raise
        cause=failure_cause(e)
        print(json.dumps({'ok':False,'cause':cause,'lastKnownPhase':LAST_PHASE,'settlementVerified':False}));raise SystemExit(1)
    if result is not None:print(json.dumps(result,sort_keys=True))
