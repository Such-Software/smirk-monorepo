"""Closed process-owner derivation tests. No live process or wallet inspection."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

source=Path(__file__).with_name('test_basicswap_public_unsigned_custody.py')
spec=importlib.util.spec_from_file_location('wallet_identity_fixture',source)
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f);r=f.r

class IdentityTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory(prefix='stock-wallet-owner-');self.addCleanup(self.temp.cleanup)
  self.home=Path(self.temp.name).resolve();self.f=f.Fixture(self.home);self.image=self.home/'wallet-rpc';self.image.write_bytes(b'synthetic-executable');self.image.chmod(0o700)
  self.plan={'directory':str(self.home),'executables':{'wow_wallet_rpc':{'path':str(self.image),'sha256':r.sha(self.image.read_bytes())}}}
  self.f.owner.metadata='/synthetic/process-metadata';self.calls=[];self.change=False;self.duplicate=False;self.bad_parent=False
 def result(self,args,**kwargs):
  self.assertEqual(args[0],self.f.owner.metadata);self.assertEqual(len(args),2);pid=int(args[1]);self.calls.append(pid)
  value={'pid':pid,'ppid':999 if self.bad_parent else 220,'uid':os.getuid(),'ruid':os.getuid(),'started_seconds':101 if self.change and self.calls.count(pid)>1 else 100,'started_micros':1,'executable':str(self.image) if pid==223 or self.duplicate else '/synthetic/inhibitor'}
  return SimpleNamespace(returncode=0,stdout=json.dumps(value).encode())
 def run_identity(self):
  with patch.object(r,'_require_stock_wallet_identity_admission',return_value=None),patch.object(r,'_owned_groups',return_value=[222,223,224]),patch('subprocess.run',side_effect=self.result):
   return r.public_current_wallet_identity(self.f.owner,self.f.current,self.plan)
 def test_default_and_arbitrary_selection_refuse_before_process_access(self):
  with patch('subprocess.run',side_effect=AssertionError('process accessed')):
   with self.assertRaisesRegex(r.Refusal,'stock_wallet_identity_source_closed'):r.public_current_wallet_identity(self.f.owner,self.f.current,self.plan)
   with patch.object(r,'STOCK_WOW_WALLET_IDENTITY_ADMISSION',object()):
    with self.assertRaisesRegex(r.Refusal,'stock_wallet_identity_selection_unknown'):r.public_current_wallet_identity(self.f.owner,self.f.current,self.plan)
 def test_exact_selected_wallet_and_plan_are_required(self):
  selected={'schema':1,'kind':'ordinary-stock-wallet-process-v1','stockPlanSha256':self.f.current['sources']['stock_plan_sha256'],'walletImageSha256':self.plan['executables']['wow_wallet_rpc']['sha256'],'peer':'peer-b'}
  with patch.object(r,'STOCK_WOW_WALLET_IDENTITY_ADMISSION',selected),patch.object(r,'_owned_groups',return_value=[222,223,224]),patch('subprocess.run',side_effect=self.result):
   result=r.public_current_wallet_identity(self.f.owner,self.f.current,self.plan);self.assertEqual(result['wallet']['pid'],223)
  for changed in ({**selected,'stockPlanSha256':'0'*64},{**selected,'walletImageSha256':'1'*64},{**selected,'peer':'peer-a'},{**selected,'schema':True},{**selected,'extra':True}):
   with patch.object(r,'STOCK_WOW_WALLET_IDENTITY_ADMISSION',changed),patch('subprocess.run',side_effect=AssertionError('process accessed')):
    with self.assertRaises(r.Refusal):r.public_current_wallet_identity(self.f.owner,self.f.current,self.plan)
 def test_unique_wallet_process_is_derived_and_bracketed(self):
  result=self.run_identity();self.assertEqual(result['wallet']['pid'],223);self.assertEqual(result['wallet']['executable_sha256'],self.plan['executables']['wow_wallet_rpc']['sha256'])
  self.assertEqual(self.calls,[223,224,223,224]);self.assertFalse(result['acceptedSocketVerified']);self.assertFalse(result['viewKeyBorrowed']);self.assertFalse(result['financialAuthority'])
 def test_changed_owner_duplicate_image_wrong_parent_and_mutable_image_refuse(self):
  for name in ('change','duplicate','bad_parent'):
   with self.subTest(name=name):setattr(self,name,True);self.calls.clear();self.assertRaises(r.Refusal,self.run_identity);setattr(self,name,False)
  self.image.chmod(0o722);self.assertRaises(r.Refusal,self.run_identity);self.image.chmod(0o700)
  self.image.write_bytes(b'changed');self.assertRaises(r.Refusal,self.run_identity)

if __name__=='__main__':unittest.main()
