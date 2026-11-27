# Implementation questions for the specification side

> Status: answered by the specification side, vectors pending · Updated 2026-11-16 · Applies to: Smirk eigenswap taker

Questions raised while implementing `crates/eigenswap-core` from the five
specification sections alone. The implementation side has not read eigenwallet
source, so none of these can be answered here: each needs the specification
side or a captured vector. Every entry is marked in code with
`SPEC-GAP(<clause>)` at the place the assumption is made.

Each entry gives the clause, the question, what the code assumes meanwhile,
and what changes if the assumption is wrong.

## Open questions

### Q1. XMR-39: strictness on the ed25519 bit commitments

- **Question.** XMR-39 says the commitments `C_Q[i]` "only have to
  decompress" upstream and that the taker MAY also reject non-canonical or
  torsioned ones. Does any 5.0.4 maker ever emit such a commitment (XMR
  section 11, item 4)?
- **Assumed.** The stricter option: a commitment that is not canonically
  encoded or not torsion-free is refused. One constant,
  `crypto::dleq::STRICT_ED25519_COMMITMENTS`, switches it off.
- **If wrong.** An honest maker would be refused at Message1 with a decode
  error. Set the constant to `false`; nothing else changes. Because the check
  runs in the decoder, such a proof fails at SET-29 check 1, not check 9.

### Q2. XMR-37: resampling an identity announcement

- **Question.** XMR-37 step 2 says a simulated secp256k1 announcement that
  comes out as the identity MUST be resampled. `sigma_fun` 0.7.0, which the
  specification pins, does not resample: it stops with "computationally
  unreachable". Is the clause describing upstream behavior or a wish?
- **Assumed.** The pinned crate is used unchanged, so the prover would panic
  in that case. The probability is about `2^-256` per simulated branch.
- **If wrong.** If a resample is truly required, the prover needs a wrapper
  that cannot be built on the crate's public interface without reimplementing
  the OR composition, which the brief forbids. The verifier is unaffected.

### Q3. XMR-53 against BTC-77: number of witness items in redeem

- **Question.** XMR-53 says the redeem witness MUST have exactly three items.
  BTC-77 and BTC-78 say to tolerate anything a server can alter, and the
  identifier does not commit to the witness. Which governs?
- **Assumed.** BTC-77: up to the first two items are examined whatever the
  item count, and the one that verifies for `B` on the redeem digest is used.
  A wrong signature is made harmless by XMR-52 and XMR-54.
- **If wrong.** If exactly three is required, a redeem served with a stripped
  script item would fail extraction and the taker would wait for another
  source. Add a length check in `bitcoin::extract::extract_maker_share`.

### Q4. SET-10: what the taker accepts beyond key order and unknown keys

- **Question.** SET-10 lists the maker's decoder tolerance (indefinite-length
  containers, wider integers, trailing bytes) and tells the taker to accept
  any key order and ignore unknown keys. What should the taker do with
  indefinite-length items, CBOR tags and trailing bytes sent by a maker?
- **Assumed.** Wider-than-minimal integers are accepted. Indefinite-length
  items, tags and bytes after the item are refused with an explicit error. A
  missing optional key is treated as absent.
- **If wrong.** If a real maker emits any of these, every setup with it
  fails at decode. The three refusals are in `wire::cbor` (`IndefiniteLength`,
  `Tag`, `Decoder::finish`).

### Q5. SET-29: where an unusable maker address fails

- **Question.** SET-29 check 1 covers decoding under SET-13 to SET-15, where
  an address is only "text". The table does not place the failure of a redeem
  or punish address that does not parse, is on another network, or is of an
  unsupported type (BTC-92).
- **Assumed.** A local failure after check 6 and before check 7, the first
  check that needs the scripts. No `Err` is sent.
- **If wrong.** Only the position in the order changes, which matters for
  which courtesy error could be sent.

### Q6. SET-53: a present but invalid full refund signature

- **Question.** When `tx_full_refund_encsig` is present but does not verify,
  and a valid partial refund set is also present, is that a failure or does
  the taker fall back to the partial set?
- **Assumed.** A failure. Rule 2 says "is a valid adaptor signature" for a
  present value; rule 3 starts with "Otherwise", read as "when absent".
- **If wrong.** A maker that sends both, with a bad full refund signature,
  would be accepted on the partial path. Change one branch in
  `setup::check_message3`.

### Q7. SET-88: address prefixes per network profile

- **Question.** The profiles give network names and timelocks. Which address
  prefixes does the `Testnet` profile use (testnet3 or testnet4, SET section
  18 item U14), and does `Regtest` use `bcrt`?
- **Assumed.** `bc`, `tb` and `bcrt`, with base58 versions `00`/`05` on
  mainnet and `6f`/`c4` elsewhere.
- **If wrong.** Address decoding refuses valid addresses on the affected
  profile. The values are three rows in `params::SwapNetwork::profile`.

### Q8. SET-13: bounds on text fields

- **Question.** Frames are bounded (SET-5) but text fields are not. Is there
  an upstream limit on address strings or on the `InvalidFeeProposal` text?
- **Assumed.** Addresses at most 128 bytes, error text at most 4,096 bytes;
  longer values are a decode error.
- **If wrong.** A longer legitimate text is refused. Two constants at the top
  of `wire::setup`.

### Q9. NET-53: precision of the deposit ratio token

- **Question.** Is there a bound on the number of digits or on the exponent
  of `anti_spam_deposit_ratio`? SET section 18 item U16 asks about ratios
  with many decimal places.
- **Assumed.** At most 19 significant digits and a decimal exponent of
  magnitude at most 64. A shortest-form binary double has at most 17
  significant digits, so every value a 5.0.4 maker can print is accepted.
- **If wrong.** A quote with a longer token is rejected as invalid. Two
  constants at the top of `wire::quote`.

### Q10. FSM-58 against XMR-61: case of the Monero transaction hash

- **Question.** FSM-58 says 64 lowercase hexadecimal characters; XMR-61 says
  "exactly 32 bytes of hex". Is an uppercase hash to be refused?
- **Assumed.** Either case is accepted on receipt; lowercase is emitted.
- **If wrong.** One line in `wire::post_setup::decode_tx_hash`.

### Q11. FSM-65: a repeated transfer proof in `XmrCandidate`

