/**
 * Every JS context follows the durable backend selection, including a reset.
 *
 * "Reset to the default backend" removes the stored selection rather than
 * writing the default into it. The subscription used to act only on a written
 * config, so a reset left the background worker (and any second wallet window)
 * on the operator the user had just left: its next background sign-in sent the
 * wallet's keys there and handed the popup a token minted by that operator.
 */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';

import { InMemoryStorage, type PlatformStorage } from '../../state/platform';
import {
  BACKEND_CONFIG_KEY,
  applyBackendConfig,
  subscribeBackend,
  writeBackendConfig,
  type BackendSelection,
} from '../backend-config';
import { api } from '../index';
import { ApiClient } from '../client';

const DEFAULT = { url: 'http://127.0.0.1:18701/api/v1', apiStyle: 'namespaced' as const };
const OTHER = { url: 'http://127.0.0.1:18702/api/v1', apiStyle: 'namespaced' as const };

/** Let the subscription's async storage read settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function follow(t: TestContext, storage: PlatformStorage): BackendSelection[] {
  const changes: BackendSelection[] = [];
  const unsubscribe = subscribeBackend(storage, DEFAULT, (selection) => changes.push(selection));
  t.after(unsubscribe);
  return changes;
}

test('a context on another operator returns to the default when the selection is reset elsewhere', async (t) => {
  const storage = new InMemoryStorage();
  applyBackendConfig(DEFAULT);
  const changes = follow(t, storage);

  await writeBackendConfig(storage, { ...OTHER, chosenAt: Date.now() });
  await settle();
  assert.equal(api.getBaseUrl(), OTHER.url, 'the context did not follow a switch made elsewhere');
  api.setAccessToken(crypto.randomUUID());

  await storage.remove(BACKEND_CONFIG_KEY);
  await settle();
  assert.equal(api.getBaseUrl(), DEFAULT.url, 'a reset elsewhere left this context on the previous operator');
  assert.equal(api.getAccessToken(), null, 'a token minted by the previous operator survived the reset');
  assert.equal(changes.at(-1)?.stored, false);
});

test('the context that made the change keeps the session it has already started', async (t) => {
  const storage = new InMemoryStorage();
  await writeBackendConfig(storage, { ...OTHER, chosenAt: Date.now() });
  applyBackendConfig(OTHER);
  const changes = follow(t, storage);

  // The switching window re-points itself, then signs in, before the change
  // notification for its own write arrives.
  applyBackendConfig(DEFAULT);
  const fresh = crypto.randomUUID();
  api.setAccessToken(fresh);
  await storage.remove(BACKEND_CONFIG_KEY);
  await settle();

  assert.equal(api.getBaseUrl(), DEFAULT.url);
  assert.equal(api.getAccessToken(), fresh, 'its own change notification signed the switching window out');
  assert.equal(changes.length, 0);
});

test('a context that cannot read the selection after a change stops authenticating', async (t) => {
  const inner = new InMemoryStorage();
  const storage: PlatformStorage = {
    get: async () => {
      throw new Error('storage unavailable');
    },
    set: (key, value) => inner.set(key, value),
    remove: (key) => inner.remove(key),
    subscribe: (listener) => inner.subscribe(listener),
  };
  applyBackendConfig(OTHER);
  api.setAccessToken(crypto.randomUUID());
  const warn = t.mock.method(console, 'warn', () => undefined);
  follow(t, storage);

  await storage.remove(BACKEND_CONFIG_KEY);
  await settle();
  assert.equal(api.getAccessToken(), null);
  assert.ok(warn.mock.callCount() > 0, 'the failure was not reported');
});


test('effective API routing commits before synchronous notification and A-B-A keeps a fresh epoch', () => {
  const client = new ApiClient(DEFAULT.url), seen: { url: string; style: string; epoch: number }[] = [];
  const stop = client.subscribeBackendChanges(() => seen.push({ url: client.getBaseUrl(), style: client.getWalletApiStyle(), epoch: client.getBackendGeneration() }));
  const initial = client.getBackendGeneration(); client.setBaseUrl(OTHER.url); client.setBaseUrl(DEFAULT.url);
  assert.equal(seen[0]!.url, OTHER.url); assert.equal(seen.at(-1)!.url, DEFAULT.url); assert.ok(seen.at(-1)!.epoch > initial);
  const previous = seen.at(-1); client.setBaseUrl(DEFAULT.url); client.setWalletApiStyle(client.getWalletApiStyle()); assert.equal(seen.at(-1), previous);
  client.setWalletApiStyle('namespaced'); assert.equal(seen.at(-1)!.style, 'namespaced'); assert.ok(seen.at(-1)!.epoch > previous!.epoch);
  stop(); const last = seen.at(-1); client.setBaseUrl(OTHER.url); assert.equal(seen.at(-1), last);
});

test('observer failure cannot skip later revocation or hide the committed routing state', () => {
  const client = new ApiClient(DEFAULT.url), cause = new Error('Synthetic routing observer refusal'); let later = false;
  client.subscribeBackendChanges(() => { throw cause; }); client.subscribeBackendChanges(() => { later = true; });
  const generation = client.getBackendGeneration();
  assert.throws(() => client.setBaseUrl(OTHER.url), error => error instanceof AggregateError && error.errors.includes(cause));
  assert.equal(later, true); assert.equal(client.getBaseUrl(), OTHER.url); assert.ok(client.getBackendGeneration() > generation);
});

test('removed snapshot observers do not run, added observers wait, and nested routing reads stay current', () => {
  const client = new ApiClient(DEFAULT.url); let removedCalled = false, addedCalled = false, nested = false;
  let remove = () => {}; const seen: string[] = [];
  client.subscribeBackendChanges(() => { remove(); if (!nested) { nested = true; client.subscribeBackendChanges(() => { addedCalled = true; }); client.setBaseUrl(DEFAULT.url); } });
  remove = client.subscribeBackendChanges(() => { removedCalled = true; });
  client.subscribeBackendChanges(() => seen.push(client.getBaseUrl()));
  client.setBaseUrl(OTHER.url);
  assert.equal(removedCalled, false); assert.equal(addedCalled, true); assert.ok(seen.every(url => url === DEFAULT.url));
  assert.equal(client.getBaseUrl(), DEFAULT.url);
  const single = new ApiClient(DEFAULT.url); let first = true, late = false;
  single.subscribeBackendChanges(() => { if (first) { first = false; single.subscribeBackendChanges(() => { late = true; }); } });
  single.setBaseUrl(OTHER.url); assert.equal(late, false); single.setBaseUrl(DEFAULT.url); assert.equal(late, true);
});


test('effective routing revokes old bearer auth before every normal or throwing observer', () => {
 const client=new ApiClient(DEFAULT.url);let observed=false;
 const stop=client.subscribeBackendChanges(()=>{observed=true;assert.equal(client.getAccessToken(),null);});
 client.setAccessToken(crypto.randomUUID());client.setBaseUrl(OTHER.url);assert(observed);assert.equal(client.getAccessToken(),null);stop();
 const failure=new Error('Synthetic observer failure after auth retirement');
 const throwing=client.subscribeBackendChanges(()=>{assert.equal(client.getAccessToken(),null);throw failure;});
 for(const change of [()=>client.setBaseUrl(DEFAULT.url),()=>client.setWalletApiStyle('namespaced')]){
  client.setAccessToken(crypto.randomUUID());assert.throws(change,error=>error instanceof AggregateError&&error.errors.includes(failure));assert.equal(client.getAccessToken(),null);
 }
 throwing();
});

test('compound backend configuration finishes URL, dialect and auth retirement when observers fail', () => {
 applyBackendConfig(DEFAULT); const observed:{url:string;style:string}[]=[],cause=new Error('Synthetic compound observer failure');
 const stop=api.subscribeBackendChanges(()=>{assert.equal(api.getAccessToken(),null);observed.push({url:api.getBaseUrl(),style:api.getWalletApiStyle()});throw cause;});
 try{
  api.setAccessToken(crypto.randomUUID());const epoch=api.getBackendGeneration();
  assert.throws(()=>applyBackendConfig({url:OTHER.url,apiStyle:'flat'}),error=>error instanceof AggregateError&&error.errors.some(entry=>entry instanceof AggregateError&&entry.errors.includes(cause)));
  assert.equal(api.getBaseUrl(),OTHER.url);assert.equal(api.getWalletApiStyle(),'flat');assert(api.getBackendGeneration()>epoch);assert.equal(api.getAccessToken(),null);
  assert(observed.some(row=>row.url===OTHER.url&&row.style==='flat'));
 }finally{stop();applyBackendConfig(DEFAULT);}
});
