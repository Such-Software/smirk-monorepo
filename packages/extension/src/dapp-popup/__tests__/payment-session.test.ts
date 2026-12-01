import '../../popup/__tests__/_chrome-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chainProviders, SmirkUtxoProvider, type SessionState, type SmirkApi, type UnlockedWallet } from '@smirk/core';
import type { ApprovalRequest } from '@such-software/smirk-dapp-api';
import { executeApproval, type ExecuteApprovalDeps } from '../execute-approval';
import { readBootstrapCache } from '../../popup/bootstrap-cache';
import { sessionStorage } from '../../popup/singletons';
import { approveExactFee } from '../../popup/send-fee-consent';
import { actionDialogFixture } from '../../popup/__tests__/action-dialog-fixture';
import { buttonsByText, click } from '../../../../ui/src/components/__tests__/mini-dom';

type Asset = 'btc' | 'ltc' | 'xmr' | 'wow';
const wallet = { fingerprint: 'fixture-wallet' } as UnlockedWallet;
const cached = { accessToken: crypto.randomUUID(), bootstrap: { userId: 'fixture-user' } };
function payment(asset: Asset, deps: ExecuteApprovalDeps) {
  const request = { kind: 'requestPayment', asset, amount: '123', address: 'fixture-recipient',
    origin: { origin: 'https://example.test' } } as ApprovalRequest;
  return executeApproval(request, { kind: 'requestPayment' }, deps);
}
function setup() {
  const state = { token: '', sends: 0, cacheReads: 0, generation: 1, currentWallet: wallet, cached: true };
  const deps: ExecuteApprovalDeps = {
    wallet,
    ensureWasmInit: async () => {},
    assertOperationSession: (current) => assert.equal(current, state.currentWallet, 'wallet changed'),
    async authorizeOperation() { assert.fail('the unified send owns operation authorization'); },
    async readBootstrapCache(fingerprint) {
      assert.equal(fingerprint, wallet.fingerprint);
      state.cacheReads++;
      return state.cached ? cached : null;
    },
    api: {
      getBaseUrl: () => 'https://backend.example',
      getBackendGeneration: () => state.generation,
      getWalletApiStyle: () => 'namespaced',
      setAccessToken(value) { state.token = value; },
    },
    async send(current, fields, _, control, effect) {
      assert.equal(current, wallet);
      assert.equal(control, undefined);
      if (effect) {
        try { await effect.commit(); }
        catch { return { ok: false, error: 'Payment unavailable.' }; }
      }
      if (fields.fromAssetId === 'xmr' || fields.fromAssetId === 'wow') {
        assert.equal(state.token, cached.accessToken, 'backend send requires its wallet bearer');
      }
      state.sends++;
      return { ok: true, txid: 'fixture-transaction' };
    },
    loadState: async () => ({ pendingOutgoing: [] } as unknown as SessionState),
    updateState: async () => {},
    claimPublicTip: async () => assert.fail('unexpected claim'),
    knownBackends: async () => [],
  };
  return { state, deps };
}

