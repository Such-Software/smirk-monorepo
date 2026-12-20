import type { GrinTxJournalEntry } from './grin-tx-journal';

export async function grinChainStatus(
  entry: GrinTxJournalEntry, route: NonNullable<GrinTxJournalEntry['origin']>,
  lookup: (excess: string) => Promise<{ kernel_height: number | null; tip_height: number; search_start_height: number } | undefined>,
  remember: (height: number) => Promise<void>,
): Promise<string | undefined> {
  if (entry.status === 'cancelled') return undefined;
  if (!entry.kernelExcess) return entry.status === 'pending' ? undefined : 'Confirmation unknown';
  if (!entry.origin || !/^(08|09)[0-9a-f]{64}$/.test(entry.kernelExcess)) return 'Confirmation unknown';
  if (entry.origin.backendUrl !== route.backendUrl || entry.origin.apiStyle !== route.apiStyle)
    return 'Select the original backend to check confirmation';
  const observation = await lookup(entry.kernelExcess).catch(() => undefined);
  if (!observation || !Number.isSafeInteger(observation.tip_height) || observation.tip_height < 0
      || !Number.isSafeInteger(observation.search_start_height) || observation.search_start_height < 0
      || observation.search_start_height > observation.tip_height)
    return 'Confirmation unavailable';
  const { kernel_height: height, tip_height: tip } = observation;
  if (height === null) return entry.lastMinedHeight !== undefined
    ? 'Previously mined at block ' + entry.lastMinedHeight + ' · inclusion no longer verified'
    : observation.search_start_height > 0 ? 'Confirmation unknown · only recent blocks checked'
    : 'No kernel found in blocks ' + observation.search_start_height + '–' + tip;
  if (!Number.isSafeInteger(height) || height < 0 || height > tip || (height < observation.search_start_height && height !== entry.lastMinedHeight) || !Number.isSafeInteger(tip - height + 1))
    return 'Confirmation unavailable';
  await remember(height);
  const depth = tip - height + 1;
  return depth + (depth === 1 ? ' confirmation' : ' confirmations') + ' · block ' + height;
}
