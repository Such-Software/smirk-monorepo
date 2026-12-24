# Fresh address qualification

Run from the client root after building core. The receive-only driver has no payment or broadcast mode. Separate operator checks are covered in [PAYMENT.md](PAYMENT.md) and [PRIVACY.md](PRIVACY.md).

```sh
node --import tsx --test packages/e2e/fresh-address/*.test.ts
node_modules/.bin/tsc -p packages/e2e/fresh-address/tsconfig.json
```

The four-coin replay uses real in-memory client reservations and synthetic evidence for a payment and its return. It rejects missing or contradictory evidence, including a return that spent unrelated funds. It cannot establish mainnet readiness.

## Isolate before connecting a wallet

Server 46dc4e51 enables issuance by process and coin, without a wallet allowlist. Keep allocation off on public replicas. Use a restricted, test-only process with the same authoritative writable allocator database and chain providers for existing test accounts. Expose it through an operator-controlled tunnel at 127.0.0.1 port 19838. Do not expose the listener to the public. Retain the database scope across restarts. A copied database with independent allocation counters cannot coordinate these wallets. Restrict account creation separately on the QA backend. A check immediately before login cannot guarantee atomic account existence if another process can delete an account.

Set PUBLIC_API_URL=https://127.0.0.1:19837/api/v1 on the private QA instance. Reserve HTTPS port 19837 for the temporary driver. It forwards only permitted requests, including offscreen worker traffic, to HTTP port 19838 over the private tunnel. Never point a tunnel or ordinary server directly at the driver's port.

Use the verified stock Chrome ZIP. The onboarding server picker selects the local QA URL before import. An equivalent QA ZIP can set VITE_SMIRK_BACKEND_URL to the same HTTPS URL. Each run uses OpenSSL 3 to create one in-memory localhost certificate. Only disposable Chromium trusts its unique public key. No public host remapping or system trust change is required.

Keep Nostr disabled for the BTC-only canary. The driver refuses Nostr login when native authentication is off. With native authentication advertised it accepts only the packaged client's matching single-use proof, then permits BTC fallback on the known seed conflict or PoW requirement. Both paths recheck the primary immediately before forwarding and require a returning account in the response. Budget for multiple restore checks per import under the private server's hourly limits.

Enable FEATURE_RECEIVE_ALLOCATION plus only the selected coin flag. BTC/LTC need history-aware Electrum activity. XMR/WOW also need FEATURE_XMR_SUBADDR_PROVISIONING, v1 scan planning, complete synchronized scans and verified account-zero coverage through minor 199. Independently verify the fleet configuration, scope and server identity before using the driver. The advertised capability alone does not establish per-wallet scanning.

## Receive-only browser steps

Supply E2E_LIVE_EXTENSION_ZIP and E2E_LIVE_EXTENSION_SHA256 from the verified release source. E2E_LIVE_WALLET_FILE points to the existing B-lane owner-only fixture file. E2E_LIVE_RUN_DIR must be a persistent owner-only directory for one QA campaign. Set E2E_FRESH_WALLET to alice, bob or carol, E2E_FRESH_COIN to one of btc, ltc, xmr or wow, and E2E_FRESH_SCOPE to the expected database scope. No secrets on the command line. Clear footage, debug and payment flags.

```sh
node --import tsx packages/e2e/fresh-address/browser.ts preflight
```

Preflight checks the package digest, capabilities and existing primary identity against all five public keys. It does not log in. The backend records restore checks and may fill missing historical heights for an already registered account. Stop on absent, mismatched or incomplete records.

Only after authorization to reserve one new address on the selected test account, run

```sh
E2E_FRESH_ISSUE=1 node --import tsx packages/e2e/fresh-address/browser.ts issue
```

The driver imports in a new private profile, resumes saved history, verifies login to an existing account and clicks New address once. It compares the full response and display against locally derived keys. It stores the index and a binding digest in the private run directory. A pre-request marker blocks repeats. On failure keep the directory and reconcile the allocation with the operator. Do not retry with another directory. Each login uses a normal authentication proof. There is no payment signing.

After independent authorized funding and confirmation, run

```sh
node --import tsx packages/e2e/fresh-address/browser.ts restore
```

This runs a separate fresh import. It requires a confirmed matching address or subaddress history record in Activity. A pass establishes discovery only. Each run uses a disposable Chromium profile. Neither the UI driver's console nor its receipt contains addresses, transaction IDs or credentials.

## Mock return proof

The offline BTC and LTC cases use separate Bob or Carol public test accounts and return only to Alice's primary address. The fixture uses dummy witnesses. It proves wire structure and input ownership tagging, without testing signatures or actual chain inclusion. A campaign can claim the mock attempt once per coin, including after a restart. This marker is separate from any live approval or submission.

The normal Send UI uses largest-first selection, and Max takes every eligible output. Neither lets an operator select one outpoint. A wallet with other holdings cannot qualify through this test. The history endpoints alone cannot prove the signed transaction inputs. A future authorized live test would need to validate both raw wires in memory, independently confirm the spend and retain no raw transaction or account data in logs.

## Spend-back remains separate

Prefer an isolated recipient with no other outputs and independently pin the return wallet. Re-derive the grant from the private index and validate its digest in memory before funding. Require exact amount, maximum fee and total debit at both approvals. Record the exact funded outpoint for BTC/LTC or match the output and subaddress to its wallet-verified key image for XMR/WOW. A scanner-reported key image alone is insufficient. Wait for confirmed and spendable status from the original and restored profile. Require the actual return transaction to spend that input and only that input, then reconcile the sender's credit, remaining recipient balance and fee. Verify a later grant advances. Do not treat restored balance, a different spend or a return txid alone as proof. Unknown submissions require reconciliation before any new attempt.
