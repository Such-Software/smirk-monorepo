//! Every wire layout in one place: CBOR primitives, setup stream framing,
//! the setup messages, the quote body and the post-setup messages (NET
//! section 9, SET, FSM section 6).
//!
//! The layouts were assembled from the specification and are provisional
//! until vectors are captured from a live maker. A correction belongs here
//! and nowhere else: no other module knows a field name or a byte order of
//! the wire.
//!
//! Decoders are total. They never panic, never allocate from a length they
//! have not checked against the remaining input, and return an explicit
//! [`WireError`].

pub mod cbor;
pub mod frame;
pub mod post_setup;
pub mod quote;
pub mod setup;

pub use cbor::WireError;
