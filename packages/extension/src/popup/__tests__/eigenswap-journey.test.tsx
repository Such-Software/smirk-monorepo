import assert from 'node:assert/strict';
import test from 'node:test';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { buttonsByText, byTestId, click, installMiniDom, miniDocument, type MiniElement } from '../../../../ui/src/components/__tests__/mini-dom';
import type { EigenCheckpointReader, SavedEigenTrade } from '../eigenswap-checkpoint';
import { depositNotice, eigenEstimate, quoteError, setupError } from '../eigenswap-quote-panel';
import { EigenProgress, EigenReview, lockCostRate } from '../eigenswap-journey';
import { EigenRecoveryPanel } from '../eigenswap-recovery-panel';

const quote = {makerPeer:'maker', priceSatPerXmr:'300000', minSat:'10000', maxSat:'100000000', depositRatio:'0.01'};

test('setup distinguishes connection, funding and possible input proof disclosure without promising a safe retry', () => {
  assert.match(quoteError('eigen-connect-failed'), /connect.*Tor/);
  assert.match(quoteError('eigen-quote-failed'), /Connected.*no quote/);
  assert.match(setupError('tor-not-ready'), /Wait for Tor/);
  assert.match(setupError('eigen-chain-source-unavailable'), /wallet server/);
  assert.match(setupError('eigen-chain-profile-mismatch'), /network/);
  assert.match(setupError('eigenswap-setup-id-unavailable'), /swap ID/);
  assert.match(setupError('eigen-invalid-order'), /No input proofs/);
  for (const reason of ['price', 'fees', 'expired', 'stream', 'validation']) {
    assert.match(setupError('eigen-setup-' + reason), /no input proofs|before input proofs/i);
  }
  assert.match(setupError('eigen-funding-refused'), /Bitcoin inputs/);
  for (const reason of ['eigen-refused-after-proofs', 'eigen-stream-after-proofs', 'eigen-setup-aborted']) {
    assert.match(setupError(reason), /may have received/);
    assert.doesNotMatch(setupError(reason), /try again|no input proofs/i);
  }
  assert.match(setupError('eigen-commit-unconfirmed'), /No Bitcoin lock was signed/);
  assert.match(setupError('eigen-setup-refused'), /Saved EigenSwaps/);
  assert.doesNotMatch(setupError('untrusted text'), /untrusted text/);
});

test('fee notices preserve exact units and reject malformed values', () => {
  assert.match(setupError('eigen-fee-rate-1-1000-3000'), /0\.001 sat\/vB/);
  assert.match(setupError('eigen-fee-rate-18446744073709551615-1000-3000'), /18446744073709551\.615 sat\/vB/);
  for (const bad of ['eigen-fee-rate-1-2-3-private', 'eigen-fee-path-123-secret', 'eigen-fee-rate-0-1-' + '9'.repeat(21)]) {
    assert.match(setupError(bad), /Saved EigenSwaps/);
    assert.doesNotMatch(setupError(bad), /private|secret|No input proofs/);
  }
});

const saved: SavedEigenTrade = {
  version: 1, swap_id: 'ab'.repeat(16), stage:'checking-lock-broadcast', terminal:false, ordinary_execution:true,
  btc_lock_sat:'1000000', xmr_lock_piconero:'2500000000000',
};

test('BTC decimal preview matches the coordinator integer floor and rejects out-of-range amounts and fractional fees', () => {
  assert.match(depositNotice('0.01'), /1%/);
  assert.match(depositNotice('0.000001'), /0\.0001%/);
  assert.match(depositNotice('0'), /No deposit/);
  const estimate = eigenEstimate(quote, '0.01000001', '500');
  assert.equal(estimate.issue, '');
  assert.equal(estimate.total, 1000501n);
  assert.equal(estimate.principal, 1000001n);
  assert.equal(estimate.xmr, 3333336666666n);
  for (const amount of ['0', '0.00009999', '0.010000001', '1.01', '1e-2', '-1']) assert.ok(eigenEstimate(quote, amount, '1').issue);
  for (const fee of ['0', '0.5', '1e4', '-1', '', '9007199254740992']) assert.ok(eigenEstimate(quote, '0.1', fee).issue);
});

