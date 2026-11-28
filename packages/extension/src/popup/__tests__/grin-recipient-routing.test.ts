import './_chrome-stub';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { initialize, grin } from '@smirk/wasm';
import { generateMnemonicPhrase, WalletKeystore, InMemoryStorage, SmirkApi, createChainProviders } from '@smirk/core';
import { armorSlate, dearmorSlate, validateGrinRecipientAddress, startGrinSend, grinOverlay } from '../grin-flows';
import { GrinSessionController } from '../grin-session-controller';
import { grinExtendedKey, grinSlatepackAddress, grinSlatepackSecret } from '../session-signing';

before(async () => {
  chrome.runtime = { getURL: (path: string) => path } as typeof chrome.runtime;
  await initialize(await readFile(new URL('../../../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm', import.meta.url)));
});

// Execute the actual JSX callback, with only its enclosing UI services supplied.
async function sendHandler(overrides: Record<string, unknown> = {}) {
  const source = await readFile(new URL('../index.tsx', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('index.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback: ts.Expression | undefined;
  function visit(n: ts.Node) {
    if (ts.isJsxAttribute(n) && n.name.getText(ast) === 'onGrinBuildSlate' && n.initializer && ts.isJsxExpression(n.initializer)) callback = n.initializer.expression;
    ts.forEachChild(n, visit);
  }
  visit(ast); assert.ok(callback);
  const calls: string[] = []; let sent: Record<string, unknown> | undefined;
  const deps = {
    restoreContext: undefined, wallet: { mnemonic: 'synthetic-not-used-for-derivation' },
    ensureWasmInit: async () => {}, recipientNpubToHex: (value: string) => value === 'npub-test' ? 'explicit-key' : null,
    isNip05Name: (value: string) => value.includes('@'),
    nip05Resolver: { resolve: async () => ({ ok: true, firstSeen: true, resolution: { pubkeyHex: 'resolved-key', npub: 'npub-test' } }), confirmPin: async () => calls.push('pin') },
    confirmAction: async () => { calls.push('confirm'); return true; },
    actionDialog: { signal: new AbortController().signal }, assertDialogCurrent: () => {}, assertGrinSession: () => {},
    instanceHomeDomain: () => 'example.invalid', encodeNpub: () => 'previous-npub', hexToBytes: () => new Uint8Array(32), shortNpub: (value: string) => value,
    validateGrinRecipientAddress,
    authorizeOperation: async () => { calls.push('authorize'); }, getActiveNostrIdentity: async () => ({}), requireNostrKeySource: () => ({}),
    api: { getGrinAddressUser: () => { throw new Error('Unverified address lookup reached'); } }, grinUserId: 'local', buildSlatepackChannels: () => ({}),
    getGrinController: async () => ({ startSend: async (args: Record<string, unknown>) => { sent = args; return { sessionRef: { slateId: 'synthetic' }, phase: 'prepared' }; } }),
    ...overrides,
  };
  const js = ts.transpileModule(`(${callback.getText(ast)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  const handler = new Function(...Object.keys(deps), `return ${js}`)(...Object.values(deps));
  return { handler, calls, sent: () => sent };
}

test('Actual send callback preserves a bare destination and never upgrades registration to routing authority', async () => {
  const address = grinSlatepackAddress(generateMnemonicPhrase());
  const f = await sendHandler();
  assert.ok((await f.handler({ amountAtomic: 100, toAddress: address })).ok);
  assert.equal(f.sent()?.recipientSlatepackAddress, address);
  assert.equal(f.sent()?.recipientPubkeyHex, undefined);
  assert.equal(f.sent()?.recipientUserId, undefined);
  assert.deepEqual(f.calls, ['authorize']);
});

test('Actual send callback builds a "Slatepack only" send (toAddress exactly empty) with no recipient', async () => {
  // SendWizard emits '' for the Slatepack only toggle; refusing it broke every manual Grin send.
  const f = await sendHandler();
  assert.ok((await f.handler({ amountAtomic: 100, toAddress: '' })).ok);
  assert.equal(f.sent()?.recipientSlatepackAddress, undefined);
  assert.equal(f.sent()?.recipientPubkeyHex, undefined);
  assert.deepEqual(f.calls, ['authorize']);
});

test('Actual send callback refuses malformed supplied addresses before operation authorization', async () => {
  for (const address of [' ', 'grin1invalid', 'not-an-address']) {
    const f = await sendHandler();
    assert.equal((await f.handler({ amountAtomic: 100, toAddress: address })).ok, false);
    assert.deepEqual(f.calls, []); assert.equal(f.sent(), undefined);
  }
});

test('Explicit npub and confirmed NIP05 routes remain explicit, with cancellation before authorization', async () => {
  for (const [address, key, calls] of [['npub-test', 'explicit-key', ['authorize']], ['alice@example.invalid', 'resolved-key', ['confirm', 'authorize']]] as const) {
    const f = await sendHandler(); assert.ok((await f.handler({ amountAtomic: 100, toAddress: address })).ok);
    assert.equal(f.sent()?.recipientPubkeyHex, key); assert.equal(f.sent()?.recipientSlatepackAddress, undefined);
    assert.deepEqual(f.calls, calls);
  }
  const changed = await sendHandler({ nip05Resolver: {
    resolve: async () => ({ ok: true, keyChanged: true, resolution: { pubkeyHex: 'replacement-key', npub: 'npub-test' } }),
    confirmPin: async () => { changed.calls.push('pin'); },
  } });
  assert.ok((await changed.handler({ amountAtomic: 100, toAddress: 'alice@example.invalid' })).ok);
  assert.deepEqual(changed.calls, ['confirm', 'pin', 'authorize']);
  assert.equal(changed.sent()?.recipientPubkeyHex, 'replacement-key');
  const f = await sendHandler({ confirmAction: async () => false });
  assert.equal((await f.handler({ amountAtomic: 100, toAddress: 'alice@example.invalid' })).ok, false);
  assert.deepEqual(f.calls, []); assert.equal(f.sent(), undefined);
});

test('Real generated-key S1 armor decrypts only for the typed slatepack key, with no plaintext fallback', () => {
  const recipient = generateMnemonicPhrase(), attacker = generateMnemonicPhrase();
  const s1 = JSON.parse(grin.senderInitS1(randomUUID(), 10n, 1n, 'plain', null, null,
    grin.randomSecretNonce(), grin.randomSecretNonce(), grin.randomSecretNonce())).slate_json;
  const address = grinSlatepackAddress(recipient);
  const armored = armorSlate(s1, undefined, address);
  assert.equal(grin.slateV4ToBinHex(dearmorSlate(armored, grinSlatepackSecret(recipient))), grin.slateV4ToBinHex(s1));
  assert.throws(() => dearmorSlate(armored, grinSlatepackSecret(attacker)));
  assert.throws(() => dearmorSlate(armored));
  assert.throws(() => armorSlate(s1, undefined, 'grin1invalid'));
  assert.throws(() => armorSlate(s1, undefined, ''));
});

test('Actual send flow validates before selection and encrypts to captured address even with transport npub', async (t) => {
  const mnemonic = generateMnemonicPhrase(), recipient = generateMnemonicPhrase(), attacker = generateMnemonicPhrase();
  const keystore = new WalletKeystore(new InMemoryStorage());
  const wallet = await keystore.createWallet({ mnemonic, password: randomBytes(32).toString('hex'), iterations: 1000 });
  const client = new SmirkApi('https://public-test.invalid');
  const controller = await GrinSessionController.open({ keystore, wallet, client, registry: createChainProviders(client) });
  const calls: string[] = []; let retained: { armored: string; slateJson: string; contextJson: string; inputsJson: string; ownOutputJson: string } | undefined;
  try {
    t.mock.method(controller, 'captureSendChannel', async () => { calls.push('capture'); return { channel: null, counterparty: {} }; });
    t.mock.method(controller, 'withSelection', async (fn: () => Promise<unknown>) => { calls.push('select'); return fn(); });
    const args = { controller, mnemonic, senderSlatepackAddress: grinSlatepackAddress(mnemonic), recipientSlatepackAddress: 'grin1invalid', recipientPubkeyHex: 'transport-key', channels: {} as never, amount: 1_000_000_000 };
    await assert.rejects(startGrinSend(args)); assert.equal(calls.length, 0);
    const ext = JSON.parse(grinExtendedKey(mnemonic));
    const output = grin.createInvoice({ extended_private_key_hex: ext.extended_private_key_hex, amount: 100_000_000_000, fee: 0, kernel_kind: 'plain', output_path: [0,0,0,0], kernel_offset_hex: grin.randomSecretNonce(), receiver_kernel_nonce_hex: grin.randomSecretNonce(), bp_rewind_nonce_hex: grin.randomSecretNonce(), bp_private_nonce_hex: grin.randomSecretNonce() }).output;
    t.mock.method(controller, 'fetchSpendable', async () => ({ outputs: [output] }));
    t.mock.method(grinOverlay, 'reserveNextChildIndex', async () => { calls.push('reserve'); return 1; });
    t.mock.method(grinOverlay, 'addPending', async () => { calls.push('hold'); });
    t.mock.method(controller, 'retainInitial', async (_flow: string, data: typeof retained) => { retained = data; return { slateId: 'synthetic' }; });
    t.mock.method(controller, 'expose', async () => ({ phase: 'prepared' }));
    args.recipientSlatepackAddress = grinSlatepackAddress(recipient);
    t.mock.method(controller, 'captureSendChannel', async () => {
      args.recipientSlatepackAddress = grinSlatepackAddress(attacker); // caller mutation during await must not retarget encryption
      return { channel: null, counterparty: {} };
    });
    await startGrinSend(args);
    assert.ok(retained); assert.ok(calls.includes('reserve'));
    assert.equal(grin.slateV4ToBinHex(dearmorSlate(retained.armored, grinSlatepackSecret(recipient))), grin.slateV4ToBinHex(retained.slateJson));
    assert.throws(() => dearmorSlate(retained!.armored, grinSlatepackSecret(attacker)));
    assert.throws(() => dearmorSlate(retained!.armored));
    const reply = grin.signIncomingSendSlate({
      extended_private_key_hex: JSON.parse(grinExtendedKey(recipient)).extended_private_key_hex,
      s1_slate_json: dearmorSlate(retained.armored, grinSlatepackSecret(recipient)),
      output_path: [0,0,0,0], receiver_kernel_nonce_hex: grin.randomSecretNonce(),
      bp_rewind_nonce_hex: grin.randomSecretNonce(), bp_private_nonce_hex: grin.randomSecretNonce(),
    });
    const finalize = { s2_slate_json: reply.slate_json, sender_context_json: retained.contextJson,
      sender_inputs: JSON.parse(retained.inputsJson), change_output: JSON.parse(retained.ownOutputJson) };
    const canonical = grin.prepareFinalizeSend(finalize);
    assert.ok(grin.finalizeSendSlate({ ...finalize, s2_slate_json: canonical }).tx_bytes_hex);
    const tampered = JSON.parse(reply.slate_json); tampered.amt = '1';
    assert.throws(() => grin.prepareFinalizeSend({ ...finalize, s2_slate_json: JSON.stringify(tampered) }));

  } finally { t.mock.restoreAll(); await controller.close(); keystore.lock(); }
});
