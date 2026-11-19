"""Finite completed-history intake models. No engine, profile, wallet or provider access."""
import copy
import importlib.util
import hashlib
import os
import sqlite3
import types
import tempfile
import time
from pathlib import Path
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('public_history_test', ROOT / 'scripts/verify-basicswap-public-case-history.py')
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
h = m.owner(); COLUMNS, QUIET = m.projection(h)


def row(table, **values):
    return dict.fromkeys(COLUMNS[table]) | values


def fixture(reverse=False):
    old = {'case_id': '1' * 64, 'review_id': '2' * 64, 'offer_id': '3' * 56,
           'bid_id': '4' * 56, 'direction': 'WowForLtc' if reverse else 'LtcForWow',
           'stock_side': 'Taker' if reverse else 'Maker', 'stock_role': 'Leader',
           'native_role': 'Follower', 'network': 'mainnet', 'protocol': 7,
           'ltc_atoms': '1000', 'wow_atoms': '2000',
           'transactions': dict(zip(('ltc_lock', 'ltc_redeem', 'wow_lock', 'wow_claim'),
                                    (str(i) * 64 for i in range(5, 9)))),
           'evidence': dict.fromkeys(('case_review', 'stock_completion', 'ltc_settlement',
                                     'wow_settlement', 'campaign_snapshot'), {'path': '/public/evidence', 'sha256': 'a' * 64})}
    old['transactions'].update(ltc_refund=None, ltc_refund_spend=None)
    rows = {name: [] for name in COLUMNS}
    rows['offers'] = [row('offers', offer_id=old['offer_id'])]
    rows['xmr_offers'] = [row('xmr_offers', offer_id=old['offer_id'])]
    rows['sentoffers'] = [] if reverse else [row('sentoffers', offer_id=old['offer_id'])]
    rows['bids'] = [row('bids', bid_id=old['bid_id'], offer_id=old['offer_id'], state=8,
                        in_progress=0, amount=1000, amount_to=2000,
                        was_sent=int(reverse), was_received=int(not reverse))]
    rows['xmr_swaps'] = [row('xmr_swaps', bid_id=old['bid_id'])]
    rows['transactions'] = [row('transactions', bid_id=old['bid_id'], tx_type=7,
                                txid=old['transactions']['ltc_lock'], vout=0,
                                spend_txid=old['transactions']['ltc_redeem'])]
    successor = {'case_id': 'a' * 64, 'direction': 'WowForLtc', 'stock_side': 'Maker',
                 'stock_role': 'Follower', 'native_role': 'Leader', 'network': 'mainnet',
                 'protocol': 7, 'ltc_atoms': '1000', 'wow_atoms': '2000', 'messaging_rows': []}
    ref = {'path': '/public/evidence', 'sha256': 'a' * 64}
    body = {'schema': 1, 'kind': 'ordinary-stock-completed-history', 'reviewed_at': 100,
            'valid_until': 200, 'campaign_id': 'retained-campaign',
            'stock': {'plan_sha256': 'b' * 64, 'peer': 'peer-b',
                      'profile_node': {'device': '1', 'inode': '2'},
                      'ltc_address_sha256': 'c' * 64, 'wow_address_sha256': 'd' * 64,
                      'initial_inventory': ref},
            'prior': [old], 'rows': rows, 'quiet_inventory': ref, 'successor': successor}
    summary = {key: 0 for key in QUIET} | {'network': 'mainnet', 'num_sent_offers': int(not reverse),
                                          'num_sent_bids': int(reverse), 'num_recv_bids': int(not reverse)}
    return body, summary


def current_case(body, role):
    case = {**body['successor'], **dict(zip(('direction', 'stock_side', 'stock_role', 'native_role'), role))}
    case.pop('messaging_rows')
    case.update(local_messaging_address='PublicLocalMessagingAddressMarker1', peer_messaging_address='PublicPeerMessagingAddressMarker1',
                ltc_fee_rate='1000', wow_fee_rate='260000000', lock_secs=7200, offer_ttl_secs=3600,
                ltc_address_sha256=body['stock']['ltc_address_sha256'], wow_address_sha256=body['stock']['wow_address_sha256'], peer='peer-b', engine_pid=123)
    body['successor'] = {key: case[key] for key in ('case_id', 'direction', 'stock_side', 'stock_role', 'native_role', 'network', 'protocol', 'ltc_atoms', 'wow_atoms')} | {'messaging_rows': []}
    return case


