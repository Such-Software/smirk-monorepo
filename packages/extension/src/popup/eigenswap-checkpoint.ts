import { api, bip84MasterPath, chainProviders, deriveBip84KeyAt, inspectEigenBitcoinGraph, signedEigenBitcoinLocks, readEigenBitcoinCoins, reserveEigenBitcoinLock, recentlySpentInputs, type UnlockedWallet, WalletKeystore } from '@smirk/core';
import { approvedFundingSigner, privateChainBitcoinAddress, privateChainPublicKey } from './eigenswap-funding';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';

export interface SavedEigenTrade {
  version: 1;
  swap_id: string;
  btc_lock_sat: string;
  xmr_lock_piconero: string;
  stage: string;
  terminal: boolean;
  ordinary_execution?:boolean;
  restored_execution?:boolean;
  monitorExpiresAt?:number;
  pendingSweepFeePiconero?:string;
  sweepApprovalId?:string;
  latestSafeReturnHeight?:number;
  latestSafeReturnTime?:number;
  refundBlocksLeft?:number;
  stayAwake?:boolean;
  notices?:string[];
  funding_recovery?: { payout:string; txid:string; network:string; script?:string; spends?:Parameters<typeof inspectEigenBitcoinGraph>[1] };
}

export interface VerifiedEigenFile {
  trade: SavedEigenTrade;
  restore(): Promise<SavedEigenTrade>;
}

type Invoke = (request: Uint8Array) => Promise<unknown>;
export type FolderAction = 'choose' | 'status' | 'disconnect' | 'retry';
export interface EigenFolderStatus { enabled: boolean; needsAttention: boolean }
type FolderInvoke = (action: FolderAction, fingerprint: string) => Promise<unknown>;
let desktopFolder: FolderInvoke | undefined;
let desktopInvoke: Invoke | undefined;
type Resume=(fingerprint:string,id:string,key:number[],sweepApproval?:string)=>Promise<unknown>;
let resumePrivate:Resume|undefined;
export function installEigenResume(resume:Resume){resumePrivate=resume;}

export function installEigenCheckpointReader(invoke: Invoke, folder?: FolderInvoke): void {
  desktopInvoke = invoke;
  desktopFolder = folder;
}

/** Bound to the current, fully unlocked wallet. Only a per-swap recovery key
 * enters native IPC. Browser builds never install the desktop command. */
