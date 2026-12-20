import { api, bytesToHex, decrypt, encrypt, hexToBytes, type TipSweepKeyImage, type UnlockedWallet } from '@smirk/core';
import { sha256 } from '@noble/hashes/sha256';
import { assertOperationSession } from './operation-auth';

type State = 'candidate' | 'submitted' | 'reported';
type Report = { slot: string; tipId: string; txid: string; state: State; keyImages?: TipSweepKeyImage[] };
const encoder = new TextEncoder();
const digest = (value: string) => bytesToHex(sha256(encoder.encode(value)));
const busy = new Set<string>();

/** The original wallet and backend own settlement even if the approval
 * document disappears. No spend key or transaction wire is persisted. */
export function tipSweepReports(wallet: UnlockedWallet, userId: string) {
  const backend = api.getBaseUrl(), generation = api.getBackendGeneration(), style = api.getWalletApiStyle();
  const prefix = 'smirk:tip-sweep:v1:' + digest(JSON.stringify([wallet.fingerprint, backend, style, userId])) + ':';
  const slotFor = (id: string) => prefix + digest(id);
  const current = () => {
    assertOperationSession(wallet);
    if (api.getBaseUrl() !== backend || api.getBackendGeneration() !== generation || api.getWalletApiStyle() !== style)
      throw Error('Reopen the original wallet and server to check this tip.');
  };
  const withKey = <T>(run: (key: Uint8Array) => T): T => {
    current();
    const key = sha256.create().update(encoder.encode('Smirk/tip-sweep/v1')).update(wallet.keys.btc.privateKey).digest();
    try { return run(key); } finally { key.fill(0); }
  };
  const seal = (row: Report) => withKey(key => bytesToHex(encrypt(encoder.encode(JSON.stringify(row)), key)));
  const open = (slot: string, value: unknown): Report => {
    if (typeof value !== 'string') throw Error('Cannot read the saved tip sweep.');
    const row = withKey(key => JSON.parse(new TextDecoder().decode(decrypt(hexToBytes(value), key)))) as Report;
    if (row.slot !== slot || slot !== slotFor(row.tipId) || !['candidate','submitted','reported'].includes(row.state))
      throw Error('The saved tip sweep does not match this tip.');
    return row;
  };
  const read = async (id: string) => {
    const slot = slotFor(id), value = (await chrome.storage.local.get(slot))[slot];
    current();
    return value === undefined ? undefined : open(slot, value);
  };
  const save = async (slot: string, ciphertext: string) => {
    await chrome.storage.local.set({ [slot]: ciphertext });
    if ((await chrome.storage.local.get(slot))[slot] !== ciphertext) throw Error('The tip sweep could not be saved. Check Activity.');
  };
  const prepare = async (tipId: string, txid: string, keyImages?: TipSweepKeyImage[]) => {
    const slot = slotFor(tipId);
    const reserve = async () => {
      if (busy.has(slot)) throw Error('This tip already has a sweep in progress.');
      busy.add(slot);
      try {
        if (await read(tipId)) throw Error('A sweep is already saved. Check Activity before trying again.');
        const row = { slot, tipId, txid, ...(keyImages ? { keyImages } : {}) };
        const submitted = seal({ ...row, state: 'submitted' });
        await save(slot, seal({ ...row, state: 'candidate' }));
        current();
        // Save the acknowledgement even on lock, without retaining the key.
        return () => save(slot, submitted);
      } finally { busy.delete(slot); }
    };
    return globalThis.navigator?.locks ? navigator.locks.request(slot, reserve) : reserve();
  };
  const report = async (row: Report) => {
    if (row.state !== 'submitted') return null;
    current();
    const response = await api.confirmTipSweep(row.tipId, row.txid, row.keyImages, {
      assertCurrent: current, signal: new AbortController().signal, timeoutMs: 10_000, maxResponseBytes: 16384,
    });
    current();
    if (response.error || !response.data) return null;
    if (response.data.sweep_txid === row.txid)
      await save(row.slot, seal({ slot: row.slot, tipId: row.tipId, txid: row.txid, state: 'reported' }));
    return response.data;
  };
  const check = async (tipId: string) => {
    const row = await read(tipId);
    if (!row) return undefined;
    if (row.state === 'candidate') return { ok: false as const, error: 'A saved sweep may have been sent. Check Activity before trying again.' };
    await report(row).catch(() => null);
    return { ok: true as const, txid: row.txid, confirming: true };
  };
  const reconcile = async () => {
    current();
    const all = await chrome.storage.local.get(null);
    const seen = new Set<string>();
    const pending: Report[] = [];
    let failed = false;
    for (const [slot, value] of Object.entries(all)) {
      if (!slot.startsWith(prefix)) continue;
      const row = open(slot, value);
      seen.add(row.tipId);
      if (row.state === 'submitted') pending.push(row);
      if (row.state === 'candidate') failed = true;
    }
    for (const row of pending.slice(0, 8)) {
      if (!await report(row).catch(() => null)) failed = true;
    }
    current();
    return { seen, failed };
  };
  return { prepare, read, report, check, reconcile };
}

export type SweepCheckpoint = (txid: string, images?: TipSweepKeyImage[]) => Promise<() => Promise<void>>;
