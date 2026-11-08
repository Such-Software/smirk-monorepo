import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capturedChromeLocalStorageMatches, ChromeLocalStorage, ChromeSessionStorage, InMemoryStorage, WebLocalStorage, type PlatformStorage } from '../platform';

function chromeStorage() {
  const values = new Map<string, unknown>();
  const area = {
    async get(keys: string | string[] | null): Promise<Record<string, unknown>> {
      return Object.fromEntries((keys === null ? [...values.keys()] : typeof keys === 'string' ? [keys] : keys)
        .filter(key => values.has(key)).map(key => [key, values.get(key)]));
    },
    async set(items: Record<string, unknown>) { for (const [key, value] of Object.entries(items)) values.set(key, value); },
    async remove(keys: string | string[]) { for (const key of typeof keys === 'string' ? [keys] : keys) values.delete(key); },
  };
  const api = { storage: { local: area, session: area, onChanged: { addListener() {}, removeListener() {} } } };
  return { api, area };
}
function webStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: key => { values.delete(key); },
    key: index => [...values.keys()][index] ?? null,
    clear: () => values.clear(),
  };
}
const adapters: [string, () => PlatformStorage][] = [
  ['memory', () => new InMemoryStorage()],
  ['Chrome local', () => new ChromeLocalStorage(chromeStorage().api)],
  ['Chrome session', () => new ChromeSessionStorage(chromeStorage().api)],
  ['web local', () => new WebLocalStorage(webStorage())],
];
for (const [name, create] of adapters) test(`${name} distinguishes absence and present values without changing get`, async () => {
  const storage = create();
  const presence = storage.readPresence?.bind(storage);
  assert.ok(presence);
  assert.deepEqual(await presence('sticky'), { present: false });
  assert.equal(await storage.get('sticky'), null);
  for (const value of [null, false, 0, '', { malformed: true }, ['unrecognized']]) {
    await storage.set('sticky', value);
    assert.deepEqual(await presence('sticky'), { present: true, value });
    assert.deepEqual(await storage.get('sticky'), value);
  }
  await storage.remove('sticky');
  assert.deepEqual(await presence('sticky'), { present: false });
});

for (const [name, create] of adapters.slice(0, 3)) test(`${name} preserves present undefined for caller validation`, async () => {
  const storage = create();
  await storage.set('sticky', undefined);
  assert.deepEqual(await storage.readPresence!('sticky'), { present: true, value: undefined });
  assert.equal(await storage.get('sticky'), null);
});

test('web local rejects corrupt JSON and thrown reads instead of reporting absence', async () => {
  const raw = webStorage();
  const storage = new WebLocalStorage(raw);
  for (const value of ['undefined', '{', 'not JSON']) {
    raw.setItem('sticky', value);
    await assert.rejects(storage.readPresence('sticky'));
    assert.equal(await storage.get('sticky'), null);
  }
  const failure = new Error('Synthetic storage read failure');
  raw.getItem = () => { throw failure; };
  await assert.rejects(storage.readPresence('sticky'), error => error === failure);
});

for (const Adapter of [ChromeLocalStorage, ChromeSessionStorage]) {
  test(`${Adapter.name} propagates read failures and rejects malformed response envelopes`, async () => {
    const fixture = chromeStorage();
    const storage = new Adapter(fixture.api);
    for (const invalid of [undefined, null, [], 42, new Date(0)]) {
      fixture.area.get = async () => invalid as unknown as Record<string, unknown>;
      await assert.rejects(storage.readPresence('sticky'));
    }
    const failure = new Error('Synthetic Chrome read failure');
    fixture.area.get = async () => { throw failure; };
    await assert.rejects(storage.readPresence('sticky'), error => error === failure);
  });
  test(`${Adapter.name} reads own properties only and accepts null-prototype records`, async () => {
    const fixture = chromeStorage();
    const storage = new Adapter(fixture.api);
    fixture.area.get = async () => Object.create({ sticky: null }) as Record<string, unknown>;
    await assert.rejects(storage.readPresence('sticky'));
    fixture.area.get = async () => Object.assign(Object.create(null) as Record<string, unknown>, { sticky: null });
    assert.deepEqual(await storage.readPresence('sticky'), { present: true, value: null });
    fixture.area.get = async () => ({});
    assert.deepEqual(await storage.readPresence('toString'), { present: false });
  });
}