export function eigenCheckpointReader(owner: WalletKeystore, wallet: UnlockedWallet) {
  const invoke = desktopInvoke;
  const folder = desktopFolder;
  if (!invoke || !wallet.seed || wallet.seed.length !== 64) return undefined;
  const fp = wallet.fingerprint;
  const check = () => {
    owner.assertUnlockedWallet(wallet);
    if (!wallet.seed || wallet.seed.length !== 64 || wallet.fingerprint !== fp
        || bytesToHex(sha256(sha256(wallet.seed))) !== fp) throw Error('Unlock this wallet again to inspect its saved swap.');
    return wallet.seed;
  };
  const limit = 8 + 32 + 16 + 24 + 16 + 4 + 4 * 1024 * 1024;
  const executionLimit = limit + 68 * 1024;
  const idPattern = /^[0-9a-f]{32}$/;
  const call = invoke;
  function recoveryKey(id: string) {
    if (!idPattern.test(id)) throw Error('Invalid swap ID.');
    const walletId = hexToBytes(fp), swap = hexToBytes(id);
    const domain = new TextEncoder().encode('Smirk/eigenswap/checkpoint/v1\0');
    return hkdf(sha256,check(),walletId,concatBytes(domain,swap),32);
  }
  async function inspect(id: string, operation: 1 | 2 | 3 | 4, archive?: Uint8Array): Promise<SavedEigenTrade> {
    if (!idPattern.test(id)) throw Error('Invalid swap ID.');
    const walletId = hexToBytes(fp), swap = hexToBytes(id);
    const key = recoveryKey(id);
    const request = concatBytes(Uint8Array.of(operation), walletId, swap, key, archive ?? new Uint8Array());
    key.fill(0);
    try {
      const result = await call(request); check();
      const trade = result as Partial<SavedEigenTrade> | null;
      if (!trade || trade.version !== 1 || trade.swap_id !== id ||
          (trade.ordinary_execution !== undefined && typeof trade.ordinary_execution !== 'boolean') ||
          (trade.restored_execution !== undefined && typeof trade.restored_execution !== 'boolean') ||
          typeof trade.stage !== 'string' || typeof trade.terminal !== 'boolean' ||
          typeof trade.btc_lock_sat !== 'string' || !/^\d{1,20}$/.test(trade.btc_lock_sat) ||
          typeof trade.xmr_lock_piconero !== 'string' || !/^\d{1,20}$/.test(trade.xmr_lock_piconero)) {
        throw Error('The saved swap could not be verified.');
      }
      if (trade.funding_recovery !== undefined) {
        const ctx=trade.funding_recovery;
        if (!ctx || typeof ctx.payout!=='string' || !/^[1-9A-HJ-NP-Za-km-z]{95}$/.test(ctx.payout) ||
          typeof ctx.txid!=='string' || !/^[0-9a-f]{64}$/.test(ctx.txid) || !['Mainnet','Testnet','Regtest'].includes(ctx.network)) {
          throw Error('The saved execution context could not be verified.');
        }
      }
      return trade as SavedEigenTrade;
    } finally { request.fill(0); }
  }
  async function verify(file: File): Promise<VerifiedEigenFile> {
    check();
    const invalid = 'Choose a Smirk encrypted eigenswap checkpoint.';
    if (file.size > executionLimit || file.size < 100) throw Error(invalid);
    const bytes = new Uint8Array(await file.arrayBuffer());
    check();
    const magic = new TextDecoder().decode(bytes.subarray(0, 8));
    const execution = magic === 'SMIRKEI2';
    if (bytes.length !== file.size || (!execution && (magic !== 'SMIRKEI1' || bytes.length > limit))) {
      throw Error(invalid);
    }
    if (bytesToHex(bytes.subarray(8, 40)) !== fp) {
      throw Error('This checkpoint does not belong to the current wallet.');
    }
    const id = bytesToHex(bytes.subarray(40, 56));
    // The header selects the size bound. Native authentication determines
    // whether this wallet can use the sealed execution record.
    async function open(operation: 2 | 3) {
      const trade = await inspect(id, operation, bytes);
      if (execution !== (trade.ordinary_execution === true) || (execution && !trade.funding_recovery)) {
        throw Error('The saved execution context could not be verified.');
      }
      return trade;
    }
    return { trade: await open(3), restore: () => open(2) };
  }
  async function persistFundingRecovery(id:string, wire:string, expectedTxid:string, refundScript:string, payout:string, context:Uint8Array, archive:Uint8Array, network:0|2) {
      if (!idPattern.test(id) || !/^[0-9a-f]{64}$/.test(expectedTxid) ||
          !/^0014[0-9a-f]{40}$/.test(refundScript) || wire.length>128000 || !/^(?:[0-9a-f]{2})+$/.test(wire) ||
          !/^[1-9A-HJ-NP-Za-km-z]{95}$/.test(payout) || context.length>208 || context.length<81 || archive.length>limit || archive.length<100) throw Error('Invalid funding recovery record.');
      const key=recoveryKey(id);
      const length=new Uint8Array(4);
      new DataView(length.buffer).setUint32(0,wire.length/2);
      const auxLength=new Uint8Array(2);
      new DataView(auxLength.buffer).setUint16(0,context.length);
      // The ordinary wallet is bound to the Bitcoin/Monero mainnet profile.
      const request=concatBytes(Uint8Array.of(5),hexToBytes(fp),hexToBytes(id),key,Uint8Array.of(network),hexToBytes(refundScript),length,hexToBytes(wire),Uint8Array.of(payout.length),new TextEncoder().encode(payout),auxLength,context,archive);
      key.fill(0);
      try {
        const result=await call(request) as {swap_id?:string;txid?:string}|null;
        check();
        if(result?.swap_id!==id || result.txid!==expectedTxid) throw Error('The saved recovery record differs from the approved funding transaction.');
      } finally {request.fill(0);}
    }
  async function recordRelay(id:string,txid:string,operation:6|7) {
    const key=recoveryKey(id);
    const request=concatBytes(Uint8Array.of(operation),hexToBytes(fp),hexToBytes(id),key,hexToBytes(txid));
    key.fill(0);
    try {
      const receipt=await call(request) as {txid?:string;operation?:number};
      check();
      if(receipt?.txid!==txid || receipt.operation!==operation) throw Error('The saved Bitcoin relay state could not be verified.');
    } finally {request.fill(0);}
  }
  let fundingPublic: string | undefined;
  return {
    walletId: fp,
    async privateMakerSigner(terms: import('./eigenswap-maker-funding').MakerTerms) {
      check();
      const {approvePrivateMaker} = await import('./eigenswap-maker-funding');
      return approvePrivateMaker(owner, wallet, terms);
    },
    async approveMakerOffer(id: string, amount: string, bitcoinSat: string) {
      if (!idPattern.test(id)) throw Error('Invalid maker offer ID.');
      check();
      const terms = {amount, bitcoinSat, payout: wallet.addresses.btc, walletAddress: wallet.addresses.xmr};
      const {approveWalletMaker} = await import('./eigenswap-maker-funding');
      const sign = await approveWalletMaker(owner, wallet, terms);
      const domain = new TextEncoder().encode('Smirk/eigenswap/maker-custody/v1\0');
      const custodyKey = hkdf(sha256, check(), hexToBytes(fp), concatBytes(domain, hexToBytes(id)), 32);
      return {terms, sign, custodyKey};
    },
    async availableMoneroFunding() {
      check();
      const {store} = await import('./singletons');
      const gate = WalletKeystore.privacySpendGateFor(wallet, 'xmr');
      const {enterOrdinaryPrivacySpend} = await import('./ordinary-wow-enrollment');
      const admission = await enterOrdinaryPrivacySpend(wallet, 'xmr');
      try {
        const pending = recentlySpentInputs((await store.load()).pendingOutgoing ?? [], 'xmr');
        const inputs = await gate.inspectXmrMakerInventory(admission, pending);
        check();
        return inputs.reduce((total, input) => total + BigInt(input.amount), 0n).toString();
      } finally { await admission.close(); }
    },
    async walletSetupTerms(id:string,signal:AbortSignal,network:'Mainnet'|'Regtest') {
      check();
      const btc=chainProviders.utxo('btc'),xmr=chainProviders.lws('xmr');
      const generation=api.getBackendGeneration();
      const assertCurrent=()=>{
        check();
        if(signal.aborted || generation!==api.getBackendGeneration() || chainProviders.utxo('btc')!==btc || chainProviders.lws('xmr')!==xmr)
          throw Error('The wallet chain selection changed.');
      };
      const options={signal,assertCurrent,timeoutMs:60_000,maxResponseBytes:16384};
      const genesis=network==='Mainnet'?'000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f':'0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206';
      const anchor=await api.getBitcoinHeader(0,options);
      assertCurrent();
      if(anchor.status!==200 || anchor.error || anchor.data?.height!==0 ||
        typeof anchor.data.header!=='string' || !/^[0-9a-f]{160}$/.test(anchor.data.header))
        throw Error('Could not verify the Bitcoin network. Check your server connection.');
      if(bytesToHex(sha256(sha256(hexToBytes(anchor.data.header))).reverse())!==genesis)
        throw Error('The selected Bitcoin backend serves a different chain from this wallet.');
      const [height,monero,fee]=await Promise.all([btc.getHeight(options),xmr.getHeight(options),btc.estimateFee()]);
      assertCurrent();
      const tipHeight=height.data?.height,restoreHeight=monero.data?.height;
      if(height.status!==200 || monero.status!==200 || fee.status!==200 || !tipHeight || !restoreHeight ||
        !Number.isSafeInteger(tipHeight) || !Number.isSafeInteger(restoreHeight) || fee.data?.model!=='rate-estimate' ||
        !fee.data.normal || !Number.isFinite(fee.data.normal) || fee.data.normal<=0) throw Error('The selected wallet nodes have incomplete chain or fee data.');
      const pub=deriveBip84KeyAt(wallet.keys.btc!.accountXpub!,0,0).publicKey;
      const authorizeLock = eigenLockAuthorization(wallet,id,signal,assertCurrent);
      return {fingerprint:fp,id,authorizeLock,checkpointKey:recoveryKey(id),refund:network==='Mainnet'?wallet.addresses.btc:privateChainBitcoinAddress(bytesToHex(pub)),payout:wallet.addresses.xmr,
        returnPath:bip84MasterPath('btc',0,0),tipHeight,restoreHeight,ratePerKvb:Math.ceil(1000*fee.data.normal),assertCurrent};
    },
    async signedLocks(): Promise<Array<{
      id: string; txid: string; state: string; inspect(signal: AbortSignal): Promise<number | undefined>;
    }>> {
      check();
      // Reading a never-funded wallet must not enroll it or create an order.
      const lease = await WalletKeystore.utxoSpendGateFor(wallet, 'btc').enter(wallet);
      try {
        check();
        return signedEigenBitcoinLocks(lease, wallet).map(lock => ({
          id: lock.id, txid: lock.txid, state: lock.state,
          async inspect(signal: AbortSignal) {
            check();
            if (!lock.sameBackend) throw Error('Select the original Bitcoin backend to check this lock.');
            const current = await WalletKeystore.utxoSpendGateFor(wallet, 'btc').enter(wallet, signal);
            try {
              const match = signedEigenBitcoinLocks(current, wallet).find(x =>
                x.id === lock.id && x.txid === lock.txid && x.sameBackend);
              if (!match) throw Error('The Bitcoin lock record changed. Reopen Saved EigenSwaps.');
              const {eigenSetupNetwork} = await import('./eigenswap-setup');
              const network = eigenSetupNetwork();
              if (!network) throw Error('This installation cannot check the Bitcoin network.');
              const rows = await inspectEigenBitcoinGraph(match.script, [{kind:'Lock', txid:match.txid,
                fundingTxid:match.fundingTxid, vout:match.vout}], signal, () => { check(); current.assertCurrent(); }, network);
              check(); current.assertCurrent();
              return rows[0]?.height;
            } finally { await current.close(); }
          },
        }));
      } finally { await lease.close(); }
    },
    async availableBitcoinFunding() {
      check();
      const lease = await WalletKeystore.utxoSpendGateFor(wallet, 'btc').enterForSend(wallet);
      try {
        const {readUtxoScan} = await import('./receive-utxo');
        const scan = await readUtxoScan(wallet,'btc',lease);
        const coins = await readEigenBitcoinCoins(wallet,lease,scan?.refs);
        check();
        return coins.slice(0,25).reduce((sum,c)=>sum+BigInt(c.value),0n).toString();
      } finally {await lease.close();}
    },
    fundingPublicKey: () => { const seed = check(); return fundingPublic ??= privateChainPublicKey(seed); },
    payoutAddresses: () => {
      const seed = check();
      fundingPublic ??= privateChainPublicKey(seed);
      return {btc: privateChainBitcoinAddress(fundingPublic), xmr: wallet.addresses.xmr};
    },
    fundingSigner: (ids: readonly string[], principal: string, cap: string) => approvedFundingSigner(check,ids,principal,cap),
    bindPrivateOrder(ids: readonly string[]) {
      if(ids.length!==3 || new Set(ids).size!==3) throw Error('Request a fresh swap quote.');
      return ids.map(id=>{
        const key=recoveryKey(id);
        try{return bytesToHex(sha256(key));}finally{key.fill(0);}
      });
    },
    async withReservedBitcoinFunding<T>(
      terms: Parameters<typeof reserveEigenBitcoinLock>[3],
      reviewedPayout:string,
      signal: AbortSignal,
      negotiate: (funding: {
        txid:string; unsignedTx:string;
        prevouts: {valueAtoms:string; scriptPubKey:string}[];
        ownershipProofs(): {publicKey:string;signature:string}[];
        commit(expectedTxid:string, finishSetup:(wire:string,txid:string)=>Promise<{archive:Uint8Array;context:Uint8Array}>):Promise<{ok:boolean;txid:string;error?:string}>;
      })=>Promise<T>,
      network:0|2=0,
    ) {
      check();
      const lease=await WalletKeystore.utxoSpendGateFor(wallet, 'btc').enterForSend(wallet, signal, terms.swapId);
      let reservation:Awaited<ReturnType<typeof reserveEigenBitcoinLock>>|undefined;
      let signingStarted=false;
      try {
        const {readUtxoScan}=await import('./receive-utxo');
        const scan=await readUtxoScan(wallet,'btc',lease);
        reservation=await reserveEigenBitcoinLock(wallet,lease,scan?.refs,terms);
        const active=reservation;
        return await negotiate({
          txid:active.txid,unsignedTx:active.unsignedTx,ownershipProofs:active.ownershipProofs,
          prevouts:active.plan.inputs.map(input=>({
            valueAtoms:input.valueAtoms,
            scriptPubKey:input.ownerScript,
          })),
          async commit(expectedTxid,finishSetup) {
            check();lease.assertCurrent();
            if(signal.aborted || expectedTxid!==active.txid) throw Error('The Bitcoin funding review changed.');
            signingStarted=true;
            const result=await active.submitReviewedLock(expectedTxid,async(wire,txid)=>{
              check();lease.assertCurrent();
              const {archive,context}=await finishSetup(wire,txid);
              try {
                check();lease.assertCurrent();
                await persistFundingRecovery(terms.swapId,wire,txid,active.plan.eigenLock!.returnScript,reviewedPayout,context,archive,network);
                await recordRelay(terms.swapId,txid,6);
              } finally {archive.fill(0);context.fill(0);}
            });
            if(result.ok) await recordRelay(terms.swapId,result.txid,7);
            return result;
          }
        });
      } finally {
        try {if(reservation && !signingStarted) await reservation.releaseBeforeIntent();}
        finally {await lease.close();}
      }
    },
    capturePrivateOrder: (id: string) => inspect(id, 4),
    folder: folder && (async (action: FolderAction): Promise<EigenFolderStatus> => {
      check();
      const result = await folder(action, fp); check();
      const status = result as Partial<EigenFolderStatus> | null;
      if (typeof status?.enabled !== 'boolean' || typeof status.needsAttention !== 'boolean') {
        throw Error('The backup folder status could not be checked.');
      }
      return { enabled: status.enabled, needsAttention: status.needsAttention };
    }),
    read: (id: string) => inspect(id, 1),
    async resumeOrdinary(id:string,sweepApproval?:string){
      const resume=resumePrivate;
      if(!resume)throw Error('This installation cannot resume an isolated swap.');
      const before=await inspect(id,1);
      if(before.terminal || !before.ordinary_execution) return before;
      const key=recoveryKey(id);const value=Array.from(key);key.fill(0);
      try{
        const report=await resume(fp,id,value,sweepApproval) as Partial<SavedEigenTrade> | undefined;
        check();
        const saved=await inspect(id,1);
        if(!report || report.swap_id!==id || report.stage!==saved.stage || saved.terminal) return saved;
        if(report.pendingSweepFeePiconero!==undefined){
          if(typeof report.pendingSweepFeePiconero!=='string'||!/^\d{1,20}$/.test(report.pendingSweepFeePiconero)
            ||typeof report.sweepApprovalId!=='string'||!/^[0-9a-f]{64}$/.test(report.sweepApprovalId))throw Error('Invalid withdrawal fee review.');
          saved.pendingSweepFeePiconero=report.pendingSweepFeePiconero;
          saved.sweepApprovalId=report.sweepApprovalId;
        }
        for(const name of ['refundBlocksLeft','latestSafeReturnHeight','latestSafeReturnTime','monitorExpiresAt'] as const){
          const n=report[name];
          if(n!==undefined && Number.isSafeInteger(n) && n>=0 && n<8640000000000) saved[name]=n;
        }
        if(Array.isArray(report.notices))saved.notices=report.notices.filter(n=>typeof n==='string').slice(0,16);
        saved.stayAwake=report.stayAwake===true;
        return saved;
      }
      finally{value.fill(0);}
    },
    async inspectBitcoinGraph(id:string,signal:AbortSignal) {
      const saved=(await inspect(id,1)).funding_recovery;
      if((saved?.network!=='Mainnet' && saved?.network!=='Regtest') || !saved.script || !saved.spends) throw Error('Open a saved swap on a supported Bitcoin network to inspect its transactions.');
      return inspectEigenBitcoinGraph(saved.script,saved.spends,signal,check,saved.network);
    },
    verify,
    async list(): Promise<string[]> {
      check();
      const result = await invoke(concatBytes(Uint8Array.of(0), hexToBytes(fp))); check();
      if (!Array.isArray(result) || !result.every(x => typeof x === 'string' && idPattern.test(x))) throw Error('Saved swaps could not be read.');
      return result as string[];
    },
  };
}
export type EigenCheckpointReader = NonNullable<ReturnType<typeof eigenCheckpointReader>>;

/** Use the same operation policy and wallet lifetime for every Bitcoin lock. */
export function eigenLockAuthorization(
  wallet: UnlockedWallet, id: string, signal: AbortSignal, assertCurrent: () => void,
  load: () => Promise<Pick<typeof import('./operation-auth'), 'authorizeOperation'>> = () => import('./operation-auth'),
) {
  return async function authorizeLock(principal: number, fee: number) {
    const {authorizeOperation} = await load();
    assertCurrent();
    await authorizeOperation('send', wallet,
      'Lock ' + principal + ' sat with a ' + fee + ' sat Bitcoin fee for EigenSwap ' + id.slice(0, 8) + '…', signal);
    assertCurrent();
  };
}
