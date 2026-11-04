#!/usr/bin/env python3
"""Public-only pinned stock verification of complete synthetic Rust proofs.

Entropy and witnesses are never logged or persisted. Only complete public proofs
cross the anonymous pipe; no C secret producer is imported or called. Context
blinding during coincurve import is not proof witness generation.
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
def main():
    parser=Parser(description=__doc__)
    for arg in ('reference','crypto-directory','binary'): parser.add_argument('--'+arg,required=True,type=Path)
    parser.add_argument('--native-sha256',required=True)
    a=parser.parse_args();resource.setrlimit(resource.RLIMIT_CORE,(0,0));sys.addaudithook(deny_network)
    spec=importlib.util.spec_from_file_location('public_oracle',Path(__file__).with_name('proof_verification_reference.py'));v=importlib.util.module_from_spec(spec);spec.loader.exec_module(v)
    v.verify_authority(a.reference,a.crypto_directory/'basicswap_v0.4.zip')
    need(sha(a.crypto_directory/(C_COMMIT+'.tar.gz'))==C_SHA,'C_archive_differs')
    cache=a.crypto_directory/'build/CMakeCache.txt';values={}
    for line in cache.read_text().splitlines():
        if ':' in line and '=' in line and not line.startswith(('//','#')):
            key,value=line.split('=',1);values[key.split(':',1)[0]]=value
    wanted={'PROJECT_IGNORE_SYSTEM_LIB':'ON','VENDORED_LIBRARY_STATIC_BUILD':'ON','VENDORED_UPSTREAM_REF':C_COMMIT,'VENDORED_UPSTREAM_SHA':C_SHA,'VENDORED_UPSTREAM_URL':a.crypto_directory.resolve().as_uri()}
    need(all(values.get(k)==val for k,val in wanted.items()),'forced_vendor_configuration_required')
    from coincurve import _libsecp256k1
    from coincurve.dleag import dleag_verify, verify_secp256k1_point, verify_ed25519_point
    need(sha(Path(_libsecp256k1.__file__))==a.native_sha256,'loaded_reference_library_differs')
    cases=0
    for scenario in range(5):
        for context in range(4):
            child=subprocess.run([str(a.binary.resolve())],input=bytes([scenario,context])+os.urandom(32),stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=120)
            need(child.returncode==0 and len(child.stdout)==48893,'rust_complete_proof_refused')
            proof=child.stdout
            need(verify_secp256k1_point(proof[:33]) and verify_ed25519_point(proof[33:65]),'public_points_refused')
            need(dleag_verify(proof),'stock_rejects_complete_rust_proof')
            cases+=1
    print(json.dumps({'ok':True,'complete_public_proofs':cases,'forced_vendor_cache_sha256':sha(cache),'loaded_library_sha256':a.native_sha256,'binary_sha256':sha(a.binary),'financial_authority':False,'retained_private_witnesses':False,'limits':'Stock receives only complete synthetic public proofs. Context association is synthetic, not authentication; cache provenance is not reproducible-build or side-channel assurance.'},sort_keys=True))
if __name__=='__main__':
    try: main()
    except Refusal as e: print(json.dumps({'ok':False,'cause':str(e)}));sys.exit(1)
    except Exception: print(json.dumps({'ok':False,'cause':'synthetic_public_oracle_failed'}));sys.exit(1)
