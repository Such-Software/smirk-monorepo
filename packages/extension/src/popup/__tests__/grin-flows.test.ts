/**
 * Pure fee, scan-policy and ownership-routing regressions. Authored exchanges
 * require the real sealed-session controller and are exercised by the native
 * and browser ceremony suites, not raw-context mocks here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chainProviders, GrinPendingOverlay, createMemoryGrinPendingStore, fetchAllBalances,
  invalidateCapabilities, peekCapabilities, requiredRestorePowBits, generateMnemonicPhrase,
  type BackendCapabilities, type CapabilitiesApi,
} from '@smirk/core';
import { GrinSessionRefusal } from '@smirk/core/internal/wallet-authority';
import { grin as wasmGrin } from '@smirk/wasm';
import {
  processGrinS2, processGrinI2, cancelGrinSend, startGrinSend, startGrinInvoice,
  signGrinInvoice, signIncomingGrinSlate, resolveGrinSpendable, captureGrinScan, calcGrinFee, resolveGrinFee,
} from '../grin-flows';

type AnyFn = (...args: unknown[]) => unknown;
type Path = [number, number, number, number];
const wasm = wasmGrin as unknown as Record<string, AnyFn>;
const originalProvider = chainProviders.grin();
const originalWasm = Object.fromEntries([
  'deriveExtendedKey', 'deriveExtendedKeyLegacyBip39', 'verifyOutput', 'identifyOutput',
].map(name => [name, wasm[name]]));
test.beforeEach(() => {
  invalidateCapabilities();
  // Resolver tests observe ownership decisions, not key derivation. No fixed
  // seed or private key is persisted in this fixture.
  const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
  wasm.deriveExtendedKey = () => JSON.stringify({ extended_private_key_hex: key });
  wasm.deriveExtendedKeyLegacyBip39 = () => key;
  wasm.verifyOutput = () => false;
  wasm.identifyOutput = () => null;
});
test.afterEach(() => {
  Object.assign(wasm, originalWasm);
  chainProviders.setGrin(originalProvider);
  invalidateCapabilities();
});

// resolveGrinFee: the fee/change decision the builder must agree with. The builder
// emits change iff total-(amount+fee) > 0, so these lock the two windows that used
// to produce node-rejected or spuriously-failed sends near an exact-balance spend.
test('resolveGrinFee: comfortable surplus keeps a change output at the 2-output fee', () => {
  const inputs = 2;
  const fee2 = calcGrinFee(inputs, 2, 1);
  const amount = 1_000_000_000;
  const total = amount + fee2 + 5_000_000_000; // clearly worth a change output
  const r = resolveGrinFee(total, amount, inputs);
  assert.equal(r.hasChange, true);
  assert.equal(r.fee, fee2);
  assert.ok(total - amount - r.fee > 0, 'builder will emit a change output');
});

test('resolveGrinFee: exact 2-output match folds into the fee (no change, fee >= 1-output min)', () => {
  const inputs = 2;
  const fee1 = calcGrinFee(inputs, 1, 1);
  const fee2 = calcGrinFee(inputs, 2, 1);
  const amount = 1_000_000_000;
  const total = amount + fee2; // the exact-match window
  const r = resolveGrinFee(total, amount, inputs);
  assert.equal(r.hasChange, false);
  assert.equal(total - amount - r.fee, 0, 'builder emits NO change output');
  assert.ok(r.fee >= fee1, 'fee never dips below the 1-output minimum (no low-fee reject)');
});

test('resolveGrinFee: sub-change-cost surplus folds into the fee, never underfunds inputs', () => {
  const inputs = 2;
  const fee1 = calcGrinFee(inputs, 1, 1);
  const fee2 = calcGrinFee(inputs, 2, 1);
  const amount = 1_000_000_000;
  // surplus sits strictly between the 1- and 2-output fees: too small for change.
  const total = amount + fee1 + Math.floor((fee2 - fee1) / 2);
  const r = resolveGrinFee(total, amount, inputs);
  assert.equal(r.hasChange, false);
  assert.equal(total - amount - r.fee, 0, 'no change output; inputs exactly cover amount+fee');
  assert.ok(r.fee >= fee1 && r.fee <= fee2, 'fee stays within [1-output, 2-output] bounds');
});

const authoringEntries = {
  startGrinSend, startGrinInvoice, processGrinS2, processGrinI2,
  signGrinInvoice, signIncomingGrinSlate, cancelGrinSend,
};
for (const [name, entry] of Object.entries(authoringEntries)) {
  test(`${name} refuses legacy or structurally forged custody before side effects`, async () => {
    let touched = false;
    const forbidden = () => { touched = true; throw new Error('Unadmitted authoring side effect'); };
    const forged = new Proxy({}, { get: forbidden });
    for (const controller of [undefined, forged]) {
      const args = new Proxy({ controller }, {
        get: (target, property) => property === 'controller' ? target.controller : forbidden(),
      });
      await assert.rejects(() => entry(args as never), error => {
        assert.ok(error instanceof GrinSessionRefusal);
        assert.equal(error.cause, 'wallet_identity');
        return true;
      });
    }
    assert.equal(touched, false, 'closed entry never reads a key, context, provider or channel');
  });
}

const COMMIT_A = '09'.repeat(33);
const COMMIT_B = '0a'.repeat(33);
const COMMIT_C = '0b'.repeat(33);
const canonicalKeyId = (index: number, depth = 4) => depth.toString(16).padStart(2, '0')
  + '00000000'.repeat(2) + index.toString(16).padStart(8, '0') + '00000000';
type ScanOutput = {
  commit: string; value: number; height: number; mmr_index: number;
  is_coinbase: boolean; lock_height: number; key_id: string | null;
};
function output(commit: string, keyId: string | null, overrides: Partial<ScanOutput> = {}): ScanOutput {
  return { commit, value: 5_000_000_000, height: 100, mmr_index: 1,
    is_coinbase: false, lock_height: 0, key_id: keyId, ...overrides };
}
function stubScanProvider(
  outputs: ScanOutput[], height: number,
  ownership: { verified?: (commit: string, path: Path) => boolean; identified?: (commit: string) => Path | null } = {},
) {
  chainProviders.setGrin({
    asset: 'grin', capabilities: {} as never,
    scan: async () => ({ data: { outputs, total_balance: 0, last_pmmr_index: 0 }, status: 200 }),
    broadcast: async () => { throw new Error('Read-only resolver attempted broadcast'); },
    getHeight: async () => ({ data: { height }, status: 200 }),
    estimateFee: async () => ({ data: { model: 'formula' }, status: 200 }),
  } as never);
  const verifyCalls: { commit: string; path: Path; amount: number; isCoinbase: boolean }[] = [];
  const identifyCalls: string[] = [];
  wasm.verifyOutput = (...args) => {
    const candidate = args[2] as { commitment_hex: string; path: Path; amount: number; is_coinbase: boolean };
    verifyCalls.push({ commit: candidate.commitment_hex, path: [...candidate.path], amount: candidate.amount, isCoinbase: candidate.is_coinbase });
    return ownership.verified?.(candidate.commitment_hex, candidate.path) ?? false;
  };
  wasm.identifyOutput = (...args) => {
    const commit = String(args[2]); identifyCalls.push(commit);
    return ownership.identified?.(commit) ?? null;
  };
  return { verifyCalls, identifyCalls };
}

/** A capabilities source that never touches the network. `caps` of `null`
 *  answers like a backend that could not be reached. */
