# Captured vectors and what they settle

> Status: draft, from one regtest capture of eigenwallet core 5.0.4 · Updated 2026-11-16 · Applies to: Smirk eigenswap taker

The reference maker and taker were run against each other on an isolated
regtest network, with every application message and transaction recorded.
This section records what those bytes confirm, what they correct, and what
they cannot show. An earlier draft of VEC-2, VEC-9 and the timelock note was wrong and was
corrected after the implementation side checked them against the bytes. Clause prefix VEC. Where a VEC clause and an earlier clause
disagree, the VEC clause governs, because it comes from bytes on the wire.

The vector files are kept outside the repository. The implementation side
receives a copy that contains data only.

## Scenarios captured

Seven complete swaps, all on the reference's own test profile: happy path;
cancel then full refund (deposit zero); punish then cooperative redeem;
partial refund ending in reclaim, in withhold, and in mercy (deposit
non-zero); early refund.

The reference test harness overrides the timelocks per scenario, so no single
regtest profile describes the capture:

| Scenario | Cancel | Punish | Remaining refund |
| --- | --- | --- | --- |
| happy path, early refund | 180 | 50 | 5 |
| full refund | 16 | 50 | 5 |
| punish | 16 | 10 | 5 |
| partial refund: reclaim, mercy | 16 | 50 | 3 |
| partial refund: withhold | 16 | 50 | 100 |

A stock regtest build compiles in 106, 50 and 5, as BTC states. Mainnet values
are unaffected. The harness also sets the Hermes funding amount to 0.02 XMR;
the default in FSM stands.

## Network and quotes

**VEC-1** [taker] The quote request body is the four bytes `6e 75 6c 6c`
(the JSON text `null`), with no length prefix. Confirms NET.

**VEC-2** [maker-observed] The deposit ratio in a quote is a JSON number in
shortest floating-point form. Observed: `0.0` for zero, `0.05`, `0.2`,
`0.0001`, `0.123456789`, and `1e-6` for one millionth. A maker does print an
exponent for small values. A taker MUST accept both plain and exponent forms.
The reference decoder also accepts the ratio as a string and as an integer.

**VEC-3** [maker-observed] In one swap the two peers used nine streams on one
connection in total, never more than the cap at once: two ping, two identify,
one setup, two quote, one transfer proof, one encrypted signature. The taker
keeps polling quotes during and after setup.

**VEC-4** [taker] The wormhole request is a two-entry map: `address` first,
as a byte string holding the binary multiaddr, then `active` as a boolean.
The only accepted positive response is the single byte `80`. A null or empty
body is refused by the reference decoder.

## Setup stream

**VEC-5** [taker] Every frame on the setup stream, in both directions, is a
one-entry map keyed `Ok` or `Err`, preceded by the varint length. This
includes the taker's own frames: the spot price request, Message0, Message2
and Message4 are each sent inside `Ok`. No frame has trailing bytes.

**VEC-6** [maker-observed] Frame order and sizes in a zero-deposit swap,
payload bytes excluding the length prefix:

| # | Direction | Content | Bytes |
| --- | --- | --- | --- |
| 1 | taker to maker | spot price request | 65 |
| 2 | maker to taker | spot price response | 18 |
| 3 | taker to maker | Message0 | about 112,500 |
| 4 | maker to taker | Message1 | about 112,500 |
| 5 | taker to maker | Message2 | about 1,300 |
| 6 | maker to taker | Message3 | about 520 |
| 7 | taker to maker | Message4 | about 475 |
| 8 | taker to maker | decision `Commit` | 11 |
| 9 | maker to taker | confirmation, null | 5 |

Message0 and Message1 are dominated by the cross-curve proof.

**VEC-7** [taker] Message3 is a four-entry map with keys in this order:
`tx_cancel_sig`, `tx_full_refund_encsig`, `tx_partial_refund_encsig`,
`tx_reclaim_sig`. Message4 is a six-entry map with keys in this order:
`tx_punish_sig`, `tx_cancel_sig`, `tx_early_refund_sig`, `tx_reclaim_sig`,
`tx_withhold_sig`, `tx_mercy_sig`. Every key is always present. An unused
option is the CBOR null, never an omitted key.

**VEC-8** [maker-observed] With a zero deposit, the maker sends the full
refund adaptor signature and nulls for the partial refund pair; the taker
sends nulls for reclaim, withhold and mercy. With a non-zero deposit it is the
mirror image.