- **Question.** Rule 1 lists the states in which a repeated proof is
  acknowledged at once; `XmrCandidate` is not among them, and rule 3 ("any
  other state") says store and do not acknowledge. But with FSM-66 the first
  proof is already durable in `XmrCandidate`.
- **Assumed.** A repeat in `XmrCandidate` is acknowledged and discarded.
- **If wrong.** The maker would keep resending until verification finishes,
  which is harmless. One arm in `machine::on_transfer_proof`.

### Q12. FSM-44 and FSM-46 against FSM-51: "found" or "seen" against "final"

- **Question.** FSM-44 (a) moves to `Punished` when the punish transaction is
  "found" and FSM-46 moves to `WithholdSeen` when the withhold is "seen".
  FSM-51 says to move "when one is final", and FSM-110 says an unconfirmed
  sighting must never suppress the taker's own broadcast.
- **Assumed.** FSM-51 and FSM-110: only a confirmed punish or withhold ends
  the refund or reclaim attempts. With `F_B = 1`, `WithholdSeen` is entered at
  the first confirmation and left for `Withheld` on the next observation.
- **If wrong.** The taker would keep broadcasting a refund or reclaim that
  cannot confirm for a little longer. No funds are at risk either way.

### Q13. FSM-21: what moves `LockSigned` to `BtcLocked`

- **Question.** The table says "broadcast the lock transaction unless it is
  already seen" and names `BtcLocked` as the next state, without saying
  whether an accepted broadcast call is enough or the transaction must be
  seen.
- **Assumed.** Either: the lock is seen in an observation, or the driver
  reports an accepted broadcast call.
- **If wrong.** At worst the taker enters `BtcLocked` one poll earlier or
  later.

## Answers from the specification side

> Added 2026-11-16 from static reading of upstream 5.0.4. "Confirmed" means
> the assumption matches reference behavior. "Policy" means upstream does not
> settle it and the stated choice is ours. Items marked "vector" stay
> provisional until a capture confirms them.

| Q | Verdict | Answer |
| --- | --- | --- |
| Q1 | Keep, vector | An honest prover always emits canonically encoded, torsion-free commitments, because both generators have prime order. The strict check cannot refuse an honest 5.0.4 maker. Keep it on. |
| Q2 | Clause corrected | The reference uses the pinned library unchanged and does not resample. XMR-37 now says so. |
| Q3 | Keep, clause corrected | BTC-77 governs. The reference taker requires exactly three items and fails the whole candidate if either of the first two does not parse; that strictness is not needed for safety and lets one bad server answer stall a claim. A candidate with no usable signature is a faulty source, never a terminal state. XMR-53 now says so. |
| Q4 | Keep, vector | The maker's encoder emits definite-length items only, no tags, and exactly one item per frame. Refusing the three cases cannot refuse a 5.0.4 maker. |
| Q5 | Policy | Agreed: a local failure before the first check that needs the scripts, with no error frame sent. |
| Q6 | Confirmed | A present full refund signature that does not verify is a failure. There is no fallback to the partial set. |
| Q7 | Confirmed | `Testnet` is testnet3 (`tb`, base58 `6f`/`c4`). `Regtest` uses `bcrt`. Note that the regtest profile pairs Bitcoin regtest with Monero mainnet address prefixes. |
| Q8 | Policy | The reference has no bound other than the frame size. The chosen bounds stand. |
| Q9 | Policy, vector | No reference bound was found. The chosen limits stand unless a captured quote exceeds them. |
| Q10 | Keep | The field is free text on the wire and the maker emits lowercase. Accept either case, store and emit lowercase. FSM-58 describes what is sent; XMR-61 what is accepted. |
| Q11 | Policy | Agreed: acknowledge and discard. |
| Q12 | Policy | FSM-51 and FSM-110 govern. FSM-44 and FSM-46 describe when the reference reacts, which is earlier than is safe. |
| Q13 | Policy | Agreed: either event. The record that the broadcast was attempted must be durable before the broadcast call, as FSM already requires. |

The three inconsistencies listed below are corrected in the sections: BTC-8
and SET-14 now both point at XMR-48 for the transcript, and BTC-31 now states
that the full refund template always exists while a 5.0.4 maker signs it only
when the deposit is zero. The FSM-44 (b) and (c) simplification is accepted.

## Clauses that look wrong or inconsistent

These are not blocking. They are listed so the specification side can
correct or confirm them.

- **BTC-8 and SET-14 point at each other.** BTC-8 says the byte encoding and
  the proof transcript of the adaptor signature are "defined in SET". SET-14
  gives the byte layout and says the semantics "are in BTC". The transcript
  is actually in XMR-48. The implementation follows XMR-48 and SET-14.
- **BTC-31 against SET-35.** BTC-31 says the full refund does not exist when
  `D > 0`; SET-35 lists it as always present in the fee schedule and SET-54
  lets the taker accept a full refund signature with a deposit. The size
  result is the same either way. The implementation always builds the full
  refund template and builds the four deposit templates only when `D > 0`.
- **FSM-44 (b) and (c)** distinguish a partial refund with `conf >= T_R` from
  one with fewer confirmations, both from `Canceled`. The implementation goes
  to `PartiallyRefunded` in both cases and lets the next observation decide;
  the outcome is the same.

## Statements confirmed against the pinned crates

Recorded because they close part of an "unknown" without a live maker. Each
is a test in the crate.

- XMR-14: the known-answer vector reproduces.
- XMR-29: the x-coordinate of `H_P` is SHA-256 of the uncompressed base
  point, `y` is even, and `H_Q` decompresses and is torsion-free.
- XMR-33: `sigma_fun` 0.7.0 derives exactly the 150-character name, and its
  SHA-256 is the stated tag.
- XMR-34 to XMR-38: a verifier written from the prose with raw curve
  operations accepts a `sigma_fun` proof and rejects a tampered one, so the
  transcript order, the generator powers and the big-endian and little-endian
  challenge mapping are what the pinned crate does.
- XMR-42, XMR-43: a proof made with the base points as second generators is
  rejected, and the reverse.
- XMR-48, XMR-49, SET-14: `ecdsa_fun` 0.10.0 uses the tag `SHA256("DLEQ")`,
  the stated transcript and the 162-byte layout.
- XMR-56: the deterministic nonce derivation for plain and adaptor
  signatures reproduces.
- SET-17, SET-18, SET-19, SET-63, SET-68, SET-82: the encoder reproduces
  every hex example byte for byte. SET-45: the tag hash reproduces.
- BTC-67, BTC-69, BTC-70, BTC-75, BTC-93, SET-35, SET-39, SET-50: every
  stated check value reproduces. Transaction identifiers, BIP 143 digests,
  weights, address scripts, dust thresholds and the reduced PSBT size agree
  with the `bitcoin` crate, used as a test oracle only.

None of this replaces the live vectors: it shows the specification is
consistent with the public crates it names, not with a running maker.

## Round two

> Added 2026-11-15 by the implementation side after running the crate
> against the captured vectors (VEC). Tests are in
> `crates/eigenswap-core/src/kat.rs` and `src/monero.rs`; the data subset is
> in `crates/eigenswap-core/tests/vectors/`.

Each entry is a place where the captured bytes disagree with a clause. In no
case does the code follow the bytes against the specification: each entry
says what the code does meanwhile.

### R1. XMR-56: nonce of plain ECDSA signatures

- **Specification.** A plain ECDSA nonce is `SHA256(N || N || x || sighash)
  mod n` with `N = SHA256("secp256kfun/ecdsa_fun/nonce")`.
- **Bytes.** All 50 captured plain signatures (seven scenarios, both
  parties) differ from that. They are deterministic (a repeated key and
  digest gives the same signature) and every one equals the output of the
  pinned crate's signer built with its `Default` implementation, which does
  not apply the tag: the nonce is `SHA256(x || sighash) mod n`. They are not
  RFC 6979 signatures either. The adaptor signature part of XMR-56 is exact:
  all 10 captured adaptor signatures and the redeem adaptor signature on the
  wire reproduce bit for bit.
- **Meanwhile.** The taker keeps the tagged derivation the clause describes.
  BTC-6 allows any secure nonce for plain signatures and the maker cannot
  tell. Consequence: our Message4 and our completed cancel, refund and
  reclaim transactions carry other signature bytes than the reference taker
  would produce for the same swap, with the same identifiers. Nothing depends
  on reproducing them. If the specification side wants byte-identical plain
  signatures, XMR-56 needs correcting first; the change is one line in
  `crypto::ecdsa::signer`.

### R2. VEC-9 against the codec vectors: decimals in `AntiSpamDepositRatioTooHigh`

- **Specification.** VEC-9 says `ratio` and `max` are CBOR text strings
  (`"0.3333333333"`, `"0.20"`) and that this settles SET-83.
- **Bytes.** The two captured frames of that error carry CBOR floats:
  `ratio` 0.25 as half precision (`f9 3400`), `ratio` 0.3333333333 as double
  precision, `max` 0.2 as double precision (`fb 3fc999999999999a`). That is
  what SET-83 said before VEC-9.
- **Meanwhile.** The decoder accepts floats of any width, integers and text,
  as SET-83 asks. The encoder emits the shortest exact float, which
  reproduces both captured frames byte for byte. The taker sends this error
  only as a courtesy (SET-85).

### R3. VEC-2 against the codec vectors: exponent in the quote ratio

- **Specification.** VEC-2 says a maker never prints an exponent and gives
  `0.000001` as an example.
- **Bytes.** The captured quote body for a ratio of 0.000001 prints
  `"anti_spam_deposit_ratio":1e-6`. The other captured ratios (0.0, 0.05,
  0.2, 0.0001, 0.001, 0.015, 0.07, 0.123456789) are plain decimals.
- **Meanwhile.** No change: the parser has accepted both forms since round
  one (NET-53), and the exact-decimal deposit product is tested for each
  captured ratio.

### R4. BTC-49 and SET-88 regtest row against the capture

- **Specification.** Regtest: cancel 106, punish 50, reclaim 5. VEC says
  the capture used cancel 16, punish 10, reclaim 3.
- **Bytes.** The timelocks differ per scenario: `happy_path` and
  `early_refund` use 180 / 50 / 5; `refund_full` 16 / 50 / 5; `punish`
  16 / 10 / 5; `partial_refund_reclaim` and `partial_refund_mercy`
  16 / 50 / 3; `partial_refund_withhold` 16 / 50 / 100. No scenario uses a
  cancel timelock of 106, and the two scenarios that look unmodified use 180.
- **Meanwhile.** `params::SwapNetwork::Regtest` is unchanged (106 / 50 / 5).
  The vector tests build a profile from each scenario's own values. Mainnet
  and testnet are untouched. Which regtest values a stock 5.0.4 build
  compiles in needs an answer before a regtest differential lane can work.

### R5. BTC-31: partial refund template with a zero deposit

- **Specification.** With `D = 0` the partial refund does not exist.
- **Bytes.** In every zero-deposit scenario the reference built a partial
  refund template anyway, with a second output of value 0 to the shared
  script. It is never signed or sent.
- **Meanwhile.** No change: the template is not built when `D = 0`. The
  vector test skips exactly this case and compares every other template.

### R6. FSM-86: Hermes funding amount

- **Specification.** Default funding is 100,000,000 piconero, operator
  configurable.
- **Bytes.** All six captured lock transactions fund the Hermes address with
  20,000,000,000 piconero.
- **Meanwhile.** No change needed: the taker only compares the amount with
  the 50,000,000 threshold of FSM-88.

### R7. XMR-69 against XMR-63 and XMR-114: which refusals end the happy path

Not a byte mismatch: an assumption made while writing the lock verification,
marked `SPEC-GAP(XMR-69)` in `machine.rs`.

- **Question.** XMR-69 says an invalid candidate ends the happy path and a
  transaction that "cannot be fetched yet" is retried. It does not say what
  happens when a source returns data that is flagged untrusted (XMR-114),
  does not decode, or hashes to another identifier (XMR-63).
- **Assumed.** Those three are faults of the source, not verdicts on the
  candidate: the machine stays in `XmrCandidate` and asks for the
  verification again. Only verdicts on the transaction itself (not version
  2, unlock time, no output to the lock address, wrong amount, duplicate
  output key, unsupported RingCT type) move to `WaitCancel`.
- **If wrong.** If these should end the happy path, one lying daemon could
  end any swap; if the others should be retried, an invalid lock would be
  retried until the cancel timelock. One match arm in `machine::dispatch`.

### What the capture confirmed without change

Byte-exact against the capture, in all seven scenarios unless noted:

- every setup frame decodes and re-encodes identically (spot price request
  and response, Message2, Message3, Message4, decision, confirmation; and
  Message0 and Message1 in `happy_path`), including the 21-entry PSBT input
  map and the 8-entry output map of SET-42 and SET-43;
- both cross-curve proofs from the wire verify;
- every template: serialized bytes, identifier and BIP 143 digest;
- the fee schedule (`max_vsize`, `base`, `redeem_fee`) and the local limits;
- adaptor signatures and the secrets recovered from the mined redeem and
  from the four mined refunds;
- every mined swap transaction, rebuilt from the captured plain signatures
  and our own witness assembly;
- the key derivation vector, the ownership challenge and the ownership
  proofs;
- the lock address and the Hermes address;
- the transfer proof, encrypted signature and cooperative redeem messages,
  and the codec vectors for errors and decisions;
- six Monero lock transactions (`early_refund` has none) verify under
  XMR-63 to XMR-68 with the vendored scanner.

## Answers to round two

> Added 2026-11-16 by the specification side after checking each item against
> the captured bytes and upstream.

| Item | Verdict | Answer |
| --- | --- | --- |
| R1 | Clause corrected | Correct. Plain signatures use the pinned library's default deterministic signer with no tag. XMR-56 now says so. Matching those bytes is optional; keep the current signer. |
| R2 | VEC-9 was wrong, corrected | The error carries CBOR floats, as SET said. The earlier VEC-9 text was not checked against the bytes. |
| R3 | VEC-2 was wrong, corrected | A maker prints `1e-6` for one millionth and `0.0` for zero. Accept both forms. |
| R4 | VEC note corrected | The test harness overrides timelocks per scenario; the table is now in section 06. A stock regtest build compiles in 106, 50 and 5. A differential lane must pass its own values to both peers. |
| R5 | Confirmed, no change | With a zero deposit the reference builds an unused partial refund template that is never signed or sent. Not building it is correct. |
| R6 | Confirmed, no change | The harness sets Hermes funding to 0.02 XMR. The default of 0.0001 XMR in FSM-86 stands. |
| R7 | Policy, agreed | An untrusted, undecodable or mismatched answer is a source fault: stay, ask another source. Only a verdict on the transaction itself moves the swap toward cancel. |

The two smaller points are also right: six lock transactions were captured,
and the date stamp follows the upstream release date used across this
directory.

## Round three

> Added 2026-11-16 by the implementation side while writing the networking
> layer (`crates/eigenswap-net`). Each item is marked
> `SPEC-GAP(<clause>)` in that crate.

None of these changes bytes a maker can tell apart from the reference
taker's, except T2.

### T1. NET-15: a cap of five and a reset of the sixth inbound stream

- **Specification.** At most five streams per connection, both directions
  together. A sixth inbound stream SHOULD be reset instead of dropping the
  connection.
- **Problem.** Yamux can reset only a stream it has accepted. With the
  multiplexer's limit at five, a sixth inbound stream ends the whole
  connection, which is what NET-14 says a maker does.
- **Assumed.** The stream budget is five and is enforced above the
  multiplexer: an outbound sixth is refused before the multiplexer is
  asked, an inbound sixth is accepted and reset at once. The multiplexer's
  own limit is six. Two or more streams above the cap at the same moment
  still end the connection.
- **If wrong.** One constant, `limits::MUXER_HARD_STREAM_LIMIT`.

### T2. NET-26: Identify is answered with `na`

- **Specification.** Identify is optional; no maker code path was found
  that depends on it. Item 13 of NET section 16 (a swap with Identify
  disabled) is still listed as unconfirmed.
- **Bytes.** In the capture the reference taker answers the maker's
  Identify stream and opens its own.
- **Assumed.** This taker serves Ping and the transfer proof only. Identify,
  Identify push and wormhole get `na`. It therefore never sends an agent
  string (NET-27) and does not learn the maker's version (NET-28).
- **Question.** Has item 13 been run? If a maker treats a peer without
  Identify differently, a responder is needed before the first real swap.

### T3. NET-16: what the ten seconds cover

- **Specification.** Ten seconds for the upgrade; "30 s or more" as a local
  dial timeout for onion targets.
- **Unclear.** Whether the time a provider needs to produce the byte stream
  (TCP connect, SOCKS exchange, Tor circuit) counts against the ten seconds
  on clearnet.
- **Assumed.** One deadline covers the provider's dial and the upgrade: ten
  seconds, thirty for an onion target, overridable per dial. A clearnet
  target reached through Tor may need the override.

### T4. SET-80: when the negotiation timer starts

- **Specification.** 120 s from "stream opened".
- **Assumed.** From the moment protocol negotiation finished on the taker's
  side. The ten seconds of NET-17 for that negotiation are separate.

### T5. SET-85, SET-66, SET-70: time spent on courtesy messages

- **Unclear.** No clause bounds how long a taker may spend sending the
  courtesy error, sending `Abort`, or closing the stream after the
  confirmation.
- **Assumed.** Two seconds each, best effort, then the stream is dropped.
  The outcome reported to the caller does not depend on whether they
  arrived.

### T6. NET-47: what "globally routable" excludes

- **Specification.** Not loopback, private, link-local, unique-local,
  unspecified, multicast or broadcast.
- **Assumed, stricter.** Also refused from an untrusted source: 0.0.0.0/8,
  100.64.0.0/10, 192.0.0.0/24, 198.18.0.0/15, 240.0.0.0/4 and the
  documentation ranges; an IPv6 address that embeds a refused IPv4 address
  (mapped, compatible, NAT64, 6to4); a DNS component that holds an IP
  literal (judged as that address); the names `localhost`, `*.localhost`,
  `*.local`, `*.internal` and single-label names. An onion name inside a
  DNS component is refused for every source, the user's included, because a
  resolver would be asked about it.

### T7. NET-6: onion address checksum

- **Assumed.** Length, alphabet and version byte are checked. The checksum
  is left to the Tor client, which refuses a bad address.

### T8. FSM-65: unacknowledged transfer proofs per connection

- **Unclear.** How many proofs a taker holds while the state machine has
  not yet taken them.
- **Assumed.** Four per connection. A fifth is neither taken nor
  acknowledged, so the maker retries it (FSM-62). The acknowledgment is
  sent only when the caller says the proof was taken and stored (FSM-66).

### T9. TRANSPORTS: a provider's claims cannot be checked

- **Observation.** `satisfies` and `disclosure` are statements by the
  provider. The SOCKS5 provider cannot tell a Tor SOCKS port from any other
  SOCKS5 proxy on the loopback interface.
- **Assumed.** The caller states that the port is Tor by choosing the
  constructor; the disclosure text repeats the assumption; `status` reports
  ready only after the port answered a SOCKS5 greeting. A proxy off the
  loopback interface is refused.

### Not implemented in this pass

WebSocket and relay addresses (refused with their own reason), rendezvous
discovery, wormholes, Hermes, reserve proof verification, redial and
backoff policy (NET-33, NET-34), quote polling (NET-57) and the idle
timeout (NET-32). The caller owns the retry policies of FSM-71, FSM-73 and
FSM-76.

### What the capture confirmed for the networking layer

- The multistream-select bytes for `/noise` and for every stream protocol a
  taker opens are the reference taker's, byte for byte.
- The Noise handshake frames have the reference's sizes: 32, 200 and 168
  bytes, then 50 bytes for the dialer's encrypted Yamux negotiation.
- The quote request is the four bytes `null`; the captured quote body,
  transfer proof, acknowledgment and cooperative redeem response decode; the
  reserve proof message equals the maker's peer ID (NET-54).
- Played the captured maker frames of the happy path, the setup driver
  accepts Message1 and Message3 and emits the reference's spot price
  request, Message2 and decision byte for byte. Message0 differs only in the
  proof's randomness and Message4 only in the plain signature nonces (R1).

## Answers to round three

> Added 2026-11-16 by the specification side. Items marked "live" are being
> checked against a reference maker on regtest and will be updated with the
> result.

| Item | Verdict | Answer |
| --- | --- | --- |
| T1 | Policy, agreed | Enforcing the budget of five above the multiplexer, with the multiplexer's own limit one higher, is the right way to meet NET-15. |
| T2 | Confirmed from source and live | The reference maker uses Identify results only for its own metrics. Nothing in quoting, setup, transfer proofs or cooperative redeem is gated on the taker serving Identify. Answering `na` is acceptable. Serving Identify would need an owner decision on the agent string, and is not required. |
| T3 | Policy, agreed, live | One deadline for dial plus upgrade is stricter than the reference and is fine on clearnet. Through Tor the override will be needed; choose the value from measurements, not from this clause. |
| T4 | Policy, agreed | Starting the 120 s after negotiation completes is within what a maker tolerates. |
| T5 | Policy, agreed | Two seconds, best effort, with the outcome independent of delivery. |
| T6 | Policy, agreed | The stricter list stands. |
| T7 | Agreed | Leave the checksum to the Tor client. |
| T8 | Policy, agreed | Four is ample; a maker sends one proof per swap and retries it. |
| T9 | Agreed | Recorded as an open question in the transport document: a provider's privacy claim rests on the caller's configuration. |

### Live result, 2026-11-16

The quote example was run eight times against a reference 5.0.4 maker on
regtest (six with a zero deposit ratio, two with 0.05). Every run returned a
quote whose decoded price, limits, refund policy, ratio and reserve proof
fields equal what the maker sent.

- T2: the maker opened an Identify stream, received `na`, reset that stream
  and did nothing else. Quotes were unaffected. Connections lasted at most a
  few seconds, so a later reaction is unobserved.
- The quote stream was opened while the maker's ping stream was alive in all
  eight runs, with no stall.
- Not exercised: the stream budget, the upgrade deadline, more than one
  request per connection, and anything after the quote.
- One cosmetic difference: the maker sends the zero ratio as `0.0` and the
  example prints `"0"`.

## Round four

> Added 2026-11-16 by the implementation side while writing the regtest
> harness (`crates/eigenswap-regtest`). Each item is marked
> `SPEC-GAP(<clause>)` in that crate. The harness is a test tool for a private
> regtest chain; these are not decisions for the real wallet.

### H1. XMR-83: the sweep is not built

- **Done instead.** Once the maker's share is extracted from its redeem, the
  harness derives the joint spend key and checks that the one-time secret
  `s + H_s(8 v R || i)` opens the key of the verified lock output
  (`eigenswap_core::monero::check_output_control`, tested against the six
  captured lock transactions). The swap then rests in `BtcRedeemed`.
- **Open.** The sweep itself: decoy selection against the daemon, fee and
  transaction construction with the vendored wallet crates, XMR-84 to
  XMR-90.

### H2. FSM-23: the invalidating spend

- **Not built.** When the machine asks for the unbroadcast lock transaction
  to be made permanently invalid, the harness logs it and stops there.
- **Question.** Is spending one lock input back to the wallet at the
  taker's own fee estimate what FSM-23 intends, and how deep must that
  spend be before `LockInvalidated`?

### H3. FSM-110, FSM-26: one source per chain, no scan

- **Assumed for regtest.** One Electrum server and one Monero daemon are the
  only sources of chain data. The Monero lock is found only through the
  maker's transfer proof, which is stored before it is acknowledged
  (FSM-66); the chain scan of FSM-26 is not implemented.
- **Observation.** Every transaction of the graph is found through the
  history of the shared script: the lock output, the cancel output and the
  deposit output all pay it, and every spender appears in that history. The
  harness queries each distinct pay-to-witness-script-hash output script of
  the templates and found exactly this one in the stub runs.

### H4. BTC-14, SET-50: the lock fee

- **Specification.** The taker chooses the lock fee and should cover its own
  next-block estimate; the maker requires at least half of its own estimate,
  which it bounds to 1,000 to 100,000 sat and to a fifth of the amount.
- **Assumed.** The harness pays its own estimate bounded the same way, so
  the floor is met whenever the two rates are within the factor of SET-34.
  On an empty regtest chain that is the 1,000 sat minimum.

### H5. SET-81: retries

- **Assumed.** Three attempts, five seconds apart, for transient failures
  only, each with a fresh swap identifier and fresh keys. Never after a
  `Commit` that may have been processed (SET-71). A fee disagreement is
  reported as retryable and the window is not widened (VEC-19); the operator
  may supply the taker's own estimate from another source.

### H6. XMR-116: where the hard fork version comes from

- **Assumed.** The `major_version` of the containing block's header, from
  the same daemon that served the transaction.
- **Question.** What does a regtest daemon report there, and is it within
  what XMR-116 accepts? A value above the supported version would be
  treated as a verdict on the transaction and end the happy path.

### H7. FSM-73, FSM-76: repeats

- **Not done.** The encrypted signature is not repeated after the first
  acknowledgment (FSM-73), and a failed cooperative redeem request is not
  retried within a run (FSM-76).

### H8. XMR-20: secrets at rest

- **Regtest only.** The wallet key, the swap record, the state log and the
  network identity are stored in the clear with owner-only permissions.

### Tested and not tested

- Against captured data: the lock builder's output shape; the Electrum
  client's parsing of a captured transaction; verification of, and proof of
  control over, the captured Monero lock inside a full run with the captured
  keys on both sides.
- Against the stub and fake chain servers only: setup through lock
  broadcast, transfer proof, encrypted signature, share extraction, cancel
  and full refund, partial refund and reclaim, the fee refusal, persistence
  before effects.
- Not at all: a real maker, a real Electrum server, a real Monero daemon,
  punish and cooperative redeem with chain data, a restart in the middle of
  a broadcast.

## Live result for round four, 2026-11-16

The regtest harness ran against a reference 5.0.4 maker.

- Happy path: completed to recovery of the maker's share; the control proof
  was recomputed independently and agrees. The daemon reported hard fork
  version 16 and the lock was accepted (H6).
- Cancel and full refund, and partial refund with reclaim: both completed
  and were confirmed on chain.
- The Electrum client worked against the real server for every method it
  uses and every broadcast.
- The maker saw the lock about five seconds after storing the swap, inside
  its 30 second window, in all four swaps.
- The maker closes a connection about 120 seconds after the last stream
  other than ping. The harness reconnected and the swap completed.
- Differences from the runbook, for the implementation side:
  - entering `CancelDue` and entering `Canceled` each consume a `resume`
    call in which nothing is broadcast, and `waiting_for` then asks for a
    block to confirm a transaction that has not been sent;
  - at `WaitReclaim`, `waiting_for` repeated a request for five blocks when
    the partial refund already had six confirmations;
  - the Electrum server indexes a new block a few seconds after it is mined,
    so a balance read straight after funding can show zero;
  - after a successful swap the final object reports
    `refund.not_returned_sat` 1000000 and `terminal` false, and `status`
    shows `control_proof` null although the file exists.
- Our lock transaction has two outputs and lock time 0. The reference
  taker's has three outputs and a recent height as lock time. The maker
  accepted ours every time; the difference is a fingerprint, not a fault.
- Once, the maker did not answer a quote at all and had to be restarted.
  The taker's bytes were normal. Cause not established; treat a silent maker
  as an ordinary retryable condition.

## Answers to round four

> Added 2026-11-16 by the specification side.

| Item | Verdict | Answer |
| --- | --- | --- |
| H1 | To build | The sweep is required before a swap can be called complete. The control proof is an acceptable interim end for regtest only. |
| H2 | To build before any real use | Deferring the invalidating spend is acceptable in the regtest harness. A wallet integration must have it. |
| H3 | Accepted for regtest only | One Electrum server and one daemon are not acceptable outside regtest: FSM-110 and the daemon-trust clauses in XMR apply to any real use. |
| H4 | Policy, agreed | The taker's own estimate, bounded as SET-50 bounds the maker's. |
| H5 | Policy, agreed | Three attempts, transient failures only, fresh identifier and keys each time, never after `Commit`. |
| H6 | Confirmed live | The daemon reported version 16 and the lock was accepted. |
| H7 | Policy, agreed for the harness | A real driver needs the retry policies of FSM-73 and FSM-76. |
| H8 | Regtest only | Keys in the clear are acceptable only in this harness. |

The lock transaction difference seen live is resolved in VEC-11: the
reference's third output is its optional backup output, so two outputs is the
default shape, and the locktime should be the current height.

## Round five

> Added 2026-11-16 by the implementation side: the Monero sweep and the
> remaining taker paths in `crates/eigenswap-regtest`. Each item is marked
> `SPEC-GAP(<clause>)` there. None of it has run against a real daemon or
> maker yet.

### S1. XMR-83: the second, zero-amount output

- **Specification.** A zero-amount output "to a throwaway standard address".
- **Assumed.** A standard address made of two points with no known discrete
  logarithm (hash-to-point of fresh random bytes), new for every sweep. The
  wallet library also writes the dummy encrypted payment identifier that
  two-output transactions carry.
- **Question.** Does the reference use a random key pair, a fixed address,
  or the taker's own? It decides whether our sweeps look like its sweeps.

### S2. XMR-83: where the ring comes from

- **Assumed.** `get_output_distribution` (JSON-RPC, cumulative, `binary`
  false) for blocks 0 to the tip, and `/get_outs` for candidate outputs,
  with the daemon's own `unlocked` flag. The selection itself, the gamma
  distribution and the checks on the daemon's answers are the vendored
  wallet library's. It gives up after ten rounds without sixteen spendable
  members, which on a very young chain is possible; building is then tried
  again at the next poll.
- **Open.** Both endpoint forms are written from documentation. Only a live
  run shows whether the daemon answers them as expected.

### S3. XMR-85: the fee

- **Assumed.** `get_fee_estimate` with a grace of ten blocks; the second of
  its four `fees` is "priority 2"; a daemon that reports one `fee` gets that
  one. The fee is the library's necessary fee for the final shape, settled
  by rebuilding until the amount paid out plus that fee equals the input;
  the signed transaction's fee field is checked against it.
- **Observation.** With the regtest daemon's reported rates (4,700,000 per
  weight unit at priority 2) the fee of a sweep is about 0.007 XMR.

