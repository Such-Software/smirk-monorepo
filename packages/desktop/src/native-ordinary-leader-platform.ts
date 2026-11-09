/** Main-renderer runtime routing and persistent adapter custody, never signing attestation. */
import {getIdentifier,getVersion,getBundleType} from '@tauri-apps/api/app';
import {getCurrentWebviewWindow} from '@tauri-apps/api/webviewWindow';
import type {PlatformStorage} from '@smirk/core/internal/captured-storage';
import {assertNativeFirstLeaderStorage} from './chrome-shim';
export const ORDINARY_LEADER_BUILD_SURFACE='desktop' as const;
type Identity=Readonly<{surface:'desktop';appIdentifier:string;appVersion:string;windowLabel:'main';bundleType:'app'|'appimage'|'deb'|'rpm'|'msi'|'nsis'}>;
type Runtime={readonly identity:Identity;readonly internals:object;readonly invoke:unknown;readonly window:Window};
let runtime:Runtime|undefined,opening:Promise<void>|undefined,epoch=0;
function refuse(cause:'renderer'|'native-bridge'|'runtime-changed'|'native-identifier-read'|'native-version-read'|'native-bundle-read'|'app-identifier'|'app-version'|'bundle-type'|'storage-context'='storage-context'):never{throw new Error(`Native desktop runtime refused: ${cause}.`);}
function shell():object{
  if(typeof window==='undefined'||window.top!==window||getCurrentWebviewWindow().label!=='main')return refuse('renderer');
  let url:URL;try{url=new URL(window.location.href);}catch{return refuse('renderer');}
  if(!((url.protocol==='tauri:'&&url.hostname==='localhost')||(['http:','https:'].includes(url.protocol)&&url.hostname==='tauri.localhost'))||url.port||url.username||url.password)return refuse('renderer');
  const value=(window as Window&{__TAURI_INTERNALS__?:object}).__TAURI_INTERNALS__;
  if(!value||typeof value!=='object'||typeof Object.getOwnPropertyDescriptor(value,'invoke')?.value!=='function')return refuse('native-bridge');return value;
}
export function readOrdinaryLeaderPlatform():Identity|undefined{
  if(!runtime)return undefined;
  if(runtime.window!==window||shell()!==runtime.internals||Object.getOwnPropertyDescriptor(runtime.internals,'invoke')?.value!==runtime.invoke)return refuse('runtime-changed');
  return runtime.identity;
}
/** Public app metadata only. An unavailable or late native read cannot open a capability. */
export function initializeOrdinaryLeaderPlatform():Promise<void>{
  if(runtime){readOrdinaryLeaderPlatform();return Promise.resolve();}
  if(opening)return opening;
  const generation=++epoch,internals=shell(),invoke=Object.getOwnPropertyDescriptor(internals,'invoke')?.value,ownerWindow=window;
  const calls=Promise.allSettled([getIdentifier(),getVersion(),getBundleType()]);
  let timer:ReturnType<typeof setTimeout>|undefined;
  const timeout=new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>{if(epoch===generation)epoch++;reject(new Error('Native desktop metadata read timed out.'));},8000);});
  const work=Promise.race([calls,timeout]).then(results=>{
    if(generation!==epoch||window!==ownerWindow||shell()!==internals||Object.getOwnPropertyDescriptor(internals,'invoke')?.value!==invoke)return refuse('runtime-changed');
    const causes=['native-identifier-read','native-version-read','native-bundle-read'] as const;
    for(let index=0;index<results.length;index++)if(results[index]!.status!=='fulfilled')return refuse(causes[index]!);
    const [identifier,version,bundle]=results.map(row=>(row as PromiseFulfilledResult<string>).value);
    if(identifier!=='cash.smirk.wallet')return refuse('app-identifier');
    if(typeof version!=='string'||!/^0\.[0-9]+\.[0-9]+$/.test(version))return refuse('app-version');
    if(!['app','appimage','deb','rpm','msi','nsis'].includes(bundle!))return refuse('bundle-type');
    runtime={window:ownerWindow,internals,invoke,identity:Object.freeze({surface:'desktop',appIdentifier:identifier,appVersion:version,windowLabel:'main',bundleType:bundle as Identity['bundleType']})};
  });
  opening=work.finally(()=>{clearTimeout(timer);if(opening===completed)opening=undefined;});
  const completed=opening;return completed;
}
type Context={readonly storage:PlatformStorage;readonly signal:AbortSignal;readonly runtime:Runtime;readonly abort:()=>void;closed:boolean};
const contexts=new WeakMap<object,Context>();
export function captureOrdinaryLeaderStorage(storage:PlatformStorage,signal:AbortSignal):object{
  const identity=readOrdinaryLeaderPlatform();assertNativeFirstLeaderStorage(storage);
  if(!runtime||!identity||!(signal instanceof AbortSignal)||signal.aborted)return refuse();
  const reference=Object.freeze({}),state:Context={storage,signal,runtime,closed:false,abort:()=>closeOrdinaryLeaderStorage(reference)};
  contexts.set(reference,state);
  try{signal.addEventListener('abort',state.abort,{once:true});if(signal.aborted)state.abort();readOrdinaryLeaderStorage(reference,storage);return reference;}
  catch(error){closeOrdinaryLeaderStorage(reference);throw error;}
}
export function readOrdinaryLeaderStorage(reference:object,storage:PlatformStorage):Identity{
  const state=reference&&typeof reference==='object'?contexts.get(reference):undefined;
  if(!state||state.closed||state.signal.aborted||state.storage!==storage||state.runtime!==runtime)return refuse();
  assertNativeFirstLeaderStorage(storage);const identity=readOrdinaryLeaderPlatform();if(!identity||identity!==state.runtime.identity)return refuse();return identity;
}
export function closeOrdinaryLeaderStorage(reference:object):void{
  const state=contexts.get(reference);if(!state)return refuse();if(state.closed)return;
  state.closed=true;state.signal.removeEventListener('abort',state.abort);
}
