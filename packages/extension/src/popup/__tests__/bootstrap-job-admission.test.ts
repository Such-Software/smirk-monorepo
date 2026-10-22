import './_chrome-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootstrapDedupKey, runBootstrapInBackground, type BootstrapJobResult } from '../jobs/bootstrap-auth';
import type { JobsPortRequest, JobState } from '../../background/jobs/types';

for (const explicitCreate of [false, true]) test(`completed-job replay requires current explicit Create intent (${explicitCreate})`, async (t) => {
  const fingerprint = crypto.randomUUID();
  const backend = { url: 'http://127.0.0.1:18701/api/v1', apiStyle: 'namespaced' as const };
  const result: BootstrapJobResult = {
    accessToken: crypto.randomUUID(),
    backendUrl: backend.url,
    bootstrap: { userId: 'test-user', isNew: true, restoreState: 'new', xmrStartHeight: 0, ...(explicitCreate ? { creationRequested: true as const } : {}) },
  };
  let state = {
    id: crypto.randomUUID(), kind: 'bootstrap-auth', status: 'done',
    dedupKey: bootstrapDedupKey(backend.url, fingerprint), finishedAt: Date.now(), result,
  } as JobState<'bootstrap-auth'>;
  let completed = false;
  let startCalls = 0;
  let onMessage: (value: unknown) => void = () => {};
  let onDisconnect: () => void = () => {};
  const runtime = (chrome as unknown as { runtime?: unknown }).runtime;
  (chrome as unknown as { runtime: unknown }).runtime = {
    connect: () => ({
      onMessage: { addListener: (listener: typeof onMessage) => { onMessage = listener; } },
      onDisconnect: { addListener: (listener: typeof onDisconnect) => { onDisconnect = listener; } },
      postMessage: (request: JobsPortRequest) => queueMicrotask(() => {
        if (request.type === 'list') {
          onMessage({ type: 'ack', requestId: request.requestId, result: completed ? [state] : [] });
        } else if (request.type === 'start') {
          startCalls += 1;
          state = { ...state, dedupKey: request.dedupKey };
          onMessage({ type: 'ack', requestId: request.requestId, result: state.id });
        } else {
          onMessage({ type: 'ack', requestId: request.requestId, result: {} });
          if (request.type === 'subscribe') {
            completed = true;
            onMessage({ type: 'event', subscriptionId: state.id, state });
          }
        }
      }),
    }),
  };
  t.after(() => {
    onDisconnect();
    (chrome as unknown as { runtime?: unknown }).runtime = runtime;
  });
  const input = { backend, fingerprint, keys: [], signedTimestamp: 0, signature: crypto.randomUUID(), ...(explicitCreate ? { onboardingIntent: { kind: 'create' as const }, creationBirthday: Math.floor(Date.now() / 1000) - 60 } : {}) };
  const first = await runBootstrapInBackground(input);
  assert.equal(first.bootstrap.restoreState, 'new');
  const callsAfterFirst = startCalls;
  const replay = await runBootstrapInBackground(input);
  assert.equal(replay.bootstrap.restoreState, undefined);
  assert.equal(replay.bootstrap.creationRequested, explicitCreate ? true : undefined);
  assert.ok(replay.accessToken === result.accessToken);
  assert.equal(replay.bootstrap.xmrStartHeight, 0);
  assert.equal(startCalls, callsAfterFirst);
  assert.equal(first.bootstrap.restoreState, 'new');
});
