import { isDeepStrictEqual } from 'node:util';
import { descriptorSha256, isPowRequiredRejection, NIP98_KIND, requestDescriptor } from '@smirk/core';

export const challenge = '/auth/nostr/register-challenge';
export const nostr = '/auth/nostr/register';
export const btc = '/auth/extension';
export type Identity = { fingerprint: string; keys: Array<{asset: string; public_key: string}> };

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Existing-account authentication refused');
}
export function known(value: any): boolean {
  return value?.exists === true && value.keys_valid === true && !value.error;
}

// Only pass through the packaged client's login for a verified existing seed.
// The server verifies the signature. This gate binds its destination, action,
// identity and single-use nonce before even forwarding the signed proof.
export class LoginGate {
  private checked = false;
  private nonce = '';
  private used = new Set<string>();
  private fallback = false;
  private inFlight = '';
  private account = '';
  private logins = 0;

  constructor(private readonly api: string, private readonly native: boolean,
    private readonly identity: Identity, private readonly pubkey: string,
    private readonly legacyBtc?:string) {}

  get authenticated() {
    return !!this.account && !this.inFlight && !this.fallback;
  }

  restored(result: unknown) {
    this.checked = known(result);
    check(this.checked);
  }

  beginChallenge() {
    check(this.native && this.checked && !this.inFlight && !this.fallback && this.logins < 2);
    this.inFlight = challenge;
  }

  acceptChallenge(value: any) {
    const nonce = value?.nonce;
    check(this.inFlight === challenge && typeof nonce === 'string' && nonce && !this.used.has(nonce));
    this.used.add(nonce);
    this.nonce = nonce;
    this.inFlight = '';
  }

  async begin(path: string, body: any, recheck: () => Promise<unknown>) {
    check(this.checked && !this.inFlight && this.logins < 2 &&
      body.seed_fingerprint === this.identity.fingerprint && isDeepStrictEqual(body.keys, this.identity.keys) &&
      (body.onboarding_intent === undefined || body.onboarding_intent === 'import'));
    const common = ['keys', 'seed_fingerprint', 'onboarding_intent', 'xmr_start_height', 'wow_start_height'];
    if (path === nostr) {
      check(this.native && !this.fallback && this.nonce && body.nonce === this.nonce &&
        Object.keys(body).every(k => common.includes(k) || k === 'nonce' || k === 'nostr_token') &&
        typeof body.nostr_token === 'string' && body.nostr_token.startsWith('Nostr '));
      const event = JSON.parse(Buffer.from(body.nostr_token.slice(6), 'base64').toString());
      check(event.kind === NIP98_KIND && event.pubkey === this.pubkey && event.content === '' &&
        isDeepStrictEqual(event.tags, [
          ['u', this.api + nostr], ['method','POST'], ['purpose','nostr_register'], ['challenge',this.nonce],
          ['payload', descriptorSha256(requestDescriptor('POST', '/api/v1' + nostr, '', ''))],
        ]));
      this.nonce = '';
    } else {
      // 0.3.7 signs the pre-v0.3 key as well on a hardened server. Only
      // admit that pair for the same locally derived test wallet. The backend
      // checks both proofs, including the API URL and timestamp.
      if('rotation_public_key' in body || 'rotation_signature' in body){
        check(!!this.legacyBtc && body.rotation_public_key===this.legacyBtc &&
          typeof body.rotation_signature==='string' && body.rotation_signature.length>0);
        common.push('rotation_public_key','rotation_signature');
      }
      check(path === btc && (!this.native || this.fallback) &&
        Object.keys(body).every(k => common.includes(k) || k === 'signature' || k === 'signed_timestamp') &&
        typeof body.signature === 'string' && body.signature.length > 0);
    }
    this.checked = false;
    this.inFlight = path;
    this.fallback = false;
    check(known(await recheck()));
  }

  finish(path: string, status: number, data: any) {
    check(this.inFlight === path && (path === nostr || path === btc));
    if (path === nostr && (status === 409 || (status === 400 &&
      isPowRequiredRejection({status, code:data?.code, error:data?.error})))) {
      // A known seed without a linked npub uses the client's BTC fallback.
      // It still has to pass the immediate primary recheck in begin().
      this.checked = true;
      this.fallback = true;
    } else {
      check(status === 200 && data?.is_new === false && typeof data.user?.id === 'string' && data.user.id &&
        (!this.account || this.account === data.user.id) &&
        (data.user.nostr_pubkey === this.pubkey || (path === btc && data.user.nostr_pubkey == null)));
      this.account = data.user.id;
      this.logins++;
    }
    this.inFlight = '';
  }
}
