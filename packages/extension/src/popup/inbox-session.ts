import { InboxClaims, type InboxItem, type InboxTipItem } from '@smirk/ui';

export const TIP_CHECK_FAILED = 'Some tips could not be checked. Refresh to retry.';
type TipList = { tips: InboxTipItem[]; error: string | null };
type GrinList = { items: InboxItem[]; loading: boolean; error: string | null };
let nextId = 0;

/** A fresh object per unlocked wallet, authenticated backend and bootstrap.
 * A retired object's callbacks cannot publish into its successor. */
export class InboxSession {
  readonly id = ++nextId;
  readonly claims = new InboxClaims();
  private readonly abort = new AbortController();
  readonly signal = this.abort.signal;
  private revision = 0;
  private readonly confirming = new Set<string>();
  private readonly completed = new Set<string>();
  grin: GrinList = { items: [], loading: false, error: null };
  tips: TipList = { tips: [], error: null };

  constructor(private readonly owns: () => boolean, private readonly update: () => void) {}

  active = () => !this.signal.aborted && this.owns();
  current = () => {
    if (!this.active()) throw Error('The Inbox session changed. Reopen Inbox.');
  };

  retire() {
    this.abort.abort();
    this.grin = { items: [], loading: false, error: null };
    this.tips = { tips: [], error: null };
    this.confirming.clear();
    this.completed.clear();
  }

  async refresh(load: () => Promise<[GrinList, TipList]>) {
    if (!this.active()) return;
    const revision = ++this.revision;
    this.grin = { ...this.grin, loading: true };
    this.update();
    try {
      const [grin, tips] = await load();
      if (!this.active() || revision !== this.revision) return;
      this.grin = grin;
      this.tips = { ...tips, tips: tips.tips.filter(t => !this.completed.has(t.tipId))
        .map(t => this.confirming.has(t.tipId) ? { ...t, confirming: true } : t) };
    } catch {
      if (!this.active() || revision !== this.revision) return;
      this.grin = { ...this.grin, loading: false, error: 'Could not check Grin. Refresh to retry.' };
      this.tips = { ...this.tips, error: TIP_CHECK_FAILED };
    }
    this.update();
  }

  assertClaim(item: InboxTipItem) {
    this.current();
    if (!this.tips.tips.includes(item) || item.confirming) throw Error('Refresh this tip before claiming.');
  }

  claimed(id: string, confirming: boolean) {
    this.current();
    (confirming ? this.confirming : this.completed).add(id);
    this.tips = { ...this.tips, tips: confirming
      ? this.tips.tips.map(t => t.tipId === id ? { ...t, confirming: true } : t)
      : this.tips.tips.filter(t => t.tipId !== id) };
    this.update();
  }
}

/** A failed lookup says nothing about unrelated, verified envelopes. */
export async function checkedTips(lookups: Promise<InboxTipItem | null>[]): Promise<TipList> {
  const rows = await Promise.allSettled(lookups);
  const tips: InboxTipItem[] = [];
  let error = null;
  for (const row of rows) {
    if (row.status === 'rejected') error = TIP_CHECK_FAILED;
    else if (row.value) tips.push(row.value);
  }
  return { tips, error };
}
