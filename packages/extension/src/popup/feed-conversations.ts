import type { DisplayNote, NostrWireEvent } from '@smirk/core';
import { verifyEvent } from 'nostr-tools/pure';

export function authorProfile(event: NostrWireEvent, authors: Set<string>) {
  if (event.kind !== 0 || !authors.has(event.pubkey) || !verifyEvent(event)) return null;
  try {
    const profile = JSON.parse(event.content);
    for (const value of [profile?.display_name, profile?.name]) {
      if (typeof value === 'string') {
        const name = value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, '').trim();
        if (name) return name.slice(0, 80);
      }
    }
  } catch { /* Empty and invalid profiles fall back to their key. */ }
  return '';
}

export function threadRefs(note: DisplayNote) {
  const tags = note.tags.filter(t => t[0] === 'e' && /^[a-f0-9]{64}$/.test(t[1] ?? ''));
  const root = tags.find(t => t[3] === 'root')?.[1];
  const parent = tags.find(t => t[3] === 'reply')?.[1];
  if (root || parent) return { root, parent: parent ?? root };
  const positional = tags.filter(t => !t[3]);
  return { root: positional[0]?.[1], parent: positional.at(-1)?.[1] };
}

export function feedThreads(notes: readonly DisplayNote[]) {
  const refs = new Map(notes.map(n => [n.id, threadRefs(n)]));
  const groups = new Map<string, DisplayNote[]>();
  for (const note of notes) {
    const visited = new Set<string>();
    let id = note.id;
    while (!visited.has(id)) {
      visited.add(id);
      const ref = refs.get(id);
      if (ref?.root) { id = ref.root; break; }
      if (!ref?.parent) break;
      id = ref.parent;
    }
    const group = groups.get(id) ?? [];
    group.push(note);
    groups.set(id, group);
  }
  // Input is newest first. Conversations retain their most recent activity position.
  return Array.from(groups, ([root, rows]) => ({
    root: rows.find(n => n.id === root),
    id: root,
    replies: rows.filter(n => n.id !== root).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
  }));
}
