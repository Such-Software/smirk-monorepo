/**
 * Scheduling-only automation for settlement actions that do not move new funds or share new credentials:
 * observing the counterparty deposit and publishing the user's own refund once it is due.
 * Inside withAutomaticSettlement the per-action dialog and password re-entry are skipped for exactly these actions,
 * and only while the wallet is fully unlocked in this window. Everything else keeps its explicit approval.
 */
export const AUTOMATIC_SETTLEMENT_ACTIONS: ReadonlySet<string> = new Set(['discover-wow', 'observe-wow', 'publish-refund', 'publish-refund-spend']);
let depth = 0;
export async function withAutomaticSettlement<T>(work: () => Promise<T>): Promise<T> {
  depth++;
  try { return await work(); } finally { depth--; }
}
export function automaticSettlementActive(action: string): boolean { return depth > 0 && AUTOMATIC_SETTLEMENT_ACTIONS.has(action); }
