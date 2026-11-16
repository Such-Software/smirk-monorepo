/// <reference path="./protocol-owner-wasm.d.ts" />
/// <reference path="./native-swap-product-config.d.ts" />
import { configuration, loadProduct } from '@smirk/internal/native-swap-product-config';
import { assertNativeProductExports, nativeProductModuleNames, FOLLOWER_PRODUCT_SELECTOR, FOLLOWER_RECOVERY_PRODUCT_SELECTOR, REVERSE_PRODUCT_SELECTOR } from './native-swap-product-policy';

// Live bindings become available only after the verified product initializes.
export let PlatformOwnedJournal: typeof import('@smirk/internal/protocol-owner-wasm').PlatformOwnedJournal;
export let PlatformHistoricalPrepared: typeof import('@smirk/internal/protocol-owner-wasm').PlatformHistoricalPrepared;
export let PlatformLeaderSettlement: typeof import('@smirk/internal/protocol-owner-wasm').PlatformLeaderSettlement;
export let PlatformSettledSources: typeof import('@smirk/internal/protocol-owner-wasm').PlatformSettledSources;
export let PlatformOwnedFollower: typeof import('@smirk/internal/protocol-owner-wasm').PlatformOwnedFollower | undefined;
export let PlatformFollowerRecovery: typeof import('@smirk/internal/protocol-owner-wasm').PlatformFollowerRecovery | undefined;
export let PlatformReverseMaker: typeof import('@smirk/internal/protocol-owner-wasm').PlatformReverseMaker | undefined;
export let PlatformReverseRequester: typeof import('@smirk/internal/protocol-owner-wasm').PlatformReverseRequester | undefined;
export let PlatformReverseLeader: typeof import('@smirk/internal/protocol-owner-wasm').PlatformReverseLeader | undefined;
let pending: Promise<void> | undefined;
let originClass: typeof import('@smirk/internal/protocol-owner-wasm').PlatformFollowerFundingOrigin | undefined;
let originConsume: ((actor:import('@smirk/internal/protocol-owner-wasm').PlatformOwnedFollower,parent:unknown)=>string) | undefined;
let originFree: (()=>void) | undefined;
let issuedClass:typeof import('@smirk/internal/protocol-owner-wasm').PlatformFollowerRecoveryIssued|undefined;
const ownerMethods=['recoveryPreparation','recoveryLtcRequest','recoveryWatchRequest','issueRecovery'] as const;
const issuedMethods=['locator','create','free','__destroy_into_raw'] as const;
const recoveryMethods=['close','free','__destroy_into_raw','metadata','authenticateArchive','archive','fundingLtcRequest','recheckFunding','fundingCurrent','fundingMetadata','reserveOnce','signedDepositOnce','previewAction','ltcRequest','observeClaimCredit','observeDeposit','prepareClaim','prepareRefund','prepareSwipe','prepareSweep','signSweep','dispatchPreparedRecovery'] as const;
function assertSealedInstance(value:unknown,cls:Function|undefined,methods:readonly string[]):void{
  if(!cls||!Object.isFrozen(cls)||!Object.isFrozen(cls.prototype)||!value||typeof value!=='object'||Object.getPrototypeOf(value)!==cls.prototype
    ||methods.some(name=>Object.hasOwn(value,name)||typeof Object.getOwnPropertyDescriptor(cls.prototype,name)?.value!=='function'))throw new Error('Native follower class identity refused.');
}
export function assertNativeFollowerOriginal(value:unknown):void{assertSealedInstance(value,PlatformOwnedFollower,ownerMethods);}
export function assertNativeFollowerIssued(value:unknown):void{assertSealedInstance(value,issuedClass,issuedMethods);}
export function assertNativeFollowerRecovery(value:unknown):void{assertSealedInstance(value,PlatformFollowerRecovery,recoveryMethods);}

