import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {projectOrdinaryLeaderInitializers,ordinaryLeaderFixtureSelection,projectLegacyReadyMakerEntrance,assertReadyBackupCombinedProduct} from './basicswap-ordinary-leader-projection.mjs';
import {admitReadyBackup,readyBackupFailureDiagnostic,readyBackupDeniedRequestKind,allowedReadyBackupRequest,readyBackupLeaderEntry,allowedReadyBackupExtensionRequest} from './basicswap-native-ready-backup.mjs';
const path=new URL('../../core/src/internal/native-ordinary-leader-admission.ts',import.meta.url);
const native={buildSourceCommit:'1'.repeat(40),sourceManifestSha256:'2'.repeat(64),wasmSha256:'3'.repeat(64),moduleSha256:'4'.repeat(64)};
const policy=ordinaryLeaderFixtureSelection(native,'5'.repeat(64),'/private/tmp/owned/extension','BasicSwap/LTC-WOW/leader-settlement/v1');
async function load(source){const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;return import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));}
test('actual closed selectors project separate original and cold policy without changing the source',async()=>{
 const source=await readFile(path,'utf8');const original=await load(projectOrdinaryLeaderInitializers(source,path.pathname,{reviewedOrdinaryLeaderAdmission:policy.initial,reviewedHistoricalLeaderSupport:policy.historical}).source);
 const cold=await load(projectOrdinaryLeaderInitializers(source,path.pathname,{reviewedOrdinaryLeaderAdmission:null,reviewedHistoricalLeaderSupport:policy.historical}).source);
 assert.deepEqual(original.currentOrdinaryLeaderAdmission(),policy.initial);assert.equal(cold.currentOrdinaryLeaderAdmission(),null);assert.deepEqual(cold.currentHistoricalLeaderSupport(),policy.historical);
 const closed=projectOrdinaryLeaderInitializers(source,path.pathname,{reviewedOrdinaryLeaderAdmission:null,reviewedHistoricalLeaderSupport:null}).source;
 assert.equal((await load(closed)).currentOrdinaryLeaderAdmission(),null);assert.equal((await load(closed)).currentHistoricalLeaderSupport(),null);
 assert.equal(await readFile(path,'utf8'),source);
});
test('projection refuses executable, duplicated, missing and nested lookalike selectors',()=>{
 for(const source of ['export const field=Boolean(true);','export const field=null;export const field=false;','export const other=null;','function f(){const field=null;}'])assert.throws(()=>projectOrdinaryLeaderInitializers(source,'fixture.ts',{field:true}));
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

test('cold document loads only its graph while shared WASM remains exact-origin and inventory bound',()=>{
 const id='a'.repeat(32),original=readyBackupLeaderEntry(id,'original',true),cold=readyBackupLeaderEntry(id,'retry',true);
 assert.notEqual(cold,original);assert.equal(new URL('backup-fixture.js',cold).pathname,'/cold/backup-fixture.js');
 assert.equal(readyBackupLeaderEntry(id,'retry',false),original);
 const files=new Set(['/cold/backup-fixture.js','/cold/assets/one.js','/wasm/smirk_wasm_bg.wasm']);
 for(const path of files)assert.equal(allowedReadyBackupExtensionRequest('chrome-extension://'+id+path,cold,files,'GET'),true);
 for(const [url,method] of [['chrome-extension://'+'b'.repeat(32)+'/cold/backup-fixture.js','GET'],['chrome-extension://'+id+'/assets/one.js','GET'],['chrome-extension://'+id+'/cold/backup-fixture.js?unreviewed','GET'],['chrome-extension://'+id+'/cold/backup-fixture.js','POST'],['chrome-extension://'+id+':123/cold/backup-fixture.js','GET'],['chrome-extension://test@'+id+'/cold/backup-fixture.js','GET']])assert.equal(allowedReadyBackupExtensionRequest(url,cold,files,method),false);
});
test('actual Vite cold preload helper resolves to the staged cold inventory',async()=>{
 const {build}=await import('vite');const result=await build({configFile:false,envDir:false,base:'/cold/',publicDir:false,logLevel:'silent',plugins:[{name:'bounded-cold-graph',resolveId(id){if(id.startsWith('fixture:'))return '\0'+id;},load(id){if(id==='\0fixture:entry')return 'export async function first(){return import("fixture:child")} export async function second(){return import("fixture:other")}';if(id==='\0fixture:child'||id==='\0fixture:other')return 'import {value} from "fixture:shared";export const run=()=>value;';if(id==='\0fixture:shared')return 'export const value=globalThis.performance.now();';}}],build:{write:false,minify:false,modulePreload:{polyfill:false},rollupOptions:{input:'fixture:entry',preserveEntrySignatures:'strict',output:{entryFileNames:'entry.js',chunkFileNames:'assets/[name]-[hash].js'}}}});
 assert(!Array.isArray(result));let helper;
 for(const row of result.output.filter(row=>row.type==='chunk')){const tree=ts.createSourceFile('compiled.js',row.code,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);for(const statement of tree.statements)if(ts.isVariableStatement(statement))for(const d of statement.declarationList.declarations)if(ts.isIdentifier(d.name)&&d.name.text==='assetsURL')helper=new Function('return '+d.initializer.getText(tree))();}
 assert.equal(typeof helper,'function');const files=new Set(result.output.map(row=>'/cold/'+row.fileName));
 for(const row of result.output.filter(row=>row.type==='chunk'))assert(files.has(helper(row.fileName)));
});
