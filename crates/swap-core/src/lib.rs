//! Experimental peer-to-peer swap protocols.
//!
//! BasicSwap messages and LTC/WOW leader settlement use separate optional features.
//! Funded settlement and browser bindings remain disabled by default.

#[cfg(feature = "basicswap-interop")]
pub mod basicswap;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(all(feature = "browser-interop", target_arch = "wasm32"))]
mod browser;
