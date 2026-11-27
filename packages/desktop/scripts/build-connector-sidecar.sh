#!/usr/bin/env bash
# Builds the smirk-connector Tor sidecar for one target and places it where
# Tauri's `bundle.externalBin` looks for it: src-tauri/binaries/
# smirk-connector-<target-triple>[.exe].
#
# Only builds with the private-transport feature bundle it:
#   scripts/build-connector-sidecar.sh [TARGET]
#   npm run tauri build -- --features private-transport \
#     --config src-tauri/tauri.private-transport.conf.json
#
# TARGET defaults to the host's triple. --locked: the connector's own
# Cargo.lock is the reviewed dependency set; a build that needs to change it
# fails instead.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$here/../.." && pwd)"
target="${1:-$(rustc -vV | sed -n 's/^host: //p')}"
if [ -z "$target" ]; then
  echo "build-connector-sidecar: could not determine the target triple" >&2
  exit 1
fi

cargo build --locked --release \
  --manifest-path "$repo/crates/smirk-connector/Cargo.toml" \
  --target "$target" --bin smirk-connector

suffix=""
case "$target" in *windows*) suffix=".exe" ;; esac
out="$here/src-tauri/binaries"
mkdir -p "$out"
cp "$repo/crates/smirk-connector/target/$target/release/smirk-connector$suffix" \
  "$out/smirk-connector-$target$suffix"
echo "sidecar: $out/smirk-connector-$target$suffix"
