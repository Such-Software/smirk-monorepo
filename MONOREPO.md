# Monorepo Developer Guide

> Status: stable · Updated 2026-09-27 · Applies to: Smirk client source

Where things live, how they fit together, and how to make changes without breaking the build.

## Why a monorepo?

Smirk's client code is split across two languages (Rust + TypeScript) and several Rust crates that need to evolve together. Shipping the chain-specific cryptography and the consumers in separate repos made cross-cutting changes painful and gave external reviewers (Mozilla AMO, App Store, security audits) opaque WASM blobs with no clear provenance.

The monorepo solves both. One source revision binds the Rust and TypeScript implementation. Exact toolchain and build inputs must be recorded before claiming byte reproducibility.

## Crates (Rust)

### `crates/monero-oxide/`

An 18-crate vendored workspace: a fork of [monero-oxide](https://github.com/monero-oxide/monero-oxide) that adds Wownero transaction support alongside the original Monero support. All workspace members are listed in the flat root `Cargo.toml`; the inner workspace declaration was removed to comply with Cargo's nesting rules.

- **Library names** (as you `use` them in Rust) are `monero_*`: `monero_oxide`, `monero_ed25519`, `monero_clsag`, etc.
- **Crates.io package names** are `wownero-*` to avoid collision with the upstream packages.
- **Dual-coin support is built in.** `RctType::ClsagBulletproofPlus` (Monero: type 6, ring 16) and `RctType::WowneroClsagBulletproofPlus` (Wownero: type 8, ring 22) coexist; the consumer picks at runtime.

See [docs/monero-wownero.md](docs/monero-wownero.md) for design notes.

### `crates/secp256k1zkp/`

Vendored copy of [`grin_secp256k1zkp`](https://github.com/mimblewimble/rust-secp256k1-zkp) v0.7.15: Grin's fork of `rust-secp256k1-zkp`. Provides Bulletproofs (BP, the original; Grin uses this, not BP+), Pedersen commitments, and aggsig that the upstream `secp256k1-zkp` Rust crate doesn't bind.

The crate is FFI to `libsecp256k1-zkp` (C). The C source is vendored in-tree at `crates/secp256k1zkp/depend/secp256k1-zkp/` (the original release used a git submodule; we replaced it with the contents at the pinned commit so monorepo clones are self-contained).

**Smirk patches applied** (all labeled with `// Smirk patch:` comments for clean upstream sync):
- `wasm-sysroot/` directory with minimal libc forward-declaration headers so clang's wasm32 frontend can compile the C source
- `build.rs` adds `wasm-sysroot` as an include path when targeting wasm32
- Rust sources alias `size_t` to `usize` locally (the upstream `libc` crate doesn't expose `libc::size_t` on wasm32-unknown-unknown); `core::ffi::*` replaces `libc::c_int` / `c_uchar` / `c_uint` / `c_void`

Consumed by `crates/grin-ext/` via path dep.

### `crates/smirk-wasm/`

The wasm-bindgen wrapper. Single WASM bundle that exposes:

- **Monero/Wownero functions:** `validate_address`, `parse_tx`, `derive_key_image`, `derive_output_key_image`, `compute_key_image`, `estimate_fee`, `sign_transaction`. The `coin: "xmr" | "wow"` field on transaction params selects between Monero (ring 16, RCT type 6) and Wownero (ring 22, RCT type 8) at runtime.
- **Grin functions:** seed/key derivation, slatepack address (Grim-compatible), Schnorr sign/verify, slate v4 parse/round-trip, Pedersen commit, Bulletproof create/verify/rewind. See [docs/grin.md](docs/grin.md) for the full export list.
- **BTC/LTC functions:** `btc_derive_address` (P2WPKH or P2TR for either chain, mainnet or testnet), `btc_sign_psbt` (base64 PSBT in/out). Network passed as a string (`"btc-mainnet"`, `"ltc-mainnet"`, etc.).

Output: `crates/smirk-wasm/pkg/` (gitignored, produced by `make wasm`).

### `crates/grin-ext/`

Smirk's Grin / Mimblewimble protocol implementation. Built up from primitives (HMAC-SHA512, k256 / secp256k1zkp, ed25519, etc.) rather than forked from upstream `grin-wallet`, because we need to extend it with features that don't exist upstream (atomic-swap adaptor signatures, NRD-kernel time-locks, custom slate workflows).

Currently shipped: seed → extended key, BIP32 child derivation, slatepack address (Grim-verified), Schnorr sign/verify (single + multi-party + adaptor), SlateV4 types + JSON round-trip + compact binary, Pedersen + Bulletproofs, slatepack codec, full slate construction (standard + invoice), NRD kernels, transaction wire-format assembly, and payment proofs, cross-validated against `grin_wallet_libwallet` 5.4.0. See [docs/grin.md](docs/grin.md) for the full status table.

### `crates/btc-ext/`

Smirk's BTC and LTC support, built on [rust-bitcoin](https://github.com/rust-bitcoin/rust-bitcoin) v0.32. One crate covers both chains because Litecoin is byte-compatible with Bitcoin at the consensus and transaction layer; the only differences that matter to a wallet are address-encoding parameters, which we model in [`network.rs`](crates/btc-ext/src/network.rs).

Currently shipped:
- **BIP32 / BIP39 derivation**: mnemonic → master xprv → child xprv along an arbitrary BIP32 path. Test-vectorized against the Trezor canonical all-abandon mnemonic.
- **Address derivation**: P2WPKH (BIP84, `bc1q…` / `ltc1q…` / `tb1q…` / `tltc1q…`) and P2TR (BIP86 key-only, `bc1p…` / `ltc1p…`). bech32 / bech32m encoding done via the `bech32` crate so we can use LTC's HRPs (`ltc`, `tltc`); rust-bitcoin's own `Address` type is BTC-only.
- **PSBT signing**: base64-in / base64-out. Walks per-input `bip32_derivation` maps; signs every input whose origin matches the supplied xprv, leaves the rest untouched.

Test vectors include the canonical BIP84 and BIP86 reference values from the BIPs themselves. See `crates/btc-ext/src/{bip32,address}.rs` for the unit tests.

UTXO selection, fee estimation, and tx broadcast are deliberately out of scope here: those live in `@smirk/core` (TypeScript, infrastructure-aware) and call this crate via the WASM bridge.

### `crates/swap-core/`

Adaptor-signature primitives and atomic swap state machine. Currently a stub: implementation lands when the protocol design has solidified. See [docs/swap-core.md](docs/swap-core.md).

## Packages (TypeScript)

npm workspace at the monorepo root. All packages share `tsconfig.base.json` and use vanilla `tsc` for builds (no bundler at the lib level; bundling happens at the consumer level via Vite for the extension, etc.).

### `packages/wasm/`: `@smirk/wasm`

Thin TypeScript wrapper around the wasm-bindgen output at `crates/smirk-wasm/pkg/`. Exposes every Grin/Monero/Wownero/aggregate function organized into `monero` and `grin` namespaces with TypeScript types. Consumers must call `await initialize()` once before using.

```ts
import { initialize, grin } from '@smirk/wasm';
await initialize();
const addr = grin.slatepackAddress(mnemonic, 0, 'mainnet');
```

### `packages/core/`: `@smirk/core`

Shared TypeScript code consumed by the browser extension, mobile app, and desktop app. Imports zero WASM: stays loadable in any context (browser, service worker, Node, Deno).

Currently shipped:
- **API client**: `SmirkApi` class + singleton `api`; covers auth, keys, link tips, social tips, wallet UTXO (BTC/LTC), wallet LWS (XMR/WOW), Grin scan + slatepack relay, prices/sparklines, blockchain heights. Bearer-token auth, 30s timeout, exponential-backoff retries on 5xx for idempotent endpoints.
- **Crypto**: PBKDF2-SHA256 (WebCrypto, 600k iters) + XChaCha20-Poly1305 for at-rest seed encryption; secp256k1 ECDH for tip envelopes; BIP-137 Bitcoin message signing for `extensionRegister` proof-of-key-control.
- **Address derivation + validation**: bech32 P2WPKH for BTC/LTC, Cryptonote (prefix + spend + view + Keccak checksum, Monero base58) for XMR/WOW, slatepack bech32 for Grin.
- **HD wallet**: BIP39 mnemonic ↔ seed, BIP32 secp256k1 derivation for BTC/LTC, three derivation generations (v1 legacy / v2 buggy SLIP-10 / v3 Cake-compatible) for XMR/WOW so old wallets can be swept.
- **Nostr identity plane**: seed-derived identities, an identity vault, NIP-05 resolution with TOFU pinning, NIP-07 provider plumbing, NIP-98 auth, NIP-59 gift-wrap.
- **Messaging**: NIP-17 encrypted DMs behind a swappable transport seam.
- **Payment transports**: Grin slatepack over the backend relay or over Nostr gift-wrap, plus the client-side pending overlay.
- **Chain data plane**: a provider seam over the API, defaulting to the backend.
- **v0.2 to v0.3 migration**: legacy-seed detect/decrypt and the legacy-cleanup fund-safety gate.
- **Types**: `AssetType`, tip and key shapes used at the API surface.

Chain-specific transaction crypto lives in `@smirk/wasm` (Rust). The wallet shells compose `@smirk/core` + `@smirk/wasm` + their own UI layer.

### `packages/assets/`: `@smirk/assets`

Pure-data registry of every chain Smirk supports. The "what is BTC, what is XMR, what is Grin" answer in one place: decimals, ticker, display name, derivation paths, network metadata, capability flags (segwit / taproot / MWEB / payment proofs / NRD kernels / view tags / …), confirmation requirements, swap-route support.

Definitions are JSON-serializable and import nothing chain-specific. Crypto functions live elsewhere (`@smirk/wasm` for WASM-backed chains, `@smirk/core` for pure-JS); consumers compose registry data with adapter code at the call site.

Discriminated by chain family (`utxo` / `cryptonote` / `mimblewimble`) with per-family feature blocks so chain-specific quirks (LTC's MWEB, Grin's payment proofs) don't leak into UI code as `if (asset === 'ltc')` branches.

Static-first, dynamic-capable: the 5 built-ins (`btc`, `ltc`, `xmr`, `wow`, `grin`) register at module load; `registry.register(def)` adds further chains without recompiling the package.

```ts
import { registry, listAssets, ASSET_IDS } from '@smirk/assets';

const btc = registry.mustGet(ASSET_IDS.BTC);
console.log(btc.decimals);  // 8

for (const asset of listAssets({ swapRoute: 'thorchain' })) {
  console.log(asset.ticker);  // BTC, LTC, XMR
}
```

44 unit tests cover the registry behavior plus per-asset sanity checks (WOW decimals = 11 not 12, XMR ring size = 16, Grin slate version, etc.).

See [docs/UI_DESIGN.md](docs/UI_DESIGN.md) Principle 6 for the design rationale: no hardcoded `if (asset === 'btc')` branches anywhere in the wallet UI; everything iterates over the registry.

### `packages/extension/`: `@smirk/extension`

Browser extension (Chrome MV3 + Firefox), Vite + Preact. The canonical v0.3 Smirk wallet on browsers: full wallet flows (create/import/unlock, per-asset send/receive for BTC/LTC/XMR/WOW/Grin, social tipping with two-phase create + client-side backup, per-asset detail screens, dapp `window.smirk` injection with a privacy-toggle in Settings). See [packages/extension/README.md](packages/extension/README.md) for the current scope table and architecture notes.

```bash
make ext-chrome   # builds packages/extension/dist/  (load as unpacked Chrome extension)
make ext-firefox  # same dist/, but with Firefox manifest
```

The vite config at `packages/extension/vite.config.ts` copies the WASM bundle from `crates/smirk-wasm/pkg/` into `dist/wasm/` so the MV3 service worker can `fetch()` it at runtime, and bundles `src/content/index.ts` + `src/inject/index.ts` as standalone IIFEs (Chrome content/page scripts can't import ES modules). Run `make wasm` first if you haven't built the WASM bundle yet.

### `packages/dapp-api/`: `@such-software/smirk-dapp-api`

Transport-agnostic dapp injection layer. Wire protocol (JSON-RPC-shaped envelope), `WalletHandler` dispatcher, `WalletProvider` / `OriginPermissionStore` / `ApprovalHandler` interfaces. The extension wires platform-specific adapters (`chrome.runtime.sendMessage`, `chrome.windows.create` for approvals, `chrome.storage.local` for permissions); future Capacitor mobile + Tauri desktop builds will swap in their own adapters around the same handler.

### `packages/desktop/`: `@smirk/desktop`

Tauri 2.x desktop wallet shell (Windows/macOS/Linux, v0.3.0 release target) with an embedded dapp browser. Wraps the extension popup via a `chrome.*` shim (storage backed by the fixed native snapshot owner); each browser tab is a borderless `WebviewWindow` positioned over the wallet UI's frame slot.

### `packages/ui/`: `@smirk/ui`

Shared Preact components plus the theme registry, so every shell (extension, desktop, mobile) renders the same primitives. Components read chain facts from `@smirk/assets` instead of branching on asset id.

### `packages/swap/`: `@smirk/swap`

Swap orchestration behind one `Swap` interface. `TrocadorSwap` implements quotes, trade creation and status. `ThorchainSwap` is a stub; native atomic swaps are future work.

### `packages/dapp-browser/`: `@smirk/dapp-browser`

Embedded-browser shell abstraction: `DappBrowserController`, navigation / tab / history types, bookmarks, and a `MockController` for tests. Platform implementations live in the shells (`packages/desktop/` for Tauri).

### `packages/keymap/`: `@smirk/keymap`

Cross-platform keyboard-shortcut registry: the canonical action set plus per-platform bindings. Each shell dispatches on `actionsFromEvent(event, platform)` in one keydown handler rather than scattering listeners.

### `packages/e2e/`: `@smirk/e2e`

Playwright end-to-end suite that drives the real extension UI against a running backend. It has no `build` script, so `make libs` skips it, and it runs out of band from the unit gate.

### Planned (not yet populated)

- `packages/mobile/`: Capacitor app (iOS + Android), v0.4

## Git subtree workflow

Three crates are imported via `git subtree`, preserving full upstream history:

| Path | Upstream | Purpose |
|---|---|---|
| `crates/monero-oxide/` | `monero-oxide/monero-oxide` (forked at `Such-Software/monero-oxide`) | Monero + Wownero transaction library |
| `crates/smirk-wasm/` | `Such-Software/smirk-wasm` | wasm-bindgen wrapper |
| `crates/secp256k1zkp/` | `mimblewimble/rust-secp256k1-zkp` | Grin's secp256k1-zkp Rust bindings |

### Pulling Monero upstream changes

```bash
git fetch upstream-monero-oxide
git subtree pull --prefix=crates/monero-oxide upstream-monero-oxide main --squash
```

Conflicts will land in `crates/monero-oxide/**/Cargo.toml` (the package-rename diffs) and possibly the root `Cargo.toml` if upstream changed their workspace structure. Resolution rule: keep `wownero-*` package names locally, take upstream's version bumps and structural changes. See `crates/monero-oxide/PUBLISHING.md`.

### Pulling secp256k1zkp upstream changes

```bash
git remote add upstream-secp256k1zkp https://github.com/mimblewimble/rust-secp256k1-zkp.git  # one-time
git fetch upstream-secp256k1zkp
git subtree pull --prefix=crates/secp256k1zkp upstream-secp256k1zkp main --squash
```

Then re-apply our wasm32 patches if upstream conflicts (look for `// Smirk patch:` comments). The patches are localized to four Rust files (`ffi.rs`, `lib.rs`, `aggsig.rs`, `pedersen.rs`) and one `build.rs` change, plus the in-tree `wasm-sysroot/` directory.

### Pushing back to the standalone monero-oxide fork (for crates.io publish)

The `wownero-*` crates are published from the standalone [Such-Software/monero-oxide](https://github.com/Such-Software/monero-oxide) repo so external Rust consumers can depend on them.

```bash
git subtree push --prefix=crates/monero-oxide fork-monero-oxide main
```

## Remotes

The repo expects three remotes for the subtree workflow:

```bash
git remote add origin git@github.com:Such-Software/smirk-monorepo.git
git remote add upstream-monero-oxide https://github.com/monero-oxide/monero-oxide.git
git remote add fork-monero-oxide git@github.com:Such-Software/monero-oxide.git
```

A fresh clone has only `origin`; add the other two if you'll be doing subtree sync work.

## Build orchestration

```bash
make build       # Rust workspace + WASM bundle + TypeScript workspace
make test        # cargo test --workspace, then npm test across packages/*
make check       # fast cargo check (no binaries)
make wasm        # just the WASM bundle
make wasm-smoke  # runtime smoke test against the Node WASM build
make libs        # shared TS libraries, in derived topological order
make ext-chrome  # loadable Chrome MV3 build at packages/extension/dist/
make ext-firefox # same dist/, Firefox manifest
make clean       # wipe target/, pkg/, dist/, node_modules/
```

`make wasm` runs `cargo build -p smirk-wasm --target wasm32-unknown-unknown --release` (with `--remap-path-prefix` so the build is byte-reproducible across checkouts), then `wasm-bindgen --target no-modules` against the output, then a `crates/smirk-wasm/postprocess.mjs` pass. `no-modules` emits a self-contained IIFE that loads in any WebView (extension, Capacitor, Tauri) without bundler-specific plugins; `--target web` was dropped because wasm-bindgen emits unresolved `env` placeholder imports that no bundler resolves out of the box (see `docs/ARCHITECTURE.md` "Build-pipeline gotchas"). The postprocess step stubs those C `env` imports and appends an ESM re-export so `@smirk/wasm` can import the IIFE-bound symbol. The wasm-bindgen lib version in `Cargo.lock` and the installed `wasm-bindgen-cli` version must match exactly; CI installs the matching CLI version automatically, and locally you can run `cargo install -f wasm-bindgen-cli --version <version-from-Cargo.lock>` if you hit a version-skew error.

## Adding a new Rust crate

1. `mkdir -p crates/your-crate/src`
2. Create `crates/your-crate/Cargo.toml` (use a sibling crate as a template)
3. Add `crates/your-crate` to `[workspace.members]` in the root `Cargo.toml`
4. `cargo check --workspace` to verify

## Reproducibility for reviewers

For Mozilla AMO, App Store, Play Store, or security-audit reviewers:

```bash
git clone https://github.com/Such-Software/smirk-monorepo.git
cd smirk-monorepo
make build
# WASM bundle: crates/smirk-wasm/pkg/
```

Every byte of crypto code is in `crates/`. No precompiled blobs sourced from npm. No build-time downloads beyond the locked dependency manifests (`Cargo.lock`).

## Maintenance checklist

- [ ] Behavior and commands match the current source.
- [ ] Verification and failure conditions are described.
- [ ] Planned work is distinguished from available features.
- [ ] No private operational evidence or credential values are included.
