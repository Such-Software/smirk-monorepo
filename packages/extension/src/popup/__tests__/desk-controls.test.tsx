import './_chrome-stub';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {h,render} from 'preact';
import {act} from 'preact/test-utils';
import type {UnlockedWallet} from '@smirk/core';
import {StateProvider} from '@smirk/ui';
import {byTestId,click,installMiniDom,miniDocument} from '../../../../ui/src/components/__tests__/mini-dom';
import {DeskControls} from '../desk-controls';
import {DeskPublisher} from '../wallet-review';
import {installDeskWriter, type DeskSnapshot} from '../desk-status';
import {walletKeystore} from '../singletons';

test('Desktop setting starts a one-way pending signal, stops it and revokes on wallet lock', async t => {
  const restore = installMiniDom();
  const root = miniDocument.createElement('div');
  const previous = Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{configurable:true,value:new EventTarget()});
  t.after(() => {
    render(null,root as unknown as Element);
    restore();
    if (previous) Object.defineProperty(globalThis,'window',previous);
    else Reflect.deleteProperty(globalThis,'window');
  });
  const wallet = {fingerprint:'synthetic'} as UnlockedWallet;
  const owner = new AbortController();
  t.mock.method(walletKeystore,'captureSessionSignal',()=>owner.signal);
  t.mock.method(walletKeystore,'assertUnlockedWallet',(value:unknown)=>assert.equal(value,wallet));
  const messages:(DeskSnapshot|null)[] = [];
  installDeskWriter(async snapshot => {messages.push(snapshot);});
  const store = {load:async()=>({wizards:{},pendingOutgoing:[{asset:'wow'}]}),subscribe:()=>()=>{}};
  await act(async () => {
    render(h(StateProvider,{store:store as never,router:{} as never,
      children:[h(DeskControls,{wallet}), h(DeskPublisher,{wallet,session:null,swap:false})]}),
      root as unknown as Element);
  });
  const settle = () => act(()=>new Promise<void>(resolve=>setImmediate(resolve)));
  await settle();
  assert.deepEqual(messages,[]);
  async function toggle() {
    await act(async()=>{assert.ok(click(byTestId(root,'desk-status-toggle')!));});
    await settle();
  }
  await toggle();
  const expected = {btc:'unknown',ltc:'unknown',xmr:'unknown',wow:'unknown',pending:true,review:false};
  assert.deepEqual(messages,[expected]);
  await toggle();
  assert.deepEqual(messages,[expected,null]);
  await toggle();
  owner.abort();
  await settle();
  assert.deepEqual(messages,[expected,null,expected,null]);
});
