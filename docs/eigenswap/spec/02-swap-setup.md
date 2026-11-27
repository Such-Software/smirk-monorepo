# Eigenswap swap setup handshake (SET)

> Status: draft, extracted from eigenwallet core 5.0.4 · Updated 2026-11-16 · Applies to: Smirk eigenswap taker

This document specifies the swap setup handshake between a taker ("Bob", pays BTC, receives
XMR) and an eigenwallet 5.0.4 maker ("Alice", runs the `asb` daemon). It covers everything
from the moment the taker opens the setup stream to the moment both sides hold what they
need for the taker to publish the Bitcoin lock transaction.

It is a behavioral specification. It contains no source code. An implementer needs only this
document plus the sibling sections it references.

## 0. Conventions

- Clause identifiers are `SET-n`. Each clause carries a role tag and an interop tag.
- Role tags: `[taker]` is what a taker does, `[maker-observed]` is maker behavior a taker can
  rely on or must tolerate, `[safety]` is a check the taker makes to protect funds or privacy.
- Interop tags: `(R)` is REQUIRED to interoperate with a 5.0.4 maker. `(O)` is OPTIONAL for
  interoperability: local policy, a recommendation, or a stricter rule than the reference
  taker applies. An `(O)` clause can still say MUST. That marks a Smirk safety requirement
  which a maker cannot observe on the wire.
- MUST, SHOULD and MAY have their usual meanings.
- Cross-references use the prefixes of the sibling sections: NET (transport, discovery,
  quotes), BTC (Bitcoin transaction graph, scripts, sighashes), XMR (Monero keys, DLEQ proof
  internals, transfer proof), FSM (taker state machine after setup, recovery).
- "sat" is satoshi. "pico" is piconero (1 XMR = 10^12 pico). "vB" is virtual byte. "wu" is
  weight unit. `cs(n)` is the length in bytes of the Bitcoin compact-size encoding of `n`
  (1 for n < 253).
- Names: `A`/`a` maker Bitcoin key pair, `B`/`b` taker Bitcoin key pair, `S_a`/`s_a` and
  `S_b`/`s_b` the Monero spend key shares (each also has a secp256k1 image), `v_a`/`v_b` the
  Monero private view key shares.
- "Shared script" is the 2-of-2 P2WSH output script over `(A, B)` defined in BTC. Its
  scriptPubKey is 34 bytes and its witness script is 70 bytes.

## 1. Stream, framing and envelope

**SET-1** [taker] (R) The setup protocol ID is the exact ASCII string
`/comit/xmr/btc/swap_setup/5.0.0`. The taker opens one new outbound substream on an
established, authenticated connection to the maker's peer ID and negotiates this ID with the
stream protocol negotiation described in NET. One substream carries exactly one setup
attempt.

**SET-2** [maker-observed] (R) Only the taker opens setup streams. The maker never opens one,
and a taker MUST refuse inbound streams for this protocol ID.

**SET-3** [taker] (R) There is no version or feature negotiation inside the stream. The
protocol ID is the only version signal. A peer that does not support the ID fails the stream
negotiation; the taker MUST treat that as "maker does not support this protocol" and MUST
NOT fall back to another setup protocol.

**SET-4** [taker] (R) Framing. Every message is one frame: an unsigned LEB128 varint giving
the payload length in bytes (7 data bits per byte, least significant group first, high bit
set on every byte except the last, minimal encoding), followed by exactly that many payload
bytes. A non-minimal varint is rejected by the maker.

**SET-5** [taker] (R) The maximum payload length is 307,200 bytes (300 × 1024), inclusive, in
both directions. The taker MUST NOT send a larger frame and MUST fail the stream when the
maker announces a larger one. The largest legitimate messages (Message0 and Message1) are
about 112,000 bytes.

**SET-6** [taker] (R) Each frame payload is exactly one CBOR data item (RFC 8949). Frames may
arrive back to back in one transport read. A reader MUST keep one framing buffer for the
whole life of the stream so that a frame read ahead is not lost. The maker depends on this
for Message4 followed directly by the decision; the taker needs it for an `Err` or a
confirmation that arrives together with other data.

**SET-7** [taker] (R) Envelope. Every payload, in both directions, is a CBOR map with exactly
one entry. The key is the text string `Ok` or the text string `Err`.

- `Ok` carries the message for the current protocol step.
- `Err` carries a setup error (section 16) in place of the message for the current step.

Either side may send `Err` in place of any message it would otherwise send. After sending or
receiving `Err` the handshake is over.

**SET-8** [taker] (R) Serializer rules. The taker MUST emit CBOR exactly as follows.

| Data shape | CBOR encoding |
|---|---|
| Unsigned integer | Major type 0, shortest of the 1, 2, 3, 5 or 9 byte forms |
| Text | Major type 3, definite length, UTF-8 |
| Byte string | Major type 2, definite length |
| Record with named fields | Map (major type 5), definite length, text keys equal to the field names in this document, entries in the listed order |
| Fixed-size byte array (keys, signatures, scalars, points) | Array (major type 4) of definite length N whose elements are N unsigned integers 0 to 255, one per byte. This is not a byte string |
| List | Array, definite length |
| Pair or tuple | Array, definite length equal to the arity |
| Optional value, absent | `null` (single byte `0xf6`); the key is still present |
| Optional value, present | The value itself, with no wrapper |
| Enumeration variant with no data | Text string with the variant name |
| Enumeration variant with one unnamed value | Map of one entry: variant name to value |
| Enumeration variant with named fields | Map of one entry: variant name to a map of the fields |
| Empty record (unit) | `null` |
| Decimal number | CBOR floating point value, see SET-83 |
| Empty map | `0xa0` |

No CBOR tags are used. No indefinite-length items are emitted.

**SET-9** [maker-observed] (R) Byte-array elements follow the integer rule: a byte value 0 to
23 is one CBOR byte, a value 24 to 255 is two (`0x18` then the value). A 32-byte array
therefore occupies between 34 and 66 bytes on the wire. Array headers that recur:
33 elements `98 21`, 64 elements `98 40`, 162 elements `98 a2`, 252 elements `98 fc`,
31 elements `98 1f`, 32 elements `98 20`.

**SET-10** [maker-observed] (O) Decoder tolerance. The maker uses a general CBOR decoder. It
is expected to accept map entries in any order, to ignore unknown keys in records, to treat
a missing key of an optional field as absent, to accept wider-than-minimal integers and
indefinite-length containers, and to ignore bytes that follow the first CBOR item in a
frame. A taker MUST NOT depend on any of this when sending. When receiving, a taker SHOULD
accept any key order and ignore unknown keys, and MUST reject a message in which a required
key is missing or a value has the wrong shape or length.

**SET-11** [taker] (R) There are no keep-alive, ping or acknowledgment messages inside the
setup stream. Liveness is enforced only by the timeouts in section 15. Connection-level
keep-alive belongs to NET.

**SET-12** [maker-observed] (R) Stream closure. The maker closes its side after it has
written the persistence confirmation (SET-70). The taker closes after it has read that
confirmation, or after it has written an abort decision. On any failure the failing side
drops the stream, with or without first writing an `Err` envelope. A taker MUST treat end of
stream, a stream reset or a frame that fails to decode, at any step before SET-70 completes,
as a failed setup.

## 2. Wire encodings of primitive types

**SET-13** [taker] (R) The following encodings apply wherever the named type appears.

