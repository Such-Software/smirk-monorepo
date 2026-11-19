/** Read-only verification of the exact native type-8 sweep and its primary recipient.
 * The selected backend supplies inclusion. This is not a chainwork verifier.
 * Parsing, derivations and commitments follow the vendored monero-oxide owners:
 * transaction.rs, ringct.rs, wallet/src/{lib,scan}.rs and ed25519/src/commitment.rs.
 */
import {ed25519} from '@noble/curves/ed25519';
import {keccak_256} from '@noble/hashes/sha3';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex,hexToBytes,concatBytes} from '@noble/hashes/utils';
import {wowAddress,xmrAddress} from '../../address';
import type {WowChainEvidence} from './settlement-transport';
function equalBytes(a:Uint8Array,b:Uint8Array):boolean{if(a.length!==b.length)return false;let delta=0;for(let i=0;i<a.length;i++)delta|=a[i]!^b[i]!;return delta===0;}
export const NATIVE_WOW_RECIPIENT_CONFIRMATIONS=10;
const L=ed25519.CURVE.n,U64=(1n<<64n)-1n,G=ed25519.ExtendedPoint.BASE;
const H=ed25519.ExtendedPoint.fromHex('8b655970153799af2aeadc9ff1add0ea6c7251d54154cfa92c173a0dd39c1f94');
const text=new TextEncoder(),branded=new WeakMap<object,string>();
function refuse(cause:string):never{const e=new Error('Native recipient verification refused.');branded.set(e,cause);throw e;}
export function nativeWowCreditFailure(error:unknown):string|null{return error&&typeof error==='object'?branded.get(error)??null:null;}
const need=(v:unknown,cause:string):void=>{if(!v)refuse(cause);};
const le=(v:Uint8Array):bigint=>v.reduceRight((n,b)=>(n<<8n)|BigInt(b),0n);
const scalar=(v:Uint8Array):bigint=>le(keccak_256(v))%L;
function scalarBytes(n:bigint):Uint8Array{const b=new Uint8Array(32);for(let i=0;i<32;i++){b[i]=Number(n&255n);n>>=8n;}return b;}
function varint(n:bigint):Uint8Array{const b:number[]=[];do{b.push(Number(n&127n)|(n>127n?128:0));n>>=7n;}while(n);return new Uint8Array(b);}
function point(raw:Uint8Array){try{const p=ed25519.ExtendedPoint.fromHex(raw);need(!p.equals(ed25519.ExtendedPoint.ZERO)&&p.isTorsionFree(),'credit-point');return p;}catch(error){if(nativeWowCreditFailure(error))throw error;return refuse('credit-point');}}
function parse(raw:Uint8Array,asset:'wow'|'xmr') {
 let at=0;
 const take=(n:number)=>{need(Number.isSafeInteger(n)&&n>=0&&at+n<=raw.length,'credit-truncated');const b=raw.subarray(at,at+n);at+=n;return b;};
 const uint=()=>{const start=at;let n=0n;for(let i=0;i<10;i++){const b=take(1)[0]!;n|=BigInt(b&127)<<BigInt(i*7);if(!(b&128)){need(n<=U64&&equalBytes(varint(n),raw.subarray(start,at)),'credit-varint');return n;}}return refuse('credit-varint');};
 need(uint()===2n&&uint()===0n,'credit-version-or-timelock');need(uint()===1n&&take(1)[0]===2&&uint()===0n,'credit-input');
 const ringSize=asset==='wow'?22:16;const ring=uint();need(ring===BigInt(ringSize),'credit-ring');let offset=0n;for(let i=0;i<ringSize;i++){const delta=uint();need((i===0||delta>0n)&&offset+delta<=U64,'credit-ring');offset+=delta;}point(take(32));
 need(uint()===2n,'credit-outputs');const outputs=[];
 for(let i=0;i<2;i++){need(uint()===0n,'credit-output-amount');const tag=take(1)[0];need(tag===2||tag===3,'credit-output-type');outputs.push({key:take(32),viewTag:tag===3?take(1)[0]:undefined});}
 const length=uint();need(length<=1024n,'credit-extra');const extra=take(Number(length)),prefixEnd=at;
 let txKey:Uint8Array|undefined;const additional:Uint8Array[]=[];let x=0;
 const extraTake=(n:number)=>{need(x+n<=extra.length,'credit-extra');const b=extra.subarray(x,x+n);x+=n;return b;};
 while(x<extra.length){const tag=extraTake(1)[0];if(tag===1){need(!txKey,'credit-extra');txKey=extraTake(32);}else if(tag===2){const n=extraTake(1)[0]!;need(n<=255,'credit-extra');extraTake(n);}else if(tag===4){need(additional.length===0&&extraTake(1)[0]===2,'credit-extra');additional.push(extraTake(32),extraTake(32));}else return refuse('credit-extra');}
 need(txKey,'credit-tx-key');need(take(1)[0]===(asset==='wow'?8:6),'credit-rct-type');const fee=uint(),encrypted=[take(8),take(8)],commitments=[take(32),take(32)],baseEnd=at;
 need(at<raw.length,'credit-prunable-missing');
 const transaction32=bytesToHex(keccak_256(concatBytes(keccak_256(raw.subarray(0,prefixEnd)),keccak_256(raw.subarray(prefixEnd,baseEnd)),keccak_256(raw.subarray(baseEnd)))));
 return {transaction32,outputs,txKey:txKey!,additional,fee,encrypted,commitments};
}
/** Parse the signed Wownero block envelope and coinbase with bounded, canonical encoding.
 * This checks serialization and transaction membership, not PoW, miner signatures, or chainwork.
 */
