import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {access,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {rollup} from 'rollup';
import {test} from 'node:test';
import {assessFirstUseFeeTemplate,matchAliceXmrIdentity,matchFirstUseChainInventory,readAliceBtcFirstUse,readHistoricalAliceXmrJoin,requireAliceBtcReadResult,verifyFirstUseLiveBtcListing} from './native-p8-alice-btc-first-use';
import {createAuthMethods} from '../../core/src/api/auth';
import {ApiClient} from '../../core/src/api/client';
import {generateMnemonicPhrase} from '../../core/src/hd';
import {deriveNostrIdentity} from '../../core/src/nostr/identity';
import {privateAliceBtcPlugin, diagnosticManifest, loginOnlyRules} from './native-p8-alice-btc-private-plugin';
import {estimateP2wpkhVsize} from '../../core/src/payments/utxo-size';

const candidate=(prefix:string, value:number)=>({id:prefix.repeat(64),value});
test('unselected Alice/BTC refuses before touching custody, evidence, or UI',async()=>{
  const forbidden=new Proxy({}, {get(){throw Error('unexpected owner or evidence read');}});
  await assert.rejects(readAliceBtcFirstUse(forbidden as never,forbidden as never,forbidden as never,
    ()=>{throw Error('unexpected owner check');}),/alice-btc-first-use-closed/);
});

test('private BTC read accepts the real bounded login adapter response and requires HTTP 200 on raw reads',async t=>{
  const identity=deriveNostrIdentity(generateMnemonicPhrase());
  t.after(()=>identity.privateKey.fill(0));
  let status=200;
  t.mock.method(globalThis,'fetch',async (url:string, options:RequestInit)=>{
    assert.equal(url,'https://wallet.fixture.invalid/auth/nostr');
    assert.equal(options.method,'POST');
    assert.equal(options.body,undefined);
    return status===200
      ?Response.json({is_new:false,user:{nostr_pubkey:identity.pubkeyHex}})
      :Response.json({error:'fixture refused'},{status});
  });
  const auth=createAuthMethods(new ApiClient('https://wallet.fixture.invalid'));
  const login=async()=>{
    const terminals:Promise<void>[]=[];
    const response=await auth.nostrLogin(identity,{
      signal:new AbortController().signal,timeoutMs:1_000,maxResponseBytes:16_384,
      trackTerminal(terminal){terminals.push(terminal);},
    });
    assert.equal(terminals.length,1);
    await terminals[0];
    return response;
  };
  const success=await login();
  assert.equal(success.status,undefined);
  const session=requireAliceBtcReadResult(success,'nostr-login');
  assert.ok('isNew' in session);
  assert.equal(session.isNew,false);
  assert.throws(()=>requireAliceBtcReadResult(success,'raw'),/read-refused/);
  assert.deepEqual(requireAliceBtcReadResult({status:200,data:{btc:123}},'raw'),{btc:123});
  for(const refusal of [401,403]){
    status=refusal;
    const response=await login();
    assert.equal(response.status,refusal);
    assert.throws(()=>requireAliceBtcReadResult(response,'nostr-login'),/read-refused/);
  }
});

test('BTC first-use fee uses the actual input count and normal dust behavior',()=>{
  const first=candidate('a',62153),topup=candidate('b',47848);
  assert.throws(()=>assessFirstUseFeeTemplate([first],1000n),/insufficient/);
  const two=assessFirstUseFeeTemplate([topup,first],1000n);
  assert.deepEqual(two,{inputCount:2,feeAtoms:String(estimateP2wpkhVsize(2,[43,31])),financialAuthority:false});
  const preferred=assessFirstUseFeeTemplate([first,candidate('b',110001)],1000n);
  assert.equal(preferred.inputCount,1);
  assert.equal(preferred.feeAtoms,String(estimateP2wpkhVsize(1,[43,31])));
  const oneWithDust=assessFirstUseFeeTemplate([candidate('a',100500)],1000n);
  assert.equal(oneWithDust.feeAtoms,'499');
});
test('duplicate inputs, shortfall, and over-cap computed fee refuse',()=>{
  assert.throws(()=>assessFirstUseFeeTemplate([candidate('a',62153),candidate('a',47848)],1000n),/input-template/);
  assert.throws(()=>assessFirstUseFeeTemplate([candidate('a',50000),candidate('b',50001)],1000n),/insufficient/);
  assert.throws(()=>assessFirstUseFeeTemplate([candidate('a',200000)],100000n),/fee-cap/);
});
const encode=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value));
const base={
  schema:1,kind:'alice-owned-btc-chain-watch',network:'bitcoin-mainnet',financialAuthority:false,
  minConfirmations:1,chainGenesis:'000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f',
  tipHeight:42,tipSha256:'1'.repeat(64),addressSha256:'2'.repeat(64),publicProofSha256:'3'.repeat(64),
  transaction:null,txidSha256:null,currentUnconfirmedUnspentCount:0,immatureCoinbaseCount:0,
  newOnly:false,currentOutpointDigests:['a'.repeat(64)],currentConfirmedUnspentCount:1,
  eligibleUnspentCount:1,eligibleAggregateSats:62153,
};
const full={...base,tipHeight:43,tipSha256:'4'.repeat(64),currentOutpointDigests:[...base.currentOutpointDigests,'b'.repeat(64)],
  currentConfirmedUnspentCount:2,eligibleUnspentCount:2,eligibleAggregateSats:162153};
