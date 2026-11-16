# Eigenwallet taker specification

> Status: draft, extracted from eigenwallet core 5.0.4, partly verified by regtest capture, never run against a mainnet maker · Updated 2026-11-16 · Applies to: Smirk eigenswap taker

This directory is the behavioral specification for a taker that
interoperates with eigenwallet makers. [EIGENSWAP](../../EIGENSWAP.md) owns
the plan and the decisions; this directory owns the protocol facts.

## Sections

| File | Prefix | Clauses | Scope |
| --- | --- | --- | --- |
| [01-network.md](01-network.md) | NET | 81 | Transport stack, identity, rendezvous discovery, quotes, wormholes |
| [02-swap-setup.md](02-swap-setup.md) | SET | 88 | Setup stream, message encodings, checks by each side, input ownership proofs |
| [03-bitcoin.md](03-bitcoin.md) | BTC | 99 | Transaction graph, scripts, timelocks, fees, secret extraction |
| [04-monero-and-cryptography.md](04-monero-and-cryptography.md) | XMR | 119 | Key material, cross-curve proof, adaptor signatures, Monero lock and sweep |
| [05-taker-state-machine.md](05-taker-state-machine.md) | FSM | 119 | States, transitions, persistence, post-setup messages, timing, recovery |
| [06-captured-vectors.md](06-captured-vectors.md) | VEC | 19 | What a regtest capture confirms, corrects and leaves open; governs on conflict |
| [07-review-amendments.md](07-review-amendments.md) | RVW | 25 | Safety clauses and corrections from the independent review; governs on conflict |
| [QUESTIONS.md](QUESTIONS.md) | | | Implementation questions and the specification side's answers |

Each clause carries a role tag: `[taker]` for what the taker does,
`[maker-observed]` for maker behavior the taker relies on or tolerates, and
`[safety]` for checks that protect the taker's funds or privacy.

## How this specification is used

1. **Implementers work from these files only.** Anyone, human or agent, who
   writes the taker must not read eigenwallet source. A question the
   specification does not answer goes to the specification side, and the
   answer lands here as a new or corrected clause.
2. **The specification side does not write the implementation.** Anyone who
   has read eigenwallet source stays on this side.
3. **No source in this directory.** Clauses state behavior in prose, tables
   and formulas. Protocol identifiers, serialized names, constants and byte
   layouts are stated exactly because interoperability requires them.
   Source locations are kept in a private traceability record, not here.
4. **Safety clauses may be stricter than upstream.** They are marked, and
   they never change what a maker observes on the wire except where a clause
   says so.

## What is and is not established

- Every clause comes from static reading of upstream at release 5.0.4 and of
  the public crates it depends on. Nothing was built or run.
- A sample of facts in each section was rechecked against the source by a
  second reader: timelocks, the lock script, protocol identifiers, frame
  limits, the stream cap, key derivation labels and the redeem margin.
- Each section ends with **Unknowns and vectors to capture**. Until those are
  captured from a real maker and taker on regtest, encodings derived from
  dependency source are provisional. The first engineering step is that
  capture, not the implementation.
- Hex examples in the setup section were assembled from the stated rules, not
  captured.

## Tracking upstream

The specification is pinned to one upstream release. Before the taker may
talk to makers on a newer release, the specification side diffs that release
against these clauses, updates them, and records the release here.

| Upstream release | Date | Specification state |
| --- | --- | --- |
| 5.0.4 | 2026-11-16 | Extracted; seven regtest swaps captured; rendezvous, reserve proofs and reorg behavior still unverified |

## Documentation checklist

- [x] Each changed behavior has one owner and an implementation reference.
- [ ] Build, verification and failure paths are documented.
- [x] Implemented, planned and deployed status remain distinct.
- [ ] Generated references come from their source definitions.
- [x] Private evidence and all credential values are absent.
