# Eigenswap taker specification, part 04: Monero side and cryptography

> Status: draft, extracted from eigenwallet core 5.0.4 · Updated 2026-11-16 · Applies to: Smirk eigenswap taker

This part specifies the key material, the two zero-knowledge constructions, the adaptor
signatures, and every rule the taker applies on the Monero chain. It is one of five parts.
The other parts are referenced by prefix only: NET (transport, discovery, quote wire format),
SET (setup handshake message order and encodings), BTC (Bitcoin transaction graph, sighashes),
FSM (taker state machine, post-setup protocols, Hermes, Apollo, recovery).

Roles: the taker ("Bob") pays BTC and receives XMR. The maker ("Alice") runs the `asb` daemon,
pays XMR and receives BTC.

Clause tags: `[taker]` is something the taker does, `[maker-observed]` is maker behavior the
taker can rely on or has to tolerate, `[safety]` is a check that protects taker funds.
MUST, SHOULD and MAY carry their usual meaning. "Informative" marks material that is not needed
for interoperability and is given only so test vectors can be reproduced.

## 1. Conventions and encodings

**XMR-1** [taker] This part covers a taker that interoperates with makers running eigenwallet
core 5.0.1 or later (the setup protocol changed incompatibly in 5.0.1; see SET). Everything
below is described as observed in 5.0.4.

**XMR-2** [taker] Two groups are used.

| Symbol | Meaning |
|---|---|
| `G_P` | secp256k1 base point |
| `n` | secp256k1 group order, `0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141` |
| `G_Q` | ed25519 base point (the Monero `G`) |
| `l` | order of the ed25519 prime-order subgroup, `2^252 + 27742317777372353535851937790883648493` |
| `8` | ed25519 cofactor. A point is "torsion-free" when `l * X` is the identity |
| `H_P` | second secp256k1 generator, defined in XMR-29 |
| `H_Q` | second ed25519 generator (the Monero Pedersen `H`), defined in XMR-29 |

Subscript or superscript `P` always means secp256k1, `Q` always means ed25519.

**XMR-3** [taker] Hash functions: `SHA256` is SHA-256. `keccak` is Keccak-256 as used by Monero
(original padding, not SHA3-256). `Hs(x)` is `keccak(x)` read as a little-endian integer and
reduced modulo `l`. `Hp(P)` is the Monero hash-to-point function used for key images.
`varint(i)` is the Monero variable-length integer (7 bits per byte, least significant group
first, high bit set on all but the last byte).

**XMR-4** [taker] Canonical byte encodings.

| Object | Encoding |
|---|---|
| secp256k1 scalar | 32 bytes, big-endian, value `< n` |
| secp256k1 point | 33 bytes, SEC1 compressed, first byte `0x02` or `0x03` |
| ed25519 scalar | 32 bytes, little-endian, value `< l` |
| ed25519 point | 32 bytes, compressed Edwards form (little-endian `y`, sign of `x` in the top bit) |
| ECDSA signature | 64 bytes, `R_x` (32, big-endian) followed by `s` (32, big-endian) |

A decoder MUST reject a secp256k1 scalar `>= n`, an ed25519 scalar `>= l`, and a point encoding
that is not on the curve. Unless a clause says otherwise, the secp256k1 identity is not a valid
point and the zero scalar is not a valid secret.

**XMR-5** [taker] Cross-curve integer mapping. A secret `x` shared between the curves is one
integer with `0 < x < 2^252`. Its secp256k1 encoding is the byte-reversal of its ed25519
encoding (big-endian versus little-endian of the same integer). Converting in either direction
MUST NOT change the integer. Because `2^252 < l < n`, no reduction occurs for an in-range value.

**XMR-6** [taker] Binary wire forms. Setup messages (SET) and the post-setup request-response
protocols (FSM) are CBOR, produced by serializers that report "not human readable". In that mode
the cryptographic values take the forms below. Encoders MUST emit exactly these forms and
decoders MUST accept them.

| Value | CBOR form |
|---|---|
| secp256k1 point (also the taker and maker Bitcoin keys `A`, `B`, `S_a^P`, `S_b^P`) | array of 33 unsigned integers, one per byte |
| secp256k1 scalar | array of 32 unsigned integers |
| ECDSA signature | array of 64 unsigned integers |
| adaptor signature (XMR-49) | array of 162 unsigned integers |
| ed25519 point inside a cross-curve proof | array of 32 unsigned integers |
| ed25519 scalar inside a cross-curve proof, and the scalar `s_a` in XMR-106 | array of 32 unsigned integers |
| 31-byte challenge inside a cross-curve proof | array of 31 unsigned integers |
| Monero public key share (`S_a^Q`, `S_b^Q` in setup messages) | map with the single text key `point` whose value is an array of 32 unsigned integers |
| Monero private key (`v_a`, `v_b`, the transaction key in XMR-60) | byte string of 32 bytes |
| swap identifier (UUID) | byte string of 16 bytes, in the UUID's standard big-endian field order |

"Array of N unsigned integers" is a definite-length CBOR array (major type 4) whose elements
are major type 0. A byte value of 24 or more therefore occupies two bytes on the wire. A byte
string in place of such an array, or an array in place of a byte string, is rejected by the
maker. Structures are CBOR maps keyed by field name. In human-readable serializers (JSON, used
in vectors and logs) the secp256k1 values and Monero private keys appear as lowercase hex
strings instead.

**XMR-7** [maker-observed] Provenance of the constructions, for locating public documentation
and vectors: the cross-curve proof is `sigma_fun` 0.7.0 (module for secp256k1 and ed25519
discrete log equality), the adaptor signatures and ECDSA are `ecdsa_fun` 0.10.0 on `secp256kfun`
0.10.0, ed25519 arithmetic in the proof is `curve25519-dalek-ng` 4.1.1, and Monero transaction
scanning and construction use `monero-oxide` (git revision `c8be5d3d`). These libraries are
permissively licensed and publicly documented, so their behavior can be studied directly.

## 2. Per-swap key material

**XMR-8** [taker] The taker holds these values per swap.

| Name | Kind | Origin | Shared with the maker |
|---|---|---|---|
| `swap_id` | UUID, 16 bytes | chosen by the taker, random (version 4) | yes, in the first setup message |
| `b` | secp256k1 secret, `B = b * G_P` | XMR-9 | `B` only |
| `s_b` | cross-curve secret, `S_b^P = s_b * G_P`, `S_b^Q = s_b * G_Q` | XMR-10 | both public points, plus a proof (section 4) |
| `v_b` | ed25519 scalar, the taker's view key share | XMR-11 | yes, the private scalar itself |
| proof randomness | scalars | fresh per proof | no |
| adaptor nonce | scalar | per adaptor signature (XMR-47) | no |

There is no other per-swap secret on the taker side. `b` signs every pre-signed Bitcoin
transaction of the swap (BTC). `s_b` is the taker's half of the Monero spend key and is also the
decryption key of the maker's refund adaptor signatures (XMR-45).

**XMR-9** [taker] `b` MUST be a uniformly random non-zero secp256k1 scalar that is used for one
swap only.

**XMR-10** [taker] `s_b` MUST be an integer with `0 < s_b < 2^252`, uniformly random, used for
one swap only. Values in `[2^252, l)` are valid ed25519 scalars but cannot be proven by the
construction in section 4. A taker that derives `s_b` by reduction modulo `l` MUST detect the
out-of-range case (probability about `2^-125`) and choose a different swap identifier or
resample. Upstream aborts in that case.

**XMR-11** [taker] `v_b` MUST be a uniformly random ed25519 scalar, fresh per swap, drawn from
the operating system random generator. Upstream draws 64 random bytes and reduces them modulo
`l`. `v_b` is never derived from the wallet seed.

**XMR-12** [maker-observed] Informative. Upstream root seed and scopes. The taker has a 32-byte
root seed. In the desktop application it is the 32-byte entropy of the Monero wallet's 25-word
mnemonic (English word list), in the legacy command line it is 32 random bytes kept in a PEM
file with the label `SEED`. Every purpose gets a sub-seed `SHA256(seed || scope)` where `scope`
is an ASCII string without terminator:

