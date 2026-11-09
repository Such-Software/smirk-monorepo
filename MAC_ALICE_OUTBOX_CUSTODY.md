# Mac Alice outbox custody composition

This source is closed. `MAC_ALICE_OUTBOX_SELECTION` is null, and the executable
entry also refuses until the actual fixed local controller is qualified. These
files provide no Vault read, wallet import, funding or recovery authority.

The existing Fleet Mac operator owner is
`scripts/lib/vaultwarden_operator_profile.py:require_protected_profile`, used by
the relay consumer. It validates the wrapper-exported protected Mac CLI profile.
`vaultwarden-ops-session.sh` owns the existing-account session, Mac lock, child
groups and relock. The Linux wallet enrollment admission remains unchanged and
is never called by this consumer. Its actual fixed Alice item getters, complete
ACL checks, bounded CLI and fingerprint implementation are reused from exact
protected Fleet source. The original enrollment still says `source_host` is
`jw-laptop`; reading it on Mac does not create another wallet or enrollment.

A future independently reviewed Mac reference must bind the actual organization,
collection, complete approved admin set, original enrollment receipt, Alice
fingerprint, CLI image/version, fixed local controller and Node source hashes,
and an original bounded review window. No credential values or credential hashes
belong in it. The original enrollment receipt's availability on Mac has not been
proven. A matching fingerprint alone does not prove the legacy BTC derivation
mode or custody of the original browser profile.

The reader has one private output: uint32 big-endian byte length followed by
canonical ASCII mnemonic bytes, at most 1024 bytes. It writes only the exact
owner-private `alice-mnemonic.fifo` under the selected local run directory. The
password field is verified as part of the exact original item but is not delivered.
Fresh sync/scope, fixed title lookup, stable-ID/revision readback, fingerprint and
unchanged source/CLI checks precede that frame. The private prepared-owner binding
is consumed once, including on refusal. Raw CLI errors and responses are not
public diagnostics. Python and JS string erasure is not claimed; byte buffers
are cleared and the process must remain bounded with core dumps disabled.

The pending fixed local controller must reuse the historical password controller's
actual FIFO lifecycle: buffer one frame in RAM, join the pinned session wrapper,
require exit zero and non-forced complete group disappearance, and only then
deliver to the owned Node child. The pinned wrapper makes failed Vault relock
nonzero. `require_retired_delivery` is only a pure prerequisite check; caller
booleans are not process or lock evidence. No actual parent or Node delivery is
qualified here. The named `smirk_test_wallet_custody` Phase A and app/tool/source
preflight run outside Vault, before the bounded existing-account session.

Node must reuse the existing memory-keystore producer with fresh-address mode
disabled, check the original wallet fingerprint and public key/address bindings,
and use only `wallet.keys.btc.privateKey.slice()` synchronously inside the existing
`FundingOutbox` borrow callback, clearing the copy in `finally`. No mnemonic or
BTC key crosses SSH, reaches the Linux browser, or becomes a regular file.
The original campaign and outbox stay on Mac; the original browser and its
existing local password owner stay on Linux. The actual consumer still needs
source review and positive synthetic lifecycle qualification before activation.

Tests use public BIP39 vectors, modeled item/ACL responses and disposable local
FIFOs. They do not qualify actual Vault enrollment, process retirement, browser
unlock, campaign accounting or financial actions.
