import { canonicalJson } from '../state/session-state';
import { currentOrdinaryFollowerAdmission, currentHistoricalFollowerSupport, type OrdinaryFollowerAdmission } from './native-ordinary-follower-admission';

/** Reviewed campaign data never creates wallet, installer, or transaction authority.
 * The source tuple names separately produced native and wallet artifacts, not the app bundle
 * containing this selector. The executing app commit and its protected CI are reviewed separately.
 * A missing WOW ledger permanently enrolls this wallet; ordinary WOW sending remains closed.
 */
export interface ForwardFollowerCampaign {
  readonly schema: 1;
  readonly purpose: 'forward-follower-campaign';
  readonly reviewSha256: string;
  readonly walletFingerprint: string;
  readonly extensionId: string;
  readonly reviewedAtMs: number;
  readonly expiresAtMs: number;
  readonly backend: Readonly<{url:string; dialect:'flat'|'namespaced'}>;
  readonly relayUrls: readonly string[];
  readonly source: OrdinaryFollowerAdmission['source'];
  readonly limits: OrdinaryFollowerAdmission['limits'];
}
export const reviewedForwardFollowerCampaign: Readonly<ForwardFollowerCampaign> | null = null;

const fail = (): never => { throw new Error('Forward follower campaign source refused.'); };
function data(value:unknown,keys:readonly string[]):Record<string,unknown> {
  if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return fail();
  const fields=Object.getOwnPropertyDescriptors(value);
  if(Reflect.ownKeys(fields).length!==keys.length||keys.some(k=>!fields[k]||!Object.hasOwn(fields[k]!, 'value')))return fail();
  return Object.fromEntries(keys.map(k=>[k,fields[k]!.value]));
}
function digest(value:unknown):string {
  if(typeof value!=='string'||!/^[0-9a-f]{64}$/.test(value)||!/[1-9a-f]/.test(value))return fail();return value;
}
function endpoint(value:unknown,relay:boolean):string {
  if(typeof value!=='string'||value.length>2048)return fail();let url:URL;try{url=new URL(value);}catch{return fail();}
  if(url.href!==value||url.username||url.password||url.search||url.hash||
    !(relay?['wss:','ws:']:['https:','http:']).includes(url.protocol)||
    (['http:','ws:'].includes(url.protocol)&&!['localhost','127.0.0.1','[::1]'].includes(url.hostname)))return fail();
  return value;
}
export function parseForwardFollowerCampaign(value:unknown):Readonly<ForwardFollowerCampaign> {
  const row=data(value,['schema','purpose','reviewSha256','walletFingerprint','extensionId','reviewedAtMs','expiresAtMs','backend','relayUrls','source','limits']);
  if(row.schema!==1||row.purpose!=='forward-follower-campaign'||typeof row.extensionId!=='string'||!/^[a-p]{32}$/.test(row.extensionId)
    ||!Number.isSafeInteger(row.reviewedAtMs)||Number(row.reviewedAtMs)<0||!Number.isSafeInteger(row.expiresAtMs)
    ||Number(row.expiresAtMs)<=Number(row.reviewedAtMs)||Number(row.expiresAtMs)-Number(row.reviewedAtMs)>86400000)return fail();
  const backend=data(row.backend,['url','dialect']);if(backend.dialect!=='flat'&&backend.dialect!=='namespaced')return fail();
  if(!Array.isArray(row.relayUrls)||Object.getPrototypeOf(row.relayUrls)!==Array.prototype)return fail();
  const descriptors=Object.getOwnPropertyDescriptors(row.relayUrls) as unknown as Record<string,PropertyDescriptor>,n=descriptors.length?.value;
  if(!Number.isSafeInteger(n)||n<1||n>3||Reflect.ownKeys(descriptors).length!==n+1)return fail();
  const relays:string[]=[];for(let i=0;i<n;i++){const d=descriptors[String(i)];if(!d||!Object.hasOwn(d,'value'))return fail();const relay=endpoint(d.value,true);if(relays.includes(relay))return fail();relays.push(relay);}
  const initial=currentOrdinaryFollowerAdmission('browser'),historical=currentHistoricalFollowerSupport('browser');
  const source=data(row.source,['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId']);
  const limits=data(row.limits,['ltcPrincipalAtoms','wowPrincipalAtoms','wowDepositFeeAtoms']);
  if(!initial||!historical||initial.surface!=='browser'||historical.surface!=='browser'||initial.extensionId!==row.extensionId
    ||historical.extensionId!==row.extensionId||canonicalJson(initial.source)!==canonicalJson(historical.source)
    ||canonicalJson(initial.source)!==canonicalJson(source)||canonicalJson(initial.limits)!==canonicalJson(limits))return fail();
  return Object.freeze({schema:1,purpose:'forward-follower-campaign',reviewSha256:digest(row.reviewSha256),walletFingerprint:digest(row.walletFingerprint),
    extensionId:row.extensionId,reviewedAtMs:Number(row.reviewedAtMs),expiresAtMs:Number(row.expiresAtMs),backend:Object.freeze({url:endpoint(backend.url,false),dialect:backend.dialect}),
    relayUrls:Object.freeze(relays),source:initial.source,limits:initial.limits});
}
let cachedInput:object|undefined,cached:Readonly<ForwardFollowerCampaign>|undefined;
export function currentForwardFollowerCampaign():Readonly<ForwardFollowerCampaign>|null {
  const selected=reviewedForwardFollowerCampaign;if(selected===null)return null;
  if(cachedInput!==selected){cached=parseForwardFollowerCampaign(selected);cachedInput=selected;}
  const now=Date.now();if(!cached||!Number.isSafeInteger(now)||now<cached.reviewedAtMs||now>=cached.expiresAtMs)return fail();return cached;
}
