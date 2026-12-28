# Smirk 0.3.8 release scenarios

These are test targets. A proposed feature gets a result only when implemented
and exercised. A missing provider, skipped run or unavailable device stays
unverified. Record deferred features separately and omit them from release claims.

For each run record the client revision, package digest, platform, backend
version, scenario, point of interruption, expected and observed result in the
private release journal. Separate local simulations, actual packaged controls,
private-chain settlement and funded results. Keep captures off for wallet tests.
Use synthetic demo content for recordings.

## First regression to run

From a checkout with the client libraries and payment WASM built, run the
following on Node 24. Use an unpacked Chrome candidate and the prior public
Chrome ZIP. Set CANDIDATE and PREVIOUS_ZIP to their absolute paths.

```sh
set -e
(cd packages/core && node --test --import tsx --import ./src/__tests__/setup.mjs src/payments/__tests__/wow-*.test.ts)
(cd packages/extension && node --test --import tsx --import ./src/popup/__tests__/browser-platform-loader.mjs src/popup/__tests__/wow-payment-recovery*.test.ts* src/popup/__tests__/tip-backup-funding-guard.test.ts src/popup/__tests__/nostr-scoped-session.test.ts src/popup/__tests__/action-dialog.test.tsx)
EXTENSION_DIST="${CANDIDATE:?}" npm run test:onboarding-policy -w @smirk/e2e
node packages/e2e/scripts/privacy-unsigned.mjs "${CANDIDATE:?}"
node packages/e2e/scripts/privacy-unsigned.mjs --upgrade-from "${PREVIOUS_ZIP:?}" "$CANDIDATE"
```

See the [browser test boundaries](../packages/e2e/README.md#interrupted-xmr-and-wow-payments).
A confirmation dialog proves only that the user can review the next payment.
A signed fixture proves local progress through signing. Only an independently
observed recipient credit and reconciled sender history establish settlement.

## Pay by handle and multi-device recovery

Run the packaged XMR and WOW payment review and restart cases in isolation with
`node packages/e2e/scripts/privacy-unsigned.mjs --pay-only "$CANDIDATE"`.
Run `npm run test:layout -w @smirk/e2e` for feed authors, replies and DM peers.

For the multi-device checks, use a disposable checkout with its own build
directory. The loopback build must never be distributed.

```sh
set -e
VITE_SMIRK_BACKEND_URL=http://127.0.0.1:19742/api/v1 npm run build:chrome -w @smirk/extension
node --import tsx packages/e2e/scripts/coordinated-receive-devices.mts
```

The fixture checks BTC, LTC, XMR and WOW receive and restore. On BTC and LTC
it also requires zero draft requests after cancel or a changed key, and one
draft request for a stable handle. The fixture rejects that draft before
funding. On an admitted BasicSwap build, run the script again with
`--native-funding` to check the restored BTC and LTC funding previews separately.

## Tip settlement and sender recovery

Set `SMIRK_EIGEN_REGTEST_BITCOIND` and `SMIRK_REGTEST_LITECOIND` to
absolute paths to trusted local Bitcoin Core and Litecoin Core daemons.
The tests start disposable regtest nodes with peer connections disabled.
Use the built wallet WASM and Node 24. From the repository root run

```sh
set -e
export SMIRK_EIGEN_REGTEST_BITCOIND="${SMIRK_EIGEN_REGTEST_BITCOIND:?Bitcoin Core path required}"
export SMIRK_REGTEST_LITECOIND="${SMIRK_REGTEST_LITECOIND:?Litecoin Core path required}"
npm test -w @smirk/extension
```

Check both person-tip scenarios for each node and the four Bitcoin swap
tests. A run without the corresponding binary skips those cases.

- The sender funds one tip. An unrelated acknowledgement prompts another
  attempt to attach the same transaction. The recipient opens the encrypted
  delivery after a relay replay. Check mined sender change, spent tip, net
  recipient credit and one sweep after a lost receipt and wallet relock.
- With the relay offline, verify one sender recovery from the local backup
  after relock. Repeating recovery must produce no second broadcast.

These tests use real wallet signing and local nodes with simulated operator
APIs, relay, storage and fee approval. The Grin check verifies a signed WASM
output locally. XMR and WOW tests simulate the scanner, proof and signer.
Keep installed-client and live operator checks separate.

## Coverage by feature

| Area | Unit and integration checks | End-to-end evidence for each shipping platform |
| --- | --- | --- |
| XMR and WOW Send | Interrupt reservation and preparation in both orders. Fail the read after release. Replay stale approval from a second window. Preserve swap holds, signed payments and uncertain submissions. | Upgrade an interrupted wallet, cancel and confirm release twice, then sign once. Repeat with wallet lock, popup dismissal and a busy wallet with confirmed history. For funded trials reconcile exactly one debit, fee and recipient credit after restart. |
| Tips | Cancel the server draft while the local input is held. Test scanner refusal, retry and duplicate claim. | For each supported coin run create, claim and a separate sender recovery. Verify the original link cannot pay twice. Use the [single tip harness](../packages/e2e/single-tip/README.md) where supported. |
| Receive and restore | Test simultaneous allocations, stale capabilities, retries and isolation by wallet, chain and backend. | Request distinct BTC and LTC addresses and XMR and WOW subaddresses. Receive, restore in a clean profile and spend. Reconcile old and new addresses, history and change. Check old-server fallback and local label loss. |
| Connectivity | Simulate DNS, TLS, timeout, invalid capabilities and late responses from the previous backend. | Reproduce onboarding on both a working and failing network. Keep backend selection explicit. Check a payment cannot silently move to another server. |
| Handles | Reject ambiguous or changed identities, network mismatches, expired requests and unsupported assets. | Resolve a controlled handle, show the destination and amount, change the mapping before approval and require review. Verify recipient credit and address rotation where offered. |
| Optional Lightning providers | Test no provider, one provider, both providers, revoked permissions, expired invoices, fee limits and duplicate callbacks. | Check each balance against its provider, select one route, lock and reconnect during payment. Verify one settlement and no fallback debit. Test provider removal and recovery separately. |
| Nostr and zaps | Test permission isolation, invalid receipts, wrong recipients, duplicate events and relay loss. | Send and receive between independent profiles, reconnect and verify deduplication. Match the zap receipt to the paid invoice. Verify rejecting a sign request sends nothing. |
| Swaps | Test quote expiry, minimums, fee limits, interrupted persistence and recovery deadlines. | Exercise BasicSwap, EigenSwap and THORChain separately. Check normal auto-lock, restart, payout and recovery where applicable. Use private networks for forced faults. Verify bridge availability separately from desktop settlement. |
| Existing assets and presentation | Check amount rounding and exact atomic debits with fiat off, coin equivalents and different token decimals. | Repeat existing send and restore cases, including [ETH and tokens](../packages/e2e/ETHEREUM.md). Check popups, desktop and paired mode across themes and smallest supported windows. |

For a funded run, use dedicated test accounts and a defined amount and fee
budget. If submission is uncertain, reconcile the original transaction before
doing anything that could spend again. Never inject a forced failure into a
real trade. Record discrepancies and add the smallest reproducible regression
before claiming a fix.
