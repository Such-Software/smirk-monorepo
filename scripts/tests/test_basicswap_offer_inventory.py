#!/usr/bin/env python3
"""Disposable public SQL and inert transports, never real profiles or wallets."""
import copy
import ast
import atexit
import hashlib
from datetime import datetime, timezone
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
ORIGINAL_SOURCE = Path(__file__).resolve().parents[1] / 'observe-basicswap-offer-inventory.py'
REFERENCE = None
if '--reference' in sys.argv:
    n = sys.argv.index('--reference')
    if n + 1 == len(sys.argv): raise SystemExit('explicit pinned reference required')
    REFERENCE = Path(sys.argv[n + 1]).resolve(); del sys.argv[n:n + 2]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    obj = importlib.util.module_from_spec(spec); spec.loader.exec_module(obj); return obj


# One disposable public source family. Operational originals are never rewritten.
MEMBERS = ('scripts/observe-basicswap-offer-inventory.py',
           'scripts/observe-basicswap-quiet-inventory.py',
           'scripts/control-basicswap-stock-taker.py',
           'scripts/observe-basicswap-wallet-inventory.py',
           'scripts/retire-basicswap-unstarted-case.py',
           'scripts/control-basicswap-stock-maker.py',
           'scripts/verify-basicswap-completed-history.py',
           'scripts/verify-basicswap-case-history.py',
           'scripts/lib/basicswap-electrum-inventory.py',
           'scripts/lib/basicswap-validation-fence.py',
           'packages/e2e/fixtures/basicswap-ltc-reconciliation.py')


def with_digest_literals(raw, replacements):
    original = ast.parse(raw)
    literals = {}
    for name in replacements:
        assignments = [node for node in original.body if isinstance(node, ast.Assign)
                       and any(isinstance(target, ast.Name) and target.id == name for target in node.targets)]
        if len(assignments) != 1 or not isinstance(assignments[0].value, ast.Constant) or type(assignments[0].value.value) is not str:
            raise AssertionError('one explicit digest literal is required')
        literals[name] = assignments[0].value
    lines = raw.splitlines(keepends=True)
    edits = []
    for name, node in literals.items():
        start = sum(map(len, lines[:node.lineno - 1])) + node.col_offset
        end = sum(map(len, lines[:node.end_lineno - 1])) + node.end_col_offset
        old = raw[start:end]
        if len(old) != 66 or old[:1] not in (b"'", b'"') or old[-1:] != old[:1]:
            raise AssertionError('canonical source digest literal required')
        edits.append((start, end, old[:1] + replacements[name].encode('ascii') + old[-1:]))
    changed = raw
    for start, end, value in sorted(edits, reverse=True):
        changed = changed[:start] + value + changed[end:]
    restored = ast.parse(changed)
    for name, old in literals.items():
        assignment = next(node for node in restored.body if isinstance(node, ast.Assign)
                          and any(isinstance(target, ast.Name) and target.id == name for target in node.targets))
        assignment.value.value = old.value
    if ast.dump(restored) != ast.dump(original):
        raise AssertionError('public fixture changed another source node')
    return changed


