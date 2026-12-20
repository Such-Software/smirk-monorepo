import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atViewport } from './at-viewport';
import { closedPrivateNativeModule } from '../fixtures/closed-private-native-module';
import { bundledThemeFonts, expectNoHorizontalOverflow, expectControlReachable } from './theme-layout-assertions';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../..');
let script: string;

// Real account component, shell, core storage and WASM. A throwaway wallet
// runs against intercepted fixtures only. The first relay loses its reply.
test.beforeAll(async () => {
  const result = await build({
    stdin: {resolveDir:here, loader:'tsx', contents:`
      import {render} from 'preact';
      import {useState} from 'preact/hooks';
      import {InMemoryStorage, RouteController, SessionStateStore, api} from '@smirk/core';
      import {StateProvider} from '../../ui/src/state/hooks';
      import {AppShell} from '../../ui/src/components/shell/AppShell';
      import {EthereumAccount} from '../../extension/src/popup/routes/ethereum-account';
      import {applyTheme, defaultTheme, listThemes} from '../../ui/src/themes';
      window.reviewThemes = () => listThemes().map(theme => {
        applyTheme(theme);
        const main = document.querySelector('main');
        const result = {id:theme.id, x:main.scrollWidth-main.clientWidth, y:main.scrollHeight-main.clientHeight}; applyTheme(defaultTheme); return result;
      });
      applyTheme(defaultTheme);
      const store = new SessionStateStore(new InMemoryStorage());
      api.setAccessToken(crypto.randomUUID());
      const wallet = {seed:crypto.getRandomValues(new Uint8Array(64))};
      function Home() {
        const [online,setOnline] = useState(true);
        window.changeSupport = supported => {
          api.setAccessToken(supported ? crypto.randomUUID() : null);
          setOnline(supported);
        };
        return <EthereumAccount key={String(online)} wallet={wallet} hidden={false} available={online}
          transfers={online} tokens={online && location.search === '?tokens'} onBack={()=>{}}/>;
      }
      const home = <Home/>;
      render(<StateProvider store={store} router={new RouteController(store)}>
        <AppShell layout={document.documentElement.dataset.surface === 'popup' ? 'popup' : 'auto'} routes={{home}} brand={{label:'Smirk'}} onLock={()=>{}}/>
      </StateProvider>,document.getElementById('root'));
    `},
    write:false, bundle:true, format:'iife', platform:'browser', jsx:'automatic', jsxImportSource:'preact',
    logLevel:'silent', plugins:[bundledThemeFonts(),closedPrivateNativeModule(root),{
      name:'disposable-eth-context',
      setup(b) {
        b.onResolve({filter:/^\.\.\/(singletons|operation-auth|wasm-init)$/},args =>
          args.importer.endsWith('/routes/ethereum-account.tsx') ? {path:args.path,namespace:'fixture'} : undefined);
        b.onLoad({filter:/.*/, namespace:'fixture'}, () => ({ resolveDir:here, contents:`
          import {InMemoryStorage} from '@smirk/core';
          import {initializeWithArtifactDigest} from '@smirk/wasm';
          export const storage = new InMemoryStorage();
          export const assertOperationSession = () => {};
          export const authorizeOperation = async () => {};
          export const ensureWasmInit = async () => {
            const res = await fetch('/test.wasm');
            await initializeWithArtifactDigest(await res.arrayBuffer());
          };
        `}));
      },
    }],
  });
  script = result.outputFiles[0]!.text;
});

