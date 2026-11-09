#!/usr/bin/env bash
# Fixed disposable keychain custody. The caller owns the EXIT/signal traps.
work= keychain=
smirk_macos_signing_prepare() {
  local source_root
  source_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
  for name in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY RUNNER_TEMP; do
    [ -n "${!name:-}" ] || { echo "macOS signing: $name is missing." >&2; return 1; }
  done
  work=$(mktemp -d "$RUNNER_TEMP/smirk-macos-sign.XXXXXX")
  keychain="$work/signing.keychain-db"
  # Build from the reviewed source without inheriting any signing input.
  /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin /usr/bin/xcrun clang \
    -fobjc-arc -Wall -Wextra -Werror -Wno-deprecated-declarations -framework Foundation -framework Security \
    "$source_root/scripts/ci/macos-signing-keychain.m" -o "$work/keychain-helper"
  builtin printf '%s' "$APPLE_CERTIFICATE" | /usr/bin/openssl base64 -d -A > "$work/identity.p12"
  /usr/bin/openssl pkcs12 -in "$work/identity.p12" -passin env:APPLE_CERTIFICATE_PASSWORD \
    -nodes -out "$work/identity.pem" 2>/dev/null \
    || { echo 'macOS signing: the protected PKCS12 does not open.' >&2; return 1; }
  /usr/bin/openssl pkcs12 -export -in "$work/identity.pem" -out "$work/transfer.p12" \
    -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 -passout env:APPLE_CERTIFICATE_PASSWORD 2>/dev/null \
    || { echo 'macOS signing: runner-compatible PKCS12 preparation failed.' >&2; return 1; }
  rm -f -- "$work/identity.p12" "$work/identity.pem"
  "$work/keychain-helper" "$keychain" < "$work/transfer.p12"
  rm -f -- "$work/transfer.p12"
  /usr/bin/security set-keychain-settings -lut 14400 "$keychain"
  /usr/bin/security find-identity -v -p codesigning "$keychain" | grep -qF "\"$APPLE_SIGNING_IDENTITY\"" \
    || { echo 'macOS signing: the selected valid code-signing identity is unavailable.' >&2; return 1; }
}
smirk_macos_signing_cleanup() {
  local status=$? cleanup_status=0
  trap - EXIT HUP INT TERM
  if [ -n "$keychain" ] && [ -e "$keychain" ]; then
    /usr/bin/security delete-keychain "$keychain" >/dev/null 2>&1 || cleanup_status=$?
  fi
  if [ "$cleanup_status" -ne 0 ]; then
    echo "macOS signing: private keychain cleanup failed (status $cleanup_status); private work retained." >&2
    exit 1
  fi
  if [ -n "$work" ]; then rm -rf -- "$work" || status=1; fi
  exit "$status"
}
