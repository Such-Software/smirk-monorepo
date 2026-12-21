"""Pure pinned codecs and the actual optional child projection, no operational wallet."""
import argparse
import copy
import importlib.util
import json
import subprocess
import sys
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('receive_fixture',Path(__file__).with_name('test_basicswap_fresh_plan_owner.py'))
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f);t=f.t;m=t.m
REFERENCE=None

def fixture(subaddress=False):
    codecs=t.public_receive_decoders({'network':'mainnet','reference':str(REFERENCE)})
    prefix=codecs['wowparams'].params['mainnet']['subaddress_prefix' if subaddress else 'address_prefix']
    body=bytes(((prefix&0x7f)|0x80,prefix>>7))+bytes.fromhex('58'+'66'*31)*2
    checksum=bytes.fromhex(codecs['keccak'].Keccak().Keccak((len(body)*8,body.hex()),1088,512,256,False))[:4]
    addresses={'LTC':codecs['segwit'].encode('ltc',0,list(range(20))),'WOW':codecs['base58'].encode((body+checksum).hex())}
    raw={coin:{'expected_seed':True,'deposit_address':value,'blocks':200,'wallet_blocks':200,'balance':'0','unconfirmed':'0'} for coin,value in addresses.items()}
    standard=codecs['wowparams'].params['mainnet']['address_prefix'];main=bytes(((standard&0x7f)|0x80,standard>>7))+bytes.fromhex('58'+'66'*31)*2
    check=bytes.fromhex(codecs['keccak'].Keccak().Keccak((len(main)*8,main.hex()),1088,512,256,False))[:4]
    raw['WOW']['main_address']=codecs['base58'].encode((main+check).hex())
    return codecs,raw,{coin:m.sha(row['deposit_address'].encode()) for coin,row in raw.items()}

