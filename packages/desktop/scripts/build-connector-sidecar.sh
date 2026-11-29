#!/usr/bin/env bash
# Builds the smirk-connector Tor sidecar for one target and places it where
# Tauri's `bundle.externalBin` looks for it: src-tauri/binaries/
# smirk-connector-<target-triple>[.exe].
#
# npm run tauri:build invokes this for macOS releases. A universal bundle
# needs both native triples as well as the merged executable.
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

out="$here/src-tauri/binaries"
mkdir -p "$out"
# Resolve relative target directories against the caller, just as Cargo does.
cache="${SMIRK_CONNECTOR_TARGET_DIR:-${CARGO_TARGET_DIR:-$repo/crates/smirk-connector/target}}"
mkdir -p "$cache"
cache="$(cd "$cache" && pwd)"
build_slice() {
  local triple="$1" suffix=""
  case "$triple" in *windows*) suffix=".exe" ;; esac
  cargo build --locked --release --manifest-path "$repo/crates/smirk-connector/Cargo.toml" \
    --target-dir "$cache" --target "$triple" --bin smirk-connector
  cp "$cache/$triple/release/smirk-connector$suffix" "$out/smirk-connector-$triple$suffix"
}
if [ "$target" = universal-apple-darwin ]; then
  build_slice aarch64-apple-darwin
  build_slice x86_64-apple-darwin
  lipo -create "$out/smirk-connector-aarch64-apple-darwin" "$out/smirk-connector-x86_64-apple-darwin" \
    -output "$out/smirk-connector-$target"
  case "$(lipo -archs "$out/smirk-connector-$target")" in
    "arm64 x86_64"|"x86_64 arm64") ;;
    *) echo "build-connector-sidecar: the packaged connector needs both macOS architectures" >&2; exit 1 ;;
  esac
else
  build_slice "$target"
fi
