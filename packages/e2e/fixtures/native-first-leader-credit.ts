/** Lab labels wrap the product verifier; receipt verification has one Core owner. */
import {verifyNativeWowCredit,type NativeWowSweepIdentity as ProductSweepIdentity} from '../../core/src/swaps/basicswap/native-wow-recipient-credit';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
export {nativeWowCreditFailure,inspectWowneroCreditBlock,verifyHistoricalNativeWowCredit} from '../../core/src/swaps/basicswap/native-wow-recipient-credit';
export type {HistoricalWowSweepIdentity} from '../../core/src/swaps/basicswap/native-wow-recipient-credit';
export interface NativeWowSweepIdentity extends ProductSweepIdentity {
 readonly case32:string;readonly clientSourceCommit40:string;
}
/** Lab labels are supplied only by the original maker binding. */
export function verifyFirstNativeWowCredit(identity:NativeWowSweepIdentity,...args:Parameters<typeof verifyNativeWowCredit> extends [unknown,...infer R]?R:never){
 return Object.freeze({...verifyNativeWowCredit(identity,...args),kind:'first-native-wow-recipient-credit' as const,case32:identity.case32,clientSourceCommit40:identity.clientSourceCommit40});
}

/** Bounded stock-leader recipient comparison. Inputs are observations, not ownership
 * credentials. The runtime must acquire them from its independently admitted stock
 * wallet, database and selected daemon while the exact native case remains current. */
export function verifyStockLeaderWowCredit(input:Readonly<{
 case32:string;offerId28:string;bidId28:string;
 native:Readonly<{role:'forward-requester-follower';direction:'LtcForWow';offerId28:string;bidId28:string;session32:string;depositTransaction32:string;depositWireDigest32:string}>;
 stock:Readonly<{network:'mainnet';expectedSeedBefore:boolean;expectedSeedAfter:boolean;primaryBefore:Readonly<{address:string}>;primaryAfter:Readonly<{address:string}>;primaryAddressSha256:string;offerId28:string;bidId28:string;lockTransaction32:string;sweepTransaction32:string;sweepWireDigest32:string;principalAtoms:string;maxSweepFeeAtoms:string;graph:Readonly<{bid:Readonly<{bid_id:string;offer_id:string}>;swap:Readonly<{bid_id:string;b_lock_tx_id:string}>;lock:Readonly<{bid_id:string;tx_type:number;txid:string;spend_txid:string}>}>}>;
 daemonBefore:Readonly<{status:string;nettype:string;untrusted:boolean;height:number;top_block_hash:string}>;
 daemonAfter:Readonly<{status:string;nettype:string;untrusted:boolean;height:number;top_block_hash:string}>;
 evidence:Parameters<typeof verifyNativeWowCredit>[1];
 publicViewKey:Uint8Array;publicSpendKey:Uint8Array;
}>,privateViewKey:Uint8Array){
 // The caller transfers this temporary buffer to the verifier, including on refusal.
 // Core copies and clears its own byte buffer; a short-lived isolated process is
 // still required because JavaScript cannot reliably erase BigInt intermediates.
 try{
  const hex=/^(?!0+$)[0-9a-f]{64}$/,id=/^(?!0+$)[0-9a-f]{56}$/,n=input.native,s=input.stock;
  if(!(privateViewKey instanceof Uint8Array)||privateViewKey.length!==32||typeof SharedArrayBuffer!=='undefined'&&privateViewKey.buffer instanceof SharedArrayBuffer)throw Error('stock-credit-input');
  if(!hex.test(input.case32)||!id.test(input.offerId28)||!id.test(input.bidId28)||n.role!=='forward-requester-follower'||n.direction!=='LtcForWow'
   ||n.offerId28!==input.offerId28||s.offerId28!==input.offerId28||n.bidId28!==input.bidId28||s.bidId28!==input.bidId28
   ||!hex.test(n.session32)||!hex.test(n.depositTransaction32)||!hex.test(n.depositWireDigest32)||n.depositTransaction32!==s.lockTransaction32
   ||!hex.test(s.sweepTransaction32)||!hex.test(s.sweepWireDigest32)||s.sweepTransaction32===s.lockTransaction32
   ||s.network!=='mainnet'||s.expectedSeedBefore!==true||s.expectedSeedAfter!==true
   ||s.graph.bid.bid_id!==input.bidId28||s.graph.bid.offer_id!==input.offerId28||s.graph.swap.bid_id!==input.bidId28||s.graph.swap.b_lock_tx_id!==n.depositTransaction32
   ||s.graph.lock.bid_id!==input.bidId28||s.graph.lock.tx_type!==12||s.graph.lock.txid!==n.depositTransaction32||s.graph.lock.spend_txid!==s.sweepTransaction32)throw Error('stock-credit-binding');
  if(typeof s.primaryBefore.address!=='string'||s.primaryBefore.address!==s.primaryAfter.address||!hex.test(s.primaryAddressSha256)
   ||bytesToHex(sha256(new TextEncoder().encode(s.primaryBefore.address)))!==s.primaryAddressSha256)throw Error('stock-credit-recipient');
  const before=input.daemonBefore,after=input.daemonAfter;
  if(before.status!=='OK'||after.status!=='OK'||before.nettype!=='mainnet'||after.nettype!=='mainnet'||before.untrusted!==false||after.untrusted!==false
   ||!Number.isSafeInteger(before.height)||before.height!==after.height||before.height!==input.evidence.tip_height+1
   ||!hex.test(before.top_block_hash)||before.top_block_hash!==after.top_block_hash||before.top_block_hash!==input.evidence.tip_hash)throw Error('stock-credit-daemon');
  const identity={schema:1 as const,session32:n.session32,transaction32:s.sweepTransaction32,wireDigest32:s.sweepWireDigest32,destination:s.primaryBefore.address,principalAtoms:s.principalAtoms,maxFeeAtoms:s.maxSweepFeeAtoms};
  const verified=verifyNativeWowCredit(identity,input.evidence,{privateViewKey,publicViewKey:input.publicViewKey,publicSpendKey:input.publicSpendKey});
  // Omit the Core label that presumes a native-signed transaction: this sweep is
  // constructed by stock. Matching its actual native causal origin remains the
  // responsibility of the admitted owner, not this pure comparison.
  const {nativeSignedWireMatched:_nativeLabel,...publicCredit}=verified;
  return Object.freeze({...publicCredit,kind:'stock-leader-wow-recipient-comparison' as const,case32:input.case32,offerId28:input.offerId28,bidId28:input.bidId28,
   daemonWireDigestMatched:true as const,stockGraphDataMatched:true as const,stockOwnerVerified:false as const,nativeCausalityVerified:false as const,stockCustodyVerified:false as const,settlementVerified:false as const});
 }catch{throw Error('Stock WOW recipient comparison refused.');}
 finally{if(privateViewKey instanceof Uint8Array)privateViewKey.fill(0);}
}