| Scope | Use |
|---|---|
| `NETWORK`, then `LIBP2P_IDENTITY` applied to the result | ed25519 network identity (NET) |
| `BITCOIN_EXTENDED_PRIVATE_KEY` | seed of the BIP32 master key of the Bitcoin wallet (BTC) |
| `SWAP_BACKUP_ENCRYPTION_KEY` | Apollo backup encryption key (FSM) |
| `BOB_SWAP_SECRET_KEYS_V1` | per-swap keys `b` and `s_b`, see XMR-13 |

**XMR-13** [maker-observed] Informative. Upstream derivation of `b` and `s_b`. Let
`k = SHA256(seed || "BOB_SWAP_SECRET_KEYS_V1")`. Run HKDF with SHA-256 (RFC 5869), salt the ASCII
string `eigenwallet/bob-swap-keys/v1`, input key material `k`. Then

- `b = int_be(HKDF-Expand(info = swap_id || "BITCOIN", 32 bytes)) mod n`, required to be non-zero;
- `s_b = int_le(HKDF-Expand(info = swap_id || "MONERO", 64 bytes)) mod l`.

`swap_id` is the 16 raw UUID bytes. `"BITCOIN"` and `"MONERO"` are ASCII without terminator.

**XMR-14** [taker] Known-answer vector for XMR-13 (recomputed independently while writing this
part): with `k` equal to 32 bytes of value `0x07` and the nil UUID,
`b = c4191eabd5e10b9837d8bb6c2f416a37dad423de4955070959d335430500dad3` (big-endian) and
`s_b = 186ca43fa97e2bcd7ab9bdc51bd6a37bcd838fc2ee2869cfbf49e37de3788009` (little-endian).

**XMR-15** [taker] The derivation in XMR-12 and XMR-13 is not an interoperability requirement.
A maker cannot distinguish derived keys from random ones. The taker MAY use its own derivation
or fresh randomness, provided XMR-9, XMR-10 and XMR-16 hold. Reproducing XMR-13 exactly is only
needed to read or write upstream Apollo backups (FSM).

**XMR-16** [safety] If `b` and `s_b` are derived deterministically from a seed and the swap
identifier, a swap identifier MUST NOT be used for more than one swap with that seed, across all
devices and restores. Reason: a Bitcoin refund publishes a signature that reveals `s_b` to the
maker (XMR-57). A second swap that reuses the same `s_b` lets that maker compute the full Monero
spend key as soon as it locks, take the taker's BTC through the normal redeem, and sweep the
XMR back. The taker MUST generate `swap_id` from at least 122 bits of fresh randomness and MUST
refuse to start a swap whose identifier it has seen before.

**XMR-17** [safety] Proof randomness and adaptor nonces MUST never repeat across different
statements or messages. A deterministic nonce (XMR-56) is acceptable because it is bound to the
key, the encryption key and the message. Blinding scalars of the cross-curve proof MUST come
from a cryptographic random generator and MUST NOT be derived from the seed alone.

