/**
 * Public, offline component fixture. Only the renderer and setup coordinator
 * are real. No keystore, native bridge, node, swap protocol or transaction.
 */
import { render } from 'preact';
import { applyTheme } from '../../ui/src/themes/apply';
import { defaultTheme } from '../../ui/src/themes/default';
import { EigenQuotePanel, installEigenQuoteReader } from '../../extension/src/popup/eigenswap-quote-panel';
import { installEigenSetup } from '../../extension/src/popup/eigenswap-setup';
import type { EigenCheckpointReader } from '../../extension/src/popup/eigenswap-checkpoint';

const stages = [
  'checking-lock-broadcast', 'awaiting-maker-payment', 'checking-maker-payment',
  'awaiting-maker-redemption', 'preparing-sweep', 'sweep-sent', 'complete',
];
const txid = 'simulation-only';
const demo = {
  // Public test vector from crates/eigenswap-net/src/address.rs and an invalid onion.
  peer: '12D3KooWGRvf7qVQDrNR5nfYD6rKrbgeTi9x8RrbdxbmsPvxL4mw',
  address: '/onion3/' + 'a'.repeat(56) + ':9939',
  available: '5000000', folder: { enabled: true, needsAttention: false }, offline: false,
  stages, higherFloor: false, rateRefused: false, changeFee: false, uncertain: false, savedRequested: false, quotes: 0, setups: 0, commits: 0, polls: 0,
};
Object.assign(window, { demo });
let swapId = '';

installEigenQuoteReader(async (address, peer) => {
  ++demo.quotes;
  if (demo.offline) throw 'eigen-connect-failed';
  if (address !== demo.address || peer !== demo.peer) throw 'eigen-invalid-maker';
  return {
    makerPeer: peer, priceSatPerXmr: '400000', minSat: '100000', maxSat: '2000000', depositRatio: '0.01',
  };
});

// The funding callback waits for approval, which in turn waits for the
// simulated native response. Resolve the response upon the second reply.
installEigenSetup(async (order, handle) => {
  ++demo.setups;
  if (order.address !== demo.address || order.peer !== demo.peer ||
      order.amount !== 1_000_000 || order.minXmr !== 2_500_000_000_000 || order.feeCap !== 500)
    throw Error('Unexpected simulated order.');
  if (demo.rateRefused) throw 'eigen-fee-rate-1000-1063-6378';
  if (demo.higherFloor) throw 'eigen-lock-minimum-612';
  swapId = String(order.id);
  return new Promise((resolve, reject) => {
    void handle({
      action: 'fund', id: swapId, principal: '1000000', makerKey: '', takerKey: '', ratePerKvb: '2500',
    }, async () => {
      void handle({
        action: 'approve', txid, principal: '1000000', xmr: '2500000000000', deposit: '10000',
        fee: demo.changeFee ? '501' : '500', redeemFee: '350', refundFee: '360',
        earlyRefundFee: '350', punishFee: '340',
      }, async () => {
        void handle({ action:'sign', txid },async () => resolve({archive:'',context:''})).catch(reject);
      }).catch(reject);
    }).catch(reject);
  });
}, 'Regtest');

const reader: Pick<EigenCheckpointReader, 'folder' | 'walletSetupTerms' | 'withReservedBitcoinFunding' | 'resumeOrdinary'> = {
  async folder(action) {
    if (action !== 'status') throw Error('Unexpected backup folder change.');
    return demo.folder;
  },
  async walletSetupTerms(id, _signal, network) {
    if (network !== 'Regtest') throw Error('Simulation requires Regtest.');
    return {
      id, checkpointKey: new Uint8Array(), fingerprint: '', payout: '', refund: '', returnPath: '',
      tipHeight: 100, restoreHeight: 10, ratePerKvb: 2500, assertCurrent() {}, async authorizeLock() {},
    };
  },
  async withReservedBitcoinFunding(_terms, _payout, signal, negotiate, network) {
    if (network !== 2) throw Error('Simulation requires Regtest.');
    return negotiate({
      txid, unsignedTx: '', prevouts: [], ownershipProofs: () => [],
      async commit(expected, finish) {
        ++demo.commits;
        if (expected !== txid || signal.aborted) throw Error('Unexpected simulated commitment.');
        await finish('', txid);
        return { ok: !demo.uncertain, txid };
      },
    });
  },
  async resumeOrdinary(id) {
    if (id !== swapId || demo.commits !== 1) throw Error('Unexpected simulated resume.');
    const stage = stages[demo.polls++];
    if (!stage) throw Error('Unexpected polling after completion.');
    return {
      version: 1, swap_id: id, btc_lock_sat: '1000000', xmr_lock_piconero: '2500000000000',
      stage, terminal: stage === 'complete', ordinary_execution: true,
    };
  },
};

applyTheme(defaultTheme);
render(<EigenQuotePanel reader={reader as EigenCheckpointReader} funding={async () => demo.available}
    onSaved={() => { demo.savedRequested = true; }} />,
  document.getElementById('panel')!);
