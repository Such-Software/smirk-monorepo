# WOW and XMR payment qualification

Use the same private QA origin, fixed ZIP digest, scope, test wallet file and owner-only campaign directory as the receive check. Preserve the original issued receipt. The operator supplies the authenticated private read hook from the UTXO lane and a separate relay hook only for an authorized payment. Neither function has a public fallback.

| Asset | Company recipient | Funding amount | Return to Alice primary | Maximum fee per leg |
| --- | --- | ---: | ---: | ---: |
| WOW | Bob | 1.6 | 1.58 | 0.01 |
| XMR | Carol | 0.002 | 0.0018 | 0.0001 |

Call `runPrivacyPayment(mode, hooks)` from `privacy-payment.ts`. Set E2E_FRESH_COIN and E2E_FRESH_WALLET to the selected lowercase names. Clear E2E_FRESH_PAYMENT, E2E_FRESH_ISSUE, capture and debug settings. Leave E2E_PRIVACY_PAYMENT and E2E_LIVE_MONEY unset on read stages. Keep other transfers and tips to the selected test accounts idle throughout this test.

1. Run `check` with only the read hook. A clean profile must see the issued address unused and a synchronized wallet with no pending or locked receipts. The incoming amount must exceed every currently eligible output. A competing tip or tie stops the test. Alice independently reaches the ordinary fee prompt.
2. Only with separate approval use `fund` with both hooks. The required value for E2E_PRIVACY_PAYMENT is `wow-fund-1.6` or `xmr-fund-0.002`.
3. Wait for ten confirmations and scanner synchronization. Use `check-back` with only the read hook. The fresh recipient profile must independently recover the exact issued output and its history. The selected backend's evidence must match the accepted wire digest, transaction ID, output public key, global output index and block inclusion.
4. The separate `back` stage requires `wow-back-1.58` or `xmr-back-0.0018`. Do not authorize another input or a co-spend.
5. After ten return confirmations use `verify` with only the read hook. Alice must have the correct confirmed credit. The restored sender must report consumption of the exact key image from the issued address.

For either authorized payment stage only, set E2E_LIVE and E2E_LIVE_MONEY to 1. Keep the relay hook restricted to POST /wallet/lws/submit_tx. The read hook needs POST /wallet/lws/random_outs and the selected asset's /wallet/lws/wow_evidence or /wallet/lws/xmr_evidence, alongside normal private restore and scanner reads. No transaction goes to a third-party tracker.

The driver leaves the scanner response intact. It checks every output with the packaged WASM and reuses Smirk's ordinary input selector on the exact unfiltered response received during fee review. A prior operation, different selected output or mismatched review blocks consent. The relay checks the stock wallet's saved intent and recomputes the native signed-wire validation before any submission. An attempt marker is exclusive. Preserve it after interruptions and reconcile independently. Never retry a payment under a different label.

The block evidence only establishes inclusion in the selected backend's chain view. Offline tests exercise selection and evidence checks with synthetic data and reach the real stock fee review without signing. They cannot establish settlement.
