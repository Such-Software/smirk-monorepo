#!/usr/bin/env bash
# Inspect both distributable filesystem images on their native Linux runner.
set -euo pipefail
bundle="${1:?expected Tauri bundle directory}"
reference="${2:?expected staged connector}"
verifier="$(realpath "$(dirname "$0")/verify-browser-status-host.mjs")"
bundle="$(cd "$bundle" && pwd)"
reference="$(realpath "$reference")"
temp="$(mktemp -d)"
trap 'rm -rf "$temp"' EXIT
shopt -s nullglob
debs=("$bundle"/deb/*.deb)
images=("$bundle"/appimage/*.AppImage)
if [[ ${#debs[@]} != 1 || ${#images[@]} != 1 ]]; then
  echo 'Expected one Debian package and one AppImage for Tor verification.' >&2
  exit 1
fi
cd "$temp"
dpkg-deb --extract "${debs[0]}" deb
"${images[0]}" --appimage-extract >/dev/null
for root in deb squashfs-root; do
  exe="$root/usr/bin/smirk-connector"
  [[ -f "$exe" && -x "$exe" && ! -L "$exe" ]] || { echo "Missing executable connector in $root" >&2; exit 1; }
  cmp "$reference" "$exe" || { echo "Bundled connector differs in $root" >&2; exit 1; }
  result=0
  "$exe" >usage 2>&1 || result=$?
  [[ "$result" == 2 ]] && grep -Fxq 'usage: smirk-connector tor --state DIR --cache DIR' usage || { echo "Bundled connector could not start in $root" >&2; exit 1; }
done
node "$verifier" deb/usr/bin/smirk-desktop --check-registration
node "$verifier" "${images[0]}" --check-registration