class PublicReceiveTests(unittest.TestCase):
    def test_real_pinned_codecs_accept_only_exact_existing_public_addresses(self):
        sys.path.insert(0,str(REFERENCE))
        try:
            from basicswap.util_xmr import decode_address,encode_address
            for subaddress in (False,True):
                codecs,raw,expected=fixture(subaddress);result=t.public_receive_targets(raw,expected,codecs)
                for coin,row in result.items():
                    self.assertEqual(row,{'coin':coin,'network':'mainnet','address':raw[coin]['deposit_address'],'addressSha256':expected[coin]})
                prefix=codecs['wowparams'].params['mainnet']['subaddress_prefix' if subaddress else 'address_prefix']
                spend,view=decode_address(result['WOW']['address'],prefix)
                self.assertEqual(len(spend),32);self.assertEqual(len(view),32)
                self.assertEqual(encode_address(view,spend,prefix),result['WOW']['address'])
        finally:sys.path.pop(0)
        with self.assertRaises(t.Refusal):t.public_receive_decoders({'network':'testnet','reference':str(REFERENCE)})

    def test_wrong_hash_network_checksum_encoding_and_seed_expectation_refuse(self):
        codecs,raw,expected=fixture()
        mutations=[('LTC',lambda x:codecs['segwit'].encode('tltc',0,list(range(20)))),('LTC',str.upper),
                   ('LTC',lambda x:x[:-1]+('q' if x[-1]!='q' else 'p')),('WOW',lambda x:x[:-1]+('1' if x[-1]!='1' else '2')),
                   ('WOW',lambda x:x[:-1]),('WOW',lambda x:x+'1'),('WOW',lambda x:'0'+x[1:])]
        # A checksummed Monero prefix cannot masquerade as Wownero.
        body=bytes((18,))+bytes.fromhex('58'+'66'*31)*2
        checksum=bytes.fromhex(codecs['keccak'].Keccak().Keccak((len(body)*8,body.hex()),1088,512,256,False))[:4]
        mutations.append(('WOW',lambda x,address=codecs['base58'].encode((body+checksum).hex()):address))
        # Stock inventory only accepts ordinary or subaddress targets.
        for prefix,payment in ((bytes((0x9a,0x35)),bytes(8)),(bytes((0xb4,0x20)),b''),
                               (bytes((0xb4,0x20)),bytes(8)),(bytes((0xb1,0x5f)),b'')):
            body=prefix+bytes.fromhex('58'+'66'*31)*2+payment
            checksum=bytes.fromhex(codecs['keccak'].Keccak().Keccak((len(body)*8,body.hex()),1088,512,256,False))[:4]
            address=codecs['base58'].encode((body+checksum).hex())
            mutations.append(('WOW',lambda x,address=address:address))
        for coin,mutate in mutations:
            changed=copy.deepcopy(raw);changed[coin]['deposit_address']=mutate(changed[coin]['deposit_address']);hashes={c:m.sha(v['deposit_address'].encode()) for c,v in changed.items()}
            with self.assertRaises(t.Refusal):t.public_receive_targets(changed,hashes,codecs)
        for coin in ('LTC','WOW'):
            hashes=dict(expected);hashes[coin]='1'*64
            with self.assertRaises(t.Refusal):t.public_receive_targets(raw,hashes,codecs)
            changed=copy.deepcopy(raw);changed[coin]['expected_seed']=False
            with self.assertRaises(t.Refusal):t.public_receive_targets(changed,expected,codecs)

    def test_primary_is_standard_existing_address_and_does_not_require_deposit_equality(self):
        codecs,raw,expected=fixture(True);result=t.public_wow_primary_target(raw['WOW'],codecs)
        self.assertEqual(result['address'],raw['WOW']['main_address']);self.assertEqual(result['addressSha256'],m.sha(raw['WOW']['main_address'].encode()))
        self.assertNotEqual(result['addressSha256'],expected['WOW'])
        for mutate in (lambda row:row.pop('main_address'),lambda row:row.update(expected_seed=False),lambda row:row.update(main_address=row['deposit_address']),lambda row:row.update(main_address=row['main_address'][:-1]+('1' if row['main_address'][-1]!='1' else '2'))):
            changed=copy.deepcopy(raw['WOW']);mutate(changed)
            with self.assertRaises(t.Refusal):t.public_wow_primary_target(changed,codecs)

    def test_checked_codec_bytes_are_executed_without_reopening_replaced_path(self):
        original=m.read_bytes;seen=[]
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory).resolve()
            for _,relative,_ in t.PUBLIC_RECEIVE_CODECS:
                target=root/relative;target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes((REFERENCE/relative).read_bytes())
            def read(path,*args,**kwargs):
                seen.append(str(path));raw=original(path,*args,**kwargs);Path(path).write_bytes(b'raise RuntimeError("reopened replacement")');return raw
            with patch.object(m,'read_bytes',side_effect=read),patch.object(m,'load_module',side_effect=AssertionError('unchecked source loader')):
                codecs=t.public_receive_decoders({'network':'mainnet','reference':str(root)})
            self.assertTrue(all(Path(path).read_bytes().startswith(b'raise RuntimeError') for path in seen))
            self.assertEqual(len(seen),len(set(seen)))
            self.assertEqual(codecs['segwit'].decode('ltc',codecs['segwit'].encode('ltc',0,list(range(20))))[0],0)
        with patch.object(m,'read_bytes',return_value=b'raise RuntimeError("unreviewed source executed")'):
            with self.assertRaises(t.Refusal):t.public_receive_decoders({'network':'mainnet','reference':str(REFERENCE)})

    def test_fixed_wow_diagnostics_never_include_address_or_response(self):
        codecs,raw,expected=fixture(True)
        # Exercise the three guards independently without exposing any input value.
        decoded=codecs['base58'].decode(raw['WOW']['deposit_address'])
        cases=[('decode',decoded[:-2],'receive_target_wow_decoded_length'),
               ('decode','b15f'+decoded[4:],'receive_target_wow_prefix'),
               ('encode','different','receive_target_wow_roundtrip')]
        for method,value,cause in cases:
            with patch.object(codecs['base58'],method,return_value=value):
                with self.assertRaises(t.Refusal) as caught:t.public_receive_targets(raw,expected,codecs)
            self.assertEqual(str(caught.exception),cause)
            self.assertNotIn(raw['WOW']['deposit_address'],str(caught.exception))

    def test_actual_child_uses_same_four_gets_and_target_source_must_be_present(self):
        codecs,raw,expected=fixture(True)
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory).resolve();stock=root/'plan.json';stock.write_bytes(m.canonical({'network':'mainnet','reference':str(REFERENCE),'relays':['ws://127.0.0.1:1234']}));stock.chmod(0o600)
            sources={'self_sha256':'1'*64,'observer_path':'/public/observer','observer_sha256':'2'*64,'helper_path':'/public/helper','helper_sha256':'3'*64,'stock_plan_path':str(stock),'stock_plan_sha256':m.sha(stock.read_bytes())}
            plan={'schema':3,'kind':'ordinary-stock-inventory','sources':sources,'peer':'peer-b','engine_pid':123,'valid_until':int(time.time())+3600,'expectedReceiveAddressSha256':expected}
            path=root/'review.json';path.write_bytes(m.canonical(plan));path.chmod(0o600);digest=m.sha(path.read_bytes());frames=[];calls=[]
            class Channel:
                enabled=True
                def __init__(self,*args):self.phase='ready';self.receive_targets=self.enabled;self.wow_primary_target=False
                def check(self):pass
                def send(self,value):frames.append(value)
                def close(self):self.phase='closed'
            owner=SimpleNamespace(engine={'pid':123},supervisor={'pid':122},check=lambda:None)
            def request(method,endpoint):
                self.assertEqual(method,'GET');calls.append(endpoint);return raw[endpoint.rsplit('/',1)[1]] if endpoint.startswith('/json/wallets/') else {}
            observer=SimpleNamespace(project_summary=lambda v:{'network':'mainnet'},project_networks=lambda v,relays:{},project_wallet=lambda v,c:{'deposit_address_sha256':expected[c]})
            with patch.object(m,'check_sources'),patch.object(t,'OwnedStockChannel',Channel),patch.object(m,'_prepare_runtime',return_value=(owner,request,observer)),patch.object(t,'PublicMakerJournal',side_effect=AssertionError('journal created')),patch.object(t,'PublicTakeJournal',side_effect=AssertionError('journal created')):
                result=t.run_owned_public_inventory(path,digest,plan)
                self.assertEqual(calls,['/json','/json/networks','/json/wallets/LTC','/json/wallets/WOW']);self.assertEqual(result['receiveTargets'],t.public_receive_targets(raw,expected,codecs));self.assertFalse(result['financialAuthority'])
                Channel.enabled=False;calls.clear()
                with self.assertRaises(t.OwnedStockRetirement):t.run_owned_public_inventory(path,digest,plan)
                self.assertEqual(calls,[])
            self.assertEqual(sorted(p.name for p in root.iterdir()),['plan.json','review.json'])


    def test_actual_child_primary_uses_same_four_gets_and_requires_selected_channel(self):
        codecs,raw,expected=fixture(True)
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory).resolve();stock=root/'plan.json';stock.write_bytes(m.canonical({'network':'mainnet','reference':str(REFERENCE),'relays':['ws://127.0.0.1:1234']}));stock.chmod(0o600)
            sources={'self_sha256':'1'*64,'observer_path':'/public/observer','observer_sha256':'2'*64,'helper_path':'/public/helper','helper_sha256':'3'*64,'stock_plan_path':str(stock),'stock_plan_sha256':m.sha(stock.read_bytes())}
            plan={'schema':3,'kind':'ordinary-stock-inventory','sources':sources,'peer':'peer-b','engine_pid':123,'valid_until':int(time.time())+3600,'includeWowPrimary':True}
            path=root/'review.json';path.write_bytes(m.canonical(plan));path.chmod(0o600);digest=m.sha(path.read_bytes());frames=[];calls=[]
            class Channel:
                enabled=True
                def __init__(self,*args):self.phase='ready';self.receive_targets=False;self.wow_primary_target=self.enabled
                def check(self):pass
                def send(self,value):frames.append(value)
                def close(self):self.phase='closed'
            owner=SimpleNamespace(engine={'pid':123},supervisor={'pid':122},check=lambda:None)
            def request(method,endpoint):
                self.assertEqual(method,'GET');calls.append(endpoint);return raw[endpoint.rsplit('/',1)[1]] if endpoint.startswith('/json/wallets/') else {}
            observer=SimpleNamespace(project_summary=lambda v:{'network':'mainnet'},project_networks=lambda v,relays:{},project_wallet=lambda v,c:{'deposit_address_sha256':expected[c]})
            with patch.object(m,'check_sources'),patch.object(t,'OwnedStockChannel',Channel),patch.object(m,'_prepare_runtime',return_value=(owner,request,observer)),patch.object(t,'_MV3_PARENT_CHANNEL',None),patch.object(t,'PublicMakerJournal',side_effect=AssertionError('journal created')),patch.object(t,'PublicTakeJournal',side_effect=AssertionError('journal created')):
                result=t.run_owned_public_inventory(path,digest,plan)
                self.assertEqual(calls,['/json','/json/networks','/json/wallets/LTC','/json/wallets/WOW']);self.assertEqual(result['wowPrimary'],t.public_wow_primary_target(raw['WOW'],codecs));self.assertNotIn('receiveTargets',result);self.assertFalse(result['financialAuthority'])
                Channel.enabled=False;calls.clear()
                with self.assertRaises(t.OwnedStockRetirement):t.run_owned_public_inventory(path,digest,plan)
                self.assertEqual(calls,[])

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--reference',type=Path,required=True);parser.add_argument('--wallet-package',type=Path);parser.add_argument('--node',default='node');args,remaining=parser.parse_known_args();REFERENCE=args.reference.resolve()
    if args.wallet_package:
        payload={name:fixture(sub)[1]['WOW']['deposit_address'] for name,sub in (('standard',False),('subaddress',True))}
        codecs,_,_=fixture()
        for name,prefix,payment in (('integrated',bytes((0x9a,0x35)),bytes(8)),
                                    ('obsolete',bytes((0xb4,0x20)),bytes(8)),
                                    ('unknown',bytes((0xb1,0x5f)),b'')):
            body=prefix+bytes.fromhex('58'+'66'*31)*2+payment
            checksum=bytes.fromhex(codecs['keccak'].Keccak().Keccak((len(body)*8,body.hex()),1088,512,256,False))[:4]
            payload[name]=codecs['base58'].encode((body+checksum).hex())
        subprocess.run([args.node,str(Path(__file__).with_name('check_basicswap_public_receive_targets.mjs')),'--pkg',str(args.wallet_package.resolve())],input=json.dumps(payload),text=True,check=True)
    unittest.main(argv=[__file__,*remaining])
