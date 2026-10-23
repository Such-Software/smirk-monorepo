#!/usr/bin/env python3
"""Inert two-way synthetic stock oracle. Never prints entropy, key, nonce or share.

Requires exact pinned source/wrappers and retained forced-vendor CMake evidence.
No setup, wallet imports, sockets, source mutation or private profile access.
Ciphertext/signature pairs travel only through anonymous subprocess pipes and
memory; output contains booleans/counts and source hashes only.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import resource
import subprocess
import sys
sys.dont_write_bytecode = True
Q = int('fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141', 16)
C_SHA = 'f4a850fe414f4a1c8f92f44a5c588cb3264b67a68afb1943e9d31d1ebd24d6d3'
C_COMMIT = '98679b41ab5f03bcc87a0849405de7dc34be04c4'
class Refusal(Exception): pass
class Parser(argparse.ArgumentParser):
    def error(self, message): raise Refusal('invalid_public_arguments')
def need(value, cause):
    if not value: raise Refusal(cause)
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def deny_network(event, args):
    if event in ('socket.connect', 'socket.bind'): raise Refusal('network_attempt_forbidden')
def scalar(entropy, label):
    for counter in range(1024):
        b=hashlib.sha256(b'Smirk synthetic OtVES fixture v2\0'+entropy+bytes([label])+counter.to_bytes(4,'big')).digest()
        if 0<int.from_bytes(b,'big')<Q: return b
    raise Refusal('synthetic_entropy_exhausted')
def main():
    parser=Parser(description=__doc__)
    for arg in ('reference','crypto-directory','binary'): parser.add_argument('--'+arg,required=True,type=Path)
    parser.add_argument('--native-sha256',required=True)
    a=parser.parse_args();resource.setrlimit(resource.RLIMIT_CORE,(0,0));sys.addaudithook(deny_network)
    spec=importlib.util.spec_from_file_location('public_oracle',Path(__file__).with_name('proof_verification_reference.py'));v=importlib.util.module_from_spec(spec);spec.loader.exec_module(v)
    v.verify_authority(a.reference,a.crypto_directory/'basicswap_v0.4.zip')
    c=a.crypto_directory/(C_COMMIT+'.tar.gz');need(sha(c)==C_SHA,'C_archive_differs')
    cache=a.crypto_directory/'build/CMakeCache.txt';values={}
    for line in cache.read_text().splitlines():
        if ':' in line and '=' in line and not line.startswith(('//','#')):
            key,value=line.split('=',1);values[key.split(':',1)[0]]=value
    wanted={'PROJECT_IGNORE_SYSTEM_LIB':'ON','VENDORED_LIBRARY_STATIC_BUILD':'ON','VENDORED_UPSTREAM_REF':C_COMMIT,'VENDORED_UPSTREAM_SHA':C_SHA,'VENDORED_UPSTREAM_URL':a.crypto_directory.resolve().as_uri()}
    need(all(values.get(k)==val for k,val in wanted.items()),'forced_vendor_configuration_required')
    from coincurve import PublicKey
    from coincurve import _libsecp256k1
    from coincurve.ecdsaotves import ecdsaotves_enc_sign,ecdsaotves_enc_verify,ecdsaotves_dec_sig,ecdsaotves_rec_enc_key
    need(sha(Path(_libsecp256k1.__file__))==a.native_sha256,'loaded_reference_library_differs')
    def rust(payload):
        p=subprocess.run([str(a.binary.resolve())],input=payload,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=30)
        need(p.returncode==0 and 740<len(p.stdout)<820,'rust_fixture_refused');return p.stdout
    for _ in range(8):
        entropy=os.urandom(32);x=scalar(entropy,1);y=scalar(entropy,2);packet=rust(entropy)
        X,Y,m=packet[:33],packet[33:66],packet[66:98];ct=packet[546:742];sig=packet[742:]
        need(X==PublicKey.from_secret(x).format() and Y==PublicKey.from_secret(y).format(),'synthetic_public_identity_differs')
        need(ecdsaotves_enc_verify(X,Y,m,ct),'stock_rejects_rust_ciphertext')
        need(sig[-1:]==b'\x01' and ecdsaotves_dec_sig(y,ct)==sig[:-1],'stock_decrypt_differs')
        need(ecdsaotves_rec_enc_key(Y,ct,sig[:-1])==y,'stock_extract_differs')
        stock=ecdsaotves_enc_sign(x,Y,m);reverse=rust(entropy+stock)
        need(reverse[546:742]==stock,'rust_did_not_use_exact_stock_ciphertext')
        need(reverse[742:-1]==ecdsaotves_dec_sig(y,stock) and reverse[-1:]==b'\x01','rust_decrypt_differs')
        need(ecdsaotves_rec_enc_key(Y,stock,reverse[742:-1])==y,'stock_extract_rust_completion_differs')
        del entropy,x,y,packet,ct,sig,stock,reverse
    print(json.dumps({'ok':True,'two_way_cases':8,'forced_vendor_cache_sha256':sha(cache),'loaded_library_sha256':a.native_sha256,'binary_sha256':sha(a.binary),'financial_authority':False,'retained_private_witnesses':False,'limits':'Transient synthetic inputs only; source/cache provenance is not reproducible-build or constant-time assurance.'},sort_keys=True))
if __name__=='__main__':
    try: main()
    except Refusal as e: print(json.dumps({'ok':False,'cause':str(e)}));sys.exit(1)
    except Exception: print(json.dumps({'ok':False,'cause':'synthetic_oracle_failed'}));sys.exit(1)