function fakeCapsApi(
  caps: Partial<BackendCapabilities> | null,
  opts: { baseUrl?: string; delayMs?: number } = {},
): CapabilitiesApi & { calls: number } {
  const probe = {
    calls: 0,
    getBaseUrl: () => opts.baseUrl ?? 'https://caps.test',
    getCapabilities: async () => {
      probe.calls++;
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      return caps ? { data: caps as BackendCapabilities } : {};
    },
  };
  return probe;
}

/** An unpriced policy still comes from the actual capabilities loader. */
const UNPRICED_CAPS = { restore: { policy: 'bounded' as const, max_depth_days: 365 } };
const scanDeps = (overlay: GrinPendingOverlay) => ({
  mnemonic: generateMnemonicPhrase(), rewindHash: 'ab'.repeat(32), overlay,
  api: fakeCapsApi(UNPRICED_CAPS, { baseUrl: 'https://unpriced.test' }),
});

test('a verified canonical output supplies its spend path and seeds the next index', async () => {
  const { verifyCalls, identifyCalls } = stubScanProvider([output(COMMIT_A, canonicalKeyId(42))], 200,
    { verified: (_commit, path) => path[2] === 42 });
  const overlay = new GrinPendingOverlay(createMemoryGrinPendingStore());
  const result = await resolveGrinSpendable(scanDeps(overlay));
  assert.deepEqual(result.outputs, [{ path: [0, 0, 42, 0], amount: 5_000_000_000, commitment_hex: COMMIT_A, is_coinbase: false }]);
  assert.deepEqual(verifyCalls, [{ commit: COMMIT_A, path: [0, 0, 42, 0], amount: 5_000_000_000, isCoinbase: false }]);
  assert.deepEqual(identifyCalls, []);
  assert.equal(await overlay.nextChildIndex(), 43);
});

