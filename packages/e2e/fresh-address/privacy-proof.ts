/** Public scan evidence is read unchanged. All ownership decisions use the local wallet. */
import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { WalletKeystore, type UnlockedWallet } from '@smirk/core';
import { monero, walletPrivacySpend } from '@smirk/wasm';
import { isDeepStrictEqual } from 'node:util';
import { followerWowSourceOutputs, selectFollowerWowInputs } from '../../core/src/payments/wow-follower-plan';
import { inspectPrivacyOrdinaryConflictWire } from '../../core/src/payments/wow-ordinary-conflict';
import { verifyPrivacyOrdinaryInclusion } from '../../core/src/payments/wow-ordinary-inclusion';
import { validateWowNativeSummary, wowLedgerDigest, wowSpendContext, privacySpendKind } from '../../core/src/payments/wow-spend-ledger-record';
import type { LwsUnspent, LwsUnspentOutput } from '../../core/src/chain/types';
import type { WowChainEvidence } from '../../core/src/api/wallet-lws';
import { fromAtomic, toAtomic, SPEND_CAPS } from '../fixtures/live-send';
import { check } from '../single-leg/terms';

export const terms={
  wow:{recipient:'bob',fund:'1.6',back:'1.58',cap:'0.01'},
  xmr:{recipient:'carol',fund:'0.002',back:'0.0018',cap:'0.0001'},
} as const;
export type Asset=keyof typeof terms;
export type Leg='fund'|'back';
export type CoinOutput=LwsUnspentOutput&{image:string};
export type Source=LwsUnspent&{asset:Asset};
export type Scan={source:Source;eligible:CoinOutput[];images:Map<string,string>};
export type Intent={asset:Asset;leg:Leg;address:string;fee:string;amount:string;input:CoinOutput};
type Codec=Awaited<ReturnType<WalletKeystore['capturePrivacyLedgerCodec']>>;
export const hex=(b:Uint8Array)=>Buffer.from(b).toString('hex');
export const digest=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
const id=(s:string)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)&&!/^0+$/.test(s);

export function inspectOutputs(asset:Asset,wallet:UnlockedWallet,source:Source):Scan{
  check(source.asset===asset,'Wrong source');
  const view=hex(wallet.keys[asset].privateViewKey),spend=hex(wallet.keys[asset].privateSpendKey);
  const rows=followerWowSourceOutputs(source);
  const images=new Map<string,string>(),seen=new Set<string>(),eligible:CoinOutput[]=[];
  for(const [i,output] of rows.entries()){
    const sub=output.subaddr_index!;
    const ki=JSON.parse(monero.deriveOutputKeyImage(view,spend,output.tx_pub_key,output.index,output.public_key,sub.major,sub.minor));
    check(ki.success===true&&id(ki.data),'Missing output ownership');
    for(const key of ['out:'+output.public_key,'global:'+output.global_index,'key:'+ki.data,'origin:'+output.tx_pub_key+':'+output.index]){
      check(!seen.has(key),'Duplicate scanner row');
      seen.add(key);
    }
    images.set(output.public_key,ki.data);
    if(output.spend_key_images.includes(ki.data))continue;
    check(output.height>0&&sub.major===0,'Unexpected unconfirmed output or account');
    eligible.push({...output,image:ki.data,tx_hash:source.outputs[i]!.tx_hash??''});
  }
  return {source,images,eligible};
}

// Only the final read-only verifier may encounter unrelated pending rings.
// A scanner can see a referenced output without knowing its true key image.
// Preserve the entire history. Require positive evidence for each candidate.
export function unrelatedRing(row:any,scan:Pick<Scan,'source'|'images'>):boolean{
  if(row?.mempool!==true || row.height!==0 || !id(row.hash) || row.total_received!=='0' ||
      !Array.isArray(row.spent_outputs) || !row.spent_outputs.length)return false;
  const owned=new Set(scan.images.values());
  return row.spent_outputs.every((candidate:any)=>{
    if(!candidate || !id(candidate.key_image) || owned.has(candidate.key_image) ||
       !id(candidate.tx_pub_key) || !Number.isSafeInteger(candidate.out_index))return false;
    const origins=scan.source.outputs.filter(o=>o.tx_pub_key===candidate.tx_pub_key&&o.index===candidate.out_index);
    const origin=origins[0];
    if(origins.length!==1 || !origin || origin.amount!==candidate.amount ||
       !origin.subaddr_index || origin.subaddr_index.major!==candidate.subaddr_index?.major ||
       origin.subaddr_index.minor!==candidate.subaddr_index?.minor)return false;
    return id(scan.images.get(origin.public_key)??'');
  });
}

