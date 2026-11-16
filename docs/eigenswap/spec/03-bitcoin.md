# Eigenswap Bitcoin transaction graph (BTC)

> Status: draft, extracted from eigenwallet core 5.0.4 · Updated 2026-11-16 · Applies to: Smirk eigenswap taker

This section specifies every Bitcoin transaction of a BTC to XMR swap against an eigenwallet 5.0.4
maker, from the taker's side. It is a behavioral specification written for an implementer who has
not seen the reference implementation. Clauses are numbered `BTC-n` and tagged:

- `[taker]`: what our taker does.
- `[maker-observed]`: maker behavior the taker can rely on or must tolerate.
- `[safety]`: checks the taker makes to protect its own funds.

Other sections are referenced by prefix: NET (transport, discovery, quotes), SET (setup handshake
and wire encodings), XMR (Monero side, key shares, cross-curve proof), FSM (taker state machine and
recovery). Where a fact belongs to another section we cross-reference it instead of restating it.

## 0. Notation

| Symbol | Meaning |
| --- | --- |
| `a`, `A` | Maker's per-swap secp256k1 secret key and compressed public key (33 bytes). |
| `b`, `B` | Taker's per-swap secp256k1 secret key and compressed public key (33 bytes). |
| `s_a`, `s_b` | Maker's and taker's Monero spend key shares (scalars valid on both curves, see XMR). |
| `S_a`, `S_b` | The secp256k1 points `s_a·G` and `s_b·G`, bound to the ed25519 shares by the cross-curve proof (XMR). |
| `n`, `G` | secp256k1 group order and generator. |
| `L` | Lock amount in sat: the BTC amount of the swap, exactly the value of the shared lock output. |
| `D` | Anti-spam deposit in sat, chosen by the maker, `0 <= D <= L/5`. `D = 0` means a full refund policy. |
| `P` | Swap fee rate in sat per 1,000 virtual bytes (sat/kvB), proposed by the maker. |
| `m` | Redeem fee multiplier in hundredths (integer, 200 to 400), proposed by the maker. |
| `base` | The fee, in sat, paid by every presigned transaction except redeem. |
| `redeem_fee` | The fee, in sat, paid by the redeem transaction. |
| `T_cancel`, `T_punish`, `T_reclaim` | Relative timelocks in blocks (section 6). |
| `conf(tx)` | Confirmations of `tx`: `tip_height - inclusion_height + 1` when mined, else 0. |
| `dust(script)` | Minimum non-dust output value for an output script (BTC-93). |
| shared script | The 2-of-2 P2WSH output script defined in BTC-2 and BTC-3. |

All amounts are integer satoshis. "MUST", "SHOULD" and "MAY" are used in the RFC 2119 sense.

## 1. Shared output, sighash and signatures

**BTC-1 [taker]** Each swap uses two fresh secp256k1 keys: `A` (maker, received in setup) and `B`
(taker, sent in setup). Both are used only in compressed form (33 bytes, prefix `02` or `03`). The
taker MUST generate `b` for one swap only and MUST NOT sign anything with `b` other than the
transactions defined in this section. See SET for the messages that carry `A` and `B`.

**BTC-2 [taker]** The witness script of every shared output is exactly 70 bytes:

| Bytes | Meaning |
| --- | --- |
| `21` | push 33 bytes |
| `A` (33 bytes) | maker key |
| `ad` | `OP_CHECKSIGVERIFY` |
| `21` | push 33 bytes |
| `B` (33 bytes) | taker key |
| `ac` | `OP_CHECKSIG` |

As an opcode sequence: `<A> OP_CHECKSIGVERIFY <B> OP_CHECKSIG`. The key order is fixed by role:
the maker's key is always first and the taker's key always second. Keys are NOT sorted. There is no
`OP_CHECKMULTISIG`, no hash lock and no timelock opcode in the script.

**BTC-3 [taker]** The output descriptor is `wsh(c:and_v(v:pk(<A>),pk_k(<B>)))`, with `<A>` and
`<B>` as lowercase hex of the compressed keys. The output script is native P2WSH, 34 bytes:
`00 20 <SHA256(witness_script)>`. The address is the bech32 (witness version 0) encoding of that
script for the swap's network.

**BTC-4 [taker]** The same shared script (same `A`, same `B`) is used for four different outputs in
the graph: the lock output, the cancel output, the deposit output of the partial refund, and the
output of the withhold transaction. An implementation MUST therefore identify outputs by outpoint
(txid and index), never by script alone.

**BTC-5 [taker]** Every signature in the graph (plain or adaptor) is over the BIP 143 segwit v0
signature hash of the spending transaction with:

- input index 0 (every presigned transaction has exactly one input),
- script code = the 70-byte witness script of BTC-2 (serialized with its length prefix `46`),
- amount = the value of the shared output being spent,
- sighash type `SIGHASH_ALL` (`0x01`, encoded as 4 bytes little-endian `01000000` in the preimage).

The 32-byte double-SHA256 result is the message `d`. For signing and verification `d` is
interpreted as a big-endian integer reduced modulo `n`.

**BTC-6 [taker]** Plain signatures are ECDSA over secp256k1. On chain each is encoded as strict DER
followed by the single byte `01`. The taker MUST produce low-S signatures (`s <= n/2`), because
high-S signatures are not relayed by standard nodes. The reference implementation uses
deterministic nonces and always normalizes to low-S; any secure nonce generation is acceptable for
plain signatures. Verification of a peer's plain signature during setup MUST use the exact digest of
BTC-5 and the peer's key; the reference implementation does not reject high-S at this stage.

**BTC-7 [taker]** The witness of the single input of every transaction that spends a shared output
has exactly three items, in this order:

| Index | Item |
| --- | --- |
| 0 | signature valid for `B` (taker), DER plus `01` |
| 1 | signature valid for `A` (maker), DER plus `01` |
| 2 | the 70-byte witness script |

The script signature field is empty. This layout is the only one consensus accepts for this
script: the script consumes the top item with `A` and the next with `B`, and segwit requires a clean
stack.

**BTC-8 [taker]** Adaptor ("encrypted") signatures use the single-signer ECDSA adaptor scheme of
the public `ecdsa_fun` crate, version 0.10 (adaptor feature). For signing key `x` with public key
`X`, encryption point `Y = y·G` and message `d`:

- Encrypt: pick nonce `r`; `R_hat = r·G`; `R = r·Y`; `R_x = x_coordinate(R) mod n`;
  `s_hat = r^-1 · (d + R_x · x) mod n`. The adaptor signature is `(R, R_hat, s_hat, proof)` where
  `proof` is a discrete log equality proof that `R_hat` and `R` share the exponent `r` over bases
  `G` and `Y`.
