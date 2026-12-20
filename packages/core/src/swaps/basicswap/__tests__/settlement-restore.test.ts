import { consumeNativeSettlementRestartProbe, consumeNativeSettlementMultiRestartProbe, confirmNativeSettlementMultiRestartCase, verifyNativeSettlementRestartRows, completeNativeSettlementRestart, closeNativeSettlementRestart, type NativeSettlementRestartRef } from '../settlement-restore';
import { api } from '../../../api';
import { captureNativeSettlementRestore, NativeSettlementRestoreFailure, restoreNativeSettlement, type NativeSettlementRestoreExpected } from '../settlement-restore';
import { settlementBackendIdentity } from '../settlement-runtime';
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { p2wpkh, Transaction } from '@scure/btc-signer';
import { secp256k1 } from '@noble/curves/secp256k1';
import { WalletKeystore } from '../../../keystore';
import { NativeRecoveryCatalog } from '../protocol-recovery-catalog';
import { SettlementStore } from '../settlement-store';
import { ProtocolDatabase, PROTOCOL_DB, ProtocolStoreError } from '../protocol-indexeddb';
import { NATIVE_RECOVERY_DB } from '../protocol-recovery';
import { SETTLEMENT_DB } from '../settlement-record';
import { LTC_LEDGER_DB, WALLET_SPEND_PROFILE_LOCK, ltcLedgerLatchKey } from '../../../payments/utxo-spend-ledger';
import { ChromeLocalStorage, type PlatformStorage, InMemoryStorage } from '../../../state/platform';
import { canonicalJson } from '../../../state/session-state';
import { validateLtcSpendPlan, archiveLtcLedgerRows } from '../../../payments/utxo-spend-ledger';
import { decodeSpendLedgerBackup, encodeSpendLedgerBackup } from '../../../payments/spend-ledger-backup';
import { NativeRecoveryRefusal, nativeRecoveryLocatorId, nativeRecoveryEnvelopeDigest } from '../protocol-recovery';
import { settlementCaseId, settlementEnvelopeDigest } from '../settlement-record';
import type { NativeRetainedHistory } from '../settlement-backup';
import { NATIVE_SETTLEMENT_BACKUP_ALGORITHM, assertBackupComponentsUnchanged, decodeBackupBody, decodeNativeBackup, encodeBackupBody,
  encodeNativeBackup, serializeBackupEnvelope, validateNativeSettlementBackupBundle } from '../settlement-backup';
import { MAX_NATIVE_SETTLEMENT_BACKUP_BYTES, sameNativeBackupStorageRecord } from '../settlement-backup-format';

const h = (n: number) => n.toString(16).padStart(64, '0');
const enc = new TextEncoder();
const digest = (value: Uint8Array) => bytesToHex(sha256(value));
const jd = (value: unknown) => digest(enc.encode(JSON.stringify(value)));
const cd = (value: unknown) => digest(enc.encode(canonicalJson(value)));
const refused = (error: unknown) => { assert.ok(error instanceof Error); assert.ok(!error.message.includes('PRIVATE_CANARY')); return true; };

/** Synthetic public bindings and opaque child bytes, not a native capsule or a completed backup proof. */
async function fixture(storage: PlatformStorage = new InMemoryStorage()) {
  const ks = new WalletKeystore(storage);
  const password = crypto.randomUUID();
  const wallet = await ks.createWallet({ mnemonic: generateMnemonic(wordlist), password, iterations: 1000 });
  const lc = await ks.captureLtcLedgerCodec(wallet), cc = await ks.captureNativeRecoveryCatalogCodec(wallet);
  const sc = await ks.captureSettlementCodec(wallet), codec = await ks.captureNativeSettlementBackupCodec(wallet);
  const scope = digest(concatBytes(enc.encode('Smirk/native-wallet-scope/v1\0'), hexToBytes(wallet.fingerprint), new Uint8Array([1])));
  const session = h(11), graph = h(12), namespace = digest(concatBytes(enc.encode('Smirk/protocol-vault/async-namespace/v3\0'), hexToBytes(session)));
  const plan = validateLtcSpendPlan({ schema: 1, version: 2, lockTime: 0,
    inputs: [{ txid: h(17), vout: 0, valueAtoms: '1100', ownerScript: '0014' + h(18).slice(0, 40), sequence: 0xfffffffd }],
    outputs: [{ script: '0020' + h(19), valueAtoms: '1000' }], amountAtoms: '1000', feeAtoms: '100', feeRate: 1 });
  const tx = new Transaction({ version: 2, lockTime: 0, allowUnknownOutputs: true });
  tx.addInput({ txid: h(17), index: 0, sequence: 0xfffffffd }); tx.addOutput({ script: hexToBytes(plan.outputs[0]!.script), amount: 1000n });
  const unsignedTxid = bytesToHex(sha256(sha256(tx.unsignedTx)).reverse());
  const authority = { session: h(20), generation: 0, providerGeneration: 0, clientGeneration: 0, url: 'http://127.0.0.1:12345',
    dialect: 'namespaced' as const, fence: h(21), reservationRevision: 1, validUntil: 2000000000000 };
  const association = { ownerScope: h(13), makerApproval: h(14), session, graph, template: h(16), namespace, checkpoint: h(22), checkpointRevision: '1' };
  const protocol = { association, adoptions: [] }, op = h(23), planDigest = jd(plan), history = jd({ authority, protocol });
  const ownerDescriptorJson = JSON.stringify({ schema: 1, kdfVersion: 1, codec: 'owned-offer-v2', network: 'mainnet', role: 'leader', direction: 'ltc-for-wow',
    walletScope32: scope, approvalID32: h(24), approvalCommitment32: h(14), backendIdentity32: settlementBackendIdentity('http://127.0.0.1:12345', 'namespaced'), storeNamespace32: h(13) });
  const descriptor = JSON.stringify({ schema: 1, ownerDescriptorJson,
    session: { walletScope32: scope, scope32: h(25), offerId28: '01'.repeat(28), leaderMessaging33: '02' + h(26), followerMessaging33: '03' + h(27),
      leaderRoute32: h(28), followerRoute32: h(29), deadline: '2000000000' }, publicContextJson: '{}', session32: session, protocolNamespace32: namespace,
    graphDigest32: graph, templateCommitment32: h(16), peerViewCommitment32: h(30), createdCheckpointDigest32: h(22), createdCheckpointRevision: '1',
    sourceV3Digest32: h(31), sourceV3Revision: '1', msg3Digest32: h(32), reservation: { operationId: op, planDigest, authorityHistory: history } });
  const locatorId = nativeRecoveryLocatorId(descriptor);
  const ack = { schema: 1, locatorId, descriptorDigest32: digest(enc.encode(descriptor)), session32: session, protocolNamespace32: namespace,
    graphDigest32: graph, msg3Digest32: h(32), sourceV3Digest32: h(31), operation32: h(33), intent32: h(34), preparedDigest32: h(35),
    checkpointRevision: '2', checkpointDigest32: h(36) };
  const ch = { schema: 1 as const, namespace: cc.namespace, genesis: h(37), revision: 1 };
  const locator = cc.seal({ ...ch, kind: 'locator', id: locatorId, revision: 2, phase: 'Ready', descriptor, descriptorDigest32: ack.descriptorDigest32, prepared: ack });
  const ca = cc.seal({ ...ch, kind: 'anchor', id: 'anchor', fingerprint: wallet.fingerprint });
  const ci = cc.seal({ ...ch, kind: 'index', id: 'index', entries: [{ id: locatorId, descriptorDigest32: ack.descriptorDigest32,
    revision: 2, envelopeDigest32: nativeRecoveryEnvelopeDigest(locator) }] });
  const policy = JSON.stringify({ schema: 1, wowDestination: 'W'.repeat(97), wowMaxFee: '1000', wowFeePerWeight: '100', wowFeeMask: '10', wowRestoreOrigin: '10',
    fundingValidUntil: '2000000000', wowMinConfirmations: 10, ltcLockMinConfirmations: 6, ltcReleaseMarginSeconds: 3600, refundSpendMinConfirmations: 6 });
  const sd = JSON.stringify({ schema: 1, session32: session, graphDigest32: graph, sourceV5Digest32: ack.checkpointDigest32, readyLocatorId: locatorId,
    readyPreparedDigest32: ack.preparedDigest32, settlementNamespace32: h(38), readyAcknowledgementDigest32: jd(ack), reservationOperation32: op,
    planDigest32: planDigest, authorityHistory32: history, backendIdentity32: settlementBackendIdentity('http://127.0.0.1:12345', 'namespaced'), unsignedLockTxid: unsignedTxid, policyJson: policy,
    policyDigest32: digest(enc.encode(policy)), recoveryDescriptorJson: descriptor, recoveryDescriptorDigest32: digest(enc.encode(descriptor)) });
  const caseId = settlementCaseId(sc.namespace, sd), inner = crypto.getRandomValues(new Uint8Array(80));
  const sh = { schema: 1 as const, namespace: sc.namespace, genesis: h(39), revision: 1 };
  const record = sc.seal({ ...sh, kind: 'case', id: caseId, revision: 2, descriptor: sd, phase: 'Ready', capsule: { ciphertextHex: bytesToHex(inner), digest32: digest(inner) } });
  const sa = sc.seal({ ...sh, kind: 'anchor', id: 'anchor', fingerprint: wallet.fingerprint });
  const si = sc.seal({ ...sh, kind: 'index', id: 'index', entries: [{ id: caseId, envelopeDigest32: settlementEnvelopeDigest(record), byteLength: record.ciphertext.length }] });
  const baseState = { schema: 1 as const, namespace: lc.namespace, genesis: h(40), revision: 1, fence: h(41), operations: [{ authority, protocol,
    id: op, state: 'ReservedUnsigned' as const, plan, planDigest, attempted: false, wire: null, txid: null, wireDigest: null }] };
  const {protocol:_protocol,...released}=baseState.operations[0]!;
  const state=archiveLtcLedgerRows({...baseState,operations:[...baseState.operations,{...released,id:h(701),state:'ReleasedBeforeIntent'}]});
  const ledger=encodeSpendLedgerBackup(lc.seal(state));
  const latch = { schema: 1, fingerprint: wallet.fingerprint, namespace: lc.namespace, genesis: state.genesis, state: 'Enrolled' };
  const book = { version: 1, usedReceiveHigh: -1, receiveHigh: 0, changeNext: 0, changeUsedHigh: -1 }, child = crypto.getRandomValues(new Uint8Array(80));
  const bundle = validateNativeSettlementBackupBundle({ schema: 1, kind: 'ready-maker-backup', fingerprint: wallet.fingerprint,
    selected: { caseId, descriptorJson: sd, descriptorDigest32: digest(enc.encode(sd)), locatorId, protocolNamespace32: namespace },
    source: { sourceCommit40: '01'.repeat(20), nativeInputsDigest32: h(42), productWasmDigest32: h(43), productGlueDigest32: h(44), walletWasmDigest32: h(45), algorithmId: NATIVE_SETTLEMENT_BACKUP_ALGORITHM },
    nativeMetadata: { schema: 1, tag: 'leader-settlement', session32: session, graphDigest32: graph, preparationDigest32: h(46), capsuleDigest32: h(47),
      checkpointDigest32: digest(inner), checkpointRevision: '1', unsignedLockTxid: unsignedTxid, fundingReady: false, fundingObserved: false, watchAcknowledged: false,
      messageExpiresAt: { msg4: '2000000000', msg5: '2000000000' }, fundingValidUntil: '2000000000', wowWatchAddress: 'W'.repeat(97), wowRestoreOrigin: '10',
      effects: ['msg4', 'msg5', 'refund', 'refund-spend'].map((kind, n) => ({ kind, digest32: h(50 + n), attempts: 0, state: 'prepared' })) },
    components: { ltc: { namespace32: lc.namespace, ledger,
      latch: { present: true, value: latch, digest32: cd(latch) }, addressBook: { present: true, value: book, digest32: cd(book) } },
      catalog: { namespace32: cc.namespace, anchor: serializeBackupEnvelope(ca), index: serializeBackupEnvelope(ci), locators: [serializeBackupEnvelope(locator)] },
      settlement: { namespace32: sc.namespace, anchor: serializeBackupEnvelope(sa), index: serializeBackupEnvelope(si), cases: [serializeBackupEnvelope(record)] },
      child: { namespace32: namespace, fence: { present: true, value: { version: 1, token32: h(60), state: 'released' } }, record: { present: true, ciphertextHex: bytesToHex(child), digest32: digest(child) } } } });
  return { password, ks, wallet, storage, codec, bundle, lc, state, cc, sc, ca, ci, locator, sa, si, record, child, namespace, locatorId, caseId, close() { codec.close(); ks.lock(); } };
}


