/** Private BTC/XMR first-use inspection. No current case is selected. */
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex,hexToBytes} from '@noble/hashes/utils';
import {api} from '../../core/src/api';
import type {ApiResponse,BoundedReadOptions} from '../../core/src/api/client';
import type {UtxoListing} from '../../core/src/chain/types';
import {WalletKeystore} from '../../core/src/keystore';
import {deriveNostrIdentity} from '../../core/src/nostr/identity';
import {requireNostrKeySource} from '../../core/src/nostr/session-roots';
import { utxoLedgerDatabase, utxoLedgerLatchKey, WALLET_SPEND_PROFILE_LOCK } from '../../core/src/payments/utxo-spend-ledger';
import { ChromeLocalStorage } from '../../core/src/state/platform';
import {estimateP2wpkhVsize} from '../../core/src/payments/utxo-size';
import {settlementBackendIdentity} from '../../core/src/swaps/basicswap/settlement-runtime';

const pairId='btc-xmr', walletRole='alice';
const spentCase32='a4499dd048c70b92952d7e153fba71844034deedb863c18b00cb1d2cfc351f2f';
const fingerprint='58cbdc9063aecc7e617c2c78b103d0cd93d72a126e460d0d5e154242e6722de3';
const extensionId='bleihakflfjkkellikdlfjkgbcbmcmil';
const backend='https://api.smirk.cash/api/v1';
const principal=100001n, feeCap=10000n;
const digest=(raw:Uint8Array)=>bytesToHex(sha256(raw));
const sha=(value:unknown):value is string=>typeof value==='string'&&/^(?!0{64}$)[0-9a-f]{64}$/.test(value);
function requireValue(ok:unknown,cause:string):asserts ok { if(!ok)throw Error(cause); }

export function requireAliceBtcReadResult<T>(response:ApiResponse<T>, kind:'raw'|'nostr-login'):T {
  // The Nostr login adapter retains HTTP status on errors and returns only
  // transformed data on success. The raw wallet requests retain HTTP status.
  const statusOk=response.status===200||(kind==='nostr-login'&&response.status===undefined);
  requireValue(!response.error&&statusOk&&response.data,'alice-btc-read-refused');
  return response.data;
}

interface Selection {
  readonly case32:string;
  readonly previousLtcRetirementSha256:string;
  readonly baselineSha256:string;
  readonly chainWitnessSha256:string;
  readonly currentInventorySha256:string;
  readonly historicalXmrJoinSha256:string;
  readonly validUntilMs:number;
}
function selectedCase():Readonly<Selection>|null { return null; }

type BtcCandidate=Readonly<{id:string; value:number}>;
export function assessFirstUseFeeTemplate(candidates:readonly BtcCandidate[], fundingFeePerKb:bigint) {
  requireValue(candidates.length>0&&candidates.length<=256&&fundingFeePerKb>0n&&
    fundingFeePerKb<=BigInt(Number.MAX_SAFE_INTEGER),'alice-btc-fee-template');
  requireValue(candidates.every(row=>sha(row.id)&&Number.isSafeInteger(row.value)&&row.value>0)&&
    new Set(candidates.map(row=>row.id)).size===candidates.length,'alice-btc-input-template');
  // The product orders by raw outpoint for equal values. The inspection
  // compares the spend envelope only, so equal-value tie order is immaterial.
  const ordered=[...candidates].sort((left,right)=>right.value-left.value);
  let total=0n, fee=0n, inputCount=0;
  for(const row of ordered){
    total+=BigInt(row.value);
    requireValue(total<=2100000000000000n,'alice-btc-supply');
    inputCount++;
    fee=(BigInt(estimateP2wpkhVsize(inputCount,[43,31]))*fundingFeePerKb+999n)/1000n;
    if(total>=principal+fee){
      const change=total-principal-fee;
      if(change<546n)fee=total-principal;
      requireValue(fee<=feeCap,'alice-btc-fee-cap');
      return Object.freeze({inputCount,feeAtoms:fee.toString(),financialAuthority:false as const});
    }
  }
  throw Error('alice-btc-insufficient-confirmed-unheld');
}