test('an unverified claimed path falls back to identification and cannot poison the index', async () => {
  const { verifyCalls, identifyCalls } = stubScanProvider([output(COMMIT_A, canonicalKeyId(0x7fffffff))], 200,
    { identified: () => [0, 0, 7, 0] });
  const overlay = new GrinPendingOverlay(createMemoryGrinPendingStore());
  const result = await resolveGrinSpendable(scanDeps(overlay));
  assert.equal(verifyCalls[0]?.path[2], 0x7fffffff);
  assert.deepEqual(identifyCalls, [COMMIT_A]);
  assert.deepEqual(result.outputs[0]?.path, [0, 0, 7, 0]);
  assert.equal(await overlay.nextChildIndex(), 8);
});

test('a failed claimed path and failed search produce no spendable output or index seed', async t => {
  t.mock.method(console, 'warn', () => undefined);
  const { identifyCalls } = stubScanProvider([output(COMMIT_A, canonicalKeyId(0x7fffffff))], 200);
  const overlay = new GrinPendingOverlay(createMemoryGrinPendingStore());
  const result = await resolveGrinSpendable(scanDeps(overlay));
  assert.deepEqual(identifyCalls, [COMMIT_A]);
  assert.deepEqual(result.outputs, []);
  assert.equal(await overlay.nextChildIndex(), 0);
});

test('verified canonical and searched outputs both seed the maximum owned index', async () => {
  const { verifyCalls, identifyCalls } = stubScanProvider([
    output(COMMIT_A, canonicalKeyId(42)), output(COMMIT_B, null, { mmr_index: 2 }),
  ], 200, { verified: commit => commit === COMMIT_A, identified: () => [0, 0, 7, 0] });
  const overlay = new GrinPendingOverlay(createMemoryGrinPendingStore());
  const result = await resolveGrinSpendable(scanDeps(overlay));
  assert.deepEqual(result.outputs.map(o => o.path[2]).sort((a, b) => a - b), [7, 42]);
  assert.deepEqual(verifyCalls.map(call => call.commit), [COMMIT_A]);
  assert.deepEqual(identifyCalls, [COMMIT_B]);
  assert.equal(await overlay.nextChildIndex(), 43);
});

test('immature canonical and held searched outputs seed ownership without becoming selectable', async () => {
  for (const [immatureIndex, heldIndex] of [[42, 83], [83, 42]]) {
    const { verifyCalls, identifyCalls } = stubScanProvider([
      output(COMMIT_A, canonicalKeyId(immatureIndex!), { is_coinbase: true, height: 199 }),
      output(COMMIT_B, null, { mmr_index: 2 }),
      output(COMMIT_C, canonicalKeyId(5), { mmr_index: 3 }),
    ], 200, { verified: () => true, identified: () => [0, 0, heldIndex!, 0] });
    const overlay = new GrinPendingOverlay(createMemoryGrinPendingStore());
    await overlay.addPending('held', { spentCommits: [COMMIT_B] });
    const result = await resolveGrinSpendable(scanDeps(overlay));
    assert.deepEqual(result.outputs.map(o => o.commitment_hex), [COMMIT_C]);
    assert.ok(verifyCalls.some(call => call.commit === COMMIT_A && call.isCoinbase));
    assert.deepEqual(identifyCalls, [COMMIT_B]);
    assert.equal(await overlay.nextChildIndex(), Math.max(immatureIndex!, heldIndex!) + 1);
    assert.ok((await overlay.selectablePendingSpent()).has(COMMIT_B));
  }
});

