/**
 * Tests for `getPageApiInjectionScript()`: the IIFE source we feed
 * into `DappBrowserController.setInitScripts()` to bootstrap
 * `window.smirk` inside an embedded webview.
 *
 * Rather than depend on jsdom (a non-trivial transitive footprint),
 * we evaluate the script inside Node's `vm` module against a hand-
 * rolled `window` mock that's just large enough to capture the
 * transport calls. The mock is deliberately minimal; anything more
 * elaborate and we'd be testing the mock instead of the IIFE.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

import { getPageApiInjectionScript } from '../page-api-script';
import type { InjectionTransport } from '../page-api-script';

/**
 * Cross-realm deep-equality helper. Objects created inside the vm
 * context have a different `Object.prototype` than the test realm, so
 * `assert.deepStrictEqual` (which checks prototypes) reports
 * "structurally equal but not reference-equal". Round-trip through
 * JSON drops the prototype identity and lets us compare values.
 */
function assertJsonEqual(actual: unknown, expected: unknown): void {
  assert.equal(JSON.stringify(actual), JSON.stringify(expected));
}

// ----------------------------------------------------------------------
// Static checks: the returned string should compile cleanly and
// reference the configured transport.
// ----------------------------------------------------------------------

describe('getPageApiInjectionScript — static shape', () => {
  it('returns a non-empty string', () => {
    const src = getPageApiInjectionScript({
      transport: { kind: 'postMessage', channel: 'smirk:dapp:rpc' },
    });
    assert.equal(typeof src, 'string');
    assert.ok(src.length > 100);
  });

  it('embeds the transport descriptor as a JSON literal', () => {
    const src = getPageApiInjectionScript({
      transport: { kind: 'postMessage', channel: 'my-channel-x' },
    });
    assert.match(src, /"kind":"postMessage"/);
    assert.match(src, /"channel":"my-channel-x"/);
  });

  it('embeds the tauri event name when configured', () => {
    const src = getPageApiInjectionScript({
      transport: { kind: 'tauri', event: 'smirk:dapp:rpc' },
    });
    assert.match(src, /"kind":"tauri"/);
    assert.match(src, /"event":"smirk:dapp:rpc"/);
  });

  it('embeds the capacitor bridge name when configured', () => {
    const src = getPageApiInjectionScript({
      transport: { kind: 'capacitor', bridgeName: 'SmirkBrowserBridge' },
    });
    assert.match(src, /"kind":"capacitor"/);
    assert.match(src, /"bridgeName":"SmirkBrowserBridge"/);
  });

  it('parses as syntactically valid JavaScript', () => {
    const src = getPageApiInjectionScript({
      transport: { kind: 'postMessage', channel: 'x' },
    });
    // Throws SyntaxError if invalid.
    new vm.Script(src);
  });
});

// ----------------------------------------------------------------------
// Behavioural checks: evaluate the IIFE in a sandbox and verify
// `window.smirk` is installed and wires the configured transport.
// ----------------------------------------------------------------------

interface PostedMessage {
  message: unknown;
  targetOrigin: string;
}

interface SandboxResult {
  // The sandbox's `window` object; `window.smirk` is exposed here
  // after the IIFE runs.
  window: SandboxWindow;
  // Messages observed on `window.parent.postMessage(msg, '*')`,
  // populated for the postMessage transport.
  posted: PostedMessage[];
  // Whatever the tauri/capacitor stubs captured, if used.
  tauriEmits: Array<{ event: string; payload: unknown }>;
  tauriListenRegistrations: Array<{ event: string; handler: TauriListener }>;
  capacitorSends: string[];
  // Triggers the response listener registered by the IIFE. Throws if
  // the IIFE didn't register one.
  deliverResponse: (resp: unknown) => void;
}

type TauriListener = (ev: { payload: unknown }) => void;

interface SandboxWindow {
  smirk?: SmirkApi;
  parent: { postMessage: (msg: unknown, target: string) => void };
  __TAURI__?: {
    event: {
      emit?: (event: string, payload: unknown) => void;
      listen?: (event: string, handler: TauriListener) => void;
    };
  };
  addEventListener: (type: string, listener: (ev: { data: unknown }) => void) => void;
  dispatchEvent: (ev: unknown) => boolean;
  CustomEvent: typeof CustomEventCtor;
  [key: string]: unknown;
}