export function inspectPrivacyCreditBlock(asset:'wow'|'xmr',blob:string) {
 need(asset==='wow'||asset==='xmr','credit-asset');
 need(typeof blob==='string'&&blob.length>0&&blob.length<=2_000_000&&/^(?:[0-9a-f]{2})+$/.test(blob),'credit-block');
 const raw=hexToBytes(blob);let at=0;
 const take=(n:number)=>{need(Number.isSafeInteger(n)&&n>=0&&n<=raw.length-at,'credit-block');const v=raw.subarray(at,at+n);at+=n;return v;};
 const uint=()=>{const start=at;let n=0n;for(let i=0;i<10;i++){const b=take(1)[0]!;n|=BigInt(b&127)<<BigInt(7*i);if(!(b&128)){need(n<=U64&&equalBytes(varint(n),raw.subarray(start,at)),'credit-block');return n;}}return refuse('credit-block');};
 const size=(n:bigint)=>{need(n<=BigInt(raw.length-at)&&n<=BigInt(Number.MAX_SAFE_INTEGER),'credit-block');return Number(n);};
 const major=uint(),minor=uint();need((asset==='wow'?major>=18n&&major<=20n:major===16n)&&minor<=255n,'credit-block');uint();take(asset==='wow'?32+4+64+2:32+4);const header=raw.subarray(0,at);
 const txStart=at,version=uint();need(version===1n||version===2n,'credit-block');uint();
 need(uint()===1n&&take(1)[0]===255,'credit-block');const height=uint();need(height<=BigInt(Number.MAX_SAFE_INTEGER),'credit-block');
 const outputs=size(uint());for(let i=0;i<outputs;i++){uint();const tag=take(1)[0];need(tag===2||tag===3,'credit-block');take(32+(tag===3?1:0));}
 take(size(uint()));const prefix=raw.subarray(txStart,at);
 let coinbase:Uint8Array;if(version===1n)coinbase=keccak_256(prefix);else{need(take(1)[0]===0,'credit-block');coinbase=keccak_256(concatBytes(keccak_256(prefix),keccak_256(new Uint8Array([0])),new Uint8Array(32)));}
 const count=size(uint());need(count<0x10000000&&count*32===raw.length-at,'credit-block');
 const transactions:Uint8Array[]=[];for(let i=0;i<count;i++)transactions.push(take(32));need(at===raw.length,'credit-block');
 let leaves=[coinbase,...transactions];while(leaves.length>1){let power=1;while(power*2<=leaves.length)power*=2;if(power===leaves.length)power/=2;const over=leaves.length-power,start=power-over,next=leaves.slice(0,start);for(let i=0;i<over;i++)next.push(keccak_256(concatBytes(leaves[start+2*i]!,leaves[start+2*i+1]!)));leaves=next;}
 const hashingBlob=concatBytes(header,leaves[0]!,varint(BigInt(count+1)));
 return Object.freeze({height:Number(height),hash:bytesToHex(keccak_256(concatBytes(varint(BigInt(hashingBlob.length)),hashingBlob))),transactions:Object.freeze(transactions.map(bytesToHex))});
}
export function inspectWowneroCreditBlock(blob:string) {return inspectPrivacyCreditBlock('wow',blob);}
export interface NativeWowSweepIdentity {
 readonly schema:1;readonly session32:string;
 readonly transaction32:string;readonly wireDigest32:string;readonly destination:string;readonly principalAtoms:string;readonly maxFeeAtoms:string;
}
/** The caller supplies an actual native dispatch identity, never a backend-selected transaction. */
function verifyRecipientCredit(identity:NativeWowSweepIdentity,evidence:WowChainEvidence,keys:Readonly<{privateViewKey:Uint8Array;publicViewKey:Uint8Array;publicSpendKey:Uint8Array}>,minimumConfirmations:number,mode:'native'|'stock',asset:'wow'|'xmr'='wow'){
 need(asset==='wow'?evidence?.asset===undefined:evidence?.asset==='xmr','credit-asset');
 need(identity.schema===1&&/^[0-9a-f]{64}$/.test(identity.transaction32)&&/^[0-9a-f]{64}$/.test(identity.wireDigest32),'credit-native-identity');
 if(mode==='stock')need(/^(?!0{64}$)[0-9a-f]{64}$/.test(identity.session32)&&/^(?!0{64}$)[0-9a-f]{64}$/.test(identity.transaction32)&&/^(?!0{64}$)[0-9a-f]{64}$/.test(identity.wireDigest32)&&/^(0|[1-9][0-9]{0,19})$/.test(identity.principalAtoms)&&/^(0|[1-9][0-9]{0,19})$/.test(identity.maxFeeAtoms),'credit-stock-identity');
 need(Number.isSafeInteger(minimumConfirmations)&&minimumConfirmations>=NATIVE_WOW_RECIPIENT_CONFIRMATIONS&&minimumConfirmations<=60,'credit-confirmation-policy');
 need(keys.privateViewKey.length===32&&keys.publicViewKey.length===32&&keys.publicSpendKey.length===32,'credit-wallet');
 const privateView=keys.privateViewKey.slice();
 try{
  const view=le(privateView);need(view>0n&&view<L&&equalBytes(G.multiply(view).toRawBytes(),keys.publicViewKey)&&(asset==='wow'?wowAddress:xmrAddress)(keys.publicSpendKey,keys.publicViewKey)===identity.destination,'credit-recipient');
  need(evidence?.schema_version===1&&evidence.transaction===identity.transaction32&&typeof evidence.transaction_blob==='string'&&evidence.transaction_blob.length<=2_000_000&&/^(?:[0-9a-f]{2})+$/.test(evidence.transaction_blob),'credit-source');
  const raw=hexToBytes(evidence.transaction_blob);need(bytesToHex(sha256(raw))===identity.wireDigest32,'credit-native-wire');const tx=parse(raw,asset);need(tx.transaction32===identity.transaction32,'credit-transaction-hash');
  if(mode==='stock')need(!equalBytes(tx.outputs[0]!.key,tx.outputs[1]!.key)&&!equalBytes(tx.commitments[0]!,tx.commitments[1]!), 'credit-duplicate-output');
  need(Number.isSafeInteger(evidence.inclusion_height)&&evidence.inclusion_height>0&&Number.isSafeInteger(evidence.tip_height)&&evidence.tip_height>=evidence.inclusion_height&&/^[0-9a-f]{64}$/.test(evidence.tip_hash),'credit-inclusion-unknown');
  const confirmations=evidence.tip_height-evidence.inclusion_height+1;
  try {
   need(Array.isArray(evidence.blocks)&&evidence.blocks.length<=64,'credit-inclusion-source');
   const selected=(height:number)=>{const rows=evidence.blocks.filter(b=>b&&b.height===height);need(rows.length===1,'credit-inclusion-source');const row=rows[0]!;
    need(typeof row.hash==='string'&&/^[0-9a-f]{64}$/.test(row.hash),'credit-inclusion-source');const block=inspectPrivacyCreditBlock(asset,row.blob);
    need(block.height===height&&block.hash===row.hash,'credit-inclusion-source');return block;};
   const inclusion=selected(evidence.inclusion_height),tip=selected(evidence.tip_height);
   need(tip.hash===evidence.tip_hash&&inclusion.transactions.filter(hash=>hash===identity.transaction32).length===1,'credit-inclusion-source');
  } catch { return refuse('credit-inclusion-source'); }
  const principal=BigInt(identity.principalAtoms),maximum=BigInt(identity.maxFeeAtoms);need(principal>0n&&principal<=U64&&maximum>0n&&maximum<=U64&&tx.fee>0n&&tx.fee<=maximum&&tx.fee<principal,'credit-fee');
  const spend=point(keys.publicSpendKey),owned=[];let total=0n,unownedOutputCount=0;
  for(let i=0;i<tx.outputs.length;i++){
   const output=tx.outputs[i]!;let amount:bigint|undefined;
   for(const key of [tx.txKey,...(tx.additional[i]?[tx.additional[i]!]:[])]){
    const derivation=concatBytes(point(key).multiply(view).multiply(8n).toRawBytes(),varint(BigInt(i))),shared=scalar(derivation);
    try{
     if(output.viewTag!==undefined&&keccak_256(concatBytes(text.encode('view_tag'),derivation))[0]!==output.viewTag)continue;
     if(!point(output.key).equals(G.multiplyUnsafe(shared).add(spend)))continue;
     const sharedBytes=scalarBytes(shared),mask=scalar(concatBytes(text.encode('commitment_mask'),sharedBytes)),amountMask=keccak_256(concatBytes(text.encode('amount'),sharedBytes));
     try{const n=le(tx.encrypted[i]!)^le(amountMask.subarray(0,8));// Wownero type 8 serializes outPk as C/8; restore C before amount verification.
     const committed=point(tx.commitments[i]!);need((asset==='wow'?committed.multiply(8n):committed).equals(G.multiplyUnsafe(mask).add(H.multiplyUnsafe(n))),'credit-commitment');amount=n;}finally{sharedBytes.fill(0);amountMask.fill(0);}
    }finally{derivation.fill(0);}
    if(amount!==undefined)break;
   }
   if(amount===undefined){need(mode==='stock','credit-output-ownership');unownedOutputCount++;continue;}
   need(mode==='stock'||amount>0n,'credit-output-ownership');total+=amount;need(total<=U64,'credit-amount-overflow');owned.push(Object.freeze({index:i,publicKey32:bytesToHex(output.key),amountAtoms:String(amount)}));
  }
  need(owned.length>0&&total>0n&&total+tx.fee===principal,'credit-net-amount');
  // Verify immutable wire and recipient math before waiting for chain maturity.
  need(confirmations>=minimumConfirmations,'credit-confirmation-floor');
  return Object.freeze({schema:1 as const,session32:identity.session32,transaction32:identity.transaction32,wireDigest32:identity.wireDigest32,recipientAddressSha256:bytesToHex(sha256(text.encode(identity.destination))),receivedAtoms:String(total),feeAtoms:String(tx.fee),principalAtoms:String(principal),outputs:Object.freeze(owned),inclusionHeight:evidence.inclusion_height,tipHeight:evidence.tip_height,tipHash32:evidence.tip_hash,confirmations,recipientOwnershipVerified:true as const,amountCommitmentsVerified:true as const,canonicalTransactionHashVerified:true as const,nativeSignedWireMatched:true as const,unownedOutputCount,chainTrust:'selected-backend-daemon' as const,chainworkVerified:false as const,financialAuthority:false as const});
 }catch(error){if(nativeWowCreditFailure(error))throw error;return refuse('credit-input');}
 finally{privateView.fill(0);}
}


