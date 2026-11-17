/** Reminder preferences only. Findings and recovery data remain untouched. */
import { legacyFindingNeedsAttention, type LegacyFinding } from '@smirk/core';
import { storage } from './singletons';

export type LegacyReminders = Record<string, { until: number | null; acknowledgedTotalAtomic?: string }>;
export const legacyReminderKey = (fingerprint: string): string => `smirk:legacy-reminders:v1:${fingerprint}`;
const findingKey = (finding: LegacyFinding): string => `${finding.asset}:${finding.address}`;

export async function readLegacyReminders(fingerprint: string): Promise<LegacyReminders> {
  return (await storage.get<LegacyReminders>(legacyReminderKey(fingerprint))) ?? {};
}

function findingTotal(finding: LegacyFinding): bigint | null {
  const values = [finding.spendableAtomic, finding.pendingAtomic];
  if (!values.every(value => typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value))) return null;
  return BigInt(values[0]!) + BigInt(values[1]!);
}

export function legacyReminderHidden(finding: LegacyFinding, reminders: LegacyReminders, now = Date.now()): boolean {
  const value = reminders[findingKey(finding)];
  const total = findingTotal(finding);
  // Old address-only preferences cannot acknowledge a later balance.
  return value != null && total !== null && typeof value.acknowledgedTotalAtomic === 'string'
    && /^(0|[1-9][0-9]{0,20})$/.test(value.acknowledgedTotalAtomic) && total <= BigInt(value.acknowledgedTotalAtomic)
    && (value.until === null || (Number.isFinite(value.until) && value.until > now));
}

export function legacyReminderCount(findings: readonly LegacyFinding[], reminders: LegacyReminders, now = Date.now()): number {
  return findings.filter(f => legacyFindingNeedsAttention(f) && !legacyReminderHidden(f, reminders, now)).length;
}

export async function setLegacyReminder(
  fingerprint: string, finding: LegacyFinding, action: 'tomorrow' | 'dismiss' | 'restore',
): Promise<LegacyReminders> {
  const reminders = { ...await readLegacyReminders(fingerprint) };
  if (action === 'restore') delete reminders[findingKey(finding)];
  else {
    const total = findingTotal(finding);
    if (total === null) throw new Error('The older-address balance could not be read. Check it before dismissing the reminder.');
    reminders[findingKey(finding)] = { until: action === 'dismiss' ? null : Date.now() + 86400000, acknowledgedTotalAtomic: total.toString() };
  }
  await storage.set(legacyReminderKey(fingerprint), reminders);
  return reminders;
}
