# Extension release process

> Status: stable · Updated 2026-12-22 · Applies to: Chrome and Firefox release candidates

Use [BUILD.md](../../docs/BUILD.md) for the shared candidate, provenance and
signing procedure. This document owns extension packaging, reproduction and
store submission. [store/LISTING.md](store/LISTING.md) owns store copy and data
disclosures. Private custody details and submission receipts belong in the
journal's Smirk release runbook.

## Source and version

Begin from a clean, reviewed source commit with its required checks green.
Record the full source SHA. Build all release artifacts from that same commit;
do not substitute an old zip from a local release directory.

Use `node scripts/bump-version.mjs <version>` to update the client manifests,
then run `npm install --package-lock-only --ignore-scripts` to refresh the npm
lockfile. Use the version script’s `--check` mode to verify the manifests. Commit and review the change before building. Do not
commit new checksum records after building and then tag that different commit.
Do not move an existing public tag to repair mismatched artifacts. An existing
store version may require a new version number; verify the store's actual state
before submission.

## Build and package

The exact candidate workflow is [.gitea/workflows/desktop-build.yml](../../.gitea/workflows/desktop-build.yml).
It also produces the Chrome zip, Firefox zip and source archive. A candidate is
not a published release. Follow its exact-source collection and signing checks
in [BUILD.md](../../docs/BUILD.md).

Development builds use `npm ci` followed by `make ext-firefox` or
`make ext-chrome`. These targets omit the release runner's native product,
build metadata and Trocador configuration. They share a single dist directory.

### Firefox reviewer source

Run from the client root. Point STAGED at the verified release directory with
the native bundle and extension provenance. Use an empty output directory.

```sh
version=0.3.6
python3 -B scripts/amo/pack.py "$STAGED" "$version" "$OUT/amo-source.zip"
unzip -q "$OUT/amo-source.zip" -d "$OUT/review"
bash "$OUT/review/build.sh" "$STAGED/smirk-wallet-firefox-v$version.zip"
cmp "$OUT/review/output/firefox.zip" "$STAGED/smirk-wallet-firefox-v$version.zip"
```

Submit the matching Firefox extension and `amo-source.zip`. The reviewer
archive wraps the original public sources with a root README, two-stage
Docker build, public release metadata and file inventories. The final
offline step reads one public affiliate setting from the digest-checked
extension under review. Keep its value out of source, logs and notes.
Use the [reviewer instructions](../../scripts/amo/README.md) and include the
tested host architecture and command in the reviewer notes. Keep the signed
public source ZIP unchanged for distribution.

Test reminder activation and cleanup in a fresh Firefox profile using
the packaged ZIP and compatible Firefox and geckodriver executables.

```sh
node scripts/amo/check-reminders.mjs "$STAGED/smirk-wallet-firefox-v$version.zip" "$FIREFOX" "$GECKODRIVER"
```

## Verify before signing

Run the unit, type and API checks in [TESTING.md](../../docs/TESTING.md), then
record the release integration evidence. Check extension installation, restored
unlock sessions, coin-detail Send, amount/review estimates, password confirmation
settings and the relevant dapp approvals on the final built package.

Rebuild from the submitted source archive in a clean directory and compare its
files with the submitted zip contents. Zip timestamps can differ. Any differing
bundle must be explained and verified; do not assume every `popup.js` difference
is harmless minification. Record toolchain versions, configuration names, source
SHA, file hashes and the comparison result. A successful build is not proof of
reproducibility.

Every shipped artifact and its checksum manifest receive detached OpenPGP
signatures under the release key identified by `KEYS.asc`. The signing helper
requires the expected source commit and verifies the candidate manifests first.
See [BUILD.md](../../docs/BUILD.md) for its current invocation. Verify signatures
with an independently obtained release public key.

## Submit to stores

Use the existing listing in the [Chrome Web Store developer dashboard](https://chrome.google.com/webstore/devconsole)
and [AMO developer dashboard](https://addons.mozilla.org/en-US/developers/).
Upload the corresponding verified zip. AMO also needs the matching source
archive and exact build instructions because the extension bundles JavaScript
and WASM.

Review the manifest permissions and disclosures against the final code. This is
a light wallet: its backend receives public addresses, Monero/Wownero private
view keys, Grin view credentials and signed transaction bytes. BTC/LTC outputs
reveal destinations and amounts. Nostr messages are encrypted; Feed posts and
published identity handles are public. Never declare that no data leaves the
extension.

Use [LISTING.md](store/LISTING.md) for text and screenshots. Check that the public
privacy page reflects the release before submission. Save submission identifiers,
review status and any reviewer requests in the private journal. Submission,
approval, publication and verified availability are different states.

## Release checklist

- [ ] Source SHA, tag, versions and all artifact provenance agree.
- [ ] Required source checks and release integration checks passed.
- [ ] Both browser variants install and have the correct manifests.
- [ ] The submitted source rebuild was compared with the submitted package.
- [ ] Signatures and checksums verify for every submitted artifact.
- [ ] Store copy, permissions, screenshots and privacy disclosures match code.
- [ ] Actual store submission and publication states are recorded privately.
- [ ] Public downloads are verified after publication.