for (const asset of ['wow', 'xmr'] as const) {
  test(`standalone ${asset} payment installs its wallet session before send`, async () => {
    const { state, deps } = setup();
    assert.deepEqual(await payment(asset, deps), {
      kind: 'requestPayment', approved: true, result: { success: true, txid: 'fixture-transaction' },
    });
    assert.equal(state.sends, 1);
  });
}
test('an expired privacy session gives a retry instruction before send', async t => {
  const { state, deps } = setup();
  const backendUrl = deps.api.getBaseUrl();
  t.mock.method(sessionStorage, 'get', async () => ({
    ...cached, fingerprint: wallet.fingerprint, backendUrl, expiresAtMs: Date.now() - 1,
  }));
  deps.readBootstrapCache = fingerprint => readBootstrapCache(fingerprint, backendUrl);
  const outcome = await payment('wow', deps);
  assert.ok(outcome.approved && outcome.kind === 'requestPayment' && !outcome.result.success);
  assert.match(outcome.result.error ?? '', /open smirk.*sign in/i);
  assert.equal(state.sends, 0);
  assert.equal(state.token, '');
});
test('desktop rechecks the session after committing the payment document', async () => {
  for (const expire of [false, true]) {
    const { state, deps } = setup();
    deps.effectSignal = new AbortController().signal;
    deps.commitEffect = async () => {
      assert.equal(state.token, '');
      state.cached = !expire;
    };
    const outcome = await payment('wow', deps);
    assert.ok(outcome.approved && outcome.kind === 'requestPayment');
    assert.equal(outcome.result.success, !expire);
    if (expire) assert.match(outcome.result.error ?? '', /sign in/i);
    assert.equal(state.sends, expire ? 0 : 1);
    assert.equal(state.token, expire ? '' : cached.accessToken);
  }
});
test('a wallet change, backend round trip, or canceled document prevents token installation', async () => {
  for (const change of ['wallet', 'backend', 'document']) {
    const { state, deps } = setup();
    const controller = new AbortController();
    deps.effectSignal = controller.signal;
    deps.readBootstrapCache = async () => {
      if (change === 'wallet') state.currentWallet = { ...wallet };
      if (change === 'backend') state.generation += 2;
      if (change === 'document') controller.abort();
      return cached;
    };
    await assert.rejects(payment('wow', deps), /wallet changed|backend changed|document canceled/i);
    assert.equal(state.token, '');
    assert.equal(state.sends, 0);
  }
});
for (const asset of ['btc', 'ltc'] as const) {
  test(`direct ${asset} payment works without a backend sign-in`, async t => {
    const { state, deps } = setup();
    state.cached = false;
    const direct = { asset, estimateFee: async () => ({ data: { model: 'rate-estimate', normal: 8 } }) };
    t.mock.method(chainProviders, 'utxo', () => direct);
    const send = deps.send;
    deps.send = (...args) => {
      assert.equal(args[1].feeRateSatPerVb, 8);
      return send(...args);
    };
    const outcome = await payment(asset, deps);
    assert.ok(outcome.approved && outcome.kind === 'requestPayment' && outcome.result.success);
    assert.equal(state.cacheReads, 0);
    assert.equal(state.token, '');
  });
}

for (const asset of ['btc', 'ltc'] as const) {
  test(`backend ${asset} authenticates the fee read and refreshes for broadcast`, async t => {
    const { state, deps } = setup();
    const refreshed = crypto.randomUUID();
    const client = Object.assign(deps.api, {
      async estimateFee() {
        assert.equal(state.token, cached.accessToken);
        return { data: { normal: 9, slow: 8, fast: 10 } };
      },
      async broadcastTx() {
        assert.equal(state.token, refreshed);
        state.sends++;
        return { data: { txid: 'fixture-transaction' } };
      },
    });
    const provider = new SmirkUtxoProvider(asset, client as unknown as SmirkApi);
    t.mock.method(chainProviders, 'utxo', () => provider);
    deps.readBootstrapCache = async () => ++state.cacheReads === 1
      ? cached : { ...cached, accessToken: refreshed };
    deps.send = async (_wallet, fields) => {
      assert.equal(fields.feeRateSatPerVb, 9, 'the authenticated estimate must reach send');
      const result = await provider.broadcast('fixture-payload');
      return { ok: true, txid: result.data!.txid };
    };
    const result = await payment(asset, deps);
    assert.ok(result.kind === 'requestPayment' && result.approved && result.result.success);
    assert.equal(state.sends, 1);
  });
}
test('backend fee and broadcast stop at their own session boundary', async t => {
  for (const expire of ['before fee', 'after fee', 'in document']) {
    const { state, deps } = setup();
    let fees = 0;
    const client = Object.assign(deps.api, { async estimateFee() {
      fees++;
      if (expire === 'after fee') state.cached = false;
      return { data: { normal: 9, slow: 8, fast: 10 } };
    } });
    const provider = new SmirkUtxoProvider('btc', client as unknown as SmirkApi);
    const mock = t.mock.method(chainProviders, 'utxo', () => provider);
    if (expire === 'before fee') state.cached = false;
    if (expire === 'in document') {
      deps.effectSignal = new AbortController().signal;
      deps.commitEffect = async () => { state.cached = false; };
    }
    const result = await payment('btc', deps);
    assert.ok(result.kind === 'requestPayment' && result.approved && !result.result.success);
    assert.match(result.result.error ?? '', /open smirk.*sign in/i);
    assert.equal(fees, expire === 'before fee' ? 0 : 1);
    assert.equal(state.sends, 0);
    mock.mock.restore();
  }
});
test('a different backend client or a provider round trip cannot reuse the session', async t => {
  const { state, deps } = setup();
  const original = chainProviders.utxo('ltc');
  t.after(() => chainProviders.setUtxo('ltc', original));
  const foreign = new SmirkUtxoProvider('ltc', setup().deps.api as SmirkApi);
  chainProviders.setUtxo('ltc', foreign);
  await assert.rejects(payment('ltc', deps), /provider.*backend/i);
  assert.equal(state.cacheReads, 0);
  const client = Object.assign(deps.api, { async estimateFee() {
    chainProviders.setUtxo('ltc', foreign);
    chainProviders.setUtxo('ltc', current);
    return { data: { normal: 9, slow: 8, fast: 10 } };
  } });
  const current = new SmirkUtxoProvider('ltc', client as unknown as SmirkApi);
  chainProviders.setUtxo('ltc', current);
  await assert.rejects(payment('ltc', deps), /payment provider changed/i);
  assert.equal(state.sends, 0);
});

