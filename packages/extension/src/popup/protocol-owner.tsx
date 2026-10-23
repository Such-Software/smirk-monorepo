/// <reference path="./protocol-owner-wasm.d.ts" />
/** Closed foreground owned-journal prerequisite. No app entrypoint imports this module. */
import { render } from 'preact';
import { sha256 } from '@noble/hashes/sha256';
import { hkdf } from '@noble/hashes/hkdf';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import { api, readBackendConfig, BACKEND_CONFIG_KEY, type UnlockedWallet } from '@smirk/core';
import { storage, walletKeystore } from './singletons';
import { backendScope } from './backend-generation';
import { authorizeOperation } from './operation-auth';
import { createProtocolBridgeHost, type ProtocolBridgeHost } from '../../../core/src/swaps/basicswap/protocol-bridge-host';

type Cause = 'arguments' | 'wallet' | 'backend' | 'clock' | 'foreground' | 'canceled' | 'password' | 'entropy' | 'capability' | 'artifact' | 'storage' | 'peer' | 'busy';
export class ProtocolOwnerRefusal extends Error {
  constructor(readonly cause: Cause, readonly storage?: Readonly<{kind:string;operation:bigint;notWritten:string|null;cause:string}>) { super(`Protocol journal refused: ${storage?.cause ?? cause}.`); }
}
const fail = (cause: Cause): never => { throw new ProtocolOwnerRefusal(cause); };
function refusal(error: unknown): ProtocolOwnerRefusal {
  if (error instanceof ProtocolOwnerRefusal) return error;
  try {
    const v=plain(error,['schema','kind','cause','operation','notWritten']);
    const kinds=['Refused','Conflict','LeaseLost','OutcomeUnknown','ConfirmedNotWritten'];
    const causes=new Set(['messaging frame expired','messaging frame bounds','messaging frame encoding','messaging frame expiry','messaging capability','messaging phase','messaging recipient','messaging handoff','messaging frame','messaging peer rejected','messaging busy','approval capability','scoped import','scoped import bounds','claim','claim schema','claim identity','claim encoding','host binding','operation','terminal cleanup',
      'owner revoked','owner live context refused','owner live context differs','owner import already consumed','owner entropy unavailable','owner create unavailable','owner observation differs','owner canceled or changed',
      'owner storage conflict','owner storage lease lost','owner storage not submitted','owner storage terminal abort','owner storage outcome unknown',
      'owner claim bounds refused','owner claim schema refused','owner claim identity refused','owner identity encoding refused','owner integer encoding refused','owner integer overflow',
      'owner proposal missing','owner deadline differs','owner descriptor missing','owner observation identity differs','owner operation refused','owner descriptor bounds refused','owner descriptor schema refused','owner descriptor scope refused','owner descriptor binding refused',
      'MSG3 retained leader route or Bid differs','bound leader messaging expired or differs','fixed MSG4 fixture expired','fixed MSG4 fixture time differs','fixed original Bid differs','follower assembly missing','follower parent already retained','follower parent missing','leader owner admission differs','leader reserved timestamp differs','ordinary follower Bid required','owned ACK associations differ','owned ACK expired','owned ACK missing','owned SMSG identity differs','owned checkpoint missing','owned discovery key invalid','owned discovery length','owned event canonical identity differs','owned event content invalid','owned event decoding failed','owned event expiration differs','owned event signature invalid','owned event signature refused','owned messaging route alias','owned offer TTL overflow','owned offer approval changed or already used','owned offer authoring poisoned','owned offer checkpoint already exists','owned offer checkpoint changed','owned offer creation context differs','owned offer entropy unavailable','owned offer exact readback differs','owned offer exceeds approval deadline','owned offer expired','owned offer key roles differ','owned offer lifetime overflow','owned offer live authority changed','owned offer missing','owned offer readback missing','owned offer record bounds differ','owned offer scalar draw exhausted','owned offer state required','owned offer stored key invalid','owned request does not match offer','owned request sender invalid','owned responder request differs','owned responder route alias','owned route key invalid','owned state scope or lifetime differs','owned taker key invalid','owned taker length','private MSG4 expired','private MSG4 time differs','responder checkpoint changed','responder checkpoint missing','responder owner poisoned','responder pin associations differ','verified follower missing','verified follower receipt differs','verified follower receipt missing','outbox encoding failed or checkpoint exceeds size limit','outbox length overflow','outbox entropy unavailable','outbox encryption failed','invalid outbox checkpoint length','outbox authentication failed','invalid outbox checkpoint',
      'owned state scope or lifetime differs','owned offer creation context differs','owned offer checkpoint already exists','owned offer checkpoint changed','owned offer readback missing','owned offer exact readback differs','owned offer live authority changed','owned offer expired','owned offer authoring poisoned','owned checkpoint missing']);
    if(v.schema!==1 || typeof v.kind!=='string' || !kinds.includes(v.kind) || typeof v.cause!=='string' || !causes.has(v.cause)
      || typeof v.operation!=='bigint' || v.operation<0n || v.operation>MAX_U64
      || (v.kind==='ConfirmedNotWritten' ? !['NotSubmitted','TerminalAbort'].includes(v.notWritten as string) : v.notWritten!==null)) return new ProtocolOwnerRefusal('storage');
    return new ProtocolOwnerRefusal('storage',Object.freeze({kind:v.kind,cause:v.cause,operation:v.operation,notWritten:v.notWritten as string|null}));
  } catch { return new ProtocolOwnerRefusal('storage'); }
}
const clock = Date.now.bind(Date);
const MAX_U64 = (1n << 64n) - 1n;
const encoder = new TextEncoder();
const d = (s: string) => encoder.encode(`${s}\0`);
const digits = ['protocol_version','coin_from','coin_to','amount_from','amount_to','min_bid_amount','time_valid','lock_type','lock_value','swap_type','fee_from','fee_to','deadline'] as const;
const proposalKeys = [...digits, 'message_nets'];
export type OwnedJournalProposal = Readonly<Record<typeof digits[number] | 'message_nets', string>>;
export interface JournalDescriptor {
  readonly schema: 1; readonly kdfVersion: 1; readonly codec: 'owned-offer-v2'; readonly network: 'mainnet';
  readonly role: 'leader'; readonly direction: 'ltc-for-wow'; readonly walletScope32: string; readonly approvalID32: string;
  readonly approvalCommitment32: string; readonly backendIdentity32: string; readonly storeNamespace32: string;
}
interface PublicResult { readonly schema: 1; readonly tag: 'initialized' | 'observed'; readonly descriptor: JournalDescriptor;
  readonly offer: string | null; readonly ack: string | null; readonly fundingReady: false }
