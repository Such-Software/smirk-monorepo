import { initializeWithArtifactDigest, joinExistingWalletWasmInitialization, MAX_WALLET_WASM_ARTIFACT_BYTES } from '@smirk/wasm';

/** Existing lazy, single-flight wallet initialization. No import-time asset or wallet I/O. */
let wasmInitPromise: Promise<void> | null = null;
class WalletWasmAssetRefusal extends Error {
  constructor(readonly cause: 'timeout' | 'response' | 'bounds' | 'body' | 'length' | 'transport' | 'retirement') {
    super(`Wallet WASM asset refused: ${cause}.`);
  }
}
const assetFailure = (cause: WalletWasmAssetRefusal['cause']) => new WalletWasmAssetRefusal(cause);

/** Read only the existing local application asset, owning its native body through retirement. */
async function localWalletArtifact(): Promise<ArrayBuffer> {
  const controller = new AbortController(), deadline = performance.now() + 10_000;
  const timedOut = () => expired || performance.now() >= deadline;
  let expired = false, response: Response | undefined, reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let terminal: Promise<void> | undefined, failure: Error | undefined, complete = false;
  const timer = setTimeout(() => { expired = true; controller.abort(); }, 10_000);
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    const url = chrome.runtime.getURL('wasm/smirk_wasm_bg.wasm');
    response = await fetch(url, { signal: controller.signal, redirect: 'error', cache: 'no-store', credentials: 'omit' });
    if (timedOut()) throw assetFailure('timeout');
    if (response.body) {
      reader = response.body.getReader();
      terminal = reader.closed.then(() => undefined, () => undefined);
    }
    if (!response.ok || response.redirected) throw assetFailure('response');
    const declared = response.headers.get('content-length');
    if (declared !== null && (!/^(0|[1-9][0-9]*)$/.test(declared) || declared.length > 9
      || Number(declared) > MAX_WALLET_WASM_ARTIFACT_BYTES)) throw assetFailure('bounds');
    if (!reader) throw assetFailure('body');
    while (true) {
      const next = await reader.read();
      if (timedOut()) throw assetFailure('timeout');
      if (next.done) { complete = true; break; }
      if (!(next.value instanceof Uint8Array) || next.value.byteLength === 0 || chunks.length >= 4096
        || next.value.byteLength > MAX_WALLET_WASM_ARTIFACT_BYTES - length)
        throw assetFailure('bounds');
      length += next.value.byteLength; chunks.push(new Uint8Array(next.value));
    }
    if (declared !== null && Number(declared) !== length) throw assetFailure('length');
    if (length < 8) throw assetFailure('body');
  } catch (error) {
    failure = error instanceof WalletWasmAssetRefusal ? error : assetFailure(timedOut() ? 'timeout' : 'transport');
    controller.abort();
  } finally {
    let retirementFailed = false;
    try {
      if (reader) {
        let cancel: Promise<unknown> | undefined;
        if (!complete) {
          try { cancel = Promise.resolve(reader.cancel()); } catch { retirementFailed = true; }
        }
        const results = await Promise.allSettled([...(cancel ? [cancel] : []), ...(terminal ? [terminal] : [])]);
        if (cancel && results[0]?.status === 'rejected') {
          const error: unknown = results[0].reason;
          if (!(controller.signal.aborted && error instanceof DOMException && error.name === 'AbortError')) retirementFailed = true;
        }
      } else if (response?.body) {
        try { await response.body.cancel(); } catch { retirementFailed = true; }
      }
    } catch { retirementFailed = true; }
    try { reader?.releaseLock(); } catch { retirementFailed = true; }
    clearTimeout(timer);
    if (retirementFailed) failure = assetFailure('retirement');
  }
  if (timedOut() && !failure) failure = assetFailure('timeout');
  if (failure) throw failure;
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  if (timedOut()) throw assetFailure('timeout');
  return bytes.buffer;
}

export function ensureWasmInit(): Promise<void> {
  if (!wasmInitPromise) {
    // Publish before runtime URL resolution/fetch or any potentially reentrant browser callback.
    wasmInitPromise = Promise.resolve().then(async () => {
      const existing = joinExistingWalletWasmInitialization();
      if (existing) { await existing; return; }
      await initializeWithArtifactDigest(await localWalletArtifact());
    });
  }
  return wasmInitPromise;
}