/** Synthetic unsigned holds and an optional signed history row exercise restore custody. */
function multiBundle(f:Awaited<ReturnType<typeof fixture>>, includeFundedHistory = false, pending?: 'held'|'released'|'funded'|'wrong-child',preparedOnly=false) {
 const first = f.bundle, original = JSON.parse(first.selected.descriptorJson);
 const makeHistory = (start: number, funded = false) => {
 const recovery = JSON.parse(original.recoveryDescriptorJson);
 const row=structuredClone(f.state.operations[0]!),session=h(start),graph=h(start + 1),operation=h(start + 2);
 const namespace=digest(concatBytes(enc.encode('Smirk/protocol-vault/async-namespace/v3\0'),hexToBytes(session)));
 const privateKey = funded ? secp256k1.utils.randomPrivateKey() : undefined;
 const payment = privateKey ? p2wpkh(secp256k1.getPublicKey(privateKey, true)) : undefined;
 const input = row.plan.inputs[0]!;
 input.txid = h(start + 3);
 if (payment) input.ownerScript = bytesToHex(payment.script);
 row.id = operation;
 row.planDigest = jd(row.plan);
 row.protocol!.association.session=session;row.protocol!.association.graph=graph;row.protocol!.association.namespace=namespace;
 const history=jd({authority:row.authority,protocol:row.protocol});
 recovery.session32=session;recovery.graphDigest32=graph;recovery.protocolNamespace32=namespace;
 recovery.reservation={operationId:operation,planDigest:row.planDigest,authorityHistory:history};
 const recoveryText=JSON.stringify(recovery),locatorId=nativeRecoveryLocatorId(recoveryText),oldLocator=f.cc.open(f.locator);
 if(oldLocator.kind!=='locator'||!oldLocator.prepared)throw Error('fixture');
 const ack={...oldLocator.prepared,locatorId,descriptorDigest32:digest(enc.encode(recoveryText)),session32:session,protocolNamespace32:namespace,
  graphDigest32:graph,preparedDigest32:h(start + 4),checkpointDigest32:pending&&pending!=='wrong-child'?first.components.child.record.digest32:h(start + 5)};
 const locator=f.cc.seal({...oldLocator,id:locatorId,descriptor:recoveryText,descriptorDigest32:ack.descriptorDigest32,prepared:ack});
 const tx = new Transaction({ version: 2, lockTime: 0, allowUnknownOutputs: true });
 tx.addInput({ txid: input.txid, index: input.vout, sequence: input.sequence,
  ...(payment ? { witnessUtxo: { script: payment.script, amount: BigInt(input.valueAtoms) } } : {}) });
 tx.addOutput({script:hexToBytes(row.plan.outputs[0]!.script),amount:BigInt(row.plan.outputs[0]!.valueAtoms)});
 const second={...original,session32:session,graphDigest32:graph,sourceV5Digest32:ack.checkpointDigest32,readyLocatorId:locatorId,
  readyPreparedDigest32:ack.preparedDigest32,readyAcknowledgementDigest32:jd(ack),reservationOperation32:operation,planDigest32:row.planDigest,
  authorityHistory32:history,unsignedLockTxid:bytesToHex(sha256(sha256(tx.unsignedTx)).reverse()),recoveryDescriptorJson:recoveryText,recoveryDescriptorDigest32:digest(enc.encode(recoveryText))};
 const secondText=JSON.stringify(second),caseId=settlementCaseId(f.sc.namespace,secondText),oldRecord=f.sc.open(f.record);
 if(oldRecord.kind!=='case')throw Error('fixture');
 const record=f.sc.seal({...oldRecord,id:caseId,descriptor:secondText,
  ...(pending?{phase:'Pending' as const,revision:1,capsule:null}:{})});
 if(pending==='released')row.state='ReleasedBeforeIntent';
 if (privateKey) {
  try { tx.sign(privateKey); tx.finalize(); }
  finally { privateKey.fill(0); }
  const wire = tx.extract();
  Object.assign(row, { state: 'Submitted', attempted: true, wire: bytesToHex(wire),
   wireDigest: digest(wire), txid: tx.id, funding: { capsuleDigest32: oldRecord.capsule!.digest32,
    authorityHistory32: history, unsignedLockTxid: second.unsignedLockTxid } });
 }
 const child = {...first.components.child, namespace32: namespace};
 return {row, record, locator, child};
 };
 const prior = [makeHistory(101, pending==='funded'), ...(includeFundedHistory ? [makeHistory(111, true)] : [])];
 const oldCatalog=f.cc.open(f.ci);if(oldCatalog.kind!=='index')throw Error('fixture');
 const catalogRows=[f.locator,...prior.map(row=>row.locator)].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 const catalogIndex=f.cc.seal({...oldCatalog,entries:catalogRows.map(v=>{const x=f.cc.open(v);if(x.kind!=='locator')throw Error('fixture');return {id:x.id,descriptorDigest32:x.descriptorDigest32,revision:x.revision,envelopeDigest32:nativeRecoveryEnvelopeDigest(v)};})});
 const caseRows=[f.record,...(preparedOnly?[]:prior.map(row=>row.record))].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0),oldIndex=f.sc.open(f.si);
 if(oldIndex.kind!=='index')throw Error('fixture');
 const settlementIndex=f.sc.seal({...oldIndex,entries:caseRows.map(v=>({id:v.id,envelopeDigest32:settlementEnvelopeDigest(v),byteLength:v.ciphertext.length}))});
 const ledger=encodeSpendLedgerBackup(f.lc.seal({...f.state,operations:[...f.state.operations,...prior.map(row=>row.row)]}));
 return {...first,schema:2 as const,kind:'ready-maker-multicase-backup' as const,components:{...first.components,
  ltc:{...first.components.ltc,ledger},catalog:{...first.components.catalog,index:serializeBackupEnvelope(catalogIndex),locators:catalogRows.map(serializeBackupEnvelope)},
  settlement:{...first.components.settlement,index:serializeBackupEnvelope(settlementIndex),cases:caseRows.map(serializeBackupEnvelope)}},
  children:[first.components.child,...prior.map(row=>row.child)].map(child=>({child,originalChildDigest32:child.record.digest32}))
  .sort((a,b)=>a.child.namespace32<b.child.namespace32?-1:a.child.namespace32>b.child.namespace32?1:0)};
}

