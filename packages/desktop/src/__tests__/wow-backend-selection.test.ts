/** Synthetic normal-desktop storage and actual Send dispatcher; no wallet or network. */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import {ChromeLocalStorage} from '../../../core/src/state/platform';
import {readBackendConfig,resolveBackend,BACKEND_CONFIG_KEY} from '../../../core/src/api/backend-config';
import {WowLedgerRefusal} from '../../../core/src/payments/wow-spend-ledger-record';
import {chainProviders} from '@smirk/core';
import {lwsProviderGeneration,utxoProviderGeneration} from '../../../core/src/internal/wallet-authority';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import {PaymentFeeRefusal} from '../../../extension/src/popup/fee-plan-refusal';
import {readChromeStoreValues} from '../chrome-shim';

const fallback={url:'https://example.invalid/api/v1',apiStyle:'namespaced' as const};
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
 const js=ts.transpileModule(hash.getText(feeAst)+'\n'+pick('captureSendFeeScope',feeAst)+'\n'+pick('preflightWowBackendSelection')+'\n'+pick('send')+'\nreturn send;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 class OtherRefusal extends Error {}
 const read=async (...args:Parameters<typeof readBackendConfig>)=>{const value=await readBackendConfig(...args);afterRead();return value;};
 const send=new Function('assertOperationSession','api','readBackendConfig','storage','WowLedgerRefusal','utxoRecipientOutputBytes','ltcSpendLedger','sendAuthorized','LtcLedgerRefusal','WowEnrollmentConfirmationRefusal','PaymentFeeRefusal','chainProviders','utxoProviderGeneration','lwsProviderGeneration','sha256','bytesToHex',js)(()=>{},api,read,storage,WowLedgerRefusal,()=>null,{},async(_wallet:unknown,_fields:unknown,_exclude:unknown,_control:unknown,_lease:unknown,_operationAuthorized:unknown,feeScope:{current():void})=>{assert.ok(Object.isFrozen(feeScope));feeScope.current();authorized++;return {ok:true};},OtherRefusal,OtherRefusal,PaymentFeeRefusal,chainProviders,utxoProviderGeneration,lwsProviderGeneration,sha256,bytesToHex);
 return {storage,send,api,rows,get authorized(){return authorized;},unavailable(){readFailure=true;},change(next:string,style='namespaced'){url=next;dialect=style;generation++;},onRead(fn:()=>void){afterRead=fn;}};
}
const fields={fromAssetId:'wow',amountAtomic:1n,toAddress:'synthetic',feeRateSatPerVb:1,sweep:false};
test('normal desktop default remains usable for display but requires explicit durable selection before WOW confirmation',async()=>{
 const f=await fixture();const choice=await resolveBackend(f.storage,fallback);assert.equal(choice.stored,false);
 const denied=await f.send({},fields);assert.equal(denied.ok,false);assert.match(denied.error,/Settings > Backend/);assert.match(denied.error,/Check server/);assert.match(denied.error,/Use this server/);assert.equal(f.authorized,0);assert.equal(f.rows.has(BACKEND_CONFIG_KEY),false);
 await f.storage.set(BACKEND_CONFIG_KEY,{...fallback,chosenAt:1});assert.equal((await f.send({},fields)).ok,true);assert.equal(f.authorized,1);
 await f.storage.remove(BACKEND_CONFIG_KEY);assert.equal((await f.send({},fields)).ok,false);assert.equal(f.authorized,1);
});
test('existing custom backend is never rewritten and mismatches or malformed records refuse',async()=>{
 const f=await fixture(),custom={url:'https://custom.invalid/api/v1',apiStyle:'flat',chosenAt:2};await f.storage.set(BACKEND_CONFIG_KEY,custom);f.change(custom.url,'flat');assert.equal((await f.send({},fields)).ok,true);
 f.change(fallback.url);const denied=await f.send({},fields);assert.equal(denied.ok,false);assert.match(denied.error,/Settings > Backend/);assert.deepEqual(await readBackendConfig(f.storage),custom);
 await f.storage.set(BACKEND_CONFIG_KEY,{...fallback,chosenAt:'invalid'});assert.equal((await f.send({},fields)).ok,false);assert.equal(f.authorized,1);
});
test('unreadable selection and a backend change during read remain fail closed',async()=>{
 const f=await fixture();f.unavailable();const unavailable=await f.send({},fields);assert.equal(unavailable.ok,false);assert.match(unavailable.error,/Could not read/);assert.equal(f.authorized,0);
 const g=await fixture();await g.storage.set(BACKEND_CONFIG_KEY,{...fallback,chosenAt:1});g.onRead(()=>g.change('https://other.invalid/api/v1'));const changed=await g.send({},fields);assert.equal(changed.ok,false);assert.match(changed.error,/routing_changed/);assert.equal(g.authorized,0);
});


test('actual fee scope and refusal identity reject wallet drift before delegated send',async()=>{
 const f=await fixture(),wallet={fingerprint:'synthetic-wallet'};await f.storage.set(BACKEND_CONFIG_KEY,{...fallback,chosenAt:1});
 f.onRead(()=>{wallet.fingerprint='changed-wallet';});
 const refused=await f.send(wallet,fields);assert.equal(refused.ok,false);assert.match(refused.error,/wallet or payment source changed/);assert.equal(f.authorized,0);
});
