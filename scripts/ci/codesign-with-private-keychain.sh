#!/usr/bin/env bash
# Tauri's credential-free identity path uses only this fixed native signer.
set -euo pipefail
case "${SMIRK_MACOS_SIGNING_KEYCHAIN:-}" in
  "$RUNNER_TEMP"/smirk-macos-sign.*/signing.keychain-db) ;;
  *) echo 'codesign adapter: the owned keychain scope is missing.' >&2; exit 1 ;;
esac
[ -f "$SMIRK_MACOS_SIGNING_KEYCHAIN" ] && [ ! -L "$SMIRK_MACOS_SIGNING_KEYCHAIN" ] \
  || { echo 'codesign adapter: the owned keychain is unavailable.' >&2; exit 1; }
for argument in "$@"; do
  case "$argument" in -k|-k*|--keychain|--keychain=*) echo 'codesign adapter: caller keychain overrides are refused.' >&2; exit 1 ;; esac
done
exec /usr/bin/codesign --keychain "$SMIRK_MACOS_SIGNING_KEYCHAIN" "$@"
