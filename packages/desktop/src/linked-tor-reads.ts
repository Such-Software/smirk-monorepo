import { fetchReadFeed, readFeed } from '../../extension/src/popup/feed-sources';

export type LinkedTorRead = 'readTorMarket' | 'readTorFeed';
export interface LinkedTorRoute {
  get(path: '/prices' | '/capabilities', signal: AbortSignal): Promise<Response>;
  open(relay: string): WebSocket;
}

export async function readLinkedTor(action: LinkedTorRead, route: LinkedTorRoute, signal: AbortSignal): Promise<string> {
  const response = await route.get(action === 'readTorMarket' ? '/prices' : '/capabilities', signal);
  if (!response.ok) throw Error('The wallet server declined this request.');
  const data: unknown = await response.json();
  if (!data || typeof data !== 'object') throw Error('Invalid wallet server response.');
  if (action === 'readTorMarket') {
    const prices = 'prices' in data ? data.prices : data;
    const currency = 'currency' in data && typeof data.currency === 'string' ? data.currency.toUpperCase() : 'USD';
    if (!prices || typeof prices !== 'object' || !/^[A-Z]{3}$/.test(currency)) throw Error('Invalid prices.');
    const quotes = Object.entries(prices).flatMap(([ticker, value]) => {
      const asset = ticker.toUpperCase();
      if (!['BTC','LTC','XMR','WOW','GRIN'].includes(asset) || typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return [];
      return [asset + ' ' + new Intl.NumberFormat('en-US', {style:'currency',currency,maximumSignificantDigits:6}).format(value)];
    });
    if (!quotes.length) throw Error('Prices unavailable.');
    const updated = 'updated_at' in data && typeof data.updated_at === 'string' ? Date.parse(data.updated_at) : NaN;
    return quotes.join(' · ') + (Number.isFinite(updated) ? '\nUpdated ' + new Date(updated).toISOString() : '');
  }
  const features = 'features' in data ? data.features : undefined;
  if (!features || typeof features !== 'object' || !('nostr_relay' in features) || features.nostr_relay !== true)
    throw Error('The wallet server has no public relay.');
  const messaging = 'messaging' in data ? data.messaging : undefined;
  if (!messaging || typeof messaging !== 'object' || !('relay_url' in messaging) || typeof messaging.relay_url !== 'string')
    throw Error('The wallet server has no public relay.');
  const source = readFeed(messaging.relay_url);
  const notes = await fetchReadFeed(source, signal, relay => route.open(relay));
  if (!notes.length) return 'No public notes on this relay.';
  return notes.slice(0,2).map(note => {
    const text = Array.from(note.content.replace(/[\p{C}\s]+/gu, ' ').trim()).slice(0,90).join('');
    return note.npub.slice(0,14) + '…  ' + text;
  }).join('\n');
}
