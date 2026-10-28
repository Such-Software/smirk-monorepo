/** A desktop case requires reviewed source and a fresh allocation. */
import { FirstNativeLeaderRefusal, firstNativeLeaderClientSourceIdentity, validateFirstOriginalLeaderTerms, type FirstNativeLeaderAdmission } from './native-first-leader-admission';
export interface FirstDesktopLeaderAdmission extends Omit<FirstNativeLeaderAdmission,'extensionId'|'surface'> {
  readonly surface: 'native-desktop-macos';
  readonly platform: 'macos';
  readonly appIdentifier: 'cash.smirk.wallet.native-first-leader';
  readonly profile: 'native-first-leader';
  readonly encryptedHeaderDigest32: string;
}
export const firstDesktopLeaderAdmission: Readonly<Omit<FirstDesktopLeaderAdmission,'clientSourceCommit40'>> | null = null;
const fields = ['schema','purpose','campaign32','case32','allocationDigest32','walletFingerprint','surface','platform','appIdentifier','profile','encryptedHeaderDigest32','ltcAllocationAtoms','wowAllocationAtoms','proposal','relayUrls','discoveryRecipient33','backend','source','fees'] as const;
function record(input:unknown,names:readonly string[]):Record<string,unknown> {
  if(!input||typeof input!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(input)))throw new FirstNativeLeaderRefusal('schema');
  const descriptors=Object.getOwnPropertyDescriptors(input);
  if(Reflect.ownKeys(input).length!==names.length||names.some(name=>!descriptors[name]||!Object.hasOwn(descriptors[name]!,'value')))throw new FirstNativeLeaderRefusal('schema');
  return Object.fromEntries(names.map(name=>[name,descriptors[name]!.value]));
}
export function validateFirstDesktopLeaderAdmission(input:unknown):Readonly<FirstDesktopLeaderAdmission> {
  const p=record(input,[...fields,'clientSourceCommit40']);
  if(p.schema!==1||p.purpose!=='first-native-ltc-leader'||p.surface!=='native-desktop-macos'||p.platform!=='macos'
    ||p.appIdentifier!=='cash.smirk.wallet.native-first-leader'||p.profile!=='native-first-leader'
    ||typeof p.encryptedHeaderDigest32!=='string'||!/^[0-9a-f]{64}$/.test(p.encryptedHeaderDigest32)||!/[1-9a-f]/.test(p.encryptedHeaderDigest32))throw new FirstNativeLeaderRefusal('schema');
  return Object.freeze({...validateFirstOriginalLeaderTerms(p),surface:'native-desktop-macos',platform:'macos',appIdentifier:'cash.smirk.wallet.native-first-leader',profile:'native-first-leader',encryptedHeaderDigest32:p.encryptedHeaderDigest32});
}
const validated=new WeakMap<object,Readonly<FirstDesktopLeaderAdmission>>();
export function currentFirstDesktopLeaderAdmission():Readonly<FirstDesktopLeaderAdmission> {
  const input=firstDesktopLeaderAdmission;if(input===null)throw new FirstNativeLeaderRefusal('closed');
  const source=firstNativeLeaderClientSourceIdentity();if(source===null)throw new FirstNativeLeaderRefusal('source');
  let policy=validated.get(input);
  if(!policy){policy=validateFirstDesktopLeaderAdmission({...record(input,fields),clientSourceCommit40:source});validated.set(input,policy);}
  if(policy.clientSourceCommit40!==source)throw new FirstNativeLeaderRefusal('source');return policy;
}
/** Bad source identity cannot restore unmanaged spending for a configured wallet. */
export function firstDesktopLeaderRequiresLedger(fingerprint:string):boolean {
  const input=firstDesktopLeaderAdmission;if(input===null)return false;
  const configured=record(input,fields).walletFingerprint;
  if(typeof configured!=='string'||!/^[0-9a-f]{64}$/.test(configured)||!/[1-9a-f]/.test(configured))throw new FirstNativeLeaderRefusal('schema');
  return configured===fingerprint;
}