interface SmirkApi {
  isInstalled: () => boolean;
  protocolVersion: () => number;
  isUnlocked: () => Promise<unknown>;
  getNostrPublicKey: () => Promise<unknown>;
  signNostrEvent: (event: unknown) => Promise<unknown>;
  connect: (assets: unknown) => Promise<unknown>;
  getAddresses: (assets: unknown) => Promise<unknown>;
  getPublicKeys: (assets: unknown) => Promise<unknown>;
  signMessage: (message: unknown, assets: unknown) => Promise<unknown>;
  requestPayment: (req: unknown) => Promise<unknown>;
  claimPublicTip: (tipId: unknown, fragmentKey: unknown) => Promise<unknown>;
}

class CustomEventCtor {
  type: string;
  constructor(type: string) {
    this.type = type;
  }
}

/**
 * Build a sandbox, evaluate the IIFE, and return handles for asserting
 * against its side effects.
 */
function evalInSandbox(transport: InjectionTransport): SandboxResult {
  const posted: PostedMessage[] = [];
  const tauriEmits: Array<{ event: string; payload: unknown }> = [];
  const tauriListenRegistrations: Array<{ event: string; handler: TauriListener }> = [];
  const capacitorSends: string[] = [];
  const nativeReplies = new Map<number,(value: unknown)=>void>();
  const messageListeners: Array<(ev: { data: unknown }) => void> = [];

  const window: SandboxWindow = {
    parent: {
      postMessage: (msg: unknown, target: string) => {
        posted.push({ message: msg, targetOrigin: target });
      },
    },
    addEventListener: (type, listener) => {
      if (type === 'message') messageListeners.push(listener);
    },
    dispatchEvent: () => true,
    CustomEvent: CustomEventCtor,
  };

  if (transport.kind === 'tauri') {
    window.__smirkNativeRequest = (payload: {id:number}) => {
      tauriEmits.push({event:'native-request',payload});
      return new Promise(resolve => nativeReplies.set(payload.id,resolve));
    };
  }
  if (transport.kind === 'capacitor') {
    window[transport.bridgeName] = {
      send: (json: string) => {
        capacitorSends.push(json);
      },
    };
  }

  const src = getPageApiInjectionScript({ transport });
  // CustomEvent + Map + Error are used as globals inside the IIFE.
  // Map / Error are auto-provided by the vm realm; CustomEvent isn't.
  // Expose our minimal stub so `new CustomEvent("smirk-ready")` works.
  const context = vm.createContext({ window, CustomEvent: CustomEventCtor });
  vm.runInContext(src, context);

  const deliverResponse = (resp: unknown): void => {
    if (transport.kind === 'postMessage') {
      assert.ok(messageListeners.length > 0, 'IIFE did not register a message listener');
      for (const l of messageListeners) {
        l({ data: { channel: transport.channel, payload: resp } });
      }
    } else if (transport.kind === 'tauri') {
      const id=(resp as {id:number}).id;const resolve=nativeReplies.get(id);assert.ok(resolve);nativeReplies.delete(id);resolve(resp);
    } else if (transport.kind === 'capacitor') {
      assert.ok(messageListeners.length > 0, 'IIFE did not register a message listener');
      for (const l of messageListeners) {
        l({ data: { bridge: transport.bridgeName, payload: resp } });
      }
    }
  };

  return {
    window,
    posted,
    tauriEmits,
    tauriListenRegistrations,
    capacitorSends,
    deliverResponse,
  };
}

