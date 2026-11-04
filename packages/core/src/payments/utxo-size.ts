/** Conservative serialized weight for BIP84 inputs and explicit output sizes. */
export function estimateP2wpkhVsize(inputs: number, outputBytes: readonly number[]): number {
  if (!Number.isSafeInteger(inputs) || inputs < 0 || inputs > 1_000_000)
    throw new Error('UTXO input count is outside the supported size range.');
  if (!Array.isArray(outputBytes) || !outputBytes.length || outputBytes.length > 1_000_000)
    throw new Error('Serialized UTXO output count is invalid.');
  const outputs = Array.from(outputBytes);
  if (outputs.some(bytes => !Number.isSafeInteger(bytes) || bytes < 9 || bytes > 1_000_000))
    throw new Error('Serialized UTXO output sizes are invalid.');
  const compactSize = (count: number) => count < 0xfd ? 1 : count <= 0xffff ? 3 : 5;
  const baseBytes = 8 + compactSize(inputs) + 41 * inputs + compactSize(outputs.length)
    + outputs.reduce((sum, bytes) => sum + bytes, 0);
  // Worst DER signature with sighash, compressed key and witness stack lengths: 109 bytes.
  const witnessBytes = inputs ? 2 + 109 * inputs : 0;
  const weight = 4 * baseBytes + witnessBytes;
  if (!Number.isSafeInteger(weight)) throw new Error('Estimated UTXO weight exceeds the supported range.');
  return Math.ceil(weight / 4);
}