for (const keyId of [null, canonicalKeyId(42, 3)]) {
  test(`missing or noncanonical key metadata uses verified search (${keyId === null ? 'absent' : 'noncanonical'})`, async () => {
    const { verifyCalls, identifyCalls } = stubScanProvider([output(COMMIT_A, keyId)], 200,
      { identified: () => [0, 0, 7, 0] });
    const overlay = new GrinPendingOverlay(createMemoryGrinPendingStore());
    const result = await resolveGrinSpendable(scanDeps(overlay));
    assert.deepEqual(verifyCalls, []);
    assert.deepEqual(identifyCalls, [COMMIT_A]);
    assert.deepEqual(result.outputs[0]?.path, [0, 0, 7, 0]);
    assert.equal(await overlay.nextChildIndex(), 8);
  });
}

// ── The spend scan is priced exactly like the balance read ──────────────────
//
// v0.3.0 and the v0.3.1 candidate refused every Grin send, tip and claim on
// production with "this restore depth requires a 9-bit proof-of-work nonce":
// the balance read paid the restore proof-of-work, but resolveGrinSpendable sent
// a bare scan, which the backend prices at its deepest depth.

/** Production's advertised policy at the time: 365 days deep, 90 free, one bit
 *  per 30 days beyond that, so the deepest scan costs 9 bits. */
const PRICED_RESTORE = {
  policy: 'bounded' as const,
  max_depth_days: 365,
  pow_free_days: 90,
  pow_days_per_bit: 30,
  pow_max_bits: 24,
};
const PRICED_TIP = 3_500_000;

type ScanParams = { rewindHash: string; startHeight?: number; restorePowNonce?: number };

/** A grin provider that records every scan request it is sent. */
function recordingGrinProvider(tip: number): ScanParams[] {
  const sent: ScanParams[] = [];
  chainProviders.setGrin({
    asset: 'grin',
    capabilities: {} as never,
    scan: async (p: ScanParams) => {
      sent.push({ ...p });
      return { data: { outputs: [], total_balance: 0, last_pmmr_index: 0 }, status: 200 };
    },
    broadcast: async () => ({ data: { success: true }, status: 200 }),
    getHeight: async () => ({ data: { height: tip }, status: 200 }),
    estimateFee: async () => ({ data: { model: 'formula' }, status: 200 }),
  } as never);
  return sent;
}

/** The scan the BALANCE read sends for this wallet under `policy`. */
async function balanceScanParams(rewindHash: string, sent: ScanParams[]): Promise<ScanParams> {
  const before = sent.length;
  const key = { privateViewKey: new Uint8Array(32), privateSpendKey: new Uint8Array(32) };
  const balances = await fetchAllBalances(
    { keys: { xmr: key, wow: key }, addresses: {} } as never,
    {} as never,
    {
      restorePolicy: PRICED_RESTORE,
      visibleAssetIds: ['grin'],
      grinRewindHash: rewindHash,
      providers: chainProviders,
    },
  );
  assert.equal(balances.grin.error, undefined, 'the balance scan itself succeeds');
  assert.equal(sent.length, before + 1, 'the balance read sent exactly one scan');
  return sent[before]!;
}

test('resolveGrinSpendable sends the same priced scan (start height + nonce) as the balance read', async () => {
  invalidateCapabilities();
  const sent = recordingGrinProvider(PRICED_TIP);
  const overlay = new GrinPendingOverlay(createMemoryGrinPendingStore());
  const deps = {
    ...scanDeps(overlay),
    api: fakeCapsApi({ restore: PRICED_RESTORE }, { baseUrl: 'https://priced.test' }),
  };

  const balance = await balanceScanParams(deps.rewindHash, sent);
  await resolveGrinSpendable(deps);
  const spend = sent.at(-1)!;

  assert.equal(sent.length, 2, 'one balance scan, one spend scan');
  // The capability really does price this depth, so a bare scan would be refused.
  assert.ok(balance.startHeight !== undefined, 'balance scan names its start height');
  assert.ok(
    requiredRestorePowBits('grin', balance.startHeight, PRICED_TIP, PRICED_RESTORE) > 0,
    'the advertised policy prices the deepest scan',
  );
  assert.ok(balance.restorePowNonce !== undefined, 'balance scan pays the proof-of-work');
  assert.deepEqual(spend, balance, 'spend scan is priced exactly like the balance scan');
});

