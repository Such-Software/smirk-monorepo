import { useLayoutEffect, useState } from 'preact/hooks';
import { bytesToHex } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { afterDmAccepted, type DmDraft } from './dm-composer';
import { UiDraftStore, UI_DRAFT_TTL_MS } from './ui-drafts';

const sessions = new WeakMap<object, Map<string, DmDraftSession>>();
const empty = { recipient: '', text: '' };

/** A delivery outlives the Chat view. The session retains the latest edits and
 * serializes writes so an older blur save cannot undo a recipient ACK. */
export class DmDraftSession {
  value: DmDraft = empty;
  sending = false;
  private edited = false;
  private dirty = false;
  private legacy = false;
  private loaded = false;
  private readonly listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private readonly name: string;
  private writes = Promise.resolve();
  private lastAccess = Date.now();

  private constructor(private readonly store: UiDraftStore, private readonly scope: string,
    private readonly current: () => boolean) {
    // Keep late saves separate from another identity's or backend's draft.
    this.name = 'dm-compose:' + bytesToHex(sha256(new TextEncoder().encode(scope))).slice(0, 40);
  }

  static for(owner: object, store: UiDraftStore, scope: string, current: () => boolean) {
    let drafts = sessions.get(owner);
    if (!drafts) sessions.set(owner, drafts = new Map());
    const existing = drafts.get(scope);
    if (existing?.current() && (existing.sending || existing.listeners.size ||
        Date.now() - existing.lastAccess <= UI_DRAFT_TTL_MS)) return existing;
    const draft = new DmDraftSession(store, scope, current);
    drafts.set(scope, draft);
    return draft;
  }

  subscribe(update: () => void) {
    this.listeners.add(update);
    if (!this.loaded) void this.restore();
    return () => { this.listeners.delete(update); this.flush(); };
  }

  private async restore() {
    this.loaded = true;
    let previous = await this.store.load<DmDraft>(this.name, this.scope);
    if (!previous && this.current()) {
      // Read the single slot used before drafts were separated by identity.
      previous = await this.store.load<DmDraft>('dm-compose', this.scope);
      this.legacy = !!previous;
    }
    if (!this.current() || this.edited || typeof previous?.recipient !== 'string' || typeof previous.text !== 'string') return;
    this.value = previous;
    this.notify();
    if (this.legacy) { this.dirty = true; this.flush(); }
  }

  private notify() {
    this.lastAccess = Date.now();
    this.listeners.forEach(update => update());
  }

  flush = () => {
    clearTimeout(this.timer);
    const draft = this.value;
    if (!this.dirty || draft === empty || !this.current()) return;
    this.dirty = false;
    this.writes = this.writes.then(async () => {
      if (!this.current() || this.value !== draft) return;
      const saved = await this.store.save(this.name, this.scope, draft);
      if (!this.current() || this.value !== draft) return;
      if (!saved) { this.dirty = true; return; }
      if (this.legacy) {
        this.legacy = false;
        await this.store.remove('dm-compose');
      }
    });
  };

  set(edit: (draft: DmDraft) => DmDraft) {
    if (!this.current()) return;
    this.edited = true;
    this.dirty = true;
    this.value = edit(this.value);
    this.notify();
    clearTimeout(this.timer);
    this.timer = setTimeout(this.flush, 250);
  }

  begin(sent: DmDraft) {
    if (this.sending || !this.current() || this.value !== sent) return;
    this.sending = true;
    this.notify();
    let finished = false;
    return {
      accepted: () => {
        if (finished || !this.current() || this.value !== sent) return;
        this.set(current => afterDmAccepted(current, sent));
        this.flush();
      },
      finish: () => {
        if (finished) return;
        finished = true;
        this.sending = false;
        this.notify();
      },
    };
  }
}

export function useDmDraft(session: DmDraftSession | null) {
  const [, redraw] = useState(0);
  useLayoutEffect(() => {
    if (!session) return;
    const detach = session.subscribe(() => redraw(n => n + 1));
    const onHide = () => { if (document.visibilityState !== 'visible') session.flush(); };
    window.addEventListener('blur', session.flush);
    window.addEventListener('pagehide', session.flush);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      detach();
      window.removeEventListener('blur', session.flush);
      window.removeEventListener('pagehide', session.flush);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [session]);
  return session;
}