### S4. XMR-82: one transaction instead of one block

- **Specification.** Fetch the block that contains the lock transaction and
  scan it.
- **Assumed.** The lock transaction alone is fetched and scanned, with the
  global output indices the daemon reports for it. The daemon's index for
  the lock output is required to match its position.

### S5. XMR-86 to XMR-88: submission

- **Done.** Before submitting, the daemon is asked whether it knows the
  transaction. A refusal or a failure keeps the stored bytes and submits
  them again on the next poll. A published sweep with no confirmation that
  the daemon no longer knows is resubmitted, at most once a minute.
- **Not done.** XMR-87: when a submission is refused and the key image is
  spent on chain, the harness reports it and keeps the swap open. It does
  not search for the other transaction and does not declare the swap
  redeemed.

### S6. FSM-48: the request on entering `Punished`

- **Assumed.** The machine issues the cooperative redeem request on a
  resume, once per pass. A run that discovers the punish itself feeds the
  machine one resume event at that point, then keeps trying transport
  failures for 60 s (FSM-76). An answer, good or bad, ends the pass.

### S7. XMR-84: destinations

- **Assumed.** One destination with ratio 1: a standard address or a
  subaddress in the format of the swap's Monero network. An integrated
  address is refused. The destination is checked before the maker is
  contacted.

