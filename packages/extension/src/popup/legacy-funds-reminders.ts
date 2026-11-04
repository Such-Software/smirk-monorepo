/** Reminder preferences only. Findings and recovery data remain untouched. */
import { legacyFindingNeedsAttention, type LegacyFinding } from '@smirk/core';
import { storage } from './singletons';

export type LegacyReminders = Record<string, { until: number | null }>;
export const legacyReminderKey = (fingerprint: string): string => `smirk:legacy-reminders:v1:${fingerprint}`;
const findingKey = (finding: LegacyFinding): string => `${finding.asset}:${finding.address}`;

export async function readLegacyReminders(fingerprint: string): Promise<LegacyReminders> {
  return (await storage.get<LegacyReminders>(legacyReminderKey(fingerprint))) ?? {};
}

export function legacyReminderHidden(finding: LegacyFinding, reminders: LegacyReminders, now = Date.now()): boolean {
  const value = reminders[findingKey(finding)];
  return value != null && (value.until === null || (Number.isFinite(value.until) && value.until > now));
}

export function legacyReminderCount(findings: readonly LegacyFinding[], reminders: LegacyReminders, now = Date.now()): number {
  return findings.filter(f => legacyFindingNeedsAttention(f) && !legacyReminderHidden(f, reminders, now)).length;
}

export async function setLegacyReminder(
  fingerprint: string, finding: LegacyFinding, action: 'tomorrow' | 'dismiss' | 'restore',
): Promise<LegacyReminders> {
  const reminders = { ...await readLegacyReminders(fingerprint) };
  if (action === 'restore') delete reminders[findingKey(finding)];
  else reminders[findingKey(finding)] = { until: action === 'dismiss' ? null : Date.now() + 86400000 };
  await storage.set(legacyReminderKey(fingerprint), reminders);
  return reminders;
}
