/**
 * In-popup ApprovalHandler: surfaces the dapp approval prompt as a
 * modal inside the wallet's current React tree, instead of opening
 * a separate native popup window.
 *
 * Used by:
 *  - Tauri desktop (no `chrome.windows.create`, no SW; the
 *    embedded-browser tab dispatches requests to the wallet's main
 *    window where this handler renders the modal in the Browse tab).
 *  - Future Capacitor mobile (same constraint: no separate window,
 *    the approval is an in-app sheet over the active screen).
 *
 * The extension's Chrome MV3 flow uses `chromePopupApprovalHandler`
 * instead, because the SW context can't host a modal; it has to
 * open a foreground popup window where the wallet UI can run.
 *
 * The handler is a single-pending-at-a-time queue: if a second
 * request arrives while one is open, it's denied with a clear error
 * so the dapp can retry. We don't try to stack modals: concurrent
 * approval dialogs are confusing and historically a source of
 * sign-the-wrong-thing UX bugs.
 */

import type {
  ApprovalHandler,
  ApprovalRequest,
  ApprovalResult,
} from '@such-software/smirk-dapp-api';

export type RequestEffectGuard = Readonly<{signal:AbortSignal;commit():Promise<void>}>;
export interface InPopupApprovalQueue {
  /** ApprovalHandler implementation: pass to `createWalletHandler`. */
  readonly handler: ApprovalHandler;
  handlerFor(guard:RequestEffectGuard): ApprovalHandler;
  guardFor(request:ApprovalRequest):RequestEffectGuard | null;
  claimExecution(request:ApprovalRequest):boolean;

  /**
   * Subscribe to pending-request changes. The listener is invoked
   * immediately with the current pending (or null), and again on
   * every queue transition. Returns an unsubscribe fn.
   */
  subscribe(listener: (pending: ApprovalRequest | null) => void): () => void;

  /**
   * Resolve the currently-open request with the user's decision.
   * No-op if there is no pending request (e.g., user clicked
   * approve twice; first click already resolved it).
   */
  resolveCurrent(result: ApprovalResult): void;
  resolveRequest(request: ApprovalRequest, result: ApprovalResult): void;
}

interface QueueEntry {
  request: ApprovalRequest;
  resolve: (result: ApprovalResult) => void;
  guard?: RequestEffectGuard;
  cancel?: () => void;
  executing?: boolean;
}

export function createInPopupApprovalQueue(): InPopupApprovalQueue {
  let current: QueueEntry | null = null;
  const listeners = new Set<(pending: ApprovalRequest | null) => void>();

  const notify = (): void => {
    const snap = current?.request ?? null;
    for (const l of listeners) {
      try {
        l(snap);
      } catch (e) {
        console.error('[in-popup-approval] listener threw:', e);
      }
    }
  };

  const handlerFor = (guard?: RequestEffectGuard): ApprovalHandler => (req) => {
    if (guard?.signal.aborted) return Promise.resolve({approved:false} as ApprovalResult);
    if (current) {
      // Concurrent approvals would force the user to context-switch
      // and risk approving the wrong request. Reject the newcomer.
      return Promise.resolve({ approved: false } as ApprovalResult);
    }
    return new Promise<ApprovalResult>((resolve) => {
      const freeze=(value:any):any=>{if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;};
      const entry:QueueEntry = { request:freeze(structuredClone(req)), resolve, ...(guard?{guard}:{}) };
      const cancel=()=>{if(current!==entry)return;current=null;resolve({approved:false} as ApprovalResult);notify();};
      entry.cancel=cancel;current=entry;guard?.signal.addEventListener('abort',cancel,{once:true});
      if(guard?.signal.aborted)cancel();else notify();
    });
  };

  const resolveCurrent=(result:ApprovalResult)=>{const c=current;if(!c)return;current=null;if(c.cancel)c.guard?.signal.removeEventListener('abort',c.cancel);c.resolve(result);notify();};
  return {
    handler:handlerFor(),
    handlerFor,
    guardFor:(request)=>current?.request===request?current.guard ?? null:null,
    claimExecution(request){if(!current || current.request!==request || current.executing || current.guard?.signal.aborted)return false;current.executing=true;return true;},
    subscribe(listener) {
      listeners.add(listener);
      listener(current?.request ?? null);
      return () => {
        listeners.delete(listener);
      };
    },
    resolveCurrent,
    resolveRequest(request,result) { if(current?.request===request)resolveCurrent(result); },
  };
}