### S8. The operator's side of the harness

- `--expect-height N` waits, bounded, for the Electrum server's tip. The
  expected height comes from whoever mined the block; the harness has no
  second source for it.
- A request to the maker may be given a shorter deadline than 60 s, never a
  longer one.
- The lock transaction's locktime is the Electrum server's tip when the
  transaction is drafted (VEC-11).

### What is and is not shown offline for the sweep

- Shown, against a fake daemon and the captured lock transaction: the
  output is located with its global index; a ring of sixteen is selected
  and contains the real output; the fee settles; the transaction is signed
  by the vendored library with the joint key; it has one input, two outputs,
  no unlock time and pays exactly the reported fee; a wallet holding the
  destination's keys finds one output of the input less the fee; the signed
  bytes are stored before submission, survive a restart, and are the bytes
  sent on every retry.
- Not shown: that a real daemon answers the two ring endpoints in the form
  expected; that a real node accepts the transaction (ring members, range
  proof and signature are verified by consensus, not by these tests); that
  the fee is sufficient for relay.

## Live result for round five, 2026-11-16

Every taker path the harness drives was run against a reference 5.0.4 maker
on regtest and completed: the happy path through the sweep, cancel with full
refund, partial refund with reclaim, punish followed by cooperative redeem and
sweep, early refund, and withhold followed by mercy.

