/** Local chat courtesy only. No network, persistence, telemetry or protocol bans. */
export const MAX_CHAT_CODE_POINTS = 480;
export const MAX_CHAT_UTF8_BYTES = 1920;
/** Bound ciphertext before DM decryption; this is not the outgoing text limit. */
export const MAX_DM_CIPHERTEXT_BYTES = 128 * 1024;
const COOLDOWNS_MS = [2000, 4000, 8000, 16000, 30000] as const;
const QUIET_DECAY_MS = 60_000;
const MAX_IDENTITIES = 128;

export class DmChatPolicyError extends Error {
  constructor(readonly code: 'text' | 'cooldown' | 'capacity' | 'attempt' | 'clock',
    message: string, readonly retryAfterMs = 0) { super(message); this.name = 'DmChatPolicyError'; }
}

/** Unicode scalar values, not UTF16 units or grapheme clusters. No normalization. */
export function chatTextSize(text: string): { codePoints: number; utf8Bytes: number; valid: boolean } {
  let codePoints = 0;
  let utf8Bytes = 0;
  let valid = true;
  for (const point of text) {
    const cp = point.codePointAt(0)!;
    codePoints++;
    if (cp >= 0xd800 && cp <= 0xdfff) valid = false;
    utf8Bytes += cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
  }
  return { codePoints, utf8Bytes, valid };
}

export function assertOutgoingChatText(text: string): void {
  const size = chatTextSize(text);
  if (!size.valid || !text.trim() || size.codePoints > MAX_CHAT_CODE_POINTS || size.utf8Bytes > MAX_CHAT_UTF8_BYTES) {
    throw new DmChatPolicyError('text', !size.valid ? 'Message contains an invalid Unicode sequence.'
      : !text.trim() ? 'Enter a message.' : 'Messages may contain at most 480 Unicode code points.');
  }
}

export function boundedDmCiphertext(content: unknown): content is string {
  return typeof content === 'string' && content.length <= MAX_DM_CIPHERTEXT_BYTES
    && new TextEncoder().encode(content).byteLength <= MAX_DM_CIPHERTEXT_BYTES;
}

/** Retain one handle for the same draft across explicit retries. Never persist it. */
export class DmSendAttempt {
  private constructor() {}
  static create(): DmSendAttempt { const attempt = new DmSendAttempt(); Object.freeze(attempt); return attempt; }
  // Nominal typing prevents accidentally passing a caller's arbitrary string ID.
  private readonly nominal = true;
  isAttempt(): boolean { return this.nominal; }
}
interface Bucket { tokens: number; refillAt: number; level: number; decayAt: number; blockedUntil: number }
interface Attempt { binding: string; admitted: boolean; denied: boolean; pending?: Promise<unknown>; completed?: { value: unknown } }

/** Bounded identity table; attempts are weakly held, so discarded drafts are collected. */
export class DmChatLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly attempts = new WeakMap<DmSendAttempt, Attempt>();
  private lastNow = 0;
  constructor(private readonly clock: () => number = () => performance.now()) {}

  private now(): number {
    const observed = this.clock();
    if (!Number.isFinite(observed) || observed < 0) throw new DmChatPolicyError('clock', 'Local messaging clock is unavailable.');
    // A backwards observation cannot refill tokens or shorten a restriction.
    this.lastNow = Math.max(this.lastNow, observed);
    return this.lastNow;
  }
  private refresh(b: Bucket, now: number): void {
    b.tokens = Math.min(3, b.tokens + (now - b.refillAt) / 1000);
    b.refillAt = now;
    const decay = Math.floor((now - b.decayAt) / QUIET_DECAY_MS);
    if (decay > 0) { b.level = Math.max(0, b.level - decay); b.decayAt += decay * QUIET_DECAY_MS; }
  }
  private bucket(identity: string, now: number): Bucket {
    const existing = this.buckets.get(identity);
    if (existing) { this.refresh(existing, now); return existing; }
    if (this.buckets.size >= MAX_IDENTITIES) {
      for (const [key, b] of this.buckets) {
        this.refresh(b, now);
        if (b.tokens === 3 && b.level === 0 && b.blockedUntil <= now) this.buckets.delete(key);
      }
    }
    if (this.buckets.size >= MAX_IDENTITIES) throw new DmChatPolicyError('capacity', 'Too many active local messaging identities. Wait for quiet recovery.');
    const b = { tokens: 3, refillAt: now, level: 0, decayAt: now, blockedUntil: 0 };
    this.buckets.set(identity, b);
    return b;
  }
  status(identity: string): { retryAfterMs: number; available: number } {
    const now = this.now();
    const b = this.buckets.get(identity);
    if (!b) return { retryAfterMs: 0, available: 3 };
    this.refresh(b, now);
    return { retryAfterMs: Math.max(0, b.blockedUntil - now), available: Math.floor(b.tokens) };
  }

  async run<T>(identity: string, binding: string, text: string, attempt: DmSendAttempt, action: () => Promise<T>): Promise<T> {
    assertOutgoingChatText(text);
    if (!(attempt instanceof DmSendAttempt) || !attempt.isAttempt()) throw new DmChatPolicyError('attempt', 'Invalid local message attempt.');
    let a = this.attempts.get(attempt);
    const exactBinding = JSON.stringify([identity, binding, text]);
    if (a && a.binding !== exactBinding) throw new DmChatPolicyError('attempt', 'Message attempt belongs to a different draft or backend.');
    if (!a) { a = { binding: exactBinding, admitted: false, denied: false }; this.attempts.set(attempt, a); }
    if (a.pending) return a.pending as Promise<T>;
    if (a.completed) return a.completed.value as T;
    if (a.admitted) {
      const remaining = this.status(identity).retryAfterMs;
      if (remaining > 0) throw new DmChatPolicyError('cooldown', 'Local messaging cooldown is active.', remaining);
    }
    if (!a.admitted) {
      const now = this.now();
      const b = this.bucket(identity, now);
      if (b.blockedUntil > now) {
        a.denied = true;
        throw new DmChatPolicyError('cooldown', 'Local messaging cooldown is active.', b.blockedUntil - now);
      }
      if (b.tokens < 1) {
        // Retrying the same refused attempt never escalates. Fresh overloads do.
        if (!a.denied) {
          b.level = Math.min(COOLDOWNS_MS.length, b.level + 1);
          b.blockedUntil = now + COOLDOWNS_MS[b.level - 1]!;
          b.decayAt = now;
        }
        a.denied = true;
        throw new DmChatPolicyError('cooldown', 'Slow down before sending another message.',
          Math.max(b.blockedUntil - now, Math.ceil((1 - b.tokens) * 1000)));
      }
      b.tokens -= 1;
      b.decayAt = now;
      a.admitted = true;
    }
    const current = a;
    const pending = Promise.resolve().then(action);
    current.pending = pending;
    try {
      const value = await pending;
      current.completed = { value };
      return value;
    } finally { delete current.pending; }
  }
}
