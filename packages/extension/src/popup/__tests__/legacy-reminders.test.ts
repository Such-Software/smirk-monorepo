import './_chrome-stub';
import test from 'node:test';
import assert from 'node:assert/strict';
import { legacyCheckRecordKey, type LegacyCheckRecord, type LegacyFinding } from '@smirk/core';
import { storage } from '../singletons';
import { legacyReminderCount, legacyReminderHidden, readLegacyReminders, setLegacyReminder } from '../legacy-funds-reminders';

const finding = { asset: 'wow', address: 'older-wow-address', source: 'm44', state: 'funds', spendableAtomic: '892863000', pendingAtomic: '0' } as LegacyFinding;

test('temporary dismissal expires and persistent dismissal survives reload until restored', async () => {
  const fingerprint = 'reminder-expiry-wallet';
  const temporary = await setLegacyReminder(fingerprint, finding, 'tomorrow');
  assert.equal(legacyReminderHidden(finding, temporary), true);
  assert.equal(legacyReminderHidden(finding, temporary, Date.now() + 86400001), false);
  await setLegacyReminder(fingerprint, finding, 'dismiss');
  assert.equal(legacyReminderHidden(finding, await readLegacyReminders(fingerprint), Date.now() + 365 * 86400000), true);
  await setLegacyReminder(fingerprint, finding, 'restore');
  assert.equal(legacyReminderHidden(finding, await readLegacyReminders(fingerprint)), false);
});

test('dismissal is isolated by wallet, asset and address and retains original funds and check', async () => {
  const fingerprint = 'reminder-isolation-wallet';
  const record: LegacyCheckRecord = { checkedAt: Date.now(), mode: 'probe', findings: [finding] };
  await storage.set(legacyCheckRecordKey(fingerprint), record);
  const reminders = await setLegacyReminder(fingerprint, finding, 'dismiss');
  assert.equal(legacyReminderCount(record.findings, reminders), 0);
  assert.equal(legacyReminderCount(record.findings, await readLegacyReminders('another-wallet')), 1);
  assert.equal(legacyReminderHidden({ ...finding, asset: 'xmr' }, reminders), false);
  assert.equal(legacyReminderHidden({ ...finding, address: 'another-address' }, reminders), false);
  assert.deepEqual(await storage.get(legacyCheckRecordKey(fingerprint)), record);
  assert.equal(record.findings[0]?.state, 'funds');
  assert.equal(record.findings[0]?.spendableAtomic, '892863000');
});

test('empty, scanning and unavailable findings do not become funded reminders', () => {
  for (const state of ['empty', 'scanning', 'not-scanned', 'error'] as const) {
    assert.equal(legacyReminderCount([{ ...finding, state }], {}), 0);
  }
});

test('a new deposit reopens the badge while maturity and lower holdings preserve the acknowledgement', async () => {
  const original={...finding,spendableAtomic:'100',pendingAtomic:'20'};
  const reminders=await setLegacyReminder('snapshot-wallet',original,'dismiss');
  assert.equal(legacyReminderHidden({...original,spendableAtomic:'120',pendingAtomic:'0'},reminders),true);
  assert.equal(legacyReminderHidden({...original,spendableAtomic:'90',pendingAtomic:'0'},reminders),true);
  assert.equal(legacyReminderCount([{...original,pendingAtomic:'21'}],reminders),1);
  assert.equal(legacyReminderCount([{...original,spendableAtomic:'121',pendingAtomic:'0'}],reminders),1);
  assert.equal(legacyReminderHidden(original,{[`${finding.asset}:${finding.address}`]:{until:null}}),false);
  assert.equal(legacyReminderHidden({...original,pendingAtomic:'unknown'},reminders),false);
  await setLegacyReminder('snapshot-wallet',original,'restore');
  assert.equal(legacyReminderHidden(original,await readLegacyReminders('snapshot-wallet')),false);
});
