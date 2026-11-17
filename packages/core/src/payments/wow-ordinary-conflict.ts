/** Bounded type-8 transaction decoding for public conflict evidence, without signature or chainwork claims. */
import { ed25519 } from '@noble/curves/ed25519';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { WOW_LEDGER_MAX_WIRE, wowLedgerFail as fail } from './wow-spend-ledger-record';
import { verifyPrivacyOrdinaryBlockMembership } from './wow-ordinary-inclusion';
import type { WowChainEvidence } from '../api/wallet-lws';

const U64=(1n<<64n)-1n,ORDER=ed25519.CURVE.n;
const le=(raw:Uint8Array)=>raw.reduceRight((n,byte)=>(n<<8n)|BigInt(byte),0n);
/** The parser checks canonical serialization and key images, not ring signatures. */
export function inspectWowOrdinaryConflictWire(hex:string):Readonly<{transaction32:string;keyImages32:readonly string[];signatureVerified:false}> {
 return inspectPrivacyOrdinaryConflictWire('wow',hex);
}
export function inspectPrivacyOrdinaryConflictWire(asset:'wow'|'xmr',hex:string):Readonly<{transaction32:string;keyImages32:readonly string[];signatureVerified:false}> {
 if(asset!=='wow'&&asset!=='xmr')return fail('ordinary_conflict_asset');const ring=asset==='wow'?22:16;
 if(typeof hex!=='string'||!hex.length||hex.length>WOW_LEDGER_MAX_WIRE*2||!/^(?:[0-9a-f]{2})+$/.test(hex))return fail('ordinary_conflict_wire');
 const raw=hexToBytes(hex);let at=0;
 const take=(n:number)=>{if(!Number.isSafeInteger(n)||n<0||n>raw.length-at)return fail('ordinary_conflict_truncated');const out=raw.subarray(at,at+n);at+=n;return out;};
 const uint=()=>{let out=0n;for(let i=0;i<10;i++){const b=take(1)[0]!;out|=BigInt(b&127)<<BigInt(i*7);if(!(b&128)){if(out>U64||i>0&&b===0)return fail('ordinary_conflict_varint');return out;}}return fail('ordinary_conflict_varint');};
 const count=(maximum:number)=>{const n=uint();if(n>BigInt(maximum))return fail('ordinary_conflict_bound');return Number(n);};
 const scalar=()=>{if(le(take(32))>=ORDER)return fail('ordinary_conflict_scalar');};
 if(uint()!==2n)return fail('ordinary_conflict_version');uint();const inputs=count(64);if(inputs<1)return fail('ordinary_conflict_inputs');
 const images:string[]=[];
 for(let i=0;i<inputs;i++){
  if(take(1)[0]!==2||uint()!==0n||count(ring)!==ring)return fail('ordinary_conflict_input');
  let offset=0n;for(let j=0;j<ring;j++){const n=uint();if(j>0&&n===0n||offset+n>U64)return fail('ordinary_conflict_ring');offset+=n;}
  const rawImage=take(32);try{const point=ed25519.ExtendedPoint.fromHex(rawImage);if(point.equals(ed25519.ExtendedPoint.ZERO)||!point.isTorsionFree())return fail('ordinary_conflict_image');}catch{return fail('ordinary_conflict_image');}
  images.push(bytesToHex(rawImage));
 }
 if(new Set(images).size!==images.length)return fail('ordinary_conflict_image');
 const outputs=count(16);if(outputs<2)return fail('ordinary_conflict_outputs');
 for(let i=0;i<outputs;i++){if(uint()!==0n)return fail('ordinary_conflict_output');const tag=take(1)[0];if(tag!==2&&tag!==3)return fail('ordinary_conflict_output');take(32+(tag===3?1:0));}
 take(count(1024));const prefixEnd=at;
 if(take(1)[0]!==(asset==='wow'?8:6))return fail('ordinary_conflict_type');uint();take(outputs*8);take(outputs*32);const baseEnd=at;
 if(take(1)[0]!==1)return fail('ordinary_conflict_proof');take(3*32);scalar();scalar();scalar();
 const left=count(10);take(left*32);const right=count(10);take(right*32);
 for(let i=0;i<inputs;i++){for(let j=0;j<ring+1;j++)scalar();take(32);}
 take(inputs*32);if(at!==raw.length)return fail('ordinary_conflict_trailing');
 const transaction32=bytesToHex(keccak_256(concatBytes(keccak_256(raw.subarray(0,prefixEnd)),keccak_256(raw.subarray(prefixEnd,baseEnd)),keccak_256(raw.subarray(baseEnd)))));
 return Object.freeze({transaction32,keyImages32:Object.freeze(images),signatureVerified:false as const});
}

/** A candidate is useful only when its exact decoded key image is in the source block. */
export function verifyWowOrdinaryConflict(held:readonly string[],evidence:WowChainEvidence):Readonly<{transaction32:string;sourceAnchor32:string;keyImages32:readonly string[];confirmations:number;signatureVerified:false;chainworkVerified:false}> {
 return verifyPrivacyOrdinaryConflict('wow',held,evidence);
}
export function verifyPrivacyOrdinaryConflict(asset:'wow'|'xmr',held:readonly string[],evidence:WowChainEvidence):Readonly<{transaction32:string;sourceAnchor32:string;keyImages32:readonly string[];confirmations:number;signatureVerified:false;chainworkVerified:false}> {
 if(!Array.isArray(held)||!held.length||held.length>64||held.some(image=>typeof image!=='string'||!/^[0-9a-f]{64}$/.test(image))||new Set(held).size!==held.length)return fail('ordinary_conflict_held');
 if(!evidence||typeof evidence.transaction_blob!=='string')return fail('ordinary_conflict_source');
 const parsed=inspectPrivacyOrdinaryConflictWire(asset,evidence.transaction_blob),matches=parsed.keyImages32.filter(image=>held.includes(image));
 if(!matches.length)return fail('ordinary_conflict_unrelated');
 const block=verifyPrivacyOrdinaryBlockMembership(asset,parsed.transaction32,evidence);
 return Object.freeze({...block,keyImages32:Object.freeze(matches),signatureVerified:false as const});
}