**XMR-18** [taker] Persistence. Before the Bitcoin lock transaction is broadcast, the taker MUST
have durably stored everything needed to finish or refund without the maker's help: `swap_id`,
the maker's network identity, `b` and `s_b` (or the means to re-derive them), the joint view key
`v` (XMR-22), the maker's `A`, `S_a^P` and `S_a^Q`, the XMR amount, the Monero restore height
(XMR-26), and the Bitcoin-side material listed in BTC (lock transaction, timelocks, fees,
addresses, the maker's cancel signature and refund adaptor signatures). Later it MUST add: the
Monero lock transaction identifier once known, the redeem adaptor signature it sent or the
ability to regenerate it bit for bit (XMR-55), the recovered `s_a`, and the signed sweep
transaction once constructed (XMR-89). Upstream stores all of these in its local database,
including `b` and `s_b` in the clear.

**XMR-19** [taker] Recoverability. A swap in progress is not recoverable from the wallet seed
alone. The seed yields only `b` and `s_b`, and only when `swap_id` is known. The joint view key
contains the random `v_b` and the maker's `v_a`, and the maker's keys and signatures exist
nowhere else. Recovery therefore needs either the local state of XMR-18 or the optional on-chain
Apollo backup (FSM), which carries the swap identifier, `v`, the maker's public keys and
signatures, and the restore height, encrypted under a seed-derived key, and deliberately omits
`b` and `s_b` because they are re-derived.

**XMR-20** [safety] `b`, `s_b`, `v_b`, `v`, `s_a` and the final spend key MUST be treated as
wallet secrets: never logged, never sent to a server other than `v_b` to the maker in the setup
message, and erased from memory after use where the platform allows.

## 3. The joint Monero address

**XMR-21** [taker] The public spend key of the lock address is `S = S_a^Q + S_b^Q` (Edwards
point addition), where `S_a^Q` is the maker's ed25519 key share from the setup handshake and
`S_b^Q = s_b * G_Q`.

**XMR-22** [taker] The private view key of the lock address is `v = (v_a + v_b) mod l`, where
`v_a` is the scalar the maker sends in the setup handshake. The public view key is `V = v * G_Q`.

**XMR-23** [taker] The lock address is a Monero standard address (also called legacy or primary
address) built from `(S, V)`: network byte, `S`, `V`, 4-byte Keccak checksum, Monero base58.
The network byte is 18 on mainnet, 24 on stagenet and 53 on testnet. Bitcoin mainnet pairs with
Monero mainnet, Bitcoin testnet pairs with Monero stagenet. No subaddress, no integrated
address and no payment identifier is involved anywhere in the swap.

**XMR-24** [safety] Checks on the maker's shares, in addition to the proof of section 4:
`S_a^Q` MUST be a canonical point encoding and torsion-free, and MUST NOT be the identity.
`v_a` MUST be a canonical scalar. The taker SHOULD abort if `v` is zero or if `S` is the
identity. Upstream does not make the last two checks.

**XMR-25** [maker-observed] Both parties know `v` in full from the end of the handshake, so both
can watch the lock address. Neither knows `s = s_a + s_b` until the swap resolves: the taker
learns `s_a` from the maker's Bitcoin redeem (XMR-79) or from a cooperative redeem (section 9),
the maker learns `s_b` from the taker's Bitcoin refund (XMR-57).

**XMR-26** [taker] Restore height. Before it broadcasts the Bitcoin lock transaction, the taker
MUST record the current Monero chain tip as the restore height of the swap. Upstream uses the
index of the top block (daemon height minus one). The value MUST be taken before the Bitcoin
lock is published, because the maker may lock XMR while the taker is offline and a later height
could be past the lock transaction.

**XMR-27** [maker-observed] A second address with spend key `S_b^Q` alone and the same view key
`V` (again a standard address) is the "Hermes wallet". The maker may fund it in the lock
transaction (XMR-58) and the taker alone can spend it. Its purpose and message format are in FSM.

## 4. Cross-curve discrete log equality proof

**XMR-28** [taker] Claim. Given a secp256k1 point `X_P` and an ed25519 point `X_Q`, the proof
shows knowledge of one integer `x` with `0 < x < 2^252` such that `X_P = x * G_P` and
`X_Q = x * G_Q`. The taker proves this for `(S_b^P, S_b^Q)` and verifies it for the maker's
`(S_a^P, S_a^Q)`.

**XMR-29** [taker] Parameters. The number of bits is 252. Sub-challenges are 31 bytes. The
second generators are fixed:

- `H_P` is the secp256k1 point with even `y` and x-coordinate
  `50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0`. This is the BIP-341
  "nothing up my sleeve" point: the x-coordinate is `SHA256` of the 65-byte uncompressed
  encoding of `G_P`.
- `H_Q` is the ed25519 point with compressed encoding
  `8b655970153799af2aeadc9ff1add0ea6c7251d54154cfa92c173a0dd39c1f94`, the generator Monero
  uses for amounts in Pedersen commitments.

For `i = 0..251` let `H_P[i] = 2^i * H_P` and `H_Q[i] = 2^i * H_Q`.

**XMR-30** [taker] Bit commitments. Write `x = sum(b_i * 2^i)` with `b_i` in `{0, 1}`, bit 0
least significant. For every `i` the prover picks blinding scalars `r_P[i]` (non-zero, modulo
`n`) and `r_Q[i]` (modulo `l`) and forms

- `C_P[i] = r_P[i] * G_P + b_i * H_P[i]`
- `C_Q[i] = r_Q[i] * G_Q + b_i * H_Q[i]`

and the sums `rho_P = sum(r_P[i]) mod n`, `rho_Q = sum(r_Q[i]) mod l`. Then

- `U_P = sum(C_P[i]) - rho_P * G_P`, which equals `x * H_P`;
- `U_Q = sum(C_Q[i]) - rho_Q * G_Q`, which equals `x * H_Q`.

**XMR-31** [taker] Proof object. A proof consists of:

1. `sum_blindings`: the pair `(rho_P, rho_Q)`. `rho_P` may be zero.
2. `commitments`: exactly 252 pairs `(C_P[i], C_Q[i])`, `i` ascending.
3. `proof`: a pair of `challenge` (31 bytes, called `c`) and `response`, where `response` is the
   pair of
   - a list of exactly 252 bit responses, each of the shape `((z0_P, z0_Q), e0), (z1_P, z1_Q)`
     with `e0` a 31-byte string, and
   - the final pair `(z_P, z_Q)`.

All `z` values with subscript `P` are secp256k1 scalars (zero allowed), all with subscript `Q`
are ed25519 scalars.

**XMR-32** [taker] Composite statement. The proof is one Fiat-Shamir sigma protocol composed of:

- for each bit `i`, an OR of two branches. Branch 0 states "the prover knows `r_P`, `r_Q` with
  `C_P[i] = r_P * G_P` and `C_Q[i] = r_Q * G_Q`" (the bit is 0). Branch 1 states the same for the
  points `C_P[i] - H_P[i]` and `C_Q[i] - H_Q[i]` (the bit is 1). Within a branch the two curves
  are independent Schnorr proofs sharing one challenge string;
- a final AND of two same-witness proofs: on secp256k1, "one scalar `x` satisfies
  `X_P = x * G_P` and `U_P = x * H_P`"; on ed25519, "one scalar `x'` satisfies `X_Q = x' * G_Q`
  and `U_Q = x' * H_Q`".

**XMR-33** [taker] Domain separation. The protocol name is the ASCII string, without spaces or
terminator,

`and(all(252,or(and(DLG(secp256k1),DLG(ed25519)),and(DLG(secp256k1),DLG(ed25519)))),and(eq(DLG(secp256k1),DL(secp256k1)),eq(DLG(ed25519),DL(ed25519))))`

(150 characters). Let `tag = SHA256(name)`. The transcript hash is SHA-256 initialized by
absorbing `tag || tag` (the BIP-340 tagged-hash convention). Informative: with the name above,
`tag = 47ea9ff9adc1c4ce0b4d222e40a7edb971f85de8d7d84b39b9dfe590bf3c3edd` as computed for this
part; confirm with the vector in section 11.

**XMR-34** [taker] Transcript layout. After the tag, the hash absorbs the statement and then
the announcement, with no length prefixes. secp256k1 points are absorbed as 33 bytes, ed25519
points as their 32-byte canonical compressed form.

Statement, in order:

1. for `i = 0..251`: `C_P[i]`, `C_Q[i]`, `C_P[i] - H_P[i]`, `C_Q[i] - H_Q[i]`;
2. `X_P`, `H_P`, `U_P`;
3. `X_Q`, `H_Q`, `U_Q`.

Announcement, in order:

1. for `i = 0..251`: `A0_P[i]`, `A0_Q[i]`, `A1_P[i]`, `A1_Q[i]` (branch 0 then branch 1);
2. `T_PG`, `T_PH` (the secp256k1 announcements under `G_P` and under `H_P`);
3. `T_QG`, `T_QH` (the ed25519 announcements under `G_Q` and under `H_Q`).

The challenge `c` is the first 31 bytes of the SHA-256 output.

**XMR-35** [taker] A 31-byte challenge string `e` is turned into a scalar differently per curve.
On secp256k1 it is read as a big-endian integer (equivalently, left-padded with one zero byte to
a 32-byte big-endian scalar). On ed25519 it is read as a little-endian integer (right-padded
with one zero byte). The two integers differ in general. Call them `e_P` and `e_Q`.

**XMR-36** [taker] OR composition. For bit `i` the challenge of branch 0 is the transmitted
string `e0` and the challenge of branch 1 is `e1 = e0 XOR c`, byte by byte over 31 bytes. The
final AND uses `c` itself.

**XMR-37** [taker] Prover. To prove for `x`:

1. Check `0 < x < 2^252`. Compute `X_P`, `X_Q`, the commitments and sums of XMR-30.
2. For each bit, in the true branch `j = b_i` pick fresh nonces `k_P`, `k_Q` and set
   `Aj_P = k_P * G_P`, `Aj_Q = k_Q * G_Q`. In the other branch pick a random 31-byte string `f`
   and random responses `w_P`, `w_Q`, and set the announcements to the values the verifier would
   recompute: `w_P * G_P - f_P * Y_P` and `w_Q * G_Q - f_Q * Y_Q`, where `(Y_P, Y_Q)` is that
   branch's statement pair from XMR-32. A secp256k1 announcement that comes out as the identity
   is not resampled by the pinned library, which treats the case as unreachable
   (probability about 2^-256 per branch). Use the library unchanged.
3. Pick fresh nonces `t_P`, `t_Q` and set `T_PG = t_P * G_P`, `T_PH = t_P * H_P`,
   `T_QG = t_Q * G_Q`, `T_QH = t_Q * H_Q`.
4. Compute `c` per XMR-34.
5. For each bit let `g = c XOR f`. The true branch answers with `k_P + g_P * r_P[i] mod n` and
   `k_Q + g_Q * r_Q[i] mod l`, the other branch with `(w_P, w_Q)`. If `b_i = 0` transmit
   `e0 = g`, otherwise transmit `e0 = f`.
6. `z_P = t_P + c_P * x mod n`, `z_Q = t_Q + c_Q * x mod l`.

**XMR-38** [safety] Verifier. Given a proof and a claim `(X_P, X_Q)` the taker MUST perform all
of the following and reject on any failure:

1. Decode every element under the rules of XMR-39.
2. `commitments` has exactly 252 entries and the bit response list has exactly 252 entries.
3. `X_Q` is torsion-free.
4. For every `i`, `C_P[i] - H_P[i]` is not the identity.
5. `U_P` (XMR-30, computed from the commitments and `rho_P`) is not the identity. Compute `U_Q`.
6. For every `i`, with `e1 = e0 XOR c`, recompute
   `A0_P = z0_P * G_P - e0_P * C_P[i]`, `A0_Q = z0_Q * G_Q - e0_Q * C_Q[i]`,
   `A1_P = z1_P * G_P - e1_P * (C_P[i] - H_P[i])`, `A1_Q = z1_Q * G_Q - e1_Q * (C_Q[i] - H_Q[i])`.
   Neither `A0_P` nor `A1_P` may be the identity.
7. Recompute `T_PG = z_P * G_P - c_P * X_P`, `T_PH = z_P * H_P - c_P * U_P` (neither may be the
   identity), `T_QG = z_Q * G_Q - c_Q * X_Q`, `T_QH = z_Q * H_Q - c_Q * U_Q`.
8. Recompute the challenge per XMR-34 from the statement and the recomputed announcements. It
   MUST equal the transmitted `c` in all 31 bytes.

The generators in steps 4 to 8 MUST be the constants of XMR-29. A verifier MUST NOT take them
from the peer or from configuration.

**XMR-39** [safety] Point validity and scalar range for the proof.

- secp256k1 points (`X_P`, every `C_P[i]`): valid compressed encodings, on the curve, not the
  identity. secp256k1 has cofactor 1, so no subgroup check is needed.
- secp256k1 scalars (`rho_P`, all `z*_P`): canonical, `< n`. Zero is permitted.
- ed25519 scalars (`rho_Q`, all `z*_Q`): canonical, `< l`.
- `X_Q` arrives as a Monero public key share and MUST be a canonical encoding (reject `y >= p`
  and the encoding of `x = 0` with the sign bit set) that decompresses, MUST be torsion-free, and
  MUST NOT be the identity. The identity cannot pass the proof anyway, because `x = 0` forces
  `U_P` to the identity.
- `C_Q[i]` only have to decompress. Upstream neither requires canonical encodings nor checks
  them for torsion. The taker MAY additionally reject non-canonical or torsioned `C_Q[i]`,
  honest provers never produce them.
- The 252-bit bound is not a check on a transmitted scalar. It follows from the structure: the
  commitments open to at most 252 bits on both curves and `2^252` is below both group orders,
  so the two discrete logs are the same integer. This is why exactly 252 commitments (step 2 of
  XMR-38) and the exact powers `H[i] = 2^i * H` are mandatory.

**XMR-40** [taker] Wire form. In CBOR the proof is a map with text keys `sum_blindings`,
`commitments`, `proof`, in that order when encoding:

- `sum_blindings`: array of two elements, `rho_P` then `rho_Q`;
- `commitments`: array of 252 arrays `[C_P, C_Q]`;
- `proof`: map with keys `challenge` (31-element array) and `response`. `response` is an array
  of two elements: first an array of 252 bit responses, each
  `[ [ [z0_P, z0_Q], e0 ], [z1_P, z1_Q] ]`, then `[z_P, z_Q]`.

Leaf values use the forms of XMR-6. The encoded proof is large, roughly 105 to 110 kilobytes.
The setup message size limit is in SET.

**XMR-41** [maker-observed] Informative. Upstream draws the blindings from the caller's random
generator and derives the nonces and simulated values from a ChaCha20 generator seeded with
`SHA256` over the transcript state after the statement, the witness encodings and 32 fresh
random bytes. None of this is visible to the verifier. A taker MAY use any cryptographic random
generator.

**XMR-42** [safety] The 4.13.0 fix. Before release 4.13.0 (2026-07-23) the second generators
were the base points themselves, `H_P = G_P` and `H_Q = G_Q`. A Pedersen commitment
`r * G + b * 2^i * G` binds nothing: any point can be opened as a commitment to 0 and to `2^i`
at once, so both OR branches are always provable and the sum of the commitments is unrelated to
any bit string. A prover could then present a secp256k1 key and an ed25519 key with different
discrete logs and still pass. For a taker this is fatal: the maker's Bitcoin redeem would reveal
the discrete log of `S_a^P`, which would not be the maker's share of the Monero spend key, and
the taker would have paid BTC for XMR it can never spend. A correct verifier MUST use second
generators whose discrete log relative to the base point is unknown to everyone, concretely the
two constants of XMR-29, and MUST treat them as part of the hashed statement (XMR-34).

**XMR-43** [maker-observed] Version distinguishability. The proof carries no version field. The
generators enter the statement (through `H_P`, `H_Q`, `U_P`, `U_Q` and the branch 1 points), so
a proof made with the pre-fix generators does not verify under the post-fix rules and the
reverse. A peer older than 4.13.0 is therefore not accepted: setup fails on either side with an
invalid proof error. The taker MUST NOT fall back to the old generators to accommodate such a
peer.

**XMR-44** [taker] Use in setup (message order and field names in SET). The taker's first
message carries `S_b^Q`, `S_b^P`, its proof and `v_b`. The maker's reply carries `S_a^Q`,
`S_a^P`, its proof and `v_a`. The taker MUST verify the maker's proof (XMR-38) before it builds
or signs anything that depends on `S_a^P` or `S_a^Q`, and MUST abort the setup on failure.

## 5. Adaptor signatures

**XMR-45** [taker] An adaptor signature ("encrypted signature") is an ECDSA signature by a
signing key on a Bitcoin sighash, encrypted to a secp256k1 point `Y`. Whoever knows the discrete
log `y` of `Y` can decrypt it. Whoever holds the encrypted form and later sees the decrypted
signature learns `y`. Uses:

| Transaction (BTC) | Signer | Verified against | Encryption key `Y` | Decrypted by | Publication reveals |
|---|---|---|---|---|---|
| full refund | maker, key `a` | `A` | `S_b^P` | taker with `s_b` | `s_b` to the maker |
| partial refund | maker, key `a` | `A` | `S_b^P` | taker with `s_b` | `s_b` to the maker |
| redeem | taker, key `b` | `B` | `S_a^P` | maker with `s_a` | `s_a` to the taker |

The message is always the 32-byte SegWit v0 sighash of the transaction as defined in BTC.

**XMR-46** [taker] ECDSA conventions. The message scalar is `m = int_be(sighash) mod n`. A
signature is `(R_x, s)` with both values non-zero and `< n`. Verification computes
`R' = (m / s) * G_P + (R_x / s) * X`, requires `R'` not to be the identity, and accepts when
the x-coordinate of `R'` reduced modulo `n` equals `R_x`. Verification does not require low `s`.
Signing always outputs low `s` (`s <= n / 2`), which Bitcoin relay policy requires.

**XMR-47** [taker] Creating an adaptor signature with signing key `x`, encryption key `Y` and
message `m`: choose a non-zero nonce `r`; compute `R_hat = r * G_P` and `R = r * Y`; let `R_x`
be the x-coordinate of `R` reduced modulo `n` (it must be non-zero); compute
`s_hat = (m + R_x * x) / r mod n` (it must be non-zero); and produce the proof of XMR-48 that
`R_hat` and `R` have the same discrete log `r` relative to `G_P` and `Y`.

**XMR-48** [taker] The proof inside an adaptor signature is a Schnorr proof of discrete log
equality on secp256k1 with a 32-byte challenge:

- tag: `SHA256` of the ASCII string `DLEQ`, which is
  `4ba8f2d94f2cbc10e555e8befa96b62f14cd7396aff9cdaf0f638c673166d527`;
- prover picks nonce `k`, announcements `K_G = k * G_P`, `K_Y = k * Y`;
- `c = SHA256(tag || tag || R_hat || Y || R || K_G || K_Y)`, all points as 33 bytes, the full
  32-byte output;
- `c` as a scalar is the big-endian integer reduced modulo `n`;
- response `z = k + c * r mod n`.

The proof is transmitted as `(c, z)`.

**XMR-49** [taker] Serialized adaptor signature: 162 bytes, the concatenation of `R` (33 bytes),
`R_hat` (33), `s_hat` (32, big-endian), `c` (32) and `z` (32, big-endian). On the wire in CBOR
it is an array of 162 unsigned integers (XMR-6). Decoding MUST reject: `R` or `R_hat` invalid or
the identity, the x-coordinate of `R` equal to zero modulo `n`, `s_hat` zero or `>= n`,
`z >= n`. `z` equal to zero is permitted.

**XMR-50** [safety] Verifying an adaptor signature against verification key `X`, encryption key
`Y` and message `m`. Both checks MUST pass:

1. The proof: recompute `K_G = z * G_P - c * R_hat` and `K_Y = z * Y - c * R`, neither may be
   the identity, and the hash of XMR-48 over them must equal the transmitted `c`.
2. The signature relation: `(m / s_hat) * G_P + (R_x / s_hat) * X` must equal `R_hat`, with
   `R_x` derived from the transmitted `R`.

The taker MUST verify each refund adaptor signature it receives during setup this way, with
`X = A`, `Y = s_b * G_P` computed from its own secret, and `m` the sighash of the refund
transaction it constructed itself from the agreed parameters (BTC). It MUST NOT lock BTC without
a verified refund path.

**XMR-51** [taker] Decryption with `y`: `s = s_hat / y mod n`; if `s > n / 2` replace it by
`n - s`. The signature is `(R_x, s)`. The taker uses this with `y = s_b` to complete a refund
transaction.

**XMR-52** [safety] Recovering the decryption key from a completed signature `(R_x', s')` and
the adaptor signature `(R, R_hat, s_hat, ...)` it was derived from, given the expected
encryption key `Y`:

1. `R_x'` MUST equal the `R_x` of the adaptor signature, otherwise the signature is unrelated.
2. `y' = s_hat / s' mod n`.
3. If `y' * G_P = Y` the result is `y'`. If `y' * G_P = -Y` the result is `n - y'`. Otherwise
   recovery fails.

Step 3 absorbs the sign ambiguity introduced by low-`s` normalization (XMR-51) and by anyone who
flips `s` on the published transaction. A high `s'` MUST be accepted here. The result MUST
finally be checked to satisfy `y * G_P = Y` exactly.

**XMR-53** [taker] Obtaining the completed signature for XMR-52 from the maker's redeem
transaction: the transaction MUST have the identifier the taker computed for the redeem
transaction (BTC) and exactly one input. A confirmed redeem always carries three witness items
(two signatures and the script), and the reference taker refuses any other count and any
candidate in which either of the first two items fails to parse. The Smirk taker MUST NOT
depend on the count or on the other item: it examines up to the first two items independently
(BTC-77 governs). Each is expected to be a DER signature followed by one sighash-type byte.
The taker strips the last byte, parses DER into `(R_x, s)`, and selects the signature that
verifies under its own key `B` on the redeem sighash. An empty or malformed witness item MUST be
handled as a failed candidate, not as a crash. The transaction identifier does not commit to the
witness, so a hostile server can alter witness bytes: the checks of XMR-52 are what make a wrong
signature harmless. A candidate that yields no usable signature is a faulty answer from that
source, never a terminal failure: the taker asks another source and keeps waiting.

**XMR-54** [safety] The recovered `s_a` is a secp256k1 scalar. Its ed25519 form is obtained by
XMR-5 (byte reversal, then reduction modulo `l`, which is a no-op for an honest value). The
taker MUST then verify `s_a * G_Q = S_a^Q` against the key share it stored at setup before it
uses `s_a`. Upstream omits this check on the normal redeem path and relies on the proof of
section 4. If the check fails the taker MUST stop and surface an error: the Monero cannot be
claimed with this value.

**XMR-55** [safety] Recovery needs the `s_hat` (and `R`) of the exact adaptor signature the
maker decrypted. The taker MUST either persist the redeem adaptor signature before sending it,
or generate it with a deterministic nonce so that it can be regenerated bit for bit from stored
keys. Upstream does the latter and regenerates it at recovery time. A taker that sends an
adaptor signature it can neither reproduce nor read back loses the ability to claim the XMR.
The taker MUST NOT send two different adaptor signatures for the same redeem transaction.

**XMR-56** [maker-observed] Informative. Upstream nonces are deterministic. Let
`N = SHA256("secp256kfun/ecdsa_fun/nonce")` (ASCII). A plain ECDSA signature uses the pinned
library's default deterministic signer, which applies no such tag; captured plain signatures
match that default and not the tagged form (corrected after VEC capture). Reproducing the
reference's plain signature bytes is optional: any secure nonce yields a valid signature and
the same transaction identifiers (BTC-6). For an adaptor signature, where the tagged form is
confirmed by capture, `SHA256(N || N || x || Y || sighash)` (with `Y` as 33 bytes) seeds a ChaCha20
generator; the first 32 output bytes, as a big-endian integer modulo `n`, are `r`; the proof
nonce `k` comes from a second ChaCha20 generator seeded with
`SHA256(tag || tag || R_hat || Y || R || r || next 32 bytes of the first generator)`. Peers
cannot observe this. Section 11 lists the vector that would confirm it.

**XMR-57** [safety] Publishing a full or partial refund transaction completed with the maker's
decrypted adaptor signature reveals `s_b` to the maker, who can then spend the Monero lock
output alone. This is intended: it is how the maker gets the XMR back. The consequences for the
taker are XMR-16 and the rule that `s_b` MUST NOT protect anything else.

## 6. The maker's Monero lock and its verification

**XMR-58** [maker-observed] The maker sends one Monero transaction from its own wallet. Besides
the maker's change it can contain up to three payment outputs: (1) the lock output, exactly the
agreed XMR amount, to the standard address of XMR-23; (2) optionally a developer tip to a
maker-configured address, only when the tip is at least 30,000,000 piconero; (3) optionally the
Hermes funding output to the address of XMR-27, when the maker's Hermes amount is above zero.
The lock output is not at a fixed index. The transaction is a normal RingCT transaction with no
unlock time.

**XMR-59** [maker-observed] The maker constructs the lock transaction only after it has seen the
taker's Bitcoin lock (FSM for the exact condition) and refuses to construct it if the lock
address has already received any output since the maker's own restore height. The maker spaces
out lock constructions (default 5 minutes apart across its swaps) and gives up after its lock
timeout (30 minutes on mainnet), in which case it refunds the taker early (BTC).

**XMR-60** [maker-observed] Transfer proof. After broadcasting, the maker sends a request on the
transfer proof protocol (FSM) that contains the swap identifier and a proof with two fields:
`tx_hash`, a text string holding the 64 hex digits of the Monero transaction identifier, and
`tx_key`, a 32-byte Monero private key, the transaction secret key the maker's wallet reported
for the lock address. Nothing else is included: no output index, no amount, no signature. The
response is an empty acknowledgement.

**XMR-61** [safety] The taker MUST accept a transfer proof only from the peer it ran the setup
with for that swap identifier, MUST validate `tx_hash` as exactly 32 bytes of hex, and MUST
treat the proof as an untrusted hint: the only thing it takes from it is which transaction to
examine. The taker does not need `tx_key` and MUST NOT base any decision on it. Upstream keeps
it only in stored state.

**XMR-62** [taker] Discovery without a proof. Because the taker knows `(S, v)`, it can find the
lock by scanning. Upstream, while waiting, scans every block from the restore height (XMR-26)
onward in batches of 10, polling for new blocks every 10 seconds, and takes the first output to
the lock address whose amount equals the expected amount and which has no unlock time as the
candidate. This scanner does not handle reorganizations and is a liveness aid only. The same
scan is used when the maker has redeemed and the taker no longer has a transaction identifier
(for example after recovery from an Apollo backup).

**XMR-63** [safety] Verifying a candidate transaction identifier `T`. The taker fetches the
transaction (prunable part not required) and MUST recompute its identifier from the received
data and require it to equal `T`. For a version 2 transaction the identifier is the Keccak hash
of three hashes: of the prefix, of the RingCT base, and of the prunable part; the last may be
taken from the daemon's answer, since outputs, encrypted amounts and commitments are covered by
the first two.

**XMR-64** [safety] Output derivation. The transaction MUST be version 2. From the extra field
take every transaction public key (tag `0x01`) and, if present, the list of additional public
keys (tag `0x04`). For each output index `i` with output key `P_i` (skip outputs whose key is
the identity or does not decompress), and for each candidate key `R` (all tag `0x01` keys, then
the additional key at position `i`):

1. `D = 8 * v * R`, as 32 compressed bytes.
2. If the output carries a view tag, it MUST equal the first byte of
   `keccak("view_tag" || D || varint(i))`, otherwise try the next key.
3. `h = Hs(D || varint(i))`.
4. The output belongs to the lock address if and only if `P_i - h * G_Q = S`.

Stop at the first key that matches for that output. Only the first additional-key list in the
extra field is used. A transaction without any tag `0x01` key yields no outputs, and a key that
does not decode is replaced by the identity point, as the reference wallet does. The one-time secret key of a matching
output is `h + s`, which nobody knows until `s` is known, and whose public key is `P_i`.

**XMR-65** [safety] Amount. For a matching output decrypt the 8-byte encrypted amount:
`amount = le64(encrypted) XOR le64(first 8 bytes of keccak("amount" || h))`, with `h` as 32
bytes. Compute `mask = Hs("commitment_mask" || h)`. The taker MUST recompute
`mask * G_Q + amount * H_Q` and require it to equal the output's commitment in the RingCT base.
An output whose commitment does not match MUST be ignored, since an encrypted amount is not
checked by consensus and can lie.

**XMR-66** [safety] The candidate is valid if and only if at least one matching output has
`amount` exactly equal to the agreed XMR amount in piconero. Upstream uses equality, not "at
least". Additional matching outputs are ignored.

**XMR-67** [safety] Unlock time. The transaction's unlock time field MUST be zero. Upstream
discards every output of a transaction with a non-zero unlock time before looking at amounts,
both when verifying a candidate and when scanning.

**XMR-68** [safety] Only the primary spend key `S` is matched. Outputs to subaddresses of
`(S, v)` are not recognized and MUST NOT be accepted. Payment identifiers are ignored.
`S` MUST be torsion-free before it is used for scanning, which XMR-24 already guarantees.

**XMR-69** [taker] An invalid candidate ends the happy path. If the transaction a proof points
to exists but does not pay the lock address the exact amount, upstream stops waiting for Monero
and waits for the Bitcoin cancel timelock to refund (BTC, FSM). It does not accept a second
proof. If the transaction cannot be fetched yet, the check is retried without limit, in
parallel with watching the cancel timelock and the maker's early refund.

**XMR-70** [safety] Confirmations before release. The taker MUST NOT send the redeem adaptor
signature (by any channel, including Hermes) until the verified lock transaction has at least
10 confirmations. This number is fixed in the taker for mainnet, stagenet and the test network.

**XMR-71** [taker] Counting. Let `t` be the index of the daemon's top block (reported height
minus one) and `h` the block index that contains the transaction. Confirmations are
`t - h + 1`, never less than 1 for a mined transaction. A transaction in the pool or unknown to
the daemon has 0. Upstream polls every 10 seconds. A count of 10 is also the depth at which
Monero consensus lets the output be spent.