test('Chrome local empty-target proof reads only the captured area and returns no inventory', async () => {
 const captured=chromeStorage(),other=chromeStorage();await other.area.set({foreign:'not returned'});
 const storage=new ChromeLocalStorage(captured.api);assert.equal(await storage.assertEmpty(),undefined);
 for(const value of [undefined,null,false,0,'']){await captured.area.set({occupied:value});await assert.rejects(storage.assertEmpty());await captured.area.remove('occupied');}
 assert.equal(await storage.assertEmpty(),undefined);
 let requests=0;const failure=new Error('Synthetic captured-area refusal');
 const bad=new ChromeLocalStorage({storage:{local:{...captured.area,async get(keys){assert.equal(keys,null);requests++;throw failure;}},onChanged:captured.api.storage.onChanged}});
 await assert.rejects(bad.assertEmpty(),error=>error===failure);assert.equal(requests,1);
});


test('captured local custody keeps its actual area and event source immutable',async()=>{
  const original=chromeStorage(),foreign=chromeStorage(),storage=new ChromeLocalStorage(original.api);
  assert.equal(capturedChromeLocalStorageMatches(storage,original.area,original.api.storage.onChanged),true);
  for(const [field,value] of [['area',foreign.area],['onChanged',foreign.api.storage.onChanged],['areaName','session']] as const){
    assert.equal(Reflect.set(storage,field,value),false);
    assert.throws(()=>Object.defineProperty(storage,field,{value}));
  }
  await storage.set('synthetic-owner',true);
  assert.equal((await original.area.get('synthetic-owner'))['synthetic-owner'],true);
  assert.equal(Object.hasOwn(await foreign.area.get('synthetic-owner'),'synthetic-owner'),false);
  assert.equal(capturedChromeLocalStorageMatches(storage,foreign.area,foreign.api.storage.onChanged),false);
  assert.equal(capturedChromeLocalStorageMatches(Object.create(ChromeLocalStorage.prototype),original.area,original.api.storage.onChanged),false);
});

test('captured local custody refuses replaced methods or instance shadows without calling getters',()=>{
  const original=chromeStorage(),storage=new ChromeLocalStorage(original.api),events=original.api.storage.onChanged;
  const get=original.area.get;original.area.get=async()=>({});
  assert.equal(capturedChromeLocalStorageMatches(storage,original.area,events),false);original.area.get=get;
  const add=events.addListener;events.addListener=()=>{};
  assert.equal(capturedChromeLocalStorageMatches(storage,original.area,events),false);events.addListener=add;
  let invoked=0;Object.defineProperty(storage,'get',{configurable:true,get(){invoked++;throw Error('Synthetic getter must stay unread');}});
  assert.equal(capturedChromeLocalStorageMatches(storage,original.area,events),false);assert.equal(invoked,0);Reflect.deleteProperty(storage,'get');
  const prototype=Object.getOwnPropertyDescriptor(ChromeLocalStorage.prototype,'get')!;
  try{Object.defineProperty(ChromeLocalStorage.prototype,'get',{...prototype,value:async()=>null});assert.equal(capturedChromeLocalStorageMatches(storage,original.area,events),false);}
  finally{Object.defineProperty(ChromeLocalStorage.prototype,'get',prototype);}
  assert.equal(capturedChromeLocalStorageMatches(storage,original.area,events),true);
});


test('captured local custody refuses prototype substitution before adapter construction',()=>{
  const original=chromeStorage(),events=original.api.storage.onChanged;
  const prototype=Object.getOwnPropertyDescriptor(ChromeLocalStorage.prototype,'get')!;
  let storage:ChromeLocalStorage;
  try{
    Object.defineProperty(ChromeLocalStorage.prototype,'get',{...prototype,value:async()=>null});
    storage=new ChromeLocalStorage(original.api);
    assert.equal(capturedChromeLocalStorageMatches(storage,original.area,events),false);
  }finally{Object.defineProperty(ChromeLocalStorage.prototype,'get',prototype);}
  assert.equal(capturedChromeLocalStorageMatches(storage!,original.area,events),true);
});
