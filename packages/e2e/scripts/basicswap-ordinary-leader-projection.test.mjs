import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {projectOrdinaryLeaderInitializers,ordinaryLeaderFixtureSelection,projectLegacyReadyMakerEntrance,assertReadyBackupCombinedProduct} from './basicswap-ordinary-leader-projection.mjs';
import {admitReadyBackup,readyBackupFailureDiagnostic,readyBackupDeniedRequestKind,allowedReadyBackupRequest} from './basicswap-native-ready-backup.mjs';
const path=new URL('../../core/src/internal/native-ordinary-leader-admission.ts',import.meta.url);
const native={buildSourceCommit:'1'.repeat(40),sourceManifestSha256:'2'.repeat(64),wasmSha256:'3'.repeat(64),moduleSha256:'4'.repeat(64)};
const policy=ordinaryLeaderFixtureSelection(native,'5'.repeat(64),'/private/tmp/owned/extension','BasicSwap/LTC-WOW/leader-settlement/v1');
async function load(source){const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;return import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));}
test('actual closed selectors project separate original and cold policy without changing the source',async()=>{
 const source=await readFile(path,'utf8');const original=await load(projectOrdinaryLeaderInitializers(source,path.pathname,{reviewedOrdinaryLeaderAdmission:policy.initial,reviewedHistoricalLeaderSupport:policy.historical}).source);
 const cold=await load(projectOrdinaryLeaderInitializers(source,path.pathname,{reviewedOrdinaryLeaderAdmission:null,reviewedHistoricalLeaderSupport:policy.historical}).source);
 assert.deepEqual(original.currentOrdinaryLeaderAdmission(),policy.initial);assert.equal(cold.currentOrdinaryLeaderAdmission(),null);assert.deepEqual(cold.currentHistoricalLeaderSupport(),policy.historical);
 assert.equal((await load(source)).currentOrdinaryLeaderAdmission(),null);assert.equal(await readFile(path,'utf8'),source);
});
test('projection refuses already active, duplicated, missing and nested lookalike selectors',()=>{
 for(const source of ['export const field=true;','export const field=null;export const field=false;','export const other=null;','function f(){const field=null;}'])assert.throws(()=>projectOrdinaryLeaderInitializers(source,'fixture.ts',{field:true}));
 assert.match(projectOrdinaryLeaderInitializers('export const field=false;','fixture.ts',{field:true}).source,/true/);
});
test('ordinary mode is named, loopback-owned, mutually exclusive and cannot be enabled through environment',()=>{
 const args=['--admission','/tmp/a','--admission-sha','1'.repeat(64),'--peer-pkg','/tmp/p','--wallet-pkg','/tmp/w','--out','/tmp/o','--browser','chromium'];
 const selected=admitReadyBackup([...args,'--ordinary-leader'],{});assert.equal(selected.ordinaryLeader,true);assert.equal(selected.signedIntent,true);assert.equal(selected.savedFile,true);
 for(const extra of [['--ordinary-leader','--signed-intent'],['--ordinary-leader=1']])assert.throws(()=>admitReadyBackup([...args,...extra],{}));
 assert.throws(()=>admitReadyBackup([...args,'--ordinary-leader'],{VITE_ORDINARY:'true'}));
});

test('legacy positive creator projection leaves the real source closed and forwards only the reviewed private argument tuple',async()=>{
 const path=new URL('../../extension/src/popup/protocol-owner.tsx',import.meta.url),source=await readFile(path,'utf8');
 const run=text=>{const tree=ts.createSourceFile('owner.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='createNativeMaker');const code=ts.transpileModule(node.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;const calls=[];return{calls,invoke:new Function('currentOrdinaryLeaderAdmission','currentHistoricalLeaderSupport','fail','createNativeMakerOwned',code+';return createNativeMaker;')(()=>null,()=>null,()=>{throw Error('closed');},(...args)=>{calls.push(args);return'private-fixture-owner';})};};
 const closed=run(source);await assert.rejects(closed.invoke({},[],'public'));assert.deepEqual(closed.calls,[]);
 const projected=projectLegacyReadyMakerEntrance(source,path.pathname),fixture=run(projected.source),input={},relays=[],signal=new AbortController().signal;
 assert.equal(await fixture.invoke(input,relays,'public',signal),'private-fixture-owner');assert.deepEqual(fixture.calls,[[input,relays,'public',signal]]);
 assert.equal(await readFile(path,'utf8'),source);assert.notEqual(projected.originalSha256,projected.projectedSha256);
 assert.throws(()=>projectLegacyReadyMakerEntrance('export function other(){}','other.ts'));
 assert.throws(()=>projectLegacyReadyMakerEntrance('export function createNativeMaker(other){}','other.ts'));
});
test('both governed combined products qualify, foreign and incomplete products refuse',()=>{
 for(const selector of ['browser-funded-leader,browser-owned-follower','browser-funded-leader,browser-owned-follower-recovery'])assert.doesNotThrow(()=>assertReadyBackupCombinedProduct(selector));
 for(const selector of [null,'browser-funded-leader','browser-owned-follower-recovery','browser-funded-leader,browser-owned-follower-recovery,foreign'])assert.throws(()=>assertReadyBackupCombinedProduct(selector));
});

test('governed native selector chooses its exact export boundary and known refusal stays sanitized',async()=>{
 assert.equal(assertReadyBackupCombinedProduct('browser-funded-leader,browser-owned-follower'),'f1-fixture');
 assert.equal(assertReadyBackupCombinedProduct('browser-funded-leader,browser-owned-follower-recovery'),'recovery-fixture');
 const {FundedGuardRefusal}=await import('../../../scripts/basicswap-funded-leader-wasm.mjs');
 assert.deepEqual(readyBackupFailureDiagnostic(new FundedGuardRefusal('Recovery API differs from the selected boundary')),[{stage:'primary',kind:'native-export-guard',cause:'recovery-exports'}]);
 const secret='unrelated private payload';assert(!JSON.stringify(readyBackupFailureDiagnostic(new FundedGuardRefusal(secret))).includes(secret));
 assert(!JSON.stringify(readyBackupFailureDiagnostic(new Error('Recovery API differs from the selected boundary'))).includes('recovery-exports'));
});

test('denied request classification preserves refusal and excludes URL values',()=>{
 const origin='http://127.0.0.1:39571',url=origin+'/unselected/wallet/heights?private-test-value';
 assert.equal(readyBackupDeniedRequestKind(url,origin),'revoked-test-backend');assert.equal(allowedReadyBackupRequest(url,origin,new Set(),'GET'),false);
 assert.equal(readyBackupDeniedRequestKind('https://private.example.invalid/path?private-test-value',origin),'foreign-origin');
 assert.equal(readyBackupDeniedRequestKind('not a url',origin),'malformed-url');
});