/** A fixed native method, captured before the product constructors escape initialization. */
export function consumeFollowerFundingOrigin(origin:unknown,actor:unknown,parent:unknown):string {
  assertSealedInstance(origin,originClass,['consumeWithActor','free','__destroy_into_raw']);assertNativeFollowerOriginal(actor);
  if(!originConsume)throw new Error('Native follower origin refused.');return Reflect.apply(originConsume,origin,[actor,parent]);
}
export function retireFollowerFundingOrigin(origin:unknown):void {
  assertSealedInstance(origin,originClass,['consumeWithActor','free','__destroy_into_raw']);
  if(!originFree)throw new Error('Native follower origin refused.');Reflect.apply(originFree,origin,[]);
}
const reverseMakerMethods=['observe','transportBinding','prepareOfferOnce','inspectConnect','answerConnectOnce','inspectIntent','acceptIntentOnce','close','free','__destroy_into_raw'] as const;
const reverseRequesterMethods=['observe','transportBinding','prepareConnectOnce','inspectAck','acceptAckOnce','prepareIntentOnce','inspectReverseAcceptFrame','acceptReverseOnce','close','free','__destroy_into_raw'] as const;
const reverseLeaderMethods=['preview','completeInitialLeader','materializeLeader','inspectLeaderRecovery','prepareLeaderRecovery','previewFundedLeader','prepareFundedLeader','recoveryCatalogSupported','close','free','__destroy_into_raw'] as const;
const reverseOriginMethods=['consumeWithActor','free','__destroy_into_raw'] as const;
interface CapturedReverseOrigin {readonly cls:Function;readonly consume:Function;readonly free:Function}
let reverseFollowerOrigin:CapturedReverseOrigin|undefined,reverseLeaderOrigin:CapturedReverseOrigin|undefined;
function captureReverseOrigin(cls:Function|undefined):CapturedReverseOrigin{
  if(!cls||!Object.isFrozen(cls)||!Object.isFrozen(cls.prototype))throw new Error('Native reverse origin class unavailable.');
  const consume=Object.getOwnPropertyDescriptor(cls.prototype,'consumeWithActor')?.value,free=Object.getOwnPropertyDescriptor(cls.prototype,'free')?.value;
  if(typeof consume!=='function'||typeof free!=='function')throw new Error('Native reverse origin methods unavailable.');
  return Object.freeze({cls,consume,free});
}
export function assertNativeReverseMaker(actor:unknown):void{assertSealedInstance(actor,PlatformReverseMaker,reverseMakerMethods);}
export function assertNativeReverseRequester(actor:unknown):void{assertSealedInstance(actor,PlatformReverseRequester,reverseRequesterMethods);}
export function assertNativeReverseLeader(actor:unknown):void{assertSealedInstance(actor,PlatformReverseLeader,reverseLeaderMethods);}
function consumeReverseOrigin(captured:CapturedReverseOrigin|undefined,origin:unknown,actor:unknown,parent:unknown):string{
  if(!captured)throw new Error('Native reverse origin unavailable.');assertSealedInstance(origin,captured.cls,reverseOriginMethods);
  return Reflect.apply(captured.consume,origin,[actor,parent]);
}
function retireReverseOrigin(captured:CapturedReverseOrigin|undefined,origin:unknown):void{
  if(!captured)throw new Error('Native reverse origin unavailable.');assertSealedInstance(origin,captured.cls,reverseOriginMethods);Reflect.apply(captured.free,origin,[]);
}
export function consumeReverseFollowerFundingOrigin(origin:unknown,actor:unknown,parent:unknown):string{assertNativeFollowerOriginal(actor);return consumeReverseOrigin(reverseFollowerOrigin,origin,actor,parent);}
export function retireReverseFollowerFundingOrigin(origin:unknown):void{retireReverseOrigin(reverseFollowerOrigin,origin);}
export function consumeReverseLeaderFundingOrigin(origin:unknown,actor:unknown,parent:unknown):string{assertNativeReverseLeader(actor);return consumeReverseOrigin(reverseLeaderOrigin,origin,actor,parent);}
export function retireReverseLeaderFundingOrigin(origin:unknown):void{retireReverseOrigin(reverseLeaderOrigin,origin);}
const sha = async (value: Uint8Array): Promise<string> => Array.from(new Uint8Array(
  await crypto.subtle.digest('SHA-256', new Uint8Array(value).buffer)), byte => byte.toString(16).padStart(2, '0')).join('');

