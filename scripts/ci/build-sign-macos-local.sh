#!/usr/bin/env bash
# Hand fallback for the CI macOS leg: build, sign, notarize and staple the
# universal app, then the DMG, on a Mac with a normal toolchain. It is the same
# result tauri-action gives the CI job, without a runner.
#
#   scripts/ci/build-sign-macos-local.sh [OUT_DIR]      (run from the repo root)
#
# Inputs are ENVIRONMENT VARIABLES only; values are never printed and never
# placed on a command line:
#   APPLE_CERTIFICATE            base64 PKCS#12 of the Developer ID Application identity
#   APPLE_CERTIFICATE_PASSWORD   its password
#   APPLE_SIGNING_IDENTITY       e.g. "Developer ID Application: Such Software LLC (TEAMID)"
#   APPLE_TEAM_ID
#   APPLE_API_ISSUER, APPLE_API_KEY (key id)
#   APPLE_API_KEY_PATH           path to the .p8, OR APPLE_API_KEY_P8_BASE64 (decoded to a private temp file)
#   TAURI_SIGNING_PRIVATE_KEY    minisign updater key (and TAURI_SIGNING_PRIVATE_KEY_PASSWORD if it has one)
#   VITE_TROCADOR_API_KEY        the release build input, identical to the other platforms
# The caller also exports whatever the candidate source needs at build time
# (for example SMIRK_PUBLIC_RELEASE=1, WASM_WOW_SPEND_PREPARATION=1 and
# CC/AR_wasm32_unknown_unknown pointing at Homebrew LLVM). Set
# SMIRK_LOCAL_SKIP_LIBS=1 if `make libs` has already been run.
#
# A temporary keychain holds the identity and is deleted on every exit. Tauri
# then signs with the identity only (it never sees the certificate or its
# password) and notarizes through the API key.
set -euo pipefail
set +x
umask 077
fail() { echo "build-sign-macos-local: $1" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || fail 'run this on macOS'
[ -f packages/desktop/src-tauri/tauri.conf.json ] || fail 'run from the repository root'
for name in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_TEAM_ID \
            APPLE_API_ISSUER APPLE_API_KEY TAURI_SIGNING_PRIVATE_KEY VITE_TROCADOR_API_KEY; do
  [ -n "${!name:-}" ] || fail "$name is not set"
done
[ -n "${APPLE_API_KEY_PATH:-}${APPLE_API_KEY_P8_BASE64:-}" ] || fail 'set APPLE_API_KEY_PATH or APPLE_API_KEY_P8_BASE64'

version="$(node -p "require('./packages/extension/manifest.json').version")"
mkdir -p "${1:-$PWD/macos-out}"
out="$(cd "${1:-$PWD/macos-out}" && pwd)"

work="$(mktemp -d "${TMPDIR:-/tmp}/smirk-mac-local.XXXXXX")"
RUNNER_TEMP="$work"; export RUNNER_TEMP
keychain="$work/signing.keychain-db"
original_keychains=()
while IFS= read -r line; do
  line="${line#"${line%%[![:space:]]*}"}"; line="${line%\"}"; line="${line#\"}"
  [ -n "$line" ] && original_keychains+=("$line")
done < <(security list-keychains -d user)
cleanup() {
  if [ "${#original_keychains[@]}" -gt 0 ]; then
    security list-keychains -d user -s "${original_keychains[@]}" >/dev/null 2>&1 || true
  fi
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT HUP INT TERM

if [ -z "${APPLE_API_KEY_PATH:-}" ]; then
  APPLE_API_KEY_PATH="$work/AuthKey.p8"
  printf '%s' "$APPLE_API_KEY_P8_BASE64" | /usr/bin/openssl base64 -d -A > "$APPLE_API_KEY_PATH"
fi
[ -f "$APPLE_API_KEY_PATH" ] || fail 'the notarization API key file is missing'
export APPLE_API_KEY_PATH

# Identity into a one-use keychain. The certificate password reaches openssl by
# environment name only; the transfer and keychain passwords are random and
# local. LibreSSL SHA-1/3DES keeps the re-wrapped file importable by `security`.
transfer="$(/usr/bin/openssl rand -hex 24)"
keychain_password="$(/usr/bin/openssl rand -hex 24)"
printf '%s' "$APPLE_CERTIFICATE" | /usr/bin/openssl base64 -d -A > "$work/identity.p12"
/usr/bin/openssl pkcs12 -in "$work/identity.p12" -passin env:APPLE_CERTIFICATE_PASSWORD -nodes -out "$work/identity.pem" 2>/dev/null \
  || fail 'the Developer ID identity does not open with its password'
TRANSFER_PASSWORD="$transfer" /usr/bin/openssl pkcs12 -export -in "$work/identity.pem" -out "$work/transfer.p12" \
  -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 -passout env:TRANSFER_PASSWORD 2>/dev/null \
  || fail 'could not re-wrap the identity for import'
rm -f "$work/identity.p12" "$work/identity.pem"
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 7200 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$work/transfer.p12" -k "$keychain" -P "$transfer" -T /usr/bin/codesign >/dev/null \
  || fail 'could not import the identity into the temporary keychain'
rm -f "$work/transfer.p12"
security set-key-partition-list -S apple-tool:,apple: -s -k "$keychain_password" "$keychain" >/dev/null \
  || fail 'could not authorize codesign for the temporary keychain'
security list-keychains -d user -s "$keychain" ${original_keychains[@]+"${original_keychains[@]}"}
security find-identity -v -p codesigning "$keychain" | grep -qF "\"$APPLE_SIGNING_IDENTITY\"" \
  || fail 'the expected Developer ID Application identity is not in the certificate'

# The DMG step needs the certificate inputs again, so keep copies for it and
# remove them from the environment Tauri sees.
dmg_cert="$APPLE_CERTIFICATE"; dmg_pass="$APPLE_CERTIFICATE_PASSWORD"
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD

[ -n "${SMIRK_LOCAL_SKIP_LIBS:-}" ] || make libs
rustup target add aarch64-apple-darwin x86_64-apple-darwin >/dev/null
npm run tauri:build -w @smirk/desktop -- --features native-ready-backup-file --target universal-apple-darwin -- --locked

base=packages/desktop/src-tauri/target/universal-apple-darwin/release/bundle
shopt -s nullglob
apps=("$base"/macos/*.app)
[ "${#apps[@]}" -eq 1 ] || fail 'exactly one built app is required'
bash scripts/verify-macos-release.sh "${apps[0]}" --managed-tor

dmg="$out/Smirk-Wallet-$version.dmg"
APPLE_CERTIFICATE="$dmg_cert" APPLE_CERTIFICATE_PASSWORD="$dmg_pass" \
  bash scripts/ci/sign-macos-dmg.sh "${apps[0]}" "$dmg"

for f in "$base"/macos/*.app.tar.gz "$base"/macos/*.app.tar.gz.sig; do
  [ -f "$f" ] && cp "$f" "$out/"
done
[ -f "$out/$(basename "${apps[0]}").tar.gz.sig" ] || fail 'the updater signature was not produced'
echo "Built, signed and notarized into $out:"; ls -1 "$out"
