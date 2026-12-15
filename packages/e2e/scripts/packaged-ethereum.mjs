// Private pipe peer of the backend's mainnet_contracts_offline rehearsal.
// Only the signed-out fixture is injected. Both packages run their own UI,
// WASM and encrypted outbox. No upstream connections or capture.
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium, expect } from '@playwright/test';
import { keccak256, parseTransaction, recoverTransactionAddress, formatUnits, parseUnits, getAddress } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { generateMnemonicPhrase } from '../../core/dist/hd.js';
import { createKeystore } from '../../core/dist/keystore.js';
import { assertPrivateCapture, failureSite } from '../capture-policy.mjs';
import { privacyBrowserArgs, startPrivacyProxy } from '../fixtures/startup-privacy-proxy.ts';

assertPrivateCapture();
const previous = process.env.ETH_REHEARSAL_PREVIOUS, candidate = process.env.ETH_REHEARSAL_CANDIDATE;
assert(previous && candidate && !process.stdin.isTTY && !process.stdout.isTTY, 'Run via the backend rehearsal with two unpacked Chrome packages.');
const lines = createInterface({input: process.stdin})[Symbol.asyncIterator]();
async function read() {
  const line = await lines.next();
  assert(!line.done);
  return JSON.parse(line.value);
}
async function request(action, body = {}) {
  process.stdout.write(JSON.stringify({action, body}) + '\n');
  return read();
}

