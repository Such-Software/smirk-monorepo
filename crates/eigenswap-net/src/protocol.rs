//! Stream disciplines, over any ordered byte stream.
//!
//! Everything here is generic over the stream, so the same code runs on a
//! Yamux substream, on an in-memory pipe in a test, and against bytes
//! replayed from a capture. Bodies are produced and parsed by
//! `eigenswap-core`; this module only moves them.
//!
//! The request-response protocols share one discipline (NET-24, FSM-58):
//! the requester writes the whole request, closes its write side and reads
//! until the responder closes. There is no length prefix. A response of
//! zero bytes means the request failed.

use std::io;

use eigenswap_core::{
    params::{
        COOPERATIVE_REDEEM_PROTOCOL_ID, ENCRYPTED_SIGNATURE_PROTOCOL_ID, POST_SETUP_MAX_REQUEST,
        QUOTE_PROTOCOL_ID, TRANSFER_PROOF_PROTOCOL_ID,
    },
    wire::{
        post_setup::{
            decode_acknowledgment, decode_cooperative_redeem_response,
            decode_encrypted_signature_request, decode_transfer_proof_request,
            CooperativeRedeemResponse, TransferProofRequest, ACKNOWLEDGMENT,
        },
        quote::{decode_quote, Quote, QuoteDecodeError, QUOTE_REQUEST_BODY},
        WireError,
    },
};
use futures::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use multistream_select::{
    dialer_select_proto, listener_select_proto, Negotiated, NegotiationError, Version,
};

use crate::limits::{
    PING_IDLE_TIMEOUT, PING_PAYLOAD_LEN, POST_SETUP_RESPONSE_LIMIT, TRANSFER_PROOF_REQUEST_LIMIT,
};

/// A failure of one stream. It never says anything about other streams or
/// about the connection, except [`StreamError::ConnectionClosed`].
#[derive(Debug, thiserror::Error)]
pub enum StreamError {
    /// NET-15: opening another stream would exceed the cap of five.
    #[error("refused (NET-15): the connection already has the maximum of {0} open streams")]
    StreamCapReached(usize),
    /// NET-24, NET-58: the peer answered `na`.
    #[error("the peer does not speak {0} (answered na, NET-24)")]
    Unsupported(&'static str),
    /// NET-10: protocol negotiation failed for another reason.
    #[error("protocol negotiation failed (NET-10): {0}")]
    Negotiation(String),
    /// NET-17, NET-56, FSM-59, SET-80: a deadline passed.
    #[error("refused ({clause}): {what} did not finish within {seconds} s")]
    TimedOut {
        /// What was being waited for.
        what: &'static str,
        /// The deadline in seconds.
        seconds: u64,
        /// The clause that sets it.
        clause: &'static str,
    },
    /// NET-24, NET-57: the responder closed without writing anything.
    #[error("the peer closed the stream without a response (NET-24); the request failed and may be retried")]
    EmptyResponse,
    /// NET-79, FSM-58: the peer sent more than the limit.
    #[error("refused (NET-79, FSM-58): the peer sent more than {limit} bytes of {what}")]
    TooLarge {
        /// What was being read.
        what: &'static str,
        /// The limit in bytes.
        limit: usize,
    },
    /// The body did not decode.
    #[error("the {what} did not decode: {source}")]
    Decode {
        /// What was being decoded.
        what: &'static str,
        /// The codec's reason.
        source: WireError,
    },
    /// The quote body did not decode (NET-52, NET-53).
    #[error("the quote did not decode: {0}")]
    Quote(#[from] QuoteDecodeError),
    /// SET-12: the stream ended in the middle of an exchange.
    #[error("the stream ended before the exchange was complete (SET-12)")]
    Ended,
    /// The connection is gone.
    #[error("the connection to the maker is closed: {0}")]
    ConnectionClosed(String),
    /// The stream failed.
    #[error("stream failed: {0}")]
    Io(#[from] io::Error),
}

impl StreamError {
    /// Whether the same request may succeed when repeated (NET-57, SET-81,
    /// FSM-71): transport failures, timeouts, an empty response and decode
    /// failures. A peer that does not speak the protocol and a full stream
    /// budget are not retried blindly.
    #[must_use]
    pub const fn is_retryable(&self) -> bool {
        !matches!(self, Self::Unsupported(_) | Self::StreamCapReached(_))
    }
}

/// Proposes one protocol on a fresh stream and waits for the peer's answer
/// (NET-10, NET-24). The header and the proposal leave in one write; data
/// is only sent after the peer confirmed.
pub async fn negotiate_outbound<S>(
    io: S,
    protocol: &'static str,
) -> Result<Negotiated<S>, StreamError>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    match dialer_select_proto(io, [protocol], Version::V1).await {
        Ok((_, negotiated)) => Ok(negotiated),
        Err(NegotiationError::Failed) => Err(StreamError::Unsupported(protocol)),
        Err(NegotiationError::ProtocolError(error)) => {
            Err(StreamError::Negotiation(error.to_string()))
        }
    }
}

/// Answers the peer's proposal on an inbound stream: accepts one of
/// `served`, answers `na` to anything else and keeps listening until the
/// peer proposes a served protocol or gives up (NET-24).
pub async fn negotiate_inbound<S>(
    io: S,
    served: &[&'static str],
) -> Result<(&'static str, Negotiated<S>), StreamError>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    match listener_select_proto(io, served.iter().copied()).await {
        Ok(accepted) => Ok(accepted),
        Err(NegotiationError::Failed) => Err(StreamError::Negotiation(
            "the peer proposed no protocol this taker serves".into(),
        )),
        Err(NegotiationError::ProtocolError(error)) => {
            Err(StreamError::Negotiation(error.to_string()))
        }
    }
}

/// Reads until the peer closes its write side, refusing more than `limit`
/// bytes (NET-79, FSM-58).
pub async fn read_to_close<S>(
    io: &mut S,
    limit: usize,
    what: &'static str,
) -> Result<Vec<u8>, StreamError>
where
    S: AsyncRead + Unpin,
{
    let mut body = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let read = io.read(&mut chunk).await?;
        if read == 0 {
            return Ok(body);
        }
        if body.len() + read > limit {
            return Err(StreamError::TooLarge { what, limit });
        }
        body.extend_from_slice(&chunk[..read]);
    }
}

/// The requester's side of one exchange: write the request, close the
/// write side, read the response to the end (NET-24).
pub async fn request_response<S>(
    io: &mut S,
    request: &[u8],
    response_limit: usize,
    what: &'static str,
) -> Result<Vec<u8>, StreamError>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    io.write_all(request).await?;
    io.close().await?;
    let response = read_to_close(io, response_limit, what).await?;
    if response.is_empty() {
        return Err(StreamError::EmptyResponse);
    }
    Ok(response)
}

