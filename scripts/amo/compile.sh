#!/bin/bash
set -euo pipefail
cd source
export PATH="/usr/lib/llvm-19/bin:$PATH"
export CARGO_HOME="$HOME/.cargo" RUSTUP_HOME="$HOME/.rustup"
# Use Clang for host build scripts too. GCC collect2 can crash under QEMU.
export CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=/usr/bin/clang-19
export CC_wasm32_unknown_unknown=/usr/bin/clang-19 AR_wasm32_unknown_unknown=/usr/bin/llvm-ar-19
export CARGO_ENCODED_RUSTFLAGS="$(printf '%s\037%s\037%s' "--remap-path-prefix=$PWD=/smirk" "--remap-path-prefix=$CARGO_HOME=/cargo" "--remap-path-prefix=$RUSTUP_HOME=/rustup")"
export CARGO_TARGET_DIR="$PWD/target"
cargo build --locked --release -p swap-core --no-default-features --features browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse --target wasm32-unknown-unknown
cargo build --locked --release -p smirk-wasm --features wallet-wow-spend-preparation --target wasm32-unknown-unknown
