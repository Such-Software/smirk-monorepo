/** Editable draft suggestions only. Exact fees and spend authority require later review. */
import { BASICSWAP_DEFAULT_RELAYS } from '@smirk/core';
import { nativeMakerRelaySelection } from './native-maker-relay';

export const NATIVE_SWAP_DEFAULTS = Object.freeze({
 feeLtc: '1',
 feeWow: '0.0026',
 offerSeconds: '600',
 maxWowFee: '0.02',
});

// Stock BasicSwap 0.19.2 DEFAULT_NOSTR_RELAYS. A backend suggestion may override
// these editable defaults until the user chooses their own relays.
export const NATIVE_DEFAULT_RELAYS = BASICSWAP_DEFAULT_RELAYS;

/** A messaging inbox is not evidence that a relay carries BasicSwap events. */
export function nativeSwapBackendRelays(value: unknown): readonly string[] {
 if (!value || typeof value !== 'object') return Object.freeze([]);
 const advertised = (value as { native_swaps?: unknown }).native_swaps;
 if (!advertised || typeof advertised !== 'object') return Object.freeze([]);
 const { protocol_version, relay_urls } = advertised as { protocol_version?: unknown; relay_urls?: unknown };
 if (protocol_version !== 8 || !Array.isArray(relay_urls)) return Object.freeze([]);
 try { return nativeMakerRelaySelection(relay_urls); } catch { return Object.freeze([]); }
}

/** A public backend suggestion never supplies amounts, selects inputs or raises an action cap. */
export function nativeSwapLtcFeeSuggestion(value: unknown): string | null {
 if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 10000) return null;
 const milli = Math.ceil(value * 1000);
 if (!Number.isSafeInteger(milli)) return null;
 return `${Math.floor(milli / 1000)}${milli % 1000 ? `.${String(milli % 1000).padStart(3, '0').replace(/0+$/, '')}` : ''}`;
}
