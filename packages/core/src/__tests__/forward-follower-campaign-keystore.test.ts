import {extensionPageOkFor} from './extension-page-fixture';
/** Actual keystore campaign methods with modeled storage, wallet and locks. No live authority. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {ChromeLocalStorage,capturedChromeLocalStorageMatches} from '../state/platform';

async function fixture(ltc:'legacy'|'ledger'='ledger',wow:'legacy'|'ledger'='ledger') {
 const text=await readFile(new URL('../keystore.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('keystore.ts',text,ts.ScriptTarget.Latest,true);
 const owner=tree.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='WalletKeystore');assert(owner&&ts.isClassDeclaration(owner));
 const names=['enrollForwardFollowerCampaign','consumeForwardCampaignInstallation','assertForwardCampaignInstallation','forwardCampaignInstallationSignal'];
 const methods=owner.members.filter(node=>ts.isMethodDeclaration(node)&&ts.isIdentifier(node.name)&&names.includes(node.name.text));
 assert.equal(methods.length,names.length);
 const unit=ts.createSourceFile('model.ts','export class WalletKeystore{'+methods.map(node=>node.getText(tree)).join('\n')+'}',ts.ScriptTarget.Latest,true);
 const transformed=ts.transform(unit,[context=>{const visit=(node:ts.Node):ts.VisitResult<ts.Node>=>{
  if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword)return context.factory.createCallExpression(context.factory.createPropertyAccessExpression(context.factory.createIdentifier('Promise'),'resolve'),undefined,[context.factory.createIdentifier('testBridge')]);
  return ts.visitEachChild(node,visit,context);
 };return node=>ts.visitNode(node,visit) as ts.SourceFile;}]);
 const printed=ts.createPrinter().printFile(transformed.transformed[0]!);transformed.dispose();
 const code=ts.transpileModule(printed,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 class WowLedgerRefusal extends Error{constructor(readonly cause:string){super(cause);}}
 const listeners=new Set<(...args:any[])=>void>(),area=Object.freeze({async get(){return{};},async set(){},async remove(){}}),chromeEvents=Object.freeze({addListener(f:(...args:any[])=>void){listeners.add(f);},removeListener(f:(...args:any[])=>void){listeners.delete(f);}});
 const fingerprint='12'.repeat(32),wallet={fingerprint,sessionExpiresAtMs:Date.now()+300000},storage=new ChromeLocalStorage({storage:{local:area,onChanged:chromeEvents}}),signal=new AbortController(),session=new AbortController();
 const owners=new WeakMap(),enrollments=new WeakMap(),attempts=new WeakSet(),events:string[]=[];
 const policy:any={walletFingerprint:fingerprint,extensionId:'a'.repeat(32),expiresAtMs:Date.now()+300000,backend:{url:'https://backend.example/',dialect:'flat'}};
 let selected:any=policy,product=true,backend='https://backend.example/',duringVerify=async()=>{};
 const bridge={assertForwardFollowerCampaignProduct(){if(!product)throw Error('product changed');}};
 const api={getBaseUrl:()=>backend,getWalletApiStyle:()=> 'flat',getBackendGeneration:()=>1};
 const top:any={};top.top=top;
 const host={chrome:{runtime:{id:policy.extensionId,getManifest:()=>({manifest_version:3})},storage:{local:area,onChanged:chromeEvents}}};
 const Model=new Function('exports','currentForwardFollowerCampaign','forwardCampaignAttempts','forwardCampaignEnrollments','ltcWalletOwners','capturedChromeLocalStorageMatches','WowLedgerRefusal','canonicalJson','KEYSTORE_KEY','testBridge','api','globalThis','location','window','extensionPageOk',code+';return exports.WalletKeystore;')({},()=>selected,attempts,enrollments,owners,capturedChromeLocalStorageMatches,WowLedgerRefusal,JSON.stringify,'keystore',bridge,api,host,{protocol:'chrome-extension:',hostname:policy.extensionId},top,extensionPageOkFor({protocol:'chrome-extension:',hostname:policy.extensionId}));
 Model.firstNativeLeaderRequiresLedger=()=>false;
 const instance:any=new Model();Object.assign(instance,{storage,cached:wallet,lockGeneration:1,sessionResources:session,syntheticLeaderOrigin:false,followerOnly:false,
  assertUnlockedWallet(value:unknown){if(value!==wallet||session.signal.aborted)throw Error('wallet revoked');},
  async loadKeystore(){return {fingerprint};},async verifyPassword(value:string){events.push('password');if(value!=='correct')throw Error('wrong password');await duringVerify();},
  async beginLtcSpend(){events.push('open-ltc');return {mode:ltc,assertCurrent(){},async close(){events.push('close-ltc');}};},
  async beginWowSpend(){events.push('open-wow');return {mode:wow,assertCurrent(){},async close(){events.push('close-wow');}};},
  async installLtcSpendLedger(value:unknown){events.push('install-ltc');assert(Model.consumeForwardCampaignInstallation(value,instance,storage,'ltc'));Model.assertForwardCampaignInstallation(value,instance,storage,'ltc');ltc='ledger';},
  async installWowSpendLedger(value:unknown){events.push('install-wow');assert(Model.consumeForwardCampaignInstallation(value,instance,storage,'wow'));Model.assertForwardCampaignInstallation(value,instance,storage,'wow');wow='ledger';}});owners.set(wallet,instance);
 return {instance,wallet,storage,listeners,signal,session,policy,Model,events,enrollments,owners,
  changeSource(){selected={...policy};},changeProduct(){product=false;},changeBackend(){backend='https://other.example/';},onVerify(f:()=>Promise<void>){duringVerify=f;}};
}
test('existing authenticated ledgers are reopened without installation',async()=>{
 const f=await fixture();await f.instance.enrollForwardFollowerCampaign(f.wallet,'correct',f.signal.signal);
 assert.equal(f.events.some(value=>value.startsWith('install-')),false);assert.equal(f.events.filter(value=>value==='close-ltc').length,2);assert.equal(f.events.filter(value=>value==='close-wow').length,2);
 assert.equal(f.enrollments.has(f.wallet),false);assert.equal(f.listeners.size,0);
});
test('missing ledgers install once each, then both read back before the campaign returns',async()=>{
 for(const modes of [['legacy','legacy'],['ledger','legacy'],['legacy','ledger']] as const){const f=await fixture(...modes);
  await f.instance.enrollForwardFollowerCampaign(f.wallet,'correct',f.signal.signal);
  assert.equal(f.events.includes('install-ltc'),modes[0]==='legacy');assert.equal(f.events.includes('install-wow'),modes[1]==='legacy');
  assert.ok(f.events.lastIndexOf('open-ltc')>f.events.indexOf('password'));assert.ok(f.events.lastIndexOf('open-wow')>f.events.indexOf('password'));
  await assert.rejects(f.instance.enrollForwardFollowerCampaign(f.wallet,'correct',f.signal.signal));}
});
test('wrong wallet, storage, password, source, backend, and product refuse without installation',async()=>{
 for(const fault of ['wallet','storage','password','source','backend','product'] as const){const f=await fixture('legacy','legacy');
  if(fault==='source')f.onVerify(async()=>f.changeSource());if(fault==='backend')f.changeBackend();if(fault==='product')f.changeProduct();
  if(fault==='storage')Object.defineProperty(f.storage,'get',{value:async()=>undefined});
  await assert.rejects(f.instance.enrollForwardFollowerCampaign(fault==='wallet'?{}:f.wallet,fault==='password'?'wrong':'correct',f.signal.signal));
  assert.equal(f.events.some(value=>value.startsWith('install-')),false);assert.equal(f.enrollments.has(f.wallet),false);assert.equal(f.listeners.size,0);}
});
test('a substituted storage subscription is refused before its getter can run',async()=>{
 const f=await fixture('legacy','legacy');let reads=0;Object.defineProperty(f.storage,'subscribe',{get(){reads++;throw Error('getter executed');}});
 await assert.rejects(f.instance.enrollForwardFollowerCampaign(f.wallet,'correct',f.signal.signal));assert.equal(reads,0);
 assert.equal(f.events.some(value=>value.startsWith('install-')),false);
});
test('concurrent capture, abort and stale session refuse before any installer',async()=>{
 for(const fault of ['abort','session','concurrent'] as const){const f=await fixture('legacy','legacy');let release!:()=>void;
  f.onVerify(()=>new Promise<void>(yes=>{release=yes;}));const first=f.instance.enrollForwardFollowerCampaign(f.wallet,'correct',f.signal.signal);
  while(!release)await new Promise(yes=>setImmediate(yes));
  if(fault==='abort')f.signal.abort();else if(fault==='session')f.session.abort();else await assert.rejects(f.instance.enrollForwardFollowerCampaign(f.wallet,'correct',f.signal.signal));
  release();if(fault==='concurrent')await first;else await assert.rejects(first);
  if(fault!=='concurrent')assert.equal(f.events.some(value=>value.startsWith('install-')),false);
  assert.equal(f.enrollments.has(f.wallet),false);assert.equal(f.listeners.size,0);}
});
test('installation permits are per wallet, owner, storage and chain and cannot be replayed',async()=>{
 const f=await fixture('legacy','ledger');let release!:()=>void;const original=f.instance.installLtcSpendLedger;
 f.instance.installLtcSpendLedger=async(value:unknown)=>{assert.throws(()=>f.Model.consumeForwardCampaignInstallation(value,{},f.storage,'ltc'));
  assert.equal(f.Model.consumeForwardCampaignInstallation({},f.instance,f.storage,'ltc'),false);
  await original.call(f.instance,value);assert.throws(()=>f.Model.consumeForwardCampaignInstallation(value,f.instance,f.storage,'ltc'));
  await new Promise<void>(yes=>{release=yes;});};
 const work=f.instance.enrollForwardFollowerCampaign(f.wallet,'correct',f.signal.signal);while(!release)await new Promise(yes=>setImmediate(yes));release();await work;
 assert.throws(()=>f.Model.assertForwardCampaignInstallation(f.wallet,f.instance,f.storage,'ltc'));
});
test('wrong password can be retried before installation; an aborted installer cannot continue to the next ledger',async()=>{
 const retry=await fixture('legacy','ledger');await assert.rejects(retry.instance.enrollForwardFollowerCampaign(retry.wallet,'wrong',retry.signal.signal));
 await retry.instance.enrollForwardFollowerCampaign(retry.wallet,'correct',retry.signal.signal);assert(retry.events.includes('install-ltc'));
 const f=await fixture('legacy','legacy');let release!:()=>void;
 f.instance.installLtcSpendLedger=async(value:unknown)=>{assert(f.Model.consumeForwardCampaignInstallation(value,f.instance,f.storage,'ltc'));
  const live=f.Model.forwardCampaignInstallationSignal(value,f.instance,f.storage,'ltc');
  await new Promise<void>(yes=>{release=yes;});assert.equal(live.aborted,true);f.Model.assertForwardCampaignInstallation(value,f.instance,f.storage,'ltc');};
 const work=f.instance.enrollForwardFollowerCampaign(f.wallet,'correct',f.signal.signal);while(!release)await new Promise(yes=>setImmediate(yes));
 f.signal.abort();release();await assert.rejects(work);assert.equal(f.events.includes('install-wow'),false);assert.equal(f.enrollments.has(f.wallet),false);
});
test('ledger inspection retains both the primary and retirement failures without starting installation',async()=>{
 const f=await fixture('legacy','legacy'),primary=Error('primary'),cleanup=Error('cleanup');
 f.instance.beginLtcSpend=async()=>({mode:'legacy',assertCurrent(){throw primary;},async close(){throw cleanup;}});
 await assert.rejects(f.instance.enrollForwardFollowerCampaign(f.wallet,'correct',f.signal.signal),error=>error instanceof AggregateError&&error.errors[0]===primary&&error.errors[1]===cleanup);
 assert.equal(f.events.some(value=>value.startsWith('install-')),false);assert.equal(f.listeners.size,0);
});
