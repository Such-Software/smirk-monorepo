//! Experimental peer-to-peer swap protocols.
//!
//! The optional BasicSwap module prepares and validates messages.
//! Browser bindings are separately gated. Settlement is unavailable.

#[cfg(feature = "basicswap-interop")]
pub mod basicswap;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(all(feature = "browser-interop", target_arch = "wasm32"))]
mod browser;