test('the popup refuses an unsupported Grin request before session lookup or send', async () => {
  const { state, deps } = setup();
  // Exercise the runtime guard for a request outside the public API type.
  const outcome = await payment('grin' as Asset, deps);
  assert.ok(outcome.approved && outcome.kind === 'requestPayment' && !outcome.result.success);
  assert.match(outcome.result.error ?? '', /grin.*not supported/i);
  assert.equal(state.cacheReads, 0);
  assert.equal(state.sends, 0);
});


test('a submitted payment still returns its txid if caching Activity fails', async t => {
  const { deps } = setup();
  t.mock.method(console, 'warn', () => {});
  deps.send = async () => ({ ok: true, txid: 'fixture-tx', amountAtomic: 123n, feeAtomic: 7n });
  deps.updateState = async () => { throw Error('Storage unavailable'); };
  assert.deepEqual(await payment('wow', deps), {
    kind: 'requestPayment', approved: true, result: { success: true, txid: 'fixture-tx' },
  });
});

test('an unexpected send interruption tells the site to check Activity', async () => {
  const { deps } = setup();
  deps.send = async (_wallet, params) => {
    await params.beforeBroadcast?.();
    throw Error('Transport disconnected');
  };
  const result = await payment('wow', deps);
  assert.ok(result.approved && result.kind === 'requestPayment' && !result.result.success);
  assert.equal(result.result.outcomeUnknown, true);
  assert.match(result.result.error ?? '', /check wallet Activity before trying again/i);
});

test('website payment awaits separate exact fee consent after the password step', async () => {
  const { deps } = setup();
  const fixture = actionDialogFixture();
  const signal = new AbortController().signal;
  let passwordConfirmed = false;
  let broadcasts = 0;
  deps.effectSignal = signal;
  deps.commitEffect = async () => { assert.equal(passwordConfirmed, true); };
  deps.beforePaymentBroadcast = async () => { broadcasts++; };
  deps.send = async (_wallet, params, _excluded, _control, effect) => {
    // No wallet credentials or network: model only the send handler's
    // authorization boundary, then open the actual exact-fee consent UI.
    passwordConfirmed = true;
    await effect!.commit();
    const plan = 'fixture exact plan';
    const feeApproval = await approveExactFee({ signal, current() {} }, {
      asset: 'wow', destination: params.toAddress, amountAtomic: params.amountAtomic.toString(),
      maxFeeAtomic: '7',
    }, plan);
    feeApproval.consume(plan);
    await params.beforeBroadcast?.();
    return { ok: true, txid: 'fixture-tx' };
  };
  try {
    const pending = payment('wow', deps);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(passwordConfirmed, true);
    assert.equal(broadcasts, 0);
    assert.match(fixture.body.textContent, /Review payment fee/);
    assert.match(fixture.body.textContent, /Maximum network fee/);
    const confirm = buttonsByText(fixture.body, /^Send payment$/)[0];
    assert.ok(confirm);
    assert.equal(confirm.getAttribute('data-testid'), 'action-dialog-continue');
    click(confirm);
    assert.deepEqual(await pending, {
      kind: 'requestPayment', approved: true, result: { success: true, txid: 'fixture-tx' },
    });
    assert.equal(broadcasts, 1);
  } finally {
    fixture.close();
  }
});
