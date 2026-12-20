/**
 * Public projection of the ordinary SegWit graph in swap-core/ltc_graph.rs.
 * The signed offer binds the rate per 1,000 vbytes and the gross lock value.
 * Both refund legs reserve 150 vB. The claim beats the refund by 12 atoms.
 */
export function nativeSwapFees(grossAtoms: string, ratePerKvb: string) {
  const gross = BigInt(grossAtoms), rate = BigInt(ratePerKvb);
  if (rate < 1_000n || rate > 10_000_000n) return null;
  const refund = (rate * 150n + 999n) / 1_000n;
  if (gross < 2n * refund + 294n) return null;
  const claim = refund + 12n;
  return {
    claimAtoms: claim.toString(),
    netAtoms: (gross - claim).toString(),
    refundPathAtoms: (2n * refund).toString(),
  };
}
