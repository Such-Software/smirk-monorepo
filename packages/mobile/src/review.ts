export const SAMPLE_ID = 'basicswap-sample-1';
const lifetime = 10 * 60 * 1000;
const states = ['pending', 'reviewing', 'accepted', 'declined', 'expired'] as const;
export type ReviewState = typeof states[number];
export type Action = 'open' | 'back' | 'accept' | 'decline' | 'new';
export interface SampleReview {
  readonly id: string;
  readonly previousId?: string;
  readonly version: 1;
  readonly state: ReviewState;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly decidedAt: number | null;
}

// All records of this schema represent exactly these demonstration terms.
export const sampleTerms = Object.freeze({ pay: '0.00101', paySymbol: 'LTC', receive: '0.5', receiveSymbol: 'WOW' });

export function validId(id: unknown): id is string {
  return typeof id === 'string' && (id === SAMPLE_ID || /^sample-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id));
}

function validTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15 - lifetime;
}

export function nextReview(stored: unknown, now: number, action?: Action): SampleReview {
  if (!validTime(now)) throw Error('The device clock is unavailable.');
  if (stored === undefined) {
    if (action) throw Error('Open the inbox to load this request.');
    return {id:SAMPLE_ID, version:1, state:'pending', createdAt:now, expiresAt:now+lifetime, decidedAt:null};
  }
  const row = stored as Partial<SampleReview> | null;
  if (!row || !validId(row.id) || (row.previousId !== undefined && !validId(row.previousId)) || row.version !== 1 || !states.includes(row.state!) ||
      !validTime(row.createdAt) || row.expiresAt !== row.createdAt + lifetime) throw Error('The saved request could not be read.');
  const decision = row.state === 'accepted' || row.state === 'declined';
  if (decision ? (!validTime(row.decidedAt) || row.decidedAt < row.createdAt || row.decidedAt >= row.expiresAt) : row.decidedAt !== null)
    throw Error('The saved decision could not be read.');
  const current = row as SampleReview;
  if (decision || current.state === 'expired') {
    if (action === 'new') return {version:1,id:'sample-'+crypto.randomUUID(),previousId:current.id,state:'pending',createdAt:now,expiresAt:now+lifetime,decidedAt:null};
    return current;
  }
  if (now < current.createdAt) throw Error('Check the device date and time to continue.');
  if (now >= current.expiresAt) return {...current, state:'expired'};
  if (action === 'open' && current.state === 'pending') return {...current, state:'reviewing'};
  if (action === 'back' && current.state === 'reviewing') return {...current, state:'pending'};
  if (action === 'accept' || action === 'decline') {
    if (current.state !== 'reviewing') throw Error('Review the request before deciding.');
    return {...current,state:action==='accept'?'accepted':'declined',decidedAt:now};
  }
  return current;
}

let connection: Promise<IDBDatabase> | undefined;
function openDatabase(): Promise<IDBDatabase> {
  if (connection) return connection;
  const opening = new Promise<IDBDatabase>((resolve,reject) => {
    const request = indexedDB.open('smirk-mobile-demo',1);
    request.onupgradeneeded = () => request.result.createObjectStore('inbox');
    request.onerror = () => reject(Error('Device storage is unavailable.'));
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => { database.close(); connection = undefined; };
      resolve(database);
    };
  });
  connection = opening;
  void opening.catch(() => { if (connection === opening) connection = undefined; });
  return opening;
}

/** A saved link keeps its identity when a newer request replaces it in the inbox. */
export async function updateReview(action?: Action, expectedId?: string, requestId?: string): Promise<{ review: SampleReview; archived: boolean }> {
  if (requestId !== undefined && !validId(requestId)) throw Error('This saved request is unavailable.');
  const database = await openDatabase();
  return new Promise((resolve,reject) => {
    const transaction = database.transaction('inbox','readwrite');
    const store = transaction.objectStore('inbox');
    const request = store.get('current');
    let result: SampleReview, failure: unknown;
    let archived = false;
    function abort(error: unknown) { failure = error; transaction.abort(); }
    request.onsuccess = () => {
      try {
        const stored: SampleReview | undefined = request.result;
        if (requestId && stored?.id !== requestId) {
          const archive = store.get('history:'+requestId);
          archive.onsuccess = () => {
            try {
              if (archive.result?.id !== requestId || action) throw Error('This saved request is unavailable.');
              result = nextReview(archive.result,Date.now());
              archived = true;
              if (!['accepted','declined','expired'].includes(result.state)) throw Error('The saved outcome is unavailable.');
            } catch (error) { abort(error); }
          };
          return;
        }
        const now = Date.now();
        const current = nextReview(stored,now);
        result = action && current.id === expectedId ? nextReview(current,now,action) : current;
        if (result.id !== current.id) store.add(current,'history:'+current.id);
        if (result !== stored) store.put(result,'current');
      } catch (error) { abort(error); }
    };
    transaction.oncomplete = () => resolve({review:result, archived});
    transaction.onabort = () => reject(failure ?? Error('The request could not be saved on this device.'));
  });
}