test('the lock fee preview rejects impossible drafts before requesting wallet inputs', () => {
  const tiny = { ...quote, minSat: '1' };
  assert.match(eigenEstimate(quote, '0.0002', '310').issue, /at least 500 sat/);
  assert.equal(eigenEstimate(quote, '0.0002', '500').issue, '');
  assert.match(eigenEstimate(tiny, '0.00000546', '500').issue, /547 sat/);
  assert.match(eigenEstimate(tiny, '0.00000547', '54').issue, /55 sat/);
  assert.equal(eigenEstimate(tiny, '0.00000547', '55').issue, '');
});

test('final review shows total without double-counting the deposit or alternate path fees and uses the installed network', () => {
  const teardown = installMiniDom();
  const root = miniDocument.createElement('div');
  const answers: boolean[] = [];
  try {
    for (const network of ['Mainnet', 'Regtest'] as const) {
      act(() => render(h(EigenReview, {
        network, maker: 'maker identity', decide: answer => answers.push(answer),
        terms:{action:'approve', txid:'simulation', principal:'1000000', xmr:'2500000000000', deposit:'10000',
          fee:'500', redeemFee:'350', refundFee:'360', earlyRefundFee:'340', punishFee:'330'},
      }), root as unknown as Element));
      assert.match(root.textContent, /0.010005 BTC/);
      assert.match(root.textContent, /2.5 XMR/);
      assert.match(root.textContent, /400,200 sat per XMR/);
      assert.ok(root.textContent.includes(network));
      assert.ok(root.textContent.includes('maker identity'));
      assert.ok(root.textContent.includes(network === 'Mainnet' ? '30 Bitcoin blocks' : '106 Bitcoin blocks'));
      for (const fee of [350,360,340,330,500,10000]) assert.ok(root.textContent.includes(fee.toLocaleString('en-US') + ' sat'));
    }
    assert.deepEqual(answers, []);
    click(byTestId(root, 'eigen-decline')!);
    assert.deepEqual(answers, [false]);
  } finally { render(null, root as unknown as Element); teardown(); }
});

test('a terminal snapshot is not proof of payout and a partial refund is never shown as final', () => {
  const teardown = installMiniDom();
  const root = miniDocument.createElement('div');
  try {
    for (const [stage, terminal, label] of [
      ['checking-maker-payment',false,'Verifying'], ['cancel-due',false,'cancellation is due'],
      ['partial-refund-sent',false,'Waiting for partial refund'], ['refunded',true,'Bitcoin refund confirmed'],
      ['punished',false,'Bitcoin lost'], ['future-stage',true,'Unknown swap stage'], ['complete',true,'XMR payout confirmed'],
    ] as const) {
      act(() => render(h(EigenProgress, {trade:{...saved, stage, terminal}}), root as unknown as Element));
      assert.ok(root.textContent.includes(label));
      assert.equal(root.textContent.includes('XMR payout confirmed'), stage === 'complete');
      assert.equal(!!byTestId(root, 'eigen-receipt'), terminal);
    }
  } finally { render(null, root as unknown as Element); teardown(); }
});

function dispatch(element: MiniElement, type: string) {
  for (const [name, handlers] of element.listeners) {
    if (name.toLowerCase() !== type) continue;
    for (const handler of handlers) handler.call(element, {type:name, currentTarget:element, target:element,
      defaultPrevented:false, preventDefault(){}, stopPropagation(){}});
  }
}