- The daemon accepted the sweep on its first submission. A wallet at the
  destination received the reported amount. The sweep's structure is the same
  as the reference taker's: one input, ring of 16, two outputs, the same fee
  at the same rates.
- The new `resume` and step tables matched for cancel with refund and for
  partial refund with reclaim.
- Differences from the runbook, for the implementation side:
  - the maker sends its Monero lock about five seconds after the Bitcoin
    block, so Monero blocks mined immediately after `mine-btc 1` come too
    early; mine them again about half a minute later (sections 5 and 7);
  - the maker published its withhold only after a Monero block confirmed its
    own Monero refund (section 7 step 5);
  - `sweep.confirmations` is 0 while `sweep.status` is `confirmed`, and
    `status` reports `chain.monero_height` 0;
  - `status` nests the named fields under `swap`;
  - one `resume` call repeats the same broadcast about fifteen times;
  - `effect: SendEncryptedSignature` is logged twice for one request, and
    `effect: PublishSweep` on every poll for one submission.
- The maker's cooperative redeem refusal, the sweep's failure branches and a
  late or missing withhold were not provoked.
- The maker went silent on a quote once more; the harness reported a
  retryable wait naming the request, as intended.

## Round six

> Added 2026-11-16 by the implementation side while applying section 07.
> Only part of the review list is done; the final report of the round names
> what remains.

