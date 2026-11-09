/** Actual Python public invocation and actual Node admission statements, no credentials or profile. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import ts from 'typescript';
const root=fileURLToPath(new URL('../../',import.meta.url));
const path=resolve(root,'scripts/controlled-browser-stock-funding-remote-owner.mjs'),text=readFileSync(path,'utf8');
const source=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
const entry=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='runRemoteFundingOwner');
assert.ok(entry?.body);
// Stop before the platform, source, runtime, profile, or descriptor guards.
const boundary=entry.body.statements.findIndex(node=>ts.isExpressionStatement(node)&&node.expression.getText(source).startsWith("need(process.platform"));
assert.ok(boundary>0);
const statements=entry.body.statements.slice(0,boundary).map(node=>node.getText(source)).join('\n');
const admit=new Function('args','assertFundingRuntimeArguments','process','need','absolute','digest',statements);
const need=(ok,cause)=>{if(!ok)throw Error(cause);};
function check(args){let runtimeChecked=false;admit(args,()=>{runtimeChecked=true;},{env:{}},need,value=>typeof value==='string'&&resolve(value)===value,value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value));assert.ok(runtimeChecked);}
const script=`import importlib.util,json,pathlib,sys,types
from unittest.mock import patch
root=pathlib.Path(sys.argv[1]);spec=importlib.util.spec_from_file_location('public_parent',root/'scripts/controlled-browser-stock-funding-remote-controller.py');m=importlib.util.module_from_spec(spec);sys.modules[spec.name]=m;spec.loader.exec_module(m)
calls=[]
reader=types.SimpleNamespace(STOCK_FLEET=pathlib.Path('/tmp/fixed-fleet'),STOCK_FLEET_COMMIT='a'*40)
with patch.object(m,'clean_environment',return_value={}),patch.object(m,'preflight',side_effect=lambda argv,*rest:calls.append(argv)):
 m.phase_a(reader,{'cli':{'selection':'fixed-public-cli'},'pins':{'sourceCommit40':'a'*40}},pathlib.Path('/tmp/public-review.json'),'b'*64)
print(json.dumps({'public':calls[-1][2:],'private':m.node_command(pathlib.Path('/tmp/public-review.json'),'b'*64)[2:]}))`;
test('actual parent public and private commands match actual Node argument admission',()=>{
 const value=JSON.parse(execFileSync('/usr/bin/python3',['-I','-B','-c',script,root],{env:{PATH:'/usr/bin:/bin',PYTHONDONTWRITEBYTECODE:'1'},encoding:'utf8',timeout:10000,maxBuffer:4096}));
 check(value.public);check(value.private);
 assert.ok(!value.public.includes('--password-fd'));
 assert.throws(()=>check([...value.public,'--password-fd','3']),/remote_funding_arguments/);
 assert.throws(()=>check(value.private.slice(0,-2)),/remote_funding_arguments/);
});