test('backup inspection is read-only even for an executable trade and a late poll cannot replace the preview', async () => {
  const teardown = installMiniDom();
  const root = miniDocument.createElement('div');
  const calls: string[] = [];
  const preview = {...saved, stage:'awaiting-cancel'};
  let release!: (trade: SavedEigenTrade) => void;
  const reader = {
    walletId:'fixture',
    async list() { return [saved.swap_id]; },
    async read() { return saved; },
    async verify() { return {trade:preview, restore:async () => { calls.push('restore'); return preview; }}; },
    async resumeOrdinary() {
      calls.push('resume');
      if (calls.length === 1) return new Promise<SavedEigenTrade>(resolve => { release = resolve; });
      return {...saved, stage:'refunded', terminal:true};
    },
  } as unknown as EigenCheckpointReader;
  try {
    act(() => render(h(EigenRecoveryPanel, {reader}), root as unknown as Element));
    const panel = byTestId(root, 'eigen-recovery')!;
    await act(async () => { Object.assign(panel, {open:true}); dispatch(panel,'toggle'); });
    const settle = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
    await settle();
    await act(async () => { assert.ok(click(buttonsByText(root, /Open swap/)[0]!)); });
    await settle();
    assert.deepEqual(calls, ['resume']);
    const input = byTestId(root, 'eigen-file')!;
    await act(async () => { Object.assign(input, {files:[{}]}); dispatch(input,'change'); });
    await settle();
    await act(async () => { release({...saved, stage:'complete', terminal:true}); });
    assert.match(root.textContent, /Backup preview/);
    assert.match(root.textContent, /cancellation window/);
    assert.doesNotMatch(root.textContent, /XMR payout confirmed/);
    assert.deepEqual(calls, ['resume']);
    await act(async () => { click(buttonsByText(root, /Restore this swap/)[0]!); });
    await settle();
    assert.deepEqual(calls, ['resume','restore']);
    assert.match(root.textContent, /Open restored swap/);
    assert.doesNotMatch(root.textContent, /Keep this swap open/);
    await act(async () => { click(buttonsByText(root, /Open restored swap/)[0]!); });
    await settle();
    assert.deepEqual(calls, ['resume','restore','resume']);
    assert.match(root.textContent, /Bitcoin refund confirmed/);
  } finally { render(null, root as unknown as Element); teardown(); }
});

test('closing the panel invalidates a pending Open and switching wallets drops the preview', async () => {
  const teardown = installMiniDom();
  const root = miniDocument.createElement('div');
  const effects: string[] = [];
  let resolveRead!: (trade: SavedEigenTrade) => void;
  const reader = {
    walletId:'first',
    async list() { return [saved.swap_id]; },
    async read() { return new Promise<SavedEigenTrade>(resolve => { resolveRead = resolve; }); },
    async verify() { return {trade:saved, restore:async () => { effects.push('restore'); return saved; }}; },
    async resumeOrdinary() { effects.push('resume'); return {...saved,terminal:true}; },
  } as unknown as EigenCheckpointReader;
  const show = (walletId:string) => act(() => render(h(EigenRecoveryPanel, {reader:{...reader,walletId}}), root as unknown as Element));
  const settle = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
  async function toggle(open:boolean) {
    const panel = byTestId(root,'eigen-recovery')!;
    await act(async () => { Object.assign(panel,{open}); dispatch(panel,'toggle'); });
    await settle();
  }
  try {
    show('first');
    await toggle(true);
    await act(async () => { click(buttonsByText(root,/Open swap/)[0]!); });
    // Chromium can coalesce rapid close and reopen into one late toggle.
    const panel = byTestId(root,'eigen-recovery')!;
    const summary = panel.firstChild as MiniElement;
    Object.assign(panel,{firstElementChild:{contains:(el:MiniElement)=>el===summary}});
    await act(async () => { click(summary); });
    await act(async () => { resolveRead(saved); });
    await settle();
    assert.deepEqual(effects, []);
    await toggle(true);
    const input = byTestId(root,'eigen-file')!;
    await act(async () => { Object.assign(input,{files:[{}]}); dispatch(input,'change'); });
    await settle();
    assert.match(root.textContent,/latest backup/);
    assert.match(root.textContent,/original session/);
    show('second');
    await toggle(true);
    assert.equal(buttonsByText(root,/Restore this swap/).length,0);
    assert.doesNotMatch(root.textContent,/Backup preview/);
    assert.deepEqual(effects,[]);
  } finally { render(null, root as unknown as Element); teardown(); }
});

test('legacy backups restore as history and a stale read cannot activate a different ID', async () => {
  const teardown = installMiniDom();
  const root = miniDocument.createElement('div');
  const events:string[] = [];
  const history = {...saved, ordinary_execution:false};
  const reader = {
    walletId:'fixture',
    async list() { return [history.swap_id]; },
    async verify() { return {trade:history,restore:async () => { events.push('restore'); return history; }}; },
    async read() { events.push('read'); return {...saved,swap_id:'cd'.repeat(16)}; },
    async resumeOrdinary() { events.push('resume'); return {...saved,terminal:true}; },
  } as unknown as EigenCheckpointReader;
  const settle = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
  try {
    act(() => render(h(EigenRecoveryPanel, {reader}), root as unknown as Element));
    const panel = byTestId(root,'eigen-recovery')!;
    await act(async () => { Object.assign(panel,{open:true}); dispatch(panel,'toggle'); });
    await settle();
    const input = byTestId(root,'eigen-file')!;
    await act(async () => { Object.assign(input,{files:[{}]}); dispatch(input,'change'); });
    await settle();
    assert.match(root.textContent,/cannot resume an ordinary swap/);
    assert.deepEqual(events,[]);
    await act(async () => { click(buttonsByText(root,/Restore this swap/)[0]!); });
    await settle();
    assert.match(root.textContent,/Swap history restored/);
    assert.deepEqual(events,['restore']);
    await act(async () => { click(buttonsByText(root,/Open restored swap/)[0]!); });
    await settle();
    assert.match(root.textContent,/does not match your selection/);
    assert.deepEqual(events,['restore','read']);
  } finally { render(null,root as unknown as Element); teardown(); }
});

