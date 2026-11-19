import {nativePairFromAlgorithm} from '@smirk/core';
/** Public IDs only. The native capsule and Session keep all credential authority. */
export function privateWowDiscoveryAllowed(pin:Readonly<{walletFingerprint:string;initial:Readonly<{source:Readonly<{algorithmId:string}>}>}>|null,surface:string,fingerprint:string,
  utxo:string,privacy:string,reverseOwner:boolean):boolean {
  if(!pin||surface!=='browser'||fingerprint!==pin.walletFingerprint||!reverseOwner)return false;
  try{
    const selected=nativePairFromAlgorithm(pin.initial.source.algorithmId,'reverse-settlement');
    return (selected.id==='ltc-wow'||selected.id==='btc-xmr')&&selected.utxo===utxo&&selected.privacy===privacy;
  }catch{return false;}
}
export function wowDepositCandidates(value:unknown,preparationDigest32:string):readonly string[] {
  if(!value||typeof value!=='object')throw new Error('Deposit discovery unavailable.');
  const row=value as Record<string,unknown>;
  if(Object.keys(row).some(key=>!['schema','preparationDigest32','candidates','verified'].includes(key))
    ||row.schema!==1||row.preparationDigest32!==preparationDigest32||row.verified!==false
    ||!Array.isArray(row.candidates)||row.candidates.length>16
    ||row.candidates.some(id=>typeof id!=='string'||!/^[0-9a-f]{64}$/.test(id))
    ||new Set(row.candidates).size!==row.candidates.length)throw new Error('Deposit discovery unavailable.');
  return Object.freeze([...row.candidates]) as readonly string[];
}

/** Exact native record and live host observation; no backend credential is retained. */
export function wowDepositDiscoveryBinding(metadata:Record<string,unknown>,scope:Readonly<{session32:string;backend32:string;generation:bigint}>):string {
 const fields=['session32','graphDigest32','preparationDigest32','capsuleDigest32','checkpointDigest32','unsignedLockTxid'];
 for(const field of fields)if(typeof metadata[field]!=='string'||!/^[0-9a-f]{64}$/.test(metadata[field] as string))throw new Error('Deposit discovery unavailable.');
 if(metadata.session32!==scope.session32||!/^[0-9a-f]{64}$/.test(scope.backend32)||typeof scope.generation!=='bigint'||scope.generation<0n
  ||typeof metadata.checkpointRevision!=='string'||!/^[1-9][0-9]{0,19}$/.test(metadata.checkpointRevision))throw new Error('Deposit discovery unavailable.');
 return JSON.stringify([...fields.map(field=>metadata[field]),metadata.checkpointRevision,scope.backend32,scope.generation.toString()]);
}
export function currentWowDepositCandidates(saved:Readonly<{binding:string;ids:readonly string[]}>|undefined,binding:string):readonly string[] {
 return saved?.binding===binding?saved.ids:Object.freeze([]);
}