| Type | Wire encoding | Notes |
|---|---|---|
| Bitcoin amount | Unsigned integer, satoshi | 64-bit range |
| Monero amount | Unsigned integer, piconero | 64-bit range |
| Swap ID | Byte string of 16 bytes (`50` then the bytes) | UUID in network (big-endian, RFC 4122 field) byte order. Not text |
| secp256k1 public key used in swap messages (`A`, `B`, `S_a_bitcoin`, `S_b_bitcoin`) | Array of 33 integers | SEC1 compressed form (`02` or `03` then X big-endian). The point at infinity is invalid |
| ed25519 public key (`S_a_monero`, `S_b_monero`) | Map of one entry: key `point`, value array of 32 integers | Standard compressed Edwards Y encoding. Must decompress and re-encode to the same 32 bytes |
| Monero private view key share (`v_a`, `v_b`) | Byte string of 32 bytes (`58 20` then the bytes) | Scalar, little-endian, canonical (less than the group order l) |
| Bitcoin address | Text string | Standard address string (bech32, bech32m or base58check) |
| ECDSA signature in swap messages | Array of 64 integers | `r` (32 bytes big-endian) then `s` (32 bytes big-endian). Both nonzero and below the curve order. No DER, no sighash byte |
| Adaptor ("encrypted") ECDSA signature | Array of 162 integers | Layout in SET-14 |
| Cross-curve DLEQ proof | Map of three entries | Layout in SET-15 |
| Fee rate | Unsigned integer | Satoshi per 1,000 vB |
| Redeem fee multiplier | Unsigned integer | Hundredths, valid range 200 to 400 inclusive |
| Bitcoin network name | Text: `Mainnet`, `Testnet`, `Signet` or `Regtest` | `Mainnet` is Bitcoin mainnet |
| Monero network name | Text: `Mainnet`, `Stagenet` or `Testnet` | |
| PSBT | Map of seven entries | Layout in SET-40 |
| Lock input ownership proof | Map of two entries | Layout in SET-46 |

**SET-14** [taker] (R) Adaptor signature layout. The 162 bytes are the concatenation, with no
separators or length prefixes, of:

| Offset | Length | Content |
|---|---|---|
| 0 | 33 | `R`, compressed secp256k1 point. Its X coordinate reduced modulo the curve order must be nonzero |
| 33 | 33 | `R_hat`, compressed secp256k1 point |
| 66 | 32 | `s_hat`, scalar, big-endian |
| 98 | 32 | DLEQ proof challenge |
| 130 | 32 | DLEQ proof response scalar, big-endian |

The verification equation is in BTC-8 and the proof transcript is in XMR-48. The taker only
receives adaptor signatures during setup; it produces its own later (FSM).

**SET-15** [taker] (R) Cross-curve DLEQ proof layout. The proof is a map with these entries in
this order.

| Key | Value |
|---|---|
| `sum_blindings` | Array of 2: a secp256k1 scalar (array of 32 integers, big-endian, may be zero) then an ed25519 scalar (array of 32 integers, little-endian, canonical) |
| `commitments` | Array of exactly 252 elements. Each element is an array of 2: a compressed secp256k1 point (array of 33 integers) then a compressed ed25519 point (array of 32 integers) |
| `proof` | Map of 2 entries, `challenge` then `response` |

Inside `proof`:

- `challenge` is an array of 31 integers.
- `response` is an array of 2: the per-bit responses, then the final response.
- The per-bit responses are an array of exactly 252 elements, one per commitment, in the
  same order. Each element is an array of 2. Its first item is again an array of 2 holding
  `left` then `c`. Its second item is `right`. `left` and `right` are each a scalar pair,
  and `c` is an array of 31 integers.
- The final response is a scalar pair.
- A "scalar pair" is an array of 2: a secp256k1 scalar (array of 32 integers, big-endian)
  then an ed25519 scalar (array of 32 integers, little-endian, canonical).

The meaning of every element, the transcript, the two Pedersen blinding generators and the
verification procedure are in XMR. A decoder MUST reject a non-canonical ed25519 scalar, an
ed25519 point that does not decompress, a secp256k1 scalar at or above the curve order, and
a secp256k1 point that is not a valid compressed point.

## 3. Message sequence

**SET-16** [taker] (R) The handshake is this fixed sequence. No message may be reordered,
repeated or pipelined ahead of the reply it depends on.

| Step | Direction | Message | Purpose |
|---|---|---|---|
| 1 | taker to maker | Spot price request | Amount of BTC and the networks |
| 2 | maker to taker | Spot price response | XMR offered, or a refusal |
| 3 | taker to maker | Message0 | Taker keys, DLEQ proof, view key share, refund address |
| 4 | maker to taker | Message1 | Maker keys, DLEQ proof, view key share, addresses, fee schedule, deposit |
| 5 | taker to maker | Message2 | Unsigned lock transaction and input ownership proofs |
| 6 | maker to taker | Message3 | Maker signatures for cancel and refund |
| 7 | taker to maker | Message4 | Taker signatures for cancel, punish, early refund and the deposit paths |
| 8 | taker to maker | Decision | `Commit` or `Abort` |
| 9 | maker to taker | Persistence confirmation | Sent only after `Commit` and only once the maker has durably stored the swap |

Steps 1 to 7 are the negotiation. Steps 8 and 9 are the commitment.

## 4. Spot price exchange

**SET-17** [taker] (R) Spot price request. A map with two entries in this order.

| Key | Type | Meaning |
|---|---|---|
| `btc` | Bitcoin amount | The exact value of the shared lock output the taker will create |
| `blockchain_network` | Map: `bitcoin` (Bitcoin network name), then `monero` (Monero network name) | The networks the taker operates on |

Network pairs in use: mainnet is `Mainnet`/`Mainnet`; the test deployment is
`Testnet`/`Stagenet`; the regtest harness is `Regtest`/`Mainnet`.

Example, mainnet, 1,000,000 sat. Frame length byte `41`, then payload (65 bytes):
`a1624f6ba2636274631a000f424072626c6f636b636861696e5f6e6574776f726ba267626974636f696e674d61696e6e6574666d6f6e65726f674d61696e6e6574`.
This vector and the other hex examples in this document were assembled from the rules
above, not captured from a maker, and are to be confirmed (section 18, item U3).

**SET-18** [maker-observed] (R) Spot price response. An enumeration with two variants.

- `Xmr`: one unnamed value, a Monero amount. Wire form: `{"Xmr": pico}`. This is the amount
  of XMR the maker will lock for the requested `btc`.
- `Error`: one unnamed value, a spot price error (SET-19). Wire form: `{"Error": error}`.

A refusal arrives inside an `Ok` envelope: `{"Ok": {"Error": ...}}`. Example of an offer of
5 XMR: `a1624f6ba163586d721b0000048c27395000`.

**SET-19** [maker-observed] (R) Spot price error variants, exactly as serialized.

