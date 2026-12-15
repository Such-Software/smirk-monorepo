/** Synthetic normal-desktop storage and actual Send dispatcher; no wallet or network. */
import '../../../extension/src/popup/__tests__/_chrome-stub';
import {executeApproval, type ExecuteApprovalDeps} from '../../../extension/src/dapp-popup/execute-approval';
import type {ApprovalRequest} from '@such-software/smirk-dapp-api';
import {DEFAULT_SESSION_STATE} from '@smirk/core';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import {ChromeLocalStorage} from '../../../core/src/state/platform';
import {readBackendConfig,readEffectiveBackendConfig,resolveBackend,DEFAULT_BACKEND_URL,BACKEND_CONFIG_KEY} from '../../../core/src/api/backend-config';
import {WowLedgerRefusal} from '../../../core/src/payments/wow-spend-ledger-record';
import {chainProviders} from '@smirk/core';
import {lwsProviderGeneration,utxoProviderGeneration} from '../../../core/src/internal/wallet-authority';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import {PaymentFeeRefusal} from '../../../extension/src/popup/fee-plan-refusal';
import {readChromeStoreValues} from '../chrome-shim';

const fallback={url:DEFAULT_BACKEND_URL,apiStyle:'namespaced' as const};
async function fixture(){
 const rows=new Map<string,unknown>();let readFailure=false;
 const tauri={async has(key:string){if(readFailure)throw Error('synthetic unavailable');return rows.has(key);},async get(key:string){return rows.get(key);},async entries(){return [...rows.entries()];}};
 const area={get:(keys:string|string[]|null)=>readChromeStoreValues(tauri,keys),async set(items:Record<string,unknown>){for(const [k,v] of Object.entries(items))rows.set(k,v);},async remove(keys:string|string[]){for(const k of typeof keys==='string'?[keys]:keys)rows.delete(k);}};
 const storage=new ChromeLocalStorage({storage:{local:area,onChanged:{addListener(){},removeListener(){}}}});
 let generation=0,url=fallback.url,dialect='namespaced',authorized=0,afterRead:()=>void=()=>{};
 const api={getBackendGeneration:()=>generation,getBaseUrl:()=>url,getWalletApiStyle:()=>dialect};
 const source=await readFile(new URL('../../../extension/src/popup/send-handler.ts',import.meta.url),'utf8');const ast=ts.createSourceFile('send-handler.ts',source,ts.ScriptTarget.Latest,true);
 const pick=(name:string,tree=ast)=>{const n=tree.statements.find(x=>ts.isFunctionDeclaration(x)&&x.name?.text===name);assert.ok(n);return n.getText(tree).replace(/^export /,'');};
 const feeSource=await readFile(new URL('../../../extension/src/popup/send-fee-consent.ts',import.meta.url),'utf8'),feeAst=ts.createSourceFile('send-fee-consent.ts',feeSource,ts.ScriptTarget.Latest,true);
 const hash=feeAst.statements.find(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(declaration=>ts.isIdentifier(declaration.name)&&declaration.name.text==='hash'));assert.ok(hash);
 const js=ts.transpileModule(hash.getText(feeAst)+'\n'+pick('captureSendFeeScope',feeAst)+'\n'+pick('preflightPrivacyBackendSelection')+'\n'+pick('send')+'\nreturn { send, preflightPrivacyBackendSelection };',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 class OtherRefusal extends Error {}
 const read=async (...args:Parameters<typeof readEffectiveBackendConfig>)=>{const value=await readEffectiveBackendConfig(...args);afterRead();return value;};
 const {send,preflightPrivacyBackendSelection}=new Function('assertOperationSession','api','readEffectiveBackendConfig','storage','WowLedgerRefusal','utxoRecipientOutputBytes','ltcSpendLedger','sendAuthorized','LtcLedgerRefusal','PaymentFeeRefusal','chainProviders','utxoProviderGeneration','lwsProviderGeneration','sha256','bytesToHex',js)(()=>{},api,read,storage,WowLedgerRefusal,()=>null,{},async(_wallet:unknown,_fields:unknown,_exclude:unknown,_control:unknown,_lease:unknown,_operationAuthorized:unknown,feeScope:{current():void})=>{assert.ok(Object.isFrozen(feeScope));feeScope.current();authorized++;return {ok:true,txid:"fixture-transaction"};},OtherRefusal,PaymentFeeRefusal,chainProviders,utxoProviderGeneration,lwsProviderGeneration,sha256,bytesToHex);
 return {storage,send,preflightPrivacyBackendSelection,api,rows,get authorized(){return authorized;},unavailable(){readFailure=true;},change(next:string,style='namespaced'){url=next;dialect=style;generation++;},onRead(fn:()=>void){afterRead=fn;}};
}
const fields={fromAssetId:'wow',amountAtomic:1n,toAddress:'synthetic',feeRateSatPerVb:1,sweep:false};
test('fresh official default admits WOW and XMR without writing a selection', async () => {
 const f = await fixture();
 assert.equal((await resolveBackend(f.storage, fallback)).stored, false);
 for (const fromAssetId of ['wow', 'xmr']) {
   assert.equal((await f.send({}, { ...fields, fromAssetId })).ok, true);
 }
 assert.equal(f.authorized, 2);
 assert.equal(f.rows.has(BACKEND_CONFIG_KEY), false);
 f.change('https://other.invalid/api/v1');
 assert.equal((await f.send({}, fields)).refusalCode, 'backend_selection_required');
 assert.equal(f.authorized, 2);
});

test('website approvals delegate WOW and XMR to the same verified default', async () => {
 const f = await fixture();
 const wallet = { fingerprint: 'website-fixture' } as ExecuteApprovalDeps['wallet'];
 const deps: ExecuteApprovalDeps = {
   wallet,
   api: { ...f.api, getWalletApiStyle: () => 'namespaced', setAccessToken() {} },
   assertOperationSession: current => assert.equal(current, wallet),
   authorizeOperation: async () => assert.fail('the send dispatcher owns authorization'),
   ensureWasmInit: async () => {},
   readBootstrapCache: async () => ({
     accessToken: 'fixture-token', bootstrap: {userId: 'fixture-user'},
   } as Awaited<ReturnType<ExecuteApprovalDeps['readBootstrapCache']>>),
   send: f.send,
   loadState: async () => DEFAULT_SESSION_STATE,
   updateState: async () => assert.fail('synthetic delegation produces no journal row'),
   claimPublicTip: async () => assert.fail('unexpected claim'),
   knownBackends: async () => [],
 };
 for (const asset of ['wow', 'xmr'] as const) {
   const request = { kind: 'requestPayment', asset, amount: '1', address: 'synthetic',
     origin: { origin: 'https://example.invalid' } } as ApprovalRequest;
   const result = await executeApproval(request, { kind: 'requestPayment' }, deps);
   assert.deepEqual(result, { kind: 'requestPayment', approved: true,
     result: { success: true, txid: 'fixture-transaction' } });
 }
 assert.equal(f.authorized, 2);
 assert.equal(f.rows.has(BACKEND_CONFIG_KEY), false);
});

test('present malformed or legacy records never fall back to the official default', async () => {
 const f = await fixture();
 for (const record of [null, false, '', { ...fallback }, { ...fallback, chosenAt: -1 }]) {
   await f.storage.set(BACKEND_CONFIG_KEY, record);
   for (const fromAssetId of ['wow', 'xmr']) {
     assert.equal((await f.send({}, { ...fields, fromAssetId })).refusalCode, 'backend_selection_required');
   }
   assert.equal(f.rows.get(BACKEND_CONFIG_KEY), record);
 }
 assert.equal(f.authorized, 0);
});

test('existing custom backend is never rewritten and mismatches or malformed records refuse',async()=>{
 const f=await fixture(),custom={url:'https://custom.invalid/api/v1',apiStyle:'flat',chosenAt:2};await f.storage.set(BACKEND_CONFIG_KEY,custom);f.change(custom.url,'flat');assert.equal((await f.send({},fields)).ok,true);
 f.change(fallback.url);const denied=await f.send({},fields);assert.equal(denied.ok,false);assert.equal(denied.refusalCode,'backend_selection_required');assert.deepEqual(await readBackendConfig(f.storage),custom);
 await f.storage.set(BACKEND_CONFIG_KEY,{...fallback,chosenAt:'invalid'});assert.equal((await f.send({},fields)).ok,false);assert.equal(f.authorized,1);
});
test('unreadable selection and a backend change during read remain fail closed',async()=>{
 const f=await fixture();f.unavailable();const unavailable=await f.send({},fields);assert.equal(unavailable.ok,false);assert.match(unavailable.error,/Could not read/);assert.equal(f.authorized,0);
 const g=await fixture();await g.storage.set(BACKEND_CONFIG_KEY,{...fallback,chosenAt:1});g.onRead(()=>g.change('https://other.invalid/api/v1'));
 await assert.rejects(g.preflightPrivacyBackendSelection({}), (err: unknown) =>
   err instanceof WowLedgerRefusal && err.cause === 'routing_changed');
 // The dispatcher deliberately keeps internal refusal codes out of the UI.
 g.change(fallback.url);
 const changed=await g.send({},fields);
 assert.equal(changed.ok,false);
 assert.equal(changed.error,'WOW payment unavailable. Check Activity before trying again.');
 assert.equal(g.authorized,0);
});


test('actual fee scope and refusal identity reject wallet drift before delegated send',async()=>{
 const f=await fixture(),wallet={fingerprint:'synthetic-wallet'};await f.storage.set(BACKEND_CONFIG_KEY,{...fallback,chosenAt:1});
 f.onRead(()=>{wallet.fingerprint='changed-wallet';});
 const refused=await f.send(wallet,fields);assert.equal(refused.ok,false);assert.match(refused.error,/wallet or payment source changed/);assert.equal(f.authorized,0);
});