/** Original native sweep policy remains strict: both outputs are recipient-owned. */
export function verifyNativeWowCredit(identity:NativeWowSweepIdentity,evidence:WowChainEvidence,keys:Readonly<{privateViewKey:Uint8Array;publicViewKey:Uint8Array;publicSpendKey:Uint8Array}>,minimumConfirmations=NATIVE_WOW_RECIPIENT_CONFIRMATIONS){
 const {unownedOutputCount:_unownedOutputCount,...native}=verifyRecipientCredit(identity,evidence,keys,minimumConfirmations,'native');
 return Object.freeze(native);
}
/** Stock sweep comparison verifies owned outputs only; foreign output amounts are unknown. */
export function verifyStockWowRecipientCredit(identity:NativeWowSweepIdentity,evidence:WowChainEvidence,keys:Readonly<{privateViewKey:Uint8Array;publicViewKey:Uint8Array;publicSpendKey:Uint8Array}>,minimumConfirmations=NATIVE_WOW_RECIPIENT_CONFIRMATIONS){
 const {nativeSignedWireMatched:_nativeSignedWireMatched,amountCommitmentsVerified:ownedAmountCommitmentsVerified,...stock}=verifyRecipientCredit(identity,evidence,keys,minimumConfirmations,'stock');
 return Object.freeze({...stock,ownedAmountCommitmentsVerified,nonOwnedOutputAmountsVerified:false as const,wireDigestMatched:true as const,stockOwnerVerified:false as const,settlementVerified:false as const});
}

