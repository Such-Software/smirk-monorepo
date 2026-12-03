/** Desktop signs only the canonical, origin-bound website login format. */
export function validLinkedWebsiteChallenge(origin: unknown, message: unknown): message is string {
  if (typeof origin !== 'string' || typeof message !== 'string' || origin.length > 255 || message.length > 512) return false;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.origin !== origin) return false;
  } catch { return false; }
  const lines = message.split('\n');
  return lines.length === 4 && lines[0] === 'Smirk Authentication Challenge' &&
    /^Nonce: [a-f0-9]{64}$/.test(lines[1]!) && lines[2] === 'Origin: ' + origin &&
    /^Timestamp: [1-9][0-9]{9}$/.test(lines[3]!) && !message.includes('\r');
}
