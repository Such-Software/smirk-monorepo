import './_chrome-stub';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {h, options, render} from 'preact';
import {Transaction,p2wpkh} from '@scure/btc-signer';
import {secp256k1} from '@noble/curves/secp256k1';
import {btcAddress, chainProviders, legacyAccountsFor, legacyCheckRecordKey, wipeLegacyAccounts, type UnlockedWallet, type LegacyFinding, type LegacyAccount} from '@smirk/core';
import {monero} from '@smirk/wasm';
import {walletKeystore, storage} from '../singletons';
import {sweepUtxoKey, sweepCryptonoteKeys} from '../tip-claim-handler';
import {assertOperationSession} from '../operation-auth';
import {LegacyFundsRoute} from '../routes/legacy-funds';
import {installFeeConsentDom} from './fee-consent-dom';
import {buttonsByText, byTestId, click, isDisabled, installMiniDom, miniDocument} from '../../../../ui/src/components/__tests__/mini-dom';

// Public BIP39 vector and synthetic provider state only.
const mnemonic = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const key = new Uint8Array(32).fill(7);
const btc = btcAddress(secp256k1.getPublicKey(key, true));
const ltc=p2wpkh(secp256k1.getPublicKey(key,true),{bech32:'ltc',pubKeyHash:0x30,scriptHash:0x32,wif:0xb0}).address!;
const wallet = {fingerprint:'cancellation-fixture', mnemonic, addresses:{btc, xmr:'synthetic-current-xmr', wow:'synthetic-current-wow'}, keys:{btc:{privateKey:key}, wow:{privateSpendKey:new Uint8Array(32).fill(9)}}} as unknown as UnlockedWallet;
const settle = async () => { for(let i=0;i<20;i++) await new Promise(resolve=>setImmediate(resolve)); };

async function providers(t:TestContext, asset:'btc'|'ltc'|'xmr'|'wow') {
  await walletKeystore.destroy();const activeWallet=await walletKeystore.createWallet({mnemonic,password:'synthetic-test-only',iterations:1000});t.after(()=>walletKeystore.destroy());
  t.mock.method(globalThis,'fetch',async()=>{throw Error('Unexpected external request in synthetic test.');});
  let signs=0,posts=0,quotes=0,failPost=false;
  const originalSign=Transaction.prototype.sign;
  t.mock.method(Transaction.prototype,'sign',function(this:Transaction,...args:Parameters<typeof originalSign>){signs++;return originalSign.apply(this,args);});
  const provider=(asset==='btc'||asset==='ltc')?chainProviders.utxo(asset):chainProviders.lws(asset);
  t.mock.method(provider,'listOutputs',async()=>({status:200,data:(asset==='btc'||asset==='ltc')?{utxos:[{txid:'ab'.repeat(32),vout:0,value:100000,height:10}]}:{outputs:[{amount:'5000000000000',public_key:'synthetic-output',tx_pub_key:'synthetic-txpub',index:0,global_index:1000,height:10,rct:'synthetic-rct',spend_key_images:[]}],per_byte_fee:1,fee_mask:1}}) as never);
  t.mock.method(provider,'broadcast',async()=>{posts++;if(failPost)throw Error('Synthetic submission outcome unknown.');return {status:200,data:{txid:'ab'.repeat(32),success:true,status:'ok'}} as never;});
  if(asset==='btc'||asset==='ltc')t.mock.method(chainProviders.utxo(asset),'estimateFee',async()=>({status:200,data:{model:'rate-estimate',fast:5,normal:2,slow:1}}));
  else {
    const lws=chainProviders.lws(asset);
    t.mock.method(lws,'getHeight',async()=>({status:200,data:{height:1000}}));
    t.mock.method(lws,'getRandomOutputs',async(count:number)=>({status:200,data:{outputs:Array.from({length:count},(_,i)=>({global_index:9000+i,public_key:`synthetic-decoy-${i}`,rct:'synthetic-rct'}))}}));
    t.mock.method(monero,'computeKeyImage',()=>JSON.stringify({success:true,data:'synthetic-key-image'}));
    t.mock.method(monero,'estimateFee',()=>JSON.stringify({success:true,data:1000000}));
    t.mock.method(monero,'quoteTransaction',(json:string)=>{quotes++;const p=JSON.parse(json);return JSON.stringify({success:true,data:{fee_atomic:'1000000',recipient_atomic:String(p.destinations[0].amount),input_atomic:p.inputs.reduce((n:bigint,i:{output:{amount:string}})=>n+BigInt(i.output.amount),0n).toString()}});});
    t.mock.method(monero,'signTransaction',(json:string)=>{signs++;assert.equal(JSON.parse(json).max_fee,'1000000');return JSON.stringify({success:true,data:{tx_hex:'00',tx_hash:'synthetic-txid',fee:1000000}});});
  }
  const invoke=(authorize?:()=>Promise<void>)=>(asset==='btc'||asset==='ltc')?sweepUtxoKey(asset,key,asset==='btc'?btc:ltc,activeWallet,{authorize}):sweepCryptonoteKeys(asset,key,key,`synthetic-source-${asset}`,activeWallet,{authorize});
  return {invoke,wallet:activeWallet,counts:()=>({signs,posts,quotes}),failPost(){failPost=true;}};
}

