# BasicSwap verifier source provenance

Status: held source admission, verification only. Updated: 2026-10-18.
Owner: swap-core. This inventory is not a legal audit or runtime activation.

The unchanged source closure comes from `basicswap/secp256k1` commit
`98679b41ab5f03bcc87a0849405de7dc34be04c4`, tree
`af6404a78f04eb9630bced18e829f93a60885b92`.
The archive URL and SHA256, and each retained file's SHA256 and size, live in
`SOURCE_MANIFEST.json`. Regenerate or check using
`scripts/vendor-basicswap-verifier.py --archive <local-archive> --write` or
`--check`. The script requires an already downloaded archive and never fetches.
Cargo does not download source. No tag signature was independently verified.

The dependency chain is BasicSwap v0.19.0 commit
`277b46b0278f1cc76199f7e847988647a1b36e38`, its pinned coincurve tag
`basicswap_v0.4`, commit `ff375ce4ac551afc99f359da784ffceeda03203f`, tree
`3661df3fcf3ad7e5b39f5fdd10b4a3b3961fe6b2`, and the C archive pinned by
that fork's `cm_vendored_library/CMakeLists.txt` and `pyproject.toml`.
The coincurve tag archive SHA256 is
`5a96faeeaf202c69ec8c1807086d5139541048dddf8b7f19a144ea9100a2f0be`.

The closure was derived from compiler dependencies of `secp256k1.c`,
`precomputed_ecmult.c`, and `precomputed_ecmult_gen.c` with recovery, generator,
Ed25519, DLEAG, and ECDSAOTVES enabled, for ARM64 native and wasm32. It also
retains conditional int128 struct headers. Tests, examples, benchmarks and
upstream witness fixtures are excluded. `src/selftest.h` is a core dependency,
not an imported test program. Other platforms require their own build evidence.

Files under `src` and `include` and `COPYING` are byte-identical upstream inputs.
Some include secret-side function definitions in shared translation units;
the source import alone does not authorize or expose signing or proving.
The build applies separately retained, reviewed verifier guards and symbol
namespacing to disposable build copies. Guard and ABI evidence belong to the
build inputs, not to an assertion that patched admission equals unsafe upstream
behavior on every malformed proof.

See `LICENSE_INVENTORY.md` for retained notices and unresolved embedded-source
ancestry. No blanket license-clearance claim is made.

The reference compatibility CI step separately builds the actual Python fork
using `scripts/setup-basicswap-verification-reference.py`. It verifies both
archive hashes, forces static vendored C selection, redirects FetchContent to
the verified local archive with its pinned hash, and checks effective CMake
cache values. Build logs and `setup-provenance.json` remain in the job's
reference setup directory. The benign oracle checks wrapper hashes separately;
those hashes alone are not a native binary provenance attestation. Upstream
PEP517 build dependencies resolve separately, so this is not a reproducible
build claim or cryptographic audit.
