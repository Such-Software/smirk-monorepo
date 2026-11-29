#!/usr/bin/env bash
# Validate the built app before any candidate archive is staged.
set -euo pipefail

fail() { echo "verify-macos-release: $1" >&2; exit 1; }
APP="${1:-}"
[ -n "$APP" ] && [ -d "$APP" ] || fail 'supply the built .app directory'
[ -n "${APPLE_TEAM_ID:-}" ] || fail 'expected Apple team is missing'

if [ "${2:-}" = --managed-tor ]; then
  for name in smirk-desktop smirk-connector; do
    member="$APP/Contents/MacOS/$name"
    [ -f "$member" ] && [ -x "$member" ] && [ ! -L "$member" ] || fail "missing regular executable $name"
    case "$(lipo -archs "$member")" in
      'arm64 x86_64'|'x86_64 arm64') ;;
      *) fail "$name does not contain both release architectures" ;;
    esac
    codesign --verify --strict "$member" || fail "$name has an invalid signature"
    identity="$(codesign --display --verbose=4 "$member" 2>&1)" || fail "cannot read $name signing identity"
    [ "$(printf '%s\n' "$identity" | sed -n 's/^TeamIdentifier=//p')" = "$APPLE_TEAM_ID" ] || fail "$name has an unexpected signing team"
    printf '%s\n' "$identity" | grep -q '^Authority=Developer ID Application:' || fail "$name lacks a Developer ID Application signature"
    printf '%s\n' "$identity" | grep -q '^CodeDirectory .*flags=.*runtime' || fail "$name lacks hardened runtime"
  done
elif [ "$#" -ne 1 ]; then
  fail 'expected an app path and optional --managed-tor'
fi

codesign --verify --deep --strict "$APP" || fail 'codesign rejected the built app; see its diagnostic above'
details="$(codesign --display --verbose=4 "$APP" 2>&1)" \
  || fail 'codesign could not read the built app identity'
team="$(printf '%s\n' "$details" | sed -n 's/^TeamIdentifier=//p')"
[ "$team" = "$APPLE_TEAM_ID" ] || fail 'built app signer does not match the expected Apple team'
printf '%s\n' "$details" | grep -q '^Authority=Developer ID Application:' \
  || fail 'built app has no Developer ID Application signature'
printf '%s\n' "$details" | grep -q '^CodeDirectory .*flags=.*runtime' \
  || fail 'built app does not enable hardened runtime'
xcrun stapler validate "$APP" || fail 'the built app has no valid notarization staple'
spctl --assess --type execute --verbose "$APP" || fail 'Gatekeeper rejected the built app'
echo 'Verified macOS Developer ID signature, expected team, hardened runtime, notarization staple, and Gatekeeper acceptance.'
