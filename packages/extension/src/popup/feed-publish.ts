import type { NostrIdentity, NostrNotes } from '@smirk/core';

/** Return an acknowledged note only while its reviewed composer is still current. */
export async function publishReviewedNote({
  body,
  identity,
  destination,
  notes,
  authorize,
  current,
}: {
  body: string;
  identity: NostrIdentity;
  destination: string;
  notes: Pick<NostrNotes, 'publishNote'>;
  authorize: (description: string) => Promise<void>;
  current: () => void;
}) {
  await authorize('Publish this post as ' + identity.npub + ' to ' + destination);
  current();
  const note = await notes.publishNote(body, identity, [destination]);
  current();
  return note;
}
