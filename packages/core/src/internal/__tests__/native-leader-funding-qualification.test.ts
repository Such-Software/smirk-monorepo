/** Synthetic purposes have separate, fixed execution surfaces. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
const source=await readFile(new URL('../native-leader-funding-qualification.ts',import.meta.url),'utf8');
const tree=ts.createSourceFile('qualification.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='currentNativeLeaderFundingQualification');assert.ok(node);
const raw=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='readNativeLeaderFundingQualification');assert.ok(raw);
const body=ts.transpileModule(raw.getText(tree)+'\n'+node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace('export function','function');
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


// Proposed regressions only until exact source admission and test approval.
const historicalFunctions=tree.statements.filter(n=>ts.isFunctionDeclaration(n)&&['readNativeLeaderFundingQualification','currentNativeLeaderFundingQualification','currentSyntheticHistoricalSettlementQualification','assertSyntheticHistoricalSettlementBinding'].includes(n.name?.text??''));
const historicalBody=ts.transpileModule(historicalFunctions.map(n=>n.getText(tree)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace(/export function/g,'function');
function history(value:unknown,location:unknown,client:unknown=tuple.clientSourceCommit40,top=true){
 const frame:{top?:unknown}={};frame.top=top?frame:{};
 return new Function('nativeLeaderFundingQualification','location','window','syntheticClientSourceIdentity',historicalBody+';return {current:currentSyntheticHistoricalSettlementQualification,initial:currentNativeLeaderFundingQualification,assert:assertSyntheticHistoricalSettlementBinding};')(value,location,frame,client);
}
const cold=Object.freeze({...tuple,purpose:'synthetic-native-settlement-wallet',nativeBuildSourceCommit40:'9'.repeat(40),historicalId32:'1'.repeat(64),historicalSession32:'2'.repeat(64),historicalGraphDigest32:'3'.repeat(64)});
const loaded={sourceCommit40:cold.nativeBuildSourceCommit40,nativeInputsDigest32:cold.nativeSourceDigest32,productWasmDigest32:cold.productWasmDigest32,productGlueDigest32:cold.productGlueDigest32,walletWasmDigest32:cold.walletWasmDigest32};
const stored={session32:cold.historicalSession32,graphDigest32:cold.historicalGraphDigest32};
test('cold-only exact admitted native build remains distinct from current client and cannot create an original',()=>{
 const api=history(cold,{protocol:'http:',origin:cold.origin});assert.equal(api.current(),cold);
 assert.equal(api.assert(cold.historicalId32,loaded,stored),cold);assert.notEqual(cold.nativeBuildSourceCommit40,cold.clientSourceCommit40);
 assert.throws(()=>api.initial());assert.throws(()=>history(null,{protocol:'http:',origin:cold.origin}).current());
});
test('historical qualification refuses missing, mutable, foreign purpose, client, frame and surface data',()=>{
 for(const value of [{...cold},Object.freeze({...cold,purpose:'synthetic-native-follower-funding'}),Object.freeze({...cold,historicalSession32:undefined}),Object.freeze({...cold,nativeBuildSourceCommit40:undefined}),Object.freeze({...cold,extra:true})])
  assert.throws(()=>history(value,{protocol:'http:',origin:cold.origin}).current());
 assert.throws(()=>history(cold,{protocol:'http:',origin:'http://127.0.0.1:9001'}).current());
 assert.throws(()=>history(cold,{protocol:'chrome-extension:'}).current());
 assert.throws(()=>history(cold,{protocol:'http:',origin:cold.origin},'f'.repeat(40)).current());
 assert.throws(()=>history(cold,{protocol:'http:',origin:cold.origin},cold.clientSourceCommit40,false).current());
});
test('historical binding refuses wrong actual case, stored identity and every artifact component',()=>{
 const api=history(cold,{protocol:'http:',origin:cold.origin});
 assert.throws(()=>api.assert('4'.repeat(64),loaded,stored));
 for(const key of ['session32','graphDigest32'])assert.throws(()=>api.assert(cold.historicalId32,loaded,{...stored,[key]:'4'.repeat(64)}));
 for(const key of Object.keys(loaded))assert.throws(()=>api.assert(cold.historicalId32,{...loaded,[key]:'f'.repeat(key==='sourceCommit40'?40:64)},stored));
});
test('qualification, actual tuple and stored record getters are refused without reading them',()=>{
 let reads=0;const api=history(cold,{protocol:'http:',origin:cold.origin});
 const tupleGetter={...loaded,get walletWasmDigest32(){reads++;return loaded.walletWasmDigest32;}};
 const storedGetter={...stored,get session32(){reads++;return stored.session32;}};
 const configGetter=Object.freeze({...cold,get historicalId32(){reads++;return cold.historicalId32;}});
 assert.throws(()=>api.assert(cold.historicalId32,tupleGetter,stored));assert.throws(()=>api.assert(cold.historicalId32,loaded,storedGetter));
 assert.throws(()=>history(configGetter,{protocol:'http:',origin:cold.origin}).current());assert.equal(reads,0);
});