/** Inert event model only. It does not establish real Chrome storage, IDB durability or restart. */
function targetModel() {
 const rows = new Map<string, unknown>(), listeners = new Set<(change: Record<string, unknown>, area: string) => void>();
 const databases = new Map<string, Record<string, Array<{ key: unknown; value: unknown }>>>();
 const modes:string[]=[];
 const held = new Set<string>(), waiting: Array<() => void> = [], resets: Array<() => void> = [];
 let writes = 0, adds = 0, hold = false, aborts = 0, missingReadback = false, synchronousSubscribe = false, throwingDetach = false;
 let finalClose: (() => void) | undefined, nextDetach: (() => void) | undefined;
 let holdGet: (() => Promise<void>) | undefined;
 const putGlobal = (name: string, value: unknown) => { const prior = Object.getOwnPropertyDescriptor(globalThis, name); Object.defineProperty(globalThis,name,{configurable:true,value});resets.push(()=>{if(prior)Object.defineProperty(globalThis,name,prior);else Reflect.deleteProperty(globalThis,name);}); };
 const clone = <T>(value: T): T => structuredClone(value);
 const equal = (a: unknown,b: unknown) => canonicalJson(a)===canonicalJson(b);
 const matches = (key: unknown,range: any) => !range || (Array.isArray(range.lower)?Array.isArray(key)&&key[0]===range.lower[0]:typeof key==='string'&&key.startsWith(range.lower));
 const area={async get(keys:string|string[]|null){if(holdGet&&keys==='smirk_keystore_v1')await holdGet();return Object.fromEntries((keys===null?[...rows.keys()]:typeof keys==='string'?[keys]:keys).filter(key=>rows.has(key)).map(key=>[key,JSON.parse(canonicalJson(rows.get(key)))]));},async set(values:Record<string,unknown>){writes++;for(const [key,value]of Object.entries(values))rows.set(key,clone(value));for(const listener of listeners)listener(Object.fromEntries(Object.keys(values).map(key=>[key,{}])),'local');},async remove(){throw Error('Restore must not remove target rows');}};
 const chrome={storage:{local:area,session:area,onChanged:{addListener(fn:any){if(synchronousSubscribe){synchronousSubscribe=false;fn({smirk_keystore_v1:{}},'local');}listeners.add(fn);},removeListener(fn:any){listeners.delete(fn);if(nextDetach){const work=nextDetach;nextDetach=undefined;work();}if(throwingDetach)throw Error('Synthetic detach refusal');}}}};
 putGlobal('localStorage',{length:0});putGlobal('sessionStorage',{length:0});
 putGlobal('navigator',{locks:{async request(name:string,_options:unknown,body:(grant:object|null)=>Promise<unknown>){if(held.has(name))return body(null);held.add(name);try{return await body({});}finally{held.delete(name);}}}});
 putGlobal('IDBKeyRange',{bound(lower:unknown,upper:unknown){return{lower,upper};}});
 putGlobal('indexedDB',{async databases(){return [...databases].map(([name])=>({name,version:1}));},open(name:string){
  const request:any={};setImmediate(()=>{
   const fresh=!databases.has(name), stores=databases.get(name)??{};databases.set(name,stores);
   const names=()=>({length:Object.keys(stores).length,contains:(key:string)=>Object.hasOwn(stores,key)});
   const db:any={version:1,get objectStoreNames(){return names();},close(){if((rows.get('smirk_native_settlement_quarantine_v1') as {state?:string}|undefined)?.state==='imported-awaiting-historical-verification'&&finalClose){const work=finalClose;finalClose=undefined;work();}},createObjectStore(key:string){stores[key]=[];},transaction(_names:unknown,mode:string){
    modes.push(mode);
    const shadow=clone(stores);let pending=0,scheduled=false,aborted=false,terminal=false;const events=new Map<string,Set<()=>void>>();
    const emit=(kind:string)=>{if(terminal||kind==='complete'&&aborted)return;terminal=true;if(kind==='complete'&&mode==='readwrite')for(const [key,value]of Object.entries(shadow))stores[key]=value;tx['on'+kind]?.();for(const fn of events.get(kind)??[])fn();};
    const finish=(kind:string)=>{const action=()=>emit(kind);if(hold)waiting.push(action);else setImmediate(action);};
    const complete=()=>{if(pending||scheduled||aborted)return;scheduled=true;finish('complete');};
    const tx:any={durability:'strict',error:null,addEventListener(kind:string,fn:()=>void){let list=events.get(kind);if(!list)events.set(kind,list=new Set());list.add(fn);},abort(){if(terminal||aborted)return;aborted=true;aborts++;finish('abort');},objectStore(key:string){const data=shadow[key]!;
     const read=(work:()=>unknown)=>{const r:any={};pending++;setImmediate(()=>{if(aborted)return;try{r.result=work();r.onsuccess?.();}catch(error){r.error=error;tx.error=error;tx.onerror?.({target:r});tx.abort();}pending--;complete();});return r;};
     return{keyPath:null,autoIncrement:false,indexNames:{length:0},get(k:unknown){return read(()=>missingReadback?undefined:clone(data.find(row=>equal(row.key,k))?.value));},getKey(k:unknown){return read(()=>clone(data.find(row=>equal(row.key,k))?.key));},getAllKeys(range?:unknown,count?:number){return read(()=>data.filter(row=>matches(row.key,range)).slice(0,count??data.length).map(row=>clone(row.key)));},count(){return read(()=>data.length);},add(value:unknown,k:unknown){adds++;return read(()=>{if(data.some(row=>equal(row.key,k)))throw new DOMException('duplicate','ConstraintError');data.push({key:clone(k),value:clone(value)});return k;});},put(){throw Error('Restore must not put database rows');},openCursor(range?:unknown){const selected=data.filter(row=>matches(row.key,range)).sort((a,b)=>canonicalJson(a.key).localeCompare(canonicalJson(b.key)));const r:any={};let n=0;pending++;const next=()=>setImmediate(()=>{if(aborted)return;const row=selected[n++];r.result=row?{...clone(row),continue:next}:null;r.onsuccess?.();if(!row){pending--;complete();}});next();return r;}};}};return tx;}};
   request.result=db;
   if(fresh){const events=new Map<string,()=>void>();let aborted=false;request.transaction={addEventListener(kind:string,fn:()=>void){events.set(kind,fn);},abort(){aborted=true;}};request.onupgradeneeded?.();if(aborted){events.get('abort')?.();request.error=new DOMException('aborted','AbortError');request.onerror?.();return;}events.get('complete')?.();}
   request.onsuccess?.();
  });return request;
 }});
 return{storage:new ChromeLocalStorage(chrome),rows,databases,held,modes,writes:()=>writes,adds:()=>adds,aborts:()=>aborts,hold(){hold=true;},release(){hold=false;for(const fn of waiting.splice(0))fn();},waiting:()=>waiting.length,missing(){missingReadback=true;},holdGet(work:()=>Promise<void>){holdGet=work;},clearGet(){holdGet=undefined;},notify(){for(const fn of listeners)fn({smirk_keystore_v1:{}},'local');},reenterSubscribe(){synchronousSubscribe=true;},throwDetach(){throwingDetach=true;},listenerCount(){return listeners.size;},onFinalClose(work:()=>void){finalClose=work;},onNextDetach(work:()=>void){nextDetach=work;},restore(){for(const fn of resets.reverse())fn();}};
}
async function staged() {
 const original=await fixture(),archive=original.codec.seal(original.bundle);assert.equal(original.codec.identifyVersion(archive),1);const expected:NativeSettlementRestoreExpected={caseId:original.caseId,descriptorDigest32:original.bundle.selected.descriptorDigest32,source:original.bundle.source,metadataDigest32:cd(original.bundle.nativeMetadata),backendUrl:'http://127.0.0.1:12345',apiStyle:'namespaced'};
 const model=targetModel(),owner=new WalletKeystore(model.storage),abort=new AbortController();
 const target=await owner.stageNativeSettlementRestoreHeader(archive,digest(archive),abort.signal);
 return{original,archive,expected,model,owner,abort,target,async close(){let failure:unknown;try{await owner.closeNativeSettlementRestoreTarget(target);}catch(error){failure=error;}try{await owner.lock();}finally{model.restore();original.close();}if(failure)throw failure;}};
}
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
test('genuine codec-open restore retains exact encrypted authorities and released child in an inert event model',async()=>{
 const f=await staged();try{
  const admission=f.owner.captureNativeUnlockAdmission(f.abort.signal),wallet=await f.owner.unlockForNative(f.original.password,admission);
  await assert.rejects(captureNativeSettlementRestore(f.owner,wallet,f.target,f.archive,f.expected,{}));
  const ref=await f.owner.prepareNativeSettlementRestore(wallet,f.target,f.expected);
  await assert.rejects(restoreNativeSettlement(f.owner,wallet,{...ref}));assert.equal(f.model.adds(),0);
  const importing=restoreNativeSettlement(f.owner,wallet,ref),repeated=assert.rejects(restoreNativeSettlement(f.owner,wallet,ref));
  const result=await importing;await repeated;assert.equal(result.state,'imported-awaiting-historical-verification');
  assert.equal(result.caseId,f.original.caseId);assert.equal(f.model.held.size,0);assert(f.model.adds()>0);
  assert.equal((f.model.rows.get(ltcLedgerLatchKey(wallet.fingerprint)) as {state:string}).state,'Enrolled');
  const ledger=f.model.databases.get(LTC_LEDGER_DB)!.wallets![0]!.value as {revision:number;fence:string};assert.equal(ledger.revision,f.original.state.revision);assert.equal(ledger.fence,f.original.state.fence);
  const fence=f.model.databases.get(PROTOCOL_DB)!.fences![0]!.value as {state:string;token:Uint8Array};assert.equal(fence.state,'released');assert.equal(bytesToHex(fence.token),f.original.bundle.components.child.fence.value.token32);
  assert.deepEqual(f.model.databases.get(PROTOCOL_DB)!.records![0]!.value,f.original.child);
  await assert.rejects(restoreNativeSettlement(f.owner,wallet,ref));
 }finally{await f.close();}
});
test('wrong password permanently closes staged authority and retains the provisional target',async()=>{
 const f=await staged();try{const admission=f.owner.captureNativeUnlockAdmission(f.abort.signal);await assert.rejects(f.owner.unlockForNative(crypto.randomUUID(),admission));assert.equal(f.model.adds(),0);assert(f.model.rows.has('smirk_keystore_v1'));assert(f.model.rows.has('smirk_native_settlement_quarantine_v1'));assert.equal(f.model.held.size,0);await assert.rejects(f.owner.stageNativeSettlementRestoreHeader(f.archive,digest(f.archive),f.abort.signal));}finally{await f.close();}
});
test('a second admission or ordinary unlock cannot bind the staged target',async()=>{
 const f=await staged();try{const admission=f.owner.captureNativeUnlockAdmission(f.abort.signal);assert.throws(()=>f.owner.captureNativeUnlockAdmission(f.abort.signal));await assert.rejects(f.owner.unlockForNative(f.original.password,admission));assert.equal(f.model.adds(),0);}finally{await f.close();}
 const g=await staged();try{const wallet=await g.owner.unlock(g.original.password);await assert.rejects(g.owner.prepareNativeSettlementRestore(wallet,g.target,g.expected));assert.equal(g.model.adds(),0);}finally{await g.close();}
});
test('cancellation retains profile ownership until the actual held unlock read retires',async()=>{
 const f=await staged();let release!:()=>void,entered!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
 try{const admission=f.owner.captureNativeUnlockAdmission(f.abort.signal);f.model.holdGet(async()=>{entered();await gate;});const unlocking=assert.rejects(f.owner.unlockForNative(f.original.password,admission));await started;f.abort.abort();let closed=false;const closing=f.owner.closeNativeSettlementRestoreTarget(f.target).then(()=>{closed=true;});await turn();assert.equal(closed,false);assert(f.model.held.has(WALLET_SPEND_PROFILE_LOCK));f.model.clearGet();release();await unlocking;await closing;assert.equal(f.model.held.size,0);assert.equal(f.model.adds(),0);}finally{release?.();f.model.clearGet();await f.close();}
});
test('header mutation notification is never ignored and wrong expected case cannot import rows',async()=>{
 const f=await staged();try{f.model.notify();const admission=f.owner.captureNativeUnlockAdmission(f.abort.signal),wallet=await f.owner.unlockForNative(f.original.password,admission);await assert.rejects(f.owner.prepareNativeSettlementRestore(wallet,f.target,f.expected));assert.equal(f.model.adds(),0);}finally{await f.close();}
 const g=await staged();try{const admission=g.owner.captureNativeUnlockAdmission(g.abort.signal),wallet=await g.owner.unlockForNative(g.original.password,admission);await assert.rejects(g.owner.prepareNativeSettlementRestore(wallet,g.target,{...g.expected,caseId:h(99)}));assert.equal(g.model.adds(),0);assert.equal(g.model.held.size,0);assert(g.model.rows.has('smirk_keystore_v1'));}finally{await g.close();}
});

