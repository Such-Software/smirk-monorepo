# Captured vectors for eigenswap-core

> Status: test data · Updated 2026-11-15 · Applies to: `crates/eigenswap-core` tests

These files are data captured from a run of the reference maker and taker
(eigenwallet core 5.0.4) against each other on an isolated regtest network.
They contain bytes only: application messages, transactions, signatures and
the fixed inputs that produced them. They contain no source code.

They are a subset of a larger capture, reduced to stay small:

- seven scenarios: `happy_path`, `refund_full`, `punish`,
  `partial_refund_reclaim`, `partial_refund_withhold`, `partial_refund_mercy`,
  `early_refund`;
- per scenario: `bitcoin/templates.json`, `bitcoin/transactions.json`,
  `crypto/setup_secrets_and_fees.json`, `crypto/signature_events.json` and
  `monero/transactions.json` as captured (the Monero file without the node
  status block), `crypto/derivation_and_ownership.json` (three event kinds
  taken from the raw event log) and `network/messages.json` (swap protocol
  messages only, repeats removed, tooling decodes removed);
- the two large setup frames, Message0 and Message1, are kept for
  `happy_path` only and marked `hex_omitted` elsewhere;
- `_codec/codec_vectors.jsonl`: codec vectors as captured. Some lines are not
  valid JSON because a name carries unescaped quotes; the tests cut fields
  out by position.

Field names are labels chosen by the capture tooling, not a specification.
The tests in `src/kat.rs` use the bytes and check them against clauses of
`docs/eigenswap/spec`.

Every key in these files belongs to a throwaway regtest wallet. None controls
funds on any public network.

The capture ran Bitcoin regtest paired with Monero mainnet address prefixes,
with timelocks set per scenario; the values are in each scenario's
`crypto/setup_secrets_and_fees.json`.

## Documentation checklist

- [x] Each changed behavior has one owner and an implementation reference.
- [ ] Build, verification and failure paths are documented.
- [x] Implemented, planned and deployed status remain distinct.
- [ ] Generated references come from their source definitions.
- [x] Private evidence and all credential values are absent.
