import {PaymentFeeRefusal} from './fee-plan-refusal';
/** Exact native unsigned quotation. Secret-bearing parameters stay in memory. */
import {monero,FeeLimitedWalletApiError} from '@smirk/wasm';
const atomic=(value:unknown):bigint=>{
  if(typeof value==='number'&&!Number.isSafeInteger(value))throw new PaymentFeeRefusal('Unsafe transaction amount.');
  const text=String(value);if(!/^(0|[1-9][0-9]{0,19})$/.test(text)||BigInt(text)>0xffff_ffff_ffff_ffffn)throw new PaymentFeeRefusal('Invalid transaction amount.');return BigInt(text);
};
export function exactCryptonoteFeePlan(parameters:unknown,sweep:boolean,quote:(json:string)=>string=monero.quoteTransaction):Readonly<{parametersJson:string;amountAtomic:string;feeAtomic:string;inputAtomic:string}>{
  // This copy owns every input and ring member across the async confirmation.
  const captured=JSON.parse(JSON.stringify(parameters));
  if(!Array.isArray(captured.inputs)||!Array.isArray(captured.destinations)||captured.destinations.length!==1)throw new PaymentFeeRefusal('Exact single-recipient fee plan required.');
  const input=captured.inputs.reduce((sum:bigint,row:any)=>sum+atomic(row.output?.amount),0n);
  if(input>0xffff_ffff_ffff_ffffn)throw new PaymentFeeRefusal('Transaction input total exceeds the supported range.');
  for(let attempt=0;attempt<4;attempt++){
    const encoded=JSON.stringify(captured);let response:any;
    try{response=JSON.parse(quote(encoded));}catch(error){throw new PaymentFeeRefusal(error instanceof FeeLimitedWalletApiError?error.message:'The native unsigned fee quote could not be read.');}
    if(response?.success!==true||!response.data)throw new PaymentFeeRefusal('The wallet could not construct an exact unsigned fee quote.');
    const fee=atomic(response.data.fee_atomic),amount=atomic(response.data.recipient_atomic),quotedInput=atomic(response.data.input_atomic);
    if(fee<=0n||amount<=0n||quotedInput!==input||amount!==atomic(captured.destinations[0].amount)||amount+fee>input)throw new PaymentFeeRefusal('The exact native fee quote does not match the selected payment.');
    if(sweep&&amount!==input-fee){captured.destinations[0].amount=(input-fee).toString();continue;}
    return Object.freeze({parametersJson:JSON.stringify({...captured,max_fee:fee.toString()}),amountAtomic:amount.toString(),feeAtomic:fee.toString(),inputAtomic:input.toString()});
  }
  throw new PaymentFeeRefusal('The exact sweep fee did not stabilize. No transaction was signed.');
}