for(const asset of ['btc','ltc','xmr','wow'] as const) {
  test(`${asset} ordinary fee Cancel returns a refusal before any signature or POST`,async(t)=>{
    const p=await providers(t,asset),ui=installFeeConsentDom();t.after(()=>ui.close());let prompts=0;
    ui.beforeContinue(()=>{prompts++;assert.equal(p.counts().signs,0);assert.equal(p.counts().posts,0);click(buttonsByText(document.body as never,/^Cancel$/)[0]!);});
    const result=await p.invoke();assert.equal(result.ok,false);assert.equal(prompts,1);assert.equal(p.counts().signs,0);assert.equal(p.counts().posts,0);
    if(!result.ok)assert.match(result.error,/confirmation was canceled/);
    if(asset!=='btc'&&asset!=='ltc')assert.ok(p.counts().quotes>0);
  });
  test(`${asset} pre-sign consent context refusal remains a refusal and post-submit errors remain uncertain`,async(t)=>{
    const p=await providers(t,asset);
    const refused=await p.invoke(async()=>{throw Error('Synthetic changed payment source.');});
    assert.deepEqual(refused,{ok:false,error:'Synthetic changed payment source.'});assert.equal(p.counts().signs,0);assert.equal(p.counts().posts,0);
    p.failPost();await assert.rejects(p.invoke(async()=>{}),/submission outcome unknown/);assert.equal(p.counts().signs,1);assert.equal(p.counts().posts,1);
  });
}

// Execute the real owner with only derivation replaced to observe its exact
// temporary key arrays; the real sweep and finally cleanup remain in use.
test('the actual old-account owner wipes its derived keys after consent refusal',async(t)=>{
  const p=await providers(t,'xmr');
  const raw=await readFile(new URL('../legacy-funds.ts',import.meta.url),'utf8');
  const ast=ts.createSourceFile('legacy.ts',raw,ts.ScriptTarget.Latest,true);
  const fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='moveLegacyFunds');assert.ok(fn);
  const js=ts.transpileModule(fn.getText(ast).replace(/^export /,'')+';return moveLegacyFunds',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const accounts=[{kind:'cryptonote',asset:'xmr',source:'v1',address:'synthetic-old',privateSpendKey:new Uint8Array(32).fill(5),privateViewKey:new Uint8Array(32).fill(6)}] as LegacyAccount[];
  const move=new Function('legacyAccountsFor','wipeLegacyAccounts','sweepUtxoKey','sweepCryptonoteKeys','authorizeOperation','assertOperationSession',js)(()=>accounts,wipeLegacyAccounts,sweepUtxoKey,sweepCryptonoteKeys,()=>{throw Error('Authorization must follow consent.');},assertOperationSession);
  const result=await move(p.wallet,{asset:'xmr',address:'synthetic-old'},async()=>{throw Error('Not moved.');});
  assert.deepEqual(result,{ok:false,error:'Not moved.'});
  for(const account of accounts)if(account.kind==='cryptonote'){assert.ok(account.privateSpendKey.every(v=>v===0));assert.ok(account.privateViewKey.every(v=>v===0));}
});

test('the actual older-address route clears confirmation and busy state after Cancel without losing the finding',async(t)=>{
  const p=await providers(t,'btc'),wallet=p.wallet,restore=installMiniDom(),hooks=options as {requestAnimationFrame?:(callback:()=>void)=>void},previous=hooks.requestAnimationFrame;
  hooks.requestAnimationFrame=callback=>{setImmediate(callback);};
  const root=miniDocument.createElement('div'),accounts=legacyAccountsFor(mnemonic),account=accounts.find(a=>a.asset==='btc')!;
  const finding={asset:'btc',source:'m44',address:account.address,state:'funds',spendableAtomic:'100000',pendingAtomic:'0'} as LegacyFinding;
  wipeLegacyAccounts(accounts);
  const record={checkedAt:Date.now(),mode:'probe',findings:[finding]};await storage.set(legacyCheckRecordKey(wallet.fingerprint),record);
  try {
    render(h(LegacyFundsRoute,{wallet,session:null,onRefresh:async()=>{},onBack(){}}),root as never);await settle();
    click(byTestId(root,'legacy-move-btc')!);await settle();assert.ok(byTestId(root,'legacy-confirm'));
    click(buttonsByText(byTestId(root,'legacy-confirm')!,/^Cancel$/)[0]!);await settle();
    assert.equal(byTestId(root,'legacy-confirm'),null);assert.equal(isDisabled(byTestId(root,'legacy-move-btc')!),false);
    assert.equal(p.counts().signs,0);assert.equal(p.counts().posts,0);assert.deepEqual(await storage.get(legacyCheckRecordKey(wallet.fingerprint)),record);
    click(byTestId(root,'legacy-move-btc')!);await settle();assert.ok(byTestId(root,'legacy-confirm'));click(buttonsByText(byTestId(root,'legacy-confirm')!,/^Cancel$/)[0]!);await settle();
  } finally {render(null,root as never);hooks.requestAnimationFrame=previous;restore();}
});