const descriptorKeys = ['schema','kdfVersion','codec','network','role','direction','walletScope32','approvalID32','approvalCommitment32','backendIdentity32','storeNamespace32'];
function plain(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![Object.prototype,null].includes(Object.getPrototypeOf(value))) return fail('arguments');
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== keys.length || keys.some(k => !fields[k] || !('value' in fields[k]!))) return fail('arguments');
  return value as Record<string, unknown>;
}
function uint(value: unknown): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value)) return fail('arguments');
  const n = BigInt(value); if (n > MAX_U64) return fail('arguments'); return n;
}
function u64(n: bigint): Uint8Array { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0,n,false); return b; }
function h32(value: unknown): Uint8Array {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) return fail('arguments');
  const b = hexToBytes(value); if (!b.some(v => v !== 0)) return fail('arguments'); return b;
}
function proposal(value: unknown): OwnedJournalProposal {
  const v = plain(value,proposalKeys); const copy = Object.create(null) as Record<string,string>;
  for (const key of digits) { uint(v[key]); copy[key] = v[key] as string; }
  if (v.message_nets !== 'nostr') return fail('arguments'); copy.message_nets = 'nostr';
  const n = (key: typeof digits[number]) => uint(copy[key]);
  if (n('protocol_version')!==7n || n('coin_from')!==3n || n('coin_to')!==9n || n('amount_from')<=100000n || n('amount_from')>=1000000000000000n
    || n('amount_to')<=100000000n || n('amount_to')>=1000000000000000000n || n('min_bid_amount')!==n('amount_from')
    || n('time_valid')<600n || n('time_valid')>172800n || n('lock_type')!==2n || n('lock_value')<7200n || n('lock_value')>345600n
    || n('swap_type')!==5n || n('fee_from')===0n || n('fee_to')===0n || n('deadline')>8640000000000n) return fail('arguments');
  return Object.freeze(copy) as OwnedJournalProposal;
}
function approval(wallet: Uint8Array,id: Uint8Array,p: OwnedJournalProposal): Uint8Array {
  return sha256(concatBytes(d('Smirk/owned-offer/approval/v2'),wallet,id,...digits.map(k => u64(uint(p[k]))),encoder.encode(p.message_nets)));
}
function namespace(w: Uint8Array,id: Uint8Array,a: Uint8Array,b: Uint8Array): Uint8Array {
  return sha256(concatBytes(d('Smirk/native-outbox-namespace/v1'),w,new Uint8Array([1,1,1,2]),id,a,b));
}
function descriptor(value: unknown,wallet?: Uint8Array): JournalDescriptor {
  const v = plain(value,descriptorKeys);
  if (v.schema!==1 || v.kdfVersion!==1 || v.codec!=='owned-offer-v2' || v.network!=='mainnet' || v.role!=='leader' || v.direction!=='ltc-for-wow') return fail('arguments');
  const w=h32(v.walletScope32), id=h32(v.approvalID32), a=h32(v.approvalCommitment32), b=h32(v.backendIdentity32);
  if ((wallet && bytesToHex(w)!==bytesToHex(wallet)) || bytesToHex(namespace(w,id,a,b))!==v.storeNamespace32) return fail('arguments');
  const copy=Object.freeze(Object.fromEntries(descriptorKeys.map(key=>[key,v[key]]))) as unknown as JournalDescriptor;
  if (encoder.encode(JSON.stringify(copy)).length>1024) return fail('arguments'); return copy;
}
function backendIdentity(url: string,style: string): Uint8Array {
  let parsed: URL; try { parsed=new URL(url); } catch { return fail('backend'); }
  const text=encoder.encode(url);
  if (!['https:','http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash || text.length===0 || text.length>2048 || !['namespaced','flat'].includes(style)) return fail('backend');
  const length=new Uint8Array(4);new DataView(length.buffer).setUint32(0,text.length,false);
  return sha256(concatBytes(d('Smirk/native-backend-binding/v1'),length,text,new Uint8Array([style==='namespaced'?1:2])));
}
let ownerGeneration=0n;
let promptOpen=false;
const issued=new Set<string>();
interface Session {
  wallet: UnlockedWallet; signal: AbortSignal; controller: AbortController; generation: bigint;
  deadline: number; backend: Uint8Array; check(): number; narrow(deadline:number):void; dispose(): void;
}
async function capture(deadline: number | undefined): Promise<Session> {
  let wallet:UnlockedWallet;try{wallet=walletKeystore.getUnlocked();}catch{return fail('wallet');} if (!wallet || !(wallet.seed instanceof Uint8Array) || wallet.seed.length!==64) return fail('wallet');
  const raw=walletKeystore.captureSessionGeneration(), signal=walletKeystore.captureSessionSignal(wallet), scope=backendScope(api), style=api.getWalletApiStyle();
  if (!Number.isSafeInteger(raw) || raw<0 || ownerGeneration===MAX_U64) return fail('wallet');
  const generation=++ownerGeneration, controller=new AbortController(); let last=-1, until=deadline ?? Number.MAX_SAFE_INTEGER;
  const abort=() => controller.abort();signal.addEventListener('abort',abort,{once:true});
  const unsubscribe=storage.subscribe(key => { if (key===BACKEND_CONFIG_KEY) abort(); });
  let timer:ReturnType<typeof setTimeout> | undefined;
  const dispose=() => {controller.abort();signal.removeEventListener('abort',abort);unsubscribe();if(timer!==undefined)clearTimeout(timer);};
  const check=():number => {
    try {
      let now:number;try{now=clock();}catch{return fail('clock');}
      if (!Number.isSafeInteger(now) || now<0 || now<last) return fail('clock');last=now;
      if (controller.signal.aborted || signal.aborted || walletKeystore.captureSessionSignal(wallet)!==signal || walletKeystore.captureSessionGeneration()!==raw) return fail('wallet');
      walletKeystore.assertUnlockedWallet(wallet);
      if (!scope.current() || api.getWalletApiStyle()!==style) return fail('backend');
      if (Math.floor(now/1000)>=until || (wallet.sessionExpiresAtMs!==undefined && (!Number.isSafeInteger(wallet.sessionExpiresAtMs) || now>=wallet.sessionExpiresAtMs))) return fail('clock');
      if (controller.signal.aborted || signal.aborted) return fail('wallet');return Math.floor(now/1000);
    } catch(error) {controller.abort();if(error instanceof ProtocolOwnerRefusal)throw error;return fail('wallet');}
  };
  try {
    const start=check();
    if(deadline===undefined) until=start+30;
    if(wallet.sessionExpiresAtMs!==undefined) until=Math.min(until,Math.floor(wallet.sessionExpiresAtMs/1000));
    check();
    const config=await readBackendConfig(storage);check();
    // No fallback selection or boot side effect. This closed slice needs an
    // explicit saved selection already applied to the actual API singleton.
    if(!config || config.url!==scope.url || config.apiStyle!==style) return fail('backend');
    const backend=backendIdentity(config.url,style);
    timer=setTimeout(abort,Math.max(0,Math.min(2147483647,until*1000-clock())));
    return {wallet,signal,controller,generation,get deadline(){return until;},backend,check,dispose,narrow(deadline:number){
      const now=check();if(!Number.isSafeInteger(deadline)||deadline<=now||deadline>until)return fail('clock');
      until=deadline;if(timer!==undefined)clearTimeout(timer);
      timer=setTimeout(abort,Math.max(0,Math.min(2147483647,until*1000-clock())));check();
    }};
  }catch(error){dispose();throw error instanceof ProtocolOwnerRefusal?error:new ProtocolOwnerRefusal('backend');}
}
function foreground():void {
  if (typeof document==='undefined' || document.visibilityState!=='visible' || !document.hasFocus()) fail('foreground');
}
function amount(value:string,places:number):string {
  const padded=value.padStart(places+1,'0');return `${padded.slice(0,-places)}.${padded.slice(-places)}`;
}
function terms(p:OwnedJournalProposal):[string,string][] {
  return [['You offer',`${amount(p.amount_from,8)} LTC`],['You request',`${amount(p.amount_to,11)} WOW`],
    ['Minimum fill',`${amount(p.min_bid_amount,8)} LTC (full amount)`],['Offer validity',`${p.time_valid} seconds`],
    ['Relative lock duration',`${p.lock_value} seconds`],['LTC fee rate',`${amount(p.fee_from,8)} LTC per 1,000 virtual bytes`],
    ['WOW fee rate',`${amount(p.fee_to,11)} WOW per 1,000 bytes`],['Approval deadline',`${new Date(Number(p.deadline)*1000).toISOString()} (UTC)`]];
}
function confirmTerms(p: OwnedJournalProposal,s: Session): Promise<void> {
  foreground();s.check();if(promptOpen)return Promise.reject(new ProtocolOwnerRefusal('foreground'));
  promptOpen=true; const host=document.createElement('div');document.body.appendChild(host);
  return new Promise((resolve,reject) => {
    let closed=false;
    const finish=(yes:boolean):void => {
      if(closed)return;closed=true;render(null,host);host.remove();promptOpen=false;s.controller.signal.removeEventListener('abort',cancel);
      if(yes){try{foreground();s.check();resolve();}catch(error){reject(error);}}else reject(new ProtocolOwnerRefusal('canceled'));
    };
    const cancel=()=>finish(false);s.controller.signal.addEventListener('abort',cancel,{once:true});
    render(<section role="dialog" aria-modal="true" aria-label="Approve offer terms" style={{position:'fixed',inset:16,zIndex:100001,background:'#18181b',color:'#fff',padding:20,overflow:'auto'}}>
      <h2>Approve offer terms</h2><p>Initialize a local journal for these terms. No offer will be sent.</p>
      <dl>{terms(p).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <details><summary>Technical details</summary><dl>{['protocol_version','coin_from','coin_to','lock_type','swap_type','message_nets'].map(key=><div key={key}><dt>{key}</dt><dd>{p[key as keyof OwnedJournalProposal]}</dd></div>)}</dl></details>
      <button type="button" data-testid="protocol-owner-cancel" onClick={()=>finish(false)}>Cancel</button>
      <button type="button" data-testid="protocol-owner-confirm" onClick={()=>finish(true)}>Confirm terms</button>
    </section>,host);
  });
}
interface Capability { readonly type: 'foreground-owner-capability' }
interface Pending { session:Session; host:ProtocolBridgeHost; claim:string; root:Uint8Array; claimed:boolean }
const pending=new WeakMap<object,Pending>();
/** Fixed Rust import only. A public object shape is never a capability. */
export function claimOwner(capability: unknown): {schema:1;host:ProtocolBridgeHost;claim:string;root:Uint8Array} {
  const state=capability && typeof capability==='object'?pending.get(capability):undefined;
  if(!state || state.claimed)return fail('capability');state.claimed=true;state.session.check();
  const root=new Uint8Array(state.root);state.root.fill(0);
  try {state.session.check();return {schema:1,host:state.host,claim:state.claim,root};}
  catch(error){root.fill(0);throw error;}
}
function mint(s:Session,p:OwnedJournalProposal|undefined,old:JournalDescriptor|undefined):{handle:Capability;descriptor:JournalDescriptor;session32:string;wipe():void} {
  s.check();const seed=s.wallet.seed!;
  if(bytesToHex(sha256(sha256(seed)))!==s.wallet.fingerprint)return fail('wallet');
  const w=sha256(concatBytes(d('Smirk/native-wallet-scope/v1'),sha256(sha256(seed)),new Uint8Array([1])));
  const root=hkdf(sha256,seed,w,concatBytes(d('Smirk/native-wallet-root/v1'),w),32);
  try {
    let desc:JournalDescriptor;
    if(p){
      if(issued.size>=64)return fail('capability');
      let id:Uint8Array;try{id=crypto.getRandomValues(new Uint8Array(32));}catch{return fail('entropy');}
      const label=bytesToHex(id);if(!id.some(x=>x!==0)||issued.has(label))return fail('entropy');issued.add(label);
      const a=approval(w,id,p), ns=namespace(w,id,a,s.backend);
      desc=descriptor({schema:1,kdfVersion:1,codec:'owned-offer-v2',network:'mainnet',role:'leader',direction:'ltc-for-wow',walletScope32:bytesToHex(w),approvalID32:label,approvalCommitment32:bytesToHex(a),backendIdentity32:bytesToHex(s.backend),storeNamespace32:bytesToHex(ns)},w);
    }else{desc=descriptor(old,w);}
    const session=sha256(concatBytes(d('Smirk/native-owner-session/v1'),w,h32(desc.approvalCommitment32),s.backend,u64(s.generation),u64(BigInt(s.deadline)),new Uint8Array([p?1:2])));
    s.check();const host=createProtocolBridgeHost(h32(desc.storeNamespace32),session,s.generation,{signal:s.controller.signal,validUntil:s.deadline,now:()=>s.check(),assertCurrent:()=>{s.check();}});
    const claim=JSON.stringify({mode:p?'create':'observe',walletScope32:desc.walletScope32,approvalId32:desc.approvalID32,backendIdentity32:desc.backendIdentity32,session32:bytesToHex(session),generation:String(s.generation),deadline:String(s.deadline),proposal:p??null,descriptor:p?null:JSON.stringify(desc)});
    const handle:Capability=Object.freeze({type:'foreground-owner-capability'});pending.set(handle,{session:s,host,claim,root,claimed:false});
    return {handle,descriptor:desc,session32:bytesToHex(session),wipe(){root.fill(0);pending.delete(handle);}};
  }catch(error){root.fill(0);throw error;}
}
function result(value:unknown,expected:JournalDescriptor,tag:'initialized'|'observed'):PublicResult {
  const v=plain(value,['schema','tag','descriptor','offer','ack','fundingReady']);
  if(v.schema!==1||v.tag!==tag||v.fundingReady!==false||JSON.stringify(descriptor(v.descriptor))!==JSON.stringify(expected))return fail('storage');
  for(const k of ['offer','ack'])if(v[k]!==null&&(typeof v[k]!=='string'||! /^[0-9a-f]{64}$/.test(v[k] as string)))return fail('storage');
  if(tag==='initialized'&&(v.offer!==null||v.ack!==null))return fail('storage');return Object.freeze({...v,descriptor:expected}) as unknown as PublicResult;
}
async function artifact() {
  try {const wasm=await import('@smirk/internal/protocol-owner-wasm');await wasm.default();return wasm;}
  catch{return fail('artifact');}
}
type Actor=InstanceType<(Awaited<ReturnType<typeof artifact>>)['PlatformOwnedJournal']>;
function manage(actor:Actor,s:Session) {
  let closing:Promise<void>|undefined;
  const abort=()=>{void close().catch(()=>{});};
  function close():Promise<void>{
    if(closing)return closing;
    // Publish the shared cleanup Promise before revoking the session, whose
    // synchronous listener can enter close again. Rust stop happens immediately.
    let resolve!:()=>void,reject!:(e:unknown)=>void;
    closing=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
    s.controller.signal.removeEventListener('abort',abort);
    s.dispose();
    try {const terminal=actor.close();void terminal.then(()=>resolve(),error=>reject(refusal(error))).finally(()=>actor.free());}
    catch(error){actor.free();reject(refusal(error));}
    return closing;
  }
  s.controller.signal.addEventListener('abort',abort,{once:true});
  if(s.controller.signal.aborted)abort();
  return {close};
}
export interface OwnedJournalHandle extends PublicResult {
  close():Promise<void>;
  prepareOfferOnce?(recipient:string):Promise<OwnedMessagingFrame>;
  answerConnectOnce?(wire:Uint8Array):Promise<OwnedMessagingFrame>;
}
export async function createOwnedJournal(input:unknown):Promise<OwnedJournalHandle> {
  const p=proposal(input), s=await capture(Number(uint(p.deadline)));let life:ReturnType<typeof manage>|undefined;
  try {
    await confirmTerms(p,s);s.check();
    try{await authorizeOperation('send',s.wallet,'Initialize a local journal for the confirmed offer terms.');}catch{return fail('password');}
    foreground();s.check();const wasm=await artifact();foreground();s.check();
    const capability=mint(s,p,undefined);let actor:Actor;
    try{actor=new wasm.PlatformOwnedJournal(capability.handle);}finally{capability.wipe();}
    life=manage(actor,s);
    const raw=await actor.initialize();s.check();const publicResult=result(raw,capability.descriptor,'initialized');s.check();
    const messaging = typeof actor.prepareOfferOnce==='function' && typeof actor.answerConnectOnce==='function'
      ? messagingMethods(actor,s,p,capability.descriptor,capability.session32) : {};
    return Object.freeze({...publicResult,close:life.close,...messaging});
  }catch(error){s.dispose();if(life)void life.close().catch(()=>{});throw refusal(error);}
}
export async function observeOwnedJournal(input:unknown):Promise<PublicResult> {
  const old=descriptor(input),s=await capture(undefined);let life:ReturnType<typeof manage>|undefined;
  try {
    const wasm=await artifact();s.check();const capability=mint(s,undefined,old);let actor:Actor;
    try{actor=new wasm.PlatformOwnedJournal(capability.handle);}finally{capability.wipe();}
    life=manage(actor,s);
    const raw=await actor.observe();s.check();const publicResult=result(raw,capability.descriptor,'observed');s.check();return publicResult;
  }catch(error){throw refusal(error);}
  finally{s.dispose();if(life)void life.close().catch(()=>{});}
}

export interface OwnedMessagingFrame {
  readonly schema:1; readonly tag:'offer'|'ack'; readonly wire:Uint8Array; readonly eventId:string;
  readonly offerEvent:string; readonly requestEvent:string|null; readonly transcript:string|null;
  readonly semanticDeadline:number; readonly transportExpiresAt:number; readonly validUntil:number;
  readonly fundingReady:false; readonly responderRetained:boolean;
}
interface PreparationState {
  session:Session; actor:Actor; descriptor:JournalDescriptor; session32:string;
  recipient:string; deadline:number;
}
const preparations=new WeakMap<object,PreparationState>();
/** Fixed Rust import. Only the original handle's foreground preparation can mint this entry. */
export function claimMessagingPreparation(capability:unknown):string {
  const state=capability && typeof capability==='object'?preparations.get(capability):undefined;
  if(!state)return fail('capability');preparations.delete(capability as object);
  foreground();state.session.check();
  if(typeof state.actor.prepareOfferOnce!=='function' || state.session.check()>=state.deadline)return fail('capability');
  return JSON.stringify({schema:1,purpose:"prepare_offer_and_ack",session:state.session32,generation:String(state.session.generation),descriptor:JSON.stringify(state.descriptor),
    approval:state.descriptor.approvalCommitment32,recipient:state.recipient,deadline:String(state.deadline)});
}
function confirmMessaging(recipient:string,p:OwnedJournalProposal,s:Session):Promise<void> {
  foreground();s.check();if(promptOpen)return Promise.reject(new ProtocolOwnerRefusal('foreground'));
  promptOpen=true;const host=document.createElement('div');document.body.appendChild(host);
  return new Promise((resolve,reject)=>{
    let done=false;
    const finish=(yes:boolean)=>{if(done)return;done=true;render(null,host);host.remove();promptOpen=false;s.controller.signal.removeEventListener('abort',cancel);
      if(yes){try{foreground();s.check();resolve();}catch(error){reject(error);}}else reject(new ProtocolOwnerRefusal('canceled'));};
    const cancel=()=>finish(false);s.controller.signal.addEventListener('abort',cancel,{once:true});
    render(<section role="dialog" aria-modal="true" aria-label="Prepare offer messages" style={{position:'fixed',inset:16,zIndex:100001,background:'#18181b',color:'#fff',padding:20,overflow:'auto'}}>
      <h2>Prepare offer messages</h2><p>Prepare one offer and one reply accepting a matching full-amount request. These messages remain local and will not be sent.</p>
      <dl>{terms(p).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        <div><dt>Discovery recipient public key</dt><dd>{recipient}</dd></div></dl>
      <button type="button" data-testid="protocol-messaging-cancel" onClick={()=>finish(false)}>Cancel</button>
      <button type="button" data-testid="protocol-messaging-confirm" onClick={()=>finish(true)}>Prepare messages</button>
    </section>,host);
  });
}
function messagingFrame(value:unknown,tag:'offer'|'ack',s:Session,until:number):OwnedMessagingFrame {
  const v=plain(value,['schema','tag','wire','eventId','offerEvent','requestEvent','transcript','semanticDeadline','transportExpiresAt','validUntil','fundingReady','responderRetained']);
  if(v.schema!==1 || v.tag!==tag || v.fundingReady!==false || v.responderRetained!==(tag==='ack') || !Array.isArray(v.wire) || v.wire.length===0 || v.wire.length>72*1024
    || v.wire.some((n:unknown)=>!Number.isInteger(n)||Number(n)<0||Number(n)>255))return fail('storage');
  for(const key of ['eventId','offerEvent'])h32(v[key]);
  for(const key of ['requestEvent','transcript'])if(tag==='offer'?v[key]!==null:typeof v[key]!=='string')return fail('storage');else if(v[key]!==null)h32(v[key]);
  for(const key of ['semanticDeadline','transportExpiresAt','validUntil'])if(typeof v[key]!=='number'||!Number.isSafeInteger(v[key])||Number(v[key])<=s.check())return fail('clock');
  if(v.validUntil!==Math.min(until,Number(v.semanticDeadline)) || Number(v.validUntil)>s.deadline)return fail('storage');
  return Object.freeze({...v,wire:new Uint8Array(v.wire)}) as unknown as OwnedMessagingFrame;
}
function messagingMethods(actor:Actor,s:Session,p:OwnedJournalProposal,desc:JournalDescriptor,session32:string) {
  let busy=false,prepared=false,answered=false,until=0;
  const current=()=>{foreground();const now=s.check();if(until && now>=until){s.dispose();return fail('clock');}return now;};
  const expose=(result:OwnedMessagingFrame)=>{const now=current();if(now>=result.validUntil||now>=result.semanticDeadline||now>=result.transportExpiresAt){s.dispose();return fail('clock');}return result;};
  const prepareOfferOnce=(recipient:string):Promise<OwnedMessagingFrame>=>{
    if(busy)return Promise.reject(new ProtocolOwnerRefusal('busy'));
    if(prepared)return Promise.reject(new ProtocolOwnerRefusal('capability'));
    busy=true;
    return (async()=>{
      try {
        current();if(typeof recipient!=='string'||! /^(02|03)[0-9a-f]{64}$/.test(recipient))return fail('arguments');
        await confirmMessaging(recipient,p,s);current();
        try{await authorizeOperation('send',s.wallet,'Prepare one local offer and one matching reply. No messages will be sent.');}catch{return fail('password');}
        current();until=Math.min(s.deadline,s.check()+30,Number(uint(p.deadline)));s.narrow(until);
        const capability=Object.freeze({type:'foreground-messaging-preparation'});
        preparations.set(capability,{session:s,actor,descriptor:desc,session32,recipient,deadline:until});
        prepared=true;
        let raw:unknown;try{raw=await actor.prepareOfferOnce!(capability);}finally{preparations.delete(capability);}
        current();const result=messagingFrame(raw,'offer',s,until);return expose(result);
      }catch(error){if(prepared)s.dispose();throw refusal(error);}finally{busy=false;}
    })();
  };
  const answerConnectOnce=(wire:Uint8Array):Promise<OwnedMessagingFrame>=>{
    if(busy)return Promise.reject(new ProtocolOwnerRefusal('busy'));
    if(!prepared||answered)return Promise.reject(new ProtocolOwnerRefusal('capability'));
    busy=true;
    return (async()=>{
      try {
        current();let owned:Uint8Array;
        try{owned=wire instanceof Uint8Array&&wire.length>0&&wire.length<=72*1024?new Uint8Array(wire):new Uint8Array();}catch{owned=new Uint8Array();}
        const raw=await actor.answerConnectOnce!(owned);current();
        const result=messagingFrame(raw,'ack',s,until);answered=true;return expose(result);
      }catch(error){
        const typed=refusal(error);
        if(typed.storage?.cause==='messaging peer rejected'||typed.cause==='arguments'||typed.cause==='peer'){current();throw new ProtocolOwnerRefusal('peer');}
        s.dispose();throw typed;
      }finally{busy=false;}
    })();
  };
  return {prepareOfferOnce,answerConnectOnce};
}
