import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DEFAULT_BACKEND_URL,readEffectiveBackendConfig,type BackendConfig} from '../backend-config';
import type {PlatformStorage} from '../../state/platform';

const storageWith=(value:BackendConfig|null)=>({get:async()=>value}) as unknown as PlatformStorage;

test('an absent selection means the default backend when the live client is on it',async()=>{
  const config=await readEffectiveBackendConfig(storageWith(null),{url:DEFAULT_BACKEND_URL,apiStyle:'namespaced'});
  assert.deepEqual({url:config?.url,apiStyle:config?.apiStyle},{url:DEFAULT_BACKEND_URL,apiStyle:'namespaced'});
});
test('an absent selection with a live client on another backend stays refused',async()=>{
  assert.equal(await readEffectiveBackendConfig(storageWith(null),{url:'https://other.example/api/v1',apiStyle:'namespaced'}),null);
});
test('a saved selection is returned as stored even when it differs from the live client',async()=>{
  const saved:BackendConfig={url:'https://other.example/api/v1',apiStyle:'flat',chosenAt:5};
  assert.deepEqual(await readEffectiveBackendConfig(storageWith(saved),{url:DEFAULT_BACKEND_URL,apiStyle:'namespaced'}),saved);
});
