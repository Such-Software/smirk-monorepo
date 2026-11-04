/** Existing-account session only. No create/link/register/scan fallback.
 * check-restore records audit/rate-limit state; NIP98 login creates a session
 * and login record. Token and signing closure stay in the bounded caller.
 */
export interface ExistingWalletIdentity {
  fingerprint: string;
  publicKeys: Record<string, unknown>[];
  publicNostr: string;
  loginHeader: () => string;
}
export class ExistingAccountRefusal extends Error {
  constructor(readonly code: string) { super(code); }
}
type RecordValue = Record<string, any>;
export type ExistingAccountRequest = (path: '/auth/check-restore' | '/auth/nostr', body?: RecordValue, authorization?: string) => Promise<RecordValue>;
const need = (value: unknown, code: string): void => { if (!value) throw new ExistingAccountRefusal(code); };
export async function existingWalletSession(identity: ExistingWalletIdentity, request: ExistingAccountRequest): Promise<{ accessToken: string; wowStartHeight: unknown }> {
  const restored = await request('/auth/check-restore', { fingerprint: identity.fingerprint, keys: identity.publicKeys });
  need(restored.exists === true && restored.keys_valid === true, 'wallet_or_derivation_unknown');
  const auth = await request('/auth/nostr', undefined, identity.loginHeader());
  const user = auth.user;
  need(user !== null && typeof user === 'object' && !Array.isArray(user), 'invalid_response');
  need(auth.is_new === false && user.nostr_pubkey === identity.publicNostr && typeof user.id === 'string' && user.id.length > 0, 'existing_account_mismatch');
  need(typeof auth.access_token === 'string' && auth.access_token.length > 0 && auth.access_token.length <= 8192, 'session_unknown');
  return { accessToken: auth.access_token, wowStartHeight: restored.wow_start_height };
}