test('Browse exposes EigenSwap only with the Desktop reader and selects the correct pair without contacting a maker', async () => {
  const { InMemoryStorage, SessionStateStore, RouteController } = await import('@smirk/core');
  const { StateProvider } = await import('@smirk/ui');
  const { NativeSwapRoute } = await import('../routes/native-swap');
  const { installEigenQuoteReader } = await import('../eigenswap-quote-panel');
  const { initialNativeDraftState, patchNativeDraftState } = await import('../native-swap-draft-state');
  const teardown = installMiniDom();
  const root = miniDocument.createElement('div');
  const store = new SessionStateStore(new InMemoryStorage());
  const router = new RouteController(store);
  const scope = {fingerprint:'fixture', backendUrl:'https://fixture.invalid', apiStyle:'namespaced' as const, apiEpoch:1};
  let draft = initialNativeDraftState(scope);
  let calls = 0;
  const show = () => act(() => render(h(StateProvider, {store, router, children:h(NativeSwapRoute, {
    manager:null, recoveryOpeningAvailable:false, recoveryOpeningReason:'unavailable', availability:{state:'unavailable'},
    draft:draft.draft, draftScope:scope, backendLabel:'Fixture', followerRecoveryAvailable:false, takerAuthoringAvailable:false,
    onOpenFollowerRecovery:async()=>{}, onScanOffers:async()=>{}, onInitialize:async()=>{}, onFullUnlock:async()=>{},
    onCancelUnlock(){}, onOpenPersistent:async()=>{}, onLoadRecoveries:async()=>{},
    onDraftPatch(_scope, patch) { draft = patchNativeDraftState(draft,scope,patch); },
  })}), root as unknown as Element));
  try {
    show();
    await act(async () => { await router.navigate('swap/native/browse'); });
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
    assert.equal(byTestId(root, 'eigen-choose-pair'), null);
    installEigenQuoteReader(async () => { calls++; return quote; });
    show();
    assert.ok(byTestId(root,'eigen-choose-pair'));
    assert.ok(click(byTestId(root,'eigen-choose-pair')!));
    show();
    assert.equal(draft.draft.pair, 'btc-xmr');
    assert.equal(draft.draft.pay, 'utxo');
    assert.ok(byTestId(root,'eigen-quote')?.hasAttribute('open'));
    assert.ok(byTestId(root,'eigen-check-quote'));
    assert.doesNotMatch(root.textContent, /This swap direction is not available/);
    assert.match(root.textContent, /Relay offers are unavailable/);
    assert.equal(calls, 0);
  } finally { render(null, root as unknown as Element); teardown(); }
});

test('an incomplete restored swap asks for a newer backup while temporary failures keep retrying', async () => {
  for (const [reason, stale] of [['eigen-newer-backup-required', true],
    [new Error('eigen-newer-backup-required'), true], ['eigen-tor-unavailable', false]] as const) {
    const teardown = installMiniDom();
    const root = miniDocument.createElement('div');
    const reader = {
      walletId:'fixture', async list() { return [saved.swap_id]; },
      async read() { return saved; }, async resumeOrdinary() { throw reason; },
    } as unknown as EigenCheckpointReader;
    try {
      act(() => render(h(EigenRecoveryPanel, {reader}), root as unknown as Element));
      const panel = byTestId(root, 'eigen-recovery')!;
      await act(async () => { Object.assign(panel, {open:true}); dispatch(panel,'toggle'); });
      await act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
      await act(async () => { assert.ok(click(buttonsByText(root, /Open swap/)[0]!)); });
      await act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
      if (stale) {
        assert.match(root.textContent, /newer backup/);
        assert.match(root.textContent, /original wallet/);
        assert.doesNotMatch(root.textContent, /Check Tor|retry here|Keep this swap open/);
      } else {
        assert.match(root.textContent, /Smirk will retry here/);
        assert.doesNotMatch(root.textContent, /newer backup/);
      }
    } finally { render(null, root as unknown as Element); teardown(); }
  }
});

