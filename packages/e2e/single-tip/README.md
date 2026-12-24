# Private tip qualification

This live configuration uses the stock Chrome archive and the three isolated company profiles from the B wallet fixture. It never shares a tip link with another service. The issuer holds the recovery backup. Retain the original run directory, profile, archive and private receipts after any interruption. A lost response can mean that the transaction succeeded.

Use a new private run directory for each exercise. Pin the exact release ZIP hash. Keep tracing, screenshots, clipboard, video and automatic retries off. Run one exercise per asset at a time. No other test may change those balances during reconciliation.

- Start with `preflight`. This checks the wallets and composer without creating a draft. Both money switches must be zero.
- The `fund-claim` exercise submits one Alice link tip and verifies Carol's claim against the original transaction, sweep report, backend status, Activity, confirmation depth, fees and balance changes. It takes a separate explicit money opt-in. See `guards.ts` for asset amounts and fee ceilings.
- If interrupted after a known funding receipt and before any claim attempt, `resume-claim` continues that same run. It cannot create another tip. Never restart an uncertain claim, sweep or recovery.
- For the separate XMR sender test, `fund-interrupt` saves the verified funding receipt and closes the browsers. Only `resume-reclaim` can continue it. This reopens the original profiles, waits for maturity, verifies the funding debit, recovers to Alice and checks the actual mined return. Both stages need the explicit Alice XMR recovery opt-in. A backend recovery status alone does not prove receipt.
- Use `cancel-draft` only on an unfunded, unsigned local test draft. It requires both money switches at zero, verifies the local recovery backup and confirms that it survived cancellation.

The private configuration rejects missing or conflicting receipts. Inspect the original state if it refuses. Do not remove an intent file or generate a replacement to force another attempt. The two-stage exercise tests browser interruption after funding. It does not simulate a machine crash during a database write.