### V1. RVW-7 against FSM-110: how long a reported redeem holds the refund

- **Clauses.** RVW-7: fetch and evaluate a seen redeem before revealing
  anything; no refund in the same step. FSM-110: a mempool sighting never
  suppresses the taker's own broadcast.
- **Problem.** Read literally, a source that keeps reporting a redeem in its
  mempool would hold the refund back for ever, past the punish timelock.
- **Implemented.** The refund is held while a redeem is seen and no verdict
  on it exists. A verdict is either a fetched transaction that yields no key
  share, or the source having no such transaction (`Event::RedeemUnavailable`).
  The verdict is stored with the state (`Progress::redeem_claim_rejected`),
  lets the refund go out from the next step on, and is forgotten when an
  observation no longer shows a redeem, so a later sighting is evaluated
  afresh. Cancel reveals nothing and is never held. A redeem reported as
  confirmed still suspends the cancel path until extraction succeeds
  (BTC-79); comparison item 11 (a second source for that case) is not built.
- **Question.** Is one failed evaluation per sighting the intended bound, or
  should a fetch that fails for transport reasons also end the hold after a
  stated time?

### V2. RVW-5: what counts as a view of no chain, and what happens then

- **Implemented.** `machine::view_fault`: two confirmed spends of one output
  (lock, cancel, deposit output); a confirmed transaction whose parent is not
  confirmed or is shallower; a confirmed transaction whose parent lacks the
  depth its relative timelock needs (cancel 30/42/106 on the lock, punish on
  the cancel, refund one block after cancel, reclaim on the partial refund).
  On a fault the step does nothing but notify.
- **Open.** With one source, a source that stays inconsistent stops the
  taker. Resolving it needs the second source or the header proof of
  comparison item 10, which is outside this round.

### V3. RVW-2, RVW-3: the two cutoffs

- **Implemented.** Release from `XmrConfirmed` needs the lock confirmed and
  below the soft cutoff in the same observation. Transmissions from
  `SigReady` before the first acknowledgment need the lock confirmed and at
  most at the maker's own cutoff (18 on mainnet, the bound the earlier tests
  fixed), the Monero lock still at its release depth, no early refund and no
  redeem in sight. The harness clears a pending transmission before every
  observation, so it exists only while the machine asks for it.
- **Question.** Should retries before the first acknowledgment stop at the
  soft cutoff too?

### V4. State log format

- `Progress` gained a field, so the state entry format is version 2 and
  version 1 entries are refused. The record format is unchanged in this
  round (RVW-16 is not done).

## Answers to round six

> Added 2026-11-16 by the specification side.

| Item | Verdict | Answer |
| --- | --- | --- |
| V1 | Bound added | One verdict per sighting is right, but the hold needs a time bound as well. A hold under RVW-7 ends when a verdict exists, or when 36 or fewer blocks remain before the punish point, whichever comes first. From then on the refund goes out even if the fetch keeps failing: missing the refund window is the larger loss. |
| V2 | Accepted for now | The fault list is right. A source that stays inconsistent can only be resolved with a second source or header proofs, which is integration work. Until then the notice must say plainly that the taker is stopped and why. |
| V3 | Agreed | Retries before the first acknowledgment stop at the maker's own cutoff, not the soft cutoff. The soft cutoff governs only the first decision to release. |
| V4 | Agreed | Refusing version 1 state entries is fine; no deployed data exists. |

## Round seven

> Added 2026-11-16 by the implementation side. Commit `c84086aa` was written
> by a session cut off by a usage limit; a later implementation session
> reviewed it clause by clause (RVW-6, RVW-8, RVW-9, RVW-15, RVW-16, RVW-17)
> and recorded here what it found, what it changed and what stays open. That
> session has not read eigenwallet source either.

### W1. RVW-6: a withhold is provisional too

- **Clause.** RVW-6 lists refund, reclaim, early refund, mercy and punish as
  provisional below 3 confirmations.
- **Implemented.** `Withheld` is treated the same way
  (`machine::outcome_is_provisional`): a withhold that drops out reopens the
  reclaim, so the driver keeps observing until it is 3 deep.
  `SPEC-GAP(RVW-6)` in `machine.rs`.
- **Question.** Should the clause name the withhold?

### W2. RVW-9: how many blocks a sweep must be absent before a rebuild

- **Clause.** RVW-9 asks for "a stated number of blocks" and names none.
- **Implemented.** 30 Monero blocks (`params::SWEEP_REBUILD_AFTER_BLOCKS`,
  about an hour), with the key image reported unspent by every queried source.
  A key image spent by another transaction is never a reason to rebuild: at
  `C_S` depth it means redeemed (XMR-87), below it the taker notifies and waits
  (`Notice::LockOutputSpentElsewhere`). The driver side of RVW-9 (gathering
  `SweepEvidence`) is in the harness only as far as section 07's harness items
  reach.
- **Question.** Is 30 blocks the intended bound?

### W3. RVW-8 against XMR-88: when the sweep is final

- **Problem.** XMR-88 completes the swap at 1 confirmation of the sweep, and
  `Redeemed` holds nothing. RVW-8 keeps the maker's key share "until the
  sweep is final". On the cooperative redeem path the share exists nowhere
  else, so a reorganization that drops a 1-confirmation sweep after the swap
  closed would lose the Monero.
- **Implemented.** `TakerPolicy::sweep_final_confirmations`, default 10
  (`params::SWEEP_FINAL_CONFIRMATIONS`, the depth Monero treats as
  spendable). Between 1 and 9 confirmations the state stays
  `SweepPublished`: observed, not submitted again, the share kept. At 0 the
  stored bytes are submitted again.
- **Question.** Is 10 the intended meaning of "final", and should XMR-88 be
  amended to match?

### W4. RVW-6: a lock seen on chain without a broadcast record

- **Implemented.** In `LockSigned { broadcast_started: false }` the chain is
  asked before the publish deadline is applied: a lock that is public moves to
  `BtcLocked` with `Notice::LockSeenWithoutBroadcastRecord`, never to
  `Aborted`. The code cites RVW-6; the closer clauses are FSM-20 and SET-75.
  This can happen after a restored backup or a crash between the broadcast and
  the write of the flag.

### W5. RVW-15, RVW-16, RVW-17: reviewed, one change

