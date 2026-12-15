# Ethereum upgrade and recovery

Run the local core, browser and backend checks before shipping the wallet.
Use disposable profiles and the backend's isolated Anvil fixture. No real
wallets, node URLs or funded accounts are inputs.

## Client checks

Build the wallet WASM and workspaces first. Run from the client root.

```sh
npm run build -w @smirk/core
(cd packages/core && node --import tsx --test src/__tests__/ethereum.test.ts)
npm run test:layout -w @smirk/e2e -- ethereum.spec.ts
```

These cover derivation and signing, transfer review, recovery and receipt
changes. The layout suite checks three window sizes in Chromium, Firefox
and Firefox with fingerprinting resistance enabled.

## Packaged Chrome check

Follow `docs/ethereum-rehearsal.md` in the Smirk backend for the public
contract snapshot and local toolchain. Install Playwright Chromium. Use
absolute paths. Keep browser logging, tracing and video capture off.

```sh
export SMIRK_CLIENT=/absolute/path/to/client
export ETH_REHEARSAL_PREVIOUS=/absolute/path/to/previous/chrome
export ETH_REHEARSAL_CANDIDATE=/absolute/path/to/candidate/chrome
export ETH_REHEARSAL_STATE=/absolute/path/to/captured/state.json
export ANVIL_BIN=/absolute/path/to/anvil
cd /absolute/path/to/backend
cargo test --locked --offline --lib infra::eth::transfer -- --include-ignored --nocapture
```

Check the printed browser and package versions, snapshot height and four
passing Rust tests. The packaged peer must show all three launches for each
of ETH, USDC, USDT and DAI plus a separate DAI revert on the candidate.
Missing package variables select a different, core-only run.

The previous package signs against a local chain. After the node accepts
the transaction, we discard its reply. A fresh browser process loads the
candidate over the same profile and must find the original hash. A changed
receipt during acknowledgment must leave it saved. A second restart must
show the correct account balances and allow the next valid review while
rejecting a wrong chain, missing gas and a different token. Each chain
consumes exactly one nonce. The additional DAI run must show a revert,
then a failed payment with the fee charged and no token delivery.

The fixture injects an encrypted keystore and offline authentication.
Browser requests reach the backend transaction routines through private
pipes. The test does not cover onboarding, production HTTP routing, live
gateway permissions, store installation or mainnet propagation.

## Fractional amounts and alternate seed lengths

Run the command below from the backend after the packaged upgrade test.
Keep both package paths set. Use the candidate for the first launch as
well to exercise its own signing flow. This requires the expanded
rehearsal in both repositories.

```sh
ETH_REHEARSAL_PREVIOUS="$ETH_REHEARSAL_CANDIDATE" ETH_REHEARSAL_EXPANDED=1 \
  cargo test --locked --offline --lib mainnet_contracts_offline -- --ignored --nocapture
```

Expect 15 more Chromium launches. ETH and USDC use 24 words. USDT and DAI
use 12. Check the printed versions, the fractional transfer announcement,
four successes and the DAI revert. The browser checks signed bytes against
the amounts below. Rust independently checks the mined balances in atomic
units, including values above the JavaScript safe integer limit.

| Asset | Amount |
| --- | ---: |
| ETH | 0.012345678901234567 |
| USDC and USDT | 1.234567 |
| DAI | 1.234567890123456789 |