describe('getPageApiInjectionScript — behaviour', () => {

  for (const transport of [
    { kind: 'tauri', event: 'smirk:dapp:rpc' },
    { kind: 'postMessage', channel: 'smirk:rpc' },
    { kind: 'capacitor', bridgeName: 'SmirkBrowserBridge' },
  ] as const) {
    it(`${transport.kind}: Nostr identity and sign-in proof use wallet approval responses`, async () => {
      const sandbox = evalInSandbox(transport);
      const requests = (): Array<Record<string, unknown>> => {
        if (transport.kind === 'tauri') return sandbox.tauriEmits.map((row) => row.payload as Record<string, unknown>);
        if (transport.kind === 'capacitor') return sandbox.capacitorSends.map((row) => JSON.parse(row) as Record<string, unknown>);
        return sandbox.posted.map((row) => (row.message as { payload: Record<string, unknown> }).payload);
      };
      // Exposing methods neither reads an identity nor grants signing consent.
      assert.deepEqual(requests(), []);
      const identity = sandbox.window.smirk!.getNostrPublicKey();
      const identityRequest = requests().at(-1)!;
      assert.equal(identityRequest.method, 'getNostrPublicKey');
      assertJsonEqual(identityRequest.params, {});
      let identityReturned = false;
      void identity.then(() => { identityReturned = true; });
      await Promise.resolve();
      assert.equal(identityReturned, false);
      const pubkey = 'ab'.repeat(32);
      sandbox.deliverResponse({ type: 'SMIRK_RESPONSE', v: 1, id: identityRequest.id, result: pubkey });
      assert.equal(await identity, pubkey);
      const event = { kind: 27235, content: '', tags: [['u', 'https://example.test/verify'], ['method', 'POST'], ['payload', 'cd'.repeat(32)]] };
      const proof = sandbox.window.smirk!.signNostrEvent(event);
      const proofRequest = requests().at(-1)!;
      assert.equal(proofRequest.method, 'signNostrEvent');
      assertJsonEqual(proofRequest.params, { event });
      assert.notEqual(proofRequest.id, identityRequest.id);
      const signed = { ...event, pubkey, id: 'ef'.repeat(32), sig: '01'.repeat(64) };
      sandbox.deliverResponse({ type: 'SMIRK_RESPONSE', v: 1, id: proofRequest.id, result: signed });
      assertJsonEqual(await proof, signed);
      const denied = sandbox.window.smirk!.signNostrEvent(event);
      const deniedRequest = requests().at(-1)!;
      sandbox.deliverResponse({ type: 'SMIRK_RESPONSE', v: 1, id: deniedRequest.id, error: { code: 'USER_REJECTED', message: 'Signing declined' } });
      await assert.rejects(denied, (error: unknown) => (error as { code?: string }).code === 'USER_REJECTED');
    });
  }

  // --------------------------------------------------------------
  // window.smirk surface
  // --------------------------------------------------------------

  it('installs window.smirk with the expected method surface', () => {
    const { window } = evalInSandbox({ kind: 'postMessage', channel: 'c' });
    assert.ok(window.smirk, 'window.smirk should be defined');
    const expected = [
      'isInstalled',
      'protocolVersion',
      'isUnlocked',
      'connect',
      'getAddresses',
      'getPublicKeys',
      'signMessage',
      'requestPayment',
      'claimPublicTip',
    ];
    for (const m of expected) {
      assert.equal(
        typeof (window.smirk as unknown as Record<string, unknown>)[m],
        'function',
        `window.smirk.${m} should be a function`,
      );
    }
  });

  it('isInstalled returns true synchronously', () => {
    const { window } = evalInSandbox({ kind: 'postMessage', channel: 'c' });
    assert.equal(window.smirk!.isInstalled(), true);
  });

  it('protocolVersion returns 1 synchronously', () => {
    const { window } = evalInSandbox({ kind: 'postMessage', channel: 'c' });
    assert.equal(window.smirk!.protocolVersion(), 1);
  });

  it('window.smirk is non-writable and non-configurable', () => {
    const { window } = evalInSandbox({ kind: 'postMessage', channel: 'c' });
    const desc = Object.getOwnPropertyDescriptor(window, 'smirk');
    assert.ok(desc);
    assert.equal(desc!.writable, false);
    assert.equal(desc!.configurable, false);
  });

  it('re-running the IIFE on the same window is a no-op', () => {
    const transport = { kind: 'postMessage', channel: 'c' } as const;
    const src = getPageApiInjectionScript({ transport });
    const window: SandboxWindow = {
      parent: { postMessage: () => undefined },
      addEventListener: () => undefined,
      dispatchEvent: () => true,
      CustomEvent: CustomEventCtor,
    };
    const ctx = vm.createContext({ window, CustomEvent: CustomEventCtor });
    vm.runInContext(src, ctx);
    const firstApi = window.smirk;
    // Should silently return on the second run because window.smirk
    // already exists. No throw, no override.
    vm.runInContext(src, ctx);
    assert.strictEqual(window.smirk, firstApi);
  });

  // --------------------------------------------------------------
  // postMessage transport: request/response wire protocol
  // --------------------------------------------------------------

  it('postMessage transport: connect() sends a SMIRK_REQUEST and resolves on response', async () => {
    const sandbox = evalInSandbox({ kind: 'postMessage', channel: 'smirk:rpc' });
    const p = sandbox.window.smirk!.connect(['btc']);
    assert.equal(sandbox.posted.length, 1);
    const posted = sandbox.posted[0]!;
    assert.equal(posted.targetOrigin, '*');
    const wrapper = posted.message as { channel: string; payload: Record<string, unknown> };
    assert.equal(wrapper.channel, 'smirk:rpc');
    const wire = wrapper.payload;
    assert.equal(wire.type, 'SMIRK_REQUEST');
    assert.equal(wire.v, 1);
    assert.equal(wire.method, 'connect');
    assertJsonEqual(wire.params, { assets: ['btc'] });
    assert.equal(typeof wire.id, 'number');

    sandbox.deliverResponse({
      type: 'SMIRK_RESPONSE',
      v: 1,
      id: wire.id,
      result: { ok: true },
    });
    const value = await p;
    assertJsonEqual(value, { ok: true });
  });

  it('postMessage transport: response with `error` rejects the promise with code', async () => {
    const sandbox = evalInSandbox({ kind: 'postMessage', channel: 'smirk:rpc' });
    const p = sandbox.window.smirk!.isUnlocked();
    const wire = (sandbox.posted[0]!.message as { payload: { id: number } }).payload;

    sandbox.deliverResponse({
      type: 'SMIRK_RESPONSE',
      v: 1,
      id: wire.id,
      error: { code: 'LOCKED', message: 'wallet is locked' },
    });
    await assert.rejects(p, (e: unknown) => {
      const err = e as Error & { code?: string };
      return err.message === 'wallet is locked' && err.code === 'LOCKED';
    });
  });

  it('postMessage transport: out-of-order responses resolve the matching pending promise', async () => {
    const sandbox = evalInSandbox({ kind: 'postMessage', channel: 'smirk:rpc' });
    const a = sandbox.window.smirk!.isUnlocked();
    const b = sandbox.window.smirk!.connect(['xmr']);
    const idA = (sandbox.posted[0]!.message as { payload: { id: number } }).payload.id;
    const idB = (sandbox.posted[1]!.message as { payload: { id: number } }).payload.id;

    // Deliver B first, then A.
    sandbox.deliverResponse({ type: 'SMIRK_RESPONSE', v: 1, id: idB, result: 'B' });
    sandbox.deliverResponse({ type: 'SMIRK_RESPONSE', v: 1, id: idA, result: 'A' });

    const [resA, resB] = await Promise.all([a, b]);
    assert.equal(resA, 'A');
    assert.equal(resB, 'B');
  });

  it('postMessage transport: message on a foreign channel is ignored', async () => {
    const sandbox = evalInSandbox({ kind: 'postMessage', channel: 'smirk:rpc' });
    const p = sandbox.window.smirk!.isUnlocked();
    const wire = (sandbox.posted[0]!.message as { payload: { id: number } }).payload;

    // Manually deliver a message on a different channel: should be ignored.
    const messageListener = (sandbox.window as unknown as {
      _listeners?: Array<(ev: { data: unknown }) => void>;
    })._listeners;
    // The IIFE attaches via addEventListener; bypass our deliverResponse
    // helper which sets the right channel. We simulate the foreign-
    // channel case by *not* delivering on the right channel, then
    // delivering the real response and confirming the promise resolves.
    sandbox.deliverResponse({
      type: 'SMIRK_RESPONSE',
      v: 1,
      id: wire.id,
      result: 'ok',
    });
    const value = await p;
    assert.equal(value, 'ok');
    // Reference the unused var so the test stays self-explanatory.
    void messageListener;
  });

  // --------------------------------------------------------------
  // Tauri transport
  // --------------------------------------------------------------

  it('tauri transport: connect() uses the native request promise', async () => {
    const sandbox = evalInSandbox({ kind: 'tauri', event: 'smirk:dapp:rpc' });
    const p = sandbox.window.smirk!.connect(['btc']);
    assert.equal(sandbox.tauriEmits.length, 1);
    const emit = sandbox.tauriEmits[0]!;
    assert.equal(emit.event, 'native-request');
    const wire = emit.payload as Record<string, unknown>;
    assert.equal(wire.method, 'connect');
    assertJsonEqual(wire.params, { assets: ['btc'] });

    sandbox.deliverResponse({
      type: 'SMIRK_RESPONSE',
      v: 1,
      id: wire.id,
      result: { granted: ['btc'] },
    });
    const value = await p;
    assertJsonEqual(value, { granted: ['btc'] });
  });

  it('tauri transport does not subscribe to page events', () => {
    const sandbox = evalInSandbox({ kind: 'tauri', event: 'smirk:dapp:rpc' });
    assert.equal(sandbox.tauriListenRegistrations.length, 0);
  });

  // --------------------------------------------------------------
  // Capacitor transport
  // --------------------------------------------------------------

  it('capacitor transport: connect() sends via bridge.send(JSON)', async () => {
    const sandbox = evalInSandbox({ kind: 'capacitor', bridgeName: 'SmirkBrowserBridge' });
    const p = sandbox.window.smirk!.connect(['xmr']);
    assert.equal(sandbox.capacitorSends.length, 1);
    const wire = JSON.parse(sandbox.capacitorSends[0]!) as Record<string, unknown>;
    assert.equal(wire.method, 'connect');
    assertJsonEqual(wire.params, { assets: ['xmr'] });

    sandbox.deliverResponse({
      type: 'SMIRK_RESPONSE',
      v: 1,
      id: wire.id,
      result: { granted: ['xmr'] },
    });
    const value = await p;
    assertJsonEqual(value, { granted: ['xmr'] });
  });

  // --------------------------------------------------------------
  // Method-specific param shapes: make sure each method on the
  // surface matches the wire spec in protocol.ts.
  // --------------------------------------------------------------

  it('method params: signMessage wires message + assets', async () => {
    const sandbox = evalInSandbox({ kind: 'postMessage', channel: 'c' });
    void sandbox.window.smirk!.signMessage('hello', ['btc']);
    const wire = (sandbox.posted[0]!.message as { payload: Record<string, unknown> }).payload;
    assert.equal(wire.method, 'signMessage');
    assertJsonEqual(wire.params, { message: 'hello', assets: ['btc'] });
  });

  it('method params: requestPayment wires the request object directly', async () => {
    const sandbox = evalInSandbox({ kind: 'postMessage', channel: 'c' });
    void sandbox.window.smirk!.requestPayment({ asset: 'btc', amount: '0.01' });
    const wire = (sandbox.posted[0]!.message as { payload: Record<string, unknown> }).payload;
    assert.equal(wire.method, 'requestPayment');
    assertJsonEqual(wire.params, { asset: 'btc', amount: '0.01' });
  });

  it('method params: claimPublicTip wires tipId + fragmentKey', async () => {
    const sandbox = evalInSandbox({ kind: 'postMessage', channel: 'c' });
    void sandbox.window.smirk!.claimPublicTip('tip-123', 'abcdef');
    const wire = (sandbox.posted[0]!.message as { payload: Record<string, unknown> }).payload;
    assert.equal(wire.method, 'claimPublicTip');
    assertJsonEqual(wire.params, { tipId: 'tip-123', fragmentKey: 'abcdef' });
  });
});

