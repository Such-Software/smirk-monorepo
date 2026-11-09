# Controlled browser funding component proof

This source prepares a private bridge to the existing Node `FundingOutbox` and
cumulative campaign book. The bridge exposes only admission, exact prepared-wire
persistence and immutable outcome reports to its original extension page/frame.
It does not sign, submit, open a live funding entry or close a writer lease.
The existing Node WOW refusal and ordinary WOW selectors remain unchanged.

The component proof uses a fresh fictional-wallet Chromium extension with real
Chrome storage, IndexedDB, Web Locks and the production wallet WASM. It reuses
the existing synthetic WOW output/ring construction and the actual send producer.
A temporary encryption key and campaign are synthetic proof inputs. They do not
qualify live custody borrowing, an existing account or a packaged candidate.

```sh
ulimit -c 0
node --import tsx packages/e2e/scripts/controlled-browser-funding-proof.mjs \
  --wallet-pkg <ADMITTED_WALLET_DIRECTORY> --out <NEW_PRIVATE_BUILD_DIRECTORY>
```

The wallet JS/WASM pair must match the fixed admitted digests. The proof retains
its profile, encrypted outbox, book, compiler graph and source hashes. Cold reuse
must preserve the same physical profile. A different empty profile cannot replace
it. Recovery-only duplicate admission must refuse before another input query or
POST; its poisoned outbox writer remains retained. A completion receipt follows
known context closure and storage cleanup. Unknown retirement retains writers.
Independent process-group retirement is explicitly not established by this proof.

Live operator wiring still requires the original retained profile and storage
condition, existing wallet/authentication owners, a fresh exact backend process
receipt, complete input assessment, reviewed stock receive-target evidence and
one original open cumulative book. A new profile with the same wallet cannot
substitute for enrolled, orphaned or unknown state. Separate source review,
fundless qualification and explicit activation must precede any live borrow or
financial action.

The shared `controlled-funding-network.ts` module owns the existing assessed-input
row commitments and one durable exact-wire permit for both Node and browser
producers. The original Node entry keeps its fixed endpoint and caught-cause
projection. The real-browser synthetic proof now runs those same gates, using
an in-memory provider at that endpoint with all external traffic blocked. It
retains explicit synthetic-chain and closed financial-activation labels.

A live retained-profile admission must bind the original extension ID and storage
origin as well as the physical Chromium profile. Moving an unpacked extension to
a new path may change its ID and expose an empty store in the same profile. That
store cannot substitute for the original enrollment, orphan state or history.

The separate `controlled-browser-stock-funding.ts` renderer owner remains
source-selected by literal null. It has no unlock, wallet creation, import,
restore or key-export entry. When separately qualified, it can use only the
actual unlocked popup singleton, original extension surface, tracked wallet
artifact, original backend and real storage gate. Existing-account authentication
and operation-password consent remain browser-owned. Every operation uses the
fixed controlled sink, exact assessed inventory and durable one-wire permit.

Its modeled lifecycle tests cover refusal before storage, a foreign surface,
closure during held preparation and missing password confirmation policy. They
do not activate the source or qualify an operator. The complete Node profile,
artifact update, RAM key-borrow and process-retirement controller is still
pending. A renderer source merge would not resolve those admission prerequisites.
