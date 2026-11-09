#!/usr/bin/env bash
# Build the macOS disk image from the notarized app, then sign, notarize and
# staple the image itself, before release provenance records it.
#
#   scripts/ci/sign-macos-dmg.sh APP_DIR OUTPUT_DMG
#
# The app inside is already Developer ID signed, notarized and stapled. Without
# this step the container was unsigned and Gatekeeper rejected the image itself
# ("no usable signature"). Every refusal names its cause; nothing is shipped
# unsigned.
#
# Inputs (environment): APPLE_CERTIFICATE (base64 PKCS#12),
# APPLE_CERTIFICATE_PASSWORD, APPLE_SIGNING_IDENTITY, APPLE_TEAM_ID,
# APPLE_API_ISSUER, APPLE_API_KEY, APPLE_API_KEY_PATH. Secrets stay in
# environment variables and RUNNER_TEMP files; the certificate password never
# reaches a command line. A temporary keychain is created for this step and
# removed on every exit.
set -euo pipefail
set +x
umask 077

fail() { echo "sign-macos-dmg: $1" >&2; exit 1; }

APP="${1:-}"
DMG="${2:-}"
[ -n "$APP" ] && [ -d "$APP" ] || fail 'supply the notarized .app directory'
[ -n "$DMG" ] || fail 'supply the output .dmg path'
for name in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_TEAM_ID \
            APPLE_API_ISSUER APPLE_API_KEY APPLE_API_KEY_PATH RUNNER_TEMP; do
  [ -n "${!name:-}" ] || fail "$name is missing; refusing to ship an unsigned disk image"
done
[ -f "$APPLE_API_KEY_PATH" ] || fail 'the notarization API key file is missing'

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
source "$script_dir/macos-signing-common.sh"
trap smirk_macos_signing_cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
smirk_macos_signing_prepare

# Build the image from the notarized app (pure CLI; Tauri's bundle_dmg.sh needs
# a WindowServer the daemon runner does not have).
source="$work/dmg-source"
mkdir -p "$source"
cp -R "$APP" "$source/"
ln -s /Applications "$source/Applications"
rm -f "$DMG"
hdiutil create -volname "Smirk Wallet" -srcfolder "$source" -ov -format UDZO "$DMG" >/dev/null \
  || fail 'hdiutil could not build the disk image'

codesign --force --timestamp --keychain "$keychain" --sign "$APPLE_SIGNING_IDENTITY" "$DMG" \
  || fail 'codesign could not sign the disk image'
codesign --verify --strict "$DMG" || fail 'the signed disk image does not verify'
details="$(codesign --display --verbose=4 "$DMG" 2>&1)" || fail 'codesign could not read the disk image signature'
[ "$(printf '%s\n' "$details" | sed -n 's/^TeamIdentifier=//p')" = "$APPLE_TEAM_ID" ] \
  || fail 'the disk image signer does not match the expected Apple team'

result="$work/notarytool.json"
xcrun notarytool submit "$DMG" --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" \
  --issuer "$APPLE_API_ISSUER" --wait --timeout 45m --output-format json > "$result" \
  || fail 'notarytool submission failed; see its diagnostic above'
status="$(/usr/bin/plutil -extract status raw -o - "$result" 2>/dev/null || true)"
submission="$(/usr/bin/plutil -extract id raw -o - "$result" 2>/dev/null || true)"
[ "$status" = Accepted ] || fail "notarization returned status '${status:-unknown}' for submission ${submission:-unknown}"

xcrun stapler staple "$DMG" >/dev/null || fail 'could not staple the notarization ticket to the disk image'
xcrun stapler validate "$DMG" || fail 'the disk image has no valid notarization staple'
spctl --assess --type open --context context:primary-signature --verbose "$DMG" \
  || fail 'Gatekeeper rejected the signed disk image'
echo "Signed, notarized (submission $submission) and stapled $(basename "$DMG")."
