//! Native networking for a taker of BTC to XMR atomic swaps with
//! eigenwallet makers.
//!
//! This crate carries bytes. Every message layout, every check and every
//! decision about a swap lives in `eigenswap-core`; what is added here is
//! what the network section of the specification (prefix NET) asks of a
//! transport: where a byte stream comes from ([`provider`], [`socks5`]),
//! which addresses may be dialed ([`address`], [`target`]), who the taker
//! is on the network ([`identity`]), the connection upgrade and the stream
//! cap ([`transport`], [`connection`]), and the stream disciplines of the
//! application protocols ([`protocol`], [`setup`], [`client`]).
//!
//! It is written from `docs/eigenswap/spec` only, on top of rust-libp2p at
//! the versions NET-1 names. It is native only and is not wired into any
//! application. Rendezvous discovery, wormholes, Hermes, WebSocket and
//! relay transports are not implemented.
//!
//! What the tests show: `tests/replay.rs` plays bytes captured from the
//! reference maker and taker and is evidence about the wire format.
//! `tests/loopback.rs` runs against a maker stub written from the same
//! specification and shows self-consistency only. Nothing here has yet
//! exchanged a byte with a real maker.
#![forbid(unsafe_code)]

pub mod address;
pub mod client;
pub mod connection;
pub mod identity;
pub mod limits;
pub mod protocol;
pub mod provider;
pub mod setup;
pub mod socks5;
pub mod target;
pub mod transport;