const topUp={...full,newOnly:true,eligibleUnspentCount:1,eligibleAggregateSats:100000};
test('private first-use accepts exactly the fresh full watch and same-tip new-output delta',()=>{
  const match=(before:typeof base, added:typeof topUp, after:typeof full)=>
    matchFirstUseChainInventory(encode(before),encode(added),encode(after));
  assert.equal(match(base,topUp,full).eligibleAggregateSats,162153);
  assert.throws(()=>match(base,{...topUp,tipHeight:44},full),/receipts-differ/);
  assert.throws(()=>match(base,{...topUp,tipSha256:'5'.repeat(64)},full),/receipts-differ/);
  assert.throws(()=>match({...base,currentOutpointDigests:['c'.repeat(64)]},topUp,full),/receipts-differ/);
  assert.throws(()=>match(base,{...topUp,eligibleAggregateSats:99999},full),/chain-inventory/);
  assert.throws(()=>match(base,topUp,{...full,immatureCoinbaseCount:1}),/mainnet|witness/);
});

test('a later stable BTC height requires the identical confirmed inputs and aggregate',()=>{
  const address='fixture-primary';
  const first={txid:'1'.repeat(64),vout:0,value:62153,height:41};
  const added={txid:'2'.repeat(64),vout:1,value:100000,height:43};
  const proofId=(row:typeof first)=>{
    const index=Buffer.alloc(4);
    index.writeUInt32BE(row.vout);
    return createHash('sha256').update(Buffer.from(row.txid,'hex')).update(index).digest('hex');
  };
  const old={...base,currentOutpointDigests:[proofId(first)]};
  const sameTip={...full,currentOutpointDigests:[proofId(first),proofId(added)]};
  const chain=matchFirstUseChainInventory(encode(old),encode({...sameTip,newOnly:true,eligibleUnspentCount:1,eligibleAggregateSats:100000}),encode(sameTip));
  const listing={asset:'btc',address,utxos:[first,added]};
  const verify=(before:number,after:number,rows=listing.utxos)=>
    verifyFirstUseLiveBtcListing(chain,{...listing,utxos:rows},address,before,after);
  assert.equal(verify(44,44),2);
  assert.throws(()=>verify(42,42),/listing-scope/);
  assert.throws(()=>verify(44,45),/listing-scope/);
  assert.throws(()=>verify(44,44,[first,{...added,vout:2}]),/outpoints-changed/);
  assert.throws(()=>verify(44,44,[first,{...added,value:100001}]),/outpoints-changed/);
  assert.throws(()=>verify(44,44,[first,{...added,height:0}]),/listing-output/);
});


