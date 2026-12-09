import { api, recentlySpentInputs, WalletKeystore, type UnlockedWallet } from '@smirk/core';
import { admitControlledSend, controlledFeePlanDigest, type DurableSendSink } from '@smirk/core/internal/send-broadcast-checkpoint';
import { concatBytes, hexToBytes } from '@noble/hashes/utils';
import { enterOrdinaryPrivacySpend } from './ordinary-wow-enrollment';
import { authorizeSwapSettlement } from './operation-auth';

interface MakerOutput {
  globalIndex: number;
  publicKey32: string;
  commitment32: string;
  keyImage32: string;
  amount: string;
}
export interface MakerTerms {
  amount: string;
  bitcoinSat: string;
  payout: string;
  walletAddress: string;
}
export type MakerWalletRequest = {kind:'maker-identity'; address:string}
  | {kind:'maker-relay'; address:string; order:string; txid:string; submitted:boolean}
  | {kind:'maker-inventory'; address:string; order:string|null}
  | {kind:'maker-draft'; address:string; order:string; destination:string; amount:string; maximumFee:string; inputs:MakerOutput[]};
export type MakerWalletSigner = (request: MakerWalletRequest) => Promise<Uint8Array>;

const maximumFee = 3_000_000_000n;
const encoder = new TextEncoder();
const positive = (field: string) => /^[1-9][0-9]{0,19}$/.test(field) && BigInt(field) <= 0xffff_ffff_ffff_ffffn;

/** Fixture entry point restricted to a local backend and regtest payout. */
export async function approvePrivateMaker(owner: WalletKeystore, wallet: UnlockedWallet, terms: MakerTerms): Promise<MakerWalletSigner> {
  const url = new URL(api.getBaseUrl());
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol) ||
      url.username || url.password || !terms.payout.startsWith('bcrt1'))
    throw Error('Select the loopback private-chain wallet server and review the offer again.');
  return approveMaker(owner, wallet, terms, 'Regtest');
}

/** The release wallet receives Bitcoin only at its own payout address. */
export async function approveWalletMaker(owner: WalletKeystore, wallet: UnlockedWallet, terms: MakerTerms): Promise<MakerWalletSigner> {
  if (terms.payout !== wallet.addresses.btc) throw Error('Choose the unlocked wallet’s Bitcoin address.');
  return approveMaker(owner, wallet, terms, 'Mainnet');
}

