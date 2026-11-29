#!/usr/bin/env bash
# Build the fixed universal candidate without Tauri's argv-based key import.
set -euo pipefail
set +x
build_umask=$(umask)
umask 077
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
source "$script_dir/macos-signing-common.sh"
trap smirk_macos_signing_cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
smirk_macos_signing_prepare
smirk_macos_notary_prepare
mkdir "$work/bin"
cp "$script_dir/codesign-with-private-keychain.sh" "$work/bin/codesign"
chmod 0700 "$work/bin/codesign"
export SMIRK_MACOS_SIGNING_KEYCHAIN="$keychain"
export PATH="$work/bin:$PATH"
# Tauri must use its identity-only path, which never imports certificate inputs.
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD
umask "$build_umask"
npm run tauri:build -w @smirk/desktop -- --features native-ready-backup-file --target universal-apple-darwin \
  --config '{"bundle":{"createUpdaterArtifacts":false}}' -- --locked
# Only the final stapled app may enter its updater archive and detached signature.
shopt -s nullglob
apps=(packages/desktop/src-tauri/target/universal-apple-darwin/release/bundle/macos/*.app)
[ "${#apps[@]}" -eq 1 ] || { echo 'macOS signing: exactly one built app is required.' >&2; exit 1; }
app="${apps[0]}"
/usr/bin/ditto -c -k --keepParent --sequesterRsrc "$app" "$work/notary-app.zip"
smirk_macos_notary_submit "$work/notary-app.zip" "$work/notary-app.json"
/usr/bin/xcrun stapler staple "$app"
bash "$script_dir/../verify-macos-release.sh" "$app" --managed-tor
archive="$app.tar.gz"
[ ! -e "$archive" ] && [ ! -e "$archive.sig" ] \
  || { echo 'macOS signing: a pre-staple updater artifact already exists.' >&2; exit 1; }
/usr/bin/tar -czf "$archive" -C "$(dirname -- "$app")" "$(basename -- "$app")"
mkdir "$work/archive-readback"
/usr/bin/tar -xzf "$archive" -C "$work/archive-readback"
bash "$script_dir/../verify-macos-release.sh" "$work/archive-readback/$(basename -- "$app")" --managed-tor
/usr/bin/diff -qr "$app" "$work/archive-readback/$(basename -- "$app")" >/dev/null \
  || { echo 'macOS signing: updater app bytes differ from the final stapled app.' >&2; exit 1; }
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"
npm run tauri -w @smirk/desktop -- signer sign "$archive"
node "$script_dir/verify-macos-updater.mjs" "$archive"
