# First-party desktop release channel

> Status: source prepared, hosting pending · Updated: 2026-11-09 · Owner: Smirk release artifacts

The desktop configuration owns `https://api.smirk.cash/releases/latest.json`.
The local manifest generator reads that exact configuration and selects artifact
URLs beneath `/releases/v<version>/`. It preserves artifact and signature names
and bytes, encoding names in URLs. It performs no network operation or upload.

The host is the existing first-party API host. The release path has not been
installed or verified. A private candidate with this URL is not evidence that the
channel serves a release. The updater still has no automatic check/install call.
The existing minisign public key remains unchanged.

Use the source-owned candidate collector and staging procedure first. Preserve
the immutable collection and staging outputs. Verify platform trust and all
updater payload signatures separately. Prepare a separate approved public export
under Build, then run `make-updater-manifest.sh` on that export before the existing
PGP checksum/signing step. Do not run mutable release helpers inside the immutable
staging directory. A complete default manifest requires every platform.

Publication requires a separately reviewed Fleet plan with a check/diff pass.
It must install only the approved public files under an immutable version path,
verify their bytes, and switch the current manifest only after every referenced
URL returns the admitted bytes over HTTPS. API routing and health must remain
verified. Retain prior release files and the exact previous manifest for rollback.
No hosting or publication is activated by these source changes.
