#!/usr/bin/env bash
# Local Chrome extension build with native peer-to-peer swaps on. Mirrors the native_product job and
# the frontend binding steps of .gitea/workflows/desktop-build.yml, on a Mac with Homebrew LLVM.
# Needs: cargo 1.97.1, wasm-bindgen 0.2.121, /opt/homebrew/opt/llvm, a clean git tree, node deps installed.
# Usage: scripts/build-local-p2p-extension.sh [out-dir]   (default ~/Build/smirk-v032-local)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$HOME/Build/smirk-v032-local}"
LLVM="${LLVM_PREFIX:-/opt/homebrew/opt/llvm}"
STAMP="$(date +%Y%m%d-%H%M%S)"
WORK="$OUT/work-$STAMP"
cd "$ROOT"
test -z "$(git status --porcelain)" || { echo 'Tree is not clean; commit first (the product binds the source commit).' >&2; exit 1; }
BUILD_COMMIT="$(git rev-parse HEAD)"
test "$(cargo --version | cut -d' ' -f2)" = 1.97.1 || { echo 'cargo 1.97.1 required.' >&2; exit 1; }
WB="${WASM_BINDGEN:-$HOME/.cargo/bin/wasm-bindgen}"
test "$("$WB" --version | cut -d' ' -f2)" = 0.2.121 || { echo 'wasm-bindgen 0.2.121 required.' >&2; exit 1; }
mkdir -p "$WORK"
# Homebrew LLVM supplies the wasm C toolchain for secp256k1 (needed by make wasm too).
export CC_wasm32_unknown_unknown="$LLVM/bin/clang" AR_wasm32_unknown_unknown="$LLVM/bin/llvm-ar"

# 1. Asset registry (source admission reads it) and the wallet wasm.
npm run build -w @smirk/assets
npm run build -w @smirk/wasm
make wasm

# 2. Prior product (reproducible-path remap) and the fixed reverse-settlement product.
export CARGO_TARGET_DIR="$WORK/target"
export CARGO_ENCODED_RUSTFLAGS="$(printf '%s\037%s\037%s' "--remap-path-prefix=$ROOT=/smirk" "--remap-path-prefix=$HOME/.cargo=/cargo" "--remap-path-prefix=$HOME/.rustup=/rustup")"
cargo build --locked --release -p swap-core --no-default-features --features browser-owned-leader-recovery --target wasm32-unknown-unknown
"$WB" --target web --out-dir "$WORK/prior" "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/swap_core.wasm"
unset CARGO_ENCODED_RUSTFLAGS
node --import tsx packages/extension/scripts/build-native-swap-product.ts \
  --profile reverse-settlement --out "$WORK/producer" \
  --cargo "$(command -v cargo)" --wasm-bindgen "$WB" \
  --target-dir "$CARGO_TARGET_DIR" --prior-product "$WORK/prior/swap_core_bg.wasm"

# 3. Seal, then consume against this checked source, exactly as the release jobs do. The tool reports through
# GITHUB_OUTPUT, so give it a file and read the values back.
read -r ADMISSION_SHA256 < "$WORK/producer/admission.sha256"
out_value() { grep -m1 "^$2=" "$1" | cut -d= -f2-; }
export GITHUB_OUTPUT="$WORK/pack.out"; : > "$GITHUB_OUTPUT"
node --import tsx scripts/native-release-product.mjs pack \
  --admission "$WORK/producer/admission.json" --expect-admission "$ADMISSION_SHA256" \
  --out "$WORK/bundle" --build-commit "$BUILD_COMMIT"
MANIFEST_SHA256="$(out_value "$GITHUB_OUTPUT" manifest_sha256)"
test -n "$MANIFEST_SHA256" || { echo 'pack reported no manifest digest.' >&2; exit 1; }
export GITHUB_OUTPUT="$WORK/consume.out"; : > "$GITHUB_OUTPUT"
node --import tsx scripts/native-release-product.mjs consume \
  --bundle "$WORK/bundle" --expect-manifest "$MANIFEST_SHA256" --out "$WORK/local" --build-commit "$BUILD_COMMIT"

# 4. Bind the admitted product to the Chrome frontend build and build it.
export SMIRK_NATIVE_SWAP_ADMISSION="$(out_value "$GITHUB_OUTPUT" admission)"
export SMIRK_NATIVE_SWAP_ADMISSION_SHA256="$(out_value "$GITHUB_OUTPUT" admission_sha256)"
unset GITHUB_OUTPUT
export SMIRK_SEALED_WALLET_BUNDLE="$WORK/bundle" SMIRK_SEALED_WALLET_MANIFEST_SHA256="$MANIFEST_SHA256" SMIRK_SEALED_WALLET_BUILD_COMMIT="$BUILD_COMMIT"
make ext-chrome
rm -rf "$OUT/chrome"; cp -R packages/extension/dist "$OUT/chrome"
node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log("publicRoles:",JSON.stringify(p.publicRoles??"absent (not SMIRK_PUBLIC_RELEASE)"))' "$OUT/chrome/native-swap/provenance.json"
echo "Unpacked extension: $OUT/chrome   (load via chrome://extensions, Developer mode, Load unpacked)"