test('private policy files are written after successful ordinary output and preserve a failed graph error',async t=>{
  const root=await mkdtemp(join(tmpdir(),'smirk-private-btc-rollup-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const output=join(root,'packages','extension','dist');
  const input='private-policy-test-entry';
  const fixture=(code:string)=>({
    name:'private-policy-test-input',
    resolveId(id:string){return id===input?'\0'+input:null;},
    load(id:string){return id==='\0'+input?code:null;},
  });
  await assert.rejects(()=>rollup({input,plugins:[privateAliceBtcPlugin(root),
    fixture('import "./fixture-explicit-missing.js";')]}),/Could not resolve.*fixture-explicit-missing/);
  await assert.rejects(access(output),/ENOENT/);
  const bundle=await rollup({input,plugins:[privateAliceBtcPlugin(root),fixture('export const fixture = true;'),{
    name:'ordinary-policy-output-fixture',
    async writeBundle(){
      await writeFile(join(output,'manifest.json'),'ordinary manifest');
      await writeFile(join(output,'background.js'),'ordinary background');
    },
  }]});
  try {
    await bundle.write({dir:output,format:'es'});
    assert.deepEqual(JSON.parse(await readFile(join(output,'manifest.json'),'utf8')),diagnosticManifest);
    assert.deepEqual(JSON.parse(await readFile(join(output,'alice-primary-rules.json'),'utf8')),loginOnlyRules);
    assert.equal(await readFile(join(output,'background.js'),'utf8'),'chrome.runtime.onInstalled.addListener(() => {});\n');
  }finally{await bundle.close();}
});


test('the current Alice XMR digest must match the exact historical witness and configured backend',()=>{
  const digest=(data:Uint8Array|string)=>createHash('sha256').update(data).digest('hex');
  const address='4'+'1'.repeat(94), url='https://api.smirk.cash/api/v1';
  const backendIdentity32='2c6ab10718d94ae1adae9836d48acf574899ffa7755950df87646297a2d2624a';
  const row={schema:1,kind:'alice-r4-historical-xmr-configured-backend-join',
    walletFingerprint:'58cbdc9063aecc7e617c2c78b103d0cd93d72a126e460d0d5e154242e6722de3',
    currentXmrOwnerVerified:false,financialAuthority:false,historicalXmrAddressSha256:digest(address),
    historicalXmrWitnessSha256:'1'.repeat(64),backendIdentity32,nativeReceiptSha256:'2'.repeat(64),
    nativeLockedReceiptSha256:'3'.repeat(64),r4ReceiptSha256:'4'.repeat(64)};
  const raw=encode(row), proof=readHistoricalAliceXmrJoin(raw,digest(raw));
  assert.deepEqual(matchAliceXmrIdentity(address,url,'namespaced',proof),{
    xmrAddressSha256:row.historicalXmrAddressSha256,backendIdentity32,
  });
  assert.throws(()=>readHistoricalAliceXmrJoin(raw,'5'.repeat(64)),/join-digest/);
  for(const changed of [{...row,currentXmrOwnerVerified:true},{...row,walletFingerprint:'6'.repeat(64)},
    {...row,financialAuthority:true}]){
    const bytes=encode(changed);
    assert.throws(()=>readHistoricalAliceXmrJoin(bytes,digest(bytes)),/join-scope/);
  }
  assert.throws(()=>matchAliceXmrIdentity('4'+'2'.repeat(94),url,'namespaced',proof),/identity-changed/);
  assert.throws(()=>matchAliceXmrIdentity(address,url,'flat',proof),/identity-changed/);
  assert.throws(()=>matchAliceXmrIdentity(address,url+'/','namespaced',proof),/identity-changed/);
  assert.throws(()=>matchAliceXmrIdentity('',url,'namespaced',proof),/address-shape/);
});