**VEC-9** [taker] In the `AntiSpamDepositRatioTooHigh` error, `ratio` and
`max` are CBOR floats in the shortest width that holds the value exactly:
0.25 is the half-precision item `f9 3400` and 0.2 is the double-precision
item `fb 3fc999999999999a`. SET's statement stands. A taker decoder SHOULD
also accept an integer or text form.

**VEC-10** [taker] Plain signatures travel as arrays of 64 small integers and
adaptor signatures as arrays of 162. The swap identifier, view key shares,
the Monero transaction key and scripts travel as byte strings. Confirms the
two-encoding rule in SET.

## Bitcoin

**VEC-11** [maker-observed] The reference taker's lock transaction is version
2 with input sequence `0xFFFFFFFD` and a locktime equal to a recent block
height. BTC's expectation of the sequence stands. In the capture it has three
outputs: the shared output first, then a small output that funds the
reference's optional on-chain backup (enabled in the capture's setup, off by
default), then change. A default reference taker's lock therefore has two
outputs, shared then change. A taker SHOULD set the locktime to the current
block height, as the reference does, so that its lock transaction is not
distinguishable by a zero locktime. A maker accepts a zero locktime.

**VEC-12** [taker] Observed transaction forms:

| Transaction | Version | Input sequence | Locktime |
| --- | --- | --- | --- |
| cancel | 3 | the cancel timelock | 0 |
| full refund, partial refund | 3 | 1 | 0 |
| reclaim | 2 | the reclaim timelock | 0 |
| punish | 2 | the punish timelock | 0 |
| redeem, early refund, withhold, mercy | 2 | `0xFFFFFFFF` | 0 |

Version 3 cancel and refund transactions were mined by a node enforcing
standardness.

**VEC-13** [taker] Every spend of a shared output has three witness items:
the taker-key signature, then the maker-key signature, then the 70-byte
script `21 <A> ad 21 <B> ac`. Every reference signature observed is low-S,
with 71 or 72 byte encodings including the sighash byte.

**VEC-14** [taker] For every presigned template in all seven swaps, the
sighash recomputed from the BTC rules equals the one the reference signed.

## Keys and proofs

**VEC-15** [taker] Per-swap key derivation is HKDF-SHA256 with salt
`eigenwallet/bob-swap-keys/v1`. The Bitcoin key uses info
`swap_id || "BITCOIN"` and 32 bytes of output; the Monero spend share uses
info `swap_id || "MONERO"` and 64 bytes of output reduced modulo the ed25519
group order. A fixed-input vector is in the capture.

**VEC-16** [taker] The ownership proof for lock inputs signs a challenge
built from the swap identifier (16 bytes), `A` (33), `B` (33) and the lock
transaction identifier (32, internal byte order). The signature is DER ECDSA
with no sighash byte, low-S.

**VEC-17** [maker-observed] The Monero lock transaction (six captured; the
early refund scenario has none) has three outputs, no unlock time, one transaction public key in its extra field,
and the current ring signature type. One of the three outputs is the Hermes
funding output.

**VEC-18** [taker] The cooperative redeem response is a one-entry map keyed
`Fullfilled` (this spelling) containing the swap identifier as a byte string,
the maker's spend share as an array of 32 integers, and the lock transfer
proof (transaction hash as text, transaction key as a byte string). The three
post-setup acknowledgements are each a single byte.

## Behavior found while capturing

**VEC-19** [safety] Fee agreement is fragile when fee data is sparse. On a
quiet chain the two reference peers derived fee rates more than a factor of
three apart, so setup ended with `InvalidFeeProposal` before any swap. A
taker MUST treat that refusal as an ordinary, retryable outcome, MUST NOT
widen its acceptance window to get a swap through, and SHOULD take its
estimate from more than one source.

## Not settled by this capture

These need a public rendezvous point, Tor, a real balance or a deliberately
misbehaving peer, none of which the isolated network had.

- The signed peer record layout and rendezvous registration (NET).
- Reserve proof format and verification (NET, XMR).
- What a maker does on a sixth concurrent stream (NET).
- Address types other than native segwit version 0 key hash for the taker's
  inputs and refund address (BTC, SET).
- Unconfirmed lock inputs (SET).
- Fee bumping of cancel and refund, and a redeem replacing a cancel (BTC).
- Any reorganization behavior (FSM, XMR).
- Rejection of proofs from peers older than the cross-curve fix (XMR).
- Whether a maker accepts a Hermes message built by another library (FSM).

## Documentation checklist

- [x] Each changed behavior has one owner and an implementation reference.
- [ ] Build, verification and failure paths are documented.
- [x] Implemented, planned and deployed status remain distinct.
- [ ] Generated references come from their source definitions.
- [x] Private evidence and all credential values are absent.