**XMR-72** [maker-observed] Overrides and history. The taker has no user override for the two
Monero thresholds (the "double spend safe" threshold before XMR-70 and the "finality" threshold
before XMR-81); both are 10. The maker can change its own finality threshold in its
configuration, which does not affect the taker. Upstream moved this number several times in
response to deep Monero reorganizations (22, 15, 12 and 6 have all shipped). A taker SHOULD make
the threshold a reviewed constant that can be raised, and MUST NOT let a maker or a quote lower
it.

**XMR-73** [safety] Reorganizations. The confirmation count is recomputed from the daemon on
every poll, so a lock transaction that drops out of the chain falls back to 0 and the wait
continues, bounded by the Bitcoin cancel timelock. Once the threshold has been reached and the
adaptor signature is sent, upstream never looks back. A reorganization deeper than the threshold
after that point can remove the lock while the maker still redeems the BTC. The taker MUST
re-read the confirmation count immediately before sending the adaptor signature, and SHOULD
choose the threshold with the current reorganization risk in mind.

**XMR-74** [taker] Repeated proofs. The maker resends the transfer proof until it is
acknowledged. The taker acknowledges a repeated proof for a swap that has already processed one
without re-verifying, buffers a proof that arrives while the swap is not running, and uses a
buffered proof when the swap resumes (FSM). Only the first proof is ever examined (XMR-69).