async function prepared() { const f=await staged();const admission=f.owner.captureNativeUnlockAdmission(f.abort.signal),wallet=await f.owner.unlockForNative(f.original.password,admission);const ref=await f.owner.prepareNativeSettlementRestore(wallet,f.target,f.expected);return{...f,wallet,ref}; }
async function untilUnit(predicate:()=>boolean){for(let n=0;n<500;n++){if(predicate())return;await turn();}assert.fail('Expected inert native event phase was not reached');}
test('held native abort stays owned until its terminal and partial target is never cleared',async()=>{
 const f=await prepared();let release=false;
 try{f.model.hold();const importing=assert.rejects(restoreNativeSettlement(f.owner,f.wallet,f.ref),error=>error instanceof NativeSettlementRestoreFailure&&error.outcome==='OutcomeUnknown');await untilUnit(()=>f.model.waiting()>0);let closed=false;const closing=f.owner.closeNativeSettlementRestoreTarget(f.target).then(()=>{closed=true;});await turn();assert.equal(closed,false);assert(f.model.held.has(WALLET_SPEND_PROFILE_LOCK));assert(f.model.rows.has('smirk_keystore_v1'));f.model.release();release=true;await importing;await closing;assert(f.model.aborts()>0);assert.equal(f.model.held.size,0);assert(f.model.rows.has('smirk_native_settlement_quarantine_v1'));}
 finally{if(!release)f.model.release();await f.close();}
});
test('applied ledger commit with missing fresh readback is unknown and retained, never healed',async()=>{
 const f=await prepared();try{f.model.missing();await assert.rejects(restoreNativeSettlement(f.owner,f.wallet,f.ref),error=>error instanceof NativeSettlementRestoreFailure&&error.outcome==='OutcomeUnknown');assert.equal(f.model.databases.get(LTC_LEDGER_DB)!.wallets!.length,1);assert.equal((f.model.rows.get('smirk_native_settlement_quarantine_v1') as {state:string}).state,'quarantined');assert.equal(f.model.held.size,0);await assert.rejects(restoreNativeSettlement(f.owner,f.wallet,f.ref));}finally{await f.close();}
});

test('synchronous staging subscription revocation retires its late detach and profile lock',async()=>{
 const original=await fixture(),archive=original.codec.seal(original.bundle),model=targetModel(),owner=new WalletKeystore(model.storage),abort=new AbortController();
 try{model.reenterSubscribe();model.throwDetach();await assert.rejects(owner.stageNativeSettlementRestoreHeader(archive,digest(archive),abort.signal),error=>error instanceof AggregateError);assert.equal(model.listenerCount(),0);assert.equal(model.held.size,0);assert(model.rows.has('smirk_keystore_v1'));assert.equal(model.adds(),0);}finally{await owner.lock();model.restore();original.close();}
});
test('input observer removal failure still retires profile ownership and preserves the actual cleanup cause',async()=>{
 const f=await staged(),cause=new Error('Synthetic input observer retirement failure'),remove=f.abort.signal.removeEventListener.bind(f.abort.signal);
 Object.defineProperty(f.abort.signal,'removeEventListener',{configurable:true,value:(...args:Parameters<AbortSignal['removeEventListener']>)=>{remove(...args);throw cause;}});
 try{await assert.rejects(f.owner.closeNativeSettlementRestoreTarget(f.target),error=>error instanceof AggregateError&&error.errors.includes(cause));assert.equal(f.model.held.size,0);assert.equal(f.model.listenerCount(),0);assert(f.model.rows.has('smirk_keystore_v1'));}finally{await f.close().catch(()=>{});}
});
test('external cancellation during final database cleanup cannot expose imported success',async()=>{
 const f=await prepared();try{f.model.onFinalClose(()=>f.abort.abort());await assert.rejects(restoreNativeSettlement(f.owner,f.wallet,f.ref),error=>error instanceof NativeSettlementRestoreFailure&&error.outcome==='OutcomeUnknown');assert.equal(f.model.held.size,0);assert(f.model.rows.has('smirk_keystore_v1'));}finally{await f.close();}
});
test('an owned archive snapshot cannot be replaced by later mutations of the supplied bytes',async()=>{
 const f=await staged();try{const before=digest(f.archive);f.archive[f.archive.length-1]!^=1;assert.notEqual(digest(f.archive),before);const admission=f.owner.captureNativeUnlockAdmission(f.abort.signal),wallet=await f.owner.unlockForNative(f.original.password,admission);const ref=await f.owner.prepareNativeSettlementRestore(wallet,f.target,f.expected);const result=await restoreNativeSettlement(f.owner,wallet,ref);assert.equal(result.archiveDigest32,before);}finally{await f.close();}
});

