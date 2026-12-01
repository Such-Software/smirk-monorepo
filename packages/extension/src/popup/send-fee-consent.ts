import {PaymentFeeRefusal} from './fee-plan-refusal';
/** Ordinary send consent binds the exact internal plan; only payment facts reach the UI. */
import {api,chainProviders,type UnlockedWallet} from '@smirk/core';
import {lwsProviderGeneration,utxoProviderGeneration} from '@smirk/core/internal/wallet-authority';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import {formatAmountWithTicker} from '@smirk/ui';
import {assertOperationSession} from './operation-auth';
import {confirmPaymentFee} from './action-dialog';
export type FeeAsset='btc'|'ltc'|'xmr'|'wow';
export interface ExactFeePlan {readonly asset:FeeAsset;readonly destination:string;readonly amountAtomic:string;readonly maxFeeAtomic:string}
export interface SendFeeScope {readonly signal?:AbortSignal;current():void}
const hash=(value:string)=>bytesToHex(sha256(new TextEncoder().encode(value)));
const atoms=(value:string)=>{if(!/^(0|[1-9][0-9]{0,19})$/.test(value))throw new PaymentFeeRefusal('The exact payment amount is unavailable.');return BigInt(value);};
export function captureSendFeeScope(wallet:UnlockedWallet,asset:FeeAsset,signal?:AbortSignal):SendFeeScope {
  const provider=()=>asset==='btc'||asset==='ltc'?chainProviders.utxo(asset):chainProviders.lws(asset);
  const epoch=()=>asset==='btc'||asset==='ltc'?utxoProviderGeneration(chainProviders,asset):lwsProviderGeneration(chainProviders,asset);
  const selected=provider(),generation=epoch(),methods=[selected.listOutputs,selected.broadcast];
  const backend=api.getBaseUrl(),backendGeneration=api.getBackendGeneration(),style=api.getWalletApiStyle(),walletIdentity=hash(JSON.stringify(wallet));
  const current=()=>{
    try{assertOperationSession(wallet);}catch{throw new PaymentFeeRefusal('The wallet was locked or changed. Review the payment again.');}
    if(signal?.aborted)throw new PaymentFeeRefusal('The payment document was canceled.');
    if(api.getBaseUrl()!==backend||api.getBackendGeneration()!==backendGeneration||api.getWalletApiStyle()!==style
      ||provider()!==selected||epoch()!==generation||selected.listOutputs!==methods[0]||selected.broadcast!==methods[1]
      ||hash(JSON.stringify(wallet))!==walletIdentity)throw new PaymentFeeRefusal('The wallet or payment source changed. Review the payment again.');
  };
  current();return Object.freeze({...signal?{signal}:{},current});
}
export interface ExactFeeApproval {assertCurrent(actualPlan:string):void;consume(actualPlan:string):void}
/** Separate dependencies make consent races testable without a wallet or native UI. */
export async function approveExactFeeWith(scope:SendFeeScope,plan:ExactFeePlan,internalPlan:string,confirm:(message:string,signal?:AbortSignal)=>Promise<boolean>):Promise<ExactFeeApproval>{
  scope.current();const amount=atoms(plan.amountAtomic),fee=atoms(plan.maxFeeAtomic);
  if(amount<=0n||amount+fee>0xffff_ffff_ffff_ffffn||typeof plan.destination!=='string'||!plan.destination)throw new PaymentFeeRefusal('The exact payment totals are unavailable.');
  const captured=hash(internalPlan),facts=Object.freeze({...plan});
  const message=`Send ${formatAmountWithTicker(amount,facts.asset)} to ${facts.destination}\nMaximum network fee: ${formatAmountWithTicker(fee,facts.asset)}\nTotal debit: ${formatAmountWithTicker(amount+fee,facts.asset)}`;
  if(!await confirm(message,scope.signal))throw new PaymentFeeRefusal('Payment fee confirmation was canceled.');
  scope.current();let consumed=false;
  const assertCurrent=(actualPlan:string)=>{scope.current();if(hash(actualPlan)!==captured)throw new PaymentFeeRefusal('The exact payment plan changed. Review it again.');};
  return Object.freeze({assertCurrent,consume(actualPlan:string){assertCurrent(actualPlan);if(consumed)throw new PaymentFeeRefusal('This payment approval was already used.');consumed=true;}});
}
export function approveExactFee(scope:SendFeeScope,plan:ExactFeePlan,internalPlan:string):Promise<ExactFeeApproval>{
  return approveExactFeeWith(scope,plan,internalPlan,confirmPaymentFee);
}

/** Controlled sends reuse the owning reviewed mandate, never an ambient UI bypass. */
export async function approveFeeOrMandate(scope:SendFeeScope,plan:ExactFeePlan,internalPlan:string,sourceAddress:string,inputIds:readonly string[],sweep:boolean,
  controlled?:import('./send-broadcast-checkpoint').AdmittedSend):Promise<ExactFeeApproval>{
  if(!controlled)return approveExactFee(scope,plan,internalPlan);
  scope.current();controlled.assertCurrent();
  await controlled.authorizeFeePlan({asset:plan.asset,sourceAddress,destination:plan.destination,amountAtomic:plan.amountAtomic,maxFeeAtomic:plan.maxFeeAtomic,inputIds:[...inputIds],sweep});
  scope.current();controlled.assertCurrent();const captured=hash(internalPlan);let consumed=false;
  const assertCurrent=(actual:string)=>{scope.current();controlled.assertCurrent();if(hash(actual)!==captured)throw new PaymentFeeRefusal('The approved payment plan changed.');};
  return Object.freeze({assertCurrent,consume(actual:string){assertCurrent(actual);if(consumed)throw new PaymentFeeRefusal('This payment approval was already used.');consumed=true;}});
}
