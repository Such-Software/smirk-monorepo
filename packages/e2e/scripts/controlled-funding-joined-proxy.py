"""Disposable process projection retaining the actual parent public framing and validation."""
import ast
import hashlib
import json
import os
from pathlib import Path
import re
import select
import subprocess
import sys
import time

config=json.loads(Path(sys.argv[1]).read_bytes())
source=Path(config['out'])/'reviewed-parent.py'
tree=ast.parse(source.read_bytes())
names={'Refusal','need','check_canceled','decode','canonical','digest','ready_matches','request_matches','reply_matches','result_matches','public_write','Lines'}
selected=[node for node in tree.body if isinstance(node,(ast.FunctionDef,ast.ClassDef)) and node.name in names]
assert {node.name for node in selected}==names
scope=dict(globals(),CANCELED=False,BRIDGE_LIMIT=4*1024*1024+128*1024,LINE_LIMIT=4*1024*1024+128*1024+4096,TOTAL_LIMIT=20*(4*1024*1024+128*1024+4096),PURPOSE='original-alice-browser-stock-funding')
exec(compile(ast.Module(body=selected,type_ignores=[]),str(source),'exec'),scope)
need=scope['need'];deadline=time.monotonic()+300
child=subprocess.Popen([sys.argv[2],sys.argv[3],'--remote-child',sys.argv[1]],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,pass_fds=(3,),env={'HOME':os.environ['HOME'],'PATH':'/usr/bin:/bin','LANG':'C','LC_ALL':'C'})
os.close(3)
choice={'extensionId':config['original']['extensionId'],'profileIdentitySha256':scope['digest'](scope['canonical'](config['profile']))}
record={'pins':{'sourceCommit40':config['source']['sourceCommit']}}
try:
    outgoing=scope['Lines'](child.stdout.fileno());incoming=scope['Lines'](0)
    value=outgoing.read(deadline);scope['ready_matches'](value,choice,record,config['reviewHash']);scope['public_write'](1,value,deadline)
    sequence=1
    while True:
        value=outgoing.read(deadline)
        if value.get('kind')=='controlled-stock-funding-remote-result':
            scope['result_matches'](value,choice,record,config['reviewHash'],config['review']['chromiumSha256'],config['operationIds'])
            code=child.wait(timeout=15);need(code==(0 if value['ok'] else 1),'proof_node_exit')
            need(not child.stderr.read(16385) and not outgoing.buffer and not child.stdout.read(1),'proof_extra_child_output')
            scope['public_write'](1,value,deadline);sys.exit(code)
        scope['request_matches'](value,sequence);scope['public_write'](1,value,deadline)
        reply=incoming.read(deadline);scope['reply_matches'](reply,sequence);scope['public_write'](child.stdin.fileno(),reply,deadline);sequence+=1
except BaseException as error:
    if isinstance(error,SystemExit):raise
    # No child payload or secret is printed. The local helper owns group cancellation.
    print(json.dumps({'ok':False,'cause':'joined_public_parent_refused','financialAuthority':False}),file=sys.stderr)
    sys.exit(1)
