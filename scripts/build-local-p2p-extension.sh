#!/usr/bin/env bash
# Local Chrome extension build with native peer-to-peer swaps on. Mirrors the native_product job and
# the frontend binding steps of .gitea/workflows/desktop-build.yml, on a Mac with Homebrew LLVM.
# Needs: cargo 1.97.1, wasm-bindgen 0.2.121, /opt/homebrew/opt/llvm, a clean git tree, node deps installed.
# Usage: scripts/build-local-p2p-extension.sh [out-dir]   (defaults to a versioned directory under ~/Build)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(node -p 'require(process.argv[1]).version' "$ROOT/packages/extension/manifest.json")"
OUT="${1:-$HOME/Build/smirk-v${VERSION//./}-local}"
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
make wasm WASM_WOW_SPEND_PREPARATION=1  # the release workflow sets this; without it the wallet cannot build a WOW swap deposit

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
read -r ADMISSION_SHA256 < "$WORK/producer/admission.sha256"

# 3. Bind the freshly built product straight into the Chrome frontend build. The release workflow additionally
# seals and re-consumes the product through scripts/native-release-product.mjs, which insists on the Builds
# two-parent ingress wrapper; a local build has no wrapper, so that ceremony is skipped here. The plugin still
# validates the admission file, its digest, the product bytes and the clean source commit.
export SMIRK_NATIVE_SWAP_ADMISSION="$WORK/producer/admission.json"
export SMIRK_NATIVE_SWAP_ADMISSION_SHA256="$ADMISSION_SHA256"
# Public-release mode makes provenance.json list publicRoles (and refuses any private selector).
export SMIRK_PUBLIC_RELEASE=1
# The wallet package from step 1 already contains spend preparation. Run the
# frontend stage directly so a second make cannot replace it with a default build.
node scripts/build-workspaces.mjs chrome
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
const wallet = await WebAssembly.compile(readFileSync('packages/extension/dist/wasm/smirk_wasm_bg.wasm'));
const exports = new Set(WebAssembly.Module.exports(wallet).map(entry => entry.name));
for (const asset of ['wow', 'xmr']) {
  for (const name of [`prepare_wallet_${asset}_spend`, `sign_wallet_${asset}_spend_exact`]) {
    if (!exports.has(name)) throw new Error(`Packaged wallet is missing ${name}`);
  }
}
JS
rm -rf "$OUT/chrome"; cp -R packages/extension/dist "$OUT/chrome"
node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log("publicRoles:",JSON.stringify(p.publicRoles??"absent (not SMIRK_PUBLIC_RELEASE)"))' "$OUT/chrome/native-swap/provenance.json"
echo "Unpacked extension: $OUT/chrome   (load via chrome://extensions, Developer mode, Load unpacked)"
