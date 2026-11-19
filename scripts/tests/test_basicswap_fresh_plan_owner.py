"""Closed fresh-plan binding and fixed read-only child behavior, no private source reads."""
import copy
import hashlib
import importlib.util
from pathlib import Path
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('public_fresh_fixture',Path(__file__).with_name('test_basicswap_stock_public_case.py'))
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f);t=f.t;m=t.m

class FreshPlanTests(unittest.TestCase):
    def test_absent_forged_or_mismatched_parent_refuses_before_source_import(self):
        review={'schema':4,'sources':{'stock_plan_sha256':'1'*64},'case':{'case_id':'2'*64},'action':{'operation':'inspect'}}
        channel=object.__new__(t.OwnedStockChannel)
        channel.phase='ready';channel.case32='2'*64;channel.operation='inspect';channel.stock_plan_sha256='1'*64
        journal=SimpleNamespace(channel=channel)
        with patch.object(t.OwnedStockChannel,'check'),patch.object(t,'_MV3_PARENT_CHANNEL',channel),patch.dict(sys.modules,{'__main__':t}):
            m.require_ordinary_plan_owner(review,journal)
            for key,bad in [('phase','spent'),('case32','3'*64),('operation','take'),('stock_plan_sha256','4'*64)]:
                previous=getattr(channel,key);setattr(channel,key,bad)
                with self.assertRaises(m.Refusal):m.require_ordinary_plan_owner(review,journal)
                setattr(channel,key,previous)
            with self.assertRaises(m.Refusal):m.require_ordinary_plan_owner(review,SimpleNamespace(channel=copy.copy(channel)))
        with patch.object(m,'load_module',side_effect=AssertionError('source imported before admission')),patch.object(m.sys,'platform','darwin'),patch.object(m.resource,'getrlimit',return_value=(0,0)):
            with self.assertRaises(m.Refusal):m._prepare_runtime(review,journal,inventory=True)

    def test_legacy_plan_constant_still_refuses_other_plan(self):
        review={'schema':2,'sources':{'helper_path':'/public/helper','observer_path':'/public/observer','helper_sha256':'a'*64,'stock_plan_sha256':'b'*64},'case':{}}
        observer=SimpleNamespace(Refusal=type('ObserverRefusal',(Exception,),{}),HELPER_SHA='a'*64,PLAN_SHA='c'*64)
        with patch.object(m.sys,'platform','darwin'),patch.object(m.resource,'getrlimit',return_value=(0,0)),patch.object(m,'load_module',side_effect=[SimpleNamespace(Refusal=type('HelperRefusal',(Exception,),{})),observer]),patch.object(m,'check_sources'):
            with self.assertRaises(m.Refusal):m._prepare_runtime(review,SimpleNamespace())

    def test_actual_readonly_child_makes_only_four_gets_and_has_no_journal(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory).resolve();stock=root/'plan.json';stock.write_bytes(m.canonical({'relays':['ws://127.0.0.1:1234']}));stock.chmod(0o600)
            sources={'self_sha256':'1'*64,'observer_path':'/public/observer','observer_sha256':'2'*64,'helper_path':'/public/helper','helper_sha256':'3'*64,'stock_plan_path':str(stock),'stock_plan_sha256':m.sha(stock.read_bytes())}
            plan={'schema':3,'kind':'ordinary-stock-inventory','sources':sources,'peer':'peer-b','engine_pid':123,'valid_until':int(time.time())+3600}
            path=root/'review.json';path.write_bytes(m.canonical(plan));path.chmod(0o600);digest=m.sha(path.read_bytes());frames=[];calls=[]
            class Channel:
                def __init__(self,*args):self.phase='ready';self.receive_targets=False;self.wow_primary_target=False
                def check(self):self.asserted=True
                def send(self,value):frames.append(value)
                def close(self):self.phase='closed'
            owner=SimpleNamespace(engine={'pid':123},supervisor={'pid':122},check=lambda:None)
            def request(method,endpoint):
                self.assertEqual(method,'GET');calls.append(endpoint)
                return {'expected_seed':True,'blocks':200,'wallet_blocks':200,'balance':'0','unconfirmed':'0'} if endpoint.startswith('/json/wallets/') else {'endpoint':endpoint}
            observer=SimpleNamespace(project_summary=lambda v:v,project_networks=lambda v,relays:v,project_wallet=lambda v,coin:v)
            with patch.object(t,'public_receive_decoders',side_effect=AssertionError('default inventory opened target codecs')),patch.object(m,'check_sources'),patch.object(t,'OwnedStockChannel',Channel),patch.object(m,'_prepare_runtime',return_value=(owner,request,observer)) as runtime,patch.object(t,'PublicMakerJournal',side_effect=AssertionError('journal created')),patch.object(t,'PublicTakeJournal',side_effect=AssertionError('journal created')):
                try:result=t.run_owned_public_inventory(path,digest,plan)
                except t.OwnedStockRetirement as error:raise error.primary
            self.assertEqual(calls,['/json','/json/networks','/json/wallets/LTC','/json/wallets/WOW'])
            self.assertEqual(len(frames),1);self.assertEqual(frames[0]['phase'],'inventory');self.assertFalse(result['financialAuthority']);self.assertFalse(result['custodyVerified']);self.assertEqual(result['settlementConfirmation'],'unknown')
            self.assertEqual(result['wallets']['WOW']['wallet_blocks'],200);self.assertTrue(result['wallets']['WOW']['expected_seed'])
            self.assertTrue(runtime.call_args.kwargs['inventory']);self.assertEqual(sorted(p.name for p in root.iterdir()),['plan.json','review.json'])

    def test_readonly_channel_has_no_prepost_transition(self):
        channel=object.__new__(t.OwnedStockChannel);channel.operation='inspect';channel.phase='ready'
        with self.assertRaises(t.Refusal):channel.before_post(SimpleNamespace())

if __name__=='__main__':unittest.main()