def public_fixture_family():
    # The actual strict readers reject world-writable temporary ancestors.
    owned = tempfile.TemporaryDirectory(prefix='.ci14314-public-', dir=ORIGINAL_SOURCE.parents[1])
    root = Path(owned.name).resolve()
    atexit.register(owned.cleanup)
    try:
        raw = {name: (ORIGINAL_SOURCE.parents[1] / name).read_bytes() for name in MEMBERS}
        helper_name='smirk_historical_stock_fixture'
        if helper_name not in sys.modules:
            helper_spec=importlib.util.spec_from_file_location(helper_name,Path(__file__).with_name('historical_stock_fixture.py'))
            helper=importlib.util.module_from_spec(helper_spec);sys.modules[helper_name]=helper;helper_spec.loader.exec_module(helper)
        for name in ('scripts/control-basicswap-stock-maker.py','scripts/control-basicswap-stock-taker.py','scripts/retire-basicswap-unstarted-case.py'):
            raw[name]=sys.modules[helper_name].historical_source(name).read_bytes()
        generated = dict(raw)
        generated['scripts/observe-basicswap-offer-inventory.py'] = with_digest_literals(
            raw['scripts/observe-basicswap-offer-inventory.py'],
            {'INVENTORY_SHA': hashlib.sha256(raw['scripts/observe-basicswap-wallet-inventory.py']).hexdigest()})
        generated['scripts/observe-basicswap-quiet-inventory.py'] = with_digest_literals(
            raw['scripts/observe-basicswap-quiet-inventory.py'],
            {'EVENT_SHA': hashlib.sha256(generated['scripts/observe-basicswap-offer-inventory.py']).hexdigest()})
        generated['scripts/control-basicswap-stock-taker.py'] = with_digest_literals(
            raw['scripts/control-basicswap-stock-taker.py'],
            {'EVENT_SHA': hashlib.sha256(generated['scripts/observe-basicswap-offer-inventory.py']).hexdigest(),
             'QUIET_SHA': hashlib.sha256(generated['scripts/observe-basicswap-quiet-inventory.py']).hexdigest()})
        for name, data in generated.items():
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            with path.open('xb') as stream:stream.write(data)
            path.chmod(0o600)
        return owned, root, raw, generated
    except BaseException:
        owned.cleanup()
        raise


FAMILY, FAMILY_ROOT, ORIGINAL_BYTES, FIXTURE_BYTES = public_fixture_family()
def fixture_source(name):
    if name not in MEMBERS:raise AssertionError('unknown public fixture member')
    return FAMILY_ROOT / name


SOURCE = fixture_source('scripts/observe-basicswap-offer-inventory.py')
e = load('event_inventory', SOURCE)
f = load('event_history_fixture', ORIGINAL_SOURCE.parent / 'tests/test_basicswap_completed_history.py')
w = load('event_wallet_fixture', ORIGINAL_SOURCE.parent / 'tests/test_basicswap_wallet_inventory.py')
tf = load('event_taker_fixture', ORIGINAL_SOURCE.parent / 'tests/test_basicswap_stock_taker.py')
# This private fixture namespace uses the same generated loader and referenced bytes.
tf.SOURCE = fixture_source('scripts/control-basicswap-stock-taker.py')
tf.t = load('event_taker_current_fixture', tf.SOURCE)
CANARY = 'PRIVATE_EVENT_CANARY_NEVER_PROJECT'