test('a reentrant revoke during actual backup-codec cleanup cannot expose a prepared reference',async()=>{
 const f=await staged();try{const admission=f.owner.captureNativeUnlockAdmission(f.abort.signal),wallet=await f.owner.unlockForNative(f.original.password,admission);f.model.onNextDetach(()=>f.abort.abort());await assert.rejects(f.owner.prepareNativeSettlementRestore(wallet,f.target,f.expected));assert.equal(f.model.adds(),0);assert.equal(f.model.held.size,0);}finally{await f.close();}
});
test('unexpected and present-undefined database inventory is never overwritten or healed',async()=>{
 const f=await prepared();try{const raw={key:'foreign',value:undefined};f.model.databases.set(LTC_LEDGER_DB,{wallets:[raw]});await assert.rejects(restoreNativeSettlement(f.owner,f.wallet,f.ref),error=>error instanceof NativeSettlementRestoreFailure);assert.equal(f.model.adds(),0);assert.deepEqual(f.model.databases.get(LTC_LEDGER_DB)!.wallets,[raw]);assert.equal(f.model.held.size,0);}finally{await f.close();}
 const g=await prepared();try{const key=[g.original.cc.namespace,7];g.model.databases.set(NATIVE_RECOVERY_DB,{authority:[{key,value:undefined}],locators:[]});await assert.rejects(restoreNativeSettlement(g.owner,g.wallet,g.ref),error=>error instanceof NativeSettlementRestoreFailure);assert.equal(g.model.databases.get(NATIVE_RECOVERY_DB)!.authority!.length,1);assert.deepEqual(g.model.databases.get(NATIVE_RECOVERY_DB)!.authority![0]!.key,key);assert.equal(g.model.held.size,0);}finally{await g.close();}
});
test('altered authenticated archive ciphertext cannot import any component rows',async()=>{
 const original=await fixture(),archive=original.codec.seal(original.bundle);archive[archive.length-1]!^=1;
 const model=targetModel(),owner=new WalletKeystore(model.storage),abort=new AbortController();let target:Awaited<ReturnType<WalletKeystore['stageNativeSettlementRestoreHeader']>>|undefined;
 try{target=await owner.stageNativeSettlementRestoreHeader(archive,digest(archive),abort.signal);const admission=owner.captureNativeUnlockAdmission(abort.signal),wallet=await owner.unlockForNative(original.password,admission);const expected={caseId:original.caseId,descriptorDigest32:original.bundle.selected.descriptorDigest32,source:original.bundle.source,metadataDigest32:cd(original.bundle.nativeMetadata),backendUrl:'http://127.0.0.1:12345',apiStyle:'namespaced' as const};await assert.rejects(owner.prepareNativeSettlementRestore(wallet,target,expected));assert.equal(model.adds(),0);assert(model.rows.has('smirk_keystore_v1'));assert.equal(model.held.size,0);}finally{if(target)await owner.closeNativeSettlementRestoreTarget(target);await owner.lock();model.restore();original.close();}
});

test('registration-time actual wallet revocation prevents scheduled work and joins target retirement',async()=>{
 const f=await prepared(),original=WalletKeystore.trackNativeSettlementRestoreTarget;let invoked=false;
 WalletKeystore.trackNativeSettlementRestoreTarget=(...args)=>{invoked=true;void f.owner.lock();return original(...args);};
 try{await assert.rejects(restoreNativeSettlement(f.owner,f.wallet,f.ref),error=>error instanceof NativeSettlementRestoreFailure);assert(invoked);assert.equal(f.model.adds(),0);assert.equal(f.model.databases.size,0);assert.equal(f.model.held.size,0);assert(f.model.rows.has('smirk_keystore_v1'));await assert.rejects(restoreNativeSettlement(f.owner,f.wallet,f.ref));}
 finally{WalletKeystore.trackNativeSettlementRestoreTarget=original;await f.close();}
});

test('imported marker cannot be written before the independent final readback retires',async()=>{
 const f=await prepared(),original=ProtocolDatabase.prototype.verifyReleasedFromNativeBackup;let initialPassComplete=false;
 ProtocolDatabase.prototype.verifyReleasedFromNativeBackup=async function(...args){if(initialPassComplete)f.model.hold();const result=await original.apply(this,args);initialPassComplete=true;return result;};
 let released=false;const importing=restoreNativeSettlement(f.owner,f.wallet,f.ref);
 try{await untilUnit(()=>f.model.waiting()>0);const writes=f.model.writes();await assert.rejects(f.owner.completeNativeSettlementRestoreTarget(f.target,f.ref));assert.equal(f.model.writes(),writes);assert.equal((f.model.rows.get('smirk_native_settlement_quarantine_v1') as {state:string}).state,'quarantined');f.model.release();released=true;const result=await importing;assert.equal(result.state,'imported-awaiting-historical-verification');assert.equal((f.model.rows.get('smirk_native_settlement_quarantine_v1') as {state:string}).state,'imported-awaiting-historical-verification');assert.equal(f.model.held.size,0);}
 finally{if(!released)f.model.release();await importing.catch(()=>{});ProtocolDatabase.prototype.verifyReleasedFromNativeBackup=original;await f.close();}
});

