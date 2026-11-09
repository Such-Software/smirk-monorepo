"""Fundless public fixtures only. No owner profile or custody reads."""
import importlib.util
import io
import copy
from types import SimpleNamespace
from contextlib import contextmanager
import os
from pathlib import Path
import stat
import sqlite3
import sys
import tarfile
import tempfile
import time
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / 'backup-basicswap-mainnet-profile.py'
spec = importlib.util.spec_from_file_location('backup', SOURCE)
b = importlib.util.module_from_spec(spec); spec.loader.exec_module(b)
REQUIRE = '--require-crypto' in sys.argv
if REQUIRE: sys.argv.remove('--require-crypto')
try: b.cipher_module(); CRYPTO = True
except Exception: CRYPTO = False
if REQUIRE and not CRYPTO: raise SystemExit('pinned_pycryptodome_required')
PUBLIC_KEY = bytes(range(32))
CANARY = b'PUBLIC_SYNTHETIC_PRIVATE_CONTENT_CANARY'

class Fixture(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve()); self.base = Path(self.tmp.name); os.chmod(self.base,0o700)
        self.app = self.base / 'appdata'; self.app.mkdir(mode=0o700)
        self.parent = self.app / 'Smirk-stock-mainnet-PUBLIC'; self.parent.mkdir(mode=0o700)
        self.profile = self.parent/'peer-a'; self.profile.mkdir(mode=0o700)
        (self.profile/'particl').mkdir(mode=0o700)
        b.write_file(self.profile/'basicswap.json', CANARY)
        b.write_file(self.profile/'particl'/'wallet.dat', b'PUBLIC_TEST_WALLET_NOT_A_REAL_WALLET')
        (self.profile/'basicswap.log').symlink_to('/dev/null')
        (self.profile/'particl'/'core_stdout.log').symlink_to('/dev/null')
        self.recovery = self.app/'Smirk-stock-mainnet-recovery-PUBLIC'
        self.admission={'schema':1,'network':'mainnet','profile':str(self.profile),'profile_node':b.root_id(self.profile.stat()),'reviewed_never_funded':True,'wallets':{a:{'balance':'0','unconfirmed':'0','expected_seed':True} for a in ['LTC','WOW']},'activity':{'swapping':0,'sent_offers':0,'sent_bids':0},'stopped_pids':[2147483647],'stopped_pgids':[2147483647],'source_receipts':['a'*64],'observed_at':int(time.time())}
        self.ap=self.base/'admission.json'; b.write_file(self.ap,b.encoded(self.admission))
        self.context={'domain':b.DOMAIN,'network':'mainnet','backup_id':'public-fixture','review_sha256':'a'*64,'source_commit':b.PIN,'helper_sha256':b.digest(SOURCE.read_bytes()),'provider_sha256':'b'*64,'provider_path':str(SOURCE.with_name('derive-basicswap-backup-key.ts')),'salt':'c'*64,'wallet_label':'alice','wallet_fingerprint':'d'*64,'profile':str(self.profile),'profile_node':b.root_id(self.profile.stat()),'recovery_directory':str(self.recovery),'admission_sha256':b.digest(self.ap.read_bytes()),'limits':{'entries':100,'file_bytes':4096,'total_bytes':16384}}
        self.plan={'schema':1,'context':self.context,'admission_path':str(self.ap),'custody_file':str(self.base/'NEVER_READ')}
        self.pp=self.base/'plan.json'; b.write_file(self.pp,b.encoded(self.plan)); self.ph=b.digest(self.pp.read_bytes()); self.scope=b.digest(b.encoded(self.context))
    def tearDown(self): self.tmp.cleanup()
    def backup(self): return b.backup(self.plan,self.ph,self.scope,self.profile,self.recovery,self.admission,PUBLIC_KEY)
    def restore(self,key=PUBLIC_KEY): return b.restore(self.plan,self.ph,self.scope,self.profile,self.recovery,self.admission,key)
    def manifest(self):
        with b.lease(self.profile) as own: return b.collect(self.profile,self.context['limits'],own)
    def test_default_preflight_no_profile_contents_or_key(self):
        with patch.object(b,'appdata',return_value=self.app),patch.object(b,'collect',side_effect=AssertionError),patch.object(b,'borrow_key',side_effect=AssertionError):
            got=b.preflight(self.pp,source_check=False); self.assertEqual(got[3],self.profile)
    def test_scope_boolean_schema_and_stale_admission_refused(self):
        self.plan['schema']=True; self.pp.write_bytes(b.encoded(self.plan))
        with patch.object(b,'appdata',return_value=self.app),self.assertRaises(b.Refusal): b.preflight(self.pp,False)
    def test_admission_expected_seed_requires_boolean_true(self):
        self.admission['wallets']['LTC']['expected_seed']=1
        self.ap.write_bytes(b.encoded(self.admission)); self.context['admission_sha256']=b.digest(self.ap.read_bytes()); self.pp.write_bytes(b.encoded(self.plan))
        with patch.object(b,'appdata',return_value=self.app),self.assertRaises(b.Refusal): b.preflight(self.pp,False)
    def test_replaced_root_refuses_before_profile_read_or_encrypted_receipt(self):
        retained=self.parent/'retained-original'; self.profile.rename(retained); self.profile.mkdir(mode=0o700)
        with patch.object(b,'collect',side_effect=AssertionError('must_not_read_replacement')),self.assertRaises(b.Refusal): self.backup()
        self.assertFalse(self.recovery.exists()); self.assertFalse((self.profile/b.LEASE).exists())
    def test_live_owner_refused(self):
        self.admission['stopped_pids']=[os.getpid()]
        with self.assertRaises(b.Refusal): b.stopped(self.admission)
    def test_foreign_lease_never_adopted(self):
        b.write_file(self.profile/b.LEASE,b'PUBLIC_OWNER')
        with self.assertRaises(FileExistsError):
            with b.lease(self.profile): pass
        self.assertEqual((self.profile/b.LEASE).read_bytes(),b'PUBLIC_OWNER')
    def test_lease_retained_on_uncertainty(self):
        with self.assertRaises(OSError):
            with b.lease(self.profile): raise OSError('PUBLIC_FAILURE')
        self.assertTrue((self.profile/b.LEASE).exists())
    def test_exact_manifest_and_canonical_archive(self):
        manifest,files=self.manifest(); decoded=b.unpack(b.payload(manifest,files),self.context['limits']); self.assertEqual(decoded,(manifest,files))
        self.assertNotIn(b.LEASE,[v['path'] for v in manifest['entries']]); self.assertEqual({v['type'] for v in manifest['entries']},{'file','directory','null_log'})
        with self.assertRaises(b.Refusal): b.unpack(b.payload(manifest,files)+b'PUBLIC_TRAILING',self.context['limits'])
        for name in ['../escape','/absolute','a//b','a/../b','supervisor.lease']:
            with self.subTest(name=name),self.assertRaises(b.Refusal): b.relative(name)
    def test_manifest_bound_shared_before_sealing(self):
        manifest,files=self.manifest()
        with patch.object(b,'MAX_MANIFEST',1),self.assertRaises(b.Refusal): b.payload(manifest,files)
    def test_duplicate_and_traversal_tar_refused(self):
        for names in [('manifest.json','manifest.json'),('../escape',)]:
            data=io.BytesIO()
            with tarfile.open(fileobj=data,mode='w') as tar:
                for name in names:
                    entry=tarfile.TarInfo(name); entry.size=2; tar.addfile(entry,io.BytesIO(b'{}'))
            with self.assertRaises(b.Refusal): b.unpack(data.getvalue(),self.context['limits'])
    def test_unsafe_filesystem_nodes_and_bounds_refused(self):
        target=self.profile/'particl'/'wallet.dat'; os.link(target,self.profile/'hardlink')
        with self.assertRaises(b.Refusal): self.manifest()
        (self.profile/b.LEASE).unlink(); (self.profile/'hardlink').unlink(); os.chmod(target,0o644)
        with self.assertRaises(b.Refusal): self.manifest()
        (self.profile/b.LEASE).unlink(); os.chmod(target,0o600); (self.profile/'unexpected').symlink_to('/dev/null')
        with self.assertRaises(b.Refusal): self.manifest()
        (self.profile/b.LEASE).unlink(); (self.profile/'unexpected').unlink(); self.context['limits']['total_bytes']=1
        with self.assertRaises(b.Refusal): self.manifest()
    def test_key_pipe_length_and_type(self):
        for value in [PUBLIC_KEY,PUBLIC_KEY[:-1],PUBLIC_KEY+b'x']:
            read,write=os.pipe(); os.write(write,value); os.close(write)
            if len(value)==32:
                key=b.borrow_key(read); self.assertEqual(bytes(key),PUBLIC_KEY); key[:]=bytes(32)
            else:
                with self.assertRaises(b.Refusal): b.borrow_key(read)
        fd=os.open(self.pp,os.O_RDONLY)
        try:
            with self.assertRaises(b.Refusal): b.borrow_key(fd)
        finally: os.close(fd)
    @unittest.skipUnless(CRYPTO,'pinned crypto tested in required reference lane')
    def test_envelope_authentication_scope_and_nonce(self):
        data=b'PUBLIC_PAYLOAD'; sealed=b.seal(data,PUBLIC_KEY,self.context)
        self.assertEqual(b.unseal(sealed,PUBLIC_KEY,self.context),data); self.assertNotEqual(sealed,b.seal(data,PUBLIC_KEY,self.context))
        altered=dict(self.context,review_sha256='e'*64)
        for raw,key,scope in [(sealed,bytes(32),self.context),(sealed[:-1],PUBLIC_KEY,self.context),(sealed[:-1]+bytes([sealed[-1]^1]),PUBLIC_KEY,self.context),(sealed,PUBLIC_KEY,altered)]:
            with self.assertRaises(b.Refusal): b.unseal(raw,key,scope)
    @unittest.skipUnless(CRYPTO,'pinned crypto tested in required reference lane')
    def test_roundtrip_preserves_root_and_private_quarantine(self):
        before,files=self.manifest(); identity=self.profile.stat().st_ino; result=self.backup()
        archive=(self.recovery/'profile.xchacha').read_bytes(); self.assertNotIn(CANARY,archive)
        self.assertFalse((self.profile/b.LEASE).exists()); self.restore()
        self.assertEqual(self.profile.stat().st_ino,identity); self.assertEqual(self.manifest(),(before,files))
        self.assertEqual((self.recovery/'quarantine'/'basicswap.json').read_bytes(),CANARY)
        self.assertEqual(stat.S_IMODE(self.recovery.stat().st_mode),0o700)
        for path in self.recovery.iterdir():
            if path.is_file(): self.assertEqual(stat.S_IMODE(path.stat().st_mode),0o600); self.assertNotIn(CANARY,path.read_bytes())
        self.assertFalse(result['financial_authority']); self.assertFalse((self.profile/b.LEASE).exists())
        with self.assertRaises(b.Refusal): self.restore()
    @unittest.skipUnless(CRYPTO,'pinned crypto tested in required reference lane')
    def test_wrong_key_tamper_no_lease_or_quarantine_effect(self):
        self.backup(); before=self.manifest()
        with self.assertRaises(b.Refusal): self.restore(bytes(32))
        self.assertEqual(self.manifest(),before); self.assertFalse((self.profile/b.LEASE).exists()); self.assertFalse((self.recovery/'restore-intent.json').exists())
        path=self.recovery/'profile.xchacha'; raw=path.read_bytes(); path.write_bytes(raw[:-1]+bytes([raw[-1]^1]))
        with self.assertRaises(b.Refusal): self.restore()
        self.assertFalse((self.profile/b.LEASE).exists()); self.assertFalse((self.recovery/'quarantine').exists())
    @unittest.skipUnless(CRYPTO,'pinned crypto tested in required reference lane')
    def test_partial_quarantine_preserves_originals_and_refuses_replay(self):
        self.backup(); real=os.rename; calls=[]
        def fail(source,target):
            calls.append(source)
            if len(calls)>1: raise OSError('PUBLIC_STORAGE_FAULT')
            real(source,target)
        with patch.object(os,'rename',side_effect=fail),self.assertRaises(OSError): self.restore()
        self.assertTrue((self.profile/b.LEASE).exists()); self.assertTrue((self.recovery/'restore-intent.json').exists())
        surviving=[p for p in [self.profile/'basicswap.json',self.recovery/'quarantine'/'basicswap.json'] if p.exists()]
        self.assertTrue(surviving); self.assertEqual(surviving[0].read_bytes(),CANARY)
        with self.assertRaises(b.Refusal): self.restore()
    @unittest.skipUnless(CRYPTO,'pinned crypto tested in required reference lane')
    def test_directory_sync_failure_retains_intent_and_originals(self):
        self.backup(); real=b.syncdir
        def fail(path):
            if path == self.recovery/'quarantine' and (path/'basicswap.json').exists(): raise OSError('PUBLIC_FSYNC_FAULT')
            return real(path)
        with patch.object(b,'syncdir',side_effect=fail),self.assertRaises(OSError): self.restore()
        self.assertEqual((self.recovery/'quarantine'/'basicswap.json').read_bytes(),CANARY)
        self.assertTrue((self.profile/b.LEASE).exists()); self.assertTrue((self.recovery/'restore-intent.json').exists())
    @unittest.skipUnless(CRYPTO,'pinned crypto tested in required reference lane')
    def test_partial_write_retains_all_original_bytes(self):
        self.backup(); real=b.write_file
        def fail(path,data):
            if path.parent == self.profile and path.name != b.LEASE: raise OSError('PUBLIC_STORAGE_FAULT')
            return real(path,data)
        with patch.object(b,'write_file',side_effect=fail),self.assertRaises(OSError): self.restore()
        self.assertEqual((self.recovery/'quarantine'/'basicswap.json').read_bytes(),CANARY)
        self.assertTrue((self.profile/b.LEASE).exists())


