# Encrypted messages

> Status: implementation; live qualification pending · Updated 2026-10-27 · Applies to: extension and desktop messaging

## Protocol

Two-party messages use NIP-17 kind-14 rumors, signed NIP-59 seals and encrypted
kind-1059 gift wraps. The receiver verifies the seal signature and requires the
rumor author to equal the seal author. Group messages are excluded from this
interface.

A reply carries one encrypted `e` tag containing its direct parent's kind-14
hash. The receiver recomputes rumor hashes before enabling reply references.
Gift-wrap IDs remain the storage deduplication keys. Quotes resolve only within
the same participant pair; an unavailable parent is identified as unavailable.
Message text remains plain text.

The recipient envelope goes to the recipient's advertised inbox, falling back
to NIP-05 relay hints or explicitly configured relays. Acceptance requires an
acknowledgement from that destination set. A separate sender-addressed envelope
stores sent history on the sender's configured relay. Failure to store that copy
does not retry recipient delivery. Authorization is checked before signing and
again before creating a history copy after asynchronous recipient acceptance.
Relay acceptance is not a read receipt.

The current NIP-17 specification requires a recipient kind-10050 inbox list and
instructs clients not to send when it is absent. The NIP-05/configured-relay
fallback above is therefore a conformance gap. Standard encrypted envelopes do
not establish full client interoperability; the routing policy and actual
cross-client delivery still need qualification.

## Local chat courtesy limits

The normal core `sendDm` entry enforces 480 Unicode scalar values per outgoing
text, with no Unicode normalization or silent truncation. Astral emoji count
once; combining marks, skin-tone modifiers and zero-width-joiner components
count separately. Invalid unpaired UTF16 surrogates are refused. This implies a
1,920-byte UTF8 body maximum. The composer counts the actual sent body, preserving
the existing omission of surrounding whitespace. Replies add a reference tag,
not a copy of the quoted parent's text. Identity tags, JSON escaping, padding
and nested encryption/base64 add envelope overhead beyond the body.

Each local sender identity gets a three-message burst and continuous refill of
one message per second. A fresh over-burst attempt starts a temporary cooldown
of 2, 4, 8, 16, then at most 30 seconds. Attempts during an active cooldown do
not extend it. Quiet periods reduce escalation by one level per minute. Time is
monotonic; backwards observations cannot refill or shorten a restriction. There
is no automatic permanent ban.

The composer retains a local attempt handle for the same draft during explicit
retry. Concurrent duplicates share one send, successful duplicates reuse their
result, and a failed transport retry does not consume another token or add a
strike. Retries still honor an active cooldown. This is process-local courtesy,
not durable delivery deduplication or settlement recovery. A failed relay response can still have an uncertain delivery
outcome; an explicit retry can duplicate a message. Reconnects, incoming messages
and sender-history copies do not acquire new chat admissions. Identity state is
bounded to 128 active entries; quiet, fully recovered entries may be discarded.
Draft attempt records are weakly held and are collected with discarded handles.

Incoming chat ciphertext is bounded to 128 KiB of UTF8 before DM decryption.
This protects the chat envelope, not its text length. Older longer messages
within that bound remain complete and readable. The bound does not prevent the
WebSocket library from receiving a frame before the chat handler sees it.
The shared gift-wrap parser, provider query and `publishWrap` transport remain
unchanged for tip and swap protocols. Their durable outboxes and admission rules
are separate.

These controls run in the normal high-level chat entry. Direct provider DM calls
also enforce text validity and size, but alternate or modified clients can bypass
local courtesy throttling. State is scoped to a provider and process; replacement
providers, separate windows/processes and restarts have independent state. NIP-59
outer authors are ephemeral, so a relay cannot infer the hidden sender identity
or plaintext length to enforce this policy. Network admission restrictions,
operator/recipient blocks and service counters require separate reviewed work.
No client failure, draft, identity or cooldown is reported, and these controls
create no startup connections. This source lane does not activate deployment or
operational collection.

## Identity and routing

The authenticated sender key is authoritative. A signed kind-0 profile or an
encrypted `nip05` rumor tag supplies only a name hint. The named authority must
resolve that name to the exact sender key before a handle is displayed.
Account-linked hints are attached only when the selected identity matches the
backend account's linked public key; burners do not inherit the account handle.

Same-authority names are verified against the selected backend's advertised
NIP-05 domain. A foreign name requires an explicit verification action before
contacting its domain. Requests omit credentials and referrers, reject redirects
and have a bounded deadline. Failed or mismatched verification retains the npub.
Backend or selected-identity changes invalidate pending UI results and replies.

A reply retains the original counterparty key. Any name used to route it is
resolved again, and a changed key cancels the send. The recipient relay's NIP-11
PoW requirement is read during explicit sending and bounded by the wallet's
mining ceiling. Unsupported requirements fail before mining. Missing NIP-11
metadata does not establish relay acceptance; the publish acknowledgement does.

## Qualification

Core regression tests cover author binding, encrypted references, participant
matching, foreign-domain consent, name mismatch, destination rejection, revoked
authorization and history-copy failure. Fundless browser tests exercise the
actual Messages component. They do not establish production delivery.

The live area-D lane uses dedicated test wallets and its existing relay, backend
and recording admission guards. Set `E2E_MESSAGING_V032=1` to require independent
backend-B capability and a named conversation in both directions, using the Reply
button. The selected foreign relay must actually retain the recipient's wrap.
An unavailable foreign relay is a qualification failure.

- [x] Core messaging regression suite.
- [x] Headless Unicode, throttle, retry, receive-bound and composer tests.
- [ ] New Unicode-counter and cooldown browser cases in Linux CI.
- [x] Extension type check.
- [x] Linux fundless browser regression suite, 18 cases across Chromium and Firefox variants.
- [ ] Default-backend delivery and replies.
- [ ] Default ↔ moon.vote delivery, replies and verified labels.
- [ ] Packaged desktop and extension acceptance.