// A later tip could invalidate this observation. Repeat at both reviews.
export function proposedLargest(asset:Asset,rows:readonly Pick<CoinOutput,'amount'>[]) {
  const incoming=toAtomic(asset,terms[asset].fund);
  return rows.every(o=>/^[1-9]\d*$/.test(o.amount)&&BigInt(o.amount)<incoming);
}

export function select(asset:Asset,leg:Leg,address:string,scan:Scan,expected?:CoinOutput):Intent{
  const t=terms[asset],limits=SPEND_CAPS[asset],amount=toAtomic(asset,t[leg]),cap=toAtomic(asset,t.cap);
  check(amount<=limits.perSend&&toAtomic(asset,t.fund)+toAtomic(asset,t.back)<=limits.perRun&&cap<=limits.feeCap,'Outside B budget');
  const {source,images,eligible}=scan;
  const result=JSON.parse(monero.estimateFee(1,2,BigInt(source.per_byte_fee),BigInt(source.fee_mask)));
  check(result.success===true&&Number.isSafeInteger(result.data)&&result.data>0&&BigInt(result.data)<=cap,'Invalid fee ceiling');
  const fee=String(result.data);
  const plan=selectFollowerWowInputs(source,images,new Set(),{address,amount:String(amount),
    negotiatedRatePer1000:String(BigInt(source.per_byte_fee)*1000n),maxFee:fee});
  check(plan.inputs.length===1,'Co-spend refused');
  const input=eligible.find(o=>o.image===plan.inputs[0]!.keyImage32);
  check(input&&eligible.every(o=>o===input||BigInt(o.amount)<BigInt(input.amount))&&BigInt(input.amount)>amount+BigInt(fee),
    'Ambiguous or insufficient largest input');
  if(leg==='back')check(expected&&isDeepStrictEqual(input,expected)&&BigInt(input.amount)===toAtomic(asset,t.fund),
    'Return would not spend the fresh output');
  return {asset,leg,address,fee,amount:String(amount),input};
}
export function exactMessage(plan:Intent){
  const {asset,amount,fee,address}=plan;
  const show=(n:bigint)=>fromAtomic(asset,n)+' '+asset.toUpperCase();
  return ['Send '+show(BigInt(amount))+' to '+address,'Maximum network fee: '+show(BigInt(fee)),
    'Total debit: '+show(BigInt(fee)+BigInt(amount))].join('\n');
}

export async function readLedger(page:Page,asset:Asset,codec:Codec):Promise<ReturnType<Codec['open']>>{
  const envelope=await page.evaluate(async({database,namespace})=>{
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{
      const r=indexedDB.open(database);
      r.onupgradeneeded=()=>r.transaction?.abort();
      r.onsuccess=()=>resolve(r.result);
      r.onerror=()=>reject(Error('No payment database'));
    });
    try{
      return await new Promise<any>((resolve,reject)=>{
        const tx=db.transaction('wallets','readonly'),r=tx.objectStore('wallets').get(namespace);
        tx.onabort=()=>reject(Error('Payment database unavailable'));
        tx.oncomplete=()=>{
          const row=r.result;
          if(!row||row.history?.length||!(row.ciphertext instanceof Uint8Array)||row.ciphertext.length>1024*1024)
            return reject(Error('Missing or unexpected payment history'));
          resolve({...row,ciphertext:Array.from(row.ciphertext)});
        };
      });
    } finally { db.close(); }
  },{database:'smirk-wallet-'+asset+'-spend-ledger-v1',namespace:codec.namespace});
  return codec.open({...envelope,ciphertext:Uint8Array.from(envelope.ciphertext)});
}

