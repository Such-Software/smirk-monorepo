# Testing strategy

> Status: stable · Updated 2026-10-27 · Applies to: Smirk client source

Three layers, each catching a different class of bugs. Each layer requires
the previous one to be green before it's worth running.

```
                    Layer 3:  End-to-end
                  ┌──────────────────────┐
                  │  Production extension │
                  │  + mobile + backend   │
                  │  vs grin-wallet GUI   │
                  └──────────────────────┘
                          ▲
                Layer 2:  Cross-implementation interop
              ┌────────────────────────────────────────┐
              │  Our WASM ↔ grin-wallet via fixtures   │
              │  Our WASM ↔ Grin reference validation  │
              └────────────────────────────────────────┘
                          ▲
                Layer 1:  Unit tests + WASM smoke
              ┌────────────────────────────────────────┐
              │  cargo test --workspace --lib          │
              │  Node smoke harness against every      │
              │  WASM export                           │
              └────────────────────────────────────────┘
```

## Layer 1: unit tests + WASM smoke (every commit)

**Status: active.** The Rust unit tests run in CI on every push
(`.gitea/workflows/ci.yml`, `cargo test --workspace --lib`). The WASM
smoke is a local gate only: no workflow runs it, and `make test` does
not include it.

### Rust unit tests

`cargo test --workspace --lib` runs the unit tests; this is the CI gate.
`make rust-test` runs the unqualified `cargo test --workspace`, which
additionally pulls in vendored monero-oxide integration tests that
require a local monerod on 127.0.0.1:18081. Each crate has its own
test module per file:

| Crate | Coverage focus |
|---|---|
| `crates/monero-oxide/` | RctType variants (incl. Wownero), address codecs, ringct ops |
| `crates/grin-ext/` (unit) | seed derivation, bip32, secp256k1, switch-commitment blind derivation, slatepack address, Schnorr (single + multi-party + adaptor), slate v4 (JSON + binary), Pedersen, Bulletproofs, kernels (incl. NRD), slatepack codec (armor + bin + age encryption), 6 wallet orchestrators, payment proofs |
| `crates/grin-ext/tests/grin_wallet_compat.rs` | cross-validation against `grin_wallet_libwallet`, see Layer 2 below |
| `crates/grin-ext/tests/grin_recovery_vectors.rs` | output recovery from depth-3, depth-4 and legacy proof builders, both switch types, plus wrong-seed and mismatched-commitment negatives |
| `crates/btc-ext/` | BIP84/BIP86 derivation, PSBT build + sign + extract, fee estimation |
| `crates/secp256k1zkp/` | covered via `cargo test`; mostly the C lib's own self-tests |
| `crates/smirk-wasm/` | exposed Monero/Wownero/Grin functions, subaddress derivation and key-image guards, atomic-amount string deserialization, outgoing view-key freshness |
| `crates/swap-core/` | Disabled BasicSwap codec, connection messages, encrypted outbox and browser bindings; explicit feature checks in CI |

**Conventions per module:**
- Round-trip tests for every (encode, decode) pair
- Golden vectors for any deterministic crypto operation, with **independent
  verification source documented in the test** (e.g. python `hmac`, Node
  `crypto`, real grin-wallet output committed to source as fixture)
- Adversarial tests: rejection of wrong inputs (wrong nonce, wrong message,
  tampered signature, mismatched checksum, ...)
- Real upstream fixtures wherever available (e.g. `slatepack` module
  decodes a fixture from `grin-wallet/api/src/owner_rpc.rs` doc-tests)

### WASM runtime smoke

`scripts/wasm-smoke.mjs` loads the Node-target WASM build
(`crates/smirk-wasm/pkg-node/`) and exercises a representative subset
of every exported function. Catches a class of bugs that native unit
tests miss:
- wasm-bindgen typing mismatches between Rust and TS
- WASM build pipeline regressions (wrong wasm-bindgen-cli version,
  missing exports, etc.)
- `target_arch = "wasm32"` cfg gates that compile but don't actually
  function

Runs via `make wasm-smoke` (which builds the Node-target bundle first).

