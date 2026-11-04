/** Passive fundless-fixture amount ordering. No wallet access or value retention. */
export const PUBLIC_AMOUNT_EXPECTATIONS = Object.freeze({ sendLtc: '0.002', receiveWow: '0.02' });
const fieldIds = Object.freeze({ 'native-draft-sendLtc': 'sendLtc', 'native-draft-receiveWow': 'receiveWow' });
const markerNames = new Set(['dom-review', 'before-open', 'write-terminal']);
export function installPublicAmountObserver({ Input, document, readEpoch, now }) {
 const events = []; let overflow = false, unavailable = false, active = true, start = 0, last = 0;
 try { start = now(); if (!Number.isFinite(start)) unavailable = true; } catch { unavailable = true; }
 const classify = (field, value) => value === '' ? 'empty' : value === PUBLIC_AMOUNT_EXPECTATIONS[field] ? 'expected' : 'other';
 const append = entry => {
  if (!active) return;
  if (events.length >= 128) { overflow = true; return; }
  let atMs = null, epoch = null;
  try { const value = now() - start; if (!Number.isFinite(value) || value < last || value < 0 || value > 300000) unavailable = true; else { last = value; atMs = Math.floor(value); } } catch { unavailable = true; }
  try { const value = readEpoch(); if (!Number.isSafeInteger(value) || value < 0) unavailable = true; else epoch = value; } catch { unavailable = true; }
  events.push({ sequence: events.length + 1, atMs, epoch, ...entry });
 };
 let original;
 try { original = Object.getOwnPropertyDescriptor(Input.prototype, 'value'); } catch { unavailable = true; }
 const fieldOf = element => {
  try {
   if (!element || typeof element.getAttribute !== 'function') return null;
   const id = element.getAttribute('data-testid'), field = Object.hasOwn(fieldIds, id) ? fieldIds[id] : null;
   if (!field || element.type === 'password') return null;
   if (!(element instanceof Input)) { unavailable = true; return null; }
   return field;
  } catch { unavailable = true; return null; }
 };
 const readField = element => {
  const field = fieldOf(element); if (!field) return null;
  try { return { field, classification: classify(field, original.get.call(element)) }; } catch { unavailable = true; return null; }
 };
 const domFields = () => {
  const fields = {};
  for (const [id, field] of Object.entries(fieldIds)) {
   try { const value = readField(document.querySelector('[data-testid="' + id + '"]')); if (value) fields[field] = value.classification; else { fields[field] = 'other'; unavailable = true; } }
   catch { fields[field] = 'other'; unavailable = true; }
  }
  return fields;
 };
 const input = event => { const value = readField(event.target); if (value) append({ kind: 'input', ...value }); };
 let wrapped, installed = false;
 try {
  if (!original || typeof original.get !== 'function' || typeof original.set !== 'function' || !original.configurable) unavailable = true;
  else {
   wrapped = function(value) { const result = original.set.call(this, value); const recorded = readField(this); if (recorded) append({ kind: 'setter', ...recorded }); return result; };
   Object.defineProperty(Input.prototype, 'value', { ...original, set: wrapped }); document.addEventListener('input', input, true); installed = true;
  }
 } catch { unavailable = true; }
 const ownData = (value, key) => {
  try { const entry = value && Object.getOwnPropertyDescriptor(value, key); if (!entry || !('value' in entry)) { unavailable = true; return undefined; } return entry.value; }
  catch { unavailable = true; return undefined; }
 };
 return {
  markDOM(kind) { if (!markerNames.has(kind)) { unavailable = true; return; } append({ kind, fields: domFields() }); },
  markSlot(slot) {
   const draft = ownData(ownData(slot, 'intent'), 'draft'), fields = {};
   for (const field of Object.keys(PUBLIC_AMOUNT_EXPECTATIONS)) fields[field] = classify(field, ownData(draft, field));
   append({ kind: 'emitted-write', fields });
  },
  snapshot() { return { schema: 1, overflow, unavailable, events: events.map(value => ({ ...value, ...(value.fields ? { fields: { ...value.fields } } : {}) })) }; },
  restore() {
   active = false;
   try { if (installed) { document.removeEventListener('input', input, true); if (Object.getOwnPropertyDescriptor(Input.prototype, 'value')?.set === wrapped) Object.defineProperty(Input.prototype, 'value', original); else unavailable = true; } } catch { unavailable = true; }
  },
 };
}