/** New actual Keystore and full decrypt over retained inert rows, not a process-restart claim. */
async function restartFixture(){
 const f=await prepared();await restoreNativeSettlement(f.owner,f.wallet,f.ref);await f.owner.lock();
 api.setBaseUrl(f.expected.backendUrl);api.setWalletApiStyle(f.expected.apiStyle);
 const owner=new WalletKeystore(f.model.storage),controller=new AbortController(),admission=owner.captureNativeUnlockAdmission(controller.signal);
 const wallet=await owner.unlockForNative(f.original.password,admission);let readonlyRef:NativeSettlementRestartRef|undefined;
 return{...f,restartOwner:owner,restartWallet:wallet,restartController:controller,
  async capture(expected=f.expected){readonlyRef=await owner.captureNativeSettlementRestart(wallet,f.archive,digest(f.archive),expected,controller.signal);return readonlyRef;},
  async close(){let failure:unknown;try{if(readonlyRef)await closeNativeSettlementRestart(readonlyRef);}catch(error){failure=error;}try{await owner.lock();}finally{await f.close();}if(failure)throw failure;}
 };
}
test('fresh genuine owner authenticates complete readonly rows with a distinct one-use restart ref',async()=>{
 const f=await restartFixture();try{
  const writes=f.model.writes(),adds=f.model.adds(),offset=f.model.modes.length,ref=await f.capture();
  assert.throws(()=>consumeNativeSettlementRestartProbe({...ref},f.restartOwner,f.restartWallet));
  assert.throws(()=>consumeNativeSettlementRestartProbe(f.ref as unknown as NativeSettlementRestartRef,f.restartOwner,f.restartWallet));
  await assert.rejects(WalletKeystore.ltcSpendGateFor(f.restartWallet).restoreNativeBackupRows(f.restartWallet,ref as never));
  const projection=consumeNativeSettlementRestartProbe(ref,f.restartOwner,f.restartWallet);assert.equal(projection.caseId,f.original.caseId);
  for(const field of ['wallet','components','descriptor','root','store'])assert.equal(Object.hasOwn(projection,field),false);
  assert.throws(()=>consumeNativeSettlementRestartProbe(ref,f.restartOwner,f.restartWallet));
  await verifyNativeSettlementRestartRows(ref);await completeNativeSettlementRestart(ref);
  assert.equal(f.model.writes(),writes);assert.equal(f.model.adds(),adds);assert(f.model.modes.slice(offset).every(mode=>mode==='readonly'));
  assert.equal(f.model.held.size,0);assert.equal((f.model.rows.get('smirk_native_settlement_quarantine_v1') as {state:string}).state,'imported-awaiting-historical-verification');
 }finally{await f.close();}
});
test('restart refuses partial, undefined or changed local records without writes or healing',async()=>{
 for(const kind of ['partial-marker','undefined-backend','changed-header'] as const){const f=await restartFixture();try{
  const writes=f.model.writes(),adds=f.model.adds();
  if(kind==='partial-marker')f.model.rows.set('smirk_native_settlement_quarantine_v1',{schema:1,state:'quarantined'});
  else if(kind==='undefined-backend')f.model.rows.set('smirk_backend_v1',undefined);
  else{const header=structuredClone(f.model.rows.get('smirk_keystore_v1')) as {createdAt:number};header.createdAt++;f.model.rows.set('smirk_keystore_v1',header);}
  await assert.rejects(f.capture());assert.equal(f.model.writes(),writes);assert.equal(f.model.adds(),adds);assert.equal(f.model.held.size,0);
 }finally{await f.close();}}
});
test('restart rejects foreign keys, altered capsule ciphertext and released-child drift',async()=>{
 for(const kind of ['foreign-catalog','capsule','child','extra-db'] as const){const f=await restartFixture();try{
  const writes=f.model.writes(),adds=f.model.adds();
  if(kind==='foreign-catalog')f.model.databases.get(NATIVE_RECOVERY_DB)!.locators!.push({key:['foreign',7],value:undefined});
  else if(kind==='capsule'){const value=f.model.databases.get(SETTLEMENT_DB)!.cases![0]!.value as {ciphertext:Uint8Array};value.ciphertext[0]!^=1;}
  else if(kind==='child'){const value=f.model.databases.get(PROTOCOL_DB)!.fences![0]!.value as {state:string};value.state='held';}
  else f.model.databases.set('unowned-database',{foreign:[]});
  await assert.rejects(f.capture());assert.equal(f.model.writes(),writes);assert.equal(f.model.adds(),adds);assert.equal(f.model.held.size,0);
 }finally{await f.close();}}
});
test('restart ready exposure waits for held readonly terminal and cancellation joins that terminal',async()=>{
 const f=await restartFixture();let released=false;try{
  f.model.hold();let ended=false;const pending=assert.rejects(f.capture()).then(()=>{ended=true;});await untilUnit(()=>f.model.waiting()>0);
  f.restartController.abort();await turn();assert.equal(ended,false);assert(f.model.held.has(WALLET_SPEND_PROFILE_LOCK));
  f.model.release();released=true;await pending;assert.equal(f.model.held.size,0);
 }finally{if(!released)f.model.release();await f.close();}
});
test('restart codec cleanup revocation and API A-B-A cannot expose or revive a ready ref',async()=>{
 const f=await restartFixture();try{f.model.onNextDetach(()=>f.restartController.abort());await assert.rejects(f.capture());assert.equal(f.model.held.size,0);}finally{await f.close();}
 const g=await restartFixture();try{const ref=await g.capture(),writes=g.model.writes();api.setBaseUrl('http://127.0.0.1:12346');api.setBaseUrl(g.expected.backendUrl);assert.throws(()=>consumeNativeSettlementRestartProbe(ref,g.restartOwner,g.restartWallet));await closeNativeSettlementRestart(ref);assert.equal(g.model.writes(),writes);assert.equal(g.model.held.size,0);}finally{await g.close();}
});
test('restart completion rechecks independent freshness after its deliberate close',async()=>{
 const f=await restartFixture();try{const ref=await f.capture();consumeNativeSettlementRestartProbe(ref,f.restartOwner,f.restartWallet);await verifyNativeSettlementRestartRows(ref);f.model.onNextDetach(()=>f.restartController.abort());await assert.rejects(completeNativeSettlementRestart(ref));assert.equal(f.model.held.size,0);}finally{await f.close();}
});

test('failed restart lifetime observation permanently revokes the same ready ref',async()=>{
 const f=await restartFixture(),originalNow=Date.now;try{
  const ref=await f.capture(),now=originalNow(),generation=f.restartOwner.captureSessionGeneration();
  Date.now=()=>now+300001;
  assert.throws(()=>consumeNativeSettlementRestartProbe(ref,f.restartOwner,f.restartWallet));
  Date.now=originalNow;
  assert.equal(f.restartOwner.getUnlocked(),f.restartWallet);assert.equal(f.restartOwner.captureSessionGeneration(),generation);
  assert.throws(()=>consumeNativeSettlementRestartProbe(ref,f.restartOwner,f.restartWallet));
  await closeNativeSettlementRestart(ref);assert.equal(f.model.held.size,0);
 }finally{Date.now=originalNow;await f.close();}
});


test('restore storage records ignore key order but reject changed, missing, extra and accessor fields', () => {
  const expected = { schema: 1, state: 'quarantined', archiveDigest32: h(1), caseId: h(2) };
  const reordered = JSON.parse(canonicalJson(expected));
  assert.notDeepEqual(Object.keys(reordered), Object.keys(expected));
  assert.equal(sameNativeBackupStorageRecord(reordered, expected), true);
  for (const key of Object.keys(expected)) {
    const missing = { ...reordered }; delete missing[key];
    assert.equal(sameNativeBackupStorageRecord(missing, expected), false);
    assert.equal(sameNativeBackupStorageRecord({ ...reordered, [key]: 'different' }, expected), false);
  }
  for (const key of ['unexpected', '__proto__']) {
    const extra = { ...reordered }; Object.defineProperty(extra, key, { value: 'different', enumerable: true });
    assert.equal(sameNativeBackupStorageRecord(extra, expected), false);
  }
  let touched = false;
  const accessor = { ...reordered }; Object.defineProperty(accessor, 'state', { enumerable: true, get() { touched = true; throw new Error('PRIVATE_CANARY'); } });
  assert.equal(sameNativeBackupStorageRecord(accessor, expected), false);
  assert.equal(touched, false);
});

test('actual restore rejects extra own Chrome fields including prototype-named properties', async () => {
  for (const extra of ['unexpected', '__proto__']) {
    const f = await prepared(), read = f.model.storage.readPresence.bind(f.model.storage);
    const key = ltcLedgerLatchKey(f.wallet.fingerprint);
    f.model.storage.readPresence = async name => {
      const result = await read(name);
      if (name !== key || !result.present) return result;
      const value = { ...(result.value as Record<string, unknown>) };
      Object.defineProperty(value, extra, { value: 'different', enumerable: true });
      return { present: true, value };
    };
    try {
      await assert.rejects(restoreNativeSettlement(f.owner, f.wallet, f.ref), error => error instanceof NativeSettlementRestoreFailure);
      assert.equal((f.model.rows.get('smirk_native_settlement_quarantine_v1') as {state:string}).state, 'quarantined');
      assert.equal(f.model.held.size, 0);
    } finally { await f.close(); }
  }
});

