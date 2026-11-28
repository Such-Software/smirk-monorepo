/// <reference path="./protocol-owner-wasm.d.ts" />
import { extensionPageOk } from '../../internal/extension-page';
import {nativeChainPair,nativePairDirectionTag,LEGACY_NATIVE_CHAIN_PAIR,type NativeChainPair} from './chain-pair';
import {utxoLedgerNetwork} from '../../payments/utxo-spend-ledger';
/** Fixed reverse imports. Callback claims provide liveness; only native origins establish child witnesses. */
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex,hexToBytes,concatBytes} from '@noble/hashes/utils';
import {walletWasmArtifactDigest} from '@smirk/wasm';
import {p2wpkh} from '@scure/btc-signer';
import {deriveBip84AccountXpub,deriveBip84KeyAt} from '../../hd';
import {WalletKeystore,type UnlockedWallet} from '../../keystore';
import {api} from '../../api';
import {canonicalJson} from '../../state/session-state';
import {currentOrdinaryReverseMakerAdmission,currentHistoricalReverseMakerSupport,currentOrdinaryReverseRequesterAdmission,currentHistoricalReverseRequesterSupport,assertOrdinaryReverseMakerTerms,assertOrdinaryReverseRequesterTerms,type OrdinaryReverseAdmission,type OrdinaryReverseSupport,type OrdinaryReverseSurface} from '../../internal/native-ordinary-reverse-admission';
import {createProtocolFollowerSibling,createProtocolLeaderSibling,protocolReverseParentIdentity,prepareNativeFollowerOriginVerifier,retireProtocolReverseOwner,type ProtocolBridgeHost,type CreatedFollowerTerms,type CreatedLeaderTerms} from './protocol-bridge-host';