test('restart reattaches active execution only, keeps going after a damaged record and stops at lock',async()=>{
 const {resumeSavedOrders}=await import('../eigenswap-journey');
 const scope=new AbortController();
 const resumed:string[]=[];
 const reader={
   list:async()=>['damaged','terminal','preview','punished','ready-to-lock','restored','live','late'],
   read:async(id:string)=>{
     if(id==='damaged')throw Error('unreadable');
     return {...saved,ordinary_execution:id!=='preview',restored_execution:id==='restored',terminal:id==='terminal',stage:id};
   },
   resumeOrdinary:async(id:string)=>{resumed.push(id);scope.abort();},
 } as unknown as EigenCheckpointReader;
 assert.equal(await resumeSavedOrders(reader,scope.signal),1);
 assert.deepEqual(resumed,['live']);
});

test('a live payout shows the fee and refund deadline and only explicit approval sends the bound request', async()=>{
  const teardown=installMiniDom(),root=miniDocument.createElement('div');
  const calls:string[][]=[];
  const reader={resumeOrdinary:async(id:string,approval:string)=>{calls.push([id,approval]);return saved;}} as unknown as EigenCheckpointReader;
  const trade={...saved,pendingSweepFeePiconero:'123000000',sweepApprovalId:'12'.repeat(32),
    notices:['refund-emergency'],refundBlocksLeft:4,latestSafeReturnHeight:980922,
    stayAwake:true,monitorExpiresAt:2_000_000_000,restored_execution:true};
  try{
    act(()=>render(h(EigenProgress,{trade,reader,preview:true}),root as unknown as Element));
    assert.equal(buttonsByText(root,/Approve/).length,0);
    act(()=>render(h(EigenProgress,{trade,reader}),root as unknown as Element));
    assert.match(root.textContent,/4 Bitcoin blocks left/);
    assert.match(root.textContent,/2\.499877 XMR/);
    assert.match(root.textContent,/980922/);
    assert.match(root.textContent,/renew monitoring/);
    assert.match(root.textContent,/Reopen this restored swap/);
    assert.deepEqual(calls,[]);
    await act(async()=>{assert.ok(click(buttonsByText(root,/Approve 0.000123 XMR fee/)[0]!));});
    assert.deepEqual(calls,[[trade.swap_id,trade.sweepApprovalId]]);
  }finally{render(null,root as unknown as Element);teardown();}
});

test('effective price includes the lock fee and rounds only the displayed rate', () => {
  assert.equal(lockCostRate(1000500n, 2500000000000n), '≈ 400,200 sat per XMR');
  assert.equal(lockCostRate(20500n, 23500000000n), '≈ 872,340 sat per XMR');
  assert.equal(lockCostRate(12345n, 0n), 'Unavailable');
  assert.equal(eigenEstimate(quote, '0.01', '0.5').total, undefined);
});

test('insufficient payout or expired monitoring cannot appear as a live approval or a safe departure', () => {
  const teardown = installMiniDom();
  const root = miniDocument.createElement('div');
  const reader = {} as EigenCheckpointReader;
  try {
    const trade = {...saved, pendingSweepFeePiconero: saved.xmr_lock_piconero,
      sweepApprovalId: '12'.repeat(32), monitorExpiresAt: 1, refundBlocksLeft: 0};
    act(() => render(h(EigenProgress, {trade,reader}), root as unknown as Element));
    assert.match(root.textContent, /Monitoring expired/);
    assert.match(root.textContent, /Stay online now/);
    assert.match(root.textContent, /0 Bitcoin blocks left/);
    assert.match(root.textContent, /Could not verify the payout fee/);
    assert.equal(buttonsByText(root,/Approve/).length, 0);
    act(() => render(h(EigenProgress, {trade,reader,preview:true}), root as unknown as Element));
    assert.doesNotMatch(root.textContent, /Monitoring expired|Stay online now|Could not verify the payout/);
  } finally { render(null, root as unknown as Element); teardown(); }
});
