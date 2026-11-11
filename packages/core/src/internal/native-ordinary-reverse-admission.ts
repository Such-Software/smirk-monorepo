/** Reviewed reverse source data. Only a genuine native handoff can establish a financial owner. */
export type OrdinaryReverseSurface='browser'|'desktop';
export type OrdinaryReversePurpose='ordinary-reverse-maker'|'historical-reverse-maker'|'ordinary-reverse-requester'|'historical-reverse-requester';
export interface OrdinaryReverseSource {
 readonly nativeInputsDigest32:string;readonly productWasmDigest32:string;readonly productGlueDigest32:string;readonly walletWasmDigest32:string;
 readonly algorithmId:'BasicSwap/LTC-WOW/reverse-settlement/v1';
}
interface ReverseCommon {readonly schema:1;readonly purpose:OrdinaryReversePurpose;readonly reviewSha256:string;readonly source:OrdinaryReverseSource}
export type OrdinaryReverseSupport=ReverseCommon & (
 Readonly<{surface:'browser';extensionId:string}>|
 Readonly<{surface:'desktop';appIdentifier:string;appVersion:string;windowLabel:'main';bundleTypes:readonly ('app'|'appimage'|'deb'|'rpm'|'msi'|'nsis')[]}>
);
export type OrdinaryReverseAdmission=OrdinaryReverseSupport & {readonly limits:Readonly<{
 ltcPrincipalAtoms:string;wowPrincipalAtoms:string;ltcFundingFeeAtoms:string;wowDepositFeeAtoms:string;wowSweepFeeAtoms:string;
}>};
// Initial authoring and retained history are reviewed separately for each platform and fixed participant.
export const reviewedOrdinaryBrowserReverseMakerAdmission:OrdinaryReverseAdmission|null = {
  "extensionId": "gcloijobmhcjmacnogighdjaphmimhbl",
  "limits": {
    "ltcFundingFeeAtoms": "10000",
    "ltcPrincipalAtoms": "110000",
    "wowDepositFeeAtoms": "2000000000",
    "wowPrincipalAtoms": "11000000000",
    "wowSweepFeeAtoms": "2000000000"
  },
  "purpose": "ordinary-reverse-maker",
  "reviewSha256": "c4c545ff141ebdaf4945079c5fa18519ef0e766151023b5cece601a016357083",
  "schema": 1,
  "source": {
    "algorithmId": "BasicSwap/LTC-WOW/reverse-settlement/v1",
    "nativeInputsDigest32": "db33426dd5edd7fab8eb55d027b84c912a97927d442d978874c1eb99cb00998e",
    "productGlueDigest32": "1a29ca8b66ddd2fd7144d4ddde092f3257318e88ac215abfdbd33ac677ffe469",
    "productWasmDigest32": "76900c0178afdf3eeb76ca79c3142f1442ca5c2ed96f1018951657bd712353d5",
    "walletWasmDigest32": "6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0"
  },
  "surface": "browser"
};
export const reviewedHistoricalBrowserReverseMakerSupport:OrdinaryReverseSupport|null = {
  "extensionId": "gcloijobmhcjmacnogighdjaphmimhbl",
  "purpose": "historical-reverse-maker",
  "reviewSha256": "c4c545ff141ebdaf4945079c5fa18519ef0e766151023b5cece601a016357083",
  "schema": 1,
  "source": {
    "algorithmId": "BasicSwap/LTC-WOW/reverse-settlement/v1",
    "nativeInputsDigest32": "db33426dd5edd7fab8eb55d027b84c912a97927d442d978874c1eb99cb00998e",
    "productGlueDigest32": "1a29ca8b66ddd2fd7144d4ddde092f3257318e88ac215abfdbd33ac677ffe469",
    "productWasmDigest32": "76900c0178afdf3eeb76ca79c3142f1442ca5c2ed96f1018951657bd712353d5",
    "walletWasmDigest32": "6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0"
  },
  "surface": "browser"
};
export const reviewedOrdinaryDesktopReverseMakerAdmission:OrdinaryReverseAdmission|null=null;
export const reviewedHistoricalDesktopReverseMakerSupport:OrdinaryReverseSupport|null=null;
export const reviewedOrdinaryBrowserReverseRequesterAdmission:OrdinaryReverseAdmission|null = {
  "extensionId": "gcloijobmhcjmacnogighdjaphmimhbl",
  "limits": {
    "ltcFundingFeeAtoms": "10000",
    "ltcPrincipalAtoms": "110000",
    "wowDepositFeeAtoms": "2000000000",
    "wowPrincipalAtoms": "11000000000",
    "wowSweepFeeAtoms": "2000000000"
  },
  "purpose": "ordinary-reverse-requester",
  "reviewSha256": "c4c545ff141ebdaf4945079c5fa18519ef0e766151023b5cece601a016357083",
  "schema": 1,
  "source": {
    "algorithmId": "BasicSwap/LTC-WOW/reverse-settlement/v1",
    "nativeInputsDigest32": "db33426dd5edd7fab8eb55d027b84c912a97927d442d978874c1eb99cb00998e",
    "productGlueDigest32": "1a29ca8b66ddd2fd7144d4ddde092f3257318e88ac215abfdbd33ac677ffe469",
    "productWasmDigest32": "76900c0178afdf3eeb76ca79c3142f1442ca5c2ed96f1018951657bd712353d5",
    "walletWasmDigest32": "6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0"
  },
  "surface": "browser"
};
export const reviewedHistoricalBrowserReverseRequesterSupport:OrdinaryReverseSupport|null = {
  "extensionId": "gcloijobmhcjmacnogighdjaphmimhbl",
  "purpose": "historical-reverse-requester",
  "reviewSha256": "c4c545ff141ebdaf4945079c5fa18519ef0e766151023b5cece601a016357083",
  "schema": 1,
  "source": {
    "algorithmId": "BasicSwap/LTC-WOW/reverse-settlement/v1",
    "nativeInputsDigest32": "db33426dd5edd7fab8eb55d027b84c912a97927d442d978874c1eb99cb00998e",
    "productGlueDigest32": "1a29ca8b66ddd2fd7144d4ddde092f3257318e88ac215abfdbd33ac677ffe469",
    "productWasmDigest32": "76900c0178afdf3eeb76ca79c3142f1442ca5c2ed96f1018951657bd712353d5",
    "walletWasmDigest32": "6206ebf139e19d5db7f74066373521cfe721478cce9e94fdf8180ff35711f8d0"
  },
  "surface": "browser"
};
export const reviewedOrdinaryDesktopReverseRequesterAdmission:OrdinaryReverseAdmission|null=null;
export const reviewedHistoricalDesktopReverseRequesterSupport:OrdinaryReverseSupport|null=null;
export class OrdinaryReverseAdmissionRefusal extends Error {
 constructor(readonly cause:'schema'|'surface'|'terms'|'limits'){super(`Ordinary reverse admission refused: ${cause}.`);}
}
const fail=(cause:OrdinaryReverseAdmissionRefusal['cause']):never=>{throw new OrdinaryReverseAdmissionRefusal(cause);};
function record(value:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return fail('schema');
 const fields=Object.getOwnPropertyDescriptors(value);
 if(Reflect.ownKeys(fields).length!==keys.length||keys.some(k=>!fields[k]||!Object.hasOwn(fields[k]!,'value')))return fail('schema');
 return Object.fromEntries(keys.map(k=>[k,fields[k]!.value]));
}
function digest(value:unknown):string{if(typeof value!=='string'||!/^[0-9a-f]{64}$/.test(value)||!/[1-9a-f]/.test(value))return fail('schema');return value;}
function atoms(value:unknown):string{if(typeof value!=='string'||!/^[1-9][0-9]{0,19}$/.test(value)||BigInt(value)>0xffffffffffffffffn)return fail('schema');return value;}
function bundles(value:unknown):readonly ('app'|'appimage'|'deb'|'rpm'|'msi'|'nsis')[]{
 if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype)return fail('schema');
 const fields=Object.getOwnPropertyDescriptors(value) as unknown as Record<string,PropertyDescriptor>,length=fields.length?.value;
 if(!Number.isSafeInteger(length)||length<1||length>6||Reflect.ownKeys(fields).length!==length+1)return fail('schema');
 const result:('app'|'appimage'|'deb'|'rpm'|'msi'|'nsis')[]=[];
 for(let n=0;n<length;n++){const field=fields[String(n)];if(!field||!Object.hasOwn(field,'value')||typeof field.value!=='string'||!['app','appimage','deb','rpm','msi','nsis'].includes(field.value)||result.includes(field.value as (typeof result)[number]))return fail('schema');result.push(field.value as (typeof result)[number]);}
 return Object.freeze(result);
}
export function parseOrdinaryReverseSupport(input:unknown,purpose:OrdinaryReversePurpose):Readonly<OrdinaryReverseSupport|OrdinaryReverseAdmission>{
 if(!['ordinary-reverse-maker','historical-reverse-maker','ordinary-reverse-requester','historical-reverse-requester'].includes(purpose))return fail('schema');
 const initial=purpose.startsWith('ordinary-'),surface=input&&typeof input==='object'?Object.getOwnPropertyDescriptor(input,'surface')?.value:undefined;
 const platform=surface==='browser'?['extensionId']:surface==='desktop'?['appIdentifier','appVersion','windowLabel','bundleTypes']:fail('schema');
 const row=record(input,['schema','purpose','reviewSha256','surface',...platform,'source',...(initial?['limits']:[])]);
 if(row.schema!==1||row.purpose!==purpose)return fail('schema');
 let target:Pick<Extract<OrdinaryReverseSupport,{surface:'browser'}>,'surface'|'extensionId'>|Pick<Extract<OrdinaryReverseSupport,{surface:'desktop'}>,'surface'|'appIdentifier'|'appVersion'|'windowLabel'|'bundleTypes'>;
 if(surface==='browser'){if(typeof row.extensionId!=='string'||!/^[a-p]{32}$/.test(row.extensionId))return fail('schema');target={surface,extensionId:row.extensionId};}
 else{if(row.appIdentifier!=='cash.smirk.wallet'||typeof row.appVersion!=='string'||!/^0\.[0-9]+\.[0-9]+$/.test(row.appVersion)||row.windowLabel!=='main')return fail('schema');target={surface:'desktop',appIdentifier:row.appIdentifier,appVersion:row.appVersion,windowLabel:'main',bundleTypes:bundles(row.bundleTypes)};}
 const raw=record(row.source,['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId']);
 if(raw.algorithmId!=='BasicSwap/LTC-WOW/reverse-settlement/v1')return fail('schema');
 const source:OrdinaryReverseSource=Object.freeze({nativeInputsDigest32:digest(raw.nativeInputsDigest32),productWasmDigest32:digest(raw.productWasmDigest32),productGlueDigest32:digest(raw.productGlueDigest32),walletWasmDigest32:digest(raw.walletWasmDigest32),algorithmId:raw.algorithmId});
 const value:OrdinaryReverseSupport={schema:1,purpose,reviewSha256:digest(row.reviewSha256),...target,source};
 if(!initial)return Object.freeze(value);
 const limits=record(row.limits,['ltcPrincipalAtoms','wowPrincipalAtoms','ltcFundingFeeAtoms','wowDepositFeeAtoms','wowSweepFeeAtoms']);
 return Object.freeze({...value,limits:Object.freeze({ltcPrincipalAtoms:atoms(limits.ltcPrincipalAtoms),wowPrincipalAtoms:atoms(limits.wowPrincipalAtoms),ltcFundingFeeAtoms:atoms(limits.ltcFundingFeeAtoms),wowDepositFeeAtoms:atoms(limits.wowDepositFeeAtoms),wowSweepFeeAtoms:atoms(limits.wowSweepFeeAtoms)})});
}
function selected(surface:OrdinaryReverseSurface,row:OrdinaryReverseSupport|null,purpose:OrdinaryReversePurpose):Readonly<OrdinaryReverseSupport|OrdinaryReverseAdmission>|null{
 if(surface!=='browser'&&surface!=='desktop')return fail('surface');if(row===null)return null;const value=parseOrdinaryReverseSupport(row,purpose);if(value.surface!==surface)return fail('surface');return value;
}
export function currentOrdinaryReverseMakerAdmission(surface:OrdinaryReverseSurface):Readonly<OrdinaryReverseAdmission>|null{return selected(surface,surface==='browser'?reviewedOrdinaryBrowserReverseMakerAdmission:reviewedOrdinaryDesktopReverseMakerAdmission,'ordinary-reverse-maker') as Readonly<OrdinaryReverseAdmission>|null;}
export function currentHistoricalReverseMakerSupport(surface:OrdinaryReverseSurface):Readonly<OrdinaryReverseSupport>|null{return selected(surface,surface==='browser'?reviewedHistoricalBrowserReverseMakerSupport:reviewedHistoricalDesktopReverseMakerSupport,'historical-reverse-maker');}
export function currentOrdinaryReverseRequesterAdmission(surface:OrdinaryReverseSurface):Readonly<OrdinaryReverseAdmission>|null{return selected(surface,surface==='browser'?reviewedOrdinaryBrowserReverseRequesterAdmission:reviewedOrdinaryDesktopReverseRequesterAdmission,'ordinary-reverse-requester') as Readonly<OrdinaryReverseAdmission>|null;}
export function currentHistoricalReverseRequesterSupport(surface:OrdinaryReverseSurface):Readonly<OrdinaryReverseSupport>|null{return selected(surface,surface==='browser'?reviewedHistoricalBrowserReverseRequesterSupport:reviewedHistoricalDesktopReverseRequesterSupport,'historical-reverse-requester');}
function terms(policy:OrdinaryReverseAdmission,value:Readonly<Record<string,unknown>>):void{
 if(value.protocol_version!=='8'||value.coin_from!=='9'||value.coin_to!=='3'||value.swap_type!=='5')return fail('terms');
 if(BigInt(atoms(value.amount_to))>BigInt(policy.limits.ltcPrincipalAtoms)||BigInt(atoms(value.amount_from))>BigInt(policy.limits.wowPrincipalAtoms))return fail('limits');
 atoms(value.fee_from);atoms(value.fee_to);
}
export function assertOrdinaryReverseMakerTerms(policy:OrdinaryReverseAdmission,value:Readonly<Record<string,unknown>>,maxWowDepositFee:string):void{
 if(policy.purpose!=='ordinary-reverse-maker')return fail('terms');terms(policy,value);if(BigInt(atoms(maxWowDepositFee))>BigInt(policy.limits.wowDepositFeeAtoms))return fail('limits');
}
export function assertOrdinaryReverseRequesterTerms(policy:OrdinaryReverseAdmission,value:Readonly<Record<string,unknown>>,maxLtcFundingFee:string):void{
 if(policy.purpose!=='ordinary-reverse-requester')return fail('terms');terms(policy,value);if(BigInt(atoms(maxLtcFundingFee))>BigInt(policy.limits.ltcFundingFeeAtoms))return fail('limits');
}