- Verify: the proof is valid for `(R_hat, Y, R)`, and
  `(s_hat^-1 · d)·G + (s_hat^-1 · R_x)·X == R_hat`.
- Decrypt with `y`: `s = s_hat · y^-1 mod n`; if `s > n/2` replace `s` with `n - s`. The result
  `(R_x, s)` is an ordinary ECDSA signature valid for `X` on `d`.
- Recover from a published signature `(r', s')` and the adaptor signature: require `r' == R_x`;
  compute `y' = s'^-1 · s_hat mod n`; if `y'·G == Y` the secret is `y'`; if `-(y'·G) == Y` the
  secret is `n - y'`; otherwise recovery fails.

The byte encoding of an adaptor signature on the wire and the exact transcript of its equality
proof are defined in SET-14 (byte layout) and XMR-48 (transcript). See BTC-99 (U3).

**BTC-9 [safety]** No timelock is enforced by script. Every timelock in this protocol exists only
because the presigned transaction carries a relative lock in its input sequence number and both
signatures commit to it (`SIGHASH_ALL`). The taker MUST NOT produce a signature with `b` for any
transaction that is not byte-for-byte one of the templates in section 3, and MUST verify every
template field itself rather than accept a transaction or digest supplied by the maker.

## 2. Lock transaction

**BTC-10 [taker]** The lock transaction is built, funded, signed and broadcast by the taker alone.
It MUST contain exactly one output paying the shared script, with value exactly `L`. It MUST have at
most 5 outputs in total. The shared output may be at any index; the reference taker places it at
index 0 and places change, if any, last. The lock outpoint used by all later transactions is
`(lock_txid, v)` where `v` is the index of the shared output.

**BTC-11 [taker]** Lock inputs MUST satisfy all of:

- between 1 and 25 inputs (the cap is shared policy: the reference taker selects at most its 25
  largest spendable outputs, and the maker rejects more than 25);
- every input spends a native P2WPKH output (`00 14 <20 bytes>`) whose key the taker controls;
- no outpoint appears twice;
- every spent output exists and is unspent, confirmed or in the mempool, as seen by the maker's
  chain backend, with exactly the script and value the taker declares.

**BTC-12 [taker]** In setup the taker sends the lock transaction as a BIP 174 (version 0) PSBT
together with one ownership proof per input (SET). The PSBT MUST contain the unsigned transaction
with empty script signatures and empty witnesses, one input map per input and one output map per
output, and for every input the witness UTXO (value and script of the spent output). No other PSBT
field is needed; the maker discards everything else. The PSBT reduced to those fields MUST serialize
to at most 10,000 bytes. The reference taker strips its PSBT to exactly these fields before sending.

**BTC-13 [taker]** Version, lock time and input sequence numbers of the lock transaction are the
taker's choice; the maker does not check them. The transaction MUST be valid for broadcast
immediately. The taker SHOULD use version 2. The reference taker leaves these to its wallet
library; see BTC-99 (U1).

**BTC-14 [taker]** The lock fee is an absolute amount chosen by the taker before setup:
`lock_fee = sum(input values) - sum(output values)`. It is not part of the negotiated fee schedule
of section 7. The maker enforces only a floor (BTC-70). The taker SHOULD pay at least its own
next-block estimate for the signed size.

**BTC-15 [taker]** The reference taker sends change to the same address it declares as its refund
address. This is a wallet choice, not a protocol rule.

**BTC-16 [maker-observed]** Before signing anything, the maker checks the lock PSBT in this order
and rejects the setup on any failure:

1. at most 25 inputs (a dedicated error reports the count and the limit);
2. input map count equals input count, output map count equals output count, at most 5 outputs,
   empty script signatures and witnesses, reduced PSBT at most 10,000 bytes;
3. exactly one ownership proof per input;
4. every input has a witness UTXO and inputs are worth at least the outputs;
5. the lock fee meets the floor of BTC-70;
6. no duplicate outpoints, exactly one output with the shared script, and its value equals the
   agreed BTC amount;
7. every witness UTXO script is P2WPKH and its ownership proof verifies (SET);
8. every spent output is found unspent (confirmed or mempool) with the declared value, within a 45
   second deadline; an inconclusive check yields a retryable error, a failed one a final error;
9. no input is also an input of another of the maker's swaps whose lock is still pending and was
   recorded in the last 12 hours.

**BTC-17 [safety]** Every presigned transaction commits to the lock transaction id. The taker MUST
sign and broadcast exactly the unsigned transaction it sent in setup and MUST verify that the id of
the signed transaction equals the id used to build the templates. The taker MUST NOT replace, bump
by replacement, or rebuild the lock transaction after setup. If a different transaction paying the
shared script ever confirms, none of the presigned transactions apply to it and the funds can be
recovered only with the maker's cooperation. Fee bumping the lock, if needed, MUST be done by
spending its change output (child pays for parent).

**BTC-18 [safety]** The taker MUST NOT broadcast the lock transaction before all of the following
hold: the maker's cancel signature and refund signatures are verified (BTC-36), the taker has
durably stored everything needed to cancel and refund (BTC-34), and the maker has confirmed that it
persisted the swap (SET). The reference taker also refuses to broadcast later than half of the
maker's mempool timeout (BTC-19) after that confirmation, and records durably that a broadcast was
attempted before the first attempt, after which the swap is no longer treated as abortable.

**BTC-19 [maker-observed]** After persisting the swap the maker waits for the lock transaction to
appear (mempool or chain) for at most the lock mempool timeout, then abandons the swap. Once seen,
it waits for the lock to reach its finality depth for at most the lock confirmation timeout; on
expiry it attempts an early refund (BTC-25, BTC-62). Values are in BTC-49.

**BTC-20 [taker]** The lock transaction MAY carry extra taker-owned outputs within the 5-output
limit. The reference taker has an optional, off by default, encrypted on-chain backup feature that
adds one such output at index 1 and later spends it entirely as fee into a data-carrying output.
It is invisible to the maker and is not required for interoperability. This specification does not
cover it.

## 3. Presigned transactions

**BTC-21 [taker]** Every transaction in this section has exactly one input and lock time 0. The
input's script signature is empty and its witness follows BTC-7. Version, input, sequence and
outputs are fixed by the following table. Sequence values are the raw 32-bit field.