export interface PrivateOwnerEvidence {
  readonly pairId:string;
  readonly walletRole:string;
  readonly case32:string;
  readonly previousLtcRetirementSha256:string;
  readonly baseline:Uint8Array;
  readonly chainWitness:Uint8Array;
  readonly currentInventory:Uint8Array;
  readonly historicalXmrJoin:Uint8Array;
}
export function readHistoricalAliceXmrJoin(raw:Uint8Array, expectedSha256:string) {
  requireValue(raw.length>0&&raw.length<=4096&&sha(expectedSha256)&&digest(raw)===expectedSha256,
    'alice-xmr-historical-join-digest');
  const row=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  requireValue(row&&Object.getPrototypeOf(row)===Object.prototype&&row.schema===1&&
    row.kind==='alice-r4-historical-xmr-configured-backend-join'&&row.walletFingerprint===fingerprint&&
    row.currentXmrOwnerVerified===false&&row.financialAuthority===false&&
    sha(row.historicalXmrAddressSha256)&&sha(row.historicalXmrWitnessSha256)&&sha(row.backendIdentity32)&&
    sha(row.nativeReceiptSha256)&&sha(row.nativeLockedReceiptSha256)&&sha(row.r4ReceiptSha256),
    'alice-xmr-historical-join-scope');
  return Object.freeze({xmrAddressSha256:row.historicalXmrAddressSha256 as string,
    backendIdentity32:row.backendIdentity32 as string});
}

export function matchAliceXmrIdentity(address: string, backendUrl: string, apiStyle: string,
  historical:ReturnType<typeof readHistoricalAliceXmrJoin>) {
  requireValue(typeof address==='string'&&/^4[1-9A-HJ-NP-Za-km-z]{94}$/.test(address),
    'alice-xmr-primary-address-shape');
  const xmrAddressSha256=digest(new TextEncoder().encode(address));
  const backendIdentity32=settlementBackendIdentity(backendUrl,apiStyle);
  requireValue(xmrAddressSha256===historical.xmrAddressSha256&&backendIdentity32===historical.backendIdentity32,
    'alice-xmr-historical-identity-changed');
  return Object.freeze({xmrAddressSha256,backendIdentity32});
}

function chainReceipt(bytes:Uint8Array, topUp:boolean) {
  const row=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  requireValue(row?.schema===1&&row.kind==='alice-owned-btc-chain-watch'&&row.network==='bitcoin-mainnet'&&
    row.financialAuthority===false&&row.newOnly===topUp&&
    Number.isSafeInteger(row.minConfirmations)&&row.minConfirmations>0&&
    Number.isSafeInteger(row.eligibleUnspentCount)&&row.eligibleUnspentCount>0&&
    Number.isSafeInteger(row.eligibleAggregateSats)&&row.eligibleAggregateSats>0&&
    Number.isSafeInteger(row.tipHeight)&&row.tipHeight>0&&sha(row.addressSha256)&&sha(row.tipSha256)&&
    sha(row.publicProofSha256)&&row.chainGenesis==='000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f'&&
    row.minConfirmations===1&&row.currentUnconfirmedUnspentCount===0&&row.immatureCoinbaseCount===0&&
    row.transaction===null&&row.txidSha256===null&&
    Array.isArray(row.currentOutpointDigests)&&row.currentOutpointDigests.length<=256&&
    row.currentOutpointDigests.every(sha)&&new Set(row.currentOutpointDigests).size===row.currentOutpointDigests.length,
    'alice-btc-confirmed-first-party-witness');
  requireValue(row.currentConfirmedUnspentCount===row.currentOutpointDigests.length&&
    (topUp?row.eligibleUnspentCount===1&&row.eligibleAggregateSats===100000:
      row.eligibleUnspentCount===row.currentConfirmedUnspentCount),'alice-btc-chain-inventory');
  return row as {tipHeight:number;tipSha256:string;addressSha256:string;publicProofSha256:string;eligibleAggregateSats:number;
    eligibleUnspentCount:number;currentOutpointDigests:string[]};
}
export function matchFirstUseChainInventory(baseline:Uint8Array,newOutput:Uint8Array,fullInventory:Uint8Array) {
  const old=chainReceipt(baseline,false),topUp=chainReceipt(newOutput,true),full=chainReceipt(fullInventory,false);
  requireValue(old.addressSha256===full.addressSha256&&topUp.addressSha256===full.addressSha256&&
    old.publicProofSha256===full.publicProofSha256&&topUp.publicProofSha256===full.publicProofSha256&&
    old.tipHeight<full.tipHeight&&topUp.tipHeight===full.tipHeight&&topUp.tipSha256===full.tipSha256&&
    JSON.stringify(topUp.currentOutpointDigests)===JSON.stringify(full.currentOutpointDigests)&&
    old.currentOutpointDigests.every(id=>full.currentOutpointDigests.includes(id))&&
    old.eligibleUnspentCount+topUp.eligibleUnspentCount===full.eligibleUnspentCount&&
    old.eligibleAggregateSats+topUp.eligibleAggregateSats===full.eligibleAggregateSats&&
    BigInt(full.eligibleAggregateSats)>=principal+feeCap,'alice-btc-first-party-receipts-differ');
  return full;
}

