//! The Bitcoin side of the swap: scripts, the presigned transaction graph,
//! fees, signature hashes, witnesses, timelocks and secret extraction (BTC).
//!
//! Transactions are modeled with a small consensus codec in [`tx`] so that
//! the library links no C code and builds for `wasm32-unknown-unknown`. The
//! test suite cross-checks identifiers, signature hashes, weights, address
//! scripts and dust thresholds against the `bitcoin` crate.

pub mod extract;
pub mod fees;
pub mod graph;
pub mod lock;
pub mod script;
pub mod timelock;
pub mod tx;