| Transaction | Version | Input | Sequence | Outputs in order (script: value) |
| --- | --- | --- | --- | --- |
| Cancel | 3 | lock : `v` | `T_cancel` | shared script: `L - base` |
| Redeem | 2 | lock : `v` | `0xFFFFFFFF` | maker redeem address: `L - redeem_fee` |
| Early refund | 2 | lock : `v` | `0xFFFFFFFF` | taker refund address: `L - base` |
| Punish | 2 | cancel : 0 | `T_punish` | maker punish address: `L - 2·base` |
| Full refund | 3 | cancel : 0 | `1` | taker refund address: `L - 2·base` |
| Partial refund | 3 | cancel : 0 | `1` | taker refund address: `L - D - 2·base`; shared script: `D` |
| Reclaim | 2 | partial refund : 1 | `T_reclaim` | taker refund address: `D - base` |
| Withhold | 2 | partial refund : 1 | `0xFFFFFFFF` | shared script: `D - base` |
| Mercy | 2 | withhold : 0 | `0xFFFFFFFF` | taker refund address: `D - 2·base` |

The value spent, used as the amount in BTC-5, is: `L` for cancel, redeem and early refund;
`L - base` for punish and both refunds; `D` for reclaim and withhold; `D - base` for mercy.

**BTC-22 [taker]** Cancel. Purpose: move the locked coins into the refund or punish stage after
the swap has timed out. Either party can complete and broadcast it once the lock has at least
`T_cancel` confirmations, because each holds the other's plain signature. Both signatures are
plain. It has no fee-bearing output other than the shared output and cannot be fee-bumped (BTC-45).

**BTC-23 [taker]** Redeem. Purpose: the maker takes the BTC on the happy path. Only the maker can
broadcast it, and only after receiving the taker's adaptor signature. The maker's signature is
plain. The taker's signature is the taker's adaptor signature under `S_a`, decrypted by the maker
with `s_a`; publishing it reveals `s_a` to the taker (section 8). It has no timelock: it is valid
whenever the lock output is unspent.

**BTC-24 [taker]** Punish. Purpose: the maker takes the BTC when the taker did not refund in time.
Only the maker can broadcast it, once the cancel transaction has at least `T_punish` confirmations
and the cancel output is still unspent. Both signatures are plain. It reveals nothing.

