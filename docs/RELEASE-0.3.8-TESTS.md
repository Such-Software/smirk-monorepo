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