export class ReverseOwnerRefusal extends Error {constructor(readonly cause:'capability'|'source'|'wallet'|'claim'|'stage'|'origin'|'retired'){super(`Native reverse owner refused: ${cause}.`);}}
const fail=(cause:ReverseOwnerRefusal['cause']):never=>{throw new ReverseOwnerRefusal(cause);};
const encoder=new TextEncoder(),u64max=0xffffffffffffffffn;
function record(input:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!input||typeof input!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(input)))return fail('claim');const fields=Object.getOwnPropertyDescriptors(input);
 if(Reflect.ownKeys(fields).length!==keys.length||keys.some(key=>!fields[key]||!Object.hasOwn(fields[key]!,'value')))return fail('claim');return Object.fromEntries(keys.map(key=>[key,fields[key]!.value]));
}
function hex(input:unknown,size=32):string{if(typeof input!=='string'||input.length!==size*2||!/^[0-9a-f]+$/.test(input)||!/[1-9a-f]/.test(input))return fail('claim');return input;}
function uint(input:unknown):string{if(typeof input!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(input)||BigInt(input)>u64max)return fail('claim');return input;}
function number(input:unknown):number{const value=BigInt(uint(input));if(value>BigInt(Number.MAX_SAFE_INTEGER))return fail('claim');return Number(value);}
function be(input:unknown):Uint8Array{const bytes=new Uint8Array(8);new DataView(bytes.buffer).setBigUint64(0,BigInt(uint(input)),false);return bytes;}
function json(input:unknown,maximum:number):Record<string,unknown>{if(typeof input!=='string'||encoder.encode(input).length>maximum)return fail('claim');let value:unknown;try{value=JSON.parse(input);}catch{return fail('claim');}if(!value||typeof value!=='object'||Array.isArray(value))return fail('claim');return value as Record<string,unknown>;}
const built=(import.meta as ImportMeta&{readonly __SMIRK_ORDINARY_LEADER_NATIVE_PRODUCT__?:unknown}).__SMIRK_ORDINARY_LEADER_NATIVE_PRODUCT__;
interface Source {readonly sourceCommit40:string;readonly nativeInputsDigest32:string;readonly productWasmDigest32:string;readonly productGlueDigest32:string;readonly walletWasmDigest32:string}
function source():Readonly<Source>{const row=record(built,['surface','sourceCommit40','nativeInputsDigest32','productWasmDigest32','productGlueDigest32']),wallet=walletWasmArtifactDigest();if(wallet.state!=='ready'||!['browser','desktop'].includes(String(row.surface)))return fail('source');return Object.freeze({sourceCommit40:hex(row.sourceCommit40,20),nativeInputsDigest32:hex(row.nativeInputsDigest32),productWasmDigest32:hex(row.productWasmDigest32),productGlueDigest32:hex(row.productGlueDigest32),walletWasmDigest32:hex(wallet.digest32)});}
function sourceMatches(policy:OrdinaryReverseSupport,actual:Source):boolean{return ['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'].every(key=>policy.source[key as keyof typeof policy.source]===actual[key as keyof Source]);}
function walletScope(wallet:UnlockedWallet,pair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR):string{WalletKeystore.utxoSpendGateFor(wallet,pair.utxoAsset);WalletKeystore.privacySpendGateFor(wallet,pair.privacyAsset);if(!(wallet.seed instanceof Uint8Array)||wallet.seed.length!==64||bytesToHex(sha256(sha256(wallet.seed)))!==wallet.fingerprint)return fail('wallet');return bytesToHex(sha256(concatBytes(encoder.encode('Smirk/native-wallet-scope/v1\0'),hexToBytes(hex(wallet.fingerprint)),new Uint8Array([1]))));}
/** Fixed primary LTC receive/refund destination, independently derived from the genuine unlocked wallet. */
function walletDestination(wallet:UnlockedWallet,pair:NativeChainPair):string{
 if(!(wallet.seed instanceof Uint8Array)||wallet.seed.length!==64)return fail('wallet');
 const key=deriveBip84KeyAt(deriveBip84AccountXpub(wallet.seed,pair.utxoAsset==='ltc'?2:0),0,0);if(key.privateKey!==undefined)return fail('wallet');
 const output=p2wpkh(key.publicKey,utxoLedgerNetwork(pair.utxoAsset));return bytesToHex(output.script.slice(2));
}
function backend():string{const url=api.getBaseUrl(),style=api.getWalletApiStyle(),parsed=new URL(url),bytes=encoder.encode(url),length=new Uint8Array(4);if(!['https:','http:'].includes(parsed.protocol)||parsed.username||parsed.password||parsed.search||parsed.hash||!bytes.length||bytes.length>2048||!['flat','namespaced'].includes(style))return fail('claim');new DataView(length.buffer).setUint32(0,bytes.length,false);return bytesToHex(sha256(concatBytes(encoder.encode('Smirk/native-backend-binding/v1\0'),length,bytes,new Uint8Array([style==='namespaced'?1:2]))));}
function runtime(policy:OrdinaryReverseSupport,wallet:UnlockedWallet,participant:'maker'|'requester'):void{
 if(policy.surface==='desktop'){if(participant==='maker')WalletKeystore.assertOrdinaryReverseMakerDesktopContext(wallet,policy);else WalletKeystore.assertOrdinaryReverseRequesterDesktopContext(wallet,policy);return;}
 const browser=(globalThis as typeof globalThis&{chrome?:{runtime?:{id?:string;getManifest?():{manifest_version?:number}}}}).chrome?.runtime;
 if(typeof location==='undefined'||!extensionPageOk(policy.extensionId,browser)||browser.getManifest?.().manifest_version!==3||typeof window==='undefined'||window.top!==window)return fail('source');
}
interface StageCallbacks {assertCurrent():void}
interface CommonCapture extends StageCallbacks {readonly wallet:UnlockedWallet;readonly surface:OrdinaryReverseSurface;readonly claim:string;readonly host:ProtocolBridgeHost;readonly root:Uint8Array}
export interface ReverseMakerOwnerCapture extends CommonCapture {
 claimStage(capability:unknown,action:string,binding32:string):Readonly<{schema:1;claim:string;scope:unknown}>;
 observeStage(scope:unknown):unknown;
 followerTerms(actor:unknown):CreatedFollowerTerms;
}
export interface ReverseRequesterOwnerCapture extends CommonCapture {
 claimTradeStage(action:string,binding32:string):string;
 claimLeaderPreparation(capability:unknown):string;
 leaderTerms(actor:unknown,template32:string,deadline:string):CreatedLeaderTerms;
}
/** Its private registration matters; copied labels have no meaning. */
export interface ReverseOwnerCapability {readonly type:'native-reverse-owner'}
interface State {
 readonly participant:'maker'|'requester';readonly capture:ReverseMakerOwnerCapture|ReverseRequesterOwnerCapture;readonly initial:Readonly<OrdinaryReverseAdmission>;readonly historical:Readonly<OrdinaryReverseSupport>;readonly source:Readonly<Source>;
 readonly claim:Readonly<Record<string,unknown>>;readonly proposal:Readonly<Record<string,unknown>>;readonly descriptor:Readonly<Record<string,unknown>>;readonly capability:ReverseOwnerCapability;
 root:Uint8Array;claimed:boolean;retired:boolean;child?:ProtocolBridgeHost;originClaimed:boolean;lastNow:number;retirements:Set<Promise<void>>;retirement?:Promise<void>;preparation?:Readonly<Record<string,unknown>>;
}
const makers=new WeakMap<object,State>(),requesters=new WeakMap<object,State>(),parents=new WeakMap<object,State>(),sessions=new Map<string,State>();
const retiredOwners=new WeakMap<object,State>();
const scopes=new WeakMap<object,{state:State;scope:unknown;observe:(scope:unknown)=>unknown;claim:Readonly<Record<string,unknown>>;lastNow:bigint;lastMono:bigint}>();
const proposalKeys=['protocol_version','coin_from','coin_to','amount_from','amount_to','min_bid_amount','time_valid','lock_type','lock_value','swap_type','fee_from','fee_to','message_nets','deadline'];
function descriptor(participant:'maker'|'requester',claim:Record<string,unknown>,proposal:Record<string,unknown>):Readonly<Record<string,unknown>>{
 const selected=nativeChainPair(proposal.coin_from,proposal.coin_to);if(selected.utxoFirst)return fail('claim');const pair=selected.pair;
 const numeric=['protocol_version','coin_from','coin_to','amount_from','amount_to','min_bid_amount','time_valid','lock_type','lock_value','swap_type'];
 const domain=participant==='maker'?'Smirk/reverse-maker-follower/':'Smirk/reverse-requester-leader/';const network=encoder.encode(String(proposal.message_nets));
 const approval=bytesToHex(sha256(concatBytes(encoder.encode(domain+'approval/v1\0'),hexToBytes(hex(claim.walletScope32)),hexToBytes(hex(claim.approvalID32)),...numeric.map(key=>be(proposal[key])),be(proposal.fee_from),be(proposal.fee_to),be(String(network.length)),network,...(participant==='maker'?[hexToBytes(hex(claim.destination20,20))]:[]),be(claim.deadline))));
 const namespace=bytesToHex(sha256(concatBytes(encoder.encode(domain+'namespace/v1\0'),hexToBytes(hex(claim.walletScope32)),hexToBytes(approval),hexToBytes(hex(claim.backendIdentity32)),...(pair===LEGACY_NATIVE_CHAIN_PAIR?[]:[encoder.encode('Smirk/native-pair/v1\0'),new Uint8Array([nativePairDirectionTag(pair,false)])]))));
 return Object.freeze({schema:1,kdfVersion:1,codec:participant==='maker'?'owned-reverse-offer-v1':'owned-reverse-request-v1',network:'mainnet',role:participant==='maker'?'follower':'leader',direction:`${pair.privacyAsset}-for-${pair.utxoAsset}`,walletScope32:claim.walletScope32,approvalID32:claim.approvalID32,approvalCommitment32:approval,backendIdentity32:claim.backendIdentity32,storeNamespace32:namespace});
}
function current(state:State,initial=false):number{
 if(state.retired)return fail('retired');state.capture.assertCurrent();if(state.retired)return fail('retired');
 if(walletScope(state.capture.wallet,nativeChainPair(state.proposal.coin_from,state.proposal.coin_to).pair)!==state.claim.walletScope32||backend()!==state.claim.backendIdentity32)return fail('wallet');
 const historical=state.participant==='maker'?currentHistoricalReverseMakerSupport(state.capture.surface,nativeChainPair(state.proposal.coin_from,state.proposal.coin_to).pair):currentHistoricalReverseRequesterSupport(state.capture.surface,nativeChainPair(state.proposal.coin_from,state.proposal.coin_to).pair);
 if(!historical||canonicalJson(historical)!==canonicalJson(state.historical)||canonicalJson(source())!==canonicalJson(state.source))return fail('source');runtime(historical,state.capture.wallet,state.participant);
 if(initial){const policy=state.participant==='maker'?currentOrdinaryReverseMakerAdmission(state.capture.surface,nativeChainPair(state.proposal.coin_from,state.proposal.coin_to).pair):currentOrdinaryReverseRequesterAdmission(state.capture.surface,nativeChainPair(state.proposal.coin_from,state.proposal.coin_to).pair);if(!policy||canonicalJson(policy)!==canonicalJson(state.initial))return fail('source');runtime(policy,state.capture.wallet,state.participant);}
 const parent=protocolReverseParentIdentity(state.capture.host,false),now=parent.now;
 if(parent.session32!==state.claim.session32||parent.namespace32!==state.descriptor.storeNamespace32||parent.generation!==state.claim.generation||parent.deadline!==state.claim.deadline||now<state.lastNow||now>=number(state.claim.deadline))return fail('claim');state.lastNow=now;state.capture.assertCurrent();if(state.retired)return fail('retired');return now;
}
function create(participant:'maker'|'requester',input:ReverseMakerOwnerCapture|ReverseRequesterOwnerCapture):ReverseOwnerCapability{
 const claim=record(json(input.claim,160*1024),['schema','mode','walletScope32','approvalID32','backendIdentity32','session32','generation','deadline','proposal','destination20','offerWireHex','offerDigest32']),proposal=record(claim.proposal,proposalKeys);
 const selected=nativeChainPair(proposal.coin_from,proposal.coin_to);if(selected.utxoFirst)return fail('claim');const pair=selected.pair;
 const initial=participant==='maker'?currentOrdinaryReverseMakerAdmission(input.surface,pair):currentOrdinaryReverseRequesterAdmission(input.surface,pair),historical=participant==='maker'?currentHistoricalReverseMakerSupport(input.surface,pair):currentHistoricalReverseRequesterSupport(input.surface,pair);
 if(!initial||!historical||canonicalJson(initial.source)!==canonicalJson(historical.source))return fail('source');runtime(initial,input.wallet,participant);runtime(historical,input.wallet,participant);
 const actual=source();if(!sourceMatches(initial,actual)||!(input.root instanceof Uint8Array)||input.root.length!==32||!input.root.some(Boolean)||!(input.root.buffer instanceof ArrayBuffer)||typeof input.assertCurrent!=='function'||parents.has(input.host))return fail('source');

 for(const key of proposalKeys.filter(key=>key!=='message_nets'))uint(proposal[key]);
 if(claim.schema!==1||claim.mode!==(participant==='maker'?'create-reverse-maker':'create-reverse-requester')||proposal.message_nets!=='nostr'||proposal.protocol_version!=='8'||nativeChainPair(proposal.coin_from,proposal.coin_to).utxoFirst||proposal.swap_type!=='5'||proposal.deadline!==claim.deadline||walletScope(input.wallet,pair)!==claim.walletScope32||backend()!==claim.backendIdentity32||uint(claim.generation)==='0'||number(claim.deadline)<=0||(participant==='maker'?proposal.min_bid_amount!==proposal.amount_from:!(typeof proposal.min_bid_amount==='string'&&typeof proposal.amount_from==='string'&&/^[1-9][0-9]{0,19}$/.test(proposal.min_bid_amount)&&/^[1-9][0-9]{0,19}$/.test(proposal.amount_from)&&BigInt(proposal.min_bid_amount)<=BigInt(proposal.amount_from))))return fail('claim');
 for(const name of ['walletScope32','approvalID32','backendIdentity32','session32'])hex(claim[name]);
 if(participant==='maker'){hex(claim.destination20,20);if(claim.offerWireHex!==null||claim.offerDigest32!==null)return fail('claim');}
 else{if(claim.destination20!==null||typeof claim.offerWireHex!=='string'||!claim.offerWireHex.length||claim.offerWireHex.length>144*1024||!/^[0-9a-f]+$/.test(claim.offerWireHex)||claim.offerWireHex.length%2||bytesToHex(sha256(hexToBytes(claim.offerWireHex)))!==hex(claim.offerDigest32))return fail('claim');}
 if(participant==='maker')assertOrdinaryReverseMakerTerms(initial,proposal,initial.limits.wowDepositFeeAtoms);else assertOrdinaryReverseRequesterTerms(initial,proposal,initial.limits.ltcFundingFeeAtoms);
 if(participant==='maker'&&claim.destination20!==walletDestination(input.wallet,pair))return fail('wallet');
 const desc=descriptor(participant,claim,proposal),capability:ReverseOwnerCapability=Object.freeze({type:'native-reverse-owner'});
 if(sessions.has(String(claim.session32)))return fail('capability');
 const capture=Object.freeze({...input,root:new Uint8Array(0)}),state:State={participant,capture,initial,historical,source:actual,claim:Object.freeze({...claim,proposal:Object.freeze(proposal)}),proposal:Object.freeze(proposal),descriptor:desc,capability,root:new Uint8Array(input.root),claimed:false,retired:false,originClaimed:false,lastNow:0,retirements:new Set()};
 try{current(state,true);}catch(error){state.root.fill(0);throw error;}
 (participant==='maker'?makers:requesters).set(capability,state);parents.set(input.host,state);sessions.set(String(claim.session32),state);return capability;
}
// Our own offer is full-fill only. A peer's offer may set any minimum bid up to its amount; the requester takes it whole.
function derive(participant:'maker'|'requester',input:string):Readonly<Record<string,unknown>>{
 const claim=record(json(input,160*1024),['schema','mode','walletScope32','approvalID32','backendIdentity32','session32','generation','deadline','proposal','destination20','offerWireHex','offerDigest32']),proposal=record(claim.proposal,proposalKeys);
 if(claim.schema!==1||claim.mode!==(participant==='maker'?'create-reverse-maker':'create-reverse-requester')||proposal.protocol_version!=='8'||nativeChainPair(proposal.coin_from,proposal.coin_to).utxoFirst||proposal.swap_type!=='5'||proposal.message_nets!=='nostr'||(participant==='maker'?proposal.min_bid_amount!==proposal.amount_from:!(typeof proposal.min_bid_amount==='string'&&typeof proposal.amount_from==='string'&&/^[1-9][0-9]{0,19}$/.test(proposal.min_bid_amount)&&/^[1-9][0-9]{0,19}$/.test(proposal.amount_from)&&BigInt(proposal.min_bid_amount)<=BigInt(proposal.amount_from)))||claim.deadline!==proposal.deadline)return fail('claim');
 for(const key of proposalKeys.filter(key=>key!=='message_nets'))uint(proposal[key]);
 hex(claim.session32);uint(claim.generation);return descriptor(participant,claim,proposal);
}
/** Public deterministic locators only. They do not select a source or import a native owner. */
export function deriveReverseMakerDescriptor(claim:string):Readonly<Record<string,unknown>>{return derive('maker',claim);}
export function deriveReverseRequesterDescriptor(claim:string):Readonly<Record<string,unknown>>{return derive('requester',claim);}
export function reverseOwnerDescriptor(capability:ReverseOwnerCapability):Readonly<Record<string,unknown>>{const state=makers.get(capability)??requesters.get(capability);if(!state)return fail('capability');current(state);return state.descriptor;}
export function createReverseMakerOwnerCapability(input:ReverseMakerOwnerCapture):ReverseOwnerCapability{return create('maker',input);}
export function createReverseRequesterOwnerCapability(input:ReverseRequesterOwnerCapture):ReverseOwnerCapability{return create('requester',input);}
function stateFor(capability:unknown,map:WeakMap<object,State>):State{const state=capability&&typeof capability==='object'?map.get(capability):undefined;if(!state)return fail('capability');return state;}
export function retireReverseOwnerCapability(capability:ReverseOwnerCapability):Promise<void>{
 const state=makers.get(capability)??requesters.get(capability)??retiredOwners.get(capability);if(!state)return Promise.resolve();if(state.retirement)return state.retirement;
 state.retired=true;state.root.fill(0);makers.delete(capability);requesters.delete(capability);retiredOwners.set(capability,state);
 if(parents.get(state.capture.host)===state)parents.delete(state.capture.host);if(sessions.get(String(state.claim.session32))===state)sessions.delete(String(state.claim.session32));
 const own=Promise.resolve().then(()=>retireProtocolReverseOwner(state.capture.host));
 state.retirement=(async()=>{const parent=await Promise.allSettled([own]),children=await Promise.allSettled([...state.retirements]);const errors=[...parent,...children].flatMap(row=>row.status==='rejected'?[row.reason]:[]);if(errors.length)throw new AggregateError(errors,'Reverse Core owner retirement failed.');})();
 // The owning close must await this promise. Retain any failure without an unhandled rejection.
 void state.retirement.catch(()=>{});return state.retirement;
}
function stopUnreturnedChild(state:State,child:ProtocolBridgeHost):void{
 let cleanup:Promise<void>;try{cleanup=retireProtocolReverseOwner(child);}catch(error){cleanup=Promise.reject(error);}
 state.retirements.add(cleanup);void cleanup.catch(()=>{});
}

