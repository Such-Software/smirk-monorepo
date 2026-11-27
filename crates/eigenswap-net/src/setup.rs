//! The swap setup stream, end to end (SET-16): spot price, Message0 to
//! Message4, the decision and the maker's persistence confirmation.
//!
//! This module sequences frames and enforces the timers of SET-80. Every
//! message is built, decoded and checked by `eigenswap-core`; the proof
//! types of that crate (`VerifiedMessage1`, `LockPlan`, `VerifiedMessage3`,
//! `CommittedSetup`) are what forces the order. The wallet's part (funding
//! the lock, proving ownership of its inputs, the final decision) is
//! supplied by the caller through [`SetupHooks`]; there is no wallet code
//! here.

use std::{future::Future, time::Duration};

use eigenswap_core::{
    bitcoin::{
        lock::OwnershipProof,
        tx::{Transaction, TxOut},
    },
    params::{
        SETUP_CONFIRMATION_TIMEOUT_SECS, SETUP_DECISION_TIMEOUT_SECS,
        SETUP_NEGOTIATION_TIMEOUT_SECS,
    },
    setup::{
        build_message0, build_message4, check_decision_window, check_message1, check_message3,
        check_negotiation_time, check_spot_price_response, CommittedSetup, FinalTerms, LockPlan,
        SetupRefusal, SetupTerms, TakerSecrets, VerifiedMessage1, VerifiedMessage3,
    },
    wire::{
        frame::{encode_frame, FrameReader},
        setup::{
            decode_message1, decode_message3, decode_persistence_confirmation,
            decode_spot_price_response, encode_decision, encode_message0, encode_message4,
            encode_setup_error_envelope, encode_spot_price_request, Decision, Envelope,
        },
        WireError,
    },
};
use futures::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use rand_core::{CryptoRng, RngCore};
use tokio::time::Instant;

use crate::{limits::DECISION_MARGIN_SECS, protocol::StreamError};

/// How long the write of `Commit` may take. The frame is a few bytes; a
/// stream that cannot take them in this time is stalled, and waiting on it
/// would hold the taker in a state where it does not know whether the
/// maker stored the swap (SET-69).
pub const COMMIT_WRITE_TIMEOUT: Duration = Duration::from_secs(10);

/// Seconds since the Unix epoch, for the times `eigenswap-core` records
/// (quote age, publish deadline). Deadlines on the stream itself run on
/// tokio's clock.
pub trait Clock: Send + Sync {
    /// The current time in seconds.
    fn now_secs(&self) -> u64;
}

/// The system clock.
#[derive(Clone, Copy, Debug, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_secs(&self) -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_secs())
    }
}

/// The wallet's unsigned lock transaction and the outputs it spends (SET-40).
#[derive(Clone, Debug)]
pub struct LockFunding {
    /// The unsigned transaction paying the swap amount to the shared script.
    pub unsigned_lock: Transaction,
    /// The output each input spends, in input order.
    pub prevouts: Vec<TxOut>,
}

/// The wallet could not or would not do its part. The text is shown to the
/// user; it never reaches the maker.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct HookRefusal(pub String);

/// The caller's part of the handshake. Each method runs inside a timer of
/// SET-80, so it must not wait for the user except in [`Self::decide`].
pub trait SetupHooks: Send {
    /// Builds the unsigned lock transaction paying `terms.btc()` to
    /// `verified.shared_script()` (SET-40 to SET-44). Called only after
    /// every check of SET-29 passed; nothing about the wallet's inputs is
    /// looked at before (SET-51). Runs inside the 120 s negotiation timer.
    fn fund_lock(
        &mut self,
        terms: &SetupTerms,
        verified: &VerifiedMessage1,
    ) -> impl Future<Output = Result<LockFunding, HookRefusal>> + Send;

    /// Signs `plan.ownership_challenge()` with the key of each lock input,
    /// in input order (SET-45, SET-46). Runs inside the negotiation timer.
    fn prove_ownership(
        &mut self,
        plan: &LockPlan,
    ) -> impl Future<Output = Result<Vec<OwnershipProof>, HookRefusal>> + Send;

