import './_chrome-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Address, NETWORK } from '@scure/btc-signer';
import { initialize } from '@smirk/wasm';
import {
  api, chainProviders, deliverNpubTip, generateBurnerIdentity, generateMnemonicPhrase, generateUrlFragmentKey,
  readNpubTips, verifyNpubTipKey,
} from '@smirk/core';
import { walletKeystore } from '../singletons';
import { dispatchSocialTip } from '../tip-handler';
import { claimPublicTip, clawbackSocialTip } from '../tip-claim-handler';
import { confirmTipRecipient, resolveTipRecipient } from '../tip-recipient';
import { isolatedBitcoinNode } from './eigenswap-bitcoin-node';
import { prepareSyntheticPrivacySpendFixture } from './_wow-spend-fixture';
import { installUtxoIndexedDbFixture } from './utxo-indexeddb-fixture';
import { installFeeConsentDom } from './fee-consent-dom';

type Channel = Parameters<typeof deliverNpubTip>[0];
type Event = Parameters<Channel['publish']>[1];
type Draft = Parameters<typeof api.createSocialTip>[0];

// The API, Nostr relay, storage and fee button are local fixtures. The
// production signers and node agree on the witness program. Only the node
// adapter changes the address prefix for the private chain.
const ltc = { bech32: 'ltc', pubKeyHash: 0x30, scriptHash: 0x32, wif: 0xb0 };
for (const asset of ['btc', 'ltc'] as const) {
  const binary = asset === 'btc' ? process.env.SMIRK_EIGEN_REGTEST_BITCOIND : process.env.SMIRK_REGTEST_LITECOIND;
  for (const offline of [false, true]) {
    const scenario = offline ? 'survives delivery failure and the sender recovers it once after relock'
      : 'funds, arrives encrypted, sweeps once and reconciles after a lost receipt';
    test(asset.toUpperCase() + ' person tip ' + scenario, { skip: !binary }, async t => {
      const node = await isolatedBitcoinNode(t, binary!);
      const client = await node.rpc<{ subversion: string }>('getnetworkinfo');
      assert.ok(client.subversion.startsWith(asset === 'btc' ? '/Satoshi:' : '/LitecoinCore:'));
      const address = await node.rpc<string>('getnewaddress', ['', 'bech32'], true);
      const network = asset === 'btc' ? NETWORK : ltc;
      const testNetwork = { ...network, bech32: address.split('1')[0]! };
      const onNode = (a: string) => Address(testNetwork).encode(Address(network).decode(a));
      const fee = installFeeConsentDom();
      t.after(() => fee.close());
      await prepareSyntheticPrivacySpendFixture(t, []);
      t.after(installUtxoIndexedDbFixture());
      Object.assign(chrome.runtime, { getURL: (path: string) => path });
      await initialize(await readFile(new URL('../../../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm', import.meta.url)));
      t.mock.method(globalThis, 'fetch', async () => { throw Error('Unexpected external request'); });
      t.mock.method(api, 'getCapabilities', async () => ({ status: 200, data: { chains: {} } }));
      async function fresh() {
        await walletKeystore.destroy();
        const password = crypto.randomUUID();
        const wallet = await walletKeystore.createWallet({ mnemonic: generateMnemonicPhrase(), password, iterations: 1000 });
        await walletKeystore.installUtxoSpendLedger(wallet, asset);
        return { wallet, password };
      }
      t.after(() => walletKeystore.destroy());
      async function outputs(address: string) {
        const result = await node.rpc<{success:boolean; unspents: {
          txid:string; vout:number; amount:number; height:number;
        }[]}>('scantxoutset', ['start', ['addr(' + onNode(address) + ')']]);
        assert.equal(result.success, true);
        return result.unspents.map(({ txid, vout, height, amount }) =>
          ({ txid, vout, height, value: Math.round(amount * 1e8) }));
      }
      const provider = chainProviders.utxo(asset);
      const broadcasts: string[] = [];
      t.mock.method(provider, 'listOutputs', async (address:string) =>
        ({ status: 200, data: { utxos: await outputs(address) } }));
      t.mock.method(provider, 'estimateFee', async () =>
        ({ status: 200, data: { model: 'rate-estimate', fast: 3, normal: 2, slow: 1 } }));
      t.mock.method(provider, 'broadcast', async (wire: string) => {
        const txid = await node.rpc<string>('sendrawtransaction', [wire]);
        broadcasts.push(txid);
        return { status: 200, data: { txid } };
      });

      const events: Event[] = [];
      const alice = generateBurnerIdentity(), bob = generateBurnerIdentity();
      const relay = (identity: Channel['identity']): Channel => ({
        identity,
        async publish(_relays, event) {
          if (offline) throw Error('Fixture relay offline');
          events.push(event);
        },
        async query(_relays, filters) {
          return events.filter(e => filters.some(f =>
            (!f.kinds || f.kinds.includes(e.kind)) &&
            (!f['#p'] || e.tags.some(tag => tag[0] === 'p' && f['#p']!.includes(tag[1]!)))));
        },
        async outboundRelays() { return ['wss://relay.test']; },
        async inboxRelays() { return ['wss://relay.test']; },
      });
      const sender = await fresh();
      const source = sender.wallet.addresses[asset];
      await node.rpc('sendtoaddress', [onNode(source), 0.001], true);
      await node.mine();
      const tipId = crypto.randomUUID();
      let draft: Draft | undefined;
      let drafts = 0, claims = 0, reports = 0, attached = 0;
      t.mock.method(api, 'createSocialTip', async (request: Draft) => {
        drafts++;
        draft = request;
        return { status: 200, data: { tip_id: tipId, status: 'draft', share_url: null } };
      });
      t.mock.method(api, 'attachSocialTipFunding', async (id: string, txid: string) => {
        assert.equal(id, tipId);
        assert.equal(txid, broadcasts[0]);
        // An unrelated acknowledgement cannot authorize delivery. Retry
        // only attachment of the original tip and funding transaction.
        assert.equal(events.length, 0);
        attached++;
        if (attached === 1) return { status: 200, data: { tip_id: crypto.randomUUID(), status: 'pending', share_url: null } };
        return { status: 200, data: { tip_id: id, status: 'pending', share_url: null } };
      });
      const handle = 'bob@pay.example.test';
      const resolve = async () => ({ ok: true as const, keyChanged: false as const, firstSeen: false,
        resolution: { pubkeyHex: bob.pubkeyHex, npub: bob.npub, relays: [] } });
      const target = await resolveTipRecipient(handle, { resolve });
      assert.ok(target.ok);
      assert.equal(await confirmTipRecipient(target.recipient, resolve), true);
      let fundingFee = 0n;
      const sent = await dispatchSocialTip({
        wallet: sender.wallet, senderUserId: 'sender',
        fields: { recipient: target.recipient, assetId: asset, amountAtomic: 20000n,
          platform: 'smirk', username: '', isPublic: true, senderAnonymous: false },
        deliverPersonTip: (key, payload) => deliverNpubTip(relay(alice), key, payload),
        onBroadcast: event => { fundingFee = event.feeAtomic; },
      });
      assert.ok(sent.ok, sent.ok ? undefined : sent.error);
      assert.ok(draft && draft.tip_address && draft.encrypted_key);
      assert.equal(drafts, 1);
      assert.equal(attached, 2);
      await node.mine();
      const tipAddress = draft.tip_address;
      const funded = await outputs(tipAddress);
      assert.equal(funded.length, 1);
      assert.equal(funded[0]!.value, 20000);
      assert.equal(funded[0]!.txid, broadcasts[0]);
      const senderBalance = (await outputs(source)).reduce((total, coin) => total + coin.value, 0);
      assert.ok(fundingFee > 0n);
      assert.equal(BigInt(senderBalance), 100000n - 20000n - fundingFee);

      if (offline) {
        assert.equal(sent.deliveredTo, undefined);
        assert.ok(sent.deliveryWarning);
        assert.equal(events.length, 0);
        let recovered = 0;
        t.mock.method(api, 'clawbackSocialTip', async (id: string) => {
          assert.equal(id, tipId);
          recovered++;
          return { status: 200, data: { success: true } };
        });
        await walletKeystore.lock();
        const owner = await walletKeystore.unlock(sender.password);
        const back = await clawbackSocialTip(owner, 'sender', tipId);
        assert.ok(back.ok, back.ok ? undefined : back.error);
        assert.equal(back.txid, broadcasts[1]);
        await node.mine();
        assert.equal((await outputs(tipAddress)).length, 0);
        const restored = (await outputs(source)).filter(coin => coin.txid === back.txid);
        assert.equal(restored.length, 1);
        assert.equal(restored[0]!.value, 20000 - 221);
        assert.equal(back.amountAtomic, BigInt(restored[0]!.value));
        assert.equal((await clawbackSocialTip(owner, 'sender', tipId)).ok, false);
        assert.equal(recovered, 1);
        assert.equal(broadcasts.length, 2);
        return;
      }
      assert.equal(sent.deliveredTo, handle);
      assert.equal(events.length, 2);
      // A recipient has no access to the sender backup. Re-read the encrypted
      // delivery after a relay replay, using only the recipient's own identity.
      assert.equal((await readNpubTips(relay(alice))).sent.length, 1);
      assert.equal((await readNpubTips(relay(generateBurnerIdentity()))).received.length, 0);
      await walletKeystore.lock();
      const keys = Object.keys(await chrome.storage.local.get(null));
      await chrome.storage.local.remove(keys);
      const receiver = await fresh();
      events.push(...events);
      const inbox = await readNpubTips(relay(bob));
      assert.equal(inbox.received.length, 1);
      const tip = inbox.received[0]!;
      assert.equal(tip.tipId, tipId);
      assert.equal(tip.counterpartyHex, alice.pubkeyHex);
      assert.ok(verifyNpubTipKey(draft.encrypted_key, tip.claimKey));
      assert.ok(!JSON.stringify([draft, events]).includes(tip.claimKey));
      assert.ok(!JSON.stringify(draft).includes(handle));
      const record = {
        id: tipId, status: 'pending', asset, amount: draft.amount, is_public: true,
        tip_address: tipAddress, encrypted_key: draft.encrypted_key,
        created_at: new Date().toISOString(), funding_confirmations: 1,
        confirmations_required: 1, is_claimable: true,
      };
      t.mock.method(api, 'getPublicSocialTip', async (id: string) => {
        assert.equal(id, tipId);
        return { status: 200, data: record };
      });
      t.mock.method(api, 'claimSocialTip', async (id: string) => {
        assert.equal(id, tipId);
        claims++;
        return { status: 200, data: {
          success: true, encrypted_key: record.encrypted_key, tip_address: tipAddress,
        } };
      });
      t.mock.method(api, 'confirmTipSweep', async (id: string, txid: string) => {
        assert.equal(id, tipId);
        assert.equal(txid, broadcasts[1]);
        if (++reports === 1) throw Error('Lost receipt');
        return { status: 200, data: { sweep_txid: txid, status: 'claiming' } };
      });
      const destination = receiver.wallet.addresses[asset];
      assert.equal((await outputs(destination)).length, 0);
      const wrong = await claimPublicTip(receiver.wallet, 'receiver', tipId, generateUrlFragmentKey().encoded);
      assert.equal(wrong.ok, false);
      assert.equal(claims, 0);
      assert.equal(broadcasts.length, 1);
      const claimed = await claimPublicTip(receiver.wallet, 'receiver', tipId, tip.claimKey);
      assert.ok(claimed.ok, claimed.ok ? undefined : claimed.error);
      assert.equal(claimed.txid, broadcasts[1]);
      assert.equal(reports, 1);
      await node.mine();
      const credit = await outputs(destination);
      assert.equal(credit.length, 1);
      assert.equal(credit[0]!.txid, claimed.txid);
      assert.equal((await outputs(tipAddress)).length, 0);
      await walletKeystore.lock();
      const reopened = await walletKeystore.unlock(receiver.password);
      const retry = await claimPublicTip(reopened, 'receiver', tipId, tip.claimKey);
      assert.ok(retry.ok && retry.confirming && retry.txid === claimed.txid);
      assert.equal(claims, 1);
      assert.equal(reports, 2);
      assert.equal(broadcasts.length, 2);
      assert.equal(credit[0]!.value, 20000 - 221);
      assert.equal(claimed.amountAtomic, BigInt(credit[0]!.value));
    });
  }
}
