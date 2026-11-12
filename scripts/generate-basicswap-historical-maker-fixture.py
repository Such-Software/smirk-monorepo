#!/usr/bin/env python3
"""Retain exact historical maker bytes for inert archive regression coverage only."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

ROOT=Path(__file__).resolve().parents[1]
COMMIT='71f44a34e5842b92f7cb0e90ddd744d4a7b7d00d'
BLOB='ae6f4606c6143c0f179e7af739c7b9f435ffaee6'
SHA='1e4d3a133421ed110377804dfeb7a8816d7e7dfdfb271055c9e26252c6b6735d'
SOURCE='scripts/control-basicswap-stock-maker.py'
TAKER='scripts/control-basicswap-stock-taker.py'
TAKER_BLOB='3d5a29111040eb0171ae86c25ee1b11239cea4db'
TAKER_SHA='7bcd9c743dd3ec4b2b7359a986fcc63433fb776b3deb9e7b85ab7096b76bafb1'
RETIRE='scripts/retire-basicswap-unstarted-case.py'
RETIRE_BLOB='a1e3ef1688ceb265c535455f287ef2b6fc5e354e'
RETIRE_SHA='333c5c6d4323557b79ac04a0a383fc74b62a68fa913f7c13363e42a7c7a939f2'
MESSAGING='scripts/prepare-basicswap-messaging.py'
MESSAGING_BLOB='4ba0461b3bcb428b441d11d5644fa7de13339f2a'
MESSAGING_SHA='e19b044fcce320cc3991db9da7b3b7fff761cc6e3c23159006c0576ca52020db'
OUT=ROOT/'scripts/tests/fixtures/historical-stock-maker'


def main():
    p=argparse.ArgumentParser(description=__doc__);m=p.add_mutually_exclusive_group(required=True)
    m.add_argument('--write',action='store_true');m.add_argument('--check',action='store_true');args=p.parse_args()
    manifest={'schema':1,'purpose':'historical fundless tests only','sourceCommit':COMMIT,'sourcePath':SOURCE,'gitBlob':BLOB,'sha256':SHA,'taker':{'sourcePath':TAKER,'gitBlob':TAKER_BLOB,'sha256':TAKER_SHA},'retirement':{'sourcePath':RETIRE,'gitBlob':RETIRE_BLOB,'sha256':RETIRE_SHA},'messaging':{'sourcePath':MESSAGING,'gitBlob':MESSAGING_BLOB,'sha256':MESSAGING_SHA}}
    metadata=(json.dumps(manifest,sort_keys=True,indent=2)+'\n').encode()
    if args.write:
        raw=subprocess.check_output(['git','--no-replace-objects','show',COMMIT+':'+SOURCE],cwd=ROOT)
        blob=subprocess.check_output(['git','--no-replace-objects','rev-parse',COMMIT+':'+SOURCE],cwd=ROOT,text=True).strip()
        if blob!=BLOB or hashlib.sha256(raw).hexdigest()!=SHA:raise SystemExit('Historical source identity differs')
        taker=subprocess.check_output(['git','--no-replace-objects','show',COMMIT+':'+TAKER],cwd=ROOT)
        if subprocess.check_output(['git','--no-replace-objects','rev-parse',COMMIT+':'+TAKER],cwd=ROOT,text=True).strip()!=TAKER_BLOB or hashlib.sha256(taker).hexdigest()!=TAKER_SHA:raise SystemExit('Historical taker identity differs')
        retire=subprocess.check_output(['git','--no-replace-objects','show',COMMIT+':'+RETIRE],cwd=ROOT)
        if subprocess.check_output(['git','--no-replace-objects','rev-parse',COMMIT+':'+RETIRE],cwd=ROOT,text=True).strip()!=RETIRE_BLOB or hashlib.sha256(retire).hexdigest()!=RETIRE_SHA:raise SystemExit('Historical retirement identity differs')
        messaging=subprocess.check_output(['git','--no-replace-objects','show',COMMIT+':'+MESSAGING],cwd=ROOT)
        if subprocess.check_output(['git','--no-replace-objects','rev-parse',COMMIT+':'+MESSAGING],cwd=ROOT,text=True).strip()!=MESSAGING_BLOB or hashlib.sha256(messaging).hexdigest()!=MESSAGING_SHA:raise SystemExit('Historical messaging identity differs')
        OUT.mkdir(parents=True,exist_ok=True);(OUT/'messaging.py.txt').write_bytes(messaging);(OUT/'retirement.py.txt').write_bytes(retire);(OUT/'taker.py.txt').write_bytes(taker);(OUT/'maker.py.txt').write_bytes(raw);(OUT/'manifest.json').write_bytes(metadata)
    else:
        if hashlib.sha256((OUT/'messaging.py.txt').read_bytes()).hexdigest()!=MESSAGING_SHA or (OUT/'manifest.json').read_bytes()!=metadata or hashlib.sha256((OUT/'maker.py.txt').read_bytes()).hexdigest()!=SHA or hashlib.sha256((OUT/'taker.py.txt').read_bytes()).hexdigest()!=TAKER_SHA or hashlib.sha256((OUT/'retirement.py.txt').read_bytes()).hexdigest()!=RETIRE_SHA:raise SystemExit('Historical fixture differs')
    print('Historical maker fixture verified; no runtime source or receipt rebound.')

if __name__=='__main__':main()