**BTC-25 [taker]** Early refund. Purpose: the maker returns the BTC to the taker before the cancel
timelock, when the maker cannot or will not lock Monero. Only the maker can broadcast it (the
taker never receives the maker's signature for it). Both signatures are plain. It reveals nothing.
It is valid whenever the lock output is unspent, including while the lock is unconfirmed.

**BTC-26 [taker]** Full refund. Purpose: the taker recovers `L - 2·base` when `D = 0`. Only the
taker can broadcast it. The taker's signature is plain. The maker's signature is the maker's
adaptor signature under `S_b`, decrypted by the taker with `s_b`; publishing it reveals `s_b` to
the maker (section 8). It is valid once the cancel transaction has at least 1 confirmation.

**BTC-27 [taker]** Partial refund. Purpose: when `D > 0`, the taker recovers `L - D - 2·base`
immediately and parks `D` in a new shared output at index 1. Signatures and secret disclosure are
as for the full refund: the maker's signature is an adaptor signature under `S_b`. It is valid once
the cancel transaction has at least 1 confirmation.

**BTC-28 [taker]** Reclaim. Purpose: the taker recovers the deposit after the partial refund.
Both signatures are plain and both parties hold the other's signature after setup, so either can
broadcast it; in practice the taker does. It is valid once the partial refund has at least
`T_reclaim` confirmations and the deposit output is unspent.

**BTC-29 [taker]** Withhold. Purpose: the maker denies the taker the deposit by moving it to a
fresh shared output before the reclaim becomes valid. Only the maker can broadcast it. Both
signatures are plain. It has no relative timelock.

**BTC-30 [taker]** Mercy. Purpose: the maker voluntarily returns a withheld deposit to the taker's
refund address. Only the maker can broadcast it. Both signatures are plain.

**BTC-31 [taker]** Which transactions exist depends on `D`:

- `D = 0`: cancel, redeem, early refund, punish, full refund. Partial refund, reclaim, withhold
  and mercy do not exist and no signatures are exchanged for them.
- `D > 0`: cancel, redeem, early refund, punish, partial refund, reclaim, withhold, mercy. The
  full refund template is still defined and counted in the fee schedule (SET-35), and a taker
  that receives a valid full refund signature uses it (SET-53, SET-54), but a 5.0.4 maker does
  not sign the full refund when `D > 0`, so the taker has no path that returns `D` without waiting
  for `T_reclaim` and winning the race against withhold.

**BTC-32 [taker]** All transaction ids in the graph are determined at setup. All inputs are segwit,
so ids do not depend on witnesses. The taker MUST compute and store the ids of every transaction of
BTC-21 that exists for the swap, and identify each on chain by id.

**BTC-33 [maker-observed]** Swaps created before 5.0.1 use a legacy format: cancel and refunds are
version 2 and the refund sequence is `0xFFFFFFFF`. A 5.0.4 maker uses the format of BTC-21 for
every new swap and there is no negotiation of the format. A new taker MUST use BTC-21 only.

## 4. Signatures exchanged and custody

**BTC-34 [taker]** Before broadcasting the lock the taker MUST durably store: `b`, `s_b`, `A`,
`S_a`, the lock transaction and its shared output index, `L`, `D`, `base`, `redeem_fee`, the three
timelocks, the refund, redeem and punish addresses, the maker's cancel signature, the maker's
refund adaptor signature (full or partial), and when `D > 0` the maker's reclaim signature.

**BTC-35 [maker-observed]** After validating the lock PSBT the maker sends (SET, third message):

- its plain signature on cancel, always;
- when `D = 0`: its adaptor signature on the full refund under `S_b`, and nothing for the partial
  path;
- when `D > 0`: its adaptor signature on the partial refund under `S_b` and its plain signature on
  reclaim, and nothing for the full refund.

**BTC-36 [safety]** The taker MUST rebuild every template locally from its own values and verify:

1. the cancel signature against `A` and the cancel digest;
2. if a full refund adaptor signature is present: it verifies (BTC-8) for signing key `A`,
   encryption point `s_b·G` computed by the taker from its own `s_b`, and the full refund digest;
3. otherwise both a partial refund adaptor signature and a reclaim signature MUST be present: the
   former verifies for `A`, `s_b·G` and the partial refund digest; the latter verifies against `A`
   and the reclaim digest;
4. if neither case holds, abort.

The reference taker, when a full refund adaptor signature is present, uses the full refund and
ignores any partial path signatures. The taker MUST abort setup on any failure and MUST NOT lock.

**BTC-37 [taker]** The taker then sends (SET, fourth message) its plain signatures with `b` on:
cancel, punish and early refund, always; and when `D > 0` also on reclaim, withhold and mercy.
When `D = 0` the three deposit signatures are absent.

**BTC-38 [maker-observed]** The maker verifies each of those signatures against `B` and its own
locally built templates, and rejects the setup if any required signature is missing or invalid.
When `D = 0` it ignores deposit signatures.

**BTC-39 [taker]** After the Monero lock is confirmed to the depth required by XMR, the taker
produces its adaptor signature with `b` on the redeem digest under encryption point `S_a` and
delivers it to the maker (transport in NET and FSM). The maker verifies it for `B`, `s_a·G` and the
redeem digest before use.

**BTC-40 [taker]** Custody after setup and after the adaptor signature is delivered:

| Transaction | Taker holds from maker | Maker holds from taker | Who can broadcast |
| --- | --- | --- | --- |
| Cancel | plain signature | plain signature | either |
| Redeem | nothing | adaptor signature under `S_a` (after BTC-39) | maker |
| Early refund | nothing | plain signature | maker |
| Punish | nothing | plain signature | maker |
| Full refund (`D = 0`) | adaptor signature under `S_b` | nothing | taker |
| Partial refund (`D > 0`) | adaptor signature under `S_b` | nothing | taker |
| Reclaim (`D > 0`) | plain signature | plain signature | either |
| Withhold (`D > 0`) | nothing | plain signature | maker |
| Mercy (`D > 0`) | nothing | plain signature | maker |

**BTC-41 [safety]** The taker MUST persist the exact adaptor signature it produced for redeem (at
least `R_x` and `s_hat`), or be able to regenerate it bit-for-bit. Recovery of `s_a` (BTC-76)
needs that exact value. The reference taker regenerates it on demand, which works only because its
adaptor nonce is a deterministic function of the signing key, the encryption point and the digest.
An implementation with randomized nonces that does not store the adaptor signature cannot recover
`s_a` and loses the swap.

## 5. Anti-pinning structure and fee bumping

**BTC-42 [taker]** The 5.0.1 change adds no anchor outputs, no separate fee outputs, and does not
rely on the CPFP carve-out. It consists of four coupled rules:

1. cancel, full refund and partial refund are version 3 transactions (TRUC, BIP 431 policy);
2. the refund transactions carry a one-block relative lock (sequence `1`) on the cancel output, so
   a refund cannot enter a mempool, or a block, until the cancel transaction is confirmed;
3. every presigned transaction other than redeem pays the same fee `base`, derived by both parties
   from one agreed rate (section 7);
4. redeem pays at least twice `base` (`m >= 200`).

**BTC-43 [maker-observed]** The intended properties, which the taker relies on or must tolerate:

- an unconfirmed cancel has no spendable-in-mempool descendant, so its fee cannot be raised by a
  child and nothing can be attached to it;
- redeem can replace an unconfirmed cancel under replace-by-fee rules, because it pays at least
  `base` more in absolute fee and a higher fee rate;
- cancel cannot replace an unconfirmed redeem, because it pays less;
- withhold (version 2) cannot be relayed as a child of an unconfirmed partial refund (version 3).

**BTC-44 [taker]** The taker MUST NOT broadcast a refund before the cancel transaction has at
least 1 confirmation; nodes reject it as not final. After cancel confirms the taker broadcasts the
refund and re-broadcasts it whenever it is no longer known to the network (BTC-88).

**BTC-45 [taker]** Fee bumping available to the taker in 5.0.4 terms:

| Transaction | Can the taker bump it? |
| --- | --- |
| Lock | Yes, by spending its change output. Never by replacement (BTC-17). |
| Cancel | No. No party can. The fee is fixed at `base` at setup. |
| Full refund, partial refund | Only by a child that spends the refund-address output. Under TRUC policy that child must itself be version 3, at most 1,000 virtual bytes, and the only unconfirmed descendant. |
| Reclaim, mercy, early refund | By an ordinary child spending the refund-address output. |

The reference taker implements none of these bumps. See BTC-99 (U5).

**BTC-46 [safety]** The taker's wallet MUST NOT spend an output of an unconfirmed version 3
transaction in a non-version-3 transaction: standard nodes reject such a child. The reference
wallet excludes outputs of unconfirmed version 3 transactions from coin selection altogether.

**BTC-47 [safety]** Version 3 transactions are standard only on nodes that implement TRUC policy.
The taker SHOULD verify that its broadcast path accepts version 3 transactions before locking, and
SHOULD broadcast cancel and refund through more than one independent path.

**BTC-48 [safety]** Because redeem can replace an unconfirmed cancel, the taker MUST keep looking
for the redeem transaction (by id, in mempool and chain) after broadcasting cancel and until cancel
is confirmed, and MUST switch to the redeem path (section 8) if redeem appears.

## 6. Timelocks and timeline

**BTC-49 [taker]** Constants by network in 5.0.4:

| Parameter | Mainnet | Testnet | Regtest |
| --- | --- | --- | --- |
| `T_cancel` (blocks) | 30 | 42 | 106 |
| `T_punish` (blocks) | 144 | 72 | 50 |
| `T_reclaim` (blocks) | 2 | 2 | 5 |
| Bitcoin finality depth (confirmations) | 1 | 1 | 1 |
| Maker lock mempool timeout | 10 min | 10 min | 30 s |
| Maker lock confirmation timeout | 2 h | 1 h | 5 min |
| Maker redeem safety margin (blocks) | 12 | 12 | 12 |
| Assumed average block time | 10 min | 10 min | 5 s |

A maker operator can override the finality depth in its configuration; the other values are
compiled in.

**BTC-50 [safety]** The timelocks are not transmitted in setup. Each side uses its own compiled
constants for the network, and a mismatch surfaces only as a signature that fails to verify. The
taker MUST use exactly the values of BTC-49 for the maker's network and version, and MUST treat a
signature verification failure in setup as final.

**BTC-51 [taker]** Timelocks are BIP 68 relative locks in blocks: the sequence field holds the
block count directly, with the disable flag (bit 31) and the time-type flag (bit 22) clear. For
example `T_cancel = 30` is serialized as `1e 00 00 00`. A transaction with relative lock `T` on a
parent mined at height `h` can be mined at height `h + T` or later, and is accepted by mempools
once the parent has at least `T` confirmations.

**BTC-52 [taker]** A timelock `T` on transaction `X` is expired when `conf(X) >= T`. An
unconfirmed or unseen `X` has `T` blocks left; a confirmed one has `max(0, T - conf(X))`.

**BTC-53 [taker]** The current stage of a swap is evaluated in this order, first match wins:

1. `conf(cancel) >= T_punish`: punish stage (the punish timelock has expired; this does not mean
   punish was published);
2. `D > 0` and `conf(partial refund) >= T_reclaim`: reclaim stage;
3. `D > 0` and `conf(partial refund) >= 1`: waiting for reclaim, with `T_reclaim - conf` left;
4. `conf(lock) >= T_cancel`: cancel stage, with `T_punish - conf(cancel)` left;
5. otherwise: no timelock expired, with `T_cancel - conf(lock)` left.

**BTC-54 [taker]** Timeline, with `h_L`, `h_C`, `h_P` the heights at which lock, cancel and
partial refund are mined:

| Window | Taker can | Maker can |
| --- | --- | --- |
| Lock unconfirmed | wait | early refund |
| `1 <= conf(lock) < T_cancel` | deliver the redeem adaptor signature once XMR is confirmed | lock XMR; redeem after receiving the adaptor signature; early refund before locking XMR |
| `conf(lock) >= T_cancel` (cancel can be mined from `h_L + T_cancel`) | broadcast cancel | broadcast cancel; redeem and early refund remain valid until the lock output is spent |
| blocks `h_C + 1` to `h_C + T_punish - 1` | refund (full or partial) | nothing on the cancel output |
| blocks from `h_C + T_punish` | refund, if still unspent | punish, if still unspent |
| blocks from `h_P + 1` (`D > 0`) | nothing on the deposit | withhold |
| blocks from `h_P + T_reclaim` (`D > 0`) | reclaim, if still unspent | withhold, if still unspent |
| after withhold | nothing | mercy, at any time, at the maker's discretion |

On mainnet this is roughly 5 hours until cancel, then a 24 hour refund window, and a one block
(about 10 minute) head start for withhold over reclaim.

**BTC-55 [maker-observed]** A reference maker does not broadcast redeem when fewer than 12 blocks
remain before the cancel timelock expires (on mainnet, once the lock has more than 18
confirmations); it then waits for the timelock, cancels, and expects a refund. This is maker policy
only. A maker operator command can publish redeem without this margin, and nothing in the
transaction prevents redeem at any time before the lock output is spent. The taker MUST NOT assume
the margin.

**BTC-56 [maker-observed]** Once the cancel timelock expires in a state where the maker has locked
Monero, the maker broadcasts cancel itself if it is not already known, retrying indefinitely. A
maker that never locked Monero abandons the swap instead and leaves cancel to the taker.

**BTC-57 [safety]** The taker's refund MUST be confirmed before height `h_C + T_punish`. The taker
MUST begin the cancel and refund sequence as soon as the cancel timelock expires, MUST NOT depend
on being online only near the deadline, and SHOULD treat an unconfirmed refund with fewer than a
conservative number of blocks left (we suggest 36 on mainnet) as an emergency that warrants a fee
bump (BTC-45). A refund that is broadcast but not confirmed has already revealed `s_b`.

**BTC-58 [taker]** After the punish timelock has expired the taker MUST still attempt to refund
unless the punish transaction is confirmed. The reference taker stops as soon as it finds the
punish transaction by id, including in the mempool, and then attempts the cooperative Monero
redeem of XMR and FSM.

**BTC-59 [maker-observed]** Before punishing, a reference maker looks for the full or partial
refund by id, in mempool or chain, and if found extracts `s_b` and refunds its Monero instead. It
retries punish at intervals of up to 5 minutes until it is final.

**BTC-60 [maker-observed]** Deposit handling by a reference maker: it publishes withhold only
after its own Monero refund transaction has one confirmation, and only if its operator policy says
so (a per-swap instruction or a standing "always withhold" setting). Mercy is published only on
explicit operator action. A modified maker can publish withhold as soon as the partial refund
exists; consensus even allows both in the same block.

**BTC-61 [safety]** The deposit `D` is at the maker's discretion: the maker can always win the
withhold race. The taker MUST treat `D` as an amount it may lose on any refund, MUST enforce
`D <= L/5`, and SHOULD enforce the deposit ratio it accepted in the quote (NET, SET).

**BTC-62 [maker-observed]** A reference maker attempts an early refund when the lock does not
confirm within the lock confirmation timeout, or when it fails to prepare or construct its Monero
lock within its retry window while its side of the shared Monero wallet is provably empty. It
retries the broadcast with backoff for up to 6 hours and stops if it sees the cancel transaction.
The taker MUST watch for the early refund by id from the moment the lock is broadcast until the
lock output is spent, and treat its confirmation as a completed refund of `L - base`.

**BTC-63 [taker]** If the early refund is seen but unconfirmed when the cancel timelock expires,
the reference taker does not broadcast cancel while the early refund is still visible by id; it
keeps waiting for the early refund to confirm. Cancel and early refund conflict and pay the same
fee, so neither can replace the other in a mempool. Our taker SHOULD bump a stuck early refund by
spending its refund-address output, MUST proceed to cancel if the early refund disappears, and
MUST handle a rejected cancel broadcast in this situation without treating it as fatal.

## 7. Fees

**BTC-64 [taker]** Fee model. The maker proposes one fee rate `P` and one redeem multiplier `m` in
its setup message (SET), together with `D` and its redeem and punish addresses. Both sides then
compute the same two amounts, `base` and `redeem_fee`, from data both already hold. There are no
per-transaction fee fields. The taker proposes no fee for the presigned transactions; its only
lever is to reject the proposal.

**BTC-65 [maker-observed]** `P` is an integer in sat per 1,000 virtual bytes. A reference maker
computes it as `ceil(E_maker · k)` where `E_maker` is its own estimate (BTC-71) raised to at least
1,000, and `k` is its configured rate multiplier, between 1.0 and 3.0, default 1.0. `m` is its
configured redeem multiplier, a decimal with exactly two fraction digits between 2.00 and 4.00,
default 2.50, sent as integer hundredths.

**BTC-66 [taker]** Both sides compute `max_vsize` as the largest virtual size among the templates
that exist for the swap (BTC-31), each measured with a worst-case witness of two 73-byte
signatures and the 70-byte script, rounded up to whole virtual bytes. With output scripts shorter
than 253 bytes this is, for one transaction:

`vsize = 107 + sum over outputs of (9 + output_script_length)`

and therefore:

- `D = 0`: `max_vsize = 116 + max(34, len(redeem), len(refund), len(punish))`, which is 150 for
  every address type whose script is at most 34 bytes;
- `D > 0`: `max_vsize = max(159 + len(refund), 116 + max(34, len(redeem), len(punish)))`, which is
  181 for a P2WPKH refund address and 193 for a P2WSH or P2TR refund address.

Here `len` is the length in bytes of the address's output script. The lock transaction is excluded.

**BTC-67 [taker]** Fee amounts:

- `base = ceil(P · max_vsize / 1000)`
- `redeem_fee = ceil(base · m / 100)`

The rounding of `base` happens once, before the multiplier is applied. Redeem pays `redeem_fee`.
Cancel, punish, early refund, full refund, partial refund, reclaim, withhold and mercy each pay
`base`. Check values: `P = 1250`, `max_vsize = 181` gives `base = 227`; `P = 1001`,
`max_vsize = 181`, `m = 200` gives `base = 182`, `redeem_fee = 364`; `base = 101`, `m = 230` gives
`redeem_fee = 233`.

**BTC-68 [safety]** The taker derives local limits from its own estimate `E_taker` (BTC-71,
raised to at least 1,000 sat/kvB) and `L`:

- `min_rate = max(ceil(E_taker / 2), 1000)`
- `max_rate = 3 · E_taker`
- `max_path_fee = min(100000, floor(L / 3))`

A reference maker applies the same formulas to its own proposed rate, so its own proposal always
passes its own rate check.

**BTC-69 [safety]** The taker MUST validate the maker's proposal with all of the following, and
abort setup on any failure. A reference maker runs the same checks on its side with the taker's
refund address.

1. `5 · D <= L` (deposit ratio at most 0.2), and `L > 0`.
2. `P > 0` and `min_rate <= P <= max_rate`.
3. `200 <= m <= 400`.
4. `L` is at most 21,000,000 BTC and `D <= L`.
5. Path budget: `max(base · k_path, redeem_fee) <= max_path_fee`, where `k_path = 2` when `D = 0`
   (cancel then refund) and `k_path = 4` when `D > 0` (cancel, partial refund, withhold, mercy).
6. Funding and dust, each value also strictly positive:
   - `L >= dust(shared script)`;
   - `L - redeem_fee >= dust(redeem script)`;
   - `L - base >= dust(refund script)` (early refund);
   - `L - base >= dust(shared script)` (cancel output);
   - `L - 2·base >= dust(punish script)`;
   - `L - 2·base >= dust(refund script)`;
   - when `D > 0`: `D >= max(base + dust(shared script), 2·base + dust(refund script))`, and
     `L - D - 2·base >= dust(refund script)`.

Check value: with P2WPKH addresses and `P = 1000`, the smallest accepted deposit is
`2·181 + 294 = 656` sat.

**BTC-70 [maker-observed]** Lock fee floor. The maker computes the worst-case signed size of the
lock transaction assuming every input is P2WPKH with a 72-byte signature:

`W = 4 · (10 + sum over outputs of (9 + output_script_length)) + 272 · inputs + 2` weight units,
`vb = ceil(W / 4)`.

With `r` the maker's own unscaled estimate rounded up to whole sat per virtual byte and at least 1:
`rec = r · vb`; then `estimate = ceil(L / 5)` if `rec > ceil(L / 5)`, else 1,000 if `rec < 1000`,
else 100,000 if `rec > 100000`, else `rec`. The lock is rejected unless
`lock_fee >= floor(estimate / 2)`. The check also fails if `L <= 546`. There is no upper bound.
Check values: 1 input and 1 shared output is 122 virtual bytes, so the floor is 610 sat at 10
sat/vB and 500 sat at 1 sat/vB; 25 inputs is 1,754 virtual bytes, floor 8,770 sat at 10 sat/vB.

**BTC-71 [taker]** Fee estimate sources are local policy, not protocol. The reference
implementation takes the maximum of: the Electrum server's fee estimate for its confirmation
target (default 1 block), an estimate from the Electrum mempool fee histogram, and where available
a public mempool fee API; then takes the maximum of that and the relay minimum reported by the
same sources. Results are cached for 2 minutes. The rate is converted to sat/kvB as four times the
rate in sat per 1,000 weight units.

**BTC-72 [safety]** The floor of 1,000 sat/kvB (1 sat/vB) applies to every proposed and accepted
rate regardless of the relay minimum at setup time, because presigned transactions may be
broadcast much later and cancel cannot be bumped. The taker MUST NOT accept a lower rate and
SHOULD set its own estimate conservatively for the full refund window, not for the next block
only.

**BTC-73 [safety]** All presigned fees are fixed at setup. There is no renegotiation and the
reference implementation performs no fee bumping. If fee rates rise during a swap: redeem (maker's
concern) pays `m/100` times `base`; cancel can be delayed indefinitely and cannot be helped;
refund can be helped only as in BTC-45. A delayed cancel delays the refund window rather than
shortening it, since `T_punish` counts from the cancel confirmation. A delayed refund shortens the
taker's margin (BTC-57).

**BTC-74 [maker-observed]** History of the maker options, for reading older makers' behavior:
4.5.3 added a maker option that scaled only the estimated redeem fee (default 1.0); 4.6.6 made
both parties reject a counterparty fee proposal too far from their own estimate; 5.0.1 removed
the redeem-only option (a maker whose configuration still contains it does not start) and replaced
it with the rate multiplier and the redeem base multiplier of BTC-65, and made all presigned fees
deterministic as in BTC-66 and BTC-67. A taker interoperating with 5.0.4 implements only the 5.0.1
scheme.

**BTC-75 [taker]** For reference, the actual maximum weights with real signatures (72 bytes each
including the sighash byte) are: 596 weight units for cancel and withhold, 548 for redeem, punish,
early refund, full refund, reclaim and mercy with a P2WPKH destination, and 720 for a partial
refund with a P2WPKH destination. These are not used for fee computation in 5.0.4; BTC-66 is.

## 8. Secret extraction

**BTC-76 [taker]** Learning `s_a` from redeem. When the transaction whose id equals the locally
computed redeem id is seen (mempool or chain), the taker:

1. fetches the full transaction with witness data and checks that its id matches;
2. takes the witness of its only input and finds, among the first two items, a signature that
   verifies for `B` on the redeem digest (strip the final sighash byte, parse DER);
3. applies recovery (BTC-8) with that signature, its own stored redeem adaptor signature, and
   `Y = S_a`;
4. requires the recovered scalar `y` to satisfy `y·G == S_a`;
5. converts `y` to the Monero scalar as defined in XMR.

The reference taker relies on the cross-curve proof for the Monero-side match; our taker SHOULD
also check that the converted scalar matches the maker's Monero public share before use. The
reference taker acts as soon as redeem is seen in the mempool; it does not wait for a confirmation
before proceeding to the Monero side.

**BTC-77 [safety]** A robust implementation MUST, in step 2 of BTC-76:

- accept the taker-key signature at witness index 0 or 1;
- accept it with either `s` parity (low or high); the negation ambiguity is resolved by the
  `±` check in recovery;
- not require the other witness signature to parse, to be low-S, or to carry any particular
  sighash byte (the reference implementation fails the whole extraction if either item does not
  parse as DER, which is stricter than necessary);
- never index into an empty or one-byte witness item (the reference implementation strips the
  last byte without a length check);
- require exactly one input and reject any candidate whose id differs.

**BTC-78 [safety]** In a redeem transaction the maker controls: its own signature (value,
encoding, sighash byte, `s` parity), and the `s` parity of the taker-key signature. Third parties
and chain data sources control the same and additionally can serve a transaction with the correct
id and an arbitrary or stripped witness, because the id does not commit to the witness. The taker
MUST treat every witness byte as untrusted input and derive nothing from it except the one
signature that verifies for `B` on the expected digest. Everything else that matters (inputs,
outputs, sequence, lock time) is fixed by the taker's own `SIGHASH_ALL` signature and by the id.

**BTC-79 [safety]** A failure to extract `s_a` from a candidate (missing witness, unparseable
item, no signature valid for `B`) MUST NOT block or delay the cancel and refund path. The taker
MUST fall back to other sources for the transaction, and MUST decide between the redeem path and
the cancel path on whether the lock outpoint is actually spent by the redeem id on chain, not on
whether some source returned a transaction with that id.

**BTC-80 [maker-observed]** Learning `s_b` from a refund. When the maker sees the full or partial
refund by id (mempool or chain) it takes the witness of the only input, finds among the first two
items the signature that verifies for `A` on the refund digest, regenerates its own refund adaptor
signature, and recovers `s_b` as in BTC-8 with `Y = S_b`. It then refunds its Monero (XMR).

**BTC-81 [taker]** To be extractable and relayable, the taker's refund (full or partial) MUST have
exactly the witness of BTC-7, with: the maker-key signature equal to the maker's adaptor signature
decrypted with `s_b` and normalized to low-S, DER encoded, sighash byte `01`; and the taker's own
plain low-S signature with sighash byte `01`. The taker MUST verify the decrypted signature against
`A` and the refund digest before broadcasting.

**BTC-82 [safety]** Broadcasting a refund reveals `s_b` to anyone who sees the transaction, even
if it never confirms. The taker MUST NOT hand a signed refund to any party or service before it is
satisfied that the cancel transaction is confirmed on the best chain. Because a maker that holds
the redeem adaptor signature could still redeem if the cancel block were reorganized away, the
taker SHOULD wait for more than one confirmation of cancel before revealing the refund when it has
already delivered the redeem adaptor signature, and SHOULD establish the cancel depth from sources
it does not share with the maker. The reference taker waits for 1 confirmation.

## 9. Monitoring, confirmations, reorganizations, rebroadcast

**BTC-83 [taker]** The reference implementation watches transactions as pairs of (transaction id,
one output script). It asks Electrum servers for the history of the script and looks for the id in
it. The script watched per transaction is:

| Transaction | Script watched |
| --- | --- |
| Lock, cancel, withhold | shared script |
| Redeem | maker redeem address script |
| Punish | maker punish address script |
| Early refund, full refund, partial refund, reclaim, mercy | taker refund address script |

**BTC-84 [taker]** Status from a script history: no entry for the id means unseen; an entry with
height zero or negative means in mempool; an entry with positive height `h` means confirmed with
`conf = tip - h + 1`, where a tip below `h` is treated as `h` (1 confirmation). The tip is the
height from the block header subscription and is only ever moved forward. With several servers,
histories are merged and for each id the entry with the greatest height is used; one successful
server is enough.

**BTC-85 [taker]** Each watched pair is re-evaluated every 5 seconds, while the underlying
histories are refreshed at most once per sync interval (one tenth of the average block time, at
least 1 second: 60 seconds on mainnet) unless a caller forces a refresh. Watches with no listener
are dropped after 4 minutes.

**BTC-86 [taker]** Lookups by id fetch the raw transaction and accept the first response whose id
matches. Absence is concluded only when a quorum of servers, or every reachable server, reports
"not found". The redeem, cancel, early refund and punish transactions are additionally looked up by
id at decision points: before cancelling, after cancelling, and for redeem every 120 seconds while
waiting. The taker SHOULD rely on id lookups and on whether an outpoint is spent, and SHOULD NOT
rely on script history alone for scripts chosen by the maker.

**BTC-87 [taker]** Finality on the Bitcoin side is 1 confirmation on every network (BTC-49). The
reference taker uses it for: cancel before refund, refund and early refund completion, partial
refund before the reclaim wait, reclaim, withhold and mercy. It does not itself wait for lock
finality; the maker does, before locking Monero. Punish is considered done by the maker at
finality.

**BTC-88 [taker]** Broadcast and rebroadcast as implemented:

- "ensure broadcast" first checks the status; if already in mempool or confirmed it only watches,
  otherwise it submits to all configured servers and succeeds if at least one accepts;
- lock: retried for up to 5 minutes;
- cancel: check for redeem, early refund and cancel by id, then broadcast; retried indefinitely;
- full and partial refund: re-ensured every 60 seconds until final, which also re-broadcasts a
  refund dropped because a reorganization unconfirmed cancel;
- reclaim: broadcast once the partial refund has `T_reclaim` confirmations and withhold is unseen;
  the partial refund is re-broadcast first if it is no longer seen;
- maker redeem: retried with backoff until its safety margin closes; maker cancel: retried
  indefinitely; maker punish: retried every 5 minutes at most; maker early refund: up to 6 hours.

**BTC-89 [taker]** Reorganization handling in the reference implementation is limited to the
re-broadcasts of BTC-88 and to recomputing status on every poll. States are not rolled back when a
confirmed transaction becomes unconfirmed. Our taker SHOULD re-evaluate the stage (BTC-53) from
chain data whenever it resumes, SHOULD keep watching the lock outpoint for a competing spend until
the transaction that spent it is deeply confirmed, and MUST re-broadcast cancel, refund and reclaim
if they drop out of the chain.

**BTC-90 [safety]** Chain data sources are untrusted. A single source that misreports heights or
serves a fabricated transaction can otherwise delay the taker past the punish deadline or trigger
an early disclosure of `s_b`. The taker MUST NOT let one source's answer suppress the cancel and
refund path, SHOULD cross-check confirmations and spends across independent sources or verify
inclusion proofs against headers, and MUST apply BTC-79 and BTC-82.

## 10. Addresses, outputs and networks

**BTC-91 [taker]** Addresses travel in setup as address strings (SET). The reference
implementation parses them without checking the network prefix and without restricting the type:
any legacy (P2PKH, P2SH) or witness program address that parses is accepted for refund, redeem and
punish, and only its output script is used. There is no rule that these be P2WPKH.

**BTC-92 [safety]** The taker MUST derive the output scripts of the maker's redeem and punish
addresses with a standard address decoder, MUST use those exact scripts in the templates and in
BTC-66, and SHOULD reject addresses that are not on the swap's network or whose script is longer
than 34 bytes or is not one of P2WPKH, P2WSH, P2TR, P2PKH, P2SH. Rejecting before the lock is
always safe. For its own refund address the taker SHOULD use P2WPKH or P2TR from its own wallet
and MUST be able to spend it.

**BTC-93 [taker]** Dust thresholds follow the 3 sat per virtual byte dust relay rate:
`dust = 3 · (76 + len)` for witness program scripts and `dust = 3 · (157 + len)` for other
scripts, where `len` is the script length in bytes. That is 294 sat for P2WPKH, 330 for P2WSH and
P2TR, 546 for P2PKH and 540 for P2SH.

**BTC-94 [maker-observed]** A reference maker quotes only amounts for which the checks of BTC-69
pass under worst-case assumptions (a 34-byte script for size and a P2PKH script for dust), to
within 100 sat. A maker older than 5.0.4 may quote amounts that it then rejects in setup with a
"deposit too small" error; the taker treats that as an ordinary setup rejection.

**BTC-95 [taker]** The Bitcoin network is stated in the first setup request and the maker rejects
a mismatch (SET, NET). The taker's wallet MUST refuse to fund a lock whose shared address or
change address is not on its own network.

**BTC-96 [maker-observed]** The maker uses either fresh addresses from its own wallet for redeem
and punish, or one operator-configured external address for both. The taker MUST NOT assume the
two differ or that they are unused.

**BTC-97 [safety]** The taker's signed lock transaction SHOULD be checked once more before
broadcast: exactly one output with the shared script, value `L`, at the index used for the
templates; total outputs at most 5; fee equal to the intended lock fee.

## 11. Legacy and out of scope

**BTC-98 [taker]** Out of scope for this section and not needed by a new taker: the legacy
(pre-5.0.1) transaction format; the optional on-chain backup output (BTC-20); the cooperative
Monero redeem after punish (XMR, FSM); delivery of the redeem adaptor signature over the Monero
chain (XMR, NET).

## 12. Unknowns and vectors to capture

**BTC-99 [taker]** The following are not settled by reading the source alone. Each is stated as a
question with the regtest or mainnet vector that settles it.

| ID | Question | Vector that settles it |
| --- | --- | --- |
| U1 | Which version, lock time and input sequence does a reference taker's lock transaction carry (wallet library defaults; believed version 2, sequence `0xFFFFFFFD`, lock time at the current height)? Does a maker accept other choices, including lock time 0 and sequence `0xFFFFFFFE`? | Raw hex of one reference lock transaction; one setup against a reference maker with our own lock using version 2, lock time 0. |
| U2 | Byte-exact agreement of every template. | From one completed swap, one full refund swap (`D = 0`), one partial refund swap with reclaim, one with withhold then mercy, one early refund and one punish on regtest: `A`, `B`, `S_a`, `S_b`, all three addresses, `L`, `D`, `P`, `m`, the lock outpoint, and for every transaction its raw hex, id, BIP 143 digest and both signatures. |
| U3 | Exact byte encoding of the adaptor signature and the transcript (hash function, tags, point encodings, nonce derivation) of its equality proof, so that our adaptor signature verifies at the maker and the maker's verifies with us. | The maker's refund adaptor signature bytes with `A`, `S_b` and the digest; our redeem adaptor signature accepted by a reference maker; the recovered scalars for both. Cross-check with SET and XMR. |
| U4 | Does a reference maker's extraction of `s_b` succeed for a refund whose signatures we produced, including when our plain signature happens to be 70, 71 or 72 bytes? | The refund swaps of U2, observed through to the maker's Monero refund. |
| U5 | Do the nodes behind our broadcast path and common Electrum servers relay version 3 cancel and refund transactions, and accept a version 3 child of at most 1,000 virtual bytes spending the refund output while the refund is unconfirmed? Is a version 2 child rejected? | `testmempoolaccept` results on regtest and one mainnet-policy node for: cancel, refund before and after cancel confirms, a version 3 child, a version 2 child. |
| U6 | Does redeem replace an unconfirmed cancel, and is cancel rejected against an unconfirmed redeem, at `m = 200` and at the minimum rate, under the default policy of current nodes? | Regtest: broadcast cancel then redeem, and redeem then cancel, at `P = 1000`, `m = 200`; record acceptance and replacement. |
| U7 | Values of `max_vsize`, `base` and `redeem_fee` for each address type combination, including a legacy refund address and a witness version 1 redeem address. | A table computed by a reference build for P2WPKH, P2WSH, P2TR, P2PKH and P2SH in each role, for `D = 0` and `D > 0`, compared with BTC-66 and BTC-67. |
| U8 | The lock fee floor for multi-output locks and the exact rounding of the maker's estimate. | Setup attempts with lock fees one sat below and at the computed floor for 1, 2 and 25 inputs with and without change, against a maker with a pinned fee estimate. |
| U9 | Does a 5.0.4 maker on mainnet really use `T_punish = 144`? The 4.0.0 release notes describe a 72 block punish timelock while calling it 24 hours. | Setup against a mainnet 5.0.4 maker: our punish signature built with 144 is accepted; or the punish transaction of U2 on the relevant network. |
| U10 | How a reference maker reacts to a refund address or lock change of a non-P2WPKH type, and to addresses on another network. | Setup attempts with P2TR, P2WSH, P2PKH and P2SH refund addresses; record acceptance and resulting `max_vsize`. |
| U11 | Whether the maker's chain check of lock inputs accepts unconfirmed inputs in practice and how long after our funding transaction is broadcast. | Setup with a lock spending an output that is 0, 5 and 60 seconds old in the mempool. |
| U12 | Maker behavior when both redeem and cancel are valid: does an unmodified 5.0.4 maker ever broadcast redeem after its 12 block margin (for example after a restart or by operator command)? | Regtest: deliver the adaptor signature with 11 blocks left; then use the operator redeem command; record what is broadcast and when. |
| U13 | Timing of withhold relative to reclaim for a maker with the "always withhold" policy. | Regtest partial refund swap against such a maker: heights of partial refund, withhold and our reclaim attempt. |
