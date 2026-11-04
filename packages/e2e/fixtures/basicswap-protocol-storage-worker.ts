// Opaque synthetic storage only. This worker does not import wallet or protocol code.
let port: MessagePort | undefined;
let binding: { epoch: Uint8Array; namespace: Uint8Array } | undefined;
let grant: string | undefined;
let operation = 0n;
let waiting = false;
const host = globalThis as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(value: unknown): void;
};
host.onmessage = (event) => {
  const message = event.data;
  if (message.kind === 'bind') {
    port = message.port; binding = message.binding;
    port!.onmessage = (reply) => {
      if (!waiting || reply.data.operation !== operation || reply.data.schema !== 1) {
        host.postMessage({ kind: 'refused' }); return;
      }
      waiting = false;
      if (reply.data.result?.grant) grant = reply.data.result.grant;
      host.postMessage({ kind: 'reply', operation });
    };
    port!.start(); host.postMessage({ kind: 'ready' });
  } else if (port && binding && !waiting) {
    waiting = true; operation++;
    if (message.kind === 'create') port.postMessage({ schema: 1, ...binding, operation, kind: 'create' });
    else if (message.kind === 'write') port.postMessage({ schema: 1, ...binding, operation, kind: 'replace',
      grant, expected: null, ciphertext: new Uint8Array(64).fill(47) });
    else if (message.kind === 'duplicate') port.postMessage({ schema: 1, ...binding, operation: operation - 1n,
      kind: 'load', grant });
    host.postMessage({ kind: 'sent', operation });
  }
};
export {};