test('resolveGrinSpendable prices its scan even when capabilities had not loaded at call time', async () => {
  invalidateCapabilities();
  const sent = recordingGrinProvider(PRICED_TIP);
  const overlay = new GrinPendingOverlay(createMemoryGrinPendingStore());
  const capsApi = fakeCapsApi(
    { restore: PRICED_RESTORE },
    { baseUrl: 'https://slow-caps.test', delayMs: 20 },
  );
  assert.equal(peekCapabilities(), null, 'nothing is cached when the spend starts');

  await resolveGrinSpendable({ ...scanDeps(overlay), api: capsApi });

  assert.equal(sent.length, 1);
  assert.ok(sent[0]!.startHeight !== undefined, 'scan names its start height');
  assert.ok(sent[0]!.restorePowNonce !== undefined, 'scan pays the proof-of-work');
});

test('resolveGrinSpendable refuses, without sending a scan, when the restore policy cannot be loaded', async () => {
  invalidateCapabilities();
  const sent = recordingGrinProvider(PRICED_TIP);
  const overlay = new GrinPendingOverlay(createMemoryGrinPendingStore());
  const capsApi = fakeCapsApi(null, { baseUrl: 'https://unreachable.test' });

  await assert.rejects(resolveGrinSpendable({ ...scanDeps(overlay), api: capsApi }), (e: unknown) => {
    assert.ok(e instanceof Error && e.message.length > 0, 'refusal carries a reason');
    return true;
  });
  assert.equal(sent.length, 0, 'an unpriceable scan is never sent');
  assert.ok(capsApi.calls >= 2, 'a cached failure is retried once before refusing');
});


test('captured observation receives the validated full scan before pending or maturity filtering', async (t) => {
  const overlay = new GrinPendingOverlay(createMemoryGrinPendingStore());
  const immature = output(COMMIT_A, canonicalKeyId(8), { height: 0 });
  const held = output(COMMIT_B, canonicalKeyId(9));
  await overlay.addPending('synthetic-held', { spentCommits: [COMMIT_B] });
  const deps = scanDeps(overlay);
  chainProviders.setGrin({ getHeight: async () => ({ data: { height: 100 } }), scan: async () => ({ data: { outputs: [immature, held], last_pmmr_index: 9 } }) } as never);
  let observed = false, reconciled = false;
  const reconcile = overlay.reconcile.bind(overlay);
  t.mock.method(overlay, 'reconcile', async (outputs: Parameters<GrinPendingOverlay['reconcile']>[0]) => { assert.ok(observed); reconciled = true; return await reconcile(outputs); });
  const result = await resolveGrinSpendable({ ...deps, onValidatedScan: async outputs => {
    assert.deepEqual(outputs.map(output => output.commit), [COMMIT_A, COMMIT_B]);
    assert.ok(!reconciled); observed = true; return [];
  } });
  assert.ok(observed && reconciled);
  assert.equal(result.outputs.length, 0);
});
test('observation-only scan does not read or mutate the pending overlay or invoke a producer', async (t) => {
  const overlay = new GrinPendingOverlay(createMemoryGrinPendingStore());
  for (const method of ['load', 'reconcile', 'nextChildIndex', 'selectablePendingSpent'] as const)
    t.mock.method(overlay, method, async () => { throw new Error('Observation touched a selection cache'); });
  const deps = scanDeps(overlay);
  chainProviders.setGrin({ getHeight: async () => ({ data: { height: 100 } }), scan: async () => ({ data: { outputs: [output(COMMIT_A, null)], last_pmmr_index: 9 } }) } as never);
  const captured = await captureGrinScan(deps);
  assert.deepEqual(captured.scanned.map(output => output.commit), [COMMIT_A]);
});