    /// Everything that can still fail locally, then the user's approval of
    /// the final terms (SET-64): sign the lock transaction, record the
    /// Monero restore height, store what must be stored. Return
    /// [`Decision::Commit`] only when the taker is ready to lock.
    ///
    /// `final_terms` is what the user approves and what a caller can bound
    /// (RVW-15): the amounts, the deposit, the fee of each path, the refund
    /// variant and the cooperative redeem risk flag (FSM-78). A caller MUST
    /// warn or refuse when that flag is set (section 07 item 15).
    ///
    /// Has the decision window of SET-66 less the margin; when it runs out
    /// the future is dropped and `Abort` is sent.
    fn decide(
        &mut self,
        plan: &LockPlan,
        verified: &VerifiedMessage1,
        signatures: &VerifiedMessage3,
        final_terms: &FinalTerms,
    ) -> impl Future<Output = Decision> + Send;
}

/// Why `Abort` was sent (SET-64, SET-66).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AbortReason {
    /// The caller's decision was `Abort`.
    Declined,
    /// The decision window closed before the caller decided.
    DecisionWindowClosed,
    /// The caller decided to commit, but the accepted quote had reached
    /// 180 s by then (NET-60 item 6, section 07 item 14).
    QuoteExpired,
}

/// How a setup attempt ended without a committed swap.
#[derive(Debug, thiserror::Error)]
pub enum SetupFailure {
    /// A check of `eigenswap-core` refused, or the maker sent an error.
    /// Nothing was committed.
    #[error(transparent)]
    Refused(#[from] SetupRefusal),
    /// The wallet could not do its part. Nothing was committed.
    #[error("the wallet could not complete the setup: {0}")]
    Wallet(#[from] HookRefusal),
    /// The stream failed or a frame did not decode before `Commit` was sent
    /// (SET-12). Nothing was committed.
    #[error("the setup stream failed before commit: {0}")]
    Stream(#[from] StreamError),
    /// `Abort` was sent; the maker released its inputs (SET-65).
    #[error("the setup was aborted before commit ({0:?}, SET-66)")]
    Aborted(AbortReason),
    /// SET-69: `Commit` was sent and no valid confirmation was read. The
    /// swap is not started and the lock transaction MUST NOT be published,
    /// although the maker may have stored the swap. The swap identifier and
    /// its keys MUST NOT be used again (SET-71, SET-79).
    #[error("refused (SET-69): commit was sent but the maker's confirmation was not read ({0}); the lock transaction must not be published and this swap identifier must not be reused")]
    CommitUnconfirmed(String),
}

impl SetupFailure {
    /// Whether `Commit` left this device. If so the swap identifier, `b`
    /// and `s_b` are spent (SET-71, SET-79).
    #[must_use]
    pub const fn commit_was_sent(&self) -> bool {
        matches!(self, Self::CommitUnconfirmed(_))
    }

    /// Whether a new attempt, with a new identifier where required, may
    /// succeed without changing anything (SET-81).
    #[must_use]
    pub fn is_transient(&self) -> bool {
        match self {
            Self::Refused(refusal) => refusal.is_transient(),
            Self::Stream(error) => error.is_retryable(),
            Self::CommitUnconfirmed(_) => true,
            Self::Wallet(_) | Self::Aborted(_) => false,
        }
    }
}

const fn timed_out(what: &'static str, seconds: u64, clause: &'static str) -> StreamError {
    StreamError::TimedOut {
        what,
        seconds,
        clause,
    }
}

/// Length-prefixed frames on one stream (SET-4 to SET-6).
struct Frames<S> {
    io: S,
    reader: FrameReader,
}

impl<S: AsyncRead + AsyncWrite + Unpin> Frames<S> {
    async fn send(&mut self, payload: &[u8]) -> Result<(), StreamError> {
        let frame = encode_frame(payload).map_err(|source| StreamError::Decode {
            what: "setup frame to be sent",
            source,
        })?;
        self.io.write_all(&frame).await?;
        self.io.flush().await?;
        Ok(())
    }

    /// The next frame payload. An announced length above the limit fails
    /// the stream before the payload is read (SET-5).
    async fn receive(&mut self) -> Result<Vec<u8>, StreamError> {
        let frame_error = |source: WireError| StreamError::Decode {
            what: "setup frame",
            source,
        };
        let mut chunk = [0u8; 16 * 1024];
        loop {
            if let Some(payload) = self.reader.next_frame().map_err(frame_error)? {
                return Ok(payload);
            }
            let read = self.io.read(&mut chunk).await?;
            if read == 0 {
                return Err(StreamError::Ended);
            }
            self.reader.push(&chunk[..read]).map_err(frame_error)?;
        }
    }
}

fn decoded<T>(
    what: &'static str,
    result: Result<Envelope<T>, WireError>,
) -> Result<T, SetupFailure> {
    match result {
        Ok(Envelope::Ok(message)) => Ok(message),
        // SET-7, SET-23: an error in place of the message ends the attempt.
        Ok(Envelope::Err(error)) => Err(SetupRefusal::MakerError(error).into()),
        Err(source) => Err(StreamError::Decode { what, source }.into()),
    }
}

/// Steps 1 to 7 of SET-16. On a local refusal the courtesy error of SET-85
/// is sent where the specification names one.
async fn negotiate<S, H, R>(
    frames: &mut Frames<S>,
    terms: &SetupTerms,
    secrets: &TakerSecrets<'_>,
    hooks: &mut H,
    rng: &mut R,
) -> Result<(LockPlan, VerifiedMessage1, VerifiedMessage3), SetupFailure>
where
    S: AsyncRead + AsyncWrite + Unpin + Send,
    H: SetupHooks,
    R: RngCore + CryptoRng + Send,
{
    frames
        .send(&encode_spot_price_request(&terms.spot_price_request()))
        .await?;
    let response = decode_spot_price_response(&frames.receive().await?).map_err(|source| {
        StreamError::Decode {
            what: "spot price response",
            source,
        }
    })?;
    let offered = check_spot_price_response(terms, response)?;

    let message0 = build_message0(terms, secrets, rng);
    frames.send(&encode_message0(&message0)).await?;
    let message1 = decoded("Message1", decode_message1(&frames.receive().await?))?;
    let verified = check_message1(terms, offered, secrets, &message1)?;

    // Only now is the wallet asked for inputs (SET-51).
    let funding = hooks.fund_lock(terms, &verified).await?;
    let plan = LockPlan::new(
        terms,
        &verified,
        secrets,
        funding.unsigned_lock,
        funding.prevouts,
    )?;
    let proofs = hooks.prove_ownership(&plan).await?;
    frames.send(&plan.message2(&proofs)?).await?;

    let message3 = decoded("Message3", decode_message3(&frames.receive().await?))?;
    let signatures = check_message3(&plan, secrets, verified.deposit(), &message3)?;
    // The punish signature leaves only with a verified refund path (XMR-50).
    let message4 = build_message4(&plan, &signatures, secrets, verified.deposit())?;
    frames.send(&encode_message4(&message4)).await?;
    Ok((plan, verified, signatures))
}

/// Runs the setup handshake on a stream negotiated for the setup protocol
/// and returns the committed setup (SET-16, SET-72 rules 1 and 2).
///
/// Timers (SET-80): 120 s for the negotiation from the moment this function
/// is called, which must be right after the stream was opened; the decision
/// window of 180 s less a margin of 30 s; 60 s for the confirmation.
///
/// SPEC-GAP(SET-80): "stream opened" is read as the moment protocol
/// negotiation finished on this side, which is when the maker's handler
/// starts. SPEC-GAP(SET-85): the specification does not bound how long a
/// taker may spend on the courtesy error, on `Abort` or on the final close;
/// each gets two seconds here and is abandoned after that. See
/// QUESTIONS.md, round three, T4 and T5.
///
/// The accepted quote must be younger than 180 s when this function is
/// called, before any frame is written, and again at the moment of `Commit`
/// (NET-60 item 6, section 07 item 14). A quote that aged out during the
/// handshake ends the attempt with `Abort`.
///
/// The result does not yet allow a broadcast: the swap record, the publish
/// deadline and the broadcast marker belong to the state machine (SET-72
/// rules 3 to 5).
pub async fn run_setup<S, H, R>(
    io: S,
    clock: &dyn Clock,
    terms: &SetupTerms,
    secrets: &TakerSecrets<'_>,
    hooks: &mut H,
    rng: &mut R,
) -> Result<CommittedSetup, SetupFailure>
where
    S: AsyncRead + AsyncWrite + Unpin + Send,
    H: SetupHooks,
    R: RngCore + CryptoRng + Send,
{
    let mut frames = Frames {
        io,
        reader: FrameReader::new(),
    };
    let opened_at_secs = clock.now_secs();
    // NET-60 item 6: a stale quote starts nothing. The cheapest guard runs first.
    terms.check_quote_fresh(opened_at_secs)?;
    let negotiation_deadline = Instant::now() + Duration::from_secs(SETUP_NEGOTIATION_TIMEOUT_SECS);

    let negotiated = tokio::time::timeout_at(
        negotiation_deadline,
        negotiate(&mut frames, terms, secrets, hooks, rng),
    )
    .await
    .unwrap_or_else(|_elapsed| {
        Err(timed_out(
            "the setup negotiation",
            SETUP_NEGOTIATION_TIMEOUT_SECS,
            "SET-80",
        )
        .into())
    });
    let (plan, verified, signatures) = match negotiated {
        Ok(negotiated) => negotiated,
        Err(failure) => {
            // SET-85: tell the maker why, where the specification names an
            // error for it. Best effort; the stream is dropped either way.
            if let SetupFailure::Refused(refusal) = &failure {
                if let Some(error) = refusal.courtesy_error() {
                    let _ = tokio::time::timeout(
                        Duration::from_secs(2),
                        frames.send(&encode_setup_error_envelope(&error)),
                    )
                    .await;
                }
            }
            return Err(failure);
        }
    };
    let message4_sent = Instant::now();
    let message4_sent_at_secs = clock.now_secs();
    // The same rule on the recorded clock, in case the two clocks disagree.
    let on_time = check_negotiation_time(opened_at_secs, message4_sent_at_secs);

    // SET-64, SET-66: the caller decides within the window, with margin.
    let window = Duration::from_secs(SETUP_DECISION_TIMEOUT_SECS - DECISION_MARGIN_SECS);
    let final_terms = FinalTerms::new(terms, &plan, &verified, &signatures);
    let decision = match on_time {
        Err(_) => Err(AbortReason::DecisionWindowClosed),
        Ok(()) => match tokio::time::timeout_at(
            message4_sent + window,
            hooks.decide(&plan, &verified, &signatures, &final_terms),
        )
        .await
        {
            Err(_elapsed) => Err(AbortReason::DecisionWindowClosed),
            Ok(Decision::Abort) => Err(AbortReason::Declined),
            Ok(Decision::Commit) => {
                let now_secs = clock.now_secs();
                check_decision_window(message4_sent_at_secs, now_secs, DECISION_MARGIN_SECS)
                    .map_err(|_| AbortReason::DecisionWindowClosed)
                    // NET-60 item 6, section 07 item 14: at the moment of `Commit`.
                    .and_then(|()| {
                        terms
                            .check_quote_fresh(now_secs)
                            .map_err(|_| AbortReason::QuoteExpired)
                    })
            }
        },
    };
    if let Err(reason) = decision {
        // SET-66: so that the maker frees its inputs at once. Best effort.
        let _ = tokio::time::timeout(Duration::from_secs(2), async {
            frames.send(&encode_decision(Decision::Abort)).await?;
            frames.io.close().await?;
            Ok::<(), StreamError>(())
        })
        .await;
        return Err(SetupFailure::Aborted(reason));
    }

    // From here on a failure is SET-69: the maker may have stored the swap.
    let commit_sent_at_secs = clock.now_secs();
    // A stalled stream must not hold the taker here without a bound.
    let commit_written = tokio::time::timeout(
        COMMIT_WRITE_TIMEOUT,
        frames.send(&encode_decision(Decision::Commit)),
    )
    .await
    .unwrap_or_else(|_elapsed| {
        Err(timed_out(
            "writing Commit to the setup stream",
            COMMIT_WRITE_TIMEOUT.as_secs(),
            "SET-69",
        ))
    });
    if let Err(error) = commit_written {
        // Part of the frame may have left; treat it as sent.
        return Err(SetupFailure::CommitUnconfirmed(error.to_string()));
    }
    let confirmation = tokio::time::timeout(
        Duration::from_secs(SETUP_CONFIRMATION_TIMEOUT_SECS),
        frames.receive(),
    )
    .await
    .unwrap_or_else(|_elapsed| {
        Err(timed_out(
            "the maker's persistence confirmation",
            SETUP_CONFIRMATION_TIMEOUT_SECS,
            "SET-69",
        ))
    })
    .map_err(|error| SetupFailure::CommitUnconfirmed(error.to_string()))?;
    let confirmation = decode_persistence_confirmation(&confirmation)
        .map_err(|error| SetupFailure::CommitUnconfirmed(error.to_string()))?;
    let committed = CommittedSetup::confirm(
        plan,
        verified,
        signatures,
        commit_sent_at_secs,
        confirmation,
        clock.now_secs(),
    )
    .map_err(|refusal| SetupFailure::CommitUnconfirmed(refusal.to_string()))?;

    // SET-70: a failure to close cleanly does not undo the commitment.
    let _ = tokio::time::timeout(Duration::from_secs(2), frames.io.close()).await;
    Ok(committed)
}
