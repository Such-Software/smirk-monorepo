# Private UTXO payment qualification

The receive-only driver remains separate. The payment module exports `runFreshPayment(mode, hooks)` with no default transport. Only an operator with separate funding authorization may supply a relay. There is no public endpoint, SSH command, or automatic second leg in the driver.

| Asset | Alice funds | Return to Alice | Maximum fee per leg |
| --- | ---: | ---: | ---: |
| BTC to Bob | 6,000 sats | 4,000 sats | 500 sats |
| LTC to Carol | 200,000 litoshi | 150,000 litoshi | 1,000 litoshi |

Keep the independently checked prior recipient balance in a private, owner-only `baseline-<asset>.json` in the campaign directory. Provide `asset` and `prior` (integer atomic units). The receipt binds the baseline through verification.

The combined BTC amount reaches the B suite's 10,000 sat limit. Use one dedicated campaign directory. Do not run the B ring or any other payment with these test wallets during qualification. A campaign is confined to the same stock ZIP digest, operator-owned fixture file, private server, allocation scope and issued address receipt used for the receive check.

## Transport

Both hooks accept `(url: string, init: RequestInit) => Promise<Response>`. The local service is HTTP on 127.0.0.1 port 19838. The Chrome server picker stays on the private HTTPS origin at port 19837. The operator adapter must use fixed host operations with no port forwarding, no redirects and no arbitrary request targets. The read callback handles the existing account and wallet reads, scanner resume and fee estimates. Never allow a payment through the read callback. Supply a distinct relay callback only for a single POST to `/api/v1/wallet/utxo/broadcast` on the same private instance. Do not log request bodies, responses, account values, browser messages or transaction data.

## Stages

Keep the same E2E settings as the receive lane and clear E2E_FRESH_ISSUE. Select btc and bob, or ltc and carol. All read stages require `{read}` alone with E2E_FRESH_PAYMENT and E2E_LIVE_MONEY unset.

1. `check` imports a clean recipient, verifies confirmed activity and an unused issued leaf, then imports Alice and stops at the exact fee review.
2. `fund` repeats both checks and requires the observed fee, balance, input and change to match the prior review. Its single authorization is `btc-fund-6000` or `ltc-fund-200000`.
3. After confirmation, `check-back` imports the recipient in a new profile. It verifies the exact unspent output and confirmed Activity row before reaching the return fee review. A different input, another pending payment or an incomplete discovery window stops the run.
4. `back` repeats the return checks and requires separate approval of `btc-back-4000` or `ltc-back-150000`.
5. After the return confirms, `verify` checks Alice's matching confirmed credit and the recipient's spent leaf, change and remaining balance.

For either authorized payment stage only, pass `{read,relay}`, set E2E_LIVE and E2E_LIVE_MONEY to 1 and set E2E_FRESH_PAYMENT to the single corresponding authorization above. The driver records an exclusive attempt marker before payment consent. It checks the raw transaction, including the exact confirmed input, signature, recipient, change, fee and transaction ID before accepting a successful response. The marker survives a crash or an uncertain response. Preserve the directory and reconcile through the operator's independent activity view. Never remove a marker or switch directories to retry.

Browser fixture tests stop at fee review. Offline tests cannot certify actual broadcast or confirmed settlement.