| Variant | Fields (in order) | Sent when |
|---|---|---|
| `NoSwapsAccepted` | none | The maker is in resume-only mode |
| `AmountBelowMinimum` | `min` (Bitcoin amount), `buy` (Bitcoin amount) | `btc` is below the maker's minimum. `buy` echoes the request |
| `AmountAboveMaximum` | `max` (Bitcoin amount), `buy` (Bitcoin amount) | `btc` is above the maker's maximum |
| `BalanceTooLow` | `buy` (Bitcoin amount) | The maker's unlocked XMR balance is below the offered XMR plus a 3,000,000,000 pico fee reserve |
| `BlockchainNetworkMismatch` | `cli` (network pair as sent by the taker), `asb` (the maker's network pair) | The network pair differs from the maker's |
| `Other` | none | The maker could not get a rate or compute a price |

Examples: `{"Ok": {"Error": "NoSwapsAccepted"}}` is
`a1624f6ba1654572726f726f4e6f53776170734163636570746564`;
a below-minimum refusal with `min` 100,000 and `buy` 50,000 is
`a1624f6ba1654572726f72a172416d6f756e7442656c6f774d696e696d756da2636d696e1a000186a06362757919c350`.

**SET-20** [maker-observed] (R) The maker evaluates the request in this order and reports the
first failure: resume-only mode, network pair, minimum, maximum, rate availability, price
computation, XMR balance. Before evaluating, the maker takes a snapshot of its wallets. If
that snapshot fails or takes longer than 60 seconds the maker sends nothing and the stream
ends. After sending a refusal the maker ends the stream.

**SET-21** [maker-observed] (R) The offered XMR comes from the maker's rate at the moment of
the request. It is not bound to an earlier quote (NET) and it does not appear again in any
later setup message or in any signature. The taker MUST store it; it is the amount the taker
later requires in the Monero lock (XMR, FSM).

**SET-22** [safety] (O) Price check against the accepted quote. Let `btc` be the requested
amount in sat, `price` the quoted price of one XMR in sat (NET), `offered` the offered pico
and `p` the taker's tolerance in whole percent (the reference GUI uses 5). The taker MUST:

1. Reject if `price` is zero.
2. Compute `expected = floor(btc × 10^12 / price)` in at least 128-bit arithmetic and reject
   if `expected` exceeds the 64-bit unsigned range.
3. Reject if `offered × 100 + expected × p < expected × 100`.

A rejection here is local: the taker sends nothing and drops the stream. The reference taker
skips this check for swaps without recorded quote terms; a Smirk taker MUST always apply it.

**SET-23** [taker] (R) On an `Error` response, or an `Err` envelope, the taker ends the
attempt. `NoSwapsAccepted`, `BalanceTooLow` and `Other` are conditions that may clear later.
The amount and network errors are not retryable with the same request.

## 5. Message0 (taker to maker)

**SET-24** [taker] (R) Message0 is a map with these entries in this order.

| Key | Type | Meaning |
|---|---|---|
| `swap_id` | Swap ID | Identifier chosen by the taker for this swap |
| `B` | secp256k1 public key | Taker's Bitcoin key for the shared script and all swap signatures |
| `S_b_monero` | ed25519 public key | Taker's Monero spend key share |
| `S_b_bitcoin` | secp256k1 public key | The same secret scalar `s_b` on secp256k1. The maker encrypts the refund adaptor signature to this key |
| `dleq_proof_s_b` | Cross-curve DLEQ proof | Proof that `S_b_monero` and `S_b_bitcoin` share one discrete logarithm |
| `v_b` | Monero private view key share | Sent in the clear by design: both sides know the joint view key |
| `refund_address` | Bitcoin address | Destination of every refund path and of the early refund |

**SET-25** [maker-observed] (R) On Message0 the maker checks, in this order:

1. The DLEQ proof verifies for `(S_b_bitcoin, S_b_monero)`. Failure: `Err` with
   `InvalidDleqProof`.
2. The fee schedule computation of section 7, with the maker's own key, addresses, fee
   rate, multiplier and deposit, and the taker's `B` and `refund_address`. Typed failures
   are sent as `Err` (`AntiSpamDepositTooSmall`, `SwapFeesExceedBudget`,
   `AntiSpamDepositRatioTooHigh`, `InvalidFeeProposal`). Untyped failures (an output below
   its dust threshold, a deposit above the lock amount) end the stream with no message.

The maker does not check the network of `refund_address`, the uniqueness of `swap_id` (that
is checked at persistence, SET-71) or the value of `v_b`.

**SET-26** [taker] (R) The refund address determines the size of the refund transactions and
therefore the shared base fee (section 7) and the dust thresholds. Any standard address the
maker's parser accepts is allowed. The taker MUST use the same address when it evaluates
section 7, or its signatures will not verify.

**SET-27** [safety] (O) The taker SHOULD use a fresh refund address per swap that it
controls, so that a refund can be fee-bumped by spending its output (BTC) and so that
refunds are not linkable.

## 6. Message1 (maker to taker)

**SET-28** [maker-observed] (R) Message1 is a map with these entries in this order.

| Key | Type | Meaning |
|---|---|---|
| `A` | secp256k1 public key | Maker's Bitcoin key |
| `S_a_monero` | ed25519 public key | Maker's Monero spend key share |
| `S_a_bitcoin` | secp256k1 public key | The same secret on secp256k1. The taker later encrypts the redeem signature to it (FSM) |
| `dleq_proof_s_a` | Cross-curve DLEQ proof | Proof for `(S_a_bitcoin, S_a_monero)` |
| `v_a` | Monero private view key share | The joint private view key is `v_a + v_b` modulo l |
| `redeem_address` | Bitcoin address | Where the maker redeems |
| `punish_address` | Bitcoin address | Where the maker punishes |
| `fee_rate` | Fee rate | Proposed rate for all presigned transactions |
| `redeem_multiplier` | Redeem fee multiplier | Redeem fee relative to the base fee |
| `amnesty_amount` | Bitcoin amount | The anti-spam deposit. Zero selects the full refund variant |

A `redeem_multiplier` outside 200 to 400 is a decode failure, not a validation error.

**SET-29** [safety] (R) The taker MUST apply these checks to Message1, in this order, and stop
at the first failure.

| # | Check | On failure |
|---|---|---|
| 1 | Every field decodes under SET-13 to SET-15 | Local failure, drop the stream |
| 2 | `A` differs from `B`, and `S_a_bitcoin` differs from `S_b_bitcoin` (SET-30) | Local failure, drop the stream |
| 3 | `amnesty_amount` equals the deposit implied by the accepted quote (SET-31) | Local failure, drop the stream |
| 4 | Deposit ratio limit (SET-32) | MAY send `Err` `AntiSpamDepositRatioTooHigh` |
| 5 | Fee rate within local limits (SET-34) | MAY send `Err` `InvalidFeeProposal` |
| 6 | `btc` at most 2,100,000,000,000,000 sat, and `amnesty_amount` at most `btc` | Local failure |
| 7 | Spending path budget (SET-37) | MAY send `Err` `SwapFeesExceedBudget` |
| 8 | Funding and dust rules (SET-38) | For the deposit minimum, MAY send `Err` `AntiSpamDepositTooSmall`; otherwise local |
| 9 | DLEQ proof verifies for `(S_a_bitcoin, S_a_monero)`: exactly 252 commitments, `S_a_monero` in the prime-order subgroup, proof valid (XMR) | MAY send `Err` `InvalidDleqProof` |

Only after all nine pass may the taker build the lock transaction and reveal its inputs.

**SET-30** [safety] (O) The taker MUST reject `A = B`. The shared script is not constructible
with a repeated key, and the reference taker terminates abnormally on this input. The taker
SHOULD also reject `S_a_bitcoin = S_b_bitcoin`: the DLEQ proof is not bound to a session, so
a maker can echo the taker's own key and proof.

**SET-31** [safety] (O) Deposit equals the quote. Let `ratio` be the anti-spam deposit ratio
of the refund policy in the accepted quote (NET; zero for a full refund policy). The
expected deposit is zero when `ratio` is zero, otherwise `floor(btc × ratio)` computed in
exact decimal arithmetic. If `ratio` is nonzero and the result is zero, the taker rejects.
The taker MUST require `amnesty_amount` to equal the expected deposit exactly. A Smirk taker
MUST always apply this check. The product MUST be computed on the decimal value of the
ratio (for example 0.02 as 2 × 10^-2), never in binary floating point: a binary product can
land one satoshi below the exact result and reject an honest maker. How the ratio is
recovered from the quote encoding is in NET; see also section 18, item U16.

**SET-32** [safety] (R) Deposit ratio limit. The taker MUST reject when `btc` is zero or when
`amnesty_amount / btc` exceeds 0.2. For the amounts possible on Bitcoin this is exactly the
integer test `5 × amnesty_amount > btc`.

**SET-33** [taker] (R) Timelocks are not negotiated and do not appear on the wire. Both sides
take them from the network profile (SET-88). If the taker used other values its signatures
would not verify and the maker's would not verify for the taker.

## 7. Fee schedule

The fee schedule was introduced with the anti-pinning change in 5.0.1. It replaces
explicitly exchanged per-transaction fees: the maker sends only a rate and a multiplier, and
both sides derive identical fees from identical transaction templates. Any difference in the
derivation makes every signature in Message3 and Message4 invalid, so this section is
REQUIRED in full.

**SET-34** [safety] (R) Local fee limits. Let `e` be the taker's own current fee rate estimate
in sat per 1,000 wu, taken as the larger of its confirmation estimate and the minimum relay
fee it observes (BTC names the sources). Then:

- `own = max(4 × e, 1000)`, in sat per 1,000 vB. `own` must be positive.
- `min_rate = max(ceil(own / 2), 1000)`.
- `max_rate = 3 × own`.
- `max_path_fee = min(100,000 sat, floor(btc / 3))`.

The taker MUST reject a `fee_rate` that is zero, below `min_rate` or above `max_rate`. The
absolute floor of 1,000 (1 sat per vB) applies even when the taker's estimate is lower.
These limits are the taker's local policy and are never sent.

**SET-35** [taker] (R) Template sizes. Let `spk(x)` be the scriptPubKey of address `x` and
`len(x)` its length in bytes. Every presigned transaction has one input that spends a
shared-script output, so its virtual size depends only on its outputs:

`vsize(outputs) = ceil((4 × (51 + Σ (8 + cs(len) + len)) + 222) / 4)`

where the sum runs over the output scripts. The constant 222 is the witness: two signatures
counted at 73 bytes each, the 70-byte witness script, their length prefixes, the stack count
and the segwit marker and flag.

The templates are:

| Transaction | Outputs | Always present |
|---|---|---|
| Cancel | one, shared script (34 bytes) | yes |
| Redeem | one, `spk(redeem_address)` | yes |
| Full refund | one, `spk(refund_address)` | yes |
| Early refund | one, `spk(refund_address)` | yes |
| Punish | one, `spk(punish_address)` | yes |
| Partial refund | two: `spk(refund_address)` and shared script (34 bytes) | only if deposit is nonzero |
| Reclaim | one, `spk(refund_address)` | only if deposit is nonzero |
| Withhold | one, shared script (34 bytes) | only if deposit is nonzero |
| Mercy | one, `spk(refund_address)` | only if deposit is nonzero |

`V` is the maximum `vsize` over the templates present. The lock transaction is excluded.
Reference values: a single shared-script output gives 150; with a 22-byte refund script and
a deposit, `V` is 181; with a 34-byte refund script and a deposit, `V` is 193; with a
22-byte refund script, no deposit and maker addresses of at most 34 bytes, `V` is 150.

**SET-36** [taker] (R) Fees.

- `base = ceil(fee_rate × V / 1000)`.
- `redeem_fee = ceil(base × redeem_multiplier / 100)`.
- The fee of the cancel, punish, full refund, early refund, partial refund, reclaim,
  withhold and mercy transactions is `base` each. The fee of the redeem transaction is
  `redeem_fee`.

The multiplier is at least 2.00 so that the maker's redeem can replace an unconfirmed cancel
transaction, and at most 4.00. Cancel and the refund transactions use the transaction format
selected for all 5.x swaps (BTC, "TRUC" format); there is no negotiation of that format.

**SET-37** [safety] (R) Spending path budget. Let `L` be 2 when the deposit is zero and 4
otherwise (cancel then full refund; or cancel, partial refund, withhold, mercy). The taker
MUST reject when `max(base × L, redeem_fee)` exceeds `max_path_fee`.

**SET-38** [safety] (R) Funding and dust rules. Let `dust(s)` be the dust threshold of script
`s` (SET-39). A "valid output of value v for script s" means `v` is positive and at least
`dust(s)`; a subtraction that would go negative fails the rule. The taker MUST verify all of:

1. `btc` is a valid output for the shared script.
2. `btc − redeem_fee` is a valid output for `spk(redeem_address)`.
3. `btc − base` is a valid output for `spk(refund_address)` (early refund).
4. `C = btc − base` is a valid output for the shared script (cancel).
5. `C − base` is a valid output for `spk(punish_address)`.
6. `C − base` is a valid output for `spk(refund_address)` (full refund).

and, when the deposit `d` is nonzero:

7. `d ≥ max(base + dust(shared script), 2 × base + dust(spk(refund_address)))`. The right
   side is the "minimum deposit" reported in `AntiSpamDepositTooSmall`.
8. `C − (d + base)` is a valid output for `spk(refund_address)` (partial refund).

**SET-39** [taker] (R) Dust threshold. For a script of `n` bytes:

- zero if the script is a provably unspendable data carrier (starts with `OP_RETURN`);
- `3 × (75 + cs(n) + n)` if the script is a witness program (4 to 42 bytes, a version opcode
  `OP_0` or `OP_1` to `OP_16`, then one direct push of 2 to 40 bytes that ends the script);
- `3 × (156 + cs(n) + n)` otherwise.

Reference values: P2WPKH 294, P2WSH and P2TR 330, P2PKH 546, P2SH 540. The shared script is
P2WSH, so `dust(shared script)` is 330.

## 8. Lock transaction and Message2 (taker to maker)

**SET-40** [taker] (R) Message2 is a map with these entries in this order.

| Key | Type | Meaning |
|---|---|---|
| `tx_lock_psbt` | PSBT | The unsigned lock transaction with the spent output of every input |
| `tx_lock_proofs` | Array of lock input ownership proofs | Exactly one per input, in input order |

The PSBT is not sent in its BIP 174 binary form. It is a structured CBOR map with these
seven entries in this order:

| Key | Value |
|---|---|
| `unsigned_tx` | Transaction map (SET-41) |
| `version` | Unsigned integer 0 |
| `xpub` | Empty map |
| `proprietary` | Empty map |
| `unknown` | Empty map |
| `inputs` | Array with one input map (SET-42) per transaction input, same order |
| `outputs` | Array with one output map (SET-43) per transaction output, same order |

**SET-41** [taker] (R) Transaction map: four entries in this order.

| Key | Value |
|---|---|
| `version` | Integer, the transaction version |
| `lock_time` | Unsigned integer, the consensus lock time |
| `input` | Array of input records |
| `output` | Array of output records |

Input record, four entries in order: `previous_output` (map: `txid` as a byte string of 32
bytes in consensus serialization order, which is the reverse of the usual hex display, then
`vout` as an unsigned integer), `script_sig` (byte string, MUST be empty: `40`), `sequence`
(unsigned integer), `witness` (array, MUST be empty: `80`).

Output record, two entries in order: `value` (Bitcoin amount), `script_pubkey` (byte
string).

**SET-42** [taker] (R) PSBT input map: twenty-one entries in this order. The taker sets only
`witness_utxo`.

| # | Key | Value sent |
|---|---|---|
| 1 | `non_witness_utxo` | `null` |
| 2 | `witness_utxo` | Output record of the output being spent: `value`, then `script_pubkey` |
| 3 | `partial_sigs` | Empty map |
| 4 | `sighash_type` | `null` |
| 5 | `redeem_script` | `null` |
| 6 | `witness_script` | `null` |
| 7 | `bip32_derivation` | Empty map |
| 8 | `final_script_sig` | `null` |
| 9 | `final_script_witness` | `null` |
| 10 | `ripemd160_preimages` | Empty map |
| 11 | `sha256_preimages` | Empty map |
| 12 | `hash160_preimages` | Empty map |
| 13 | `hash256_preimages` | Empty map |
| 14 | `tap_key_sig` | `null` |
| 15 | `tap_script_sigs` | Empty map |
| 16 | `tap_scripts` | Empty map |
| 17 | `tap_key_origins` | Empty map |
| 18 | `tap_internal_key` | `null` |
| 19 | `tap_merkle_root` | `null` |
| 20 | `proprietary` | Empty map |
| 21 | `unknown` | Empty map |

All map-valued keys are required by the maker's decoder and MUST be present. The reference
taker strips every other field before sending because full parent transactions can exceed
the frame limit; the maker discards them in any case (SET-48).

**SET-43** [taker] (R) PSBT output map: eight entries in this order, all empty:
`redeem_script` `null`, `witness_script` `null`, `bip32_derivation` empty map,
`tap_internal_key` `null`, `tap_tree` `null`, `tap_key_origins` empty map, `proprietary`
empty map, `unknown` empty map.

**SET-44** [taker] (R) Constraints on the lock transaction. The construction itself (coin
selection, output order, change, sequence numbers) belongs to BTC. To pass maker
verification the transaction MUST satisfy all of:

1. At most 25 inputs. No outpoint appears twice. At least one input.
2. Every input spends a P2WPKH output (version 0 witness program of 20 bytes) whose key the
   taker controls.
3. Every spent output exists and is unspent, in a block or in the mempool, as seen by the
   maker's Electrum servers, with exactly the script and value given in `witness_utxo`.
4. At most 5 outputs.
5. Exactly one output pays the shared script for `(A, B)`, and its value is exactly the
   `btc` of the spot price request.
6. Inputs are unsigned: empty `script_sig`, empty `witness`.
7. The sum of the `witness_utxo` values is at least the sum of the outputs. The difference
   is the lock fee and MUST meet the floor of SET-50.
8. The BIP 174 binary serialization of the reduced PSBT (unsigned transaction plus one
   `witness_utxo` per input, nothing else) is at most 10,000 bytes.

**SET-45** [taker] (R) Ownership challenge. For each attempt the taker computes one 32-byte
challenge:

`challenge = SHA256(T ‖ T ‖ context)`, with `T = SHA256("eigenwallet/utxo-ownership/v1")`

where the tag is the 29-byte ASCII string shown (its SHA-256 is
`05611761df40f4ed0d2b2fa14d414ffd619c38ec5f5bb908ff9db1864395d7fc`) and `context` is the
114-byte concatenation of:

| Length | Content |
|---|---|
| 16 | `swap_id`, the same 16 bytes as on the wire |
| 33 | `A`, compressed |
| 33 | `B`, compressed |
| 32 | Transaction ID of the unsigned lock transaction, in consensus serialization order (the same bytes as a `txid` in SET-41) |

The challenge binds the proofs to the swap, to both keys and to the exact lock transaction.

**SET-46** [taker] (R) Ownership proof. For input `i` the taker signs the challenge with the
private key that controls the output spent by input `i`. The proof is a map with two entries
in this order:

| Key | Type | Content |
|---|---|---|
| `public_key` | Array of 33 integers | The compressed public key whose HASH160 is the witness program of the spent output |
| `signature` | Byte string | ECDSA signature over secp256k1 in strict DER encoding, with no sighash byte appended |

Signature rules: the 32-byte challenge is used directly as the message digest, with no
further hashing. `s` MUST be in the lower half of the curve order; the maker's verifier
rejects a high `s`. Any sound nonce generation is acceptable (the reference uses RFC 6979).
The proofs are listed in input order, and every input needs one, including several inputs
that share a key.

**SET-47** [safety] (O) The challenge is a tagged hash that cannot collide with a transaction
signature hash, so a proof cannot be turned into a spend. The taker MUST still compute the
challenge itself from its own values of `swap_id`, `A`, `B` and the lock transaction, and
MUST NOT sign a challenge supplied by a peer.

**SET-48** [maker-observed] (R) Maker verification of Message2, in order. Each failure ends
the handshake; the table gives the `Err` variant sent.

| # | Maker check | `Err` sent |
|---|---|---|
| 1 | Input count at most 25 | `TxLockTooManyInputs` with `actual` and `maximum` (25) |
| 2 | Input maps equal inputs; output maps equal outputs; at most 5 outputs; inputs unsigned; reduced PSBT at most 10,000 bytes; number of proofs equals number of inputs; fee computable and not negative | `LockInputVerificationFailed` |
| 3 | Lock fee floor (SET-50) | `TransactionFeeTooLow` with `fee` and `estimate` |
| 4 | No duplicate outpoints; exactly one shared-script output; its value equals `btc` | `LockInputVerificationFailed` |
| 5 | Ownership proofs: at least one input, every input has `witness_utxo`, every spent script is P2WPKH, HASH160 of each proof key equals the witness program, every signature verifies | `LockInputVerificationFailed` |
| 6 | Every claimed outpoint is found unspent with the claimed script; value equal | Not found: `LockInputVerificationInconclusive`. Value differs: `LockInputVerificationFailed` |
| 7 | Verification capacity, Electrum availability, the 45 second deadline | `LockInputVerificationInconclusive` |
| 8 | No input is reserved by another setup in progress, and none is used by another swap of this maker that still waits for its lock transaction and was updated in the last 12 hours | `LockInputVerificationInconclusive` |

The maker reduces the PSBT to the unsigned transaction and the `witness_utxo` of each input
before it does anything else with it, and stores only that.

**SET-49** [maker-observed] (R) Verification scheduling. The maker runs one verification job
per taker peer ID at a time, waits 5 seconds after each job of a peer before starting that
peer's next one, queues at most 4 jobs per peer and 512 in total, and runs at most 25 jobs
at once. A job has 45 seconds from the moment it is queued, queue time included. A taker
that retries SHOULD wait at least 5 seconds between attempts and MUST expect
`LockInputVerificationInconclusive` under load. After a successful check the inputs stay
reserved for this setup until it ends.

**SET-50** [maker-observed] (R) Lock fee floor. The maker estimates the signed weight of the
lock transaction assuming P2WPKH inputs with maximum-size signatures:

`W = 4 × (8 + cs(n_in) + cs(n_out)) + 2 + 272 × n_in + Σ 4 × (8 + cs(len) + len)`

with the sum over output scripts, and `vb = ceil(W / 4)`. Let `r` be the maker's own fee
rate estimate (the larger of its confirmation estimate and its minimum relay fee) rounded up
to whole sat per vB, and at least 1. Then:

1. `est = r × vb`.
2. If `est` exceeds `ceil(0.2 × btc)`, `est` becomes `ceil(0.2 × btc)`.
3. Otherwise, if `est` is below 1,000 it becomes 1,000; if above 100,000 it becomes 100,000.

The maker requires `lock fee ≥ floor(est / 2)`. Higher fees are accepted without limit. The
estimate needs `btc` above 546 sat; otherwise the maker ends the stream with no message.
Reference values: one input and one shared-script output is 122 vB; 25 inputs and one
shared-script output is 1,754 vB. On `TransactionFeeTooLow` the reported `estimate` is `est`
and the taker MAY retry with a fee of at least `ceil(estimate / 2)` if its own policy allows.

**SET-51** [safety] (O) Message2 discloses the taker's unspent outputs, their values, the
public keys behind them and the change script, before the maker has committed to anything.
The taker MUST NOT send Message2 until every check of SET-29 and SET-22 has passed, and
SHOULD send it only to a maker it selected through a quote it accepted.

## 9. Message3 (maker to taker)

**SET-52** [maker-observed] (R) Message3 is a map with these entries in this order. Optional
entries are present with value `null` when unused.

| Key | Type | Meaning |
|---|---|---|
| `tx_cancel_sig` | ECDSA signature | Maker's signature on the cancel transaction |
| `tx_full_refund_encsig` | Optional adaptor signature | Maker's signature on the full refund transaction, encrypted to `S_b_bitcoin` |
| `tx_partial_refund_encsig` | Optional adaptor signature | Maker's signature on the partial refund transaction, encrypted to `S_b_bitcoin` |
| `tx_reclaim_sig` | Optional ECDSA signature | Maker's signature on the reclaim transaction |

A 5.0.4 maker sends exactly one of two shapes, chosen only by the deposit it announced in
Message1:

- Deposit zero: `tx_cancel_sig` and `tx_full_refund_encsig`. The other two are `null`.
- Deposit nonzero: `tx_cancel_sig`, `tx_partial_refund_encsig` and `tx_reclaim_sig`.
  `tx_full_refund_encsig` is `null`.

**SET-53** [safety] (R) The taker MUST rebuild every transaction itself from its own state
(BTC gives the templates and signature hashes; all use SIGHASH_ALL over the shared script)
and verify:

1. `tx_cancel_sig` is a valid ECDSA signature by `A` on the cancel transaction built from
   the lock transaction, the cancel timelock and fee `base`.
2. If `tx_full_refund_encsig` is present: it is a valid adaptor signature by `A` under
   encryption key `S_b_bitcoin` (the taker's own) on the full refund transaction to the
   taker's `refund_address` with fee `base`. When this passes the taker has the full refund
   variant and ignores the other two fields.
3. Otherwise both `tx_partial_refund_encsig` and `tx_reclaim_sig` MUST be present.
   `tx_partial_refund_encsig` is a valid adaptor signature by `A` under `S_b_bitcoin` on the
   partial refund transaction (refund output to `refund_address`, deposit output of
   `amnesty_amount` to the shared script, fee `base`). `tx_reclaim_sig` is a valid ECDSA
   signature by `A` on the reclaim transaction (spends the deposit output to
   `refund_address` after the remaining-refund timelock, fee `base`).
4. Any other combination is a failure.

A failure is local: the taker drops the stream and sends nothing.

**SET-54** [safety] (O) Stricter variant rule. When the announced deposit is zero the taker
MUST require `tx_full_refund_encsig`. When the deposit is nonzero the taker MAY accept
either shape; a full refund signature is strictly better for the taker.

**SET-55** [safety] (O) Low-S rule. The reference verifier accepts an ECDSA signature whose
`s` is in the upper half of the curve order, but such a signature makes the transaction
non-standard and it will not relay. For every plain ECDSA signature received in Message3 the
taker MUST either reject a high `s` or replace `s` by `n − s` before storing it. Both forms
verify; only the low form relays. The same rule applies to the signature the taker obtains
by decrypting an adaptor signature (BTC).

## 10. Message4 (taker to maker)

**SET-56** [taker] (R) Message4 is a map with these entries in this order. Optional entries
are present with value `null` when unused.

| Key | Type | Meaning |
|---|---|---|
| `tx_punish_sig` | ECDSA signature | Taker's signature on the punish transaction (to `punish_address`, punish timelock, fee `base`) |
| `tx_cancel_sig` | ECDSA signature | Taker's signature on the cancel transaction |
| `tx_early_refund_sig` | ECDSA signature | Taker's signature on the early refund transaction (lock output to `refund_address`, fee `base`), which lets the maker return the BTC without waiting |
| `tx_reclaim_sig` | Optional ECDSA signature | Taker's signature on the reclaim transaction |
| `tx_withhold_sig` | Optional ECDSA signature | Taker's signature on the withhold transaction (deposit output to a new shared-script output, fee `base`) |
| `tx_mercy_sig` | Optional ECDSA signature | Taker's signature on the mercy transaction (withheld output to `refund_address`, fee `base`) |

Rule for the optional three: all `null` when `amnesty_amount` is zero; all present when it
is nonzero. This follows the deposit, not the shape of Message3: a taker that received a
full refund signature for a nonzero deposit still sends all three.

**SET-57** [taker] (R) All six signatures are by `b` over the SIGHASH_ALL signature hash of
the respective transaction (BTC), encoded per SET-13, with `s` in the lower half of the
curve order. Deterministic nonces (RFC 6979 or equivalent) are RECOMMENDED.

**SET-58** [maker-observed] (R) The maker rebuilds each transaction and verifies, in order,
the cancel, punish and early refund signatures. With a nonzero deposit it then requires and
verifies the reclaim, withhold and mercy signatures. With a zero deposit it ignores those
three. Any failure ends the stream with no `Err` message. The maker never sends its own
signatures for the punish, early refund, withhold or mercy transactions: those are published
by the maker alone.

## 11. Refund variants

**SET-59** [maker-observed] (R) Variant selection is implicit. The only selector is
`amnesty_amount` in Message1, which the maker derives from its refund policy:
`floor(btc × anti_spam_deposit_ratio)`, or zero for a full refund policy. There is no flag,
no capability list and no per-variant negotiation.

| | Deposit is zero ("full refund") | Deposit is nonzero ("partial refund") |
|---|---|---|
| Maker gives taker (Message3) | cancel signature, full refund adaptor signature | cancel signature, partial refund adaptor signature, reclaim signature |
| Taker gives maker (Message4) | punish, cancel, early refund | punish, cancel, early refund, reclaim, withhold, mercy |
| Presigned templates in the fee schedule | cancel, redeem, full refund, early refund, punish | those five plus partial refund, reclaim, withhold, mercy |
| Longest refund path `L` | 2 | 4 |

**SET-60** [safety] (O) What each side can do after setup, with a nonzero deposit (details in
BTC and FSM): the taker can cancel and take the partial refund alone, and can reclaim the
deposit after the remaining-refund timelock unless the maker publishes the withhold
transaction first. The maker can publish withhold alone. After a withhold only the maker can
publish mercy, which pays the deposit to the taker's refund address. The deposit is
therefore at the maker's discretion in every refund, whatever caused the refund. The taker
MUST show the deposit to the user before commitment and MUST enforce SET-31 and SET-32.

**SET-61** [maker-observed] (R) Whether a maker intends to withhold deposits is maker-local
policy. It is not transmitted during setup.

**SET-62** [maker-observed] (R) The early refund is always part of setup. It has no selector:
the taker always signs it and the maker alone decides whether to use it.

## 12. Decision and persistence confirmation

**SET-63** [taker] (R) Decision. After Message4 the stream stays open. The taker sends exactly
one decision: the text `Commit` or the text `Abort` in an `Ok` envelope.
`{"Ok": "Commit"}` is `a1624f6b66436f6d6d6974`; `{"Ok": "Abort"}` is `a1624f6b6541626f7274`.

**SET-64** [taker] (R) Before deciding, the taker completes everything that could still fail
locally: it signs the lock transaction, records the Monero restore height (XMR, FSM),
prepares any optional on-chain backup (FSM) and obtains the user's approval of the final
terms (BTC amount, lock fee, XMR amount, deposit, refund variant). If any of this fails or
the user declines, the taker sends `Abort`.

**SET-65** [maker-observed] (R) The maker waits 180 seconds for the decision, counted from the
end of the negotiation. On `Abort`, on timeout, on end of stream and on an `Err` envelope it
releases the reserved inputs and forgets the setup. Nothing was persisted.

**SET-66** [taker] (R) The taker MUST send its decision within 180 seconds of sending
Message4, with margin. The reference taker budgets 60 seconds for preparation and 90 seconds
for approval, leaving 30. If the taker cannot decide in time it SHOULD send `Abort` so the
maker frees the inputs at once. After `Abort` the taker closes the stream.

**SET-67** [maker-observed] (R) On `Commit` the maker stores the swap durably and starts
tracking it, bounded to 20 seconds. Only then does it send the persistence confirmation and
close the stream. If storing fails or takes too long the maker stores nothing and ends the
stream without a confirmation.

**SET-68** [maker-observed] (R) Persistence confirmation. An `Ok` envelope around an empty
record: `{"Ok": null}`, bytes `a1624f6bf6`.

**SET-69** [taker] (R) After sending `Commit` the taker waits up to 60 seconds for the
confirmation. If it does not arrive, if the stream ends or if an `Err` arrives, the taker
MUST treat the swap as not started and MUST NOT publish the lock transaction, even though
the maker may in fact have stored the swap.

**SET-70** [taker] (R) Once the confirmation is read the setup is complete and the taker
closes the stream. A failure to close cleanly at this point does not undo the commitment.

**SET-71** [maker-observed] (R) The maker refuses to persist a swap whose `swap_id` it
already knows. The taker sees this as a missing confirmation. A taker MUST NOT reuse a swap
ID after a `Commit` that the maker may have processed.

## 13. Publishing the lock transaction

**SET-72** [safety] (R) The taker MAY broadcast the lock transaction only when all of the
following hold.

1. Every check of SET-22, SET-29 and SET-53 passed in this attempt.
2. Message4 was sent, `Commit` was sent and the persistence confirmation of SET-68 was read
   on the same stream.
3. The record of SET-73 is durably stored.
4. The current time is not after the publish deadline of SET-74.
5. A durable marker "broadcast attempted" was stored before the first broadcast call
   (SET-75).

**SET-73** [safety] (R) What must be durable before the first broadcast. At minimum:

- the swap ID, the maker's peer ID and addresses, and the taker's Monero receive address;
- `b` and `s_b`, or the material to rederive them (SET-77);
- `A`, `S_a_monero`, `S_a_bitcoin` and the joint private view key `v_a + v_b`;
- `btc`, the offered XMR amount, `amnesty_amount`;
- the cancel, punish and remaining-refund timelocks used;
- `refund_address`, `redeem_address`, `punish_address`;
- the lock transaction, both the unsigned form with its spent outputs and the signed form;
- `base` and `redeem_fee` (or `fee_rate`, `redeem_multiplier` and `V`), and the fact that the
  5.x transaction format applies;
- the maker's cancel signature and the refund signatures received (full refund adaptor
  signature, or partial refund adaptor signature plus reclaim signature);
- the Monero restore height recorded before the lock;
- the publish deadline.

With this record the taker can always cancel and refund without the maker. The reference
taker stores the negotiated state once before it asks for approval and again, with the
signed transaction, after the confirmation.

**SET-74** [safety] (R) Publish deadline. The maker abandons a persisted swap if it does not
see the lock transaction in the mempool within its lock-mempool timeout (SET-88), counted
from persistence. The taker MUST set a deadline of half that timeout after it reads the
confirmation and MUST NOT make a first broadcast after the deadline. If the deadline passes
before any broadcast attempt the swap is safely aborted: nothing left the taker.

**SET-75** [safety] (R) Once the "broadcast attempted" marker is stored the transaction may
be public, and the taker MUST NOT treat the swap as abortable any more, whatever the result
of the broadcast call. It continues in FSM.

**SET-76** [safety] (R) If the taker restarts after the negotiation but before it holds the
persistence confirmation, the stream is gone and the maker has released or will abandon the
swap. The taker MUST abort the swap and MUST NOT publish.

## 14. Secrets and randomness

**SET-77** [taker] (R) Per-swap secrets.

| Secret | Requirement |
|---|---|
| `swap_id` | 16 random bytes (a version 4 UUID in the reference). Unique per swap. It may be reused only to retry the same swap with the same maker before any `Commit` |
| `b` | secp256k1 scalar, nonzero. Unique per swap ID. The reference derives it deterministically from a wallet seed and the swap ID so that it can be recovered; the derivation is specified in XMR |
| `s_b` | ed25519 scalar, nonzero, strictly below 2^252 (the cross-curve proof covers 252 bits). Unique per swap ID. Derived like `b` (XMR). Publishing a refund reveals it to the maker |
| `v_b` | ed25519 scalar, uniformly random, canonical. Fresh for every attempt. It need not be recoverable alone: the taker stores the joint view key |
| DLEQ proof randomness | Fresh from a cryptographic random source for every proof: 252 pairs of blinding scalars and the prover's announcement randomness (XMR). Never derived from the seed |
| ECDSA nonces | Per signature. RFC 6979 or an equivalent deterministic scheme is RECOMMENDED |

**SET-78** [safety] (R) A retry reuses `swap_id`, `b` and `s_b` but MUST generate a new `v_b`
and a new DLEQ proof, MUST rebuild the lock transaction against the new `A`, and MUST
recompute the ownership challenge and proofs. Nothing received in a failed attempt may be
carried into the next one.

**SET-79** [safety] (R) The taker MUST NOT use a swap ID, `b` or `s_b` with a second maker or
for a second swap.

## 15. Timeouts

**SET-80** [maker-observed] (R) Timers that bound the handshake.

| Timer | Value | Owner | Starts | Effect on expiry |
|---|---|---|---|---|
| Negotiation | 120 s | both | Stream opened | Stream dropped. Covers steps 1 to 7 |
| Wallet snapshot | 60 s | maker | Spot price request read | Stream dropped, no message |
| Lock input verification | 45 s | maker | Job queued | `LockInputVerificationInconclusive` |
| Peer cooldown | 5 s | maker | End of a peer's verification job | Delays that peer's next job |
| Decision | 180 s | both | Negotiation finished | Maker forgets the setup; taker sends `Abort` |
| Persist | 20 s | maker | `Commit` read | Nothing stored, stream dropped |
| Confirmation wait | 60 s | taker | `Commit` sent | Taker aborts, never publishes |
| Publish deadline | half the lock-mempool timeout | taker | Confirmation read | Taker aborts if not yet broadcast |
| Lock-mempool timeout | SET-88 | maker | Swap persisted | Maker abandons the swap |
| Conflict lookback | 12 h | maker | Last update of a pending swap | Inputs of that swap count as in use |

**SET-81** [taker] (O) Retry policy. The reference taker retries a failed setup with
exponential backoff (interval capped at 5 seconds) for at most 120 seconds, and only for
transient failures: transport errors, timeouts, decode failures and
`LockInputVerificationInconclusive`. Explicit rejections are final. A taker SHOULD follow
this, subject to SET-49 and SET-78.

## 16. Errors

**SET-82** [maker-observed] (R) Setup error variants, exactly as serialized inside an `Err`
envelope.

| Variant | Payload | Sent by | Meaning | Retry |
|---|---|---|---|---|
| `InvalidFeeProposal` | Text, free form | either | Proposed fee rate outside the sender's limits. The text names the rate and the sender's bounds | no |
| `TxLockTooManyInputs` | `actual` (unsigned), `maximum` (unsigned) | maker | More than 25 lock inputs | no, rebuild with fewer |
| `LockInputVerificationFailed` | none | maker | Malformed PSBT, wrong lock output, bad proof, wrong prevout value | no |
| `LockInputVerificationInconclusive` | none | maker | Check could not complete, prevout not visible yet, or inputs in use | yes |
| `InvalidDleqProof` | none | either | Cross-curve proof did not verify | no |
| `AntiSpamDepositTooSmall` | `deposit`, `minimum` (Bitcoin amounts) | either | Deposit below the minimum of SET-38 rule 7 | no |
| `AntiSpamDepositRatioTooHigh` | `ratio`, `max` (decimal numbers) | either | Deposit ratio above 0.2 | no |
| `SwapFeesExceedBudget` | `fees`, `budget` (Bitcoin amounts) | either | Spending path fees above the sender's budget | no |
| `TransactionFeeTooLow` | `fee`, `estimate` (Bitcoin amounts) | maker | Lock fee below half the maker's estimate | no, rebuild with a higher fee |

Examples: `{"Err": "LockInputVerificationInconclusive"}` is
`a16345727278214c6f636b496e707574566572696669636174696f6e496e636f6e636c7573697665`;
`{"Err": {"TxLockTooManyInputs": {"actual": 26, "maximum": 25}}}` is
`a163457272a17354784c6f636b546f6f4d616e79496e70757473a26661637475616c181a676d6178696d756d1819`;
`{"Err": {"TransactionFeeTooLow": {"fee": 609, "estimate": 1220}}}` is
`a163457272a1745472616e73616374696f6e466565546f6f4c6f77a26366656519026168657374696d6174651904c4`.

**SET-83** [taker] (R) Decimal numbers in `AntiSpamDepositRatioTooHigh` are CBOR floating
point values: the shortest of the half, single and double precision forms that represents
the value exactly, else double precision. A taker MUST accept any CBOR float width here and
SHOULD also accept an integer or a text number. See section 18, item U1.

**SET-84** [maker-observed] (R) Where each failure can surface.

| Awaited by taker | What may arrive instead |
|---|---|
| Spot price response | `Ok` with `Error` (SET-19); or end of stream |
| Message1 | `Err`: `InvalidDleqProof`, `AntiSpamDepositTooSmall`, `SwapFeesExceedBudget`, `AntiSpamDepositRatioTooHigh`, `InvalidFeeProposal`; or end of stream |
| Message3 | `Err`: `TxLockTooManyInputs`, `LockInputVerificationFailed`, `LockInputVerificationInconclusive`, `TransactionFeeTooLow`; or end of stream |
| Persistence confirmation | End of stream. An `Err` envelope is decodable here but a 5.0.4 maker does not send one |

**SET-85** [taker] (O) Errors the taker may send. After a failed Message1 check the taker MAY
send the matching `Err` (SET-29) and then drops the stream. Sending is a courtesy; the maker
only logs it. `InvalidFeeProposal` and `SwapFeesExceedBudget` disclose the taker's own fee
limits and budget, so a taker MAY prefer to drop the stream silently. The taker MUST NOT
send an `Err` for a purely local failure (wallet error, user abort before Message4).

**SET-86** [safety] (R) What a failed setup leaves behind. Nothing reaches either chain
before SET-72 is satisfied, so every failure before that point costs no funds. What the
maker has learned depends on how far the attempt went:

| Reached | Maker has learned |
|---|---|
| Spot price request | The amount and networks; the taker's peer ID and transport address |
| Message0 | `swap_id`, `B`, both images of `S_b`, `v_b`, the refund address |
| Message2 | The lock inputs (outpoints, values, scripts), their public keys and ownership signatures, all other lock outputs including change, the lock fee |
| Message4 | Taker signatures on cancel, punish, early refund and the deposit paths. They are useless unless that exact lock transaction is later mined |
| `Commit` | That the taker intended to lock. The maker may hold a persisted swap for up to its lock-mempool timeout |

**SET-87** [safety] (R) After any failed or aborted attempt the taker MUST discard the signed
lock transaction of that attempt and MUST NOT broadcast it later. The maker holds valid
punish and cancel signatures for it.

## 17. Network profiles

**SET-88** [taker] (R) Constants that both sides take from the network profile. They are not
transmitted.

| Profile | Bitcoin / Monero network names | Cancel timelock (blocks) | Punish timelock (blocks) | Remaining-refund timelock (blocks) | Maker lock-mempool timeout | Taker publish deadline |
|---|---|---|---|---|---|---|
| Mainnet | `Mainnet` / `Mainnet` | 30 | 144 | 2 | 600 s | 300 s |
| Testnet | `Testnet` / `Stagenet` | 42 | 72 | 2 | 600 s | 300 s |
| Regtest | `Regtest` / `Mainnet` | 106 | 50 | 5 | 30 s | 15 s |

The timelock semantics are in BTC. Other shared constants used in this section: at most 25
lock inputs, at most 5 lock outputs, deposit ratio at most 0.2, fee rate floor 1,000 sat per
1,000 vB, multiplier range 200 to 400, path fee cap 100,000 sat, relative path fee cap one
third of `btc`.

## 18. Unknowns and vectors to capture

Each item states a question the source does not settle by reading alone, and the vector a
live regtest run against a 5.0.4 maker should capture.

- **U1. Decimal encoding.** Are `ratio` and `max` in `AntiSpamDepositRatioTooHigh` CBOR
  floats, as the declared build features imply, or text or another form if a dependency
  elsewhere in the build enables a different decimal representation? Capture: the raw frame
  of that error (provoke it by sending a taker-side `Err`, or from a maker configured at the
  limit).
- **U2. PSBT field set.** The input and output field lists of SET-42 and SET-43 were read
  from the Bitcoin library one patch release newer than the one pinned by the maker. Do the
  names, count (21 and 8) and order match? Capture: a complete Message2 payload from a
  reference taker with two inputs and a change output, and confirm that a maker accepts a
  Message2 built from SET-40 to SET-43.
- **U3. Hand-assembled vectors.** Confirm byte for byte the examples in SET-17, SET-18,
  SET-19, SET-63, SET-68 and SET-82. Capture: the corresponding frames, with their varint
  prefixes.
- **U4. Decoder tolerance.** Does the maker in fact accept reordered keys, omitted optional
  keys in Message4 (instead of `null`), and trailing bytes? The taker does not rely on it;
  the answer matters only for the comparison step. Capture: accept or reject for each.
- **U5. Fee schedule agreement.** Confirm `V`, `base` and `redeem_fee` for refund scripts of
  22, 23, 25 and 34 bytes, with and without a deposit, and with a maker redeem address that
  differs in size from its punish address. Capture: `fee_rate`, `redeem_multiplier`, the
  three addresses, and the fee of each presigned transaction as later seen on chain or in
  the maker's log. A Message3 that verifies proves agreement for that case.
- **U6. Lock fee floor.** Confirm the 272 wu per input constant and the boundary: for one
  input and one output at a known maker rate, the smallest accepted lock fee. Capture: the
  `TransactionFeeTooLow` frame one satoshi below, and success at the boundary.
- **U7. Unconfirmed inputs.** Does a lock input that is itself unconfirmed pass the maker's
  check on every Electrum backend, and how long after broadcast? Capture: outcome and timing
  for an input with zero confirmations.
- **U8. Ownership proof.** Capture one complete proof with its inputs: swap ID, `A`, `B`,
  unsigned lock transaction, challenge, key, DER signature. Confirm the transaction ID byte
  order in the context and that a high-`s` signature is rejected.
- **U9. DLEQ proof.** Capture one maker proof (Message1) and one accepted taker proof
  (Message0) in full, to fix the layout of SET-15 and to serve as verification vectors for
  XMR. Confirm total Message0 and Message1 sizes.
- **U10. Stream closure.** After the confirmation, does the maker half-close or reset, and
  does the taker's close race with it on the transports NET supports? Capture: the stream
  events after step 9, and after `Abort`.
- **U11. Refund variant mismatch.** How does a 5.0.4 maker behave if the taker sends the
  three optional Message4 signatures with a zero deposit, or omits them with a nonzero one?
  Expected from reading: ignored, and rejected. Capture: outcome.
- **U12. Fee estimate spread.** How far apart are the fee estimates of real makers and of
  the Smirk taker's sources, relative to the acceptance window of SET-34 (0.5 to 3 times)?
  Capture: `fee_rate` from several makers against the taker's `own` at the same moment.
- **U13. Address strings.** Confirm that maker addresses are lowercase bech32 or bech32m, or
  base58, and that a maker accepts each address type as `refund_address` (P2WPKH, P2TR,
  P2WSH, P2SH, P2PKH). Capture: one accepted Message0 per type.
- **U14. Network names.** What does a maker on Bitcoin testnet4 or signet send and expect in
  `blockchain_network`? Not needed for mainnet.
- **U15. Timing.** Typical and worst observed delay between `Commit` and the confirmation,
  and between the spot price request and its response when the maker's wallet snapshot is
  not cached. Capture: timestamps for ten setups.
- **U16. Deposit rounding.** The maker computes the deposit from its configured decimal
  ratio. The taker recomputes it from the ratio in the quote, which travels in another
  encoding (NET). Do the two agree for every ratio a maker can configure, including ratios
  with many decimal places? Capture: quote ratio as received, `btc`, and `amnesty_amount`
  for ratios 0.0001, 0.001, 0.015, 0.07 and 0.2 at amounts where `btc × ratio` is an exact
  integer and where it is not.
- **U17. High-S signatures.** Does a 5.0.4 maker ever emit, or accept in Message4, an ECDSA
  signature with `s` in the upper half of the curve order? Expected from reading: it emits
  only low `s` and accepts both. Capture: `s` of every signature in ten Message3 frames, and
  the maker's reaction to one high-`s` Message4 signature on regtest.