**XMR-75** [safety] Duplicate output keys ("burning bug"). Two outputs with the same one-time
key share one key image, so only one of them can ever be spent. The scanning library does not
detect this and upstream keeps no record of seen output keys. The exposure is limited here
because only the holder of `s` can spend, and the maker never holds `s` when the swap completes
normally. The taker MUST nevertheless spend the output of the verified transaction itself, by
transaction identifier and index, never "whatever output this address has", and SHOULD refuse a
candidate if the same output key already appears in an earlier transaction it has scanned for
this address.

**XMR-76** [taker] After a candidate is valid, the taker scans the same transaction with the
key pair `(S_b^Q, v)` and records the largest such output as the Hermes funding amount, or none.
Funding of 50,000,000 piconero or less is treated as insufficient (FSM).

**XMR-77** [safety] A taker that uses a remote view-only scanning service instead of scanning
itself MUST still do XMR-63 to XMR-68 locally on the raw transaction data: recompute the
transaction identifier, derive the expected output key from `v` and `S`, and open the
commitment. It MUST NOT accept "this address received N" from a service. What remains trusted is
then exactly: that the transaction is in the best chain at the reported depth, that it is valid
under consensus (ring signatures and range proofs are not checked by the taker), and that the
chain shown is the real one. The service also learns `v`, which reveals the lock output and
amount but cannot move funds.

