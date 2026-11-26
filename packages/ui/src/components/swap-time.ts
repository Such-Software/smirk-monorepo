/** Human time for swap deadlines. Inputs are Unix seconds; never print them raw. */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return 'less than a minute';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  if (h < 48) return r === 0 ? `${h} h` : `${h} h ${r} min`;
  return `${Math.round(h / 24)} days`;
}
/** "in 9 min", "9 min ago" or "now". */
export function formatRelative(unixSeconds: number, nowMs: number = Date.now()): string {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return 'unknown';
  const delta = unixSeconds - nowMs / 1000;
  if (Math.abs(delta) < 30) return 'now';
  return delta > 0 ? `in ${formatDuration(delta)}` : `${formatDuration(-delta)} ago`;
}
/** Local clock time, with the day only when it is not today. */
export function formatClock(unixSeconds: number, nowMs: number = Date.now()): string {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0 || unixSeconds * 1000 > 8.64e15) return 'unknown';
  const d = new Date(unixSeconds * 1000), n = new Date(nowMs);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === n.toDateString() ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}
/** "expires in 9 min (14:32)". */
export function formatDeadline(unixSeconds: number, nowMs: number = Date.now(), verb: 'expires' | 'matures' = 'expires'): string {
  const rel = formatRelative(unixSeconds, nowMs);
  if (rel === 'unknown') return `${verb} at an unknown time`;
  const past = unixSeconds * 1000 < nowMs - 30000;
  return `${past ? (verb === 'expires' ? 'expired' : 'matured') : verb} ${rel} (${formatClock(unixSeconds, nowMs)})`;
}
