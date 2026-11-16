import {PaymentFeeRefusal} from './fee-plan-refusal';
/** Verify the actual unsigned PSBT before consuming an exact fee approval. */
import {Address,NETWORK,OutScript,Script,Transaction} from '@scure/btc-signer';
import {base64,hex} from '@scure/base';
type UtxoFeePlan=Readonly<{asset:'btc'|'ltc';inputs:readonly Readonly<{txid:string;vout:number;value:number;ownerAddress:string}>[];destination:string;amount:number;changeAddress:string;change:number;fee:number;memo?:string}>;
export function assertUnsignedUtxoFeePlan(psbt:string,plan:UtxoFeePlan):void{
  checkUtxoFeePlan(psbt,plan,false);
}
export function assertSignedUtxoFeePlan(wire:string,plan:UtxoFeePlan):void{
  checkUtxoFeePlan(wire,plan,true);
}
function checkUtxoFeePlan(psbt:string,plan:UtxoFeePlan,signed:boolean):void{
 const need=(ok:unknown)=>{if(!ok)throw new PaymentFeeRefusal('The unsigned transaction differs from the approved payment plan.');};
 need(typeof psbt==='string'&&psbt.length>0&&psbt.length<=16*1024*1024);
 try {
 const network=plan.asset==='btc'?NETWORK:{bech32:'ltc',pubKeyHash:0x30,scriptHash:0x32,wif:0xb0};
 const script=(address:string)=>OutScript.encode(Address(network).decode(address));
 const tx=signed?Transaction.fromRaw(hex.decode(psbt),{allowUnknownOutputs:plan.memo!==undefined}):Transaction.fromPSBT(base64.decode(psbt),{allowUnknownOutputs:plan.memo!==undefined});
 need(tx.inputsLength===plan.inputs.length);let inputTotal=0n;
 plan.inputs.forEach((input,index)=>{const actual=tx.getInput(index);need(actual.txid&&hex.encode(actual.txid)===input.txid&&actual.index===input.vout&&(signed||actual.witnessUtxo?.amount===BigInt(input.value)
   &&actual.witnessUtxo&&hex.encode(actual.witnessUtxo.script)===hex.encode(script(input.ownerAddress))));inputTotal+=BigInt(input.value);});
 const outputs=[{script:script(plan.destination),amount:BigInt(plan.amount)}];
 if(plan.change>0)outputs.push({script:script(plan.changeAddress),amount:BigInt(plan.change)});
 if(plan.memo!==undefined)outputs.push({script:Script.encode(['RETURN',new TextEncoder().encode(plan.memo)]),amount:0n});
 need(tx.outputsLength===outputs.length);let paid=0n;
 outputs.forEach((expected,index)=>{const actual=tx.getOutput(index);need(actual.amount===expected.amount&&actual.script&&hex.encode(actual.script)===hex.encode(expected.script));paid+=expected.amount;});
 need(inputTotal-paid===BigInt(plan.fee));
 }catch(error){if(error instanceof PaymentFeeRefusal)throw error;throw new PaymentFeeRefusal('The unsigned transaction could not be validated before signing.',{cause:error});}
}
