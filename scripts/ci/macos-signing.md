# macOS signing custody

> Status: active · Owner: Smirk release tooling · Updated: 2026-11-08 · Type: procedure

The Mac candidate workflow builds `macos-signing-keychain.m` with the runner's fixed Xcode compiler. Its only argument is a new private keychain path. It reads the PKCS12 from bounded private-file stdin and reads the existing certificate passphrase from the protected environment. Security APIs create the keychain, import the exact selected identity, and grant `/usr/bin/codesign` access. Certificate and keychain passwords never enter process arguments or output. The user keychain search list stays unchanged.

`macos-signing-common.sh` converts the input to the legacy PKCS12 format required by the native importer. OpenSSL reads the selected passphrase by environment name. The transient PKCS12 and PEM files stay inside a private job directory and are removed before signing. No private key material is retained as a build artifact.

`build-sign-macos.sh` removes certificate inputs before invoking Tauri's existing identity-only build path. Its private `codesign` adapter fixes the disposable keychain and refuses caller keychain overrides. This avoids the certificate importer in the pinned Tauri CLI, whose password options use process arguments. `sign-macos-dmg.sh` uses the same native import procedure for the separate image signature. Both callers delete their owned keychain and private directory on exit or handled interruption; failed keychain deletion retains the private directory and fails the job. A killed process or host loss can leave private state, so runner cleanup and retirement must complete before the next candidate.

The existing app and image checks remain required: exact Apple identity and team, strict signature verification, notarization, ticket stapling, and Gatekeeper assessment. Successful synthetic signing does not prove Apple trust, notarization, a signed candidate, or publication. The native regression uses only newly generated disposable test identities. It runs before the Mac signing step without company signing inputs.

The trust boundary remains the reviewed workflow, runner user, fixed source and toolchain, and existing protected environment. This procedure does not isolate credentials from another process with that same user identity. It changes no registration, system keychain, global search list, publishing target, or production setting.
