import type {api} from '@smirk/core';

/** One public RingCT bucket. Its contents must never enter a spend plan. */
export async function prefetchPublicXmrDecoys(client: Pick<typeof api,'getRandomOuts'>, signal: AbortSignal, assertCurrent: () => void, trackTerminal?: (terminal: Promise<void>) => void): Promise<boolean> {
  assertCurrent();
  signal.throwIfAborted();
  const result = await client.getRandomOuts('xmr', 15, {
    signal, timeoutMs: 60_000, maxResponseBytes: 1024 * 1024, assertCurrent, ...(trackTerminal ? {trackTerminal} : {}),
  });
  assertCurrent();
  signal.throwIfAborted();
  return !result.error && Boolean(result.data?.outputs.length);
}

export async function prepareSwapXmrDecoys(client: Pick<typeof api,'getRandomOuts'>, ownerSignal: AbortSignal, assertCurrent: () => void): Promise<void> {
  const cancel = new AbortController();
  const signal = AbortSignal.any([ownerSignal, cancel.signal]);
  const check = () => {
    if (signal.aborted || document.visibilityState !== 'visible' || !document.hasFocus())
      throw new Error('Monero preparation stopped before funding approval.');
    assertCurrent();
  };
  check();
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-label', 'Preparing Monero funding');
  const status = document.createElement('p');
  status.setAttribute('role','status');
  status.appendChild(document.createTextNode('Preparing Monero decoys for funding review. This can take up to a minute.'));
  const button = document.createElement('button');
  button.type = 'button';
  button.appendChild(document.createTextNode('Cancel'));
  const stop = () => cancel.abort();
  const hidden = () => { if (document.visibilityState !== 'visible') stop(); };
  button.addEventListener('click', stop);
  dialog.addEventListener('cancel', stop);
  window.addEventListener('blur', stop);
  window.addEventListener('pagehide', stop);
  document.addEventListener('visibilitychange', hidden);
  dialog.appendChild(status);
  dialog.appendChild(button);
  document.body.appendChild(dialog);
  const terminals: Promise<void>[] = [];
  try {
    dialog.showModal();
    const ready = await prefetchPublicXmrDecoys(client, signal, check, task => terminals.push(task));
    await Promise.all(terminals);
    check();
    if (!ready) throw new Error('The backend could not prepare Monero decoys. Funding approval has not started.');
  } finally {
    stop();
    window.removeEventListener('blur', stop);
    window.removeEventListener('pagehide', stop);
    document.removeEventListener('visibilitychange', hidden);
    dialog.remove();
    await Promise.all(terminals);
  }
}