**XMR-78** [safety] Daemon trust. Upstream performs no proof-of-work or header validation. A
daemon that lies about the existence or depth of the lock transaction, colluding with the maker,
makes the taker release the adaptor signature for XMR that does not exist. Upstream by default
routes requests through a pool of public nodes and takes the first successful answer (NET). The
taker SHOULD use a node the user controls, or require agreement on the transaction's block and
depth from at least two independently operated nodes before XMR-70 is considered satisfied, and
MUST reject answers the daemon itself flags as untrusted (XMR-114).

## 7. Redeeming the Monero

**XMR-79** [taker] As soon as the maker's Bitcoin redeem transaction is seen (unconfirmed is
enough), the taker extracts the taker-key signature (XMR-53), recovers `s_a` with `Y = S_a^P`
(XMR-52) and converts and checks it (XMR-54). The taker MUST keep looking for the redeem
transaction in every state in which it could have been published, including after the cancel
timelock has expired and after a restart (FSM).

**XMR-80** [taker] The Monero spend key is `s = (s_a + s_b) mod l`. The taker MUST check
`s * G_Q = S`. The wallet defined by `(s, v)` with the address of XMR-23 controls the lock
output.

**XMR-81** [taker] The taker waits until the lock transaction has 10 confirmations (XMR-71)
before building the sweep, because the output cannot be spent earlier.

**XMR-82** [taker] Input selection. The taker looks up the block that contains the lock
transaction (it must be mined; a pool or unknown status is an error that is retried), fetches
that one block, scans it per XMR-64 to XMR-67, and selects the largest output of the lock
transaction that belongs to `(S, v)`. No other output and no other block is used.

**XMR-83** [taker] The sweep is a single Monero transaction with exactly one input: RingCT with
CLSAG and Bulletproofs+, ring size 16 with decoys selected from the daemon's output
distribution, no change output and no extra data. Monero requires at least two outputs, so when
there is one destination a second output of zero amount to a throwaway standard address is
added. The transaction is signed with the one-time key `h + s` of the selected output.

**XMR-84** [taker] Destinations. The user supplies one or more standard or sub-addresses with
ratios that sum to 1 (tolerance `1e-6` when configured, `1e-12` on the binary floating point sum
at construction). Missing addresses default to the primary address of the user's main Monero
wallet. All addresses MUST be on the swap's Monero network. With `d` the amount to distribute,
every destination but the last receives `floor(d * ratio)` and the last receives the remainder,
so the amounts sum to `d` exactly.

**XMR-85** [taker] Fee. The fee rate is the daemon's estimate at Monero's "normal" priority
(priority 2). An estimate above 10,000,000 piconero per weight unit is rejected. The fee is the
minimum necessary fee for the final transaction shape, `d` is the input amount minus that fee,
and construction fails if the fee exceeds the input. The taker SHOULD verify that the signed
transaction pays exactly the computed fee.

**XMR-86** [taker] Publication. Before submitting, the taker asks the daemon whether the sweep
transaction is already known (pool or chain) and skips submission if so. Otherwise it submits
the raw transaction.

**XMR-87** [taker] If submission fails, the taker checks whether the lock output is already
spent: the key image of the sweep input is reported spent in the blockchain (a pool-only spend
does not count), and a different transaction spending that key image is found in a block that
is at least 10 deep, searching from the restore height. If so, the swap is treated as redeemed
by an earlier sweep and completes without a transaction identifier. Otherwise submission is
retried.

**XMR-88** [taker] Completion. The swap is complete when the sweep transaction has 1
confirmation. While waiting, every 60 seconds the taker checks that the daemon still knows the
transaction and resubmits it if not.

**XMR-89** [taker] Failure handling. Construction is retried indefinitely with exponential
backoff (individual daemon calls are retried for up to 45 seconds per attempt). The signed sweep
transaction MUST be persisted before the first submission, so that a restart resubmits the same
transaction and does not sign a second one with a different ring. Waiting for confirmations
resumes after errors and restarts. No step in this section can lose funds by being repeated.

**XMR-90** [taker] No Monero wallet synchronization is involved in the sweep: the taker reads
one transaction and one block. The restore height is used only for the scan of XMR-62, the
conflict search of XMR-87, and manual recovery. For manual recovery the taker SHOULD be able to
show the user the address, `s`, `v` and the restore height once `s` is known, so the funds can
be imported into any Monero wallet.

## 8. Reserve proofs attached to quotes

