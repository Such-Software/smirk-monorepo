//! Every limit and deadline of the network layer, each with its clause.
//!
//! Nothing here is negotiated: these are the values a 5.0.4 maker runs with
//! (NET-14, NET-16, NET-17) or the bounds the specification sets for a
//! taker (NET-79). Byte limits of the application codecs live in
//! `eigenswap_core::params`.

use std::time::Duration;

/// NET-14, NET-15, NET-79: open streams on one connection, counting both
/// directions together.
pub const MAX_STREAMS_PER_CONNECTION: usize = 5;

/// NET-15: the multiplexer's own hard limit. One above the cap, so that a
/// sixth inbound stream can be reset instead of ending the connection the
/// way the maker's multiplexer would (NET-14). Outbound streams never get
/// this far: they are refused at [`MAX_STREAMS_PER_CONNECTION`].
///
/// SPEC-GAP(NET-15): the clause asks for a cap of five and for a reset of
/// the offending inbound stream. Yamux can only reset a stream it has
/// accepted, so the two cannot both hold at a multiplexer limit of five.
/// A burst of two or more streams above the cap still ends the connection.
/// See QUESTIONS.md, round three, T1.
pub const MUXER_HARD_STREAM_LIMIT: usize = MAX_STREAMS_PER_CONNECTION + 1;

/// NET-16, NET-79: transport dial plus multistream-select, Noise and Yamux,
/// for a clearnet target.
pub const UPGRADE_TIMEOUT: Duration = Duration::from_secs(10);

/// NET-16: the local budget for an onion target. The maker's own 10 s only
/// start when it sees the stream.
pub const ONION_UPGRADE_TIMEOUT: Duration = Duration::from_secs(30);

/// NET-17, NET-79: protocol negotiation on one stream.
pub const STREAM_NEGOTIATION_TIMEOUT: Duration = Duration::from_secs(10);

/// NET-56, NET-79, FSM-59: one quote, encrypted signature, cooperative
/// redeem or transfer proof exchange, negotiation included.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);

/// SET-66: seconds kept in hand when deciding, out of the 180 s decision
/// window (the reference budgets 60 s and 90 s and leaves 30).
pub const DECISION_MARGIN_SECS: u64 = 30;

/// NET-30: a ping payload.
pub const PING_PAYLOAD_LEN: usize = 32;

/// NET-47: an address in binary form.
pub const MAX_ADDRESS_BYTES: usize = 512;

/// NET-23: the ping protocol, served to the maker (NET-30).
pub const PING_PROTOCOL_ID: &str = "/ipfs/ping/1.0.0";