// Only called while the stock wallet is waiting for the guarded relay.
// Re-open the saved intent read-only and validate the exact wire with stock WASM.
export async function attest(page:Page,codec:Codec,wallet:UnlockedWallet,review:Intent,body:any,api:string) {
  const {asset,input}=review;
  check(body?.asset===asset&&Object.keys(body).sort().join()==='asset,tx_hex'&&typeof body.tx_hex==='string','Unexpected submit body');
  const snap=await readLedger(page,asset,codec),row=snap.operations[0];
  check(snap.operations.length===1&&row?.kind===privacySpendKind(asset,'Ordinary')&&row.phase==='Signed'&&
    !row.sweep&&!row.retry&&!row.observation&&row.plan.asset===asset&&row.plan.network==='mainnet'&&
    row.plan.inputs.length===1&&row.plan.recipient.address===review.address&&row.plan.recipient.amount===review.amount&&
    row.plan.maxFee===review.fee&&row.plan.change.address===wallet.addresses[asset]&&row.plan.memo===null&&
    row.signed?.wireHex===body.tx_hex&&row.signed&&row.preparation&&row.signed.attempts.length===1&&
    row.signed.attempts[0]!.state==='intent'&&row.signed.attempts[0]!.authority.url===api,'Saved payment mismatch');
  const actual=row.plan.inputs[0]!;
  check(actual.keyImage32===input.image&&actual.transactionPublicKey32===input.tx_pub_key&&actual.publicKey32===input.public_key&&
    actual.outputIndex===input.index&&actual.globalIndex===String(input.global_index)&&actual.amount===input.amount&&
    isDeepStrictEqual(actual.subaddress,input.subaddr_index),'Selected input changed');
  const tx=inspectPrivacyOrdinaryConflictWire(asset,body.tx_hex);
  check(tx.transaction32===row.signed.txid&&tx.keyImages32.length===1&&tx.keyImages32[0]===input.image,'Wire input mismatch');
  const recipe=Buffer.from(row.preparation.recipeHex,'hex'),wire=Buffer.from(body.tx_hex,'hex');
  const view=wallet.keys[asset].privateViewKey.slice(),spend=wallet.keys[asset].privateSpendKey.slice();
  try{
    const summary=walletPrivacySpend.forAsset(asset).validateSigned(wowSpendContext(snap,row),recipe,wire,tx.transaction32,view,spend);
    const verified=validateWowNativeSummary(summary,snap,row,recipe,wire);
    check(verified.txid32===tx.transaction32&&BigInt(verified.fee)<=BigInt(review.fee)&&BigInt(verified.fee)>0n,'Invalid native summary');
    return {txid:tx.transaction32,wireDigest:wowLedgerDigest(wire),fee:verified.fee};
  }finally{recipe.fill(0);wire.fill(0);view.fill(0);spend.fill(0);}
}

// Consume a prefix only after the complete canonical parser and hash check.
// The scanner's transaction label alone is insufficient to prove attribution.
export function verifyCredit(asset:Asset,output:CoinOutput,wireDigest:string,e:WowChainEvidence){
  const blob=e.transaction_blob;
  check(output.tx_hash&&id(output.tx_hash)&&typeof blob==='string'&&e.inclusion_height===output.height,'Missing confirmed credit');
  verifyPrivacyOrdinaryInclusion(asset,{transaction32:output.tx_hash,wireHex:blob,wireDigest32:wireDigest},e);
  const tx=inspectPrivacyOrdinaryConflictWire(asset,blob);
  check(tx.transaction32===output.tx_hash&&tx.keyImages32.length===1&&e.output_indices?.length===2&&
    e.output_indices[output.index]===output.global_index,'Wrong confirmed payment');
  const raw=Buffer.from(blob,'hex');
  let at=0;
  const skip=()=>{while(at<raw.length&&raw[at++]!>=128){}};
  const ring=asset==='wow'?22:16;
  check(raw.subarray(0,6).equals(Buffer.from([2,0,1,2,0,ring])),'Unexpected transaction prefix');
  at=6;
  for(let i=0;i<ring;i++)skip();
  at+=32;
  check(raw[at++]===2&&output.index<=1,'Unexpected number of outputs');
  for(let i=0;i<2;i++){
    check(raw[at++]===0,'Unexpected public amount');
    const type=raw[at++];
    if(i===output.index)check(raw.subarray(at,at+32).toString('hex')===output.public_key,'Wrong issued output');
    at+=type===3?33:32;
  }
}
