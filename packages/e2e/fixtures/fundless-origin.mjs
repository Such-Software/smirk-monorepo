/** Secret-free controls. Identity values remain in this page's memory only. */
export function permissionOriginHtml(backendUrl) {
  return `<!doctype html><meta charset="utf-8"><title>Disposable permission fixture</title>
<button id="nostr">Request Nostr identity</button><button id="wow">Connect WOW</button>
<script>
let previous = sessionStorage.getItem('identity-hash');
window.fixtureResult = null;
async function identity() {
  const key = await window.smirk.getNostrPublicKey();
  if (typeof key !== 'string' || !/^[0-9a-f]{64}$/i.test(key)) throw new Error();
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const hash = Array.from(new Uint8Array(bytes), v => v.toString(16).padStart(2, '0')).join('');
  const same = previous === null || hash === previous;
  previous = hash; sessionStorage.setItem('identity-hash', hash);
  return same;
}
async function perform(kind) {
  window.fixtureResult = null;
  try {
    if (kind === 'wow') await window.smirk.connect(['wow']);
    const sameIdentity = await identity();
    const keys = await window.smirk.getPublicKeys();
    const hasWow = typeof keys.wow === 'string' && /^[0-9a-f]{64}$/i.test(keys.wow);
    const backend = await window.smirk.getBackend();
    window.fixtureResult = { approved: true, hasWow, sameIdentity, localBackend: backend.url === ${JSON.stringify(backendUrl)} };
  } catch (error) { window.fixtureResult = { approved: false, denied: error && error.code === 'USER_REJECTED' }; }
}
document.getElementById('nostr').onclick = () => perform('nostr');
document.getElementById('wow').onclick = () => perform('wow');
</script>`;
}
