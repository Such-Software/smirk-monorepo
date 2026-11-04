# License and embedded-source inventory

Status: held source review. Updated: 2026-10-18. Owner: swap-core.

| Retained source | Evidence retained in original source | Scope and limitation |
| --- | --- | --- |
| Core secp256k1 and public headers | `COPYING`, MIT, copyright 2013 Pieter Wuille; per-file notices | Original notices remain unchanged. |
| DLEAG | `src/modules/dleag/main_impl.h`, MIT, tecnovert 2020-2024 | Shared file also defines secret-side functions; those APIs are outside this capability. |
| OtVES | `src/modules/ecdsaotves/main_impl.h`, MIT, tecnovert 2020-2021 | Only verification is in scope. |
| Generator and recovery | Original MIT notices in module headers | Retained dependencies, not independent application APIs. |
| Ed25519 module glue | `src/modules/ed25519/main_impl.h`, MIT, tecnovert 2020 | Does not establish the exact origin of every embedded ref10 file. |
| SHA512 implementation | `src/modules/ed25519/sha512/hash_sha512_cp.h`, Colin Percival 2005, 2007, 2009, two-clause BSD notice | Full notice remains in the original header. Binary redistribution must reproduce its notice, conditions and disclaimer in accompanying material. |
| Ed25519 ref10, common/utils and core/scalarmult headers | Archive contains libsodium-style names and implementation; several files lack individual attribution text | Exact imported libsodium/ref10 revision and complete third-party notice ancestry remain unresolved. This is an explicit source-admission review item, not an invented relicensing claim. |

The pinned archive has no submodules, and its README/docs do not name an exact
embedded ref10 base. Canonical path history currently points to commit
[`a025db1ca0a0ba11b6c8fdb4eb4b813a8110ba58`](https://github.com/basicswap/secp256k1/commit/a025db1ca0a0ba11b6c8fdb4eb4b813a8110ba58)
with message `Rebase`, rather than an attributed original import.
The candidate [libsodium 1.0.18 ref10 source](https://github.com/jedisct1/libsodium/blob/1.0.18/src/libsodium/crypto_core/ed25519/ref10/ed25519_ref10.c)
shares substantial text with the embedded file, but this does not prove that
revision is the source base. The [candidate libsodium license](https://github.com/jedisct1/libsodium/blob/1.0.18/LICENSE)
is ISC. Its verbatim notice is retained in `notices/libsodium-candidate-LICENSE`,
from canonical commit `45b09a607d596e40adbff9ab812e47d85175c053`.
The immutable URL and SHA256 are in `notices/libsodium-candidate-provenance.json`.
This additional notice preserves relevant attribution without asserting that
this revision is the exact ancestor or replacing the archive's declarations.

The reference Python coincurve fork declares MIT OR Apache-2.0 and embeds a CFFI
MIT notice. Those wrapper files are not copied into this C source closure, and
their license does not replace the C dependency notices.

Before binary distribution, complete the embedded-source attribution review and
carry all required source and binary notices. This inventory records evidence
and uncertainty; it is not a legal opinion.
