/** Synthetic purposes have separate, fixed execution surfaces. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
const source=await readFile(new URL('../native-leader-funding-qualification.ts',import.meta.url),'utf8');
const tree=ts.createSourceFile('qualification.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='currentNativeLeaderFundingQualification');assert.ok(node);
const body=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace('export function','function');
const reader=(value:unknown,location:unknown)=>new Function('nativeLeaderFundingQualification','location',body+';return currentNativeLeaderFundingQualification();')(value,location);
const tuple={schema:1,purpose:'synthetic-native-leader-postsign',origin:'http://127.0.0.1:9000',clientSourceCommit40:'a'.repeat(40),nativeSourceDigest32:'b'.repeat(64),productWasmDigest32:'c'.repeat(64),productGlueDigest32:'d'.repeat(64),walletWasmDigest32:'e'.repeat(64)};
test('shipping source is closed and the existing post-sign purpose remains extension-only',()=>{
 const declaration=tree.statements.filter(ts.isVariableStatement).flatMap(n=>[...n.declarationList.declarations]).find(n=>n.name.getText(tree)==='nativeLeaderFundingQualification');assert.equal(declaration?.initializer?.kind,ts.SyntaxKind.NullKeyword);
 assert.throws(()=>reader(null,{protocol:'http:',origin:tuple.origin}));assert.equal(reader(tuple,{protocol:'chrome-extension:'}),tuple);
 assert.throws(()=>reader(tuple,{protocol:'http:',origin:tuple.origin}));
});
test('follower funding requires the exact same loopback origin and a complete public artifact tuple',()=>{
 const value={...tuple,purpose:'synthetic-native-follower-funding'};assert.equal(reader(value,{protocol:'http:',origin:value.origin}),value);
 for(const location of [{protocol:'chrome-extension:'},{protocol:'http:',origin:'http://127.0.0.1:9001'},{protocol:'https:',origin:value.origin}])assert.throws(()=>reader(value,location));
 for(const bad of [{...value,purpose:'caller-approved'},{...value,origin:'http://localhost:9000'},{...value,origin:'http://user@127.0.0.1:9000'},{...value,nativeSourceDigest32:''},{...value,clientSourceCommit40:''}])assert.throws(()=>reader(bad,{protocol:'http:',origin:bad.origin}));
});

test('settlement controller qualification is distinct and bound to one exact loopback origin',()=>{
 const value={...tuple,purpose:'synthetic-native-settlement-wallet'};assert.equal(reader(value,{protocol:'http:',origin:value.origin}),value);
 for(const location of [{protocol:'chrome-extension:'},{protocol:'moz-extension:'},{protocol:'http:',origin:'http://127.0.0.1:9001'},{protocol:'https:',origin:value.origin}])assert.throws(()=>reader(value,location));
 for(const origin of ['https://127.0.0.1:9000','http://localhost:9000','http://user@127.0.0.1:9000','http://127.0.0.1:9000/path','http://127.0.0.1'])assert.throws(()=>reader({...value,origin},{protocol:'http:',origin}));
});

test('maker I/O is a separate fixed HTTP purpose and cannot inherit an extension grant',()=>{
 const value={...tuple,purpose:'synthetic-native-maker-io'};assert.equal(reader(value,{protocol:'http:',origin:value.origin}),value);
 for(const location of [{protocol:'chrome-extension:'},{protocol:'http:',origin:'http://127.0.0.1:9001'},{protocol:'https:',origin:value.origin}])assert.throws(()=>reader(value,location));
});