**XMR-91** [maker-observed] A quote (NET, JSON) may carry an optional object with three text
fields: `address` (the maker's Monero primary address), `proof`, and `message`. The maker omits
the object when its wallet fails to produce a proof. The proof is a standard Monero wallet
reserve proof of the current format, whose string starts with `ReserveProofV2`.

**XMR-92** [maker-observed] The maker generates the proof with its main wallet over all
unspent, non-frozen outputs of the whole wallet (no minimum amount, so every such output is
listed), with the message set to the text form of its own network peer identifier (the base58
string, for example beginning `12D3KooW`). `message` in the quote repeats that string.

**XMR-93** [taker] String format: the 14 ASCII characters `ReserveProofV2` followed by the
Monero base58 encoding (8-byte blocks to 11 characters, Monero alphabet) of a binary payload.
A string starting with `ReserveProofV1` is the obsolete variant and SHOULD be rejected.

**XMR-94** [taker] Payload layout, Monero binary serialization:

1. `varint` count of entries, then for each entry: `varint` version (must be 0), transaction
   identifier (32 bytes), `varint` output index, shared secret `D` (32 bytes, a point), key
   image (32 bytes), shared-secret signature (64 bytes: `c` then `r`), key-image signature
   (64 bytes: `c` then `r`).
2. `varint` count of spend-key signatures, then for each: `varint` with value 2, a public spend
   key (32 bytes), a signature (64 bytes: `c` then `r`).

Nothing may follow. The order of the items in part 2 is not defined.

**XMR-95** [taker] Signed message. All signatures are over
`prefix = keccak(message || spend_pub || view_pub || KI_1 || ... || KI_n)` where `message` is
the UTF-8 bytes of the message string, `spend_pub` and `view_pub` are the two 32-byte keys of
`address`, and `KI_j` are the key images of the entries in payload order.

**XMR-96** [taker] Data needed from a Monero daemon: (a) for every entry, the transaction by
identifier, pruned form sufficient, together with whether it is still in the pool; (b) for every
key image, its spent status. These are the daemon's `get_transactions` and `is_key_image_spent`
calls, both available on restricted public RPC. A light-wallet server that only reports the
outputs of registered addresses cannot provide either for a third party's outputs, so reserve
proof verification is not possible against such a server alone.

**XMR-97** [taker] Per-entry verification. For each entry:

1. The transaction MUST be mined (not in the pool) and its recomputed identifier MUST equal the
   entry's.
2. The output index MUST be in range. Let `P` be that output's key.
3. Take the first transaction public key `R` from the extra field. The shared-secret proof
   (XMR-98) MUST verify with `R`, or, if the transaction has exactly one additional public key
   per output, with the additional key at the entry's index.
4. The key-image proof (XMR-99) MUST verify for `P` and the entry's key image.
5. Let `h = Hs(8 * D || varint(index))`. The point `P - h * G_Q` MUST be one of the spend keys
   listed in part 2 of the payload.
6. Decode the amount as in XMR-65 using `h` (a non-zero cleartext amount, which only old or
   coinbase outputs have, is used as is).
7. Add the amount to `total`. If the key image's spent status is anything other than unspent,
   also add it to `spent`.

**XMR-98** [taker] Shared-secret proof (version 2). Inputs: `prefix`, the address view key `V`,
the transaction key `R`, the entry's `D`, and the signature `(c, r)`. All three points must
decode and both scalars must be canonical. Compute `X = c * V + r * G_Q` and
`Y = c * D + r * R`. Accept if and only if
`Hs(prefix || D || X || Y || sep || V || R || zero) = c`, where `sep = keccak("TXPROOF_V2")`
(ASCII, 10 bytes) and `zero` is 32 zero bytes. This shows `D = a * R` for the private view key
`a` of the address.

**XMR-99** [taker] Key-image proof: a one-member Monero ring signature. With signature `(c, r)`,
output key `P` and key image `I`: compute `L = c * P + r * G_Q` and `M = r * Hp(P) + c * I`.
Accept if and only if `Hs(prefix || L || M) = c`.

**XMR-100** [taker] Spend-key signatures. The payload's part 2 MUST contain the spend key of
`address`. Every listed `(K, (c, r))` MUST verify as a Monero Schnorr signature: `c` and `r`
canonical, `c` non-zero, `W = c * K + r * G_Q` not the identity, and `Hs(prefix || K || W) = c`.
Keys other than the address's own spend key are subaddress spend keys of the same wallet.

**XMR-101** [taker] Result. If every check passes the proof is good and the proven reserve is
`total - spent` piconero. `address` MUST parse as a standard (not sub-) address on the swap's
Monero network.

**XMR-102** [safety] The procedure of XMR-97 to XMR-101 mirrors the reference wallet and is not
sound on its own. A taker that gives the result any weight MUST add these checks, all of which
an honest proof passes:

1. Bind the amount: recompute the commitment as in XMR-65 and require it to equal the output's
   commitment. Without this a prover can claim any amount for an output it sent itself.
2. Require every key image to be torsion-free and all key images in the proof to be distinct,
   and require all `(transaction, index)` pairs to be distinct. Without this an entry can be
   repeated to multiply the total, or a spent output can be presented with a shifted key image
   that the daemon reports as unspent.
3. Require `message` to equal the peer identifier of the connection the quote arrived on, as
   authenticated by the transport (NET). The field in the quote is not evidence.
4. Require the daemon answers to be trusted (XMR-114) and the outputs to be spendable
   (at least 10 confirmations, no unlock time) if the reserve is meant to back an immediate lock.

**XMR-103** [safety] Even a sound reserve proof is a snapshot. It does not reserve anything:
the maker can spend the outputs a second later, and the same outputs back every quote it gives
to every taker. It MUST NOT be treated as a guarantee that the maker will lock, and the swap's
safety MUST NOT depend on it.

**XMR-104** [maker-observed] The upstream taker does not verify reserve proofs at all in 5.0.4.
The verification entry point exists only in the bundled Monero wallet library and its tests.
Verification is therefore optional for interoperability.

## 9. Cooperative Monero redeem after punish

**XMR-105** [taker] If the taker was punished (its BTC went to the maker through the punish
transaction, BTC) after the maker had locked XMR, it can ask the maker for `s_a`. The request
carries only the swap identifier (protocol and framing in FSM). The request has no proof of
identity beyond the connection's peer identifier.

**XMR-106** [maker-observed] A positive answer carries the swap identifier, `s_a` as an ed25519
scalar (32 bytes, little-endian, canonical; array form of XMR-6), and the maker's transfer proof
for the lock transaction in the form of XMR-60. A negative answer carries the swap identifier
and one of three reasons: the swap is unknown, the request is considered malicious, or the swap
is in a state that does not allow it.

**XMR-107** [safety] Before using the revealed scalar the taker MUST verify
`(s_a + s_b) * G_Q = S_a^Q + S_b^Q` with the `S_a^Q` stored at setup. On failure it MUST reject
the answer and report it; nothing can be claimed with a wrong key. Upstream performs this check
whenever it still has `S_a^Q` in its state.

**XMR-108** [safety] The transaction identifier in the answer is used to locate the output to
sweep. Upstream trusts it without verification. The taker SHOULD prefer the lock transaction
identifier it verified itself earlier, and otherwise MUST run XMR-63 to XMR-67 on the answered
identifier before sweeping. A wrong identifier cannot lose funds, it only makes the sweep fail.

**XMR-109** [taker] The taker then proceeds exactly as in section 7 from XMR-80: wait for 10
confirmations of the lock transaction (a constant 10 on this path), build, publish and confirm
the sweep. Upstream gives up constructing the sweep after 5 minutes of failures on this path and
reports an error, leaving the swap resumable.

**XMR-110** [maker-observed] The maker refuses, and disconnects the peer, when it has no record
of the swap, when the request comes from a peer other than the one that ran the setup, or when
its state for the swap is not "punished with a recorded transfer proof". A maker that punished
without ever locking XMR has nothing to reveal.

**XMR-111** [maker-observed] The "malicious swap" rule (since 4.7.9). The maker also refuses
when the swap cost it more than a quarter of the Bitcoin amount: let `btc` be the swap's
Bitcoin amount and `final` the smaller of the output values of its redeem transaction and its
punish transaction; the maker refuses when `btc - final > floor(btc / 4)`. In other words, the
maker cooperates only if both of those transactions would pay it at least about 75 percent of
the amount locked. The rule was introduced after an incident in which a taker inflated the fees
of the pre-signed transactions. An honest taker that stays within the fee limits of BTC is not
expected to trigger it.

**XMR-112** [taker] The cooperative redeem is a courtesy of the maker and can be refused or
ignored. Upstream attempts it once per run of the swap and then stops, leaving the swap in the
punished state so the user can retry later. The taker MUST NOT rely on it and MUST treat
"punished" as a loss unless and until the sweep confirms.

## 10. Monero daemon and wallet assumptions

**XMR-113** [taker] Daemon RPC surface used by the taker flow. All calls are plain Monero daemon
RPC over HTTP.

| Purpose | Call |
|---|---|
| chain tip (restore height, confirmations, scanning) | `get_height` |
| transaction by identifier, pool or mined, block index, pruned body and prunable hash | `get_transactions` with pruning |
| blocks with their transactions for scanning and the conflict search | `get_blocks.bin`, `get_block` and `on_get_block_hash` (JSON-RPC), `get_o_indexes.bin` |
| decoy selection for the sweep | `get_output_distribution.bin`, `get_outs.bin` |
| fee estimate | `get_fee_estimate` (JSON-RPC) |
| submit a transaction | `send_raw_transaction` |
| spent status of a key image | `is_key_image_spent` |
| pool contents (maker-side and Hermes paths) | `get_transaction_pool_hashes` |

A node with restricted RPC is sufficient. A light-wallet server is not: it offers none of the
block, decoy or key-image calls in this form.

**XMR-114** [safety] For the JSON calls the taker MUST require `status` to be `OK`, MUST reject
an answer with `untrusted` set (the node relayed it from a bootstrap daemon), MUST check that an
answer about a transaction names exactly the requested identifier, and MUST treat "missed" for
exactly the requested identifier as "unknown", anything else as an error.

**XMR-115** [taker] Polling and retries: confirmation and tip polling every 10 seconds; daemon
errors back off exponentially from 1 second to at most 60 seconds and never give up while the
swap is waiting; the sweep is resubmitted every 60 seconds until mined (XMR-88).

**XMR-116** [taker] Protocol assumptions built into the flow: Monero hard fork version 16
(blocks with a higher version are rejected by the scanner), RingCT outputs only, view tags
honored when present, ring size 16, CLSAG with Bulletproofs+, 10-block spendable age.

**XMR-117** [taker] Dependence on the C++ Monero wallet on the taker side. In 5.0.4 the swap
itself does not use the C++ wallet: lock verification, scanning, confirmation counting, sweep
construction and submission are done with a Rust Monero library against daemon RPC. The C++
wallet is used only around the swap, and a pure-Rust or TypeScript taker replaces each use as
follows:

| Upstream use of the C++ wallet | What it does | Replacement |
|---|---|---|
| main wallet primary address | default payout destination (XMR-84) | the product's own Monero receive address |
| main wallet mnemonic | source of the root seed (XMR-12) | the product's own seed and derivation (XMR-15) |
| main wallet history and balance | shows the payout arriving | the product's own wallet view |
| temporary wallet from `(s, v)` with transaction import | older sweep path, still present but not used by the taker flow | not needed (XMR-82, XMR-83) |
| reserve proof check | present, unused by the taker (XMR-104) | section 8 if wanted |

**XMR-118** [maker-observed] On the maker side the C++ wallet builds and signs the lock
transaction (so its output order, change and decoy selection are the reference wallet's),
reports the transaction secret key used for the transfer proof, and produces the reserve proof.
The taker therefore has to tolerate whatever a current reference wallet produces, including
additional transaction keys when one of the destinations is a subaddress.

**XMR-119** [maker-observed] Node selection, node pools, Tor routing and their failure modes
are in NET. For this part the only relevant fact is XMR-78: every statement about the Monero
chain is taken on one daemon's word.

## 11. Unknowns and vectors to capture

Each item is something the source alone does not settle, phrased as a question and the vector
that settles it.

1. **Cross-curve proof transcript.** Are the name string, the tag, the statement and
   announcement order, and the big-endian versus little-endian challenge mapping exactly as in
   XMR-33 to XMR-36? Vector: one complete maker setup reply captured from a 5.0.4 maker (key
   shares and proof bytes) that our verifier accepts, with a single flipped bit rejected; and
   one proof from our prover accepted by a 5.0.4 maker.
2. **Cross-curve proof wire form.** Is the CBOR layout of XMR-40 exact, including map key order
   tolerance and definite-length arrays? Vector: the raw bytes of that same setup reply.
3. **Pre-fix rejection.** Does a proof built with the base points as second generators fail
   against 5.0.4, and does 5.0.4 never emit one? Vector: a synthetic pre-fix proof run through
   our verifier, expected to fail at the final challenge comparison.
4. **Non-canonical ed25519 commitments.** Does a 5.0.4 verifier accept a commitment encoded with
   `y >= p`? This decides whether the optional strictness in XMR-39 can ever reject a real
   peer. Vector: an honest proof with one commitment re-encoded non-canonically, sent to a
   regtest maker.
5. **Adaptor signature bytes.** Is the 162-byte layout and the `DLEQ` transcript of XMR-48 and
   XMR-49 exact? Vector: fixed `(x, Y, sighash)` with the 162-byte output of upstream, verified
   and decrypted by our code, and the recovered key compared.
6. **Deterministic nonces.** Is XMR-56 exact (generator stream order, which bytes become `r`
   and `k`)? Vector: the same fixed inputs as item 5; our generator must reproduce upstream's
   162 bytes exactly. Only needed if we choose regeneration over persistence in XMR-55.
7. **Redeem witness.** In which order do the two signatures appear in the maker's redeem witness
   and is the taker-key signature always low `s`? Vector: a mined redeem transaction from a
   regtest swap, run through XMR-53 and XMR-52. (Shared with BTC.)
8. **Lock transaction shape.** How many outputs does a real maker lock transaction have, at
   which index is the lock output, are additional transaction keys present, is the Hermes output
   present? Vector: one stagenet or mainnet lock transaction with its swap's `(S, v)`, checked
   with XMR-64 to XMR-67.
9. **Scanning library revision.** The scanning rules in XMR-64 to XMR-68 were read from a
   revision of the Monero library a few weeks newer than the one pinned by 5.0.4. Do they differ
   in view tag handling, additional keys, the commitment check or the unlock time filter?
   Vector: the transaction of item 8 plus one with a non-zero unlock time and one with a wrong
   encrypted amount, against a 5.0.4 build.
10. **Confirmation boundary.** With the counting of XMR-71, is a sweep accepted by a daemon when
    the lock has exactly 10 confirmations? Vector: regtest, lock mined at block `h`, sweep
    submitted when the top block index is `h + 9`.
11. **Post-setup codec forms.** In the transfer proof and cooperative redeem messages, is the
    transaction key a 32-byte CBOR byte string, `s_a` a 32-element array and the swap identifier
    a 16-byte byte string, and is the positive answer's variant name spelled `Fullfilled`?
    Vector: raw bytes of one transfer proof request and one cooperative redeem answer. (Shared
    with FSM.)
12. **Reserve proof parsing.** Does a real maker proof parse with XMR-93 and XMR-94 (base58
    variant, version varint 0, the `varint` 2 before each spend-key pair) and verify with
    XMR-95 to XMR-100? Vector: one quote with a reserve proof from a live maker, plus the
    maker's peer identifier, checked against a node.
13. **Reserve proof gaps.** Do the three attacks named in XMR-102 work against the reference
    wallet's checker (inflated encrypted amount, repeated entry, torsion-shifted key image)?
    Vector: three crafted proofs on regtest. This is for the weakness record, not for
    interoperability.
14. **Fee estimate indexing.** Which element of the daemon's fee array is "normal" priority and
    does the quantization mask apply to the swept amount? Vector: one `get_fee_estimate` answer
    and the fee of an upstream sweep built against it.
15. **Exact-amount rule.** How does a maker behave when a taker's quote amount and the maker's
    locked amount differ by rounding, given XMR-66 demands equality? Vector: the XMR amount in
    the setup messages and the amount in the lock output of the same swap. (Shared with SET.)
16. **Maker tolerance of key share edge cases.** Does a 5.0.4 maker accept a taker view key
    share of zero or reject it? Only relevant to decide whether XMR-24 can ever disagree with a
    maker. Vector: setup against regtest with `v_b = 0`.
17. **Out-of-range derived share.** Not testable in practice (probability `2^-125`); recorded so
    the implementation carries the explicit check of XMR-10 rather than a panic.
18. **Reorganization policy.** Not a vector: a product decision on the threshold of XMR-70 and
    on multi-node agreement in XMR-78, to be made with the comparison step.