**Known smoke limitations (Node only; browser is unaffected):**
- Pedersen commit + Bulletproof create/verify call into
  `libsecp256k1-zkp`'s `malloc` path, which Node's `--target nodejs`
  WASM loader can't satisfy (eager import resolution; no host malloc
  in Node's WebAssembly env). The browser's `--target no-modules`
  build ships an `env`-stub postprocess
  (`crates/smirk-wasm/postprocess.mjs`) that satisfies these imports
  at instantiate time, but the Node target uses a different glue
  format that bypasses the postprocess. Native unit tests in
  `crates/grin-ext/src/bulletproof.rs::tests` cover them.
- The browser-based Playwright harness DOES close this gap and is built:
  `packages/e2e` drives the real extension in Chromium against a running
  backend, so the WASM paths Node cannot load are exercised where they
  actually ship. Run it with `npm test -w @smirk/e2e`. See
  `packages/e2e/README.md`; it is the client release gate, not an aspiration.

## Layer 2: cross-implementation interop (per release candidate)

**Status: implemented Grin primitives and a fundless BasicSwap message subset.** The
grin-ext crate runs `grin_wallet_libwallet` (a pinned rev of the
jwinterm/grin-wallet fork, resolving to 5.4.0-alpha.1) and
`grin_keychain` (declared 5.3.3, resolving to 5.4.0) as
**dev-dependencies** and cross-validates
load-bearing primitives + full ceremony round-trips against them. This
catches a class of bug that internal tests can't: a sign convention or
serialization choice that's internally consistent but doesn't match
what the network actually requires.

See `crates/grin-ext/tests/README.md` for the strategy doc. Real
example caught: c78aff0. `sender_blind_excess` returned
`inputs − outputs − offset` (wrong by sign), all 100+ internal tests
passed because both sides used the same wrong convention, but a real
mainnet broadcast would have failed at kernel verification.

### Grin cross-validation tests

`crates/grin-ext/tests/grin_wallet_compat.rs`:

- `sender_blind_excess` sign convention matches `grin_wallet_libwallet`
- `derive_blind` byte-equivalent with `grin_keychain::ExtKeychain::derive_key`
  across 5 cases (different paths, both switch types)
- Depth-3 and depth-4 derivations diverge, which is what makes the
  depth-3 fallback in `derive_input_blind_with_fallback` mandatory
- `pubkey_to_commitment` agrees with `secp256k1zkp::Commitment::from_pubkey`,
  the conversion grin-wallet uses to build the final kernel excess
- `partial_sign` matches `grin_aggsig::sign_single`
- `identify_output` recovers the child index from a commitment + value,
  the enabler for stateless scan-based spend
- A slate from `sender_init_s1` parses in
  `grin_wallet_libwallet::Slate::deserialize_upgrade` with fields intact
- `create_send_transaction` builds a full S1 slate the reference accepts,
  parsing inputs, change output and sender participant correctly
- Full S1→S2→S3 round-trip: our slate fed through the reference's
  verifier produces a valid aggregate signature against the kernel
  commitment derived from the on-chain outputs/inputs
