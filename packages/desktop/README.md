# Smirk desktop shell

> Status: stable · Updated 2026-10-28 · Applies to: the Tauri desktop client and its release inputs

The desktop app packages the shared wallet UI for macOS, Windows, and Linux.
The app repository owns client behavior and build inputs. Fleet owns production
release activation and credential custody.

## Runtime

The entry point installs host services before importing the
[shared popup](../extension/src/popup). The desktop shell provides these
extension API equivalents:

| Extension API | Desktop behavior |
| --- | --- |
| `chrome.storage.local` | Fixed native snapshot owner; durable batch/readback before success |
| `chrome.storage.session` | Process memory; cleared when the window closes |
| `chrome.storage.onChanged` | Change events from both storage adapters |
| `chrome.runtime.getURL` | Paths served from the packaged frontend |
| `chrome.runtime.sendMessage` | Background hints resolve without a background worker |
| `chrome.runtime.connect` | Rejects because the extension jobs worker is unavailable |
| `chrome.windows.create` | The wallet already has its own window; no additional window |
| `chrome.tabs.create` | Rejects extension-only wallet-tab requests |

Trocador requests use the bundled HTTP plugin, installed before the popup mounts.
The first quote therefore uses native HTTP. Its capability scope permits only
`https://api.trocador.app/*`. A missing transport reports a connection failure;
webview fetch cannot replace it because Trocador's CORS policy blocks that path.

Desktop Vite reads its own environment, including values supplied by CI. It does
not read `packages/extension/.env`. The reviewed Trocador affiliate configuration
uses `VITE_TROCADOR_API_KEY`; an absent value keeps swaps disabled. A missing
setting and a failed transport are separate failures.

The embedded browser uses native webviews on macOS and Windows and an iframe
controller on Linux. Linux browsing uses an opaque sandbox and exposes no wallet
provider, signing, or connection methods. The browser shows this limitation.
See [embedded browser design](../../docs/EMBEDDED_BROWSER.md).

### Native first leader enrollment foundation

The optional `native-first-leader` feature contains a separate desktop enrollment
boundary. Its checked-in admission is `None`; a feature build refuses before
resolving a profile, loading a store, or creating a webview. Ordinary builds do
not register its commands or resolve its profile. This is source infrastructure,
not an admitted desktop case or a funding authority. The browser extension's
existing first case remains separate.

A later reviewed desktop allocation must bind the compiled app identifier,
fixed source contract digest, bundled asset digest, wallet fingerprint, and
encrypted keystore header digest. The source digest covers this boundary's
checked-in Rust, TypeScript, overlay, and capability inputs; release evidence
must separately identify the complete source commit and final binary.
The fixed overlay uses `cash.smirk.wallet.native-first-leader`, a separate
WebKit store identifier, and an updater disabled for that case. On macOS, the
admitted startup first proves the OS account home, opens its private app-data
directory without following symlinks, and retains a nonblocking profile lock
through the process lifetime. It also checks any existing fixed wallet store
file without following symlinks before any webview. The fixed snapshot owner
replaces complete maps atomically. Enrollment binds its committed generation
and encrypted-header epoch, not an inode that every legitimate commit replaces.
Windows and Linux admission remain unavailable pending platform ownership
proof. The lock inode remains in place after normal retirement.

The private `@smirk/internal/native-first-leader-platform` adapter exposes only
begin, check, and close references. Native IPC checks the bundled main caller,
the compiled public binding, the held profile lock, and the actual already
loaded `smirk-storage.json` header. The opaque lease stays inside the adapter;
navigation, window destruction, a header write, external file drift, or an
unknown lease revokes it. Owner-committed non-header writes preserve the lease;
renderer events are not authority. Core owns the stored values' meanings.
See [snapshot ownership](STORAGE.md) for atomicity, legacy permissions,
platform checks, and the remaining runtime qualification limits.
No command accepts a path, key, password, or encrypted header. The exact native
binary digest belongs to later external release evidence.

## Development and checks

