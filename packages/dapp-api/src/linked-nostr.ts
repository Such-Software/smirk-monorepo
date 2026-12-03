import type { SmirkNostrUnsignedEvent } from './protocol';

export type LinkedNote = SmirkNostrUnsignedEvent & {created_at:number};

/** Text notes and reactions fit the desktop review surface. Keep the complete
 * serialized event inside the native host's bounded frame, including escapes. */
export function linkedNote(value: unknown, now: number): LinkedNote | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const event = value as Record<string,unknown>;
  if (Object.keys(event).some(k=>!['kind','content','tags','created_at','pubkey'].includes(k)) ||
      (event.kind !== 1 && event.kind !== 7) || typeof event.content !== 'string' ||
      !Array.isArray(event.tags) || !event.tags.every(t=>Array.isArray(t)&&t.every(v=>typeof v==='string'))) return null;
  const created = event.created_at === undefined ? now : event.created_at;
  if (typeof created !== 'number' || !Number.isSafeInteger(created) || created<0) return null;
  const note={kind:event.kind,content:event.content,tags:event.tags as string[][],created_at:created};
  const wire=JSON.stringify(note);
  if (new TextEncoder().encode(JSON.stringify(wire)).length>1050 || /[\u202a-\u202e\u2066-\u2069]/u.test(wire)) return null;
  return note;
}
