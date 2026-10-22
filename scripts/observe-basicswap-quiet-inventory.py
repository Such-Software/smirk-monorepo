#!/usr/bin/env python3
"""One reviewed quiet-history inventory event, before new native enrollment.

A proposal is not native authority. Review, offer and bid IDs stay null until
separate native admission. Default check reads public evidence only. Explicit
observe performs one reviewed stock WOW maintenance GET per peer and bounded
Electrum reads. Every event has an exclusive review-digest namespace; no retry,
receipt refresh, budget release or affordability claim is provided.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import pwd
import resource
import sqlite3
import stat
import sys
import time

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent
EVENT_SHA = '06b6cd345d73f11fa9b128dc508db2b95c1b11d102fe00f8fe9b7a9683e69ccd'
TRANSPORT_PATH = ROOT/'lib/basicswap-electrum-inventory.py'
TRANSPORT_SHA = '29836d63b1c23254f32a0068f235e3d115922ef56e09fcdd5630eab71c8ae3ce'
FENCE_PATH = ROOT/'lib/basicswap-validation-fence.py'
FENCE_SHA = 'a0365befe16932d9377034fdbab89cd24a485bae7f320afdbde4767977f90ed0'
# Accumulated history and epoch remain separately reviewed immutable evidence.
HISTORY_SHA = '0caaac0c8661d2d25cd4a91a0fb4a5e18da4f868b26a9bbd23a0c4414259a5f0'


def source(path, wanted, name):
    for parent in (path, *path.parents):
        info = parent.lstat()
        if stat.S_ISLNK(info.st_mode) or info.st_uid not in (0, os.getuid()) or info.st_mode & 0o022:
            raise SystemExit('quiet inventory source path refused')
    before = path.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_size > 65536:
        raise SystemExit('quiet inventory source bound refused')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        opened = os.fstat(stream.fileno()); raw = stream.read(65537); after = os.fstat(stream.fileno())
    key = lambda n: (n.st_dev,n.st_ino,n.st_size,n.st_mtime_ns,n.st_ctime_ns)
    if key(before) != key(opened) or key(before) != key(after) or key(before) != key(path.lstat()) or len(raw) != before.st_size or hashlib.sha256(raw).hexdigest() != wanted:
        raise SystemExit('quiet inventory source changed')
    module = importlib.util.module_from_spec(importlib.util.spec_from_file_location(name,path))
    exec(compile(raw,str(path),'exec'),module.__dict__)
    return module


electrum = source(TRANSPORT_PATH, TRANSPORT_SHA, 'quiet_inventory_electrum')
fencing = source(FENCE_PATH, FENCE_SHA, 'quiet_inventory_validation_fence')
e = source(ROOT/'observe-basicswap-offer-inventory.py', EVENT_SHA, 'quiet_inventory_event_support')
i, m, r = e.i, e.m, e.r
canonical, sha, need = e.canonical, e.sha, e.need
PEERS, ASSETS, DERIVED = e.PEERS, e.ASSETS, e.DERIVED
READ_COLUMNS, uint, derived_rows, MAX_OUTPOINTS = e.READ_COLUMNS, e.uint, e.derived_rows, e.MAX_OUTPOINTS
h = None


def history():
    global h
    need(HISTORY_SHA != '0'*64, 'quiet_inventory_history_not_qualified')
    need(sha(m.read_bytes(ROOT/'verify-basicswap-case-history.py')) == HISTORY_SHA, 'quiet_inventory_history_changed')
    if h is None:
        h = source(ROOT/'verify-basicswap-case-history.py', HISTORY_SHA, 'quiet_inventory_history')
    return h


def public_cause(error):
    if type(error) is fencing.Refusal:return fencing.public_cause(error)
    if type(error) is electrum.Refusal:return electrum.public_cause(error)
    return h.public_cause(error) if h is not None and type(error) is h.Refusal else e.public_cause(error)


def proposal(value, context):
    m.exact(value, ('case_id','native_peer','side','direction','ltc_atoms','wow_atoms','fee_allowances',
                    'exposure','selected_fee_rates','fee_rate_limits','backend_base_url','wallet_fingerprint',
                    'local_messaging_address','peer_messaging_address','offer_ttl_secs','lock_secs'))
    r.digest(value['case_id']); r.digest(value['wallet_fingerprint'])
    need(value['case_id'] != '0'*64 and value['native_peer']=='peer-a' and value['side']=='Maker'
         and value['direction']=='LtcForWow', 'quiet_inventory_proposal_scope_required')
    m.integer(value['ltc_atoms'],100001,10**15-1);m.integer(value['wow_atoms'],10**8+1,10**18-1)
    m.integer(value['offer_ttl_secs'],600,86400);m.integer(value['lock_secs'],7200,345600)
    for key in ('fee_allowances','exposure','selected_fee_rates','fee_rate_limits'):
        m.exact(value[key],('ltc','wow'))
        for coin in ('ltc','wow'):m.integer(value[key][coin],1,2**63-1)
    for coin in ('ltc','wow'):
        need(value['selected_fee_rates'][coin] <= value['fee_rate_limits'][coin]
             and value[coin+'_atoms']+value['fee_allowances'][coin] <= value['exposure'][coin]
             and value['exposure'][coin] <= int(i.CAPS[coin.upper()]), 'quiet_inventory_proposal_limits_invalid')
    need(type(value['backend_base_url']) is str and 1<=len(value['backend_base_url'])<=2048
         and value['backend_base_url'].isascii() and value['backend_base_url'].startswith('https://')
         and not any(ord(c)<33 or ord(c)==127 for c in value['backend_base_url']), 'quiet_inventory_public_backend_required')
    old=context.original['case']
    need(value['local_messaging_address']==old['peer_messaging_address']
         and value['peer_messaging_address']==old['local_messaging_address'], 'quiet_inventory_peer_identity_changed')
    return value


def require_unenrolled(home):
    root = r.root_path(home)
    r.directory(root.parent)
    need(not os.path.lexists(root), 'quiet_inventory_active_native_root_present')


def validate(review, home, now, fresh=True, baseline=None):
    m.exact(review,('schema','operation','self_sha256','history','proposal','reviewed_at','valid_until',
                    'identities','policy','operator','campaign_snapshot'))
    need(type(review['schema']) is int and review['schema']==1
         and review['operation']=='observe_quiet_history_inventory', 'quiet_inventory_schema_required')
    need(sha(m.read_bytes(Path(__file__)))==review['self_sha256'], 'quiet_inventory_source_changed')
    need(sha(m.read_bytes(TRANSPORT_PATH))==TRANSPORT_SHA, 'quiet_inventory_electrum_source_changed')
    need(sha(m.read_bytes(FENCE_PATH))==FENCE_SHA, 'quiet_inventory_validation_fence_changed')
    m.integer(review['reviewed_at'],1,2**53-1)
    m.integer(review['valid_until'],review['reviewed_at']+1,review['reviewed_at']+86400)
    if fresh:
        need(review['reviewed_at']<=now<review['valid_until'],'quiet_inventory_review_expired')
        require_unenrolled(home)
    m.exact(review['operator'],('exclusive_maintenance','no_native_authoring','known_inventory_scope_only'))
    need(all(v is True for v in review['operator'].values()),'quiet_inventory_exclusive_review_required')
    m.exact(review['policy'],('max_wow_scan_lag','max_observation_span_seconds'))
    uint(review['policy']['max_wow_scan_lag'],2);m.integer(review['policy']['max_observation_span_seconds'],1,90)
    need(isinstance(review['history'],dict) and review['history'].get('epoch') is not None, 'quiet_inventory_verified_epoch_required')
    history()
    baseline=h.load_quiet_history(review['history'],home) if baseline is None else baseline
    need(canonical(baseline.refs)==canonical(review['history']), 'quiet_inventory_history_changed')
    p=proposal(review['proposal'],baseline)
    retired = baseline.retirement if hasattr(baseline, 'retirement') else baseline.quiet.retirement
    need(p['case_id'] not in (baseline.original['case']['case_id'], retired['successor']['case_id']),
         'quiet_inventory_distinct_proposal_required')
    m.exact(review['identities'],PEERS)
    for peer,identity in review['identities'].items():
        m.exact(identity,('wow_main_address_sha256','ltc_required_address_sha256s'))
        r.digest(identity['wow_main_address_sha256'])
        values=identity['ltc_required_address_sha256s']
        need(isinstance(values,list) and 1<=len(values)<=4 and len(set(values))==len(values)
             and baseline.current_peers[peer]['ltc_address_sha256'] in values,'quiet_inventory_deposit_scope_required')
        for value in values:r.digest(value)
    case={'case_id':p['case_id'],**{c+'_atoms':str(p[c+'_atoms']) for c in ('ltc','wow')}}
    campaign=i.campaign_projection(i.read_ref(review['campaign_snapshot']),case)
    sources=baseline.original['sources']
    plan=i.read_ref({'path':sources['stock_plan_path'],'sha256':sources['stock_plan_sha256']})
    return {'baseline':baseline,'original':baseline.original,'peers':baseline.current_peers,'plan':plan,
            'case':case,'campaign':campaign,'campaign_ref':review['campaign_snapshot']}


def project_database(connection, context, review, name, now):
    baseline = context['baseline']
    allowed = {table: set(columns) for table, columns in READ_COLUMNS.items()}
    for table, columns in baseline.archive.COLUMNS.items():
        allowed.setdefault(table, set()).update(columns)
    def authorizer(action, table, column, database, source):
        if action == sqlite3.SQLITE_READ:
            return sqlite3.SQLITE_OK if table in allowed and (column == '' or column in allowed[table]) else sqlite3.SQLITE_DENY
        if action in (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_TRANSACTION): return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_FUNCTION and column == 'count': return sqlite3.SQLITE_OK
        return sqlite3.SQLITE_DENY
    connection.set_authorizer(authorizer)
    rows = h.support(baseline.archive, baseline.archive.public_rows, connection)
    proof = h.check_quiet_rows(baseline, name, rows)
    history_digest = sha(canonical(rows))
    kv = connection.execute("SELECT key,value FROM kv_string WHERE key IN ('main_wallet_addr_wownero','receive_addr_wownero') LIMIT 3").fetchall()
    need(len(kv) == 2 and len(dict(kv)) == 2, 'cached_wallet_identities_required')
    cache = dict(kv)
    need(all(isinstance(value, str) and 20 <= len(value) <= 128 and value.isascii() and value.isalnum() for value in cache.values()), 'cached_public_address_invalid')
    hashes = {key: sha(value.encode()) for key, value in cache.items()}
    peer, expected = context['peers'][name], review['identities'][name]
    need(hashes['receive_addr_wownero'] == peer['wow_address_sha256'] and hashes['main_wallet_addr_wownero'] == expected['wow_main_address_sha256'], 'cached_wallet_identity_changed')
    rows = connection.execute('SELECT ' + ','.join(DERIVED) + ' FROM wallet_addresses WHERE coin_type=3 ORDER BY record_id LIMIT 129').fetchall()
    derived = derived_rows(rows, expected['ltc_required_address_sha256s'])
    # Stock's backend deposit path returns external index zero before its KV
    # fallback. That unused cache may be absent or stale for Electrum wallets.
    deposits = [row for row in derived if row['index'] == 0 and not row['internal']]
    need(len(deposits) == 1 and deposits[0]['address_sha256'] == peer['ltc_address_sha256'], 'derived_ltc_deposit_identity_changed')
    ltc_deposit = {'source_kind': 'derived_wallet_address_external_index_zero', 'coin_type': 3, 'derivation_index': 0, 'is_internal': False, 'record_id': deposits[0]['record_id'], 'address_sha256': deposits[0]['address_sha256'], 'scripthash': deposits[0]['scripthash']}
    reserved = connection.execute('SELECT txid,vout FROM wallet_locked_utxos WHERE coin_type=3 ORDER BY txid,vout LIMIT 65').fetchall()
    pending = connection.execute('SELECT txid,confirmed_at FROM wallet_pending_txs WHERE coin_type=3 AND (confirmed_at IS NULL OR confirmed_at=0) ORDER BY txid LIMIT 65').fetchall()
    need(len(reserved) <= MAX_OUTPOINTS and len(pending) <= MAX_OUTPOINTS, 'local_reservation_bound_exceeded')
    for txid, vout in reserved:
        r.digest(txid); uint(vout, 2**32 - 1)
    need(len(set(reserved)) == len(reserved), 'duplicate_local_reservation')
    for txid, at in pending:
        r.digest(txid)
        need(at is None or type(at) is int and at == 0, 'local_pending_state_unknown')
    need(len({txid for txid, _ in pending}) == len(pending), 'duplicate_pending_transaction')
    public = {'derived': [{key: value for key, value in row.items() if key != 'script'} for row in derived], 'ltc_deposit': ltc_deposit, 'reserved': reserved, 'pending': pending, 'address_hashes': hashes, 'offer_ids': sorted(row['offer_id'] for row in baseline.rows[name]['offers']), 'bid_id': None, 'identity_sha256': history_digest}
    return {'derived': derived, 'ltc_deposit': ltc_deposit, 'reserved': reserved, 'pending': pending, 'hashes': hashes, 'snapshot_sha256': sha(canonical(public)), 'history': proof, 'address_inventory_sha256': sha(canonical(public['derived']))}

def snapshot(context,review,peer,budget):
    with i.readonly_database(Path(context['plan']['directory'])/peer,context['peers'][peer]['profile_node'],budget) as connection:
        return project_database(connection,context,review,peer,int(time.time()))


def summary(value,context,peer):
    need(isinstance(value,dict) and value.get('network')=='mainnet','quiet_inventory_mainnet_required')
    rows=context['baseline'].rows[peer]
    wanted={key:0 for key in i.QUIET}
    wanted.update(num_sent_offers=len(rows['sentoffers']),num_sent_bids=sum(v['was_sent']==1 for v in rows['bids']),
                  num_recv_bids=sum(v['was_received']==1 for v in rows['bids']))
    need(all(type(value.get(k)) is int and value[k]==v for k,v in wanted.items()),'quiet_inventory_current_work_changed')


def event_path(home,case_id,digest):
    r.digest(case_id);r.digest(digest)
    return home/'Library/Application Support'/('Smirk-stock-quiet-inventory-'+case_id+'-'+digest)


def event_intent(review,digest):
    return {'schema':1,'case_id':review['proposal']['case_id'],'review_sha256':digest,
            'operation':'observe_quiet_history_inventory','history':review['history'],'proposal':review['proposal'],
            'maintenance':{peer:'one_GET_json_wallets_WOW' for peer in PEERS},
            'campaign_snapshot':review['campaign_snapshot'],'state':'maintenance_may_occur_no_retry','financial_authority':False}


class Slot(i.Slot):
    def __init__(self,home,case_id,digest):
        super().__init__(home,case_id,digest);self.path=event_path(home,case_id,digest)
    def begin(self,context):
        self.unused();self.parent_fd=os.open(self.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        os.mkdir(self.path.name,0o700,dir_fd=self.parent_fd);os.fsync(self.parent_fd)
        self.fd=os.open(self.path.name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=self.parent_fd)
        self.write('intent.json',event_intent(context['review'],self.digest))


def bind_projection(value,context,review,peer,asset,snap,start):
    row=value|{'peer':peer,'asset':asset,'case_id':review['proposal']['case_id'],'review_id':None,'offer_id':None,'bid_id':None,
        'profile_node':context['peers'][peer]['profile_node'],'database_snapshot_sha256':snap['snapshot_sha256'],
        'started_at':start,'observed_at':i.utc_now()}
    if asset=='LTC':row['pending_transactions']=[{'txid':txid,'confirmed_at':at} for txid,at in snap['pending']]
    return row


def collect(context,review,owners,requests,slot,budget,guard,take_snapshot=snapshot,electrum_factory=electrum.Electrum,full_guard=None):
    strong=full_guard or guard
    before,receipts={},[]
    for peer in PEERS:
        guard();owners[peer].check();before[peer]=take_snapshot(context,review,peer,budget)
        summary(requests[peer]('/json'),context,peer)
    strong();slot.begin(context)
    for peer in PEERS:
        start=i.utc_now()
        with electrum_factory(context['plan']['electrum'],budget,guard) as client:value=i.ltc_projection(client.request,before[peer])
        receipts.append(bind_projection(value,context,review,peer,'LTC',before[peer],start))
    for peer in PEERS:
        strong();owners[peer].check();slot.arm(peer);guard();start=i.utc_now()
        value=i.wow_projection(requests[peer]('/json/wallets/WOW'),before[peer],review['policy']['max_wow_scan_lag'])
        after=take_snapshot(context,review,peer,budget)
        need(after['snapshot_sha256']==before[peer]['snapshot_sha256'],'quiet_inventory_snapshot_changed')
        row=bind_projection(value,context,review,peer,'WOW',after,start)
        slot.write(peer+'.receipt.json',row);receipts.append(row)
    for peer in PEERS:
        guard();owners[peer].check();after=take_snapshot(context,review,peer,budget)
        need(after['snapshot_sha256']==before[peer]['snapshot_sha256'],'quiet_inventory_snapshot_changed')
        summary(requests[peer]('/json'),context,peer)
    strong()
    need(all(i.timestamp(v['started_at'])<=i.timestamp(v['observed_at']) for v in receipts),'quiet_inventory_clock_reversed')
    times=[i.timestamp(v[k]) for v in receipts for k in ('started_at','observed_at')]
    need(review['reviewed_at']<=min(times)<=max(times)<=min(time.time(),review['valid_until'])
         and max(times)-min(times)<=review['policy']['max_observation_span_seconds'],'quiet_inventory_time_bound')
    completed_at=i.utc_now()
    need(max(times)<=i.timestamp(completed_at)<=min(time.time(),review['valid_until']),'quiet_inventory_completion_clock_changed')
    result={'schema':1,'completed_at':completed_at,'operation':review['operation'],'source_sha256':review['self_sha256'],'event_review_sha256':slot.digest,
        'history':review['history'],'proposal':review['proposal'],'observations':sorted(receipts,key=lambda v:(v['peer'],v['asset'])),
        'campaign_snapshot':context['campaign'],'campaign_snapshot_sha256':review['campaign_snapshot']['sha256'],
        'stock_wow_maintenance_requested':True,**{k:False for k in ('financial_authority','settlement_verified','affordability_verified',
        'successor_authorized','return_authorized','complete_wallet_inventory')}}
    slot.write('completion.json',result);return result


def normalize_runtime_error(error,budget):
    # A frozen nested mapper can lose this Budget's distinct Refusal type.
    # Only this invocation's expired deadline can replace that unknown cause.
    if h is not None and type(error) is h.Refusal and h.public_cause(error)=='operation_unknown':
        try:budget.check()
        except i.Refusal as deadline:
            if deadline.args==('inventory_total_deadline',):return deadline
    return error


class RuntimeGuard:
    def __init__(self,review,context,home,slot,budget,owners):
        self.review,self.context,self.home=review,context,home
        self.slot,self.budget,self.owners=slot,budget,owners
        self.fence=None

    def live(self):
        h.require_quiet_authors(self.context['baseline'])
        self.fence.check()
        for owner in self.owners.values():owner.check()
        require_unenrolled(self.home)
        self.budget.check()

    def full(self):
        self.budget.check();self.slot.check()
        if self.fence is not None:self.fence.check()
        capture=fencing.ReadFence()
        def checked():
            # Include already imported source dependencies, then capture every
            # transitive evidence read made by the full historical validator.
            for path,wanted in ((ROOT/'observe-basicswap-offer-inventory.py',EVENT_SHA),
                                (ROOT/'observe-basicswap-wallet-inventory.py',e.INVENTORY_SHA),
                                (ROOT/'verify-basicswap-completed-history.py',e.HISTORY_SHA),
                                (i.RETIRE_PATH,i.RETIRE_SHA),(r.MAKER_PATH,r.MAKER_SHA),(i.LTC_PATH,i.LTC_SHA)):
                need(sha(m.read_bytes(path))==wanted,'quiet_inventory_support_source_changed')
            return validate(self.review,self.home,int(time.time()))
        current=capture.capture(checked)
        if self.fence is None:self.fence=capture
        else:self.fence.retain(capture)
        self.context.update(current)
        self.live()

    def __call__(self):
        self.budget.check();self.slot.check()
        need(self.fence is not None,'quiet_inventory_full_validation_required')
        self.fence.check()
        validate(self.review,self.home,int(time.time()),baseline=self.context['baseline'])
        self.live()

    def contact(self):
        self.full()
        for peer in PEERS:snapshot(self.context,self.review,peer,self.budget)
        # Slow reads finish before current owner proof and credential borrowing.
        self.fence.check()
        for owner in self.owners.values():owner.check()
        require_unenrolled(self.home)
        self.budget.check()


def observe(review,context,digest,home):
    need(sys.platform=='darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0]==0,'macos_with_disabled_core_dumps_required')
    require_unenrolled(home)
    slot=Slot(home,review['proposal']['case_id'],digest);slot.unused();context['review']=review
    budget=i.Budget()
    try:
        try:
            with budget:
                owners={}
                guard=RuntimeGuard(review,context,home,slot,budget,owners)
                guard.full()
                prepared,requests=i.prepare_runtime(context,review,budget,guard.contact)
                owners.update(prepared);guard()
                collect(context,review,owners,requests,slot,budget,guard,full_guard=guard.full)
                return {'ok':True,'mode':'observe','case_id':review['proposal']['case_id'],'review_sha256':digest,
                    'receipt_path':str(slot.path/'completion.json'),'receipt_sha256':slot.records['completion.json'],
                    'financial_authority':False,'stock_wow_maintenance_requested':True}
        except BaseException as error:
            normalized=normalize_runtime_error(error,budget)
            if normalized is not error:raise normalized from None
            raise
    finally:slot.close()


def bind_proposal(value, taker_review, baseline):
    """The old observation binds the exact later profile, not a new timestamp."""
    p, mandate = baseline.profile, baseline.profile['mandate']
    wanted = {
        'case_id': taker_review['successor']['case_id'], 'native_peer': 'peer-a',
        'side': mandate['side'], 'direction': mandate['direction'],
        'ltc_atoms': mandate['ltc_atoms'], 'wow_atoms': mandate['wow_atoms'],
        'fee_allowances': {coin: int(taker_review['budget'][coin+'_fee_reserve_atoms']) for coin in ('ltc','wow')},
        'exposure': {coin: int(p['exposure'][coin]) for coin in ('ltc','wow')},
        'selected_fee_rates': mandate['selected_fee_rates'],
        'fee_rate_limits': {coin: mandate['max_'+coin+'_fee_rate'] for coin in ('ltc','wow')},
        'backend_base_url': mandate['backend_base_url'], 'wallet_fingerprint': p['walletFingerprint'],
        'local_messaging_address': p['admission']['local_messaging_address'],
        'peer_messaging_address': mandate['peer_messaging_address'],
        'offer_ttl_secs': mandate['offer_ttl_secs'], 'lock_secs': mandate['lock_secs'],
    }
    need(canonical(value)==canonical(wanted), 'quiet_inventory_enrolled_proposal_changed')


def retained(refs, taker_review, baseline, home, now):
    """Historical receipt checks only, after distinct successor enrollment.

    This never invokes the no-author census, inventory maintenance or an old
    observation again. Freshness is checked by the consumer at every write.
    """
    values={}
    for key in ('review','intent','completion'):
        raw=r.referenced(refs[key]);values[key]=m.decode(raw)
        need(canonical(values[key])==raw,'canonical_quiet_inventory_record_required')
    review,intent,result=[values[key] for key in ('review','intent','completion')]
    need(review['self_sha256']==refs['source']['sha256'],'quiet_inventory_producer_source_changed')
    checked=validate(review,home,now,fresh=False,baseline=baseline)
    need(review['history']==taker_review.get('history') and review['history']['completed']==taker_review['completed'],
         'quiet_inventory_consumer_history_changed')
    bind_proposal(review['proposal'],taker_review,baseline)
    slot=event_path(home,review['proposal']['case_id'],refs['review']['sha256'])
    r.directory(slot)
    need(r.names(slot,8)=={'intent.json','peer-a.intent.json','peer-b.intent.json','peer-a.receipt.json','peer-b.receipt.json','completion.json'}
         and refs['intent']['path']==str(slot/'intent.json') and refs['completion']['path']==str(slot/'completion.json'),
         'fixed_quiet_inventory_slot_required')
    need(canonical(intent)==canonical(event_intent(review,refs['review']['sha256'])),'quiet_inventory_intent_changed')
    m.exact(result,('schema','operation','source_sha256','event_review_sha256','history','proposal','observations','completed_at',
                   'campaign_snapshot','campaign_snapshot_sha256','stock_wow_maintenance_requested',
                   'financial_authority','settlement_verified','affordability_verified','successor_authorized',
                   'return_authorized','complete_wallet_inventory'))
    need(type(result['schema']) is int and result['schema']==1 and result['operation']==review['operation']
         and result['source_sha256']==refs['source']['sha256'] and result['event_review_sha256']==refs['review']['sha256']
         and all(canonical(result[key])==canonical(review[key]) for key in ('history','proposal'))
         and result['campaign_snapshot_sha256']==review['campaign_snapshot']['sha256']
         and canonical(result['campaign_snapshot'])==canonical(checked['campaign'])
         and result['stock_wow_maintenance_requested'] is True,'quiet_inventory_completion_changed')
    for key in ('financial_authority','settlement_verified','affordability_verified','successor_authorized','return_authorized','complete_wallet_inventory'):
        need(result[key] is False,'quiet_inventory_authority_claim_refused')
    need(canonical(taker_review['successor'])==canonical(baseline.successor), 'quiet_inventory_enrollment_binding_changed')
    enrollment=m.decode(r.referenced(baseline.successor['enrollment_intent']))
    # load_successor_history already verifies the fixed profile, intent and
    # receipt chain. Bind its exact intent again, without canonicalizing native
    # serialized profile bytes or changing coarse admission timestamps.
    need(enrollment.get('caseId')==baseline.successor['case_id']
         and enrollment.get('reviewId')==baseline.successor['review_id']
         and enrollment.get('profileSha256')==baseline.successor['profile']['sha256'],
         'quiet_inventory_enrollment_binding_changed')
    admitted=m.integer(enrollment.get('admittedAt'),1,now)
    completed=i.timestamp(result['completed_at'])
    need(review['reviewed_at']<=completed<=min(admitted,review['valid_until'])
         and isinstance(result['observations'],list) and len(result['observations'])==4
         and all(i.timestamp(row.get('observed_at'))<=completed for row in result['observations']),
         'quiet_inventory_must_complete_before_enrollment')
    return review,result,slot,{'case_id':review['proposal']['case_id'],'review_id':None,'offer_id':None,'bid_id':None}


def run(argv=None):
    class Parser(argparse.ArgumentParser):
        def error(self,_):need(False,'invalid_public_arguments')
    parser=Parser(description=__doc__);parser.add_argument('--review',required=True)
    modes=parser.add_mutually_exclusive_group();modes.add_argument('--check',action='store_true');modes.add_argument('--observe',action='store_true')
    parser.add_argument('--expect-review');args=parser.parse_args(argv)
    raw=m.read_bytes(m.absolute(args.review),private=True);review=m.decode(raw)
    need(canonical(review)==raw,'canonical_quiet_inventory_review_required')
    if args.observe:need(args.expect_review==sha(raw),'exact_quiet_inventory_review_required')
    home=Path(pwd.getpwuid(os.getuid()).pw_dir);context=validate(review,home,int(time.time()))
    if not args.observe:return {'ok':True,'mode':'check','review_sha256':sha(raw),'auth_read':False,'network_requested':False,
        'database_read':False,'durable_state_changed':False,'financial_authority':False}
    return observe(review,context,sha(raw),home)


if __name__=='__main__':
    try:print(json.dumps(run(),sort_keys=True))
    except BaseException as error:
        if isinstance(error,SystemExit):raise
        print(json.dumps({'ok':False,'cause':public_cause(error)}));raise SystemExit(1)