Use Node.js 22 or later, the repository's pinned Rust toolchain, and the
[platform prerequisites](../../docs/BUILD.md). Build shared libraries before the
frontend because workspace imports resolve to their generated `dist` directories.

```sh
npm install
make libs
npm run tauri:dev -w @smirk/desktop
```

The Vite development server uses port 1420. To check the shell without starting
it or signing an artifact:

```sh
npm run typecheck -w @smirk/desktop
npm test -w @smirk/desktop
node --test scripts/__tests__/*.test.mjs
```

The desktop regression suite bundles the swap transport and executes a quote
through simulated native IPC. This proves transport selection without spending
funds or contacting a swap provider. It does not replace a packaged-app quote
check on each operating system.

## Packaging and release evidence

```sh
npm run tauri:build -w @smirk/desktop
```

Tauri writes to `src-tauri/target/release/bundle`, or the corresponding target
triple directory when `--target` is supplied. The configured targets are macOS
`.app`, Linux AppImage and Debian packages, and Windows NSIS installers. CI wraps
the macOS app in a disk image and stages Windows portable executables separately.
A local development package is not proof that a release is signed or notarized.

The [release workflow](../../.gitea/workflows/desktop-build.yml) builds candidates
and uploads internal workflow artifacts named by source commit. It does not
replace public release assets. Each platform carries generated
`RELEASE-PROVENANCE-<platform>-v<version>.json` evidence tying its artifact digests
to the exact source commit and tree.

- macOS requires Developer ID signing, the expected Apple team, hardened runtime,
  a valid notarization staple, and Gatekeeper acceptance before staging.
- Windows uses the signing broker and verifies Authenticode, publisher, and
  timestamp on both installer and portable executable. Unsigned comparison
  artifacts stay separately named.
- Linux and the extension receive detached release signatures when the complete
  candidate set is assembled.

Use the [shared release candidate procedure](../../docs/BUILD.md#release-candidates-and-signatures)
to collect one successful run, verify its exact source provenance, and sign the
complete set. Reports and release decisions belong in `~/journal`.

## Updates and limitations

Users currently update by downloading and reinstalling the verified release.
The Tauri updater plugin, public key, endpoint, and payload-signing configuration
exist, but no client code invokes an update check or installation. These settings
alone do not establish automatic updates.

The desktop has no extension background worker, alarm service, or notification
service. Auto-lock uses a foreground timer and checks the original expiry when
the wallet reopens; reopening does not extend it. Background hints and native
notifications therefore have less coverage than the extension. There is no
system tray, autostart option, or `smirk://` deep-link handler.

Webview network policy accepts runtime-selected backends. The native HTTP
allowlist currently governs Trocador only. Do not describe that provider scope
as a general network restriction for the wallet.

## Release checklist

- [ ] All platform candidates identify the same reviewed source commit and tree.
- [ ] Packaged wallet unlock, send, and quote checks pass on each supported OS.
- [ ] macOS signature, notarization, staple, and Gatekeeper checks pass.
- [ ] Windows executable signatures, publisher, and timestamps pass.
- [ ] Artifact provenance, checksums, and detached signatures verify.
- [ ] Update and support copy states the behavior this release actually provides.
- [ ] Publication and store submission use their separately reviewed release lane.


### Qualification CLI packaging

The enrollment/operator CLI is an explicitly declared Cargo binary gated by
`local-swap-enrollment`; ordinary bundles keep that feature off. Its entry point
lives in `src-tauri/operator-bin`, outside Tauri CLI's automatic `src/bin` scan.
This prevents the pinned bundler from adding the disabled tool back into desktop
packages. Explicit `cargo build --bin smirk-local-swap-enroll --features
local-swap-enrollment` and the separately enabled `local-swap-operator` feature
remain available with the reviewed qualification overlay. No tool is activated
or enrolled by packaging the ordinary desktop application.

`node --test scripts/__tests__/desktop-default-bundle.test.mjs` uses the actual
locked Tauri CLI and Cargo target metadata with inert, unsigned fixture binaries.
It verifies default packaging with absent and stale tool outputs on Linux or
macOS; it does not launch a wallet or qualify a production artifact.