def current_rows(body, case, stage):
    rows = copy.deepcopy(body['rows']); own = case['stock_side']=='Maker'; reverse = case['direction']=='WowForLtc'
    has_offer = stage!='publish'; has_bid=stage in ('accept','new_sent_bid'); offer='e'*56 if has_offer else None; bid='f'*56 if has_bid else None
    if has_offer:
        source,target=('wow','ltc')if reverse else('ltc','wow')
        rows['offers'].append(row('offers',offer_id=offer,protocol_version=7,swap_type=5,coin_from=9 if reverse else 3,coin_to=3 if reverse else 9,
            amount_from=int(case[source+'_atoms']),amount_to=int(case[target+'_atoms']),min_bid_amount=int(case[source+'_atoms']),was_sent=int(own),bid_reversed=int(reverse),message_nets='nostr',
            addr_from=case['local_messaging_address'if own else'peer_messaging_address'],addr_to=case['peer_messaging_address'if own else'local_messaging_address'],created_at=100,expire_at=1000,rate_negotiable=0,amount_negotiable=0))
        seq=((case['lock_secs']+511)//512)|(1<<22)
        rows['xmr_offers'].append(row('xmr_offers',offer_id=offer,a_fee_rate=int(case[source+'_fee_rate']),b_fee_rate=int(case[target+'_fee_rate']),lock_time_1=seq,lock_time_2=seq))
        if own:rows['sentoffers'].append(row('sentoffers',offer_id=offer))
    if has_bid:
        rows['bids'].append(row('bids',bid_id=bid,offer_id=offer,state=3 if own else 29 if reverse else 1,in_progress=0,amount=int(case['ltc_atoms']),amount_to=int(case['wow_atoms']),was_sent=int(not own),was_received=int(own)))
        rows['xmr_swaps'].append(row('xmr_swaps',bid_id=bid))
    old=body['rows'];summary={'network':'mainnet','num_sent_offers':len(old['sentoffers'])+int(own and has_offer),
        'num_sent_bids':sum(v['was_sent']==1 for v in old['bids'])+int(not own and has_bid),'num_recv_bids':sum(v['was_received']==1 for v in old['bids'])+int(own and has_bid),
        'num_network_offers':int(has_offer),'num_sent_active_offers':int(own and has_offer),'num_sent_active_bids':int(not own and has_bid),
        'num_recv_active_bids':int(own and has_bid),'num_available_bids':int(own and has_bid),'num_swapping':0,'num_watched_outputs':0}
    return rows,summary,offer,bid


class PublicHistoryTests(unittest.TestCase):
    def test_owned_child_routes_history_at_readiness_prepost_and_named_postack(self):
        spec=importlib.util.spec_from_file_location('history_public_actor_model',ROOT/'scripts/tests/test_basicswap_stock_public_case.py')
        source=importlib.util.module_from_spec(spec);spec.loader.exec_module(source);t=source.t
        for role in m.CELLS:
            body,_=fixture(reverse=role[0]=='LtcForWow');case=current_case(body,role);own=case['stock_side']=='Maker'
            case.update(valid_until=1000);operation='accept'if own else'take';trace=[];state={'posted':False}
            action={'operation':operation,'offer_id':'e'*56}|({'bid_id':'f'*56}if own else{})
            review={'schema':4,'case':case,'action':action,'sources':{'stock_plan_path':'/synthetic/plan','stock_plan_sha256':body['stock']['plan_sha256']}}
            candidate=m.validate_candidate(body,COLUMNS,150);runtime={'schema':1,'kind':'ordinary-stock-runtime-owner','opaque':'fictional-runtime'}
            def stage():return 'accept'if own else'new_sent_bid'if state['posted']else'new_offer'
            def request(method,endpoint,request_body=None):
                if method=='POST':trace.append('post');state['posted']=True;return {'bid_id':'f'*56}
                if endpoint=='/json/updatestatus':return {'current_version':'0.19.0'}
                if endpoint=='/json':return current_rows(body,case,stage())[1]
                raise AssertionError('unexpected modeled endpoint')
            def checked(*args):
                trace.append(args[4]);return m.assert_stage(*args,now=150)
            module=types.SimpleNamespace(load_for_successor=lambda _: (copy.deepcopy(candidate),QUIET),
                selected_references=lambda _: (copy.deepcopy(candidate),{}),runtime_owner=lambda *args:copy.deepcopy(runtime),
                snapshot_public_rows=lambda *args:current_rows(body,case,stage())[0],assert_stage=checked)
            owner=types.SimpleNamespace(check=lambda:None)
            with tempfile.TemporaryDirectory() as directory:
                root=Path(directory).resolve()
                class Journal:
                    def __init__(self,*args):self.path=root;self.public_refs=[]
                    def check(self):pass
                    def exists(self,name):return (root/name).exists()
                    def read(self,name):return t.m.decode((root/name).read_bytes())
                    def write(self,name,value):
                        target=root/name
                        with target.open('xb')as f:f.write(t.m.canonical(value))
                        target.chmod(0o600)
                    def close(self):pass
                class Channel:
                    def __init__(self,*args):self.observe_bid=False
                    def before_post(self,journal,proof):
                        self.proof=proof;trace.append('go');assert (root/(operation+'.custody.json')).exists()
                    def complete(self,result):trace.append('complete')
                    def close(self):pass
                facts=root/'facts.json';facts.write_bytes(t.m.canonical({'relayUrls':[]}));facts.chmod(0o600)
                refs={'source':{'path':'/public/source','sha256':'b'*64},'baseline':{'path':'/public/baseline','sha256':'c'*64},'independentReview':{'path':'/public/review','sha256':'d'*64}}
                plan={'controller':{'path':'/public/controller','sha256':'a'*64},'nativeFacts':{'path':str(facts),'sha256':hashlib.sha256(facts.read_bytes()).hexdigest()},'completed':refs}
                def maker_action(review,digest,journal,send,ready,deadline):
                    ready('accept');send('POST','/modeled-accept',{});return {'offer_id':'e'*56,'bid_id':'f'*56}
                def take_action(review,journal,send,post,ready,deadline):
                    ready('new_offer');result=post({});ready('new_sent_bid');return {'offer_id':'e'*56,'bid_id':result['bid_id']}
                with patch.object(t,'public_owned_context',return_value=review),patch.object(t,'OwnedStockChannel',Channel),patch.object(t,'public_custody_support',return_value=None), \
                     patch.object(t,'public_completed_support',return_value=module),patch.object(t,'PublicMakerJournal',Journal),patch.object(t,'PublicTakeJournal',Journal), \
                     patch.object(t.m,'_prepare_runtime',return_value=(owner,request,lambda _:self.fail('fresh readiness used'),None,None,None,[])), \
                     patch.object(t.m,'read_bytes',side_effect=lambda path,**kw:t.m.canonical({'directory':'/model'})if str(path)=='/synthetic/plan'else Path(path).read_bytes()), \
                     patch.object(t.m,'check_network_wallets',side_effect=lambda *args:trace.append('wallets')),patch.object(t.m,'execute_action',side_effect=maker_action), \
                     patch.object(t,'execute_public_take',side_effect=take_action),patch.object(t,'post_bid',side_effect=lambda *args:request('POST','/modeled-bid',{})), \
                     patch.object(t,'mv3_relay_urls_match',return_value=True):
                    t.run_owned_public_child(root/'plan.json','a'*64,plan)
                proof=t.m.decode((root/(operation+'.custody.json')).read_bytes())
                self.assertEqual(proof['stage'],'accept'if own else'new_offer')
                self.assertFalse(proof['financial_authority']);self.assertFalse(proof['reservations_released'])
                self.assertEqual(proof['prior_case_ids'],[body['prior'][0]['case_id']])
                self.assertLess(trace.index('wallets'),trace.index('go'));self.assertLess(trace.index('go'),trace.index('post'))
                if not own:self.assertGreater(trace.index('new_sent_bid'),trace.index('post'))
                self.assertEqual(trace[-1],'complete')

    def test_real_maker_journal_retains_completed_proof_through_publication_and_acceptance(self):
        spec=importlib.util.spec_from_file_location('public_case_journal_model',ROOT/'scripts/tests/test_basicswap_stock_public_case.py')
        source=importlib.util.module_from_spec(spec);spec.loader.exec_module(source);t=source.t
        with tempfile.TemporaryDirectory() as directory:
            home=Path(directory).resolve();(home/'Library/Application Support').mkdir(parents=True)
            review=source.review(home,'Maker',True);case=review['case'];channel=types.SimpleNamespace(check=lambda:None)
            proof={'schema':1,'kind':'ordinary-stock-completed-history-custody','financial_authority':False,'reservations_released':False}
            journal=t.PublicMakerJournal(review,channel,[])
            journal.write('publish.custody.json',proof)
            journal.begin('publish','/json/offers/new',t.m.offer_body(case,int(time.time())),'a'*64)
            journal.finish('publish',{'offer_id':'e'*56});journal.close()
            publication=Path(case['directory'])/'publish.custody.json';before=publication.read_bytes()
            review['action']={'operation':'accept','offer_id':'e'*56,'bid_id':'f'*56}
            journal=t.PublicMakerJournal(review,channel,[])
            self.assertEqual(journal.read('publish.custody.json'),proof)
            journal.write('accept.custody.json',proof)
            journal.begin('accept','/json/bids/'+'f'*56,{'accept':True},'b'*64)
            journal.finish('accept',{'offer_id':'e'*56,'bid_id':'f'*56});journal.close()
            self.assertEqual(publication.read_bytes(),before)
            self.assertFalse((Path(case['directory'])/'author.lease').exists())
            journal=t.PublicMakerJournal(review,channel,[])
            self.assertEqual(journal.read('accept.custody.json'),proof);journal.close()

    def test_actual_owned_context_refuses_unselected_history_before_sources_or_runtime(self):
        spec=importlib.util.spec_from_file_location('public_case_model',ROOT/'scripts/tests/test_basicswap_stock_public_case.py')
        source=importlib.util.module_from_spec(spec);spec.loader.exec_module(source);t=source.t
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory).resolve()/'controller.json';controller=source.review(Path.home());path.write_bytes(t.m.canonical(controller));path.chmod(0o600)
            module=ROOT/'scripts/verify-basicswap-public-case-history.py';unknown={'path':'/unselected/public/evidence','sha256':'a'*64}
            plan={'schema':3,'kind':'ordinary-stock-operation','controller':{'path':str(path),'sha256':hashlib.sha256(path.read_bytes()).hexdigest()},
                  'nativeFacts':None,'valid_until':controller['case']['valid_until'],
                  'completed':{'source':{'path':str(module),'sha256':hashlib.sha256(module.read_bytes()).hexdigest()},'baseline':unknown,'independentReview':unknown}}
            with patch.object(t.m,'check_sources',side_effect=AssertionError('source/preflight reached')),patch.object(t.m,'_prepare_runtime',side_effect=AssertionError('runtime reached')):
                with self.assertRaises(Exception) as caught:t.public_owned_context(plan)
                self.assertEqual(t.public_cause(caught.exception),'public_history_source_closed')

    def test_every_remaining_role_uses_named_stage_deltas_and_direct_totals(self):
        for role in m.CELLS:
            body,_=fixture(reverse=role[0]=='LtcForWow');case=current_case(body,role)
            checked=m.validate_candidate(body,COLUMNS,150)
            for stage in (('publish','accept')if case['stock_side']=='Maker'else('new_offer','new_sent_bid')):
                rows,summary,offer,bid=current_rows(body,case,stage)
                result=m.assert_stage(checked,rows,summary,case,stage,offer,bid,now=150)
                self.assertTrue(result['baseline_preserved']);self.assertEqual(result['expected_summary'],{k:v for k,v in summary.items()if k!='network'})
                self.assertFalse(result['next_trade_admitted']);self.assertFalse(result['financial_authority'])
                bad=copy.deepcopy(rows);bad['bids'][0]['state']=7
                with self.assertRaises(m.Refusal):m.assert_stage(checked,bad,summary,case,stage,offer,bid,now=150)
                with self.assertRaises(m.Refusal):m.assert_stage(checked,rows,summary|{'num_swapping':1},case,stage,offer,bid,now=150)

    def test_snapshot_source_mismatch_refuses_before_database_access(self):
        body,_=fixture();case=current_case(body,('WowForLtc','Maker','Follower','Leader'))
        review={'schema':4,'case':case,'sources':{'stock_plan_sha256':body['stock']['plan_sha256']}}
        maker=types.SimpleNamespace(read_bytes=lambda path,maximum:b'foreign retirement source')
        with patch.object(m.sqlite3,'connect',side_effect=AssertionError('database access reached')) as connect:
            with self.assertRaises(m.Refusal):
                m.snapshot_public_rows(body,None,review,{},maker)
            connect.assert_not_called()

    def test_runtime_source_mismatch_refuses_before_import(self):
        maker=types.SimpleNamespace(read_bytes=lambda path,maximum:b'foreign retirement source')
        with patch.object(m.importlib.util,'spec_from_file_location',side_effect=AssertionError('runtime import reached')) as load:
            with self.assertRaises(m.Refusal):
                m.runtime_owner(None,{}, {},maker)
            load.assert_not_called()

    def test_current_modern_source_loader_uses_the_same_owned_contract_and_refuses_mutation(self):
        reference=m.modern_reference().reference()
        self.assertEqual(reference['protocol'],8)
        self.assertEqual(reference['peer'],'peer-a')
        self.assertEqual(reference['configuration']['state'],'prepared_unfunded_only')
        target=ROOT/'scripts/lib/basicswap_stock_reference.py';changed=target.read_bytes()+b'\n# Fundless unadmitted modern source mutation.\n'
        read_bytes=Path.read_bytes
        with patch.object(Path,'read_bytes',autospec=True,side_effect=lambda path:changed if path==target else read_bytes(path)):
            with patch.object(m.importlib.util,'spec_from_file_location',side_effect=AssertionError('changed source imported')) as load:
                with self.assertRaises(m.Refusal):m.modern_reference()
                load.assert_not_called()

    def test_changed_current_retirement_source_refuses_before_query_or_runtime_import(self):
        body,_=fixture();case=current_case(body,('WowForLtc','Maker','Follower','Leader'))
        review={'schema':4,'case':case,'sources':{'stock_plan_sha256':body['stock']['plan_sha256']}}
        current=(ROOT/'scripts/retire-basicswap-unstarted-case.py').read_bytes()
        changed=current+b'\n# Fundless unadmitted source mutation.\n'
        maker=types.SimpleNamespace(read_bytes=lambda path,maximum:changed)
        with patch.object(m,'owner',return_value=h),patch.object(m.sqlite3,'connect',side_effect=AssertionError('query reached')) as query:
            with self.assertRaises(m.Refusal):m.snapshot_public_rows(body,None,review,{},maker)
            query.assert_not_called()
        with patch.object(m.importlib.util,'spec_from_file_location',side_effect=AssertionError('runtime import reached')) as load:
            with self.assertRaises(m.Refusal):m.runtime_owner(None,{}, {},maker)
            load.assert_not_called()

    def test_existing_snapshot_projection_reads_only_public_columns_and_refuses_pending_wallet_work(self):
        body,_=fixture();case=current_case(body,('WowForLtc','Maker','Follower','Leader'))
        with tempfile.TemporaryDirectory() as directory:
            parent=Path(directory).resolve();profile=parent/'peer-b';profile.mkdir(mode=0o700)
            info=profile.stat();body['stock']['profile_node']={'device':str(info.st_dev),'inode':str(info.st_ino)}
            database=profile/'db.sqlite';connection=sqlite3.connect(database)
            connection.execute('CREATE TABLE kv_int (key TEXT,value INTEGER)')
            connection.executemany('INSERT INTO kv_int VALUES (?,?)',[('db_version',40),('db_data_version',10)])
            for table in ('actions','prefunded_transactions','wallet_locked_utxos','automationlinks'):
                connection.execute('CREATE TABLE '+table+' (value INTEGER)')
            connection.execute('CREATE TABLE wallet_pending_txs (coin_type INTEGER,txid TEXT,confirmed_at INTEGER)')
            for table,fields in COLUMNS.items():
                extra=',omitted_private_column TEXT'if table=='bids'else''
                connection.execute('CREATE TABLE '+table+' ('+','.join(name+' BLOB'for name in fields)+extra+')')
                for values in body['rows'][table]:
                    converted=[bytes.fromhex(values[name])if values[name]is not None and(name.endswith('_id')or name in('txid','spend_txid'))else values[name]for name in fields]
                    connection.execute('INSERT INTO '+table+' ('+','.join(fields)+') VALUES ('+','.join('?'for _ in fields)+')',converted)
            connection.execute('UPDATE bids SET omitted_private_column=?',('fictional_omitted_value',));connection.commit();database.chmod(0o600)
            owner=types.SimpleNamespace(profile=str(profile),engine={'pid':123},supervisor={'pid':122},check=lambda:None)
            def no_links(path):
                for entry in (Path(path),*Path(path).parents):m.need(not entry.is_symlink(),'modeled_link')
            maker=types.SimpleNamespace(no_links=no_links,read_bytes=lambda path,maximum:Path(path).read_bytes())
            review={'schema':4,'case':case,'sources':{'stock_plan_sha256':body['stock']['plan_sha256']}}
            observed=m.snapshot_public_rows(body,owner,review,{'directory':str(parent)},maker)
            self.assertEqual(observed,body['rows']);self.assertNotIn('fictional_omitted_value',m.canonical(observed).decode())
            known=body['prior'][0]['transactions']['ltc_lock'];confirmed=int(time.time())
            connection.execute('INSERT INTO wallet_pending_txs VALUES (?,?,?)',(3,known,confirmed));connection.commit()
            self.assertEqual(m.snapshot_public_rows(body,owner,review,{'directory':str(parent)},maker),body['rows'])
            self.assertEqual(connection.execute('SELECT coin_type,txid,confirmed_at FROM wallet_pending_txs').fetchall(),[(3,known,confirmed)])
            for coin,txid,at in ((3,'f'*64,confirmed),(3,known,0),(3,known,None),(1,known,confirmed),(3,known,confirmed+600)):
                connection.execute('UPDATE wallet_pending_txs SET coin_type=?,txid=?,confirmed_at=?',(coin,txid,at));connection.commit()
                with self.assertRaises(m.Refusal):m.snapshot_public_rows(body,owner,review,{'directory':str(parent)},maker)
            connection.execute('UPDATE wallet_pending_txs SET coin_type=3,txid=?,confirmed_at=?',(known,confirmed));connection.commit()
            connection.execute('INSERT INTO wallet_locked_utxos VALUES (1)');connection.commit()
            with self.assertRaises(m.Refusal):m.snapshot_public_rows(body,owner,review,{'directory':str(parent)},maker)
            connection.close()

    def test_stage_rejects_foreign_offer_bid_funding_and_identity(self):
        body,_=fixture();case=current_case(body,('WowForLtc','Taker','Leader','Follower'));checked=m.validate_candidate(body,COLUMNS,150)
        rows,summary,offer,bid=current_rows(body,case,'new_sent_bid')
        mutations=[lambda r:r['offers'][-1].update(amount_from=1),lambda r:r['xmr_offers'][-1].update(a_fee_rate=1),
            lambda r:r['bids'][-1].update(state=8),lambda r:r['xmr_swaps'][-1].update(a_lock_tx_id='a'*64),
            lambda r:r['transactions'].append(copy.deepcopy(r['transactions'][0])),
            lambda r:r['smsgaddresses'].append(row('smsgaddresses',addr='foreign',pubkey='a'*66,use_type=4,active_ind=1))]
        for mutate in mutations:
            changed=copy.deepcopy(rows);mutate(changed)
            with self.assertRaises(m.Refusal):m.assert_stage(checked,changed,summary,case,'new_sent_bid',offer,bid,now=150)
        with self.assertRaises(m.Refusal):m.assert_stage(checked,rows,summary,case,'new_sent_bid',offer,'d'*56,now=150)

    def test_default_closed_refuses_before_source_or_reference_reads(self):
        with patch.object(m, 'owner', side_effect=AssertionError('owner read')):
            for value in ('a' * 64, None, '0' * 64):
                with self.assertRaises(m.Refusal): m.load_for_successor(value)

    def test_exact_completed_rows_are_observations_without_next_trade_authority(self):
        for reverse in (False, True):
            body, summary = fixture(reverse)
            checked = m.validate_candidate(body, COLUMNS, 150)
            result = m.assert_unchanged_quiet(checked, body['rows'], summary, QUIET)
            self.assertTrue(result['baseline_preserved'])
            self.assertFalse(result['next_trade_admitted'])
            self.assertFalse(result['financial_authority'])
            checked['rows']['bids'][0]['state'] = 1
            self.assertEqual(body['rows']['bids'][0]['state'], 8)

    def test_third_role_preserves_both_exact_completed_case_inventories(self):
        body,_=fixture();second,_=fixture(True)
        replacements={'1'*64:'9'*64,'2'*64:'a1'*32,'3'*56:'a2'*28,'4'*56:'a3'*28}
        replacements.update({str(i)*64:('b'+str(i))*32 for i in range(5,9)})
        def changed(value):
            if isinstance(value,dict):return {key:changed(item)for key,item in value.items()}
            if isinstance(value,list):return [changed(item)for item in value]
            return replacements.get(value,value)if isinstance(value,str)else value
        old=changed(second['prior'][0]);old_rows=changed(second['rows'])
        body['prior'].append(old)
        for table in COLUMNS:body['rows'][table]+=old_rows[table]
        case=current_case(body,('WowForLtc','Maker','Follower','Leader'))
        checked=m.validate_candidate(body,COLUMNS,150);rows,summary,offer,bid=current_rows(body,case,'accept')
        self.assertTrue(m.assert_stage(checked,rows,summary,case,'accept',offer,bid,now=150)['baseline_preserved'])
        rows['bids']=[value for value in rows['bids']if value['bid_id']!=body['prior'][0]['bid_id']]
        with self.assertRaises(m.Refusal):m.assert_stage(checked,rows,summary,case,'accept',offer,bid,now=150)

    def test_external_receipt_bytes_are_preserved_but_duplicate_json_refuses(self):
        with tempfile.TemporaryDirectory() as directory:
            file=Path(directory).resolve()/'public.json';file.write_bytes(b'{"kind": "fictional"}\n')
            ref={'path':str(file),'sha256':hashlib.sha256(file.read_bytes()).hexdigest()}
            self.assertEqual(m.checked_value(h,ref),{'kind':'fictional'})
            with self.assertRaises(m.Refusal):m.checked_value(h,ref,canonical_required=True)
            file.write_bytes(b'{"kind":"first","kind":"second"}')
            ref['sha256']=hashlib.sha256(file.read_bytes()).hexdigest()
            with self.assertRaises(m.Refusal):m.checked_value(h,ref)

    def test_reverse_bid_still_stores_script_chain_ltc_then_wow(self):
        body, _ = fixture(True)
        body['rows']['bids'][0].update(amount=2000, amount_to=1000)
        with self.assertRaises(m.Refusal): m.validate_candidate(body, COLUMNS, 150)

    def test_nonterminal_unknown_or_foreign_history_refuses(self):
        mutations = [lambda b: b['rows']['bids'][0].update(state=7),
                     lambda b: b['rows']['bids'][0].update(in_progress=1),
                     lambda b: b['rows']['bids'][0].update(was_sent=1),
                     lambda b: b['rows']['transactions'][0].update(txid='f' * 64),
                     lambda b: b['rows']['transactions'][0].update(bid_id='f' * 56),
                     lambda b: b['rows']['offers'].append(copy.deepcopy(b['rows']['offers'][0])),
                     lambda b: b['rows']['offers'][0].update(unreviewed='field'),
                     lambda b: b['prior'].append(copy.deepcopy(b['prior'][0]))]
        for change in mutations:
            body, _ = fixture(); change(body)
            with self.subTest(change=change), self.assertRaises(m.Refusal):
                m.validate_candidate(body, COLUMNS, 150)

    def test_deleted_or_modified_rows_and_unknown_or_active_summary_refuse(self):
        body, summary = fixture(); checked = m.validate_candidate(body, COLUMNS, 150)
        for observed in ({**body['rows'], 'transactions': []}, {**body['rows'], 'bids': []}):
            with self.assertRaises(m.Refusal): m.assert_unchanged_quiet(checked, observed, summary, QUIET)
        for changed in (summary | {'num_swapping': 1}, summary | {'num_watched_outputs': None},
                        summary | {'num_sent_bids': 1}, summary | {'network': 'testnet'}):
            with self.assertRaises(m.Refusal): m.assert_unchanged_quiet(checked, body['rows'], changed, QUIET)

    def test_lifetime_role_profile_and_same_case_substitution_refuse(self):
        for change in (lambda b: b.update(valid_until=149),
                       lambda b: b['successor'].update(case_id=b['prior'][0]['case_id']),
                       lambda b: b['successor'].update(stock_role='Leader'),
                       lambda b: b['stock'].update(peer='peer-a'),
                       lambda b: b['stock']['profile_node'].update(inode='02')):
            body, _ = fixture(); change(body)
            with self.assertRaises(m.Refusal): m.validate_candidate(body, COLUMNS, 150)

    def test_exact_selected_body_and_independent_review_bind_every_retained_reference(self):
        body, _ = fixture()
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory).resolve()
            root = home / 'Build/smirk-stock-completed-history-20261109' / body['successor']['case_id']
            root.mkdir(parents=True)
            def public(name, value):
                path = root / name; path.write_bytes(m.canonical(value))
                return {'path': str(path), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest()}
            evidence = root / 'evidence.json'
            ref = public('evidence.json', {'kind': 'fictional-public-evidence'})
            body['stock']['initial_inventory'] = ref; body['quiet_inventory'] = ref
            old = body['prior'][0]; case = {key: old[key] for key in ('case_id', 'review_id', 'direction', 'stock_side', 'stock_role', 'native_role', 'network', 'protocol', 'ltc_atoms', 'wow_atoms')}
            case.update(peer='peer-b', directory=str(root / 'old-case'), ltc_address_sha256=body['stock']['ltc_address_sha256'], wow_address_sha256=body['stock']['wow_address_sha256'])
            sources = {'stock_plan_sha256': body['stock']['plan_sha256']}
            original = {'schema': 4, 'sources': sources, 'case': case,
                        'action': {'operation': 'accept', 'offer_id': old['offer_id'], 'bid_id': old['bid_id']}}
            controller_ref = public('controller.json', original)
            plan_ref = public('case-plan.json', {'schema': 3, 'kind': 'ordinary-stock-operation',
                               'controller': controller_ref, 'nativeFacts': ref, 'valid_until': 190})
            old_dir = root / 'old-case'; old_dir.mkdir()
            receipt_path = old_dir / 'accept.receipt.json'
            receipt_path.write_bytes(m.canonical({'schema': 1, 'operation': 'accept',
                 'state': 'unverified_stock_acknowledgement', 'offer_id': old['offer_id'], 'bid_id': old['bid_id'],
                 'case_sha256': hashlib.sha256(m.canonical({'case': case, 'sources': sources})).hexdigest()}))
            old['evidence'] = {'case_review': plan_ref,
                 'stock_completion': {'path': str(receipt_path), 'sha256': hashlib.sha256(receipt_path.read_bytes()).hexdigest()},
                 'ltc_settlement': public('ltc.json', {'kind': 'fictional-ltc-projection'}),
                 'wow_settlement': public('wow.json', {'kind': 'fictional-wow-projection'}),
                 'campaign_snapshot': public('campaign.json', {'kind': 'fictional-retained-campaign'})}
            references = [ref, ref] + [old['evidence'][key] for key in sorted(old['evidence'])]
            baseline = root / 'baseline.json'; baseline.write_bytes(m.canonical(body))
            body_sha = hashlib.sha256(baseline.read_bytes()).hexdigest()
            review = root / 'independent-review.json'
            review.write_bytes(m.canonical({'schema': 1, 'kind': 'independent-ordinary-stock-completed-history-review',
                'baseline_sha256': body_sha, 'decision': 'accept-exact-baseline-for-successor',
                'evidence_sha256': hashlib.sha256(m.canonical(references)).hexdigest(),
                'limitations': ['Fictional unit model, no settlement or financial authority.']}))
            selection = ({'case_id': body['successor']['case_id'], 'baseline_sha256': body_sha,
                          'independent_review_sha256': hashlib.sha256(review.read_bytes()).hexdigest()},)
            with patch.object(m, 'PUBLIC_CASE_HISTORY_ADMISSIONS', selection), patch.object(m.Path, 'home', return_value=home):
                loaded, quiet = m.load_for_successor(body['successor']['case_id'], now=150)
                self.assertEqual(loaded, body); self.assertEqual(quiet, QUIET)
                for mutate in (lambda candidate:candidate['prior'][0].update(review_id='f'*64),
                               lambda candidate:candidate['prior'][0].update(bid_id='f'*56),
                               lambda candidate:candidate['prior'][0].update(ltc_atoms='999'),
                               lambda candidate:candidate['stock'].update(wow_address_sha256='f'*64)):
                    altered=copy.deepcopy(body);mutate(altered)
                    with self.assertRaises(m.Refusal):m.verify_completed_evidence(h,altered)
                evidence.write_bytes(m.canonical({'kind': 'changed-fictional-evidence'}))
                with self.assertRaises(m.Refusal) as caught: m.load_for_successor(body['successor']['case_id'], now=150)
                self.assertEqual(str(caught.exception), 'history_reference_changed')

    def test_unselected_successor_and_duplicate_selection_refuse_before_references(self):
        entry = {'case_id': 'a' * 64, 'baseline_sha256': 'b' * 64, 'independent_review_sha256': 'c' * 64}
        for selection, requested in (((entry,), 'd' * 64), ((entry, entry), 'a' * 64)):
            with patch.object(m, 'PUBLIC_CASE_HISTORY_ADMISSIONS', selection), \
                    patch.object(m, 'owner', side_effect=AssertionError('references opened')):
                with self.assertRaises(m.Refusal): m.load_for_successor(requested)

    def test_three_prior_roles_bind_exact_rows_before_forward_maker_take(self):
        bodies = [fixture(False)[0], fixture(True)[0], fixture(False)[0]]
        roles = [('LtcForWow','Maker','Leader','Follower'), ('WowForLtc','Taker','Leader','Follower'),
                 ('WowForLtc','Maker','Follower','Leader')]
        combined, _ = fixture()
        combined['prior'] = []
        combined['rows'] = {name: [] for name in COLUMNS}
        for index, (source, role) in enumerate(zip(bodies, roles)):
            old = source['prior'][0]
            old.update(dict(zip(('direction','stock_side','stock_role','native_role'), role)))
            old['case_id'], old['review_id'] = str(index+1)*64, str(index+4)*64
            old['offer_id'], old['bid_id'] = '123'[index]*56, '456'[index]*56
            for name in ('ltc_lock','ltc_redeem','wow_lock','wow_claim'):
                old['transactions'][name] = hashlib.sha256((str(index)+name).encode()).hexdigest()
            rows = {name: [] for name in COLUMNS}
            rows['offers'] = [row('offers', offer_id=old['offer_id'])]
            rows['xmr_offers'] = [row('xmr_offers', offer_id=old['offer_id'])]
            rows['sentoffers'] = [row('sentoffers', offer_id=old['offer_id'])] if role[1]=='Maker' else []
            rows['bids'] = [row('bids', bid_id=old['bid_id'], offer_id=old['offer_id'], state=8, in_progress=0,
                                amount=1000, amount_to=2000, was_sent=int(role[1]=='Taker'), was_received=int(role[1]=='Maker'))]
            rows['xmr_swaps'] = [row('xmr_swaps', bid_id=old['bid_id'])]
            rows['transactions'] = [row('transactions', bid_id=old['bid_id'], tx_type=7, txid=old['transactions']['ltc_lock'], vout=0, spend_txid=old['transactions']['ltc_redeem'])]
            combined['prior'].append(old)
            for name in COLUMNS: combined['rows'][name].extend(rows[name])
        case = current_case(combined, ('LtcForWow','Taker','Follower','Leader'))
        checked = m.validate_candidate(combined, COLUMNS, 150)
        for stage in ('new_offer', 'new_sent_bid'):
            rows, summary, offer, bid = current_rows(combined, case, stage)
            result = m.assert_stage(checked, rows, summary, case, stage, offer, bid, now=150)
            self.assertTrue(result['baseline_preserved'])
            self.assertFalse(result['financial_authority'])
            bad = copy.deepcopy(rows); bad['bids'][0]['state'] = 7
            with self.assertRaises(m.Refusal): m.assert_stage(checked, bad, summary, case, stage, offer, bid, now=150)
            bad = copy.deepcopy(rows); bad['transactions'].append(row('transactions', bid_id='1'*56))
            with self.assertRaises(m.Refusal): m.assert_stage(checked, bad, summary, case, stage, offer, bid, now=150)
        for mutation in (lambda value: value['prior'][2].update(offer_id=value['prior'][0]['offer_id']),
                         lambda value: value['prior'][2]['transactions'].update(wow_lock=value['prior'][0]['transactions']['wow_lock']),
                         lambda value: value['prior'].append(copy.deepcopy(value['prior'][0]))):
            bad = copy.deepcopy(combined); mutation(bad)
            with self.assertRaises(m.Refusal): m.validate_candidate(bad, COLUMNS, 150)

    def test_planning_bound_admits_exact_topologies_without_future_credit(self):
        for topology in (m.LEGACY_CELLS, m.CELLS):
            with self.subTest(topology=sorted(topology)):
                cases = [dict(zip(('direction', 'stock_side', 'stock_role', 'native_role'), role)) |
                         {'network': 'mainnet', 'protocol': 7, 'ltc_atoms': '1000', 'wow_atoms': '2000',
                          'ltc_fee_reserve_atoms': '10', 'wow_fee_reserve_atoms': '20'} for role in topology]
                original = copy.deepcopy(cases); result = m.conservative_topology_needs(cases)
                self.assertEqual(result['initial_ltc_atoms'], str(sum(10 + (1000 if c['stock_role'] == 'Leader' else 0) for c in cases)))
                self.assertEqual(result['initial_wow_atoms'], str(sum(2020 for c in cases if c['stock_role'] == 'Follower')))
                self.assertEqual(result['potential_gross_ltc_inflow_atoms'], str(sum(int(c['ltc_atoms']) for c in cases if c['stock_role']=='Follower')))
                self.assertEqual(result['potential_gross_wow_inflow_atoms'], str(sum(int(c['wow_atoms']) for c in cases if c['stock_role']=='Leader')))
                self.assertFalse(result['future_receipts_counted']); self.assertFalse(result['maturity_verified'])
                self.assertFalse(result['budget_verified']); self.assertFalse(result['financial_authority'])
                self.assertEqual(cases, original)
                # Both admitted topologies require this legacy leader role, regardless of iteration order.
                required = next(c for c in cases if (c['direction'], c['stock_side']) == ('LtcForWow', 'Maker'))
                incomplete = [c for c in cases if c is not required]
                duplicate = cases + [copy.deepcopy(cases[0])]
                unsupported = copy.deepcopy(cases)
                unsupported[0]['native_role'] = unsupported[0]['stock_role']
                for changed in (incomplete, duplicate, unsupported):
                    with self.assertRaises(m.Refusal): m.conservative_topology_needs(changed)


if __name__ == '__main__': unittest.main()