function outpointDigest(txid:string,vout:number):string {
  requireValue(sha(txid)&&Number.isSafeInteger(vout)&&vout>=0&&vout<=0xffffffff,'alice-btc-outpoint');
  const bytes=new Uint8Array(36);
  bytes.set(hexToBytes(txid));
  new DataView(bytes.buffer).setUint32(32,vout);
  return digest(bytes);
}

/** A new block can arrive after the owned witness. The full live listing must
 * still have exactly those previously confirmed outputs at one stable height. */
export function verifyFirstUseLiveBtcListing(chain:ReturnType<typeof matchFirstUseChainInventory>,
  listing:UtxoListing, address:string, heightBefore:number, heightAfter:number):number {
  requireValue(Number.isSafeInteger(heightBefore)&&heightBefore>=chain.tipHeight&&heightAfter===heightBefore&&
    listing.asset==='btc'&&listing.address===address&&Array.isArray(listing.utxos)&&
    listing.utxos.length===chain.eligibleUnspentCount,'alice-btc-listing-scope');
  const confirmed=listing.utxos.map(row=>{
    requireValue(Number.isSafeInteger(row.height)&&row.height>0&&row.height<=heightAfter&&
      Number.isSafeInteger(row.value)&&row.value>0&&(row.address===undefined||row.address===listing.address),
      'alice-btc-listing-output');
    return {id:outpointDigest(row.txid,row.vout),value:row.value};
  });
  const corroborated=new Set(chain.currentOutpointDigests);
  requireValue(new Set(confirmed.map(row=>row.id)).size===confirmed.length&&
    confirmed.every(row=>corroborated.has(row.id))&&
    confirmed.reduce((total,row)=>total+BigInt(row.value),0n)===BigInt(chain.eligibleAggregateSats),
    'alice-btc-first-party-outpoints-changed');
  return confirmed.length;
}

export { WalletKeystore as AliceBtcFirstUseKeystore };
export function privateAliceBtcLockedFingerprint():string {
  const selected=selectedCase();
  requireValue(selected,'alice-btc-first-use-closed');
  requireValue(selected.case32!==spentCase32&&sha(selected.historicalXmrJoinSha256)&&
    window.top===window&&location.href===`chrome-extension://${extensionId}/popup.html`&&
    Number.isSafeInteger(selected.validUntilMs)&&Date.now()<selected.validUntilMs,'alice-btc-first-use-origin');
  return fingerprint;
}

export function validatePrivateAliceBtcEvidence(evidence:PrivateOwnerEvidence) {
  const selected=selectedCase();
  requireValue(selected,'alice-btc-first-use-closed');
  requireValue(evidence.pairId===pairId&&evidence.walletRole===walletRole&&evidence.case32===selected.case32&&
    selected.case32!==spentCase32&&
    evidence.previousLtcRetirementSha256===selected.previousLtcRetirementSha256&&
    sha(selected.case32)&&sha(selected.previousLtcRetirementSha256)&&evidence.chainWitness.length<=32768&&
    evidence.baseline.length<=32768&&digest(evidence.baseline)===selected.baselineSha256&&
    digest(evidence.chainWitness)===selected.chainWitnessSha256&&evidence.currentInventory.length<=32768&&
    digest(evidence.currentInventory)===selected.currentInventorySha256,
    'alice-btc-first-use-review');
  const chain=matchFirstUseChainInventory(evidence.baseline,evidence.chainWitness,evidence.currentInventory);
  const historical=readHistoricalAliceXmrJoin(evidence.historicalXmrJoin,selected.historicalXmrJoinSha256);
  return {chain,selected,historical};
}