- RVW-15: `SetupTerms` carries a `PriceLimit` (worst price or least Monero),
  checked before the stream opens and again against the maker's offer, with
  zero refused. `FinalTerms` is handed to the caller before `Commit` with
  the cooperative redeem risk flag (section 07 item 15). The quote age is
  checked before the stream opens and at `Commit` (item 14). Matches the
  clause.
- RVW-16: the record stores `MakerEndpoint` (peer identity, address dialed,
  provider) and the machine checks the peer on every post-setup message
  (`SwapRecord::accepts_message_from`). Matches the clause.
- RVW-17: a `ReservedSwapId` can only come from a `SwapIdRegistry` that
  recorded the identifier as new, and it fails closed. **Changed:**
  `SetupTerms` was `Clone`, which let one reservation start two attempts; it
  no longer is. **Open:** the harness registry is one file per data
  directory. A wallet that derives `b` and `s_b` from a seed needs an answer
  that holds across every device and restore of that seed (XMR-16), which no
  local file gives. That belongs to the wallet integration.

### W6. Section 07 items 4, 5 and 13

- Item 4: `MoneroLockRefusal::UnsupportedHardFork` is a source fault: notify,
  verify again, never a verdict.
- Item 5: `monero::check_network_supported` refuses a network whose tip is
  not at hard fork version 16, or whose answer is flagged untrusted. The
  harness calls it before the maker is dialed.
- Item 13: outputs whose one-time key is the identity are dropped after the
  vendored scanner returns, as defense in depth.

### W7. RVW-24

- `EncryptedSignature` and the encoded signature request
  (`machine::SignatureRequest`) print as redacted. Key types already did. The
  harness logs key material only with `--debug-secrets`, which is
  regtest-only and off by default.

### W8. Networking hardening

- **NET-15, reserved slot.** The maker may hold at most four of the five
  streams (`limits::MAX_INBOUND_STREAMS`); the fifth inbound one is reset like
  a sixth. Four is the maker's own worst case in the NET-15 budget guidance,
  so an honest maker is never refused, and the taker's encrypted signature or
  cooperative redeem request always finds a slot.