/** Only a completed native handoff can expose its genuine, currently claimed Core child. */
export function reverseOwnerChild(capability:ReverseOwnerCapability):ProtocolBridgeHost{
 const state=makers.get(capability)??requesters.get(capability);if(!state||!state.claimed||!state.originClaimed||!state.child)return fail('capability');
 current(state);protocolReverseParentIdentity(state.child,true);current(state);return state.child;
}
function claimOwner(capability:unknown,map:WeakMap<object,State>){const state=stateFor(capability,map);if(state.claimed)return fail('capability');current(state,true);state.claimed=true;const root=new Uint8Array(state.root);state.root.fill(0);try{current(state,true);return Object.freeze({schema:1,claim:canonicalJson(state.claim),host:state.capture.host,root});}catch(error){root.fill(0);throw error;}}
export function claimReverseMakerOwner(capability:unknown){return claimOwner(capability,makers);}
export function claimReverseRequesterOwner(capability:unknown){return claimOwner(capability,requesters);}
function parentState(parent:unknown,participant:'maker'|'requester'):State{const state=parent&&typeof parent==='object'?parents.get(parent):undefined;if(!state||state.participant!==participant||!state.claimed)return fail('capability');current(state);return state;}
function actionName(action:unknown):string{if(typeof action!=='string'||!/^[a-z][a-z0-9-]{0,31}$/.test(action))return fail('stage');return action;}
const makerStages=new WeakMap<object,{state:State;inner:unknown;claimed:boolean}>();
const leaderPreparations=new WeakMap<object,{state:State;inner:unknown;claimed:boolean}>();
export function createReverseMakerStageCapability(owner:ReverseOwnerCapability,inner:unknown):object{
 const state=stateFor(owner,makers);if(!state.claimed)return fail('capability');current(state);const cap=Object.freeze({type:'native-reverse-maker-stage'});makerStages.set(cap,{state,inner,claimed:false});return cap;
}
export function createReverseLeaderPreparationCapability(owner:ReverseOwnerCapability,inner:unknown):object{
 const state=stateFor(owner,requesters);if(!state.claimed||state.preparation||state.originClaimed)return fail('capability');current(state,true);const cap=Object.freeze({type:'native-reverse-leader-preparation'});leaderPreparations.set(cap,{state,inner,claimed:false});return cap;
}
export function claimReverseStage(capability:unknown,action:string,binding32:string){
 const entry=capability&&typeof capability==='object'?makerStages.get(capability):undefined;if(!entry||entry.claimed)return fail('stage');entry.claimed=true;
 const state=entry.state;current(state);actionName(action);hex(binding32);const capture=state.capture as ReverseMakerOwnerCapture;
 const raw=record(capture.claimStage(entry.inner,action,binding32),['schema','claim','scope']);if(raw.schema!==1)return fail('stage');
 const claim=record(json(raw.claim,4096),['schema','session32','generation','descriptor','action','inputDigest32','deadline']);
 if(claim.schema!==1||claim.session32!==state.claim.session32||claim.generation!==state.claim.generation||claim.descriptor!==JSON.stringify(state.descriptor)||claim.action!==action||claim.inputDigest32!==binding32||number(claim.deadline)>number(state.claim.deadline)||number(claim.deadline)<=current(state))return fail('stage');
 const scope=Object.freeze({type:'native-reverse-stage-scope'});scopes.set(scope,{state,scope:raw.scope,observe:(inner:unknown)=>capture.observeStage(inner),claim:Object.freeze(claim),lastNow:0n,lastMono:0n});
 observeReverseStage(scope);return Object.freeze({schema:1,claim:raw.claim,scope});
}
export function observeReverseStage(scope:unknown){
 const state=scope&&typeof scope==='object'?scopes.get(scope):undefined;if(!state)return fail('stage');const before=current(state.state);
 const row=record(state.observe(state.scope),['schema','session32','generation','action','inputDigest32','now','monotonicMs','deadline']);
 if(row.schema!==1||row.session32!==state.claim.session32||row.action!==state.claim.action||row.inputDigest32!==state.claim.inputDigest32||typeof row.generation!=='bigint'||row.generation.toString()!==state.claim.generation||typeof row.deadline!=='bigint'||row.deadline.toString()!==state.claim.deadline||typeof row.now!=='bigint'||typeof row.monotonicMs!=='bigint'||row.now<state.lastNow||row.monotonicMs<state.lastMono||row.now>=row.deadline||row.now<BigInt(before)||row.monotonicMs<0n||row.monotonicMs>BigInt(Number.MAX_SAFE_INTEGER))return fail('stage');
 const after=current(state.state);if(row.now>BigInt(after))return fail('stage');
 state.lastNow=row.now;state.lastMono=row.monotonicMs;return Object.freeze(row);
}
export function claimReverseTradeStage(session32:string,action:string,binding32:string):string{
 const state=sessions.get(hex(session32));if(!state||state.participant!=='requester'||!state.claimed)return fail('stage');const now=current(state);actionName(action);
 if(action==='prepare-v5'){if(typeof binding32!=='string'||binding32.length!==128)return fail('claim');hex(binding32.slice(0,64));hex(binding32.slice(64));}else hex(binding32);
 const text=(state.capture as ReverseRequesterOwnerCapture).claimTradeStage(action,binding32),claim=record(json(text,512),['session','generation','action','deadline']);
 if(claim.session!==session32||claim.generation!==state.claim.generation||claim.action!==action||number(claim.deadline)<=now||number(claim.deadline)>number(state.claim.deadline))return fail('stage');current(state);return text;
}
export function claimReverseLeaderPreparation(capability:unknown):string{
 const entry=capability&&typeof capability==='object'?leaderPreparations.get(capability):undefined;if(!entry||entry.claimed)return fail('capability');entry.claimed=true;
 const state=entry.state;if(state.preparation||state.originClaimed)return fail('capability');current(state,true);
 const text=(state.capture as ReverseRequesterOwnerCapture).claimLeaderPreparation(entry.inner),claim=record(json(text,65536),['schema','session','generation','descriptor','templateCommitment32','template']);
 if(claim.schema!==1||claim.session!==state.claim.session32||claim.generation!==state.claim.generation||claim.descriptor!==JSON.stringify(state.descriptor))return fail('claim');hex(claim.templateCommitment32);
 const template=claim.template;if(!template||typeof template!=='object'||Object.getOwnPropertyDescriptor(template,'destination20')?.value!==walletDestination(state.capture.wallet,nativeChainPair(state.proposal.coin_from,state.proposal.coin_to).pair))return fail('wallet');
 state.preparation=Object.freeze(claim);current(state,true);return text;
}
interface ReverseProductBoundary {
 default():Promise<void>;
 consumeReverseFollowerFundingOrigin(origin:unknown,actor:unknown,parent:unknown):string;
 retireReverseFollowerFundingOrigin(origin:unknown):void;
 consumeReverseLeaderFundingOrigin(origin:unknown,actor:unknown,parent:unknown):string;
 retireReverseLeaderFundingOrigin(origin:unknown):void;
 assertNativeFollowerOriginal(actor:unknown):void;
 assertNativeReverseLeader(actor:unknown):void;
}
let verifier:Readonly<Omit<ReverseProductBoundary,'default'>>|undefined;
/** The fixed product supplies every verifier. The caller cannot choose a class or a callback. */
export async function prepareNativeReverseOriginVerifier():Promise<void>{
 await prepareNativeFollowerOriginVerifier();
 const product=await import('@smirk/internal/protocol-owner-wasm') as unknown as ReverseProductBoundary;await product.default();
 const names=['consumeReverseFollowerFundingOrigin','retireReverseFollowerFundingOrigin','consumeReverseLeaderFundingOrigin','retireReverseLeaderFundingOrigin','assertNativeFollowerOriginal','assertNativeReverseLeader'] as const;
 if(names.some(name=>typeof product[name]!=='function'))return fail('source');
 verifier??=Object.freeze(Object.fromEntries(names.map(name=>[name,product[name]]))) as unknown as Readonly<Omit<ReverseProductBoundary,'default'>>;
}
export interface ReverseFollowerOriginalBinding {readonly type:'native-reverse-follower-original'}
export interface ReverseLeaderOriginalBinding {readonly type:'native-reverse-leader-original'}
interface ChildWitness {readonly state:State;readonly actor:unknown;readonly facts:Readonly<Record<string,unknown>>;consumed:boolean;continuity?:unknown}
const followerBindings=new WeakMap<ReverseFollowerOriginalBinding,ChildWitness>(),leaderBindings=new WeakMap<ReverseLeaderOriginalBinding,ChildWitness>();
function origin(state:State,actor:unknown,value:unknown,childSession:string,deadline:string,template?:string):ChildWitness{
 if(!verifier||state.originClaimed||state.child)return fail('origin');current(state,true);state.originClaimed=true;
 let text:string|undefined,failed=false,primary:unknown;
 try{if(state.participant==='maker'){verifier.assertNativeFollowerOriginal(actor);text=verifier.consumeReverseFollowerFundingOrigin(value,actor,state.capture.host);}else{verifier.assertNativeReverseLeader(actor);text=verifier.consumeReverseLeaderFundingOrigin(value,actor,state.capture.host);}}catch(error){failed=true;primary=error;}
 try{if(state.participant==='maker')verifier.retireReverseFollowerFundingOrigin(value);else verifier.retireReverseLeaderFundingOrigin(value);}catch(cleanup){if(failed)throw new AggregateError([primary,cleanup],'Reverse origin verification and retirement failed.');throw cleanup;}
 if(failed)throw primary;
 const facts=record(json(text,4096),['schema','kind','codec','wallet32','approvalId32','approval32','backend32','parentNamespace32','parentSession32','childSession32','bidId28',...(state.participant==='maker'?['activePolicy32']:['template32']),'offerDigest32','generation','deadline','protocol_version','coin_from','coin_to','swap_type','amount_from','amount_to','fee_from','fee_to']);
 for(const key of ['wallet32','approvalId32','approval32','backend32','parentNamespace32','parentSession32','childSession32','offerDigest32',...(state.participant==='maker'?['activePolicy32']:['template32'])])hex(facts[key]);hex(facts.bidId28,28);
 if(facts.schema!==1||facts.kind!==(state.participant==='maker'?'reverse-responder':'reverse-requester')||facts.codec!==state.descriptor.codec||facts.wallet32!==state.claim.walletScope32||facts.approvalId32!==state.claim.approvalID32||facts.approval32!==state.descriptor.approvalCommitment32||facts.backend32!==state.claim.backendIdentity32||facts.parentNamespace32!==state.descriptor.storeNamespace32||facts.parentSession32!==state.claim.session32||facts.childSession32!==hex(childSession)||facts.generation!==state.claim.generation||facts.deadline!==uint(deadline))return fail('origin');
 for(const key of ['protocol_version','coin_from','coin_to','swap_type','amount_from','amount_to','fee_from','fee_to'])if(facts[key]!==state.proposal[key])return fail('origin');
 if(state.participant==='requester'&&(facts.offerDigest32!==state.claim.offerDigest32||facts.template32!==template||state.preparation?.templateCommitment32!==template))return fail('origin');
 if(state.participant==='maker'){
  const active=bytesToHex(sha256(concatBytes(encoder.encode('Smirk/reverse-original-initial-policy/v1\0'),encoder.encode(JSON.stringify(state.descriptor)),hexToBytes(hex(state.claim.session32)),be(state.claim.generation),be(state.claim.deadline),be(state.proposal.fee_to),be(state.proposal.fee_from))));
  if(facts.activePolicy32!==active)return fail('origin');
 }
 current(state,true);return {state,actor,facts:Object.freeze(facts),consumed:false};
}
export function claimReverseFollowerSibling(parent:ProtocolBridgeHost,actor:unknown,session32:string,namespace32:string,deadline:string,nativeOrigin:unknown):ProtocolBridgeHost{
 const state=parentState(parent,'maker'),witness=origin(state,actor,nativeOrigin,session32,deadline),binding:ReverseFollowerOriginalBinding=Object.freeze({type:'native-reverse-follower-original'});
 const namespace=bytesToHex(sha256(concatBytes(encoder.encode('Smirk/reverse-maker-follower/protocol-namespace/v1\0'),hexToBytes(hex(session32)))));if(namespace!==namespace32)return fail('origin');
 const input=(state.capture as ReverseMakerOwnerCapture).followerTerms(actor);if(input.wallet!==state.capture.wallet||input.native!==actor)return fail('origin');
 assertOrdinaryReverseMakerTerms(state.initial,state.proposal,input.maxFee);followerBindings.set(binding,witness);
 const child=createProtocolFollowerSibling(parent,hexToBytes(session32),hexToBytes(hex(state.descriptor.approvalCommitment32)),BigInt(uint(deadline)),{...input,reverseOriginal:binding});state.child=child;try{current(state,true);return child;}catch(error){stopUnreturnedChild(state,child);throw error;}
}
export function claimReverseLeaderSibling(parent:ProtocolBridgeHost,actor:unknown,session32:string,namespace32:string,template32:string,deadline:string,nativeOrigin:unknown):ProtocolBridgeHost{
 const state=parentState(parent,'requester'),witness=origin(state,actor,nativeOrigin,session32,deadline,hex(template32)),binding:ReverseLeaderOriginalBinding=Object.freeze({type:'native-reverse-leader-original'});
 const namespace=bytesToHex(sha256(concatBytes(encoder.encode('Smirk/reverse-requester-leader/protocol-namespace/v1\0'),hexToBytes(hex(session32)))));if(namespace!==namespace32)return fail('origin');
 const input=(state.capture as ReverseRequesterOwnerCapture).leaderTerms(actor,template32,deadline);if(input.wallet!==state.capture.wallet||input.ordinaryInitialTerms)return fail('origin');
 assertOrdinaryReverseRequesterTerms(state.initial,state.proposal,input.maxFeeAtoms);leaderBindings.set(binding,witness);
 const child=createProtocolLeaderSibling(parent,hexToBytes(session32),hexToBytes(hex(state.descriptor.approvalCommitment32)),hexToBytes(template32),{signal:input.backupSignal??fail('origin'),validUntil:number(deadline),now:()=>current(state),assertCurrent:()=>{current(state);}}, {...input,reverseOriginal:binding});state.child=child;try{current(state,true);return child;}catch(error){stopUnreturnedChild(state,child);throw error;}
}
function childWitness<T extends ReverseFollowerOriginalBinding|ReverseLeaderOriginalBinding>(reference:T,map:WeakMap<T,ChildWitness>):ChildWitness{const witness=reference&&typeof reference==='object'?map.get(reference):undefined;if(!witness)return fail('origin');return witness;}
function exactChild(witness:ChildWitness,parent:ProtocolBridgeHost,wallet:UnlockedWallet,session32:string,deadline:string):void{
 const state=witness.state;if(state.capture.host!==parent||state.capture.wallet!==wallet||witness.facts.childSession32!==session32||witness.facts.deadline!==deadline)return fail('origin');current(state,true);
 const live=protocolReverseParentIdentity(parent,true);if(live.session32!==state.claim.session32||live.namespace32!==state.descriptor.storeNamespace32||live.generation!==state.claim.generation||live.deadline!==state.claim.deadline)return fail('origin');
}
function capturedSource(witness:ChildWitness,input:Readonly<Source>):void{for(const key of ['sourceCommit40','nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'])if(input[key as keyof Source]!==witness.state.source[key as keyof Source])return fail('source');}
/** Called at the genuine Core child construction, never by a caller-supplied verifier. */
export function consumeReverseFollowerOriginal(reference:ReverseFollowerOriginalBinding,parent:ProtocolBridgeHost,actor:unknown,wallet:UnlockedWallet,session32:string,deadline:string,input:Readonly<Source>,maxFee:string,rate:string):void{
 const witness=childWitness(reference,followerBindings);if(witness.consumed||witness.actor!==actor||witness.state.participant!=='maker')return fail('origin');witness.consumed=true;exactChild(witness,parent,wallet,session32,deadline);capturedSource(witness,input);
 if(witness.facts.fee_from!==rate)return fail('origin');assertOrdinaryReverseMakerTerms(witness.state.initial,witness.facts,maxFee);
}
export function assertReverseFollowerOriginal(reference:ReverseFollowerOriginalBinding,wallet:UnlockedWallet,input:Readonly<Source>,initial:boolean):void{
 const witness=childWitness(reference,followerBindings);if(!witness.consumed||witness.state.capture.wallet!==wallet)return fail('origin');current(witness.state,initial);capturedSource(witness,input);
}
export function consumeReverseLeaderOriginal(reference:ReverseLeaderOriginalBinding,parent:ProtocolBridgeHost,wallet:UnlockedWallet,session32:string,approval32:string,template32:string,deadline:string,amountAtoms:string,maxFeeAtoms:string):void{
 const witness=childWitness(reference,leaderBindings);if(witness.consumed||witness.state.participant!=='requester'||witness.facts.approval32!==approval32||witness.facts.template32!==template32||witness.facts.amount_to!==amountAtoms)return fail('origin');witness.consumed=true;exactChild(witness,parent,wallet,session32,deadline);assertOrdinaryReverseRequesterTerms(witness.state.initial,witness.facts,maxFeeAtoms);
}
/** Read-only facts require the retained private witness and never issue another child. */
export function reverseLeaderOriginalFacts(reference:ReverseLeaderOriginalBinding,parent:ProtocolBridgeHost,wallet:UnlockedWallet,initial=false):Readonly<{descriptor:Readonly<Record<string,unknown>>;proposal:Readonly<Record<string,unknown>>;source:Readonly<Source>;policy:Readonly<OrdinaryReverseAdmission>;surface:OrdinaryReverseSurface}>{
 const witness=childWitness(reference,leaderBindings);if(!witness.consumed||witness.state.capture.host!==parent||witness.state.capture.wallet!==wallet)return fail('origin');current(witness.state,initial);
 return Object.freeze({descriptor:witness.state.descriptor,proposal:witness.state.proposal,source:witness.state.source,policy:witness.state.initial,surface:witness.state.capture.surface});
}
/** SHA-256 of the original accepted offer wire, checked both by its native child and the owning requester. */
export function reverseLeaderOriginalOfferDigest(reference:ReverseLeaderOriginalBinding,parent:ProtocolBridgeHost,wallet:UnlockedWallet):string {
 const witness=childWitness(reference,leaderBindings);
 if(!witness.consumed||witness.state.participant!=='requester'||witness.state.capture.host!==parent||
   witness.state.capture.wallet!==wallet)return fail('origin');
 current(witness.state,true);
 return hex(witness.facts.offerDigest32);
}
export function bindReverseLeaderContinuity(reference:ReverseLeaderOriginalBinding,continuity:unknown):void{const witness=childWitness(reference,leaderBindings);if(!witness.consumed||witness.continuity&&witness.continuity!==continuity)return fail('origin');current(witness.state,true);witness.continuity=continuity;}
