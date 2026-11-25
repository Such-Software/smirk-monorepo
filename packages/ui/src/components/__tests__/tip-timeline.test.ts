import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tipTimeline, tipFundingPresentation } from '../TipDetailSheet';

const at = (status: string, confs = 0, required = 2, claimable: boolean | undefined = true) =>
  tipTimeline({ status, fundingConfirmations: confs, confirmationsRequired: required, ...(claimable === undefined ? {} : { isClaimable: claimable }) });

test('timeline: waiting on the chain, then on the recipient', () => {
  const confirming = at('pending_confirmation', 1, 2);
  assert.equal(confirming.find((s) => s.label === 'Confirming')?.state, 'current');
  assert.equal(confirming.find((s) => s.label === 'Ready to claim')?.state, 'todo');

  const claimable = at('pending', 2, 2);
  assert.equal(claimable.find((s) => s.label === 'Confirmed')?.state, 'done');
  assert.equal(claimable.find((s) => s.label === 'Ready to claim')?.state, 'current');
});

test('timeline: terminal states end in done or failed, never current', () => {
  for (const status of ['claimed', 'clawed_back', 'cancelled']) {
    const steps = at(status, 2, 2);
    assert.ok(steps.every((s) => s.state !== 'current'), `${status} has no current step`);
  }
  assert.ok(at('clawed_back').some((s) => /recovery submitted/i.test(s.label) && s.state === 'done'));
  assert.ok(at('cancelled').some((s) => s.state === 'failed'));
  assert.ok(at('funding_mismatch').some((s) => s.state === 'failed'));
});

test('a submitted recovery does not prove funding or recovery confirmation', () => {
  for (const confs of [0, NaN]) {
    const steps = at('clawed_back', confs, 2);
    assert.ok(steps.some(step => step.label === 'Recovery submitted' && step.detail?.includes('check your wallet')));
    assert.ok(steps.every(step => !/funded|confirmed|reclaimed/i.test(step.label)));
  }
  assert.equal(at('clawed_back', 2, 2).find(step => step.label === 'Funding confirmed')?.detail, '2/2');
});

test('timeline: actual confirmations are preserved above the requirement', () => {
  const steps = at('pending', 9, 2);
  assert.equal(steps.find((s) => s.label === 'Confirmed')?.detail, '9/2');
});

test('threshold counts do not replace backend receipt and amount verification', () => {
  const verifying = at('pending_confirmation', 11, 10);
  assert.equal(verifying.find((s) => s.label === 'Confirmed')?.detail, '11/10');
  assert.ok(verifying.some((s) => s.label === 'Verifying tip status' && s.state === 'current'));
  assert.ok(!verifying.some((s) => s.label === 'Ready to claim' && s.state === 'current'));
  const ready = at('pending', 11, 10);
  assert.equal(ready.find((s) => s.label === 'Confirmed')?.detail, '11/10');
  assert.ok(ready.some((s) => s.label === 'Ready to claim' && s.state === 'current'));
  assert.ok(!ready.some((s) => s.label === 'Verifying tip status'));
});

test('unknown or malformed counts and unknown status never advertise readiness', () => {
  for (const required of [-1, NaN, Infinity, 1.5, undefined as unknown as number]) {
    const value = { status: 'pending', fundingConfirmations: 11, confirmationsRequired: required };
    assert.equal(tipFundingPresentation(value).readyToClaim, false);
    assert.ok(!tipTimeline(value).some((s) => s.label === 'Ready to claim' && s.state === 'current'));
  }
  for (const confs of [-1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(tipFundingPresentation({ status: 'pending', fundingConfirmations: confs, confirmationsRequired: 10 }).readyToClaim, false);
  }
  assert.equal(tipFundingPresentation({ status: 'unrecognized', fundingConfirmations: 11, confirmationsRequired: 10 }).readyToClaim, false);
  assert.ok(!at('unrecognized', 11, 10).some((s) => s.label === 'Ready to claim'));
});

test('explicit backend claimability is required, including a valid zero threshold', () => {
  for (const confirmationsRequired of [0, 10]) {
    const value = { status: 'pending', fundingConfirmations: 11, confirmationsRequired };
    assert.equal(tipFundingPresentation(value).readyToClaim, false);
    assert.equal(tipFundingPresentation({ ...value, isClaimable: false }).readyToClaim, false);
    assert.equal(tipFundingPresentation({ ...value, isClaimable: true }).readyToClaim, true);
    assert.equal(tipFundingPresentation({ ...value, status: 'pending_confirmation', isClaimable: true }).readyToClaim, false);
    assert.equal(tipFundingPresentation({ ...value, status: 'claiming', isClaimable: true }).readyToClaim, false);
  }
  const zero = at('pending', 0, 0, true);
  assert.ok(zero.some((s) => s.label === 'No confirmations required' && s.detail === '0/0'));
  assert.ok(zero.some((s) => s.label === 'Ready to claim' && s.state === 'current'));
  assert.ok(!at('pending', 0, 0, false).some((s) => s.label === 'Ready to claim' && s.state === 'current'));
});
