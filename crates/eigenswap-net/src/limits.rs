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

/// One slot of the five that only this side may take. The maker opens at
/// most four streams on its own initiative (NET-15, budget guidance), so a
/// maker that holds four long-lived streams still leaves room for the
/// taker's encrypted signature or cooperative redeem request. A fifth
/// inbound stream is reset like a sixth.
pub const RESERVED_OUTBOUND_STREAMS: usize = 1;

/// Inbound streams one connection holds at most (NET-15).
pub const MAX_INBOUND_STREAMS: usize = MAX_STREAMS_PER_CONNECTION - RESERVED_OUTBOUND_STREAMS;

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

/// NET-30: 5.0.4 peers ping every 15 s with a 60 s timeout. A served ping
/// stream that carries no ping for this long is closed, so an idle stream
/// cannot hold a slot of the budget for ever.
pub const PING_IDLE_TIMEOUT: Duration = Duration::from_secs(60);

/// How long closing a connection may take before the driver is stopped. A
/// peer that never answers the GoAway cannot hold the caller.
pub const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);

/// How long a provider's readiness probe may take before it counts as
/// unavailable (absent evidence is not readiness).
pub const PROVIDER_STATUS_TIMEOUT: Duration = Duration::from_secs(10);

/// NET-79: the quote limit used unless a caller sets a lower one: the
/// 10 MiB hard cap, as the reference taker accepts. A quote without a
/// reserve proof is a few hundred bytes, but a whole-balance reserve proof
/// grows by roughly 300 bytes per maker output (NET-61 item 6), so a lower
/// default would refuse quotes from busy makers that stock takers accept.
pub const DEFAULT_QUOTE_LIMIT: usize = eigenswap_core::params::QUOTE_MAX_RESPONSE;

/// FSM-58, NET-79 "per protocol": the largest acknowledgment or cooperative
/// redeem response the taker reads. The largest legitimate one is a few
/// hundred bytes; the maker's own codec allows 10 MiB.
pub const POST_SETUP_RESPONSE_LIMIT: usize = 64 * 1024;

/// FSM-58, NET-79: the largest transfer proof request the taker reads. The
/// legitimate one is under 200 bytes; the maker's codec allows 1 MiB.
pub const TRANSFER_PROOF_REQUEST_LIMIT: usize = 64 * 1024;

/// NET-47: an address in binary form.
pub const MAX_ADDRESS_BYTES: usize = 512;

/// NET-23: the ping protocol, served to the maker (NET-30).
pub const PING_PROTOCOL_ID: &str = "/ipfs/ping/1.0.0";
