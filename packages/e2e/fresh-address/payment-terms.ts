import { createUtxoSpendPlan, utxoAddressAt } from '@smirk/core';
import { validateSignedProtocolLtcPlan } from '../../core/src/payments/utxo-spend-ledger';
import { Transaction } from '@scure/btc-signer';
import { fromAtomic, toAtomic, SPEND_CAPS } from '../fixtures/live-send';
import { check } from '../single-leg/terms';

export const terms = {
  btc: {recipient:'bob',   fund:6000,   back:4000,   feeCap:500},
  ltc: {recipient:'carol', fund:200000, back:150000, feeCap:1000},
} as const;
export type Asset = keyof typeof terms;
export type Leg = 'fund'|'back';
export type Output = {txid:string; vout:number; height:number; value:number; address:string};
export type Activity = {address:string; used:boolean; confirmed:number; unconfirmed:number};
export type Review = {asset:Asset; leg:Leg; target:string; owner:string; input:Output; change:string; fee:number};

export function campaignTerms(asset:Asset,baseline:{asset?:unknown;prior?:unknown}) {
  const prior=baseline?.prior;
  check(baseline?.asset===asset&&typeof prior==='number'&&Number.isSafeInteger(prior)&&
    prior>=0&&prior<terms[asset].fund,'Expected private recipient balance missing or out of range');
  return {...terms[asset],prior};
}

export function approvedFee(asset:Asset,leg:Leg,target:string,message:string) {
  const t=terms[asset], limits=SPEND_CAPS[asset];
  check(BigInt(t.fund+t.back)<=limits.perRun&&BigInt(t[leg])<=limits.perSend&&BigInt(t.feeCap)<=limits.feeCap,
    'Terms exceed B budget');
  const value=/^Maximum network fee: (\d+(?:\.\d+)?) [A-Z]+$/m.exec(message)?.[1];
  check(value,'Missing fee');
  const fee=Number(toAtomic(asset,value));
  const show=(v:number)=>fromAtomic(asset,BigInt(v))+' '+asset.toUpperCase();
  check(Number.isSafeInteger(fee)&&fee>0&&fee<=t.feeCap&&message===[
    'Send '+show(t[leg])+' to '+target,'Maximum network fee: '+show(fee),'Total debit: '+show(t[leg]+fee)
  ].join('\n'),'Different payment terms or fee too high');
  return fee;
}

// Observe both actual client discovery branches. An incomplete scan cannot
// establish either a fresh address or a safe change output.
export function inventory(asset:Asset, xpub:string, rows: Map<string,Activity>) {
  const owned=new Set<string>();
  let balance=0,change='';
  for(const branch of [0,1] as const){
    let gap=0;
    for(let i=0;i<256&&gap<20;i++){
      const address=utxoAddressAt(asset,xpub,branch,i);
      const row=rows.get(address);
      check(row&&row.address===address&&typeof row.used==='boolean'&&row.unconfirmed===0&&
        Number.isSafeInteger(row.confirmed)&&row.confirmed>=0&&(row.used||row.confirmed===0),
        'Missing or unsettled wallet activity');
      owned.add(address);
      if(branch===1&&!gap)change=address;
      gap=row.used?0:gap+1;
      balance+=row.confirmed;
    }
    check(gap===20,'Discovery window incomplete');
  }
  check(Number.isSafeInteger(balance)&&change,'Unknown wallet balance');
  return {owned,balance,change};
}

export function chooseInput(asset:Asset, leg:Leg, fee:number, scan:ReturnType<typeof inventory>,
  outputs: Output[], prior:number, funded?:Output) {
  const t=terms[asset];
  check(outputs.length>0&&outputs.every(u=>scan.owned.has(u.address)&&Number.isSafeInteger(u.height)&&u.height>0&&
    typeof u.txid==='string'&&/^[a-f0-9]{64}$/.test(u.txid)&&!/^0+$/.test(u.txid)&&Number.isSafeInteger(u.vout)&&
    u.vout>=0&&u.vout<=0xffffffff&&Number.isSafeInteger(u.value)&&u.value>0),'Unknown or unconfirmed inputs');
  check(new Set(outputs.map(u=>u.txid+':'+u.vout)).size===outputs.length&&
    outputs.reduce((sum,o)=>sum+o.value,0)===scan.balance,'Incomplete or duplicate UTXOs');
  const [first,second]=[...outputs].sort((a,b)=>b.value-a.value);
  check(first&&first.value!==second?.value&&first.value>=t[leg]+fee+294,'Cannot fund from one unambiguous input with change');
  if(leg==='back'){
    check(funded&&first.txid===funded.txid&&first.vout===funded.vout&&first.address===funded.address&&
      first.height===funded.height&&first.value===t.fund&&scan.balance===prior+t.fund,'Fresh receipt not selected');
  }
  return {...first};
}

export function proveWire(r:Review, body:unknown) {
  const {asset,leg,target,fee,input,change}=r;
  const amount=terms[asset][leg], wire=(body as {tx_hex?:string})?.tx_hex;
  check((body as {asset?:string})?.asset===asset&&Object.keys(body as object).sort().join() ==='asset,tx_hex'&&
    typeof wire==='string'&&wire.length<=4096&&/^(?:[a-f0-9]{2})+$/.test(wire),'Unexpected relay payload');
  check(Number.isSafeInteger(fee)&&fee>0&&fee<=terms[asset].feeCap&&input.height>0&&target!==change&&
    change!==input.address&&input.value-amount-fee>=294,'Invalid plan');
  const plan=createUtxoSpendPlan(asset,{inputs:[{...input,ownerAddress:input.address}],destination:target,
    amount,changeAddress:change,change:input.value-amount-fee,fee,feeRate:1});
  const tx=Transaction.fromRaw(Buffer.from(wire,'hex'));
  check(tx.inputsLength===1&&tx.outputsLength===2&&
    BigInt(input.value)-tx.getOutput(0).amount!-tx.getOutput(1).amount! ===BigInt(fee),'Incorrect input count or raw fee');
  // Reuse core for exact prevout, destination, change, amount and SIGHASH_ALL checks.
  const verified=validateSignedProtocolLtcPlan(plan,wire,tx.id);
  return {txid:verified.txid,vout:0,value:amount,address:target};
}

// btc_ltc.rs BroadcastResponse contains only txid. The chain was already
// pinned by the immutable plan, exact request and restricted operator route.
export function verifiedReply(asset:Asset,txid:string,status:number,body:unknown) {
  const response=body as {txid?:unknown;asset?:unknown;error?:unknown}|null;
  return status===200&&/^[a-f0-9]{64}$/.test(txid)&&response?.txid===txid&&
    (response.asset===undefined||response.asset===asset)&&response.error===undefined;
}