/** Use only inside the owned diagnostic frame. Creates no ledger or reservation. */
export async function readAliceBtcFirstUse(owner:WalletKeystore, evidence:PrivateOwnerEvidence,
  stop:AbortSignal, requireOwnedFrame:()=>void) {
  const {chain,selected,historical}=validatePrivateAliceBtcEvidence(evidence);
  const wallet=owner.getUnlocked();
  const generation=owner.captureSessionGeneration(), epoch=api.getBackendGeneration();
  const signal=AbortSignal.any([stop,owner.captureSessionSignal(wallet),AbortSignal.timeout(30_000)]);
  const current=()=>{
    signal.throwIfAborted();
    requireOwnedFrame();
    owner.assertUnlockedWallet(wallet);
    requireValue(owner.getUnlocked()===wallet&&wallet.fingerprint===fingerprint&&owner.captureSessionGeneration()===generation&&
      window.top===window&&location.href===`chrome-extension://${extensionId}/popup.html`&&
      Number.isSafeInteger(selected.validUntilMs)&&Date.now()<selected.validUntilMs&&
      api.getBackendGeneration()===epoch&&api.getBaseUrl()===backend&&api.getWalletApiStyle()==='namespaced'&&
      api.getAccessToken()===null,'alice-btc-first-use-owner');
  };
  current();
  requireValue(digest(new TextEncoder().encode(wallet.addresses.btc))===chain.addressSha256,'alice-btc-first-use-primary');
  const xmrIdentity=()=>matchAliceXmrIdentity(wallet.addresses.xmr,api.getBaseUrl(),api.getWalletApiStyle(),historical);
  xmrIdentity();
  // The existing snapshot API requires an already installed ledger. This first
  // use proof admits only actual absence, without opening IndexedDB or installing.
  const assertAbsent=async()=>{
    current();
    const [marker,databases]=await Promise.all([
      new ChromeLocalStorage().readPresence(utxoLedgerLatchKey(wallet.fingerprint,'btc')),
      indexedDB.databases(),
    ]);
    current();
    requireValue(marker.present===false&&databases.length<=64&&
      databases.every(row=>typeof row.name==='string'&&row.name!==utxoLedgerDatabase('btc')),
      'alice-btc-ledger-no-longer-absent');
  };
  requireValue(navigator.locks&&typeof indexedDB.databases==='function','alice-btc-ledger-observation-unavailable');
  return navigator.locks.request(WALLET_SPEND_PROFILE_LOCK,{mode:'exclusive',ifAvailable:true},async lock=>{
    requireValue(lock,'alice-btc-ledger-observation-busy');
    const pending:Promise<void>[]=[];
    const assertCurrent=current;
    const read=async <T>(invoke:(scope:BoundedReadOptions)=>Promise<ApiResponse<T>>,maxResponseBytes:number,
      kind:'raw'|'nostr-login'='raw'):Promise<T>=>{
      assertCurrent();
      const index=pending.length;
      const response=await invoke({signal,maxResponseBytes,timeoutMs:8000,assertCurrent,
        trackTerminal(terminal){pending.push(terminal);void terminal.catch(()=>{});}});
      requireValue(pending.length===index+1,'alice-btc-read-terminal-unbound');
      await pending[index];
      assertCurrent();
      return requireAliceBtcReadResult(response,kind);
    };
    let result;
    try{
      await assertAbsent();
      assertCurrent();
      const identity=deriveNostrIdentity(requireNostrKeySource(wallet),0);
      const headers=await (async()=>{
        try{
          const session=await read(scope=>api.nostrLogin(identity,scope),16384,'nostr-login');
          requireValue('isNew' in session&&session.isNew===false&&session.user&&'nostrPubkey' in session.user&&
            session.user.nostrPubkey===identity.pubkeyHex&&typeof session.user.id==='string'&&
            /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(session.user.id)&&
            typeof session.accessToken==='string'&&session.accessToken.length>0&&session.accessToken.length<=8192,
            'alice-btc-existing-login');
          return {Authorization:`Bearer ${session.accessToken}`};
        }finally{identity.privateKey.fill(0);}
      })();
      const transport={headers,redirect:'error',credentials:'omit',cache:'no-store'} as const;
      const height=()=>read(scope=>api.request<{btc:number}>('/wallet/heights',{...transport,method:'GET',boundedRead:scope}),16384);
      const before=(await height()).btc;
      requireValue(Number.isSafeInteger(before)&&before>=chain.tipHeight,'alice-btc-live-height-before-witness');
      const listing=await read(scope=>api.request<UtxoListing>('/wallet/utxo/utxos',{...transport,method:'POST',
        body:JSON.stringify({asset:'btc',address:wallet.addresses.btc}),boundedRead:scope}),256*1024);
      const after=(await height()).btc;
      const confirmedCount=verifyFirstUseLiveBtcListing(chain,listing,wallet.addresses.btc,before,after);
      await assertAbsent();
      result={availableAtoms:String(chain.eligibleAggregateSats),confirmedUnheldInputCount:confirmedCount};
    }finally{
      const terminals=await Promise.allSettled(pending);
      requireValue(terminals.every(row=>row.status==='fulfilled'),'alice-btc-read-retirement');
    }
    current();
    return Object.freeze({schema:2,kind:'alice-btc-xmr-current-owner-digests',pairId,walletRole,case32:selected.case32,
      ...result,ledger:'absent' as const,...xmrIdentity(),historicalXmrJoinSha256:selected.historicalXmrJoinSha256,
      currentXmrOwnerVerified:true as const,financialAuthority:false as const});
  });
}
