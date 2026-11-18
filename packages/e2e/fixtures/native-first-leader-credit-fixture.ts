/** Disposable public test recipe, with fixed view scalar seven. No real funds or valid signature. */
import {ed25519}from '@noble/curves/ed25519';
import {keccak_256}from '@noble/hashes/sha3';
import {sha256}from '@noble/hashes/sha256';
import {concatBytes,bytesToHex,hexToBytes}from '@noble/hashes/utils';
import {wowAddress,xmrAddress}from '../../core/src/address';
const G=ed25519.ExtendedPoint.BASE,H=ed25519.ExtendedPoint.fromHex('8b655970153799af2aeadc9ff1add0ea6c7251d54154cfa92c173a0dd39c1f94');
const encoder=new TextEncoder();
function integer(n:bigint,length=32){return Uint8Array.from({length},(_,i)=>Number((n>>BigInt(8*i))&255n));}
function compact(n:bigint){const out=[];while(n>=128n){out.push(Number(n%128n)+128);n/=128n;}out.push(Number(n));return new Uint8Array(out);}
function hashScalar(raw:Uint8Array){const h=keccak_256(raw);let n=0n;for(let i=h.length-1;i>=0;i--)n=256n*n+BigInt(h[i]!);return n%ed25519.CURVE.n;}
/** Structurally valid, unsigned test block. The coinbase and header carry no real funds. */
export function creditFixtureBlock(height:number,transactions:readonly string[],asset:'wow'|'xmr'='wow'){
 const header=concatBytes(new Uint8Array(asset==='wow'?[20,20]:[16,16]),compact(BigInt(height*120)),new Uint8Array(32),new Uint8Array(4),...(asset==='wow'?[new Uint8Array(64),new Uint8Array(2)]:[]));
 const prefix=concatBytes(new Uint8Array([2,0,1,255]),compact(BigInt(height)),new Uint8Array([1,1,2]),G.toRawBytes(),new Uint8Array([0]));
 const miner=concatBytes(prefix,new Uint8Array([0])),minerHash=keccak_256(concatBytes(keccak_256(prefix),keccak_256(new Uint8Array([0])),new Uint8Array(32)));
 let leaves=[minerHash,...transactions.map(hexToBytes)];while(leaves.length>1){let power=1;while(power*2<=leaves.length)power*=2;if(power===leaves.length)power/=2;const over=leaves.length-power,start=power-over,next=leaves.slice(0,start);for(let i=0;i<over;i++)next.push(keccak_256(concatBytes(leaves[start+2*i]!,leaves[start+2*i+1]!)));leaves=next;}
 const body=concatBytes(header,leaves[0]!,compact(BigInt(1+transactions.length)));
 return {height,hash:bytesToHex(keccak_256(concatBytes(compact(BigInt(body.length)),body))),blob:bytesToHex(concatBytes(header,miner,compact(BigInt(transactions.length)),...transactions.map(hexToBytes)))};
}
export function firstNativeCreditFixture(options:Readonly<{asset?:'wow'|'xmr';rctType?:6|8;fullCommitment?:boolean;dividedCommitment?:boolean;tipHeight?:number;stockDummy?:boolean;foreignNonzero?:boolean;ownedZero?:boolean;duplicateOutput?:boolean;duplicateCommitment?:boolean;outputCount?:1|3}>={}){
 const asset=options.asset??'wow',rctType=options.rctType??(asset==='xmr'?6:8),ring=asset==='xmr'?16:22;
 const keys={privateViewKey:integer(7n),publicViewKey:G.multiply(7n).toRawBytes(),publicSpendKey:G.multiply(5n).toRawBytes()};
 const txKey=G.multiply(13n).toRawBytes(),R=G.multiply(13n),fee=501n,principal=11000000000n,foreign=options.stockDummy?(options.foreignNonzero?1n:0n):options.ownedZero?0n:1n,amounts=[foreign,principal-fee-foreign];
 const outputs=[],encrypted=[],commitments=[];
 for(const[index,amount]of amounts.entries()){
  const dummy=Boolean(options.stockDummy&&index===0),view=dummy?11n:7n,spend=dummy?19n:5n;
  const derivation=concatBytes(R.multiply(view*8n).toRawBytes(),compact(BigInt(index))),shared=hashScalar(derivation),sharedBytes=integer(shared);
  const tag=keccak_256(concatBytes(encoder.encode('view_tag'),derivation))[0]!,key=G.multiplyUnsafe(shared).add(G.multiply(spend)).toRawBytes();outputs.push(concatBytes(compact(0n),new Uint8Array([3]),key,new Uint8Array([tag])));
  const mask=hashScalar(concatBytes(encoder.encode('commitment_mask'),sharedBytes)),maskBytes=keccak_256(concatBytes(encoder.encode('amount'),sharedBytes));let amountMask=0n;for(let i=7;i>=0;i--)amountMask=256n*amountMask+BigInt(maskBytes[i]!);
  encrypted.push(integer(amount^amountMask,8));
  const commitment=G.multiplyUnsafe(mask).add(H.multiplyUnsafe(amount));
  // Type 8 uses C/8; Monero type 6 uses the full commitment.
  const inv8=(3n*ed25519.CURVE.n+1n)/8n;
  commitments.push(((rctType===8&&!options.fullCommitment)||options.dividedCommitment?commitment.multiply(inv8):commitment).toRawBytes());
 }
 if(options.duplicateOutput)outputs[0]=outputs[1]!;if(options.duplicateCommitment)commitments[0]=commitments[1]!;
 const selectedOutputs=options.outputCount===1?outputs.slice(0,1):options.outputCount===3?[...outputs,outputs[0]!]:outputs;
 const selectedEncrypted=options.outputCount===1?encrypted.slice(0,1):options.outputCount===3?[...encrypted,encrypted[0]!]:encrypted;
 const selectedCommitments=options.outputCount===1?commitments.slice(0,1):options.outputCount===3?[...commitments,commitments[0]!]:commitments;
 const extra=concatBytes(new Uint8Array([1]),txKey,new Uint8Array([2,9,1]),new Uint8Array(8));
 const prefix=concatBytes(new Uint8Array([2,0,1,2,0,ring]),new Uint8Array(ring).fill(1),G.multiply(11n).toRawBytes(),new Uint8Array([selectedOutputs.length]),...selectedOutputs,compact(BigInt(extra.length)),extra);
 const base=concatBytes(new Uint8Array([rctType]),compact(fee),...selectedEncrypted,...selectedCommitments),prunable=new Uint8Array([1,2,3,4]),raw=concatBytes(prefix,base,prunable);
 const transaction32=bytesToHex(keccak_256(concatBytes(keccak_256(prefix),keccak_256(base),keccak_256(prunable))));
 const identity={schema:1 as const,case32:'a'.repeat(64),clientSourceCommit40:'b'.repeat(40),session32:'c'.repeat(64),transaction32,wireDigest32:bytesToHex(sha256(raw)),destination:(asset==='wow'?wowAddress:xmrAddress)(keys.publicSpendKey,keys.publicViewKey),principalAtoms:String(principal),maxFeeAtoms:'1000'};
 const inclusion=creditFixtureBlock(100,[transaction32,'ab'.repeat(32)],asset),tip=creditFixtureBlock(options.tipHeight??109,['cd'.repeat(32)],asset);
 const evidence={...(asset==='xmr'?{asset:'xmr' as const}:{}),schema_version:1 as const,transaction:transaction32,transaction_blob:bytesToHex(raw),inclusion_height:100,output_indices:[1,2],tip_height:tip.height,tip_hash:tip.hash,blocks:[inclusion,tip],outputs:[],ring:[]};
 return {identity,evidence,keys,prefix,base,prunable,referenceInput:{pruned:bytesToHex(concatBytes(prefix,base)),prunable:bytesToHex(prunable),publicSpendKey:bytesToHex(keys.publicSpendKey),blocks:evidence.blocks.map(block=>block.blob)}};
}