/// The responder's side: write the response and close (NET-24).
pub async fn respond<S>(io: &mut S, response: &[u8]) -> Result<(), StreamError>
where
    S: AsyncWrite + Unpin,
{
    io.write_all(response).await?;
    io.close().await?;
    Ok(())
}

/// Requests a quote on a stream negotiated for the quote protocol and
/// decodes it (NET-50 to NET-53). The request is the four bytes `null`
/// (NET-51). `limit` is at most the 10 MiB of NET-79.
///
/// Decoding checks shape only. NET-60 is applied by
/// `eigenswap_core::setup::AcceptedQuote::check` before the quote is used.
pub async fn fetch_quote<S>(io: &mut S, limit: usize) -> Result<Quote, StreamError>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let body = request_response(io, QUOTE_REQUEST_BODY, limit, "quote response").await?;
    Ok(decode_quote(&body, limit)?)
}

/// Sends the encrypted signature request and reads the acknowledgment
/// (FSM-68). `request` is the body the state machine produced; it is
/// decoded once before it leaves, so that only a well-formed request with a
/// valid adaptor signature encoding is ever sent (FSM-72 is the state
/// machine's check and has already passed).
///
/// The acknowledgment means "taken", not "valid" (FSM-70).
pub async fn send_encrypted_signature<S>(io: &mut S, request: &[u8]) -> Result<(), StreamError>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    decode_encrypted_signature_request(request).map_err(|source| StreamError::Decode {
        what: "encrypted signature request to be sent",
        source,
    })?;
    let response =
        request_response(io, request, POST_SETUP_RESPONSE_LIMIT, "acknowledgment").await?;
    decode_acknowledgment(&response).map_err(|source| StreamError::Decode {
        what: "acknowledgment",
        source,
    })
}

/// Sends the cooperative redeem request and decodes the answer (FSM-74).
///
/// The answer is untrusted: FSM-77 (the revealed share must open the
/// maker's public share, the swap identifier must match) is checked by the
/// state machine when it takes the response.
pub async fn request_cooperative_redeem<S>(
    io: &mut S,
    request: &[u8],
) -> Result<CooperativeRedeemResponse, StreamError>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    if request.len() > POST_SETUP_MAX_REQUEST {
        return Err(StreamError::TooLarge {
            what: "cooperative redeem request to be sent",
            limit: POST_SETUP_MAX_REQUEST,
        });
    }
    let response = request_response(
        io,
        request,
        POST_SETUP_RESPONSE_LIMIT,
        "cooperative redeem response",
    )
    .await?;
    decode_cooperative_redeem_response(&response).map_err(|source| StreamError::Decode {
        what: "cooperative redeem response",
        source,
    })
}

