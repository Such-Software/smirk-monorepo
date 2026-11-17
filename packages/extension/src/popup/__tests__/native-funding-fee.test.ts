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
const ownerCode=await declarations(new URL('../protocol-owner.tsx',import.meta.url),['selectLeaderTemplate','selectLtcLeaderTemplate','signSettlementFundingPlan','utxoMaximum']);
const capCode=await declarations(new URL('../native-maker-settlement-policy.ts',import.meta.url),['positive','assertFirstMakerFundingCaps']);
const refuse=(cause:string):never=>{throw Error(cause);};
const caps=new Function('refuse','U64',capCode+';return assertFirstMakerFundingCaps;')(refuse,(1n<<64n)-1n);
function synthetic(count:number,rate=1000,feeCap=1000000,change=true){
 const seed=crypto.getRandomValues(new Uint8Array(32)),account=HDKey.fromMasterSeed(seed).derive("m/84'/2'/0'");seed.fill(0);
 const child=account.derive('m/0/0');assert(child.privateKey&&account.privateKey&&account.chainCode);
 const owner=p2wpkh(secp256k1.getPublicKey(child.privateKey,true),LTC);assert(owner.address);
 const wallet={addresses:{ltc:owner.address},sessionSecrets:{ltc:{privateKey:account.privateKey.slice(),chainCode:account.chainCode.slice()}}};
 child.wipePrivateData();account.wipePrivateData();
 const value=120000,amount=count*value-(change?10000:500),proposal={amount_from:String(amount),fee_from:String(rate)};
 const policy={proposal,fees:{fundingAtoms:String(feeCap),successAtoms:'1000',refundAtoms:String(amount),refundSpendAtoms:String(amount)},ltcAllocationAtoms:String(2*amount+feeCap+1000)};
 const session={pair:LEGACY_NATIVE_CHAIN_PAIR,wallet,check(){},controller:new AbortController(),remainingMs:()=>10000,deadline:2000000000};
 const firstMakerCases=new WeakMap([[session,{}]]);
 const bindings={utxoLedgerNetwork,OutScript,Address,LTC,Transaction,fail:refuse,uint:BigInt,MONEY:2100000000000000n,firstMakerCases,assertFirstMakerFundingCaps:caps,assertFirstMakerCase:()=>({policy}),crypto,bytesToHex,hexToBytes,estimateP2wpkhVsize,signUtxoSessionTransaction};
 const actual=new Function(...Object.keys(bindings),ownerCode+';return {selectLeaderTemplate,signSettlementFundingPlan};')(...Object.values(bindings));
 const inputs=Array.from({length:count},(_,i)=>({txid:(i+1).toString(16).padStart(64,'0'),vout:0,value,height:1}));
 const lease={asset:'ltc',assertCurrent(){},excludedInputs:()=>new Set(),provider:{listOutputs:async()=>({data:{asset:'ltc',address:owner.address,utxos:inputs}})}};
 const select=()=>actual.selectLeaderTemplate(session,proposal,lease);
 return {select,actual,wallet,amount,owner,inputs,policy,close(){wallet.sessionSecrets.ltc.privateKey.fill(0);wallet.sessionSecrets.ltc.chainCode.fill(0);}};
}
function signed(f:ReturnType<typeof synthetic>,selected:any){
 const template=selected.template,ownerScript=bytesToHex(f.owner.script);
 const plan={schema:1,version:2,lockTime:0,inputs:template.inputs.map((i:any)=>({txid:i.txid,vout:i.vout,valueAtoms:i.value,ownerScript,sequence:i.sequence})),
  outputs:[{script:'0020'+'02'.repeat(32),valueAtoms:String(f.amount)},...(template.change?[{script:template.change.script,valueAtoms:template.change.value}]:[])],amountAtoms:String(f.amount),feeAtoms:template.maxFee,feeRate:selected.feeRate};
 const raw=f.actual.signSettlementFundingPlan(f.wallet,plan),tx=Transaction.fromRaw(hexToBytes(raw));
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