async function initializeProduct(): Promise<void> {
  if (!configuration.enabled) throw new Error('Native swap product is disabled in this build.');
  const url = new URL(configuration.wasmUrl, import.meta.url);
  const current = new URL(globalThis.location.href);
  if (url.protocol !== current.protocol || url.host !== current.host || url.username || url.password || url.search || url.hash)
    throw new Error('Native swap artifact must use this application origin.');
  const expected = configuration.metadata;
  const abort = new AbortController(), started = performance.now();
  let retired = false;
  const check = () => { if (retired || performance.now() - started >= 10_000) throw new Error('Native swap artifact initialization expired.'); };
  let rejectDeadline!: (error: Error) => void;
  const deadline = new Promise<never>((_resolve, reject) => { rejectDeadline = reject; });
  const timer = setTimeout(() => { retired = true; abort.abort(); rejectDeadline(new Error('Native swap artifact initialization expired.')); }, 10_000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const work = (async () => {
    const response = await fetch(url, { signal: abort.signal, redirect: 'error', credentials: 'omit', cache: 'no-store' });
    check();
    if (!response.ok || response.url !== url.href || !response.body)
      throw new Error('Native swap artifact is unavailable.');
    const length = response.headers.get('Content-Length');
    if (length !== null && (!/^[1-9][0-9]*$/.test(length) || Number(length) !== expected.wasmBytes))
      throw new Error('Native swap artifact length differs.');
    reader = response.body.getReader();
    const bytes = new Uint8Array(expected.wasmBytes); let size = 0;
    while (true) {
      const chunk = await reader.read(); check();
      if (chunk.done) break;
      if (chunk.value.byteLength > bytes.byteLength - size) throw new Error('Native swap artifact exceeds its admitted size.');
      bytes.set(chunk.value, size); size += chunk.value.byteLength;
    }
    if (size !== expected.wasmBytes || await sha(bytes) !== expected.wasmSha256)
      throw new Error('Native swap artifact digest differs.');
    check(); const module = await WebAssembly.compile(bytes); check();
    assertNativeProductExports(WebAssembly.Module.exports(module),expected.selector);
    // Dynamic import cannot be cancelled; a late result must never initialize WASM or expose constructors.
    const product = await loadProduct(); check();
    const allowed = new Set(nativeProductModuleNames(expected.selector));
    if (Object.keys(product).some(name => !allowed.has(name)) || typeof product.default !== 'function'
        || typeof product.PlatformOwnedJournal !== 'function' || typeof product.PlatformHistoricalPrepared !== 'function'
        || typeof product.PlatformLeaderSettlement !== 'function' || typeof product.PlatformSettledSources !== 'function'
        || (expected.selector===FOLLOWER_PRODUCT_SELECTOR||expected.selector===FOLLOWER_RECOVERY_PRODUCT_SELECTOR||expected.selector===REVERSE_PRODUCT_SELECTOR) && typeof product.PlatformOwnedFollower!=='function'
        || (expected.selector===FOLLOWER_RECOVERY_PRODUCT_SELECTOR||expected.selector===REVERSE_PRODUCT_SELECTOR) && (typeof product.PlatformFollowerFundingOrigin!=='function'||typeof product.PlatformFollowerRecoveryIssued!=='function'||typeof product.PlatformFollowerRecovery!=='function')) throw new Error('Native swap bindings differ from the admitted ABI.');
    await product.default({ module_or_path: module }); check();
    for(const cls of [product.PlatformLeaderSettlement,product.PlatformSettledSources])
      if(!Object.isFrozen(cls)||!Object.isFrozen(cls.prototype))throw new Error('Native settlement class is unavailable.');
    if(expected.selector===FOLLOWER_RECOVERY_PRODUCT_SELECTOR||expected.selector===REVERSE_PRODUCT_SELECTOR){
      const cls=product.PlatformFollowerFundingOrigin;if(!cls||!Object.isFrozen(cls)||!Object.isFrozen(cls.prototype)||!product.PlatformFollowerRecoveryIssued||!Object.isFrozen(product.PlatformFollowerRecoveryIssued)||!Object.isFrozen(product.PlatformFollowerRecoveryIssued.prototype)||!product.PlatformFollowerRecovery||!Object.isFrozen(product.PlatformFollowerRecovery)||!Object.isFrozen(product.PlatformFollowerRecovery.prototype)||!product.PlatformOwnedFollower||!Object.isFrozen(product.PlatformOwnedFollower)||!Object.isFrozen(product.PlatformOwnedFollower.prototype))throw new Error('Native follower origin class is unavailable.');
      const consume=Object.getOwnPropertyDescriptor(cls.prototype,'consumeWithActor')?.value,free=Object.getOwnPropertyDescriptor(cls.prototype,'free')?.value;
      if(typeof consume!=='function'||typeof free!=='function')throw new Error('Native follower origin methods are unavailable.');
      originClass=cls;originConsume=consume;originFree=free;issuedClass=product.PlatformFollowerRecoveryIssued;
    }
    if(expected.selector===REVERSE_PRODUCT_SELECTOR){
      for(const [cls,methods] of [[product.PlatformReverseMaker,reverseMakerMethods],[product.PlatformReverseRequester,reverseRequesterMethods],[product.PlatformReverseLeader,reverseLeaderMethods]] as const){
        if(!cls||!Object.isFrozen(cls)||!Object.isFrozen(cls.prototype)||methods.some(name=>typeof Object.getOwnPropertyDescriptor(cls.prototype,name)?.value!=='function'))throw new Error('Native reverse owner class unavailable.');
      }
      reverseFollowerOrigin=captureReverseOrigin(product.PlatformReverseFollowerFundingOrigin);
      reverseLeaderOrigin=captureReverseOrigin(product.PlatformReverseLeaderFundingOrigin);
      PlatformReverseMaker=product.PlatformReverseMaker;PlatformReverseRequester=product.PlatformReverseRequester;PlatformReverseLeader=product.PlatformReverseLeader;
    }
    PlatformOwnedJournal = product.PlatformOwnedJournal;
    PlatformHistoricalPrepared = product.PlatformHistoricalPrepared;
    PlatformLeaderSettlement = product.PlatformLeaderSettlement;
    PlatformSettledSources = product.PlatformSettledSources;
    PlatformOwnedFollower = product.PlatformOwnedFollower;
    PlatformFollowerRecovery = product.PlatformFollowerRecovery;
  })();
  try { await Promise.race([work, deadline]); } finally {
    retired = true; clearTimeout(timer); abort.abort();
    try { await reader?.cancel(); } finally { reader?.releaseLock(); }
  }
}
/** No caller-selected URL, module, host, key or fallback artifact is accepted. */
export default function initialize(): Promise<void> {
  if (arguments.length !== 0) return Promise.reject(new Error('Native swap initializer accepts no arguments.'));
  pending ??= initializeProduct();
  return pending;
}
