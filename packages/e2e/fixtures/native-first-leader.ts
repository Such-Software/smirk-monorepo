/// <reference path="../../extension/src/popup/protocol-owner-wasm.d.ts" />
/// <reference path="../../extension/src/popup/native-swap-product-config.d.ts" />
/** Fixed real-case controls in the actual popup realm. No wallet or maker can be supplied. */
import { currentFirstNativeLeaderAdmission, FirstNativeLeaderRefusal } from '../../core/dist/internal/native-first-leader-admission.js';
import { storage, walletKeystore } from '../../extension/src/popup/singletons';
import { ChromeLocalStorage, api } from '@smirk/core';
import { createFirstNativeLeaderMaker, exportFirstNativeLeaderPublicCase, ProtocolOwnerRefusal,
  type FirstNativeLeaderPublicCase } from '../../extension/src/popup/protocol-owner';
import { NativeMakerCoordinatorRefusal, type NativeMakerCoordinator } from '../../extension/src/popup/native-maker-coordinator';

type Phase = 'not-started' | 'ready-to-create' | 'creating' | 'ready-to-prepare' | 'preparing' | 'ready-to-publish' | 'publishing' | 'published' | 'failed' | 'closed';
type Action = 'create' | 'prepare' | 'publish';
const controller = new AbortController(), pending = new Set<Promise<unknown>>();
let phase: Phase = 'not-started', maker: NativeMakerCoordinator | undefined, panel: HTMLElement | undefined;
let captured: ReturnType<typeof currentFirstNativeLeaderAdmission> | undefined, closing: Promise<void> | undefined;
let firstCaught = false, firstError: unknown, firstCause = 'none', attempted = false;
const failures = new WeakMap<object, string>();
function fail(cause: 'closed' | 'surface' | 'wallet' | 'backend' | 'gesture' | 'phase' | 'busy' | 'retirement'): never {
  const error = new Error('First maker entry refused.'); failures.set(error, cause); throw error;
}
const causeLabels = new Set(['closed','schema','source','surface','wallet','lifetime','storage','installation','association','funding','budget',
  'arguments','backend','clock','foreground','canceled','password','entropy','capability','artifact','peer','busy','retirement',
  'owner','phase','candidate','bounds','operation','gesture']);