- Full I1→I2→I3 round-trip: same, inverse direction
- Binary slate round-trip (`SlatepackBin` codec ↔ reference's `v4_bin`)
- `random_secret_nonce` distribution sanity check

`crates/grin-ext/tests/grin_recovery_vectors.rs` adds 6 more, the
acceptance gate for seed-only output recovery. Commitments and
bulletproofs are built with grin's own `ProofBuilder` /
`LegacyProofBuilder` and `ExtKeychain`, then `recover_output` must
return the exact value and the exact `Identifier` byte for byte:
depth-3 (Grim) v3, depth-4 (Smirk) v3, depth-4
`SwitchCommitmentType::None`, the legacy builder, plus negatives for a
wrong seed and a mismatched commitment. Self-generated proofs would be
circular, so the proofs come from grin's reference code.

Dev-deps don't ship in the production WASM bundle: `grin_wallet_libwallet`
is a `[dev-dependencies]` entry, used by `cargo test` only.

### BasicSwap browser interoperability

Required source CI runs the separate `npm run test:basicswap -w @smirk/e2e`
suite in Chromium and Firefox. It covers storage, compiled Rust/WASM, the worker
runtime and a pinned upstream Nostr transport process. It supplies L0-L2 message
and recovery evidence, not wallet settlement qualification. The
[E2E owner](../packages/e2e/README.md#basicswap-native-swaps-v032-qualification)
defines invocation, implemented coverage and the additional v0.3.2 release cases.

### Upstream fixtures (committed, expand as bugs are found)

We also commit real-world output from `grin-wallet` / Grim:

- `crates/grin-ext/src/slatepack.rs::FIXTURE`: real slatepack from
  `grin-wallet/api/src/owner_rpc.rs`, verified to dearmor + parse +
  re-encode losslessly through our types
- `crates/grin-ext/src/slate.rs::FIXTURE_I2`: real slate v4 JSON,
  verified to round-trip through SlateV4 types

**To add for other chains:**
- BTC: a real PSBT from Sparrow / Bitcoin Core, verified to round-trip
- XMR: a real signed tx from monero-wallet-cli, verified to parse

### Grin mainnet qualification

Funded qualification uses dedicated wallets and an explicit transfer-and-fee
budget. The fundless browser lanes and independent Grin reference tests run
first. They do not establish a successful mainnet transfer.

The release evidence must cover standard sends and invoices in both directions,
with another Smirk wallet and an independent Grin wallet. Exercise Tor delivery
and manual encrypted slatepack recovery, including an interrupted delivery,
restart, exact reply reuse and final chain reconciliation. Record the selected
backend and artifact for each case. Default and community backends require
separate results; an absent peer or failed transport is incomplete evidence.

The [Grin E2E procedures](../packages/e2e/README.md#grin-transfers) own the
implemented fundless lanes and funded prerequisites. Preserve unresolved
transactions and recovery records after a failed run.

### Manual fixture cross-check

For features where automated cross-impl testing is infeasible (e.g. UI
flows in grin-wallet GUI), the check is run by hand before each release
and recorded here.

Currently captured: the slatepack address derivation manually verified
against Grim GUI for the standard zero-entropy BIP39 mnemonic.
Live-network round-trips follow the procedure in `docs/SEND_FLOW.md`,
"Testing strategy: small mainnet amounts, no testnets".

## Layer 3: end-to-end test matrix (pre-release)

For 0.3.8 track each change against the [release scenarios](RELEASE-0.3.8-TESTS.md).
Record the strongest result actually observed for each platform and asset.

**Status: harness in place.** `packages/extension/` is the production
extension and `packages/e2e/` the end-to-end harness, so this matrix
runs before each public release.

Automated: `npm run e2e -w @smirk/e2e` builds the extension
(`packages/e2e/scripts/build-extension.sh`) and runs the Playwright
specs in `packages/e2e/tests/` against `BACKEND_URL`. Run the suite
through the package scripts. The obsolete GitHub E2E workflows have been
removed. Gitea runs the fundless BasicSwap source suite separately, but not this
packaged-wallet suite. A release needs an explicit recorded E2E run; source CI
does not supply package or settlement evidence. Keep the
configured private reporter and skip guard. Reporter overrides, screenshots,
traces and video capture are refused because wallet tests handle recovery
phrases and passwords. The reporter records test status without page snapshots,
assertion values or browser-console output.

`fundless-release-review.spec.ts` exercises fresh-wallet registration, the
coin-detail Send shortcut, optional password settings, popup reopen and
cross-window Lock against a disposable local backend. It generates its wallet
at runtime and performs no funded send. Passing it does not establish live
chain, packaged desktop or store acceptance.

### Local swap control lifecycle

After building the shared libraries with `make libs`, run
`npm run typecheck:local-swaps -w @smirk/e2e` and
`npm run test:local-swaps -w @smirk/e2e`. Required Linux source CI runs
this lane with its already-installed Chromium. No backend, extension build,
wallet, native profile or running BasicSwap process is needed.

The lane mounts the actual `SwapTab`, `LocalSwapControl` and desktop
`createLocalSwapHandlers` bridge. Only named native IPC responses are synthetic.
It covers separate publication and acceptance consent, exact identifiers,
uncertain outcomes, recovery-only reopen, wallet/backend changes, stale replies,
and lock/unmount. An uncertain taker command without an acknowledged bid stays
closed; its offer identifier is never used as a bid status identifier.
Page-context HTTP and WebSocket attempts are denied before
any page is created, with mandatory positive controls. Capture and retries stay
disabled. Browser/OS DNS and other transports are outside this lane.
These are component and bridge lifecycle checks, not evidence of native custody,
engine persistence, packaged desktop execution or funded settlement. Existing
cryptographic and transport browser suites remain separate.

The optional peer observation shows a fixed public stage and its last local
check time. New commands clear it, restart omits it, and failed refresh leaves
only an explicitly last-known observation. Terminal stages do not establish
chain finality, recovered amounts or complete settlement. No polling is added.

The rest of this section is what stays hand-run.

### Per-asset send / receive

For each of `BTC | LTC | XMR | WOW | GRIN`:
- [ ] Create a default 12-word wallet and an optional 24-word wallet.
      Check that backup verification includes both halves of a 24-word phrase.
      Restore both wallets and compare their original addresses.
- [ ] Receive: external sender funds an address; UI shows confirmed balance
- [ ] Send: spend to an external address; tx confirms on-chain
- [ ] Send to another Smirk user (social tip flow): pending → confirmed →
      claimed
- [ ] Migration / sweep of v1 / v2 wallet addresses (existing tech debt)

### Grin-specific

- [ ] Sync slatepack send: copy-paste flow with another Smirk wallet
- [ ] Sync slatepack send: copy-paste flow with grin-wallet GUI (Grim)
- [ ] Async (encrypted) slatepack send to a known recipient address
- [ ] Slatepack address shown in UI matches Grim for the same seed
- [ ] Grin atomic swaps require their own implemented protocol and funded
      qualification; transfer tests do not qualify a swap pair.

### dApp connect flow

- [ ] `window.smirk.connect(['xmr'])` returns only the requested asset's keys
- [ ] Approval popup shows raw origin URL, not page-spoofable favicon
- [ ] Per-origin approval persists across browser restarts

### Cross-platform

- [ ] Chrome MV3 build: install + run + send + receive
- [ ] Firefox build: install + run + send + receive
- [ ] Desktop: install, restored unlock, native HTTP quote, send and receive.

Mobile is future work and is not a v0.3 release surface.

### Migration paths

- [ ] Existing smirk-extension v0.2.x user upgrading: balances correct,
      seed unchanged
- [ ] Existing user with private LWS mode (v0.3+): self-hosted LWS still
      reachable, scans complete

## What we explicitly DON'T test

- **Mock responses as integration evidence.** Unit tests use controlled
  providers to exercise errors and races. They do not establish compatibility
  with a real backend. Integration tests use a real disposable backend, and
  an unavailable required backend is a blocked check, not a pass.
- **Mocked-out crypto.** Crypto round-trips against the real implementation
  always, never a stub that "pretends to verify."

## Adding tests

### Rust

When you add a public function, add at least:
1. One round-trip test (if applicable)
2. One golden-vector test if the function is deterministic, with the
   golden value computed independently and the source documented in a
   comment
3. One adversarial test that the function rejects malformed / wrong inputs

If the function is exposed to JS via `crates/smirk-wasm/`, add a smoke
call to `scripts/wasm-smoke.mjs` so the export is validated end-to-end
through wasm-bindgen.

### TypeScript

Tests live next to the code they cover as `src/**/*.test.ts`
(`.test.tsx` as well in `@smirk/ui`) and run under `node --test` with
`tsx`. Drop a new file beside the module and it is picked up
automatically; there is nothing to register. Run one package with
`npm test -w @smirk/<pkg>`. The quoted glob is expanded by `node --test`
rather than the shell, so it needs the Node version CI pins (22).

The unit gate runs the eight packages listed explicitly in
`.gitea/workflows/ci.yml`; add new packages to that list. They are
listed rather than filtered because npm has no workspace exclusion and
the packaged-wallet `@smirk/e2e` tests need a browser and backend. The separately
selected BasicSwap source suite uses loopback fixtures and runs in required CI.

## Verification checklist

- [ ] Run the checks appropriate to the changed layer and feature flags.
- [ ] Separate source fixtures from package, service and chain evidence.
- [ ] Record actual case execution, refusals and unavailable prerequisites.
- [ ] Keep native swaps closed until the E2E owner's pair and recovery criteria pass.
