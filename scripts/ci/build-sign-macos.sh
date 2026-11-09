#!/usr/bin/env bash
# Build the fixed universal candidate without Tauri's argv-based key import.
set -euo pipefail
set +x
umask 077
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
source "$script_dir/macos-signing-common.sh"
trap smirk_macos_signing_cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
smirk_macos_signing_prepare
mkdir "$work/bin"
cp "$script_dir/codesign-with-private-keychain.sh" "$work/bin/codesign"
chmod 0700 "$work/bin/codesign"
export SMIRK_MACOS_SIGNING_KEYCHAIN="$keychain"
export PATH="$work/bin:$PATH"
# Tauri must use its identity-only path, which never imports certificate inputs.
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD
npm run tauri -w @smirk/desktop -- build --features native-ready-backup-file --target universal-apple-darwin -- --locked