async function approveMaker(owner: WalletKeystore, wallet: UnlockedWallet, terms: MakerTerms, network: 'Mainnet' | 'Regtest'): Promise<MakerWalletSigner> {
  if (!positive(terms.amount) || !positive(terms.bitcoinSat) || terms.walletAddress !== wallet.addresses.xmr)
    throw Error('Review the amounts and the unlocked Monero wallet.');
  const backend = api.getBaseUrl(), generation = api.getBackendGeneration();
  const signal = owner.captureSessionSignal(wallet);
  const current = () => {
    owner.assertUnlockedWallet(wallet);
    if (signal.aborted || backend !== api.getBaseUrl() || generation !== api.getBackendGeneration())
      throw Error('The selected wallet or server changed.');
  };
  current();
  const amount = terms.amount, address = terms.walletAddress;
  await authorizeSwapSettlement(wallet, `Offer ${amount} piconero for ${terms.bitcoinSat} satoshis on ${network}. Bitcoin payout goes to ${terms.payout}. The Monero lock fee is capped at 0.003 XMR.`, signal);
  current();
  let orderId: string | undefined, lockAddress: string | undefined;
  return async request => {
    current();
    if (request.address !== address) throw Error('The offer belongs to a different wallet.');
    if (request.kind === 'maker-identity') return encoder.encode(address);
    if (request.order !== null && (!/^[0-9a-f]{32}$/.test(request.order) || orderId && orderId !== request.order))
      throw Error('The maker order changed.');
    if (request.order !== null) orderId = request.order;
    const gate = WalletKeystore.privacySpendGateFor(wallet, 'xmr');
    const admission = await enterOrdinaryPrivacySpend(wallet, 'xmr', signal);
    try {
      if (request.kind === 'maker-relay') {
        if (!/^[0-9a-f]{64}$/.test(request.txid) || typeof request.submitted !== 'boolean') throw Error('Invalid maker relay receipt.');
        await gate.acknowledgeXmrMakerRelay(admission, request.order, request.txid, amount, request.submitted);
        current();
        return hexToBytes(request.txid);
      }
      const {store} = await import('./singletons');
      const pending = recentlySpentInputs((await store.load()).pendingOutgoing ?? [], 'xmr');
      if (request.kind === 'maker-inventory') {
        const outputs = await gate.inspectXmrMakerInventory(admission, pending, request.order ?? undefined);
        current();
        return encoder.encode(JSON.stringify(outputs));
      }
      if (request.kind !== 'maker-draft' || request.amount !== amount || request.maximumFee !== maximumFee.toString() ||
          !/^[1-9A-HJ-NP-Za-km-z]{95}$/.test(request.destination) || request.destination === address ||
          lockAddress && lockAddress !== request.destination || request.inputs.length > 4096)
        throw Error('The requested Monero lock differs from the approved offer.');
      lockAddress = request.destination;
      const certified = new Map(request.inputs.map(input => [input.keyImage32, input]));
      const operationId = request.order;
      const sink: DurableSendSink = {
        async admit(context) {
          current();
          return {status:'fresh', admissionId:operationId, operationId, contextSha256:context.contextSha256};
        },
        async authorizeFeePlan(_, plan) {
          current();
          if (plan.destination !== lockAddress || plan.amountAtomic !== amount || BigInt(plan.maxFeeAtomic) > maximumFee ||
              !plan.inputIds.every(image => certified.has(image))) throw Error('The Monero funding plan changed.');
          return {status:'authorized', admissionId:operationId, operationId, planSha256:controlledFeePlanDigest(plan)};
        },
        async prepare() { throw Error('The maker host owns the relay checkpoint.'); },
        async recordOutcome() { throw Error('The maker host owns relay reconciliation.'); },
      };
      const controlled = admitControlledSend({mode:'durable-required',review:{
        caseId:network === 'Mainnet' ? 'eigenswap-maker' : 'eigenswap-private-maker', reviewId:operationId, operationId, walletFingerprint:wallet.fingerprint,
        backendUrl:backend, validUntil:Date.now()+90000},sink}, wallet.fingerprint, backend, current,
        {asset:'xmr',sourceAddress:address,destination:request.destination,requestedAmountAtomic:amount,sweep:false});
      await controlled.admit();
      const reference = await gate.reserveXmrMakerDraft(admission, operationId, controlled, pending, maximumFee, async inputs => {
        for (const input of inputs) {
          const verified = certified.get(input.keyImage32);
          if (!verified || verified.publicKey32 !== input.publicKey32 || verified.commitment32 !== input.commitment32 ||
              String(verified.globalIndex) !== input.globalIndex || verified.amount !== input.amount)
            throw Error('The reserved input differs from the verified chain evidence.');
        }
      });
      await gate.prepareAndSignExact(admission, reference);
      let draft: Uint8Array | undefined;
      try {
        await gate.checkpointControlledXmrDraft(admission, reference, controlled, async (txid, wire, proof, fee) => {
          const feeBytes = new Uint8Array(8);
          new DataView(feeBytes.buffer).setBigUint64(0, BigInt(fee));
          draft = concatBytes(hexToBytes(txid), proof, feeBytes, wire);
        });
        current();
        if (!draft) throw Error('The wallet could not restore the signed Monero draft.');
        return draft;
      } catch (error) { draft?.fill(0); throw error; }
    } finally { await admission.close(); }
  };
}