function project(error: unknown): string {
  try {
    if (!error || typeof error !== 'object') return 'unknown';
    const branded = failures.get(error); if (branded) return branded;
    if (![FirstNativeLeaderRefusal.prototype, ProtocolOwnerRefusal.prototype, NativeMakerCoordinatorRefusal.prototype].includes(Object.getPrototypeOf(error))) return 'unknown';
    const cause = Object.getOwnPropertyDescriptor(error, 'cause');
    return cause && 'value' in cause && typeof cause.value === 'string' && causeLabels.has(cause.value) ? cause.value : 'unknown';
  } catch { return 'unknown'; }
}
function remember(error: unknown): void {
  if (!firstCaught) { firstCaught = true; firstError = error; firstCause = project(error); }
  phase = 'failed';
}
function current(): ReturnType<typeof currentFirstNativeLeaderAdmission> {
  if (closing || controller.signal.aborted || firstCaught) return fail('closed');
  const selected = currentFirstNativeLeaderAdmission();
  if (captured && selected !== captured) return fail('closed');
  if (Object.getPrototypeOf(storage) !== ChromeLocalStorage.prototype || location.protocol !== 'chrome-extension:'
    || chrome.runtime.id !== selected.extensionId || location.hostname !== selected.extensionId
    || location.pathname !== '/popup.html' || chrome.runtime.getManifest().manifest_version !== 3) return fail('surface');
  const wallet = walletKeystore.getUnlocked(); walletKeystore.assertUnlockedWallet(wallet);
  if (wallet.fingerprint !== selected.walletFingerprint) return fail('wallet');
  if (api.getBaseUrl() !== selected.backend.url || api.getWalletApiStyle() !== selected.backend.dialect) return fail('backend');
  captured = selected; return selected;
}
function track<T>(task: Promise<T>): Promise<T> {
  pending.add(task); void task.then(() => pending.delete(task), () => pending.delete(task)); return task;
}
export function nativeFirstLeaderView(): Readonly<{schema:1;phase:Phase;busy:boolean;cause:string}> {
  return Object.freeze({schema:1,phase,busy:pending.size > 0,cause:firstCause});
}
function renderControls(): void {
  if (!panel) return;
  panel.replaceChildren();
  const action: Action | undefined = phase === 'ready-to-create' ? 'create' : phase === 'ready-to-prepare' ? 'prepare' : phase === 'ready-to-publish' ? 'publish' : undefined;
  if (!action || closing) return;
  const button = document.createElement('button'); button.type = 'button'; button.dataset.testid = 'first-native-leader-' + action;
  button.textContent = action === 'create' ? 'Initialize first maker' : action === 'prepare' ? 'Prepare offer' : 'Publish offer';
  button.addEventListener('click', event => {
    try {
      if (!event.isTrusted || !button.isConnected || document.visibilityState !== 'visible' || !document.hasFocus()) return fail('gesture');
      void perform(action).catch(error => { remember(error); renderControls(); });
    } catch (error) { remember(error); renderControls(); }
  }); panel.append(button);
}
async function perform(action: Action): Promise<void> {
  if (pending.size) return fail('busy'); current();
  const expected = action === 'create' ? 'ready-to-create' : action === 'prepare' ? 'ready-to-prepare' : 'ready-to-publish';
  if (phase !== expected || action === 'create' && attempted) return fail('phase');
  if (action === 'create') attempted = true;
  phase = action === 'create' ? 'creating' : action === 'prepare' ? 'preparing' : 'publishing'; renderControls();
  // Publish ownership before invoking any operation or its synchronous callbacks.
  let resolve!: () => void, reject!: (error: unknown) => void;
  const task = new Promise<void>((yes, no) => { resolve = yes; reject = no; }); track(task); void task.catch(() => {});
  void (async () => {
    try {
      if (action === 'create') {
        const acquired = await createFirstNativeLeaderMaker(controller.signal); maker = acquired;
        current(); if (maker.view().phase !== 'local') return fail('phase'); phase = 'ready-to-prepare';
      } else {
        const original = maker; if (!original) return fail('phase');
        if (action === 'prepare') await original.prepareOffer(); else await original.publish('offer');
        current(); if (maker !== original || original.view().busy || original.view().phase !== (action === 'prepare' ? 'offer-prepared' : 'awaiting-connect')) return fail('phase');
        phase = action === 'prepare' ? 'ready-to-publish' : 'published';
      }
      resolve();
    } catch (error) { remember(error); reject(error); }
    finally { renderControls(); }
  })();
  return task;
}
/** Called only by the fixed packaged runner after normal popup unlock. */
export function prepareNativeFirstLeaderEntry(): void {
  if (phase !== 'not-started' || panel || closing) return fail('phase');
  try {
    current(); panel = document.createElement('section'); panel.dataset.testid = 'first-native-leader-entry'; document.body.append(panel);
    phase = 'ready-to-create'; renderControls();
  } catch (error) { remember(error); throw error; }
}
/** Public data only. The controller independently rechecks its original private association. */
export async function exportNativeFirstLeaderCase(): Promise<FirstNativeLeaderPublicCase> {
  try {
    current(); if (phase !== 'published' || pending.size || !maker) return fail('phase');
    const original = maker, task = exportFirstNativeLeaderPublicCase(original); track(task);
    const value = await task; current();
    if (maker !== original || phase !== 'published' || value.financialAuthority !== false || value.stockReceiptVerified !== false) return fail('phase');
    return value;
  } catch (error) { remember(error); throw error; }
}
/** Abort first, join submitted operations, then close the exact original maker and lock custody. */
export function closeNativeFirstLeaderEntry(): Promise<void> {
  if (closing) return closing;
  let resolve!: () => void, reject!: (error: unknown) => void;
  closing = new Promise<void>((yes, no) => { resolve = yes; reject = no; }); phase = 'closed';
  const cleanup: unknown[] = [];
  try { controller.abort(); } catch (error) { cleanup.push(error); }
  try { panel?.remove(); panel = undefined; } catch (error) { cleanup.push(error); }
  void (async () => {
    while (pending.size) await Promise.allSettled([...pending]);
    if (maker) { try { await maker.close(); } catch (error) { cleanup.push(error); } }
    try { await walletKeystore.lock(); } catch (error) { cleanup.push(error); }
    phase = cleanup.length ? 'failed' : 'closed';
    if (firstCaught || cleanup.length) reject(new AggregateError([...(firstCaught ? [firstError] : []), ...cleanup], 'First maker entry or retirement refused.'));
    else resolve();
  })().catch(error => { phase = 'failed'; reject(error); });
  return closing;
}