for(const version of [2,3,4,5])test(version===5?'v5 round-trips an opaque Created child in the encrypted wallet file and keeps the ordinary restore closed':
 `v${version} restores exact ciphertext and distinct unsigned and signed holds without granting funding`,async()=>{
 const original=await fixture();let bundle:any=multiBundle(original, true);
 if(version>=3){
   const btc=await original.ks.captureUtxoLedgerCodec(original.wallet,'btc');
   const sealed=btc.seal({schema:1,genesis:original.state.genesis,revision:1,fence:original.state.fence,asset:'btc',namespace:btc.namespace,operations:[]}),{ciphertext,...header}=sealed;
   const latch={...bundle.components.ltc.latch.value,namespace:btc.namespace};
   const inventory={...bundle.components.ltc,namespace32:btc.namespace,ledger:{...header,ciphertextHex:bytesToHex(ciphertext)},latch:{present:true,value:latch,digest32:cd(latch)}};
   bundle={...bundle,schema:3,kind:'ready-maker-mixed-pair-backup',ledgers:[{asset:'btc',inventory},{asset:'ltc',inventory:bundle.components.ltc}]};
 }
 const ledger = decodeSpendLedgerBackup(bundle.components.ltc.ledger);
 const sourceLedger = original.lc.open(ledger);
 if (version >= 4) {
  const history: NativeRetainedHistory[] = [];
  for (const {ciphertextHex,...header} of bundle.components.settlement.cases) {
   const record = original.sc.open({...header,ciphertext:hexToBytes(ciphertextHex)});
   if (record.kind !== 'case' || record.id === bundle.selected.caseId) continue;
   const descriptor = JSON.parse(record.descriptor);
   const row = sourceLedger.operations.find(item=>item.id===descriptor.reservationOperation32)!;
   if (row.funding) {
    history.push({caseId:record.id,disposition:'confirmed-refund',capsuleDigest32:row.funding.capsuleDigest32,
     fundingWireDigest32:row.wireDigest!,refundSpendTxid32:h(150)});
   } else {
    const input=row.plan.inputs[0]!;
    const tx = new Transaction({version:row.plan.version,lockTime:row.plan.lockTime,allowUnknownOutputs:true});
    tx.addInput({txid:input.txid,index:input.vout,sequence:input.sequence});
    for (const output of row.plan.outputs) tx.addOutput({script:hexToBytes(output.script),amount:BigInt(output.valueAtoms)});
    const {ownerScript,txid,valueAtoms,vout}=input;
    history.push({caseId:record.id,disposition:'retained-unsigned',original:{unsignedLockTxid:descriptor.unsignedLockTxid,
     unsignedLockWireSha256:digest(tx.unsignedTx),originalInputSha256:jd({ownerScript,txid,valueAtoms,vout})}});
   }
  }
  history.sort((a,b)=>a.caseId.localeCompare(b.caseId));
  bundle={...bundle,schema:4,kind:'ready-maker-retained-history-backup',history};
  const unsigned=history.find(row=>row.disposition==='retained-unsigned')!;
  const refunded=history.find(row=>row.disposition==='confirmed-refund')!;
  assert.throws(()=>original.codec.sealMulti({...bundle,history:[refunded]}), /historical_unsigned_proof_required/);
  assert.throws(()=>original.codec.sealMulti({...bundle,history:[{...unsigned,original:{...unsigned.original,originalInputSha256:h(999)}}]}),
   /historical_original_input_mismatch/);
  assert.throws(()=>original.codec.sealMulti({...bundle,history:[{...refunded,fundingWireDigest32:h(999)}]}), /historical_refund_funding_mismatch|historical_unsigned_proof_required/);
  assert.throws(()=>original.codec.sealMulti({...bundle,history:[{...refunded,caseId:bundle.selected.caseId}]}),/history_binding/);
 }

 if(version===5){
  try{
   const {validateNativeSettlementCreatedArchive,inspectNativeSettlementCreatedArchive,encodeNativeSettlementCreatedArchive,
    decodeNativeSettlementCreatedArchive,roundTripNativeCreatedArchiveFile,openNativeCreatedArchiveFile,backupAad}=await import('../settlement-backup');
   const {decryptWithAad}=await import('../../../crypto'),{deriveAppEncryptionKey}=await import('../../../nostr/app-enc');
   const {requireNostrKeySource}=await import('../../../nostr/session-roots'),{hkdf}=await import('@noble/hashes/hkdf');
   const prior=decodeNativeBackup(original.codec.sealMulti(bundle)),fingerprint=original.wallet.fingerprint;
   const app=deriveAppEncryptionKey(requireNostrKeySource(original.wallet),'\0Smirk/internal/native-settlement-backup/v1','BasicSwap/LTC-WOW/mainnet/leader');
   const key=hkdf(sha256,app.privateKey,hexToBytes(fingerprint),enc.encode('Smirk/wallet/BasicSwap/LTC-WOW/mainnet/settlement-backup-key/v1\0'),32);
   try{
    const v4body=decryptWithAad(prior.ciphertext,key,backupAad(prior.header));assert.equal(JSON.parse(new TextDecoder().decode(v4body)).schema,4);v4body.fill(0);
    const operation=structuredClone(sourceLedger.operations.find(row=>row.state==='ReservedUnsigned')!);
    operation.id=h(725);operation.plan.inputs[0]!.txid=h(726);operation.planDigest=jd(operation.plan);
    const session=h(727),namespace=digest(concatBytes(enc.encode('Smirk/reverse-requester-leader/protocol-namespace/v1\0'),hexToBytes(session)));
    const ciphertext=new Uint8Array(75).fill(37),checksum=digest(ciphertext);
    Object.assign(operation.protocol!.association,{session,namespace,checkpoint:checksum,checkpointRevision:'1',graph:h(728)});
    const ledger=original.lc.seal({...sourceLedger,operations:[...sourceLedger.operations,operation]});
    bundle.components.ltc.ledger=encodeSpendLedgerBackup(ledger);
    assert.throws(()=>original.codec.sealMulti(bundle),/missing_protocol_hold/);
    const child={namespace32:namespace,fence:{present:true,value:{version:1,state:'released',token32:h(729)}},
      record:{present:true,ciphertextHex:bytesToHex(ciphertext),digest32:checksum}};
    const input={...bundle,schema:5,kind:'ready-maker-preserved-created-backup',preserved:{
      packetSha256:'b83e6e17011458a493172b6c7abf79822e013984b185f1e72f17cd30b4e8ce81',
      operation32:operation.id,session32:session,graphDigest32:h(728),planDigest32:operation.planDigest,child}};
    const btc=await original.ks.captureUtxoLedgerCodec(original.wallet,'btc');
    const inspect=(candidate:any)=>inspectNativeSettlementCreatedArchive(candidate,{ltc:original.lc,btc},original.cc,original.sc);
    const ready=inspect(input);
    assert.equal(ready.length,bundle.components.settlement.cases.length);assert(!ready.some(row=>row.namespace32===namespace));
    assert.deepEqual(decodeNativeSettlementCreatedArchive(encodeNativeSettlementCreatedArchive(input)),input);
    await assert.rejects(original.codec.preserveCreatedArchive(input),/created_archive_closed/);
    const file=roundTripNativeCreatedArchiveFile(input,fingerprint,prior.header.encryptedKeystoreJson,key,{ltc:original.lc,btc},original.cc,original.sc);
    const readFile=(bytes:Uint8Array)=>openNativeCreatedArchiveFile(bytes,fingerprint,key,{ltc:original.lc,btc},original.cc,original.sc);
    assert.deepEqual(readFile(file),input);
    await assert.rejects(original.codec.openPreservedCreatedFile(file),/created_archive_closed/);
    // Exercise the real cold import and restart stores with a synthetic child. The production
    // native opener stays closed in this test build, so only that read is supplied by the fixture.
    const model=targetModel(),cold=new WalletKeystore(model.storage),signal=new AbortController().signal;
    const capture=cold.captureNativeSettlementBackupCodec.bind(cold);
    cold.captureNativeSettlementBackupCodec=async(wallet)=>{
      const codec=await capture(wallet);
      return {...codec,openPreservedCreatedFile:async(bytes)=>{
        const result=readFile(bytes);
        assert.deepEqual(result.preserved.child,child);
        return result;
      }};
    };
    const expected:NativeSettlementRestoreExpected={caseId:original.caseId,descriptorDigest32:input.selected.descriptorDigest32,
      source:input.source,metadataDigest32:cd(input.nativeMetadata),backendUrl:'http://127.0.0.1:12345',apiStyle:'namespaced'};
    let target:Awaited<ReturnType<WalletKeystore['stageNativeSettlementRestoreHeader']>>|undefined;
    try{
      target=await cold.stageNativeSettlementRestoreHeader(file,digest(file),signal);
      const wallet=await cold.unlockForNative(original.password,cold.captureNativeUnlockAdmission(signal));
      const ref=await cold.prepareCreatedArchiveRehearsal(wallet,target,expected);
      const imported=await restoreNativeSettlement(cold,wallet,ref);
      assert.equal(imported.state,'imported-awaiting-historical-verification');
      const records=model.databases.get(PROTOCOL_DB)!.records!,fences=model.databases.get(PROTOCOL_DB)!.fences!;
      assert.equal(records.length,input.children.length+1);
      assert.deepEqual(records.find(row=>row.key===namespace)?.value,ciphertext);
      assert.equal(fences.find(row=>row.key===namespace)?.value.state,'released');
      assert.deepEqual(model.databases.get(LTC_LEDGER_DB)!.wallets![0]!.value,ledger);
      await cold.closeNativeSettlementRestoreTarget(target);target=undefined;
      api.setBaseUrl(expected.backendUrl);api.setWalletApiStyle(expected.apiStyle);
      const receipt=await cold.reopenCreatedArchiveRehearsal(wallet,file,digest(file),expected,signal);
      assert.equal(receipt.readyCases,input.children.length);assert.equal(receipt.preservedChildren,1);
      assert.equal(receipt.financialAuthority,false);
      assert.equal((model.rows.get('smirk_native_settlement_quarantine_v1') as {state:string}).state,imported.state);
      const revoked=new AbortController(),complete=cold.completeNativeSettlementRestartLease.bind(cold);
      cold.completeNativeSettlementRestartLease=async(lease,ref)=>{
        model.onNextDetach(()=>revoked.abort());
        return complete(lease,ref);
      };
      await assert.rejects(cold.reopenCreatedArchiveRehearsal(wallet,file,digest(file),expected,revoked.signal));
      cold.completeNativeSettlementRestartLease=complete;
      assert(revoked.signal.aborted);assert.equal(model.held.size,0);
      const canceled=new AbortController(),verifyLocal=cold.verifyNativeSettlementRestartLocal.bind(cold);
      let calls=0,readEntered!:()=>void,releaseRead!:()=>void,finished=false;
      const entered=new Promise<void>(resolve=>{readEntered=resolve;});
      const blocked=new Promise<void>(resolve=>{releaseRead=resolve;});
      cold.verifyNativeSettlementRestartLocal=async lease=>{
        if(++calls===3){readEntered();await blocked;}
        return verifyLocal(lease);
      };
      const secondPass=cold.reopenCreatedArchiveRehearsal(wallet,file,digest(file),expected,canceled.signal);
      const rejected=assert.rejects(secondPass).then(()=>{finished=true;});
      try{
        await entered;canceled.abort();await new Promise(resolve=>setImmediate(resolve));
        assert.equal(finished,false);assert(model.held.size>0);
      }finally{releaseRead();await rejected;cold.verifyNativeSettlementRestartLocal=verifyLocal;}
      assert.equal(model.held.size,0);
      records.splice(records.findIndex(row=>row.key===namespace),1);
      await assert.rejects(cold.reopenCreatedArchiveRehearsal(wallet,file,digest(file),expected,signal));
    }finally{if(target)await cold.closeNativeSettlementRestoreTarget(target);await cold.lock();model.restore();}
    const envelope=decodeNativeBackup(file),opened=decryptWithAad(envelope.ciphertext,key,backupAad(envelope.header));
    const restored=decodeNativeSettlementCreatedArchive(opened);opened.fill(0);
    assert.deepEqual(inspect(restored),ready);assert.deepEqual(restored.preserved.child,child);
    assert.deepEqual(restored.components.ltc.ledger,bundle.components.ltc.ledger);
    assert.deepEqual(restored.children,bundle.children);assert.deepEqual(restored.history,bundle.history);
    for(const field of ['operation32','planDigest32','graphDigest32','packetSha256'])assert.throws(()=>inspect({...input,preserved:{...input.preserved,[field]:h(999)}}));
    const otherBytes=Uint8Array.from(ciphertext);otherBytes[0]!^=1;
    const replaced={...child,record:{present:true,ciphertextHex:bytesToHex(otherBytes),digest32:digest(otherBytes)}};
    assert.throws(()=>inspect({...input,preserved:{...input.preserved,child:replaced}}),/created_ledger/);
    assert.throws(()=>inspect({...input,preserved:{...input.preserved,operation32:sourceLedger.operations[0]!.id}}));
    assert.throws(()=>validateNativeSettlementCreatedArchive({...input,preserved:{...input.preserved,child:bundle.children[0].child}}));
    assert.throws(()=>validateNativeSettlementCreatedArchive({...input,preserved:{...input.preserved,child:{...child,
      fence:{present:true,value:{...child.fence.value,state:'held'}}}}}));
    assert.throws(()=>original.codec.openMulti(file));assert.throws(()=>original.codec.identifyVersion(file));
    const altered=Uint8Array.from(file);altered[altered.length-1]!^=1;
    const bad=decodeNativeBackup(altered);assert.throws(()=>decryptWithAad(bad.ciphertext,key,backupAad(bad.header)));
   }finally{app.privateKey.fill(0);key.fill(0);}
  }finally{original.close();}
  return;
 }
 const incomplete = multiBundle(original);
 incomplete.components.ltc.ledger = bundle.components.ltc.ledger;
 assert.throws(() => original.codec.sealMulti(incomplete), /missing_protocol_hold/);
 const overlapping = structuredClone(sourceLedger);
 const reused = overlapping.operations[1]!;
 reused.plan.inputs[0]!.txid = overlapping.operations[0]!.plan.inputs[0]!.txid;
 reused.planDigest = jd(reused.plan);
 assert.throws(() => original.lc.seal(overlapping), /conflicting_holds/);
 const archive=original.codec.sealMulti(bundle);
 assert.equal(original.codec.identifyVersion(archive),version);
 assert.deepEqual(original.codec.openMulti(archive),bundle);
 const expected:NativeSettlementRestoreExpected={caseId:original.caseId,descriptorDigest32:bundle.selected.descriptorDigest32,
  source:bundle.source,metadataDigest32:cd(bundle.nativeMetadata),backendUrl:'http://127.0.0.1:12345',apiStyle:'namespaced'};
 const model=targetModel(),owner=new WalletKeystore(model.storage),abort=new AbortController();let target:Awaited<ReturnType<WalletKeystore['stageNativeSettlementRestoreHeader']>>|undefined;
 try{
  target=await owner.stageNativeSettlementRestoreHeader(archive,digest(archive),abort.signal);
  const admission=owner.captureNativeUnlockAdmission(abort.signal),wallet=await owner.unlockForNative(original.password,admission);
  const ref=await owner.prepareNativeSettlementMultiRestore(wallet,target,expected);
  const result=await restoreNativeSettlement(owner,wallet,ref);
  assert.equal(result.state,'imported-awaiting-historical-verification');
  const store=model.databases.get(PROTOCOL_DB)!;
  assert.equal(store.fences!.length,bundle.children.length);assert.equal(store.records!.length,bundle.children.length);
 const restoredLedger = model.databases.get(LTC_LEDGER_DB)!.wallets![0]!.value as typeof ledger;
 assert.deepEqual(restoredLedger, ledger);
 const targetLedger = await owner.captureLtcLedgerCodec(wallet);
 const restored = targetLedger.open(restoredLedger);
 assert.deepEqual(restored, sourceLedger);
 assert.deepEqual(restored.operations.map(row => row.state), ['ReservedUnsigned', 'ReservedUnsigned', 'Submitted']);
 const inputs = restored.operations.flatMap(row => row.plan.inputs.map(input => `${input.txid}:${input.vout}`));
 assert.equal(new Set(inputs).size, inputs.length);
  assert.deepEqual(store.fences!.map(row=>row.key).sort(),bundle.children.map(row=>row.child.namespace32).sort());
  for(const row of bundle.children){const restored=store.records!.find(entry=>entry.key===row.child.namespace32);assert(restored);
   assert.equal(bytesToHex(restored.value as Uint8Array),row.child.record.ciphertextHex);}
  assert.equal((model.rows.get('smirk_native_settlement_quarantine_v1') as {state:string}).state,'imported-awaiting-historical-verification');
  assert.equal(model.held.size,0);
  if(version>=3){const {utxoLedgerDatabase,utxoLedgerLatchKey}=await import('../../../payments/utxo-spend-ledger');
    assert.ok(model.databases.has(utxoLedgerDatabase('btc')));assert.ok(model.databases.has(utxoLedgerDatabase('ltc')));
    assert.equal((model.rows.get(utxoLedgerLatchKey(wallet.fingerprint,'btc')) as {namespace:string}).namespace,bundle.ledgers[0].inventory.namespace32);}
  await owner.closeNativeSettlementRestoreTarget(target);target=undefined;
  api.setBaseUrl(expected.backendUrl);api.setWalletApiStyle(expected.apiStyle);
  const restart=await owner.captureNativeSettlementMultiRestart(wallet,archive,digest(archive),expected,abort.signal);
  try{
   assert.throws(()=>consumeNativeSettlementRestartProbe(restart,owner,wallet));
   const first=consumeNativeSettlementMultiRestartProbe(restart,owner,wallet);assert(first);
   assert.throws(()=>consumeNativeSettlementMultiRestartProbe(restart,owner,wallet));
   assert.throws(()=>confirmNativeSettlementMultiRestartCase(restart,owner,wallet,{} as never));
   assert.throws(()=>confirmNativeSettlementMultiRestartCase(restart,owner,wallet,{type:'native-retained-history-proof'}));
   assert.throws(()=>confirmNativeSettlementMultiRestartCase(restart,owner,wallet,{type:'native-original-child-proof'}));
   if(version===4)assert.deepEqual(first.history,bundle.history.find((row:NativeRetainedHistory)=>row.caseId===first.caseId));
   await assert.rejects(verifyNativeSettlementRestartRows(restart));
   assert.equal((model.rows.get('smirk_native_settlement_quarantine_v1') as {state:string}).state,'imported-awaiting-historical-verification');
  }finally{await closeNativeSettlementRestart(restart);}
 }finally{if(target)await owner.closeNativeSettlementRestoreTarget(target);await owner.lock();model.restore();original.close();}
});

test('pending history preserves an exact V5 child and held or released rows without granting funding',async()=>{
 const f=await fixture();
 try{
  for(const preparedOnly of [false,true]){
  for(const kind of ['held','released'] as const){
   const bundle=multiBundle(f,false,kind,preparedOnly);
   const archive=f.codec.sealMulti(bundle);
   const reopened=f.codec.openMulti(archive);
   assert.deepEqual(reopened,bundle);
   assert.deepEqual(f.codec.inspectMulti(reopened).map(row=>row.caseId),[f.caseId]);
   assert.equal(reopened.children.length,2);
   assert.equal(reopened.components.settlement.cases.length,preparedOnly?1:2);
   const ledger=f.lc.open(decodeSpendLedgerBackup(reopened.components.ltc.ledger));
   assert.equal(ledger.operations[1]!.state,kind==='held'?'ReservedUnsigned':'ReleasedBeforeIntent');
  }
  assert.throws(()=>f.codec.sealMulti(multiBundle(f,false,'wrong-child',preparedOnly)),/pending_child_digest/);
  assert.throws(()=>f.codec.sealMulti(multiBundle(f,false,'funded',preparedOnly)),/backup_funding_already_started/);
  }
 }finally{f.close();}
});
