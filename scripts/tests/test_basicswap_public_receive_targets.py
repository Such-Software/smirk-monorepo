"""Pure pinned codecs and the actual optional child projection, no operational wallet."""
import argparse
import copy
import importlib.util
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

def fixture():
    codecs=t.public_receive_decoders({'network':'mainnet','reference':str(REFERENCE)})
    body=bytes((0xb2,0x20))+bytes.fromhex('58'+'66'*31)*2
    checksum=bytes.fromhex(codecs['keccak'].Keccak().Keccak((len(body)*8,body.hex()),1088,512,256,False))[:4]
    addresses={'LTC':codecs['segwit'].encode('ltc',0,list(range(20))),'WOW':codecs['base58'].encode((body+checksum).hex())}
    raw={coin:{'expected_seed':True,'deposit_address':value} for coin,value in addresses.items()}
    return codecs,raw,{coin:m.sha(row['deposit_address'].encode()) for coin,row in raw.items()}

class PublicReceiveTests(unittest.TestCase):
    def test_real_pinned_codecs_accept_only_exact_existing_public_addresses(self):
        codecs,raw,expected=fixture();result=t.public_receive_targets(raw,expected,codecs)
        self.assertEqual(set(result),{'LTC','WOW'})
        for coin,row in result.items():
            self.assertEqual(row,{'coin':coin,'network':'mainnet','address':raw[coin]['deposit_address'],'addressSha256':expected[coin]})
        with self.assertRaises(t.Refusal):t.public_receive_decoders({'network':'testnet','reference':str(REFERENCE)})
        # Differential against the actual pinned stock address wrapper. Pure code only.
        sys.path.insert(0,str(REFERENCE))
        try:
            from basicswap.util_xmr import decode_address,encode_address
            spend,view=decode_address(result['WOW']['address'],4146)
            self.assertEqual(len(spend),32);self.assertEqual(len(view),32)
            self.assertEqual(encode_address(view,spend,4146),result['WOW']['address'])
        finally:sys.path.pop(0)

    def test_wrong_hash_network_checksum_encoding_and_seed_expectation_refuse(self):
        codecs,raw,expected=fixture()
        mutations=[('LTC',lambda x:codecs['segwit'].encode('tltc',0,list(range(20)))),('LTC',str.upper),
                   ('LTC',lambda x:x[:-1]+('q' if x[-1]!='q' else 'p')),('WOW',lambda x:x[:-1]+('1' if x[-1]!='1' else '2')),
                   ('WOW',lambda x:x[:-1]),('WOW',lambda x:x+'1'),('WOW',lambda x:'0'+x[1:])]
        # A checksummed Monero prefix cannot masquerade as Wownero.
        body=bytes((18,))+bytes.fromhex('58'+'66'*31)*2
        checksum=bytes.fromhex(codecs['keccak'].Keccak().Keccak((len(body)*8,body.hex()),1088,512,256,False))[:4]
        mutations.append(('WOW',lambda x:codecs['base58'].encode((body+checksum).hex())))
        for coin,mutate in mutations:
            changed=copy.deepcopy(raw);changed[coin]['deposit_address']=mutate(changed[coin]['deposit_address']);hashes={c:m.sha(v['deposit_address'].encode()) for c,v in changed.items()}
            with self.assertRaises(t.Refusal):t.public_receive_targets(changed,hashes,codecs)
        for coin in ('LTC','WOW'):
            hashes=dict(expected);hashes[coin]='1'*64
            with self.assertRaises(t.Refusal):t.public_receive_targets(raw,hashes,codecs)
            changed=copy.deepcopy(raw);changed[coin]['expected_seed']=False
            with self.assertRaises(t.Refusal):t.public_receive_targets(changed,expected,codecs)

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

    def test_actual_child_uses_same_four_gets_and_target_source_must_be_present(self):
        codecs,raw,expected=fixture()
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory).resolve();stock=root/'plan.json';stock.write_bytes(m.canonical({'network':'mainnet','reference':str(REFERENCE),'relays':['ws://127.0.0.1:1234']}));stock.chmod(0o600)
            sources={'self_sha256':'1'*64,'observer_path':'/public/observer','observer_sha256':'2'*64,'helper_path':'/public/helper','helper_sha256':'3'*64,'stock_plan_path':str(stock),'stock_plan_sha256':m.sha(stock.read_bytes())}
            plan={'schema':3,'kind':'ordinary-stock-inventory','sources':sources,'peer':'peer-b','engine_pid':123,'valid_until':int(time.time())+3600,'expectedReceiveAddressSha256':expected}
            path=root/'review.json';path.write_bytes(m.canonical(plan));path.chmod(0o600);digest=m.sha(path.read_bytes());frames=[];calls=[]
            class Channel:
                enabled=True
                def __init__(self,*args):self.phase='ready';self.receive_targets=self.enabled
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

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--reference',type=Path,required=True);args,remaining=parser.parse_known_args();REFERENCE=args.reference.resolve();unittest.main(argv=[__file__,*remaining])