const base = 'https://127.0.0.1:18443/api/v1';
const contracts = {
  USDC: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  USDT: '0xdac17f958d2ee523a2206206994597c13d831ec7',
  DAI: '0x6b175474e89094c44da98b954eedeac495271d0f',
};
let step = 'setup';
async function run() {
  const {asset, revert, expanded = false} = await read();
  assert.equal(expanded,process.env.ETH_REHEARSAL_EXPANDED === '1','Browser and backend rehearsal modes disagree.');
  const outcome = revert ? 'Transfer failed · fee charged' : 'Transfer finalized';
  assert(asset === 'ETH' || Object.hasOwn(contracts, asset));
  const decimals = ['USDC','USDT'].includes(asset) ? 6 : 18;
  const amounts = { ETH:'0.012345678901234567', USDC:'1.234567', USDT:'1.234567', DAI:'1.234567890123456789' };
  const value = expanded ? amounts[asset] : formatUnits(1n, decimals);
  const units = parseUnits(value,decimals);
  const twelveWords = expanded ? ['USDT','DAI'] : ['ETH','USDC'];
  const words = twelveWords.includes(asset) ? 12 : 24;
  const password = randomUUID(), mnemonic = generateMnemonicPhrase(words);
  const key = await createKeystore(mnemonic, password);
  const from = mnemonicToAccount(mnemonic).address;
  const to = getAddress('0x' + randomBytes(20).toString('hex'));
  await request('fund', {from, to});
  const tmp = await mkdtemp(join(tmpdir(), 'smirk-eth-upgrade-'));
  const extension = join(tmp, 'extension');
  const proxy = await startPrivacyProxy();
  let ctx, id, hash, limit, account, receipt, failure, broadcasts = 0, pageErrors = 0;
  let inject = '';
  async function serve(route) {
    const req = route.request();
    if (!req.url().startsWith(base + '/')) return route.abort();
    const headers = {'access-control-allow-origin':'*','access-control-allow-headers':'*'};
    if (req.method() === 'OPTIONS') return route.fulfill({headers});
    if (req.url() === base + '/capabilities') return route.fulfill({headers,json:{
      contract_version:1, chains:{}, features:{eth_account:true,eth_tokens:true,eth_transfers:true},
    }});
    const action = req.url().slice((base + '/wallet/eth/').length);
    if (!req.url().startsWith(base + '/wallet/eth/') ||
        !['account','estimate','broadcast','receipt'].includes(action)) return route.abort();
    assert.equal(req.method(),'POST');
    const body = req.postDataJSON();
    if (action === 'broadcast') {
      assert.equal(++broadcasts,1);
      const tx = parseTransaction(body.raw);
      assert.equal(tx.chainId,1);
      assert.equal(tx.nonce,0);
      assert.equal(await recoverTransactionAddress({serializedTransaction:body.raw}),from);
      assert.equal(keccak256(body.raw),body.hash);
      hash = body.hash;
      limit = formatUnits(tx.gas * tx.maxFeePerGas,18);
      if (asset === 'ETH') {
        assert.equal(getAddress(tx.to),to);
        assert.equal(tx.value,units);
        assert(!tx.data || tx.data === '0x');
      } else {
        assert.equal(tx.to.toLowerCase(),contracts[asset]);
        assert.equal(tx.value ?? 0n,0n);
        assert.equal(tx.data,'0xa9059cbb' + to.slice(2).toLowerCase().padStart(64,'0') + units.toString(16).padStart(64,'0'));
      }
      assert.equal((await request(action,body)).hash,hash);
      return route.abort(); // Node accepted it. The browser never receives the reply.
    }
    if (action === 'account') assert.equal(body.address,from);
    if (action === 'receipt') assert.equal(body.hash,hash);
    const json = await request(action,body);
    if (action === 'account') account = json;
    if (action === 'receipt') {
      receipt = json;
      if (inject === 'changed') json.stage = revert ? 'finalized' : 'failed';
    }
    if (action === 'estimate') {
      if (inject === 'chain') json.account.chain_id = 5;
      if (inject === 'gas') json.account.balance = '0x0';
      if (inject === 'token') json.token = asset === 'USDC' ? 'DAI' : 'USDC';
    }
    return route.fulfill({headers,json});
  }
  try {
    for (const phase of ['previous','upgrade','restart']) {
      step = phase + ' install';
      if (phase === 'upgrade') await rm(extension,{recursive:true});
      if (phase !== 'restart') await cp(phase === 'previous' && !revert ? previous : candidate,extension,{recursive:true});
      ctx = await chromium.launchPersistentContext(join(tmp,'profile'), {
        headless:true, channel:'chromium', ignoreDefaultArgs:['--disable-extensions'],
        args:privacyBrowserArgs(proxy,extension), viewport:{width:380,height:600},
      });
      ctx.setDefaultTimeout(9000);
      await ctx.route(/^https?:/, route => serve(route).catch(async error => {
        failure ??= failureSite(error) ?? 'request';
        await route.abort().catch(() => {});
      }));
      const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
      const origin = new URL(worker.url()).host;
      if (id) assert.equal(id,origin);
      id = origin;
      if (phase === 'previous') await worker.evaluate(async ({key,base}) => chrome.storage.local.set({
        smirk_keystore_v1:key, smirk_backend_v1:{url:base, apiStyle:'namespaced',chosenAt:1},
      }),{key,base});
      const version = await worker.evaluate(async ({base,fingerprint,token}) => {
        await chrome.storage.session.set({smirk_bootstrap_cache_v1:{
          fingerprint, backendUrl:base, accessToken:token, bootstrap:{userId:'offline-test'}, cachedAt:Date.now(),
        }});
        return chrome.runtime.getManifest().version;
      },{base,fingerprint:key.fingerprint,token:randomUUID()});
      console.error(asset, words, 'words', revert ? 'revert' : 'success', phase, version, 'Chromium',ctx.browser().version());
      step = phase + ' unlock';
      const p = await ctx.newPage();
      p.on('pageerror', () => pageErrors++);
      await p.goto('chrome-extension://' + id + '/popup.html?ctx=popup');
      await p.getByTestId('lockscreen-password-input').fill(password);
      await p.getByTestId('lockscreen-unlock-btn').click();
      step = phase + ' open ETH';
      await p.getByTestId('nav-tab-home').click();
      await p.getByTestId('eth-account-open').click();
      const click = name => p.getByRole('button',{name,exact:true}).click();
      const see = text => expect(p.getByText(text,{exact:true})).toBeVisible();
      await click('Check ETH balance');
      if (phase === 'upgrade') {
        step = 'recover saved transfer';
        await see('Saved · check status');
        await see(hash);
        await see(to);
        await see(value + ' ' + asset);
        await see('Maximum fee · ' + limit + ' ETH');
        await click('Check status');
        await see('Pending on Ethereum');
        await request('include');
        await click('Check status');
        await see(revert ? 'Reverted · awaiting finality' : 'Included · awaiting finality');
        await request('finalize');
        await click('Check status');
        await see(outcome);
        await see('Fee · ' + formatUnits(BigInt(receipt.fee),18) + ' ETH');
        step = 'changed receipt must remain saved';
        inject = 'changed';
        await click('Acknowledge result');
        await see('Saved · result unverified');
        inject = '';
        await click('Check status');
        await see(outcome);
        await click('Acknowledge result');
        await see('Check ETH balance');
      } else {
        step = phase + ' balance';
        await click('Select ' + asset);
        for (const coin of ['ETH','USDC','USDT','DAI']) {
          const quantity = coin === 'ETH' ? account.balance : account.tokens[coin];
          await expect(p.locator('#eth-balance-' + coin)).toHaveText(formatUnits(BigInt(quantity),['USDC','USDT'].includes(coin) ? 6 : 18));
        }
        await click('Send ' + asset);
        await p.getByLabel('Recipient address').fill(to);
        await p.getByLabel('Amount in ' + asset).fill(value);
        if (phase === 'previous') {
          step = 'review and submit';
          await click('Review amount and fee');
          await see('Review · ETH mainnet');
          await see(to);
          await see(value + ' ' + asset);
          await click('Confirm and send ' + asset);
          await see('Saved · check status');
          assert(hash);
          await see(hash);
        } else {
          for (inject of ['chain','gas','token']) {
            step = 'reject invalid ' + inject;
            await click('Review amount and fee');
            await expect(p.getByRole('alert')).toBeVisible();
            await expect(p.getByRole('button',{name:'Confirm and send ' + asset})).toHaveCount(0);
          }
          inject = '';
          step = 'next valid review';
          await click('Review amount and fee');
          await see('Review · ETH mainnet');
          await see(to);
        }
      }
      assert.equal(broadcasts,1);
      assert.equal(pageErrors,0);
      assert(!failure);
      await ctx.close();
      ctx = undefined;
    }
    await request('verify',{hash,fee:receipt.fee});
  } finally {
    if (failure) console.error('Request failed at',failure);
    await ctx?.close();
    await proxy.close();
    await rm(tmp,{recursive:true,force:true});
  }
}

run().then(() => process.exit(0), error => {
  console.error('Packaged Ethereum rehearsal failed at',step,failureSite(error));
  process.exit(1);
});
