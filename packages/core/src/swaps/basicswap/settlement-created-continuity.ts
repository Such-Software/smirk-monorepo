import {hkdf} from '@noble/hashes/hkdf';
import {hmac} from '@noble/hashes/hmac';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex,concatBytes,hexToBytes} from '@noble/hashes/utils';
import {backupFail} from './settlement-backup';

const purpose=new TextEncoder().encode('Smirk/native-recovery/verified-created-cold-file/v1\0');
export interface CreatedColdChallenge { readonly nonce32:string; readonly file32:string }
export function readCreatedColdChallenge(value:unknown):CreatedColdChallenge {
  if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return backupFail('created_challenge');
  const fields=Object.getOwnPropertyDescriptors(value);
  if(Reflect.ownKeys(fields).length!==2)return backupFail('created_challenge');
  const parsed=(name:string)=>{
    const field=fields[name];
    if(!field||!Object.hasOwn(field,'value')||typeof field.value!=='string'||! /^[0-9a-f]{64}$/.test(field.value))return backupFail('created_challenge');
    return field.value as string;
  };
  return Object.freeze({nonce32:parsed('nonce32'),file32:parsed('file32')});
}
/** The wallet key is scoped to the file codec. This tag cannot sign a transaction or another message type. */
export function createdColdTag(key:Uint8Array,request:CreatedColdChallenge):Uint8Array {
  const value=readCreatedColdChallenge(request);
  const file=hexToBytes(value.file32),receiptKey=hkdf(sha256,key,file,purpose,32);
  try{return hmac(sha256,receiptKey,concatBytes(purpose,file,hexToBytes(value.nonce32)));}
  finally{receiptKey.fill(0);}
}
export function verifyCreatedColdTag(key:Uint8Array,request:CreatedColdChallenge,tag:string):void {
  if(typeof tag!=='string'||! /^[0-9a-f]{64}$/.test(tag))return backupFail('created_cold_readback');
  const expected=createdColdTag(key,request),supplied=hexToBytes(tag);
  try{
    let difference=0;for(let i=0;i<expected.length;i++)difference|=expected[i]!^supplied[i]!;
    if(difference!==0)return backupFail('created_cold_readback');
  }finally{expected.fill(0);supplied.fill(0);}
}
export function newCreatedColdChallenge(file32:string):CreatedColdChallenge {
  return readCreatedColdChallenge({file32,nonce32:bytesToHex(crypto.getRandomValues(new Uint8Array(32)))});
}