/// Reads the maker's transfer proof request from an inbound stream (FSM-61).
/// Nothing is acknowledged here.
pub async fn read_transfer_proof<S>(io: &mut S) -> Result<TransferProofRequest, StreamError>
where
    S: AsyncRead + Unpin,
{
    let body = read_to_close(io, TRANSFER_PROOF_REQUEST_LIMIT, "transfer proof request").await?;
    decode_transfer_proof_request(&body).map_err(|source| StreamError::Decode {
        what: "transfer proof request",
        source,
    })
}

/// Writes the empty acknowledgment, the single byte `0x80` (FSM-58, FSM-61).
pub async fn acknowledge<S>(io: &mut S) -> Result<(), StreamError>
where
    S: AsyncWrite + Unpin,
{
    respond(io, ACKNOWLEDGMENT).await
}

/// Answers pings until the peer closes the stream: 32 bytes in, the same 32
/// bytes out (NET-30).
///
/// Each ping, and each answer, must complete within [`PING_IDLE_TIMEOUT`];
/// a stream that stays silent longer ends, so that it cannot hold a slot of
/// the stream budget for ever.
pub async fn serve_ping<S>(io: &mut S) -> Result<(), StreamError>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let mut payload = [0u8; PING_PAYLOAD_LEN];
    let idle = || StreamError::TimedOut {
        what: "the next ping",
        seconds: PING_IDLE_TIMEOUT.as_secs(),
        clause: "NET-30",
    };
    loop {
        match tokio::time::timeout(PING_IDLE_TIMEOUT, io.read_exact(&mut payload)).await {
            Err(_elapsed) => return Err(idle()),
            Ok(Ok(())) => {}
            Ok(Err(error)) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(()),
            Ok(Err(error)) => return Err(error.into()),
        }
        tokio::time::timeout(PING_IDLE_TIMEOUT, async {
            io.write_all(&payload).await?;
            io.flush().await
        })
        .await
        .map_err(|_elapsed| idle())??;
    }
}

/// The protocol IDs a taker opens, for reference by callers and tests
/// (NET-23).
pub const OUTBOUND_PROTOCOLS: [&str; 4] = [
    QUOTE_PROTOCOL_ID,
    eigenswap_core::params::SETUP_PROTOCOL_ID,
    ENCRYPTED_SIGNATURE_PROTOCOL_ID,
    COOPERATIVE_REDEEM_PROTOCOL_ID,
];

/// The protocol IDs this taker serves on inbound streams (NET-80, less
/// Identify and wormhole, which are optional and answered with `na`:
/// NET-26, NET-67).
///
/// SPEC-GAP(NET-26): the reference taker answers Identify. NET-26 calls it
/// optional and found no maker code path that depends on it, but item 13 of
/// NET section 16 (a swap with Identify disabled) is not yet confirmed by a
/// run. See QUESTIONS.md, round three, T2.
pub const SERVED_PROTOCOLS: [&str; 2] =
    [crate::limits::PING_PROTOCOL_ID, TRANSFER_PROOF_PROTOCOL_ID];

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn post_setup_bodies_are_capped_at_the_taker_limit() {
        // FSM-58, NET-79: far below the maker's codec limits.
        let at_limit = vec![0u8; TRANSFER_PROOF_REQUEST_LIMIT];
        let over_limit = vec![0u8; TRANSFER_PROOF_REQUEST_LIMIT + 1];
        assert_eq!(
            read_to_close(&mut at_limit.as_slice(), TRANSFER_PROOF_REQUEST_LIMIT, "t")
                .await
                .expect("at the limit")
                .len(),
            TRANSFER_PROOF_REQUEST_LIMIT
        );
        assert!(matches!(
            read_transfer_proof(&mut over_limit.as_slice()).await,
            Err(StreamError::TooLarge {
                limit: TRANSFER_PROOF_REQUEST_LIMIT,
                ..
            })
        ));
        // Both taker limits stay below what the maker may send, so they are
        // the binding ones.
        const {
            assert!(TRANSFER_PROOF_REQUEST_LIMIT < POST_SETUP_MAX_REQUEST);
            assert!(POST_SETUP_RESPONSE_LIMIT < eigenswap_core::params::POST_SETUP_MAX_RESPONSE);
        }
    }
}
