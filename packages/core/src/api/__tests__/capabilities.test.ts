/**
 * The restore-policy interpretation must mirror the backend's enforcement so the
 * import UX and the server agree on what's allowed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  capAllowsChain,
  type BackendCapabilities,
  earliestRestoreDate,
  summarizeRegistration,
  planRegistration,
  type RestoreCapability,
  type RegistrationCapability,
} from '../capabilities';

test('partial chain capabilities keep Home usable and enable only explicitly supported chains', () => {
  const partial = { chains: { btc: { enabled: true }, ltc: { enabled: false } } } as BackendCapabilities;
  assert.equal(capAllowsChain(partial, 'btc'), true);
  assert.equal(capAllowsChain(partial, 'ltc'), false);
  assert.equal(capAllowsChain(partial, 'wow'), false);
  assert.equal(capAllowsChain({} as BackendCapabilities, 'wow'), false);
  assert.equal(capAllowsChain(null, 'wow'), true);
});

const NOW = new Date('2026-06-28T00:00:00Z');

test('unlimited restore has no floor', () => {
  const r: RestoreCapability = { policy: 'unlimited', max_depth_days: null };
  assert.equal(earliestRestoreDate(r, NOW), null);
});

test('create-only floors at now (today only)', () => {
  const r: RestoreCapability = { policy: 'create-only', max_depth_days: null };
  assert.equal(earliestRestoreDate(r, NOW)?.getTime(), NOW.getTime());
});

test('bounded floors at now minus max_depth_days', () => {
  const r: RestoreCapability = { policy: 'bounded', max_depth_days: 30 };
  const got = earliestRestoreDate(r, NOW);
  assert.ok(got);
  assert.equal(got.getTime(), NOW.getTime() - 30 * 86_400_000);
});

test('bounded with null depth treats as zero (now)', () => {
  const r: RestoreCapability = { policy: 'bounded', max_depth_days: null };
  const got = earliestRestoreDate(r, NOW);
  assert.ok(got);
  assert.equal(got.getTime(), NOW.getTime());
});

test('summarizeRegistration — absent registration reads as fully open', () => {
  const s = summarizeRegistration(undefined);
  assert.deepEqual(s, { open: true, invite: false, pow: false, payment: false });
});

test('summarizeRegistration — PoW-only is still open (no user prompt needed)', () => {
  const s = summarizeRegistration({
    invite_required: false,
    pow_required: true,
    payment_required: false,
  });
  assert.equal(s.open, true);
  assert.equal(s.pow, true);
});

test('summarizeRegistration — invite gate is not open', () => {
  const s = summarizeRegistration({
    invite_required: true,
    pow_required: true,
    payment_required: false,
  });
  assert.equal(s.open, false);
  assert.equal(s.invite, true);
  assert.equal(s.price, undefined);
});

test('summarizeRegistration — payment gate surfaces a formatted price', () => {
  const s = summarizeRegistration({
    invite_required: false,
    pow_required: true,
    payment_required: true,
    payment_amount: '0.0001',
    payment_currency: 'BTC',
  });
  assert.equal(s.open, false);
  assert.equal(s.payment, true);
  assert.equal(s.price, '0.0001 BTC');
});

test('summarizeRegistration — payment_required but amount missing omits price', () => {
  const s = summarizeRegistration({
    invite_required: false,
    pow_required: false,
    payment_required: true,
  });
  assert.equal(s.payment, true);
  assert.equal(s.price, undefined);
});

const reg = (o: Partial<RegistrationCapability>): RegistrationCapability => ({
  invite_required: false,
  pow_required: false,
  payment_required: false,
  ...o,
});

test('planRegistration — absent/open backend is free', () => {
  assert.equal(planRegistration(undefined).kind, 'free');
  assert.equal(planRegistration(reg({ pow_required: true })).kind, 'free'); // PoW auto
});

test('planRegistration — single gate routes straight to it', () => {
  const inv = planRegistration(reg({ invite_required: true }));
  assert.equal(inv.kind, 'invite');
  assert.deepEqual(inv.methods, ['invite']);
  const pay = planRegistration(
    reg({ payment_required: true, payment_amount: '5', payment_currency: 'XMR' }),
  );
  assert.equal(pay.kind, 'payment');
  assert.equal(pay.price, '5 XMR');
});

test('planRegistration — 2 gates, mode any => choose (buttons)', () => {
  const p = planRegistration(
    reg({
      invite_required: true,
      payment_required: true,
      payment_amount: '5',
      payment_currency: 'XMR',
      registration_mode: 'any',
    }),
  );
  assert.equal(p.kind, 'choose');
  assert.deepEqual(p.methods, ['invite', 'payment']);
  assert.equal(p.price, '5 XMR');
});

test('planRegistration — 2 gates, mode all (or absent) => sequential', () => {
  assert.equal(
    planRegistration(reg({ invite_required: true, payment_required: true, registration_mode: 'all' }))
      .kind,
    'sequential',
  );
  // absent mode defaults to all (the backend default)
  assert.equal(
    planRegistration(reg({ invite_required: true, payment_required: true })).kind,
    'sequential',
  );
});
