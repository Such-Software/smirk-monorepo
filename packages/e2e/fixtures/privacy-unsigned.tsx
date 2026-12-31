import { render } from 'preact';
import { applyTheme, listThemes, TipMaker } from '@smirk/ui';
import { dispatchSocialTip } from '../../extension/src/popup/tip-handler';
import { WowPaymentRecoveryPanel } from '../../extension/src/popup/wow-payment-recovery-panel';
import { openAssetPayment } from '../../extension/src/popup/send-handoff';
import { api, generateMnemonicPhrase, WalletKeystore, type NativePrivacyAsset } from '@smirk/core';
import { ensureWasmInit } from '../../extension/src/popup/wasm-init';
import { walletKeystore, storage, store } from '../../extension/src/popup/singletons';
import { send } from '../../extension/src/popup/send-handler';
import { readWowRecovery } from '../../extension/src/popup/wow-payment-recovery';
import { chain } from './privacy-payment-fixture';

const base = 'http://127.0.0.1:18454/api/v1';
async function open(password: string, asset: NativePrivacyAsset, create: boolean) {
  await ensureWasmInit();
  api.setBaseUrl(base);
  api.setWalletApiStyle('namespaced');
  const wallet = create
    ? await walletKeystore.createWallet({ mnemonic: generateMnemonicPhrase(), password, iterations: 1000 })
    : await walletKeystore.unlock(password);
  if (!wallet) throw Error('Test wallet unavailable');
  if (create) {
    await storage.set('smirk_backend_v1', { url: base, apiStyle: 'namespaced', chosenAt: Date.now() });
    await walletKeystore.installPrivacySpendLedger(wallet, asset);
  }
  api.setAccessToken(crypto.randomUUID());
  if (create) {
    await openAssetPayment(
      store,
      asset,
      { wallet: wallet.fingerprint, server: base, apiStyle: 'namespaced' },
      () => {},
    );
  }
  const model = chain(wallet, undefined, asset);
  let posts = 0;
  let beforeRelay = 0;
  let acceptHistory = false;
  let simulatedSubmissions = 0;
  let drafts = 0;
  // Only the initial interruption can create a synthetic server draft.
  let initialTip = false;
  let draftOpen = false;
  api.createSocialTip = async () => {
    drafts++;
    if (!initialTip) return { status: 503, error: 'synthetic draft stop' };
    draftOpen = true;
    return { status: 200, data: { tip_id: 'fixture', status: 'draft', share_url: null } };
  };
  api.cancelSocialTip = async id => {
    if (!draftOpen || id !== 'fixture') throw Error('Unexpected cancellation');
    draftOpen = false;
    return { status: 200, data: { ok: true } };
  };
  api.registerLws = async () => ({status: 200, data: {success: true, message: 'fixture'}});
  globalThis.fetch = async (input, init) => {
    if (typeof input !== 'string' || !input.startsWith(base + '/wallet/lws/') || init?.method !== 'POST')
      throw Error('Unexpected transport');
    const path = input.split('/').pop();
    const body = JSON.parse(String(init.body));
    if (body.asset !== asset) throw Error('Wrong asset');
    let value;
    if (path === 'unspent_outs')
      value = { asset, outputs: model.outputs, per_byte_fee: 1, fee_mask: 1, fork_version: 16 };
    else if (path === 'random_outs') value = { asset, amount_outs: [{ amount: '0', outputs: model.decoys }] };
    else if (path === 'address_txs') value = { asset, transactions: [] };
    else if (path === 'submit_tx' && acceptHistory && !simulatedSubmissions && typeof body.tx_hex === 'string' && body.tx_hex.length) {
      simulatedSubmissions++;
      value = { ok: true };
    } else {
      posts++;
      throw Error('Submission forbidden');
    }
    const response = new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
    Object.defineProperty(response, 'url', { value: input });
    return response;
  };
  const rows = async () =>
    (await readWowRecovery(wallet, new AbortController().signal, 0, asset)).map((r) => r.phase);
  Object.assign(window, {
    probe: {
      cache: () =>
        chrome.storage.session.set({
          smirk_bootstrap_cache_v1: {
            fingerprint: wallet.fingerprint,
            backendUrl: base,
            accessToken: crypto.randomUUID(),
            bootstrap: { userId: crypto.randomUUID(), isNew: false },
            cachedAt: Date.now(),
          },
        }),
      async reselect(other: boolean) {
        const url = other ? base.replace('18454', '18455') : base;
        api.setBaseUrl(url);
        await storage.set('smirk_backend_v1', { url, apiStyle: 'namespaced', chosenAt: Date.now() + 1 });
      },
      // Even a caller that bypasses the panel must not release a changed or signed record.
      async refused(stale: boolean) {
        const gate = WalletKeystore.privacySpendGateFor(wallet, asset);
        const admission = await gate.enter(wallet);
        try {
          const row = gate.listOrdinaryRecovery(admission)[0]!;
          await gate.releaseUnsignedOrdinary(admission, stale ? { ...row, planDigest32: '0'.repeat(64) } : row);
          return false;
        } catch (error) {
          return error instanceof Error ? error.cause : null;
        } finally {
          await admission.close();
        }
      },
      rows,
      drafts: () => drafts,
      interruptTip: async () => {
        initialTip = true;
        const result = await dispatchSocialTip({ wallet, senderUserId: 'fixture',
          fields: { assetId: asset, amountAtomic: 1000000n, isPublic: true, username: '',
                    platform: 'smirk', senderAnonymous: false } });
        initialTip = false;
        if (result.ok || !draftOpen || drafts !== 1) throw Error('Expected one unfunded draft');
        await api.cancelSocialTip('fixture');
        return draftOpen ? 'open' : 'stopped';
      },
      failTip: async () => {
        initialTip = true;
        (globalThis as { popupSurvives?: boolean }).popupSurvives = true;
        const result = await dispatchSocialTip({ wallet, senderUserId: 'fixture',
          fields: { assetId: asset, amountAtomic: 1000000n, isPublic: true, username: '',
                    platform: 'smirk', senderAnonymous: false } });
        initialTip = false;
        if (result.ok || drafts !== 1) throw Error('Expected one failed tip');
        return draftOpen ? 'open' : 'cleaned';
      },
      themes: () => listThemes().map(theme => theme.id),
      theme: (id: string) => applyTheme(listThemes().find(theme => theme.id === id)!),
      tip: () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        render(<TipMaker assetIds={[asset]} resolveBalance={() => 1000000000000n}
          parseAmount={(_, text) => text === '1' ? 1000000n : null} onExit={() => {}}
          renderPaymentRecovery={coin => <WowPaymentRecoveryPanel wallet={wallet} asset={coin} tipReview />}
          onSubmit={fields => dispatchSocialTip({ wallet, fields, senderUserId: 'fixture' })} />, container);
      },
      // Only the first, fictional prior payment may receive a local acknowledgment.
      // The fetch fixture above never forwards any request to a server.
      async priorPayment() {
        acceptHistory = true;
        try {
          const result = await send(wallet, {
            fromAssetId: asset, amountAtomic: 2000000n, toAddress: wallet.addresses[asset],
            feeRateSatPerVb: 1, sweep: false,
          });
          return result.ok && simulatedSubmissions === 1;
        } finally { acceptHistory = false; }
      },
      states: async () => (await readWowRecovery(wallet, new AbortController().signal, 0, asset))
        .map(row => row.phase + '/' + row.attempt),
      posts: () => posts,
      beforeRelay: () => beforeRelay,
      start: async () => {
        const result = await send(wallet, {
          fromAssetId: asset,
          amountAtomic: 1000000n,
          toAddress: wallet.addresses[asset],
          feeRateSatPerVb: 1,
          sweep: false,
          beforeBroadcast: async () => {
            beforeRelay++;
            throw Error('Test stops before relay');
          },
        });

        return result.ok ? 'sent' : result.error.includes('payment is still open') ? 'blocked' : 'stopped';
      },
    },
  });
}
Object.assign(window, { openFixture: open });