- **Deadlines.** A served ping stream ends after 60 s without a ping
  (NET-30's timeout), `Connection::close` gives up after 5 s and stops the
  driver, and the SOCKS readiness probe counts as unavailable after 10 s.
- **NET-47, names.** A name whose last label is a number in any form a
  resolver accepts (`127.1`, `0x7f.1`, `2130706433`) is refused for every
  source, and the local suffixes now include `.lan`, `.home`, `.home.arpa`,
  `.localdomain`, `.intranet`, `.corp`, `.private`, `.test`, `.invalid` and
  the reverse-lookup zones. `SPEC-GAP(NET-47)` already covers this reading.
- **NET-47, IPv6.** Only global unicast (`2000::/3`) is routable, minus
  `2001::/23` (Teredo, benchmarking, ORCHID), `2001:db8::/32` and
  `3fff::/20`. NAT64 and 6to4 are still judged by the IPv4 address inside.
- **SOCKS isolation.** `Socks5Provider::local_tor` now starts with random
  credentials, so isolation is the default; `without_isolation` is the
  explicit opt-out. One provider per swap keeps swaps on separate circuits.
- **Size caps.** The taker reads at most 64 KiB for an acknowledgment, a
  cooperative redeem response or a transfer proof request (the maker's codec
  allows 10 MiB and 1 MiB). A quote first defaulted to 1 MiB under the
  10 MiB hard cap; see W13.
- **Answered (W13).** The quote default is now the 10 MiB hard cap.

### W9. Harness: durability, one driver, exit codes, chain sources

- **RVW-21.** The state log starts with a version header; each frame holds
  the entry length, a check of that length and a checksum of the entry. Only
  an incomplete last frame counts as a torn write, and it is cut off before
  the next append. A complete last frame whose checksum fails is damage, not
  a torn write: refusing it is the only way never to return silently to an
  older state. A swap directory is archived as "setup not committed" only
  when it has no record file at all; a record or log that cannot be read is a
  hard stop that names the file, for `swap`, `resume` and `archive` alike.
- **RVW-22.** `swap`, `resume`, `init` (on an existing directory) and
  `archive` take an exclusive lock on `<data-dir>/.lock` for the life of the
  process; a second one is refused at once.
- **RVW-23.** Exit codes: 0 done, 1 failed, 2 waiting with nothing at stake,
  3 guard, 4 sources unreadable in this run, 5 waiting while a timelock runs,
  6 punished or deposit withheld. Every swap report carries `return_by` (a
  Bitcoin height, the hard limit and an estimate at 600 s per block) from
  `machine::wake_deadline`, which nothing called before. Without a fresh
  observation in the run, neither `return_by` nor `waiting_for` gives advice
  from older chain data.
- **RVW-18.** A Monero daemon that cannot be read no longer fails the whole
  observation: the Bitcoin view goes to the machine with zero Monero
  confirmations, which is no evidence. Before this change a dead daemon after
  the maker's Monero lock stopped cancel and refund entirely; an end-to-end
  test now covers that path.
- **RVW-19.** The four shared outputs (lock, cancel, deposit, withheld) all pay
  the one shared script, so its history holds every transaction of the graph.
  The harness now asks only for that script. Before, it also asked for any
  other P2WSH output of the templates, which includes the maker's redeem or
  punish address whenever the maker chose a P2WSH one. With one script left,
  "one failed item does not discard the rest" applies to the Monero side.
- **Open.** Two independent sources per chain (section 07 item 10) remain
  integration work.

### W10. Harness: the sweep (RVW-9 to RVW-13)

- **RVW-10.** The fee was refused above 0.01 XMR or above 1 percent of the
  input; since W13 that is a warning. The daemon's rounding unit is refused
  above 10^6 piconero (mainnet's is 10^4). Rates that fall with priority are
  not used, so priority 2 is never below priority 1, the daemon's minimum;
  that is the floor.
- **RVW-11.** The ring is selected once and stored as `sweep-ring.bin` in the
  swap directory before signing, then reused for every retry and rebuild. A
  stored ring that does not decode, or is not for the verified output, is
  refused and never replaced. The fee estimate, the last call that can fail,
  is now fetched before the ring is selected.
- **RVW-12.** The output distribution must be cumulative and, over more than
  ten blocks, grow by at least a ring's worth of outputs. The vendored
  selection had an inner sampling loop with no bound and no await point: a
  distribution whose outputs all sit in its first block, or one with no
  outputs in the last year, made it spin for ever where no timeout could
  interrupt it. It is fixed in the vendored crate
  (`wallet/src/decoys.rs`): at most 250,000 candidate draws per selection,
  a refusal when the distribution shows no recent outputs, and errors in
  place of its three panics. Successful selections sample exactly as before;
  a fixed-seed test pins this. Selection also takes the chain's constants
  (`DecoyParameters::MONERO`, `DecoyParameters::WOWNERO`, from each chain's
  `cryptonote_config.h`: 120 s or 300 s blocks, 10 or 4 block spendable age,
  60 or 288 block coinbase unlock); `OutputWithDecoys::new` stays Monero.
  The harness now selects inline under its 120 s deadline. The shipped
  wallet does not run this selection: its XMR and WOW sends take decoys from
  the light wallet server's `random_outs`, whose picker is compiled with the
  chain's own constants, and assemble rings in `packages/core/src/decoy-ring.ts`.
- **RVW-13.** The destination is in `meta.json`, written and read back with
  the record before the lock is broadcast, and a resumed swap never takes it
  from the command line. The signed sweep is now checked against the
  vendored library's `Eventuality` of the planned transaction (outputs,
  amounts, no timelock) before it is stored or submitted.
- **RVW-9, driver side.** The harness now sends `Event::SweepEvidence`: the
  stored sweep unknown to the daemon, how many Monero blocks it has been
  absent in this run, and the key image status (unspent, spent in the chain,
  or a pool spend, which decides nothing). The absence is counted per sweep
  transaction, so a rebuilt sweep starts from zero; without that, the new
  sweep was rebuilt on every poll, which the new end-to-end test caught.
  `SPEC-GAP(RVW-9)`: one daemon stands for "every queried pool", and a
  restart starts the count again. Both err toward waiting.

### W11. Harness: comparison items 1, 3 and 7, and driver checks 16 and 17

- **Item 1 (lock fee).** The lock fee is set in `fund_lock`, after Message1,
  at the larger of the taker's estimate and the maker's proposed `fee_rate`
  rounded up to whole sat per vB, and the result is checked against
  `floor(est / 2)` of SET-50 before Message2 discloses the inputs. An
  end-to-end test with twelve inputs and a maker rate of 8000 against an own
  estimate of 3000 shows the old rule paying below the floor and the new one
  above it.
- **Item 3 (estimate).** The taker's estimate is the largest of the
  next-block estimate, a mempool-depth estimate (the rate at which the
  Electrum fee histogram fills one block) and the relay minimum. A server
  without the histogram leaves the other two to decide.
- **Item 7 (keep-alive).** From the lock until delivery has ended, a quote at
  most every 45 s keeps the maker's connection alive; a slow answer is cut
  off after 10 s so it never holds up a timelock action. Redial stays at the
  5 s floor of NET-33.
- **XMR-75, item 17.** Verified lock output keys are kept per transaction in
  the swap directory and passed as `earlier_output_keys` when another
  transaction is verified.
- **XMR-114.** An observation whose Monero answer is flagged untrusted takes
  no Monero evidence from it; ten such confirmations release nothing.
- **Item 16** (identifier registry) was settled by RVW-17 (W5).
- **Live-run leftovers.** A finished swap's report reads the sweep's depth
  from the stored sweep; `monero_height` is `null` when the daemon was not
  asked; each kind of effect is logged at most once a minute, since the
  machine asks again on every observation for what is outstanding; the
  runbook has the two maker timing notes and the new confirmation depths.

### W12. Tests the reviewers named as missing

All against the harness's fakes, so they share the implementer's reading
of the protocol; they test the driver's decisions, not the maker.

- **A crash at each effect boundary.** A test hook stops the driver before
  its n-th effect, as a process killed after the state was written. For every
  n on the cancel and full refund path, a second process started from disk
  completes the swap with the refund on chain.
- **A lying Electrum server against the cancel path.** The server claims the
  maker's redeem confirmed although the signature never left the device:
  cancel still goes out, with `RedeemClaimedWithoutRelease`. Once cancel is
  confirmed the same lie is a view of no chain: nothing is decided
  (`ObservationFaulty`) until it stops, then the refund completes.
- **A hostile daemon.** A dead daemon after the maker's lock (W9); an
  untrusted flag (W11); a flat or falling output distribution, refused at the
  RPC boundary before ring selection (W10); a sweep the daemon never takes,
  rebuilt on the same ring (W10).
- **Storage faults.** Damage in the middle, a complete last frame with a bad
  checksum, an old-format log, a torn header and a torn last frame (W9); an
  unreadable record for `swap`, `resume` and `archive`; a held data
  directory lock.
- **Not done.** Faults on the network path between write and broadcast on
  the happy path (the crash test covers the cancel path only), and any of
  this against the reference maker: nothing after `ec355bc1` has run live.

### W13. Second review of round seven, and two owner decisions

Two independent reviewers (implementer side, no upstream access) read
`c84086aa..bd2bd769`: one the money and key paths and the vendored decoy
selection, one networking and the harness. No critical finding. The money
path reviewer found no way for a maker, daemon or Electrum server to take
funds, leak a key share, or sign two sweeps over different rings. Fixed:

- **RVW-18 (high).** A Monero daemon that was down when `resume` started was
  a guard refusal (exit 3) before the swap was loaded, so cancel and refund
  never went out. `resume` and `status` now open with
  `Environment::open_for_resume`: a daemon that does not answer leaves its
  client unverified, and an unverified client refuses every call, so nothing
  reaches a daemon the guard has not checked. A daemon that answers for a
  public network is still refused. A source that does not answer at all is
  exit 4, not 3. The earlier test killed the daemon inside one process; a
  new one starts a fresh process with the daemon down and reaches the refund.
- **RVW-11 (privacy).** A ring selection that failed after its first
  request was retried with new randomness. That request holds the real
  output, so two different ones intersect at it. The selection's seed and
  block height are now stored (`sweep-ring-seed.bin`) before the first
  request, and a retry repeats the same requests; a test fails one request
  and checks that every request holding the real output is identical.
- **RVW-12.** A chunk size near `usize::MAX` overflowed the HTTP parser of
  the daemon client; now an error.
- **RVW-8.** An earlier sweep found spending the lock output now closes the
  swap only at the policy's sweep finality, when that is above ten.
- **RVW-23.** `--stop-after` while funds are locked exits 5 with
  `return_by`, not 0. A swap waiting only on Monero exits 4 while Monero
  cannot be read, and `waiting_for` names the daemon instead of a block
  count drawn from no data. `archive` refuses an unfinished swap unless
  `--unfinished` is given.
- **RVW-20.** A broadcast the server refuses, for a transaction it does not
  have, is retried once per block, not on every poll.
- **XMR-114, RVW-9.** Sweep evidence ignores untrusted answers, and
  `is_key_image_spent` must answer `OK` and not untrusted.
- **RVW-16, RVW-24.** A connection whose peer is not the maker stored with
  the swap is closed before anything is sent on it.
- **RVW-13, RVW-21, RVW-22.** An unreadable `meta.json` holds the sweep
  back with that cause, and nothing on the Bitcoin side. `record.bin` that
  cannot be looked at counts as present. `init` takes the directory lock
  once the directory exists.

Owner decisions of 2026-11-16:

- **RVW-10 amended.** The 0.01 XMR and 1 percent bounds are a warning
  (`fee_warning` in the sweep summary), not a refusal; the hard bound is
  XMR-85's per-weight cap, as upstream. The wallet will ask for approval.
- **Quote limit.** The default is the 10 MiB hard cap, as the reference
  taker accepts. A whole-balance reserve proof grows by roughly 300 bytes
  per maker output, so 1 MiB could refuse quotes from busy makers. This
  answers the question in W8.

Open, for the spec side:

- **RVW-11 and RVW-9: an invalid ring.** A ring built from one bad daemon
  answer (decoys that are not on the canonical chain) is rejected by every
  honest node and never replaced; recovery is deleting `sweep-ring.bin` by
  hand. Funds are safe. When may a ring be given up, and what must a new
  selection then avoid revealing?
- **RVW-10: the floor.** The floor is the same daemon's priority 1 estimate;
  nothing independent bounds it. Belongs with two sources per chain
  (items 10 and 11), as does sweep finality, which rests on one daemon's
  height.
- **XMR-88 against W3.** Still 1 confirmation in section 04; the
  implementation uses 10.
- **RVW-19: history flooding.** The maker knows the shared script and can
  pay dust to it until the Electrum server refuses its history, after which
  no observation succeeds. The spec should say how a driver watches outpoints
  in a way the maker cannot flood.
- **RVW-23 on error exits.** A failure in the middle of a run (disk full,
  read-back mismatch) is exit 1 and its report is dropped, `return_by`
  included. Should an error exit carry the last known `return_by`?
- **RVW-21: a corrupt last entry.** The clause allows truncating it; the
  implementation truncates only an incomplete one and treats a complete
  last frame with a bad checksum, or a zero-filled tail, as damage (a hard
  stop). Which is the rule?
- **Test fidelity.** The crash hook stops before an effect but lets the
  rest of that tick run, so it is not exactly a killed process; the happy
  path is still not crash-tested.

## Documentation checklist

- [x] Each changed behavior has one owner and an implementation reference.
- [ ] Build, verification and failure paths are documented.
- [x] Implemented, planned and deployed status remain distinct.
- [ ] Generated references come from their source definitions.
- [x] Private evidence and all credential values are absent.
