import './_chrome-stub';
import {api,utxoAddressAt,UtxoAddressBook,createUtxoSpendPlan,invalidateCapabilities} from '@smirk/core';
import {sha256} from '@noble/hashes/sha256';
import {validateSignedProtocolLtcPlan} from '../../../../core/src/payments/utxo-spend-ledger';
import {readLeaderFunding,leaderOwnership,availableLeaderFunding,leaderCoins} from '../native-leader-funding';
import {LEGACY_NATIVE_CHAIN_PAIR} from '@smirk/core';
import {utxoLedgerNetwork} from '../../../../core/src/payments/utxo-spend-ledger';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {HDKey} from '@scure/bip32';
import {secp256k1} from '@noble/curves/secp256k1';
import {Address,OutScript,Transaction,p2wpkh} from '@scure/btc-signer';
import {bytesToHex,hexToBytes} from '@noble/hashes/utils';
import {estimateP2wpkhVsize} from '../../../../core/src/payments/utxo-size';
import {signUtxoSessionTransaction} from '../utxo-session-signing';

const LTC={bech32:'ltc',pubKeyHash:0x30,scriptHash:0x32,wif:0xb0};
async function declarations(file:URL,names:string[]){
 const text=await readFile(file,'utf8'),tree=ts.createSourceFile(file.pathname,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const selected=tree.statements.filter(n=>ts.isFunctionDeclaration(n)&&names.includes(n.name?.text??'')||ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&names.includes(d.name.text)));
 assert(names.every(name=>selected.some(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name||ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&d.name.text===name))));
 return ts.transpileModule(selected.map(n=>n.getText(tree).replace(/^export\s+/,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
}
const ownerCode=await declarations(new URL('../protocol-owner.tsx',import.meta.url),['selectLeaderTemplate','selectLtcLeaderTemplate','signSettlementFundingPlan','utxoMaximum','completeLeaderPlan']);
const capCode=await declarations(new URL('../native-maker-settlement-policy.ts',import.meta.url),['positive','assertFirstMakerFundingCaps']);
const refuse=(cause:string):never=>{throw Error(cause);};
const caps=new Function('refuse','U64',capCode+';return assertFirstMakerFundingCaps;')(refuse,(1n<<64n)-1n);
function synthetic(count:number,rate=1000,feeCap=1000000,change=true){
 const seed=crypto.getRandomValues(new Uint8Array(32)),account=HDKey.fromMasterSeed(seed).derive("m/84'/2'/0'");seed.fill(0);
 const child=account.derive('m/0/0');assert(child.privateKey&&account.privateKey&&account.chainCode);
 const owner=p2wpkh(secp256k1.getPublicKey(child.privateKey,true),LTC);assert(owner.address);
 const wallet={keys:{},fingerprint:'test',addresses:{ltc:owner.address},sessionSecrets:{ltc:{privateKey:account.privateKey.slice(),chainCode:account.chainCode.slice()}}};
 child.wipePrivateData();account.wipePrivateData();
 const value=120000,amount=count*value-(change?10000:500),proposal={amount_from:String(amount),fee_from:String(rate)};
 const policy={proposal,fees:{fundingAtoms:String(feeCap),successAtoms:'1000',refundAtoms:String(amount),refundSpendAtoms:String(amount)},ltcAllocationAtoms:String(2*amount+feeCap+1000)};
 const session={pair:LEGACY_NATIVE_CHAIN_PAIR,wallet,check(){},controller:new AbortController(),remainingMs:()=>10000,deadline:2000000000};
 const firstMakerCases=new WeakMap([[session,{}]]);
 const bindings={sha256,createUtxoSpendPlan,utxoAddressAt,readLeaderFunding,leaderOwnership,utxoLedgerNetwork,OutScript,Address,LTC,Transaction,fail:refuse,uint:BigInt,MONEY:2100000000000000n,firstMakerCases,assertFirstMakerFundingCaps:caps,assertFirstMakerCase:()=>({policy}),crypto,bytesToHex,hexToBytes,estimateP2wpkhVsize,signUtxoSessionTransaction};
 const actual=new Function(...Object.keys(bindings),ownerCode+';return {selectLeaderTemplate,selectLtcLeaderTemplate,signSettlementFundingPlan,completeLeaderPlan};')(...Object.values(bindings));
 const inputs=Array.from({length:count},(_,i)=>({txid:(i+1).toString(16).padStart(64,'0'),vout:0,value,height:1}));
 const lease={asset:'ltc',mode:'ledger',walletFingerprint:'test',assertCurrent(){},excludedInputs:()=>new Set(),provider:{listOutputs:async()=>({data:{asset:'ltc',address:owner.address,utxos:inputs}})}};
 const select=()=>actual.selectLeaderTemplate(session,proposal,lease);
 return {select,actual,wallet,amount,owner,inputs,policy,close(){wallet.sessionSecrets.ltc.privateKey.fill(0);wallet.sessionSecrets.ltc.chainCode.fill(0);}};
}
function signed(f:ReturnType<typeof synthetic>,selected:any){
 const template=selected.template,ownerScript=bytesToHex(f.owner.script);
 const plan={schema:1,version:2,lockTime:0,inputs:template.inputs.map((i:any)=>({txid:i.txid,vout:i.vout,valueAtoms:i.value,ownerScript,sequence:i.sequence})),
  outputs:[{script:'0020'+'02'.repeat(32),valueAtoms:String(f.amount)},...(template.change?[{script:template.change.script,valueAtoms:template.change.value}]:[])],amountAtoms:String(f.amount),feeAtoms:template.maxFee,feeRate:selected.feeRate};
 const raw=f.actual.signSettlementFundingPlan(f.wallet,plan,selected.ownership),tx=Transaction.fromRaw(hexToBytes(raw));
 const total=plan.inputs.reduce((n:bigint,i:any)=>n+BigInt(i.valueAtoms),0n),paid=plan.outputs.reduce((n:bigint,o:any)=>n+BigInt(o.valueAtoms),0n);
 assert.equal(total-paid,BigInt(plan.feeAtoms));assert.equal(tx.inputsLength,plan.inputs.length);assert.equal(tx.outputsLength,plan.outputs.length);
 for(let i=0;i<plan.outputs.length;i++){assert.equal(bytesToHex(tx.getOutput(i).script!),plan.outputs[i]!.script);assert.equal(tx.getOutput(i).amount,BigInt(plan.outputs[i]!.valueAtoms));}
 return tx;
}
test('actual native selector and signer cover SegWit weight at the negotiated sat/kvB rate',async()=>{
 for(const count of [1,2,3,4,10])for(const rate of [1000,1001,5000]){
  const f=synthetic(count,rate);try{
   const selected=await f.select(),tx=signed(f,selected),fee=BigInt(selected.template.maxFee);
   assert.equal(selected.feeRate,rate/1000);
   assert.equal(fee,(BigInt(estimateP2wpkhVsize(count,[43,31]))*BigInt(rate)+999n)/1000n);
   assert(fee*1000n>=BigInt(tx.vsize)*BigInt(rate),'retained fee must cover the actual signed vsize');
  }finally{f.close();}
 }
});
test('actual native selection includes CompactSize input-count growth',async()=>{
 for(const count of [252,253]){const f=synthetic(count,1000,1000000);try{
  // Ensure every input is needed and still leave sufficient non-dust change.
  f.policy.proposal.amount_from=String(120000*count-50000);f.amount=Number(f.policy.proposal.amount_from);
  const selected=await f.select(),tx=signed(f,selected);
  assert.equal(tx.inputsLength,count);assert(BigInt(selected.template.maxFee)>=BigInt(tx.vsize));
 }finally{f.close();}}
});
test('dust change becomes fee without adding an output or underpaying the signed transaction',async()=>{
 const f=synthetic(1,1000,1000000,false);try{const selected=await f.select();assert.equal(selected.template.change,null);const tx=signed(f,selected);assert.equal(tx.outputsLength,1);assert(BigInt(selected.template.maxFee)>=BigInt(tx.vsize));}finally{f.close();}
});
test('corrected weight cannot bypass the original case funding cap',async()=>{
 const minimum=estimateP2wpkhVsize(1,[43,31]);
 const tooLow=synthetic(1,1000,minimum-1);try{await assert.rejects(tooLow.select(),/cap/);}finally{tooLow.close();}
 const exact=synthetic(1,1000,minimum);try{const result=await exact.select();assert.equal(BigInt(result.template.maxFee),BigInt(exact.policy.fees.fundingAtoms));signed(exact,result);}finally{exact.close();}
 for(const rate of [0,Number.MAX_SAFE_INTEGER+1]){const f=synthetic(1,rate);try{await assert.rejects(f.select());}finally{f.close();}}
});

for (const asset of ['btc','ltc'] as const) for (const mixed of [false,true]) {
 test(`${asset} BasicSwap signs ${mixed?'mixed receive and change':'fresh-only'} funding, binding the reviewed change leaf`,async t=>{
  const f=synthetic(1);
  const root=HDKey.fromMasterSeed(crypto.getRandomValues(new Uint8Array(32)));
  const account=root.derive(`m/84'/${asset==='btc'?0:2}'/0'`),xpub=account.publicExtendedKey;
  const at=(branch:0|1,index:number)=>utxoAddressAt(asset,xpub,branch,index);
  const wallet={fingerprint:'test',keys:{[asset]:{accountXpub:xpub}},addresses:{[asset]:at(0,0)},
   sessionSecrets:{[asset]:{privateKey:account.privateKey!,chainCode:account.chainCode!}}};
  t.after(()=>{account.wipePrivateData();root.wipePrivateData();f.close();invalidateCapabilities();});
  invalidateCapabilities();
  t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected network request');});
  t.mock.method(api,'getCapabilities',async()=>({data:{receive:{[asset]:{activity_multi:true,max_addresses:32}}}}));
  t.mock.method(api,'getUtxoActivityMulti',async(_asset:string,addresses:string[])=>({
   status:200,data:{addresses:addresses.map(address=>({address,used:false}))},
  }));
  let changeNext=5;
  t.mock.method(UtxoAddressBook.prototype,'read',async()=>({usedReceiveHigh:3,receiveHigh:3,changeUsedHigh:4,changeNext,version:1}));
  t.mock.method(UtxoAddressBook.prototype,'commitChange',async(index:number,current:()=>void)=>{
   current();assert.equal(changeNext,index);changeNext++;
  });
  const session={wallet,pair:{utxo:asset},controller:new AbortController(),check(){},remainingMs:()=>10000,deadline:2000000000};
  const lease={asset,mode:'ledger',walletFingerprint:'test',assertCurrent(){},excludedInputs:()=>new Set(['ff'.repeat(32)+':0']),
   provider:{listOutputs:async()=>assert.fail('primary listing would miss this balance'),
    listOutputsMulti:async(refs:{address:string;masterPath:string}[])=>{
     const output=(first:string,address:string,value:number)=>{
      const ref=refs.find(x=>x.address===address);assert(ref);
      return {...ref,txid:first.repeat(32),vout:0,height:1,value};
     };
     const rows=[output('ff',at(0,1),1000000),output('11',at(0,3),120000)];
     if(mixed)rows.push(output('22',at(1,4),110000));
     return {data:{asset,utxos:rows}};
    }}};
  assert.equal(await availableLeaderFunding(wallet as never,lease as never,session.controller.signal,()=>{}),mixed?230000n:120000n);
  const amount=mixed?200000:100000;
  const selected=mixed
   ? await f.actual.selectLtcLeaderTemplate(session,String(amount),'1000',lease)
   : await f.actual.selectLeaderTemplate(session,{amount_from:String(amount),fee_from:'1000'},lease);
  const {template,ownership,feeRate}=selected;
  assert.equal(template.inputs.length,mixed?2:1);
  assert.equal(ownership.changeAddress,at(1,5));
  assert.equal(changeNext,5);
  await selected.commitChange(()=>{});
  assert.equal(changeNext,6);
  assert(!JSON.stringify(template).includes('masterPath'));
  const lockOutputScript=hexToBytes('0020'+'02'.repeat(32));
  const tx=new Transaction({version:2,lockTime:0});
  for(const row of template.inputs)tx.addInput({txid:row.txid,index:row.vout,sequence:row.sequence});
  tx.addOutput({script:lockOutputScript,amount:BigInt(amount)});
  tx.addOutput({script:hexToBytes(template.change.script),amount:BigInt(template.change.value)});
  const lockTxid=bytesToHex(sha256(sha256(tx.unsignedTx)).reverse());
  const plan=f.actual.completeLeaderPlan({unsignedLock:tx.unsignedTx,lockTxid,lockOutputScript},template,ownership,BigInt(amount),feeRate,asset);
  const raw=f.actual.signSettlementFundingPlan(wallet,plan,ownership);
  assert.equal(validateSignedProtocolLtcPlan(plan,raw,lockTxid).txid,lockTxid);
  const changed={...ownership,coins:ownership.coins.map((coin:any)=>({...coin,masterPath:coin.masterPath.slice(0,-1)+'0'}))};
  assert.throws(()=>f.actual.signSettlementFundingPlan(wallet,plan,changed));
  assert.throws(()=>f.actual.signSettlementFundingPlan(wallet,plan,{...ownership,changeIndex:6}));
  assert.throws(()=>f.actual.signSettlementFundingPlan(wallet,{...plan,inputs:plan.inputs.map((i:any)=>({...i,vout:1}))},ownership));
 });
}

test('the leader rejects duplicate outpoints, malformed amounts and changes to the wallet path',()=>{
 const f=synthetic(1);
 try{
  const primary=f.wallet.addresses.ltc, row=f.inputs[0]!;
  const select=(rows:typeof f.inputs)=>leaderCoins('ltc',primary,undefined,undefined,rows,new Set());
  assert.throws(()=>select([row,row]));
  assert.throws(()=>select([{...row,value:1.5}]));
  assert.throws(()=>select([{...row,masterPath:"m/84'/0'/0'/0/0"} as typeof row]));
 }finally{f.close();}
});

test('change gap or missing evidence refuses before graph approval without reserving a leaf',async()=>{
 const f=synthetic(1);
 try{
  for(const state of [{changeNext:20,changeUsedHigh:-1},{changeNext:4096,changeUsedHigh:4095},{changeNext:0}]){
   const scan={freshChange:true,book:{read:async()=>state,commitChange:()=>assert.fail('unexpected reservation')}};
   await assert.rejects(leaderOwnership('ltc',f.owner.address!,[],scan as never,true),/change/);
   const exact=await leaderOwnership('ltc',f.owner.address!,[],scan as never,false);
   await exact.commitChange(()=>{});
  }
 }finally{f.close();}
});

test('a large listing counts the highest 256 unreserved inputs, including the tail',()=>{
 const f=synthetic(1);
 try{
  const rows=Array.from({length:4096},(_,i)=>({...f.inputs[0]!,vout:i,value:i+1}));
  const coins=leaderCoins('ltc',f.owner.address!,undefined,undefined,rows,new Set([rows[0]!.txid+':4095']));
  assert.equal(coins.length,256);
  assert.equal(coins[0]!.value,4095);
  assert.equal(coins[255]!.value,3840);
 }finally{f.close();}
});

test('Bitcoin Core mines fresh-only then mixed BasicSwap funding with independent change',
 {skip:!process.env.SMIRK_EIGEN_REGTEST_BITCOIND},async t=>{
 const {isolatedBitcoinNode}=await import('./eigenswap-bitcoin-node');
 const node=await isolatedBitcoinNode(t,process.env.SMIRK_EIGEN_REGTEST_BITCOIND!);
 const {deriveBip84KeyAt,InMemoryStorage}=await import('@smirk/core');
 const {NETWORK,p2ms,p2wsh}=await import('@scure/btc-signer');
 // Core sees regtest encodings of the same witness programs Smirk derives.
 const regtest={...NETWORK,bech32:'bcrt'};
 const f=synthetic(1);
 const seed=crypto.getRandomValues(new Uint8Array(32));
 const root=HDKey.fromMasterSeed(seed);seed.fill(0);
 const account=root.derive("m/84'/0'/0'"),xpub=account.publicExtendedKey;
 t.after(()=>{account.wipePrivateData();root.wipePrivateData();f.close();invalidateCapabilities();});
 const at=(branch:0|1,index:number)=>utxoAddressAt('btc',xpub,branch,index);
 const key=(branch:0|1,index:number)=>deriveBip84KeyAt(xpub,branch,index).publicKey;
 const payment=(branch:0|1,index:number)=>p2wpkh(key(branch,index),regtest);
 const wallet={fingerprint:'test',keys:{btc:{accountXpub:xpub}},addresses:{btc:at(0,0)},
  sessionSecrets:{btc:{privateKey:account.privateKey!,chainCode:account.chainCode!}}};
 const book=new UtxoAddressBook(new InMemoryStorage(),wallet.fingerprint,'btc');
 for(const method of ['read','commitChange','markReceiveUsed','markChangeUsed'] as const)
  t.mock.method(UtxoAddressBook.prototype,method,book[method].bind(book));
 invalidateCapabilities();
 const used=new Set<string>();
 t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected network request');});
 t.mock.method(api,'getCapabilities',async()=>({data:{receive:{btc:{activity_multi:true,max_addresses:32}}}}));
 t.mock.method(api,'getUtxoActivityMulti',async(_asset:string,addresses:string[])=>({
  status:200,data:{addresses:addresses.map(address=>({address,used:used.has(address)}))},
 }));
 const session={wallet,pair:{utxo:'btc'},controller:new AbortController(),check(){},remainingMs:()=>10000,deadline:2000000000};
 const lease={asset:'btc',mode:'ledger',walletFingerprint:'test',assertCurrent(){},excludedInputs:()=>new Set(),
  provider:{listOutputs:async()=>assert.fail('primary-only lookup misses these funds'),
   listOutputsMulti:async(refs:{address:string;masterPath:string}[])=>{
    const descriptors=refs.map(ref=>'addr('+Address(regtest).encode(Address(NETWORK).decode(ref.address))+')');
    const {unspents}=await node.rpc<{unspents:{txid:string;vout:number;amount:number;height:number;scriptPubKey:string}[]}>(
     'scantxoutset',['start',descriptors]);
    const utxos=unspents.map(coin=>{
     const address=Address(NETWORK).encode(OutScript.decode(hexToBytes(coin.scriptPubKey)));
     const ref=refs.find(r=>r.address===address);assert(ref);
     return {...ref,txid:coin.txid,vout:coin.vout,height:coin.height,value:Math.round(coin.amount*1e8)};
    });
    return {data:{asset:'btc',utxos}};
   }}};
 let previousLock='';
 const changes=new Set<string>();
 for(const round of [0,1]){
  // Round two needs the prior mined change as well as the fresh receipt.
  const amount=round?140000:85000;
  const receipt=await node.rpc<string>('sendtoaddress',[payment(0,3+round).address,0.0012],true);
  await node.mine();
  used.add(at(0,3+round));
  const selected=await f.actual.selectLeaderTemplate(session,{amount_from:String(amount),fee_from:'2000'},lease);
  const {template,ownership,feeRate}=selected;
  assert.equal(template.inputs.length,round+1);
  assert.equal(ownership.coins[0].txid,receipt);
  assert.equal(ownership.coins[0].address,at(0,3+round));
  if(round){
   assert.equal(ownership.coins[1].txid,previousLock);
   assert.equal(ownership.coins[1].vout,1);
   assert.equal(ownership.coins[1].address,at(1,0));
  }
  assert.equal(ownership.changeAddress,at(1,round));
  // A disposable 2-of-2 P2WSH stands in for the native peer's lock graph.
  const lockOutputScript=p2wsh(p2ms(2,[key(0,50+2*round),key(0,51+2*round)])).script;
  const tx=new Transaction({version:2,lockTime:0});
  for(const row of template.inputs)tx.addInput({txid:row.txid,index:row.vout,sequence:row.sequence});
  tx.addOutput({script:lockOutputScript,amount:BigInt(amount)});
  tx.addOutput({script:hexToBytes(template.change.script),amount:BigInt(template.change.value)});
  const lockTxid=bytesToHex(sha256(sha256(tx.unsignedTx)).reverse());
  const plan=f.actual.completeLeaderPlan({unsignedLock:tx.unsignedTx,lockTxid,lockOutputScript},template,ownership,BigInt(amount),feeRate,'btc');
  assert.equal((await book.read()).changeNext,round);
  await selected.commitChange(()=>{});
  assert.equal((await book.read()).changeNext,round+1);
  const raw=f.actual.signSettlementFundingPlan(wallet,plan,ownership);
  assert.equal(validateSignedProtocolLtcPlan(plan,raw,lockTxid).txid,lockTxid);
  assert.equal(await node.rpc<string>('sendrawtransaction',[raw]),lockTxid);
  await node.mine();
  const mined=await node.rpc<{confirmations:number;vin:{txinwitness:string[]}[];vout:{value:number;scriptPubKey:{hex:string}}[]}>('getrawtransaction',[lockTxid,true]);
  assert.ok(mined.confirmations>=1);
  assert.equal(mined.vin.length,round+1);
  assert.ok(mined.vin.every(input=>input.txinwitness.length===2));
  assert.deepEqual(mined.vout.map(out=>[Math.round(out.value*1e8),out.scriptPubKey.hex]),[
   [amount,bytesToHex(lockOutputScript)],[Number(template.change.value),bytesToHex(payment(1,round).script)],
  ]);
  changes.add(mined.vout[1]!.scriptPubKey.hex);
  used.add(ownership.changeAddress);
  previousLock=lockTxid;
 }
 assert.equal(changes.size,2);
});
