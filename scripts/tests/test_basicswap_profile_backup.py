"""Fundless public fixtures only. No owner profile or custody reads."""
import importlib.util
import io
import os
from pathlib import Path
import stat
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

if __name__=='__main__': unittest.main()