class FundedTests(unittest.TestCase):
    setUp = Fixture.setUp
    tearDown = Fixture.tearDown
    backup = Fixture.backup
    restore = Fixture.restore
    manifest = Fixture.manifest

    def funded(self):
        self.admission = {'schema':2, 'network':'mainnet', 'source_sha256':b.digest(SOURCE.read_bytes()), 'profile':str(self.profile),
            'profile_node':b.root_id(self.profile.stat()), 'peer':'peer-a', 'recovery_class':b.FUNDED_CLASS,
            'history':{'source':{'path':str(SOURCE.with_name('verify-basicswap-case-history.py')), 'sha256':'e'*64},
                       'refs':{'completed':'PUBLIC_COMPLETED', 'retired_unbid':'PUBLIC_EXPIRED', 'epoch':None}},
            'stopped_pids':[2147483647,2147483646,2147483645,2147483644], 'stopped_pgids':[2147483647],
            'observed_at':int(time.time())-1,
            'operator':{'exclusive_profiles':True, 'no_native_authoring':True, 'same_directory_test_only':True}}
        self.ap.write_bytes(b.encoded(self.admission))
        self.context['admission_sha256']=b.digest(self.ap.read_bytes())
        self.pp.write_bytes(b.encoded(self.plan)); self.ph=b.digest(self.pp.read_bytes()); self.scope=b.digest(b.encoded(self.context))
        peers={peer:{'profile_node':self.admission['profile_node'], 'engine':{'pid':2147483647-2*n},
                     'supervisor':{'pid':2147483646-2*n}} for n,peer in enumerate(('peer-a','peer-b'))}
        return SimpleNamespace(stock_directory=self.parent, current_peers=peers)

    def test_unqualified_funded_dependency_refuses_before_import_or_content(self):
        self.funded()
        with patch.object(b,'public_dependency',side_effect=AssertionError('must not import')), self.assertRaises(b.Refusal):
            b.funded_admission(self.admission,self.profile,self.profile.stat())

    def test_funded_default_reads_metadata_without_key_content_or_sql(self):
        ctx=self.funded(); h=SimpleNamespace(load_quiet_history=lambda refs,home:ctx)
        with patch.object(b,'HISTORY_SHA','e'*64), patch.object(b,'public_dependency',return_value=h), \
             patch.object(b,'appdata',return_value=self.app), \
             patch.object(b,'stopped_history',side_effect=AssertionError('runtime SQL called')), \
             patch.object(b,'collect',side_effect=AssertionError('content called')), \
             patch.object(b,'borrow_key',side_effect=AssertionError('key called')):
            result=b.preflight(self.pp,source_check=False)
        self.assertEqual(result[-1]['schema'],2)
        self.assertFalse(self.recovery.exists())

    def test_funded_scope_and_both_stopped_owners_are_required(self):
        ctx=self.funded(); h=SimpleNamespace(load_quiet_history=lambda refs,home:ctx)
        for change in (lambda a:a['operator'].update(exclusive_profiles=False),
                       lambda a:a.update(recovery_class='never-funded'),
                       lambda a:a.update(source_sha256='f'*64),
                       lambda a:a.update(peer='peer-b'),
                       lambda a:a.update(stopped_pids=[2147483647]),
                       lambda a:a['history']['source'].update(sha256='f'*64)):
            value=copy.deepcopy(self.admission); change(value)
            with patch.object(b,'HISTORY_SHA','e'*64),patch.object(b,'public_dependency',return_value=h),self.assertRaises(b.Refusal):
                b.funded_admission(value,self.profile,self.profile.stat())

    def test_zero_schema_cannot_claim_nonzero_or_started_history(self):
        for key in ('wallet','history'):
            value=copy.deepcopy(self.admission)
            if key=='wallet': value['wallets']['LTC']['balance']='0.001'
            else: value['activity']['sent_bids']=1
            with self.assertRaises(b.Refusal):b.zero_admission(value,self.profile,self.profile.stat())

    def test_history_refusal_occurs_before_key_borrow(self):
        self.funded(); self.plan['context']['helper_sha256']=b.digest(SOURCE.read_bytes())
        args=['tool','--plan',str(self.pp),'--action','backup','--expect-plan',self.ph,
              '--expect-source',b.digest(SOURCE.read_bytes()),'--key-fd','3']
        with patch.object(sys,'argv',args),patch.object(sys,'platform','darwin'), \
             patch.object(b,'preflight',return_value=(self.plan,self.ph,self.scope,self.profile,self.recovery,self.admission)), \
             patch.object(b,'stopped_history',side_effect=b.Refusal('known_history_changed')), \
             patch.object(b,'borrow_key') as key,patch.object(b,'cipher_module') as cipher,self.assertRaises(b.Refusal):
            b.main()
        key.assert_not_called();cipher.assert_not_called();self.assertFalse(self.recovery.exists())

    def test_public_dependency_mutation_is_refused_before_execution(self):
        source=self.base/'public_dependency.py';marker=self.base/'must-not-execute'
        b.write_file(source,b'public_value = 1\n');expected=b.digest(source.read_bytes())
        self.assertEqual(b.public_dependency(source,expected,'public_backup_fixture').public_value,1)
        source.write_text('from pathlib import Path\nPath('+repr(str(marker))+').touch()\n')
        with self.assertRaises(b.Refusal):b.public_dependency(source,expected,'mutated_backup_fixture')
        self.assertFalse(marker.exists())

    def test_stopped_history_reads_both_public_databases_and_rejects_changed_rows(self):
        ctx=self.funded()
        other=self.parent/'peer-b';other.mkdir(mode=0o700)
        ctx.current_peers['peer-b']['profile_node']=b.root_id(other.stat())
        # Use the unchanged historical closure, including its original source pins.
        helper_name = 'smirk_historical_stock_fixture'
        if helper_name not in sys.modules:
            helper_spec = importlib.util.spec_from_file_location(helper_name, Path(__file__).with_name('historical_stock_fixture.py'))
            helper = importlib.util.module_from_spec(helper_spec)
            sys.modules[helper_name] = helper
            helper_spec.loader.exec_module(helper)
        inventory_path = sys.modules[helper_name].historical_source('observe-basicswap-wallet-inventory.py')
        inventory=b.public_dependency(inventory_path,b.digest(inventory_path.read_bytes()),'backup_test_inventory')
        for directory in (self.profile,other):
            database=directory/'db.sqlite'
            with sqlite3.connect(database) as connection:
                connection.execute('CREATE TABLE public_case (state INTEGER, private_canary TEXT)')
                connection.execute('INSERT INTO public_case VALUES (?,?)',(8,CANARY.decode()))
            database.chmod(0o600)
        reads=[]
        def public_rows(connection):
            def authorizer(action,table,column,*_):
                if action==sqlite3.SQLITE_SELECT:return sqlite3.SQLITE_OK
                return sqlite3.SQLITE_OK if action==sqlite3.SQLITE_READ and table=='public_case' and column=='state' else sqlite3.SQLITE_DENY
            connection.set_authorizer(authorizer)
            with self.assertRaises(sqlite3.DatabaseError):connection.execute('SELECT private_canary FROM public_case')
            return connection.execute('SELECT state FROM public_case').fetchall()
        def check(context,peer,rows):
            reads.append(peer)
            b.need(rows==[(8,)],'synthetic_history_changed')
        archive=SimpleNamespace(public_rows=public_rows)
        ctx.archive=archive
        h=SimpleNamespace(require_quiet_authors=lambda context:None,support=lambda module,fn,*args:fn(*args),
            check_quiet_rows=check,public_cause=lambda error:str(error) if type(error) is b.Refusal else 'history_guard_refused')
        with patch.object(b,'funded_admission',return_value=(h,ctx)),patch.object(b,'public_dependency',return_value=inventory):
            b.stopped_history(self.admission,self.profile)
            self.assertEqual(reads,['peer-a','peer-b'])
            with sqlite3.connect(other/'db.sqlite') as connection:connection.execute('UPDATE public_case SET state=9')
            with self.assertRaises(b.Refusal):b.stopped_history(self.admission,self.profile)
        self.assertFalse(self.recovery.exists());self.assertFalse((self.profile/b.LEASE).exists())

    def test_peer_restart_lease_denies_before_key_and_under_owned_lease(self):
        ctx=self.funded();other=self.parent/'peer-b';other.mkdir(mode=0o700)
        ctx.current_peers['peer-b']['profile_node']=b.root_id(other.stat())
        b.write_file(other/b.LEASE,b'999998')
        with patch.object(b,'funded_admission',return_value=(SimpleNamespace(),ctx)),patch.object(b,'public_dependency') as dep:
            with self.assertRaises(b.Refusal):b.stopped_history(self.admission,self.profile)
            dep.assert_not_called()
            args=['tool','--plan',str(self.pp),'--action','backup','--expect-plan',self.ph,
                  '--expect-source',b.digest(SOURCE.read_bytes()),'--key-fd','3']
            with patch.object(sys,'argv',args),patch.object(sys,'platform','darwin'), \
                 patch.object(b,'preflight',return_value=(self.plan,self.ph,self.scope,self.profile,self.recovery,self.admission)), \
                 patch.object(b,'borrow_key') as key,patch.object(b,'cipher_module') as cipher,self.assertRaises(b.Refusal):
                b.main()
            key.assert_not_called();cipher.assert_not_called()
            with b.lease(self.profile) as owned:
                with self.assertRaises(b.Refusal):b.stopped_history(self.admission,self.profile,owned)
                dep.assert_not_called()
        self.assertFalse(self.recovery.exists())
        self.assertEqual((other/b.LEASE).read_bytes(),b'999998')

    def test_owned_lease_identity_and_pid_must_still_match(self):
        ctx=self.funded();other=self.parent/'peer-b';other.mkdir(mode=0o700)
        ctx.current_peers['peer-b']['profile_node']=b.root_id(other.stat())
        b.stopped_profile_leases(ctx,self.profile,None)
        with self.assertRaises(b.Refusal):
            with b.lease(self.profile) as owned:
                b.stopped_profile_leases(ctx,self.profile,owned)
                (self.profile/b.LEASE).rename(self.profile/'retained-old-lease')
                b.write_file(self.profile/b.LEASE,str(os.getpid()).encode())
                b.stopped_profile_leases(ctx,self.profile,owned)
        self.assertTrue((self.profile/'retained-old-lease').exists())
        self.assertTrue((self.profile/b.LEASE).exists())
        current=b.node(self.profile/b.LEASE)
        (self.profile/b.LEASE).write_bytes(b'999998')
        with self.assertRaises(b.Refusal):b.stopped_profile_leases(ctx,self.profile,current)

    def test_live_owner_precedes_history_import_and_sql(self):
        self.funded();self.admission['stopped_pids']=[os.getpid()]
        with patch.object(b,'funded_admission') as admit,patch.object(b,'public_dependency') as dep,self.assertRaises(b.Refusal):
            b.stopped_history(self.admission,self.profile)
        admit.assert_not_called();dep.assert_not_called()

    def test_history_error_projection_never_echoes_arbitrary_value(self):
        h=SimpleNamespace(public_cause=lambda error:'known_public_refusal' if type(error) is b.Refusal else 'history_guard_refused')
        for error in (b.Refusal('known_public_refusal'),RuntimeError(CANARY.decode())):
            with self.assertRaises(b.Refusal) as caught:b.history_call(h,lambda:(_ for _ in ()).throw(error))
            self.assertNotIn(CANARY.decode(),str(caught.exception))
            if type(error) is b.Refusal:self.assertEqual(str(caught.exception),str(error))

    @unittest.skipUnless(CRYPTO,'pinned crypto tested in required reference lane')
    def test_funded_roundtrip_binds_actual_verification_time_and_old_evidence(self):
        self.funded(); b.write_file(self.profile/'funded-public-fixture',b'public synthetic residual 109838')
        before=self.manifest(); inode=self.profile.stat().st_ino
        with patch.object(b,'stopped_history') as guard:
            self.backup(); self.restore()
        self.assertEqual(guard.call_count,2)
        backup=(self.recovery/'backup-receipt.json').read_bytes()
        receipt=b.decoded((self.recovery/'restore-receipt.json').read_bytes())
        self.assertEqual(receipt['schema'],2)
        self.assertEqual(receipt['admission_sha256'],self.context['admission_sha256'])
        self.assertEqual(receipt['backup_receipt_sha256'],b.digest(backup))
        self.assertGreaterEqual(receipt['verified_at'],b.decoded(backup)['completed_at'])
        self.assertLessEqual(receipt['verified_at'],int(time.time()))
        self.assertFalse(receipt['cold_restore_qualified'])
        self.assertEqual(self.profile.stat().st_ino,inode);self.assertEqual(self.manifest(),before)
        self.assertNotIn(CANARY,(self.recovery/'profile.xchacha').read_bytes())
        with self.assertRaises(b.Refusal):self.restore()

    @unittest.skipUnless(CRYPTO,'pinned crypto tested in required reference lane')
    def test_funded_restore_never_adopts_another_admission(self):
        self.funded()
        with patch.object(b,'stopped_history'):self.backup()
        self.plan['context']['admission_sha256']='f'*64
        with self.assertRaises(b.Refusal):self.restore()
        self.assertFalse((self.recovery/'restore-intent.json').exists())
        self.assertFalse((self.profile/b.LEASE).exists())

if __name__=='__main__': unittest.main()