class CurrentDependencyLoaderTests(unittest.TestCase):
    def test_public_family_preserves_all_non_digest_source_and_original_refusal(self):
        changed = {'scripts/observe-basicswap-offer-inventory.py': ('INVENTORY_SHA',),
                   'scripts/observe-basicswap-quiet-inventory.py': ('EVENT_SHA',),
                   'scripts/control-basicswap-stock-taker.py': ('EVENT_SHA', 'QUIET_SHA')}
        for name in MEMBERS:
            actual = fixture_source(name).read_bytes()
            self.assertEqual(actual, FIXTURE_BYTES[name])
            if name not in changed:self.assertEqual(actual, ORIGINAL_BYTES[name])
            else:
                original = ast.parse(ORIGINAL_BYTES[name])
                current = ast.parse(actual)
                for field in changed[name]:
                    before = next(node.value for node in original.body if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == field for t in node.targets))
                    after = next(node.value for node in current.body if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == field for t in node.targets))
                    after.value = before.value
                self.assertEqual(ast.dump(current), ast.dump(original))
        self.assertEqual(e.__file__, str(SOURCE))
        with self.assertRaises(SystemExit):load('unmodified_historical_offer', ORIGINAL_SOURCE)

    def test_actual_quiet_stable_reader_hashes_the_executed_fixture_bytes(self):
        quiet = load('current_public_quiet_reader', fixture_source('scripts/observe-basicswap-quiet-inventory.py'))
        with tempfile.TemporaryDirectory(dir=FAMILY_ROOT) as temporary:
            root=Path(temporary).resolve();source=root/'public.py';marker=root/'must-not-execute'
            source.write_text('public_value = 1\n');source.chmod(0o600)
            expected=hashlib.sha256(source.read_bytes()).hexdigest()
            self.assertEqual(quiet.source(source,expected,'stable_public_fixture').public_value,1)
            source.write_text('from pathlib import Path\nPath('+repr(str(marker))+').touch()\n')
            with self.assertRaises(SystemExit):quiet.source(source,expected,'changed_stable_fixture')
            self.assertFalse(marker.exists())

    def test_actual_loader_refuses_dependency_mutation_before_execution(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve();source=root/'public.py';marker=root/'must-not-execute'
            source.write_text('public_value = 1\n');expected=hashlib.sha256(source.read_bytes()).hexdigest()
            self.assertEqual(e.load(source,expected,'matching_public_fixture').public_value,1)
            source.write_text('from pathlib import Path\nPath('+repr(str(marker))+').touch()\n')
            with self.assertRaises(SystemExit):e.load(source,expected,'mutated_public_fixture')
            self.assertFalse(marker.exists())


class OfferEventTests(unittest.TestCase):
    def setUp(self):
        self.fx = f.HistoryTests('test_exact_old_rows_survive_all_stages'); self.fx.setUp()
        self.addCleanup(self.fx.doCleanups); self.addCleanup(self.fx.tearDown)
        self.enterContext(patch.object(e, 'h', f.h))
        self.home, self.now, self.b = self.fx.home, self.fx.now, self.fx.baseline
        self.context = {'baseline': self.b, 'case': {'case_id': f.CASE, 'review_id': f.REVIEW,
                        'ltc_atoms': '60000', 'wow_atoms': '50000000000'}, 'original': self.b.original,
                        'peers': self.b.review['peers'], 'plan': {'directory': str(self.b.stock_directory), 'electrum': {}}}
        self.addresses, self.mains, self.deposits = {}, {}, {}
        for n, peer in enumerate(e.PEERS):
            self.addresses[peer] = w.address(bytes([n + 1]) * 20)
            self.mains[peer], self.deposits[peer] = ('W' if n == 0 else 'X') * 97, ('Y' if n == 0 else 'Z') * 97
            self.context['peers'][peer]['ltc_address_sha256'] = e.sha(self.addresses[peer].encode())
            self.context['peers'][peer]['wow_address_sha256'] = e.sha(self.deposits[peer].encode())
        self.write = tf.write_public
        binary = self.write(self.home / 'native.bin', {'synthetic': 'public binary'})
        metadata = self.write(self.home / 'metadata.bin', {'synthetic': 'public metadata tool'})
        identity = dict(self.b.review['peers']['peer-a']['engine'])
        identity.update(executable=binary['path'], executable_sha256=binary['sha256'], pid=999999)
        self.review = {'schema': 1, 'operation': 'observe_unbid_offer_inventory', 'self_sha256': e.sha(SOURCE.read_bytes()),
          'reviewed_at': self.now - 1, 'valid_until': self.now + 3600, 'completed': self.fx.refs, 'successor': self.fx.successor,
          'context': self.fx.context, 'publication': self.write(self.home / 'publication.json',
            {'caseId': f.CASE, 'reviewId': f.REVIEW, 'offerId': f.OFFER, 'side': 'maker', 'control': 'authoring',
             'give': {'assetId': 'ltc', 'atoms': '60000'}, 'receive': {'assetId': 'wow', 'atoms': '50000000000'},
             'backend': self.b.profile['mandate']['backend_base_url'], 'walletFingerprint': self.b.profile['walletFingerprint']}),
          'native': {'process': self.write(self.home / 'native-process.json', {'pid': identity['pid'], 'case_id': f.CASE,
             'review_id': f.REVIEW, 'binary_sha256': binary['sha256'], 'automatic_retry': False, 'engine_stopped': False,
             'at': datetime.fromtimestamp(self.now - 10, timezone.utc).isoformat()}), 'identity': identity, 'binary': binary,
             'metadata': metadata, 'author_executables': [binary], 'production_app_exclusion': None},
          'identities': {peer: {'wow_main_address_sha256': e.sha(self.mains[peer].encode()),
             'ltc_required_address_sha256s': [e.sha(self.addresses[peer].encode())]} for peer in e.PEERS},
          'policy': {'max_wow_scan_lag': 0, 'max_observation_span_seconds': 90},
          'operator': dict.fromkeys(('exclusive_maintenance', 'native_acceptance_withheld', 'no_other_case_authoring', 'known_inventory_scope_only'), True)}
        reservations = [{'intent': {'intentId': coin, 'asset': coin, 'caseId': f.CASE,
                         'amount': self.context['case'][coin.lower() + '_atoms'], 'maxSourceFee': '1000'}} for coin in e.ASSETS]
        self.review['campaign_snapshot'] = self.write(self.home / 'campaign.json', {'snapshot': {'campaign': {'network': 'mainnet', 'caps': e.i.CAPS},
          'reservations': reservations, 'cumulativeReserved': {coin: str(int(self.context['case'][coin.lower() + '_atoms']) + 1000) for coin in e.ASSETS}}})
        self.context['campaign'] = e.i.campaign_projection(e.i.read_ref(self.review['campaign_snapshot']), self.context['case'])
        self.context['review'] = self.review
        self.ref = self.write(self.home / 'event-review.json', self.review)

    def connection(self, peer='peer-a', actual=False):
        c = sqlite3.connect(':memory:')
        if actual:
            create_db_(c, None)
            c.executemany('INSERT INTO kv_int(key,value) VALUES(?,?)', [('db_version',40),('db_data_version',10)])
        else:
            c.close(); c = f.f.connection_fixture()
            c.executescript('CREATE TABLE kv_string(key,value);CREATE TABLE wallet_addresses(record_id,coin_type,derivation_index,is_internal,address,scripthash,private_secret);CREATE TABLE wallet_locked_utxos(coin_type,txid,vout);CREATE TABLE wallet_pending_txs(coin_type,txid,confirmed_at);')
        for table, rows in self.fx.rows(peer).items():
            for row in rows:
                c.execute('INSERT INTO ' + table + '(' + ','.join(row) + ') VALUES(' + ','.join('?' for _ in row) + ')', tuple(row.values()))
        c.executemany('INSERT INTO kv_string(key,value) VALUES(?,?)', [('main_wallet_addr_wownero', self.mains[peer]), ('receive_addr_wownero', self.deposits[peer]), ('PRIVATE', CANARY)])
        script = e.i.p2wpkh_script(self.addresses[peer])
        c.execute('INSERT INTO wallet_addresses(record_id,coin_type,derivation_index,is_internal,address,scripthash) VALUES(1,3,0,0,?,?)', (self.addresses[peer], e.i.hashlib.sha256(script).digest()[::-1].hex()))
        c.execute('INSERT INTO wallet_pending_txs(coin_type,txid,confirmed_at) VALUES(3,?,0)', ('a'*64,))
        return c

    def test_project_actual_current_offer_and_pending_ids_only(self):
        for peer in e.PEERS:
            c = self.connection(peer)
            try:
                snap = e.project_database(c, self.context, self.review, peer, self.now)
                self.assertEqual(snap['pending'], [('a'*64,0)])
                self.assertEqual(snap['ltc_deposit']['address_sha256'], self.context['peers'][peer]['ltc_address_sha256'])
                self.assertTrue(snap['history']['baseline_preserved'])
                self.assertNotIn(CANARY, repr(snap))
                with self.assertRaises(sqlite3.DatabaseError): c.execute('SELECT private_secret FROM wallet_addresses').fetchall()
                with self.assertRaises(sqlite3.DatabaseError): c.execute('UPDATE wallet_pending_txs SET confirmed_at=1')
            finally: c.close()

    def test_new_bid_foreign_offer_and_inactive_work_refuse(self):
        for query, args in [('INSERT INTO actions(private_secret) VALUES(?)',(CANARY,)),
                            ('UPDATE bids SET state=5',()), ('UPDATE xmr_offers SET a_fee_rate=501 WHERE offer_id=?',(f.OFFER,)),
                            ('UPDATE offers SET offer_id=? WHERE offer_id=?',('f'*56,f.OFFER))]:
            c = self.connection(); c.execute(query,args)
            try:
                with self.assertRaises(e.h.Refusal): e.project_database(c,self.context,self.review,'peer-a',self.now)
            finally:c.close()

    def test_archive_pending_work_cause_survives_exact_module_boundary(self):
        c=self.connection();c.execute('INSERT INTO actions(private_secret) VALUES(?)',(CANARY,))
        try:
            with self.assertRaises(self.b.archive.Refusal) as direct:self.b.archive.public_rows(c)
            expected=self.b.archive.m.cause(direct.exception)
            with self.assertRaises(e.h.Refusal) as projected:e.project_database(c,self.context,self.review,'peer-a',self.now)
            self.assertEqual(e.public_cause(projected.exception),expected)
            self.assertNotIn(CANARY,e.public_cause(projected.exception))
        finally:c.close()

    def test_summary_preserves_counts_and_allows_only_exact_current_offer(self):
        c=self.connection(); snap=e.project_database(c,self.context,self.review,'peer-a',self.now); c.close()
        summary=snap['history']['historical_counts'] | {key:0 for key in e.i.QUIET} | {'network':'mainnet','num_network_offers':1,'num_sent_active_offers':1}
        summary['num_sent_offers']+=1
        e.summary(summary,'peer-a',snap['history'])
        for key in ('num_swapping','num_watched_outputs','num_recv_active_bids','num_available_bids'):
            with self.assertRaises(e.m.Refusal):e.summary(summary | {key:1},'peer-a',snap['history'])

    def test_review_default_has_no_probe_and_requires_cooperative_scope(self):
        with patch.object(e.h,'load_completed',return_value=self.b), patch.object(e,'observe') as observe, patch.object(e,'snapshot') as sql, patch.object(e.subprocess,'run') as process:
            value=e.run(['--review',self.ref['path']])
            self.assertFalse(value['network_requested']);self.assertFalse(value['database_read'])
            observe.assert_not_called();sql.assert_not_called();process.assert_not_called()
            bad=copy.deepcopy(self.review);bad['operator']['native_acceptance_withheld']=False
            with self.assertRaises(e.m.Refusal):e.validate(bad,self.home,self.now,baseline=self.b)

    def test_native_exact_lifetime_image_and_extra_author_refuse(self):
        expected=self.review['native']['identity']; raw=e.canonical({k:v for k,v in expected.items() if k!='executable_sha256'})
        with patch.object(e.subprocess,'run',return_value=SimpleNamespace(returncode=0,stdout=raw)):
            e.native_guard(self.review,self.review['native']['metadata']['path'],[expected['executable']])
            for paths in ([],[expected['executable']]*2,[expected['executable'],'/other/smirk-local-swap-enroll']):
                with self.assertRaises(e.m.Refusal):e.native_guard(self.review,self.review['native']['metadata']['path'],paths)
        changed=json.loads(raw);changed['started_micros']+=1
        with patch.object(e.subprocess,'run',return_value=SimpleNamespace(returncode=0,stdout=e.canonical(changed))),self.assertRaises(e.m.Refusal):
            e.native_guard(self.review,self.review['native']['metadata']['path'],[expected['executable']])

    def test_original_owner_change_during_slow_guard_refuses_before_collection(self):
        calls=[];alive=[True]
        def checked(*args,**kwargs):
            calls.append('validation')
            if len(calls)>1:alive[0]=False
            return self.context
        def owner_check():
            if not alive[0]:raise e.m.Refusal('reviewed_peer_lifetime_changed')
        owners={peer:SimpleNamespace(check=owner_check,metadata=self.review['native']['metadata']['path']) for peer in e.PEERS}
        with patch.object(e.sys,'platform','darwin'),patch.object(e.resource,'getrlimit',return_value=(0,0)), \
             patch.object(e,'validate',side_effect=checked),patch.object(e,'native_guard'), \
             patch.object(e.i,'prepare_runtime',return_value=(owners,{})),patch.object(e,'collect') as collect:
            with self.assertRaises(e.m.Refusal):e.observe(self.review,self.context,self.ref['sha256'],self.home)
        collect.assert_not_called()
        self.assertFalse(e.event_path(self.home,f.CASE,self.ref['sha256']).exists())

    def test_metadata_mismatch_refuses_before_execution(self):
        with patch.object(e.subprocess,'run') as execute, self.assertRaises(e.m.Refusal):
            e.native_guard(self.review,'/unreviewed/metadata',[])
        execute.assert_not_called()

    def collect(self, fail=False, change=False):
        snaps={}
        for peer in e.PEERS:
            c=self.connection(peer);snaps[peer]=e.project_database(c,self.context,self.review,peer,self.now);c.close()
        owners={peer:SimpleNamespace(check=lambda:None) for peer in e.PEERS}
        slot=e.Slot(self.home,f.CASE,self.ref['sha256']);self.addCleanup(slot.close)
        calls=[]
        def request(peer,path):
            calls.append((peer,path))
            if path=='/json':
                v=snaps[peer]['history']['historical_counts'] | {key:0 for key in e.i.QUIET} | {'network':'mainnet','num_network_offers':1,'num_sent_active_offers':int(peer=='peer-a')}
                v['num_sent_offers']+=int(peer=='peer-a');return v
            self.assertTrue((slot.path/(peer+'.intent.json')).exists())
            if fail:raise TimeoutError(CANARY)
            return {'main_address':self.mains[peer],'deposit_address':self.deposits[peer],'balance':'0.9955228','unconfirmed':'0','expected_seed':True,'locked':False,'connection_type':'rpc','wallet_blocks':500,'blocks':500,'known_block_count':500}
        class Client:
            def __init__(self,*args):pass
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def request(self,*args):raise AssertionError('synthetic projection replaces transport')
        def take_snapshot(*args):
            value=copy.deepcopy(snaps[args[2]])
            if change and any(path=='/json/wallets/WOW' for _,path in calls):value['snapshot_sha256']='f'*64
            return value
        def run():
            with patch.object(e.i,'ltc_projection',return_value={'known_locally_unreserved_confirmed_atoms':None,'financial_authority':False,'complete_wallet_inventory':False}):
                return e.collect(self.context,self.review,owners,{peer:lambda path,p=peer:request(p,path) for peer in e.PEERS},slot,SimpleNamespace(),lambda:None,take_snapshot,Client)
        return run,slot,calls

    def test_event_once_intent_order_and_raw_pending_unknown(self):
        run,slot,calls=self.collect(); result=run()
        self.assertFalse(result['financial_authority'])
        self.assertEqual({row['case_id'] for row in result['observations']},{f.CASE})
        for row in result['observations']:
            if row['asset']=='LTC':
                self.assertIsNone(row['known_locally_unreserved_confirmed_atoms']);self.assertEqual(row['pending_transactions'],[{'txid':'a'*64,'confirmed_at':0}])
        self.assertEqual([p for p,path in calls if path=='/json/wallets/WOW'],list(e.PEERS))
        other=e.Slot(self.home,f.CASE,self.ref['sha256'])
        with self.assertRaises(e.m.Refusal):other.unused()
        self.assertNotEqual(slot.path,e.i.Slot(self.home,f.CASE,self.ref['sha256']).path)
        self.assertNotEqual(slot.path,e.event_path(self.home,f.CASE,'e'*64))

    def test_unknown_wallet_result_or_changed_history_preserves_incomplete_event(self):
        for fail,change in ((True,False),(False,True)):
            with self.subTest(fail=fail):
                run,slot,_=self.collect(fail,change)
                with self.assertRaises((TimeoutError,e.m.Refusal)):run()
                self.assertTrue((slot.path/'intent.json').exists());self.assertTrue((slot.path/'peer-a.intent.json').exists())
                self.assertFalse((slot.path/'completion.json').exists())
                # A different reviewed event is not an automatic retry. This
                # fixture uses a distinct digest only to exercise the other fault.
                self.ref['sha256']='e'*64

    def test_retained_event_exact_scope_and_completion_not_old_alias(self):
        run,slot,_=self.collect();result=run()
        refs={'source':{'path':str(SOURCE),'sha256':e.sha(SOURCE.read_bytes())},'review':self.ref,
              'intent':self.fx.ref(slot.path/'intent.json'),'completion':self.fx.ref(slot.path/'completion.json')}
        with patch.object(e.h,'load_completed',return_value=self.b):
            out=e.retained(refs,self.review,self.b,self.home,self.now+10)
        self.assertEqual(out[3],{k:self.fx.context[k] for k in ('case_id','review_id','offer_id','bid_id')})
        changed=copy.deepcopy(self.review);changed['context']['offer_id']='f'*56
        with self.assertRaises(e.m.Refusal):e.retained(refs,changed,self.b,self.home,self.now+10)
        refs['intent']=refs['completion']
        with self.assertRaises(e.m.Refusal):e.retained(refs,self.review,self.b,self.home,self.now+10)

    def test_unknown_argument_canary_never_echoed_or_executed(self):
        result=subprocess.run([sys.executable,str(SOURCE),'--unknown-'+CANARY],capture_output=True,text=True)
        self.assertNotEqual(result.returncode,0)
        self.assertNotIn(CANARY,result.stdout+result.stderr)
        self.assertEqual(json.loads(result.stdout)['cause'],'invalid_public_arguments')

    def test_consumer_real_event_chain_and_freshness_without_old_adoption(self):
        run,slot,_=self.collect();result=run()
        # Synthetic balances, no network. The actual event metadata, intent,
        # completion and per-peer maintenance receipt validators all execute.
        for row in result['observations']:
            if row['asset']=='LTC':
                peer=row['peer'];amount='70000' if peer=='peer-a' else '0'
                row.update(source_kind='derived_public_sql_and_pinned_electrum',
                    deposit={'source_kind':'derived_wallet_address_external_index_zero','coin_type':3,
                    'derivation_index':0,'is_internal':False,'address_sha256':self.context['peers'][peer]['ltc_address_sha256']},
                    confirmed_atoms=amount,unconfirmed_delta_atoms='0',locally_reserved_atoms='0',unresolved_local_reservation_count=0,
                    pending_local_transaction_count=0,known_locally_unreserved_confirmed_atoms=amount,utxos=[],pending_transactions=[])
        refs={'source':{'path':str(SOURCE),'sha256':e.sha(SOURCE.read_bytes())},'review':self.ref,
              'intent':self.fx.ref(slot.path/'intent.json'),'completion':self.write(slot.path/'completion.json',result),'max_age_seconds':600}
        review={key:self.review[key] for key in ('completed','successor','context','publication')}
        review.update(inventory=refs,budget={'ltc_fee_reserve_atoms':'1000','wow_fee_reserve_atoms':'1000'})
        admitted=tf.t.inventory_check(review,self.b,self.home)
        self.assertEqual(admitted['observed_totals']['ltc'],70000)
        self.assertFalse(admitted['financial_authority'])
        with self.assertRaises(tf.t.Refusal):tf.t.inventory_check(review,self.b,self.home,now=time.time()+601)
        result['observations'][0]['case_id']=self.b.original['case']['case_id']
        refs['completion']=self.write(slot.path/'completion.json',result)
        with self.assertRaises(tf.t.Refusal):tf.t.inventory_check(review,self.b,self.home)

    def test_pinned_decoder_refusal_survives_projection_and_public_mapping(self):
        c=self.connection();snap=e.project_database(c,self.context,self.review,'peer-a',self.now);c.close()
        def request(method,params):
            if method=='blockchain.headers.subscribe':return {'height':100,'hex':'00'*80}
            if method=='blockchain.scripthash.get_balance':return {'confirmed':100,'unconfirmed':0}
            if method=='blockchain.scripthash.listunspent':return [{'tx_hash':'a'*64,'tx_pos':0,'value':100,'height':90}]
            return '00'*10
        with self.assertRaises(e.i.ltc.Refusal) as direct:e.i.ltc.decode_ltc('00'*10,'a'*64)
        with self.assertRaises(e.m.Refusal) as wrapped:e.i.ltc_projection(request,snap)
        self.assertEqual(e.public_cause(wrapped.exception),str(direct.exception))

    def test_retained_intent_boolean_cannot_impersonate_schema_integer(self):
        run,slot,_=self.collect();run()
        intent=json.loads((slot.path/'intent.json').read_bytes());intent['schema']=True
        refs={'source':{'path':str(SOURCE),'sha256':e.sha(SOURCE.read_bytes())},'review':self.ref,
              'intent':self.write(slot.path/'intent.json',intent),'completion':self.fx.ref(slot.path/'completion.json')}
        with self.assertRaises(e.m.Refusal):e.retained(refs,self.review,self.b,self.home,self.now+10)

    def test_public_failure_does_not_export_canary(self):
        for error in (RuntimeError(CANARY),e.m.Refusal(CANARY)):
            self.assertNotIn(CANARY,e.public_cause(error))
        try:e.need(False,'event_test_known_cause')
        except e.m.Refusal as error:self.assertEqual(e.public_cause(error),'event_test_known_cause')


class ConsumerTests(unittest.TestCase):
    def test_fresh_event_pending_is_not_old_observer_adoption(self):
        with tempfile.TemporaryDirectory() as folder:
            home=Path(folder).resolve();review,baseline=tf.fixture()
            result,observation,proof,_=tf.pending_fixture(home,review,baseline)
            for row in result['observations']:
                if row['asset']=='LTC':
                    entries=next(x for x in observation['observations'] if x['peer']==row['peer'])['pending']
                    before=copy.deepcopy(row)
                    self.assertEqual(tf.t.completed_pending_available(entries,baseline,row),int(row['confirmed_atoms']))
                    self.assertEqual(row,before);self.assertIsNone(row['known_locally_unreserved_confirmed_atoms'])
                    for bad in ([],entries*2,[{'txid':'f'*64,'confirmed_at':0}],[{'txid':entries[0]['txid'],'confirmed_at':1}]):
                        with self.assertRaises(tf.t.Refusal):tf.t.completed_pending_available(bad,baseline,row)

    def test_exact_imported_event_causes_cross_adapter_safely(self):
        ev=tf.t.event_module({'path':str(SOURCE),'sha256':tf.t.EVENT_SHA})
        def fail():ev.need(False,'event_synthetic_known_refusal')
        with self.assertRaises(tf.t.Refusal) as caught:tf.t.event_support(ev,fail)
        self.assertEqual(tf.t.public_cause(caught.exception),'event_synthetic_known_refusal')
        def private():raise ev.m.Refusal(CANARY)
        with self.assertRaises(tf.t.Refusal) as caught:tf.t.event_support(ev,private)
        self.assertNotIn(CANARY,tf.t.public_cause(caught.exception))

    def test_event_source_and_old_observer_mix_rejected(self):
        review,_=tf.fixture();review['inventory']['source']={'path':str(SOURCE),'sha256':tf.t.EVENT_SHA}
        review['inventory']['pending_reconciliation']={'source':{'path':'/public/source','sha256':'a'*64},'observation':{'path':'/public/observation','sha256':'b'*64}}
        with self.assertRaises(tf.t.Refusal):tf.t.validate(review)


if REFERENCE is not None:
    for args,expected in ((['rev-parse','HEAD'],e.m.PIN),(['status','--porcelain'],'')):
        actual=subprocess.check_output(['git','-C',str(REFERENCE),*args],stderr=subprocess.DEVNULL,timeout=5).decode().strip()
        if actual!=expected:raise SystemExit('clean pinned reference required')
    for name,digest in {'basicswap/db.py':'fba72f320f7670f8dfe35a64e490352198576dd6d1c860c0090236d5f2d80fa0','basicswap/db_wallet.py':'ec7eb5480cf6ab9b4df4b197542791218f0b2891ccc00c2ba11e65096b24d967'}.items():
        if e.sha((REFERENCE/name).read_bytes())!=digest:raise SystemExit('pinned schema source required')
    sys.path.insert(0,str(REFERENCE))
    from basicswap.db import create_db_
    class ActualReferenceTests(unittest.TestCase):
        setUp = OfferEventTests.setUp
        connection = OfferEventTests.connection
        def test_actual_schema_public_projection(self):
            for peer in e.PEERS:
                c=self.connection(peer,actual=True)
                try:
                    projected=e.project_database(c,self.context,self.review,peer,self.now)
                    self.assertEqual(projected['pending'],[('a'*64,0)])
                    self.assertTrue(projected['history']['baseline_preserved'])
                    with self.assertRaises(sqlite3.DatabaseError):c.execute('SELECT pubkey FROM wallet_addresses').fetchall()
                finally:c.close()


if __name__=='__main__':unittest.main()
