import '../../popup/__tests__/_chrome-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { UnlockedWallet } from '@smirk/core';
import type { ApprovalRequest } from '@such-software/smirk-dapp-api';
import type { ApprovalApproval } from '@smirk/ui';
import { executeApproval, type ExecuteApprovalDeps } from '../execute-approval';

for (const kind of ['signMessage', 'signNostrEvent', 'appEncKey', 'appSealOpen', 'nostrCrypt'] as const) {
  test(`${kind} cannot execute when operation authorization is canceled`, async () => {
    let requested: string | undefined;
    let initialized = false;
    const deps = {
      wallet: { fingerprint: 'fixture-wallet' } as UnlockedWallet,
      async authorizeOperation(operation: string) {
        requested = operation;
        throw new Error('Password confirmation canceled');
      },
      async ensureWasmInit() { initialized = true; },
      assertOperationSession() {},
    } as unknown as ExecuteApprovalDeps;
    // A signable message, so the operation authorization is what stops it.
    const request = { kind, origin: { origin: 'https://example.test' }, message: 'hello', sessionCovered: true, firstGrant: false } as unknown as ApprovalRequest;
    await assert.rejects(executeApproval(request, { kind } as ApprovalApproval, deps), /canceled/);
    assert.equal(requested, 'sign');
    assert.equal(initialized, false, 'canceled authorization must stop before private-key work');
  });
}

test('a money-tier Nostr signature uses the send policy without a second prompt', async () => {
  const operations: string[] = [];
  const deps = {
    wallet: { fingerprint: 'fixture-wallet' } as UnlockedWallet,
    async authorizeOperation(operation: string) { operations.push(operation); throw new Error('Canceled'); },
  } as unknown as ExecuteApprovalDeps;
  const request = { kind: 'signNostrEvent', tier: 'money', origin: { origin: 'https://example.test' } } as ApprovalRequest;
  await assert.rejects(executeApproval(request, { kind: 'signNostrEvent' }, deps), /Canceled/);
  assert.deepEqual(operations, ['send']);
});

test('navigation during the password wait refuses before a signature or approval result', async () => {
  let resume!:()=>void;let reached=false;let checks=0;
  const deps={wallet:{fingerprint:'fictional'} as UnlockedWallet,
    authorizeOperation:async()=>{await new Promise<void>(resolve=>{resume=resolve;});},ensureWasmInit:async()=>{},
    assertOperationSession:()=>{checks++;},api:{getBaseUrl:()=> 'https://example.test',getBackendGeneration:()=>1,getWalletApiStyle:()=> 'namespaced'},commitEffect:async()=>{reached=true;throw Error('document canceled');},
  } as unknown as ExecuteApprovalDeps;
  const request={kind:'signMessage',origin:{origin:'https://example.test'},message:'hello',assets:['btc']} as ApprovalRequest;
  const pending=executeApproval(request,{kind:'signMessage'} as ApprovalApproval,deps);await Promise.resolve();assert.equal(reached,false);resume();
  await assert.rejects(pending,/document canceled/);assert.equal(reached,true);assert.ok(checks>0);
});

test('a connection grant cannot complete when its document effect is refused', async()=>{
  const deps={wallet:{fingerprint:'fictional'} as UnlockedWallet,ensureWasmInit:async()=>{},assertOperationSession:()=>{},api:{getBaseUrl:()=> 'https://example.test',getBackendGeneration:()=>1,getWalletApiStyle:()=> 'namespaced'},commitEffect:async()=>{throw Error('document canceled');}} as unknown as ExecuteApprovalDeps;
  const request={kind:'connect',origin:{origin:'https://example.test'},requestedAssets:['btc']} as ApprovalRequest;
  await assert.rejects(executeApproval(request,{kind:'connect',approvedAssets:['btc']} as ApprovalApproval,deps),/document canceled/);
});

test('backend change during password prompt refuses before native effect commit',async()=>{
 let resume!:()=>void;let backend='https://first.example',commits=0;
 const deps={wallet:{fingerprint:'fictional'} as UnlockedWallet,api:{getBaseUrl:()=>backend,getBackendGeneration:()=>1,getWalletApiStyle:()=> 'namespaced'},authorizeOperation:async()=>{await new Promise<void>(resolve=>{resume=resolve;});},ensureWasmInit:async()=>{},assertOperationSession:()=>{},commitEffect:async()=>{commits++;}} as unknown as ExecuteApprovalDeps;
 const request={kind:'signMessage',origin:{origin:'https://site.example'},message:'hello',assets:['btc']} as ApprovalRequest;
 const pending=executeApproval(request,{kind:'signMessage'} as ApprovalApproval,deps);await Promise.resolve();backend='https://second.example';resume();await assert.rejects(pending,/Backend changed/);assert.equal(commits,0);
});

test('wallet revocation while native effect commit waits prevents signing',async()=>{
 let finish!:()=>void;let revoked=false;let reached=false;
 const deps={wallet:{fingerprint:'fictional'} as UnlockedWallet,api:{getBaseUrl:()=> 'https://backend.example',getBackendGeneration:()=>1,getWalletApiStyle:()=> 'namespaced'},authorizeOperation:async()=>{},ensureWasmInit:async()=>{},assertOperationSession:()=>{if(revoked)throw Error('wallet revoked');},commitEffect:async()=>{reached=true;await new Promise<void>(resolve=>{finish=resolve;});}} as unknown as ExecuteApprovalDeps;
 const request={kind:'signMessage',origin:{origin:'https://site.example'},message:'hello',assets:['btc']} as ApprovalRequest;
 const pending=executeApproval(request,{kind:'signMessage'} as ApprovalApproval,deps);for(let i=0;i<10&&!reached;i++)await Promise.resolve();assert.equal(reached,true);revoked=true;finish();await assert.rejects(pending,/wallet revoked/);
});

test('backend ABA during password prompt refuses even when URL returns to its original value',async()=>{
 let resume!:()=>void;let generation=1,commits=0;
 const deps={wallet:{fingerprint:'fictional'} as UnlockedWallet,api:{getBaseUrl:()=> 'https://backend.example',getBackendGeneration:()=>generation,getWalletApiStyle:()=> 'namespaced'},authorizeOperation:async()=>{await new Promise<void>(resolve=>{resume=resolve;});},ensureWasmInit:async()=>{},assertOperationSession:()=>{},commitEffect:async()=>{commits++;}} as unknown as ExecuteApprovalDeps;
 const request={kind:'signMessage',origin:{origin:'https://site.example'},message:'hello',assets:['btc']} as ApprovalRequest;
 const pending=executeApproval(request,{kind:'signMessage'} as ApprovalApproval,deps);await Promise.resolve();generation+=2;resume();await assert.rejects(pending,/Backend changed/);assert.equal(commits,0);
});