export type HistoricalWowSweepIdentity=Awaited<ReturnType<typeof import('./protocol-bridge-host').observeHistoricalLeaderSweep>>;
/** Historical identities retain their authenticated storage origin, without synthetic lab identity. */
export function verifyHistoricalNativePrivacyCredit(identity:HistoricalWowSweepIdentity,...args:Parameters<typeof verifyNativeWowCredit> extends [unknown,...infer R]?R:never){
 need(identity.kind==='historical-native-wow-sweep'&&identity.canFund===false&&identity.financialAuthority===false,'credit-native-identity');
 need(identity.asset===undefined||identity.asset==='xmr','credit-asset');
 for(const key of ['settlementCaseId32','descriptorDigest32','openedCheckpointDigest32','checkpointDigest32','graphDigest32','sourceV5Digest32','backendIdentity32','operation32','planDigest32','authorityHistory32','fundingTxid32','fundingWireDigest32','capsuleDigest32'] as const)
  need(typeof identity[key]==='string'&&/^[0-9a-f]{64}$/.test(identity[key]),'credit-native-identity');
 const asset=identity.asset==='xmr'?'xmr':'wow';
 const [evidence,keys,minimumConfirmations=NATIVE_WOW_RECIPIENT_CONFIRMATIONS]=args;
 const {unownedOutputCount:_unownedOutputCount,...native}=verifyRecipientCredit(identity,evidence,keys,minimumConfirmations,'native',asset);
 return Object.freeze({...native,asset,pairId:`${identity.fundingAsset}-${asset}` as const,kind:'historical-native-wow-recipient-credit' as const,
  settlementCaseId32:identity.settlementCaseId32,descriptorDigest32:identity.descriptorDigest32,
  openedCheckpointDigest32:identity.openedCheckpointDigest32,checkpointDigest32:identity.checkpointDigest32,
  graphDigest32:identity.graphDigest32,sourceV5Digest32:identity.sourceV5Digest32,backendIdentity32:identity.backendIdentity32,
  operation32:identity.operation32,planDigest32:identity.planDigest32,authorityHistory32:identity.authorityHistory32,
  fundingTxid32:identity.fundingTxid32,fundingWireDigest32:identity.fundingWireDigest32,capsuleDigest32:identity.capsuleDigest32,
  fundingAsset:identity.fundingAsset,fundingPrincipalAtoms:identity.amountAtoms,fundingFeeAtoms:identity.fundingFeeAtoms,canFund:false as const});
}
export function verifyHistoricalNativeWowCredit(identity:HistoricalWowSweepIdentity,...args:Parameters<typeof verifyNativeWowCredit> extends [unknown,...infer R]?R:never){
 need(identity.asset===undefined,'credit-asset');return verifyHistoricalNativePrivacyCredit(identity,...args);
}