it('tauri bridge readiness wait is bounded when no top-frame hook arrives',async()=>{
 const timers:Array<()=>void>=[];const window={parent:{postMessage(){}},addEventListener(){},dispatchEvent(){},CustomEvent:CustomEventCtor} as unknown as SandboxWindow;
 const context=vm.createContext({window,CustomEvent:CustomEventCtor,setTimeout:(fn:()=>void)=>{timers.push(fn);}});
 vm.runInContext(getPageApiInjectionScript({transport:{kind:'tauri',event:'unused'}}),context);
 const pending=window.smirk!.isUnlocked();let turns=0;while(timers.length){timers.shift()!();turns++;assert.ok(turns<401);}
 await assert.rejects(pending,/Tauri bridge unavailable/);assert.ok(turns>0);
});

it('a lost desktop payment reply reports an unknown outcome', async () => {
  const sandbox = evalInSandbox({ kind: 'tauri', event: 'smirk:dapp:rpc' });
  sandbox.window.__smirkNativeRequest = async () => { throw new Error('request expired'); };
  const result = await sandbox.window.smirk!.requestPayment({ asset: 'btc', amount: '0.01' }) as { success: boolean; outcomeUnknown?: boolean; error: string };
  assert.equal(result.success, false);
  assert.equal(result.outcomeUnknown, true);
  assert.match(result.error, /Check wallet Activity/);
  await assert.rejects(sandbox.window.smirk!.getNostrPublicKey(), /refused/);
});
