/** Harness for the reopen test: a send-like form on the shared draft hook, over localStorage (stands in for chrome.storage.session). */
import { render } from 'preact';
import { UiDraftStore } from '../src/popup/ui-drafts';
import { useDraft } from '../src/popup/ui-drafts-hook';

const ls = { get: async (k: string) => { const v = localStorage.getItem(k); return v === null ? null : JSON.parse(v); }, set: async (k: string, v: unknown) => { localStorage.setItem(k, JSON.stringify(v)); }, remove: async (k: string) => { localStorage.removeItem(k); }, subscribe: () => () => {} };
const store = new UiDraftStore(ls as any);
(window as any).__lock = () => store.clear();
function Form() {
  const d = useDraft(store, 'send-form', 'wallet-a', { amount: '', to: '', memo: '' });
  const f = (k: 'amount' | 'to' | 'memo') => <input data-testid={k} value={d.value[k]} onInput={e => d.set({ ...d.value, [k]: (e.currentTarget as HTMLInputElement).value })} />;
  return <div>{f('amount')}{f('to')}{f('memo')}<span data-testid="restored">{d.restored ? 'restored' : 'fresh'}</span></div>;
}
render(<Form />, document.getElementById('root')!);
