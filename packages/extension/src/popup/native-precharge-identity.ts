/** Separate reviewed disclosure only. This selector grants no transaction authority. */
export interface NativePrechargeIdentityAdmission {
 readonly schema:1;readonly purpose:'native-precharge-identity';readonly extensionId:string;
 readonly reviewSha256:string;readonly backendIdentity32:string;readonly ltcAddressSha256:string;readonly wowAddressSha256:string;
 readonly reviewedAtMs:number;readonly expiresAtMs:number;
}
export const reviewedNativePrechargeIdentityAdmission:Readonly<NativePrechargeIdentityAdmission>|null=null;

export function parseNativePrechargeIdentityAdmission(value:unknown,now:number):Readonly<NativePrechargeIdentityAdmission>{
 if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw Error('Precharge identity admission refused.');
 const fields=Object.getOwnPropertyDescriptors(value),keys=['schema','purpose','extensionId','reviewSha256','backendIdentity32','ltcAddressSha256','wowAddressSha256','reviewedAtMs','expiresAtMs'];
 if(Reflect.ownKeys(fields).length!==keys.length||keys.some(k=>!fields[k]||!Object.hasOwn(fields[k]!, 'value')))throw Error('Precharge identity admission refused.');
 const row=Object.fromEntries(keys.map(key=>[key,fields[key]!.value])) as unknown as NativePrechargeIdentityAdmission;
 if(row.schema!==1||row.purpose!=='native-precharge-identity'||typeof row.extensionId!=='string'||!/^[a-p]{32}$/.test(row.extensionId)
  ||![row.reviewSha256,row.backendIdentity32,row.ltcAddressSha256,row.wowAddressSha256].every(v=>typeof v==='string'&&/^(?!0{64}$)[0-9a-f]{64}$/.test(v))||!Number.isSafeInteger(now)||!Number.isSafeInteger(row.reviewedAtMs)
  ||!Number.isSafeInteger(row.expiresAtMs)||row.reviewedAtMs<=0||row.reviewedAtMs>now||now>=row.expiresAtMs||row.expiresAtMs-row.reviewedAtMs>86400000)
  throw Error('Precharge identity admission refused.');
 return Object.freeze({...row});
}
export function currentNativePrechargeIdentityAdmission():Readonly<NativePrechargeIdentityAdmission>|null{
 const selected=reviewedNativePrechargeIdentityAdmission;if(selected===null)return null;
 const row=parseNativePrechargeIdentityAdmission(selected,Date.now());
 if(typeof location==='undefined'||location.protocol!=='chrome-extension:'||location.hostname!==row.extensionId
  ||typeof chrome==='undefined'||chrome.runtime?.id!==row.extensionId||typeof window==='undefined'||window.top!==window)
  throw Error('Precharge identity admission refused.');
 return row;
}