for (const viewport of [{width:320,height:560},{width:380,height:600},{width:1018,height:723}]) {
  for (const asset of ['ETH','USDC','USDT','DAI']) atViewport(viewport, asset + ' review and lost response recovery at ' + viewport.width, async ({page}) => {
    let attempts = 0, receipts = 0, hash = '', requests = 0, reads = 0;
    const headers = {'access-control-allow-origin':'*','access-control-allow-headers':'*'};
    await page.route('**/*', async route => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({headers});
      const path = new URL(req.url()).pathname;
      if (path === '/') return route.fulfill({contentType:'text/html', body:
        '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/popup.css"><div id="root"></div>'});
      if (path === '/popup.css') return route.fulfill({path:join(root,'packages/extension/src/popup/styles.css')});
      if (path === '/test.wasm') return route.fulfill({path:join(root,'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm')});
      if (req.method() !== 'POST' || !path.includes('/wallet/eth/')) return route.abort();
      requests++;
      const input = req.postDataJSON();
      const account = {tokens:input.tokens ? {USDC:'0x12d687',USDT:'0x12d687',DAI:'0xde0b6b3a7640000'} : undefined,chain_id:1,address:input.address ?? input.from,block:34567,
        timestamp:Math.floor(Date.now()/1000),balance:'0xde0b6b3a7640000',nonce:0,base_fee:'0x2',priority_fee:'0x1'};
      if (path.endsWith('/account')) {
        if (++reads === 2) return route.fulfill({headers,status:503,json:{}});
        return route.fulfill({headers,json:account});
      }
      if (path.endsWith('/estimate')) {
        expect(input.token ?? 'ETH').toBe(asset);
        return route.fulfill({headers,json:{...input,account,gas:input.token ? 70000 : 21000,token_balance:'0xde0b6b3a7640000'}});
      }
      if (path.endsWith('/broadcast')) {
        attempts++;
        hash = input.hash;
        if (asset === 'USDT') return route.fulfill({headers,status:400,json:{}});
        return route.abort();
      }
      if (path.endsWith('/receipt')) {
        expect(input.transfer?.token ?? 'ETH').toBe(asset);
        expect(input.hash).toBe(hash);
        if (++receipts === 1) return route.fulfill({headers,status:503,json:{}});
        if (receipts === 2) return route.fulfill({headers,json:{hash,stage:'pending',block:null,fee:null}});
        return route.fulfill({headers,json:receipts === 3 ? {hash,stage:'unknown',block:null,fee:null} :
          {hash,stage:receipts === 4 ? 'finalized' : 'failed',block:34568,fee:'0x5208'}});
      }
      return route.abort();
    });
    await page.goto('https://wallet.test/' + (asset === 'ETH' ? '' : '?tokens'));
    // Cover the real action-popup context. For the narrower tab, bound the
    // host explicitly so Firefox letterboxing cannot give it extra space.
    if (viewport.width === 380) await page.evaluate(() => document.documentElement.dataset.surface = 'popup');
    if (viewport.width === 320) await page.addStyleTag({content:'html,body{width:320px;height:560px}'});
    await page.addScriptTag({content:script});
    const click = async (name: string) => {
      const control = page.getByRole('button',{name,exact:true});
      await expect(control).toBeEnabled({timeout:5000});
      const overflowByTheme = await page.evaluate(() => {
        const app = window as unknown as {reviewThemes:()=>Array<{id:string;x:number;y:number}>};
        return app.reviewThemes().filter(t=>t.x>1 || t.y>1);
      });
      expect(overflowByTheme, name).toEqual([]);
      await expectNoHorizontalOverflow(page);
      // Check before scrollIntoView can hide an offscreen sibling action.
      const overflow = await page.locator('main').evaluate(el => Math.max(el.scrollWidth - el.clientWidth,
        ...Array.from(el.querySelectorAll('div'), node => node.scrollWidth - node.clientWidth)));
      expect(overflow).toBeLessThanOrEqual(1);
      await expectControlReachable(control);
      expect(await page.locator('main').evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
      await control.click();
    };
    await click('Show receive address');
    const receive = await page.getByText(/^0x[0-9a-fA-F]{40}$/).innerText();
    await click('‹ Back');
    expect(requests).toBe(0);
    await click('Check ETH balance');
    if (asset !== 'ETH') {
      await click('Select ' + asset);
      await click('Receive ' + asset);
      await expect(page.getByText('Use Ethereum mainnet only.')).toBeVisible();
      await click('‹ Back');
    }
    await click('Send ' + asset);
    await page.getByLabel('Recipient address').fill('0x'+'1'.repeat(40));
    const amount = asset === 'USDT' || asset === 'USDC' ? '1.234567' : '0.123456789012345678';
    await page.getByLabel('Amount in ' + asset).fill(amount);
    await click('Review amount and fee');
    await expect(page.getByText(amount + ' ' + asset,{exact:true})).toBeVisible();
    if (asset !== 'ETH') {
      await expect(page.getByText('Maximum fee · 0.00000000000035 ETH')).toBeVisible();
      await expect(page.getByText(/Total up to/)).toHaveCount(0);
    } else await expect(page.getByText('Total up to 0.123456789012450678 ETH')).toBeVisible();
    expect(attempts).toBe(0);
    await click('Confirm and send ' + asset);
    await expect(page.getByText(asset === 'USDT' ? 'Relay refused. Check your ETH balance and fees before retrying.' : 'Saved · check status')).toBeVisible();
    const before = requests;
    // Losing both the capability and authenticated session must leave the
    // encrypted transfer and the local Receive address reachable.
    const support = (available:boolean) => page.evaluate(value => {
      (window as unknown as {changeSupport:(ok:boolean)=>void}).changeSupport(value);
    },available);
    await support(false);
    await click('Check saved transfer');
    await expect(page.getByText(hash,{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'Check status'})).toBeDisabled();
    await click('View account');
    await click('Show receive address');
    await expect(page.getByText(receive,{exact:true})).toBeVisible();
    await click('‹ Back');
    await click('‹ Transfer');
    expect(requests).toBe(before);
    await support(true);
    await click('Check ETH balance');
    await click('Check status');
    await expect(page.getByRole('alert')).toHaveText('Saved. Status unavailable. Check again later.');
    await click('Check status');
    await expect(page.getByText('Pending on Ethereum')).toBeVisible();
    await click('View account');
    await click('Check ETH balance');
    await expect(page.getByRole('alert')).toHaveText(/Balance unavailable/);
    await click('Show receive address');
    await expect(page.getByText(receive,{exact:true})).toBeVisible();
    await click('‹ Back');
    await click('Check ETH balance');
    await expect(page.getByText('At block 34567')).toBeVisible();
    if (asset !== 'ETH') {
      await click('Select ETH');
      await click('Receive ETH');
      await expect(page.getByText(receive,{exact:true})).toBeVisible();
      await click('‹ Back');
    }
    await expect(page.getByRole('button',{name:/^Send /})).toHaveCount(0);
    await click('‹ Transfer');
    await expect(page.getByText(hash,{exact:true})).toBeVisible();
    await expect(page.getByText(amount + ' ' + asset,{exact:true})).toBeVisible();
    await click('Check status');
    await click('Review retry');
    await click('Resend identical transfer');
    await expect(page.getByText('Transfer finalized')).toBeVisible();
    await click('Acknowledge result');
    await expect(page.getByRole('alert')).toHaveText('Saved · result unverified');
    await expect(page.getByText('Transfer finalized')).toHaveCount(0);
    await click('Check status');
    await expect(page.getByText('Transfer failed · fee charged')).toBeVisible();
    await click('Acknowledge result');
    await expect(page.getByRole('button',{name:'Check ETH balance'})).toBeVisible();
    expect(attempts).toBe(1);
  });
}
