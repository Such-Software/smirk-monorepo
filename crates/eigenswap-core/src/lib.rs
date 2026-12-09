//! Offline, deterministic core of a taker for BTC to XMR atomic swaps with
//! eigenwallet makers.
//!
//! This crate is an independent implementation written from the behavioral
//! specification in `docs/eigenswap/spec` only. It performs no networking, no
//! file or database access and reads no clock: randomness is injected and
//! times and heights are passed in. It is not wired into any application.
//!
//! The crate is checked against bytes captured from one regtest run of the
//! reference software (`tests/vectors`, clause prefix VEC), not against a
//! live maker on a public network. Every constant lives in [`params`] and
//! every wire layout in [`wire`], so that a further capture can correct
//! either with a small edit. Assumptions made where the specification is
//! silent, and places where the captured bytes disagree with it, are marked
//! `SPEC-GAP(<clause>)` in the code and recorded in
//! `docs/eigenswap/spec/QUESTIONS.md`.
#![forbid(unsafe_code)]

pub mod bitcoin;
pub mod checkpoint;
pub mod crypto;
pub mod driver;
pub mod keys;
pub mod machine;
pub mod monero;
pub mod params;
pub mod persist;
pub mod setup;
pub mod sweep;
pub mod trade_view;
pub mod wire;

#[cfg(test)]
mod kat;
