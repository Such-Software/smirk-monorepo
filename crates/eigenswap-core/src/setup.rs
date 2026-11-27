//! Taker-side verification of the setup handshake (SET, with the checks SET
//! delegates to NET, BTC and XMR).
//!
//! Every function is pure. Each takes the taker's own values and one thing
//! the maker sent, and returns either a value that proves the checks passed
//! or a [`SetupRefusal`] naming the clause that failed. The proof-carrying
//! values make the order of SET-16 a matter of types: Message2 cannot be
//! built without a [`VerifiedMessage1`] (SET-51), Message4 cannot be built
//! without a [`VerifiedMessage3`], and the state machine cannot be entered
//! without a [`CommittedSetup`] (SET-72).

use rand_core::{CryptoRng, RngCore};

use crate::{
    bitcoin::{
        fees::{self, FeeRefusal, FeeSchedule, LocalFeeLimits},
        graph::{GraphError, GraphParams, TransactionGraph, TxKind},
        lock::{CheckedLock, LockRefusal, OwnershipProof},
        script::{ScriptError, ScriptPubkey, SharedScript},
        tx::{Transaction, TxOut},
    },
    crypto::{
        adaptor::EncryptedSignature,
        dleq::{self, DleqRefusal},
        ecdsa::Signature,
    },
    keys::{
        BitcoinSecretKey, CrossCurveSecret, JointMoneroKeys, KeyError, MoneroPublicShare,
        MoneroViewKey, SecpPublicKey, SwapId,
    },
    params::{
        NetworkProfile, DEPOSIT_RATIO_DIVISOR, PICONERO_PER_XMR, QUOTE_LIFETIME_SECS,
        SETUP_CONFIRMATION_TIMEOUT_SECS, SETUP_DECISION_TIMEOUT_SECS,
        SETUP_NEGOTIATION_TIMEOUT_SECS,
    },
    wire::{
        cbor::WireNumber,
        quote::{Decimal, Quote},
        setup::{
            self as wire, Envelope, Message0, Message1, Message3, Message4, NetworkPair,
            SetupError, SpotPriceError, SpotPriceRequest, SpotPriceResponse,
        },
    },
};

/// Which of the three addresses a refusal is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AddressRole {
    /// The taker's refund address.
    Refund,
    /// The maker's redeem address.
    Redeem,
    /// The maker's punish address.
    Punish,
}

/// A refusal of the setup. Every variant names the clause it enforces. A
/// refusal before the lock transaction is broadcast costs no funds (SET-86).
#[derive(Clone, Debug, PartialEq, thiserror::Error)]
pub enum SetupRefusal {
    /// XMR-16, SET-79: a swap identifier is never used twice.
    #[error("refused (XMR-16, SET-79): this swap identifier has been used before")]
    SwapIdReused,
    /// RVW-17: the durable registry of swap identifiers could not answer.
    /// Without its answer the identifier counts as used.
    #[error("refused (RVW-17): the swap identifier registry could not record the identifier, so it is treated as used: {0}")]
    SwapIdRegistryUnavailable(String),
    /// RVW-15: the terms carry a price limit that accepts everything or nothing.
    #[error("refused (RVW-15): the price limit of the attempt is zero; state the worst price or the least Monero amount that is acceptable")]
    PriceLimitUnusable,
    /// RVW-15: the quote implies no Monero at all for the amount.
    #[error("refused (RVW-15): the quoted price yields zero piconero for {btc} sat")]
    ExpectedXmrZero {
        /// The lock amount in sat.
        btc: u64,
    },
    /// RVW-15: the quote is worse than the worst price the user accepts.
    #[error("refused (RVW-15): the quote of {quoted_price} sat per XMR yields {expected} piconero, below the {least_accepted} piconero the terms accept")]
    QuoteBeyondLimit {
        /// The quoted price of one XMR in sat.
        quoted_price: u64,
        /// The XMR the quote implies for the amount.
        expected: u64,
        /// The least XMR the user's limit accepts for the amount.
        least_accepted: u64,
    },
    /// RVW-15: the maker's setup offer is worse than the user accepts,
    /// whatever its own quote and the tolerance of SET-22 allow.
    #[error("refused (RVW-15): the maker offered {offered} piconero, below the {least_accepted} piconero the terms accept")]
    OfferBeyondLimit {
        /// The XMR the maker offered in setup.
        offered: u64,
        /// The least XMR the user's limit accepts for the amount.
        least_accepted: u64,
    },
    /// NET-55, NET-60 item 3: zero price, zero maximum or minimum above maximum.
    #[error("refused (NET-60 item 3): the maker has no offer")]
    NoOffer,
    /// NET-60 item 4: the quoted deposit ratio exceeds 0.2.
    #[error("refused (NET-60 item 4): quoted deposit ratio is above 0.2")]
    QuoteDepositRatioTooHigh,
    /// NET-57, NET-60 item 6: the quote is older than 180 s.
    #[error("refused (NET-60 item 6): the quote is older than 180 s")]
    QuoteExpired,
    /// NET-60: the amount is outside the quoted range.
    #[error("refused (NET-60): amount is outside the quoted minimum and maximum")]
    AmountOutsideQuote,
    /// BTC-92, SET-26: an address is not usable on this network.
    #[error("refused ({role:?} address): {source}")]
    Address {
        /// Which address.
        role: AddressRole,
        /// Why.
        source: ScriptError,
    },
    /// SET-19, SET-23: the maker declined the spot price request.
    #[error("refused (SET-19, SET-23): the maker declined the request: {0:?}")]
    SpotPriceDeclined(SpotPriceError),
    /// SET-7, SET-23: the maker sent a setup error in place of a message.
    #[error("refused (SET-7): the maker ended the setup with {0:?}")]
    MakerError(SetupError),
    /// SET-22 rule 1: the quoted price is zero.
    #[error("refused (SET-22 rule 1): quoted price is zero")]
    ZeroPrice,
    /// SET-22 rule 2: the expected amount does not fit 64 bits.
    #[error("refused (SET-22 rule 2): expected XMR amount exceeds the 64-bit range")]
    ExpectedXmrOverflow,
    /// SET-22 rule 3: the offer is below the accepted quote by more than the tolerance.
    #[error("refused (SET-22 rule 3): offered {offered} piconero is below the tolerance on the expected {expected}")]
    OfferBelowQuote {
        /// The XMR the maker offered in setup.
        offered: u64,
        /// The XMR implied by the accepted quote.
        expected: u64,
    },
    /// SET-30: the maker sent the taker's own Bitcoin key.
    #[error("refused (SET-30): maker Bitcoin key equals the taker's")]
    MakerKeyEqualsTakerKey,
    /// SET-30: the maker echoed the taker's key share.
    #[error("refused (SET-30): maker key share equals the taker's")]
    MakerShareEqualsTakerShare,
    /// SET-31: the announced deposit is not the one the quote implies.
    #[error("refused (SET-31): deposit {announced} sat differs from the {expected} sat implied by the quote")]
    DepositDiffersFromQuote {
        /// `amnesty_amount` of Message1.
        announced: u64,
        /// `floor(btc * ratio)`.
        expected: u64,
    },
    /// SET-31: the quoted ratio is nonzero but yields a zero deposit.
    #[error("refused (SET-31): quoted deposit ratio is nonzero but the deposit rounds to zero")]
    DepositRoundsToZero,
    /// SET-32, SET-34, SET-29 check 6, SET-37, SET-38.
    #[error(transparent)]
    Fee(#[from] FeeRefusal),
    /// SET-29 check 9, XMR-24, XMR-39: the maker's Monero key share is invalid.
    #[error(transparent)]
    MakerShare(#[from] KeyError),
    /// SET-29 check 9, XMR-38, XMR-44: the maker's proof does not verify.
    #[error(transparent)]
    Proof(#[from] DleqRefusal),
    /// SET-44, SET-46, BTC-17: the lock transaction or a proof is malformed.
    #[error(transparent)]
    Lock(#[from] LockRefusal),
    /// BTC-21: the transaction graph cannot be built from the agreed values.
    #[error(transparent)]
    Graph(#[from] GraphError),
    /// SET-53 rule 1, BTC-36: the maker's cancel signature does not verify.
    #[error("refused (SET-53 rule 1, BTC-36): maker cancel signature does not verify")]
    CancelSignatureInvalid,
    /// SET-53 rule 2, XMR-50: the full refund adaptor signature does not verify.
    #[error("refused (SET-53 rule 2, XMR-50): full refund adaptor signature does not verify")]
    FullRefundEncsigInvalid,
    /// SET-54: with a zero deposit the full refund adaptor signature is required.
    #[error("refused (SET-54): deposit is zero and the full refund adaptor signature is missing")]
    FullRefundEncsigMissing,
    /// SET-53 rules 3 and 4: neither a full nor a complete partial refund set was sent.
    #[error(
        "refused (SET-53 rule 3): partial refund adaptor signature or reclaim signature is missing"
    )]
    PartialRefundSetIncomplete,
    /// SET-53 rule 3, XMR-50: the partial refund adaptor signature does not verify.
    #[error("refused (SET-53 rule 3, XMR-50): partial refund adaptor signature does not verify")]
    PartialRefundEncsigInvalid,
    /// SET-53 rule 3, BTC-36: the maker's reclaim signature does not verify.
    #[error("refused (SET-53 rule 3, BTC-36): maker reclaim signature does not verify")]
    ReclaimSignatureInvalid,
    /// SET-69: the confirmation did not arrive in time.
    #[error("refused (SET-69): no persistence confirmation within 60 s of the commit")]
    ConfirmationTimedOut,
    /// SET-80: the negotiation timer of 120 s expired.
    #[error("refused (SET-80): negotiation took longer than 120 s")]
    NegotiationTimedOut,
    /// SET-66: the decision could not be sent within the maker's 180 s.
    #[error("refused (SET-66): the decision window closed; send Abort")]
    DecisionWindowClosed,
}

impl SetupRefusal {
    /// The `Err` the taker may send to the maker for this refusal, as a
    /// courtesy (SET-29, SET-85).
    ///
    /// Returns `None` for purely local failures, which must not be sent, and
    /// for the fee rate and path budget refusals, whose messages would
    /// disclose the taker's own limits: those drop the stream silently.
    #[must_use]
    pub fn courtesy_error(&self) -> Option<SetupError> {
        match self {
            Self::Fee(FeeRefusal::DepositRatioTooHigh { deposit, btc }) => {
                // Informational only; the maker logs it.
                #[allow(clippy::cast_precision_loss)]
                let ratio = *deposit as f64 / *btc as f64;
                Some(SetupError::AntiSpamDepositRatioTooHigh {
                    ratio: WireNumber::Float(ratio),
                    max: WireNumber::Float(0.2),
                })
            }
            Self::Fee(FeeRefusal::DepositTooSmall { deposit, minimum }) => {
                Some(SetupError::AntiSpamDepositTooSmall {
                    deposit: *deposit,
                    minimum: *minimum,
                })
            }
            Self::Proof(_) | Self::MakerShare(_) => Some(SetupError::InvalidDleqProof),
            _ => None,
        }
    }

    /// Whether a new attempt may succeed without changing anything
    /// (SET-23, SET-81). Explicit rejections are final.
    #[must_use]
    pub fn is_transient(&self) -> bool {
        match self {
            Self::MakerError(error) => error.is_retryable(),
            Self::SpotPriceDeclined(error) => error.may_clear_later(),
            Self::ConfirmationTimedOut | Self::NegotiationTimedOut => true,
            _ => false,
        }
    }
}

// ---------------------------------------------------------------------------
// Quote (NET-60)
// ---------------------------------------------------------------------------

/// A quote that passed the checks of NET-60 that can be made offline, with
/// the time it was received.
///
/// Items 1 and 5 of NET-60 are the caller's: the quote must have arrived on
/// a connection authenticated as the maker, and its price should be compared
/// with an independent market reference.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AcceptedQuote {
    price: u64,
    min_quantity: u64,
    max_quantity: u64,
    deposit_ratio: Decimal,
    received_at_secs: u64,
}

impl AcceptedQuote {
    /// Applies NET-60 items 3 and 4 to a decoded quote.
    pub fn check(quote: &Quote, received_at_secs: u64) -> Result<Self, SetupRefusal> {
        if quote.price == 0 || quote.max_quantity == 0 || quote.min_quantity > quote.max_quantity {
            return Err(SetupRefusal::NoOffer);
        }
        let deposit_ratio = quote.refund_policy.anti_spam_deposit_ratio;
        if !deposit_ratio.at_most_one_over(DEPOSIT_RATIO_DIVISOR) {
            return Err(SetupRefusal::QuoteDepositRatioTooHigh);
        }
        Ok(Self {
            price: quote.price,
            min_quantity: quote.min_quantity,
            max_quantity: quote.max_quantity,
            deposit_ratio,
            received_at_secs,
        })
    }

    /// NET-60 item 6: the quote must be younger than 180 s when the user
    /// commits to it. A clock that ran backwards counts as expired.
    pub fn check_fresh(&self, now_secs: u64) -> Result<(), SetupRefusal> {
        match now_secs.checked_sub(self.received_at_secs) {
            Some(age) if age < QUOTE_LIFETIME_SECS => Ok(()),
            _ => Err(SetupRefusal::QuoteExpired),
        }
    }

    /// The amount must lie within the quoted range (NET-60).
    pub fn check_amount(&self, btc: u64) -> Result<(), SetupRefusal> {
        if btc < self.min_quantity || btc > self.max_quantity {
            return Err(SetupRefusal::AmountOutsideQuote);
        }
        Ok(())
    }

    /// The quoted price of one XMR in sat (NET-52).
    #[must_use]
    pub const fn price(&self) -> u64 {
        self.price
    }

    /// When the quote was received, in seconds (NET-57).
    #[must_use]
    pub const fn received_at_secs(&self) -> u64 {
        self.received_at_secs
    }

    /// The quoted anti-spam deposit ratio (NET-53).
    #[must_use]
    pub const fn deposit_ratio(&self) -> Decimal {
        self.deposit_ratio
    }

    /// The deposit the quote implies for `btc`: zero for a zero ratio,
    /// otherwise `floor(btc * ratio)` in exact decimal arithmetic (SET-31).
    pub fn expected_deposit(&self, btc: u64) -> Result<u64, SetupRefusal> {
        if self.deposit_ratio.is_zero() {
            return Ok(0);
        }
        match self.deposit_ratio.floor_mul(btc) {
            Some(0) | None => Err(SetupRefusal::DepositRoundsToZero),
            Some(deposit) => Ok(deposit),
        }
    }
}

/// The XMR the quote implies for `btc`: `floor(btc * 10^12 / price)`
/// (NET-60, SET-22 rule 2).
pub fn expected_xmr(btc: u64, price: u64) -> Result<u64, SetupRefusal> {
    if price == 0 {
        return Err(SetupRefusal::ZeroPrice);
    }
    let expected = u128::from(btc) * PICONERO_PER_XMR / u128::from(price);
    u64::try_from(expected).map_err(|_| SetupRefusal::ExpectedXmrOverflow)
}

// ---------------------------------------------------------------------------
// Swap identifier registry (RVW-17, XMR-16, SET-79)
// ---------------------------------------------------------------------------

/// What durable storage answered when it was asked to record a swap
/// identifier (RVW-17).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RegistryAnswer {
    /// The identifier was not in storage and is recorded durably now.
    RecordedNew,
    /// The identifier was already in storage.
    SeenBefore,
}

/// Durable storage of every swap identifier this wallet has ever put into
/// a setup attempt (RVW-17, XMR-16, SET-79).
///
/// What an implementation owes:
///
/// - `record` answers from storage that survives a restart, a restore and,
///   where keys are derived from a seed, every device of that seed (XMR-16).
/// - It returns [`RegistryAnswer::RecordedNew`] only after the identifier is
///   durable: written, flushed and read back. Attempts that later fail stay
///   recorded.
/// - When storage cannot be read or written it returns an error. It never
///   answers "new" because it could not look.
///
/// The core takes no boolean and no constant in place of this answer: a
/// [`ReservedSwapId`] can only come from [`ReservedSwapId::reserve`].
pub trait SwapIdRegistry {
    /// Why storage could not answer.
    type Error: core::fmt::Display;

    /// Records `swap_id` unless it is already recorded, and says which.
    fn record(&mut self, swap_id: &SwapId) -> Result<RegistryAnswer, Self::Error>;
}

/// Longest registry error text carried in a refusal.
const REGISTRY_ERROR_MAX_CHARS: usize = 200;

/// A swap identifier that durable storage recorded as new (RVW-17). It is
/// the only way to name a swap in [`SetupTerms`], and it is consumed there,
/// so one reservation starts at most one set of terms.
#[derive(Debug, PartialEq, Eq)]
pub struct ReservedSwapId(SwapId);

impl ReservedSwapId {
    /// Records the identifier in the registry before any setup message can
    /// carry it (RVW-17). Fails closed: an identifier seen before is
    /// refused (XMR-16), and so is one the registry could not record.
    pub fn reserve<R: SwapIdRegistry + ?Sized>(
        registry: &mut R,
        swap_id: SwapId,
    ) -> Result<Self, SetupRefusal> {
        match registry.record(&swap_id) {
            Ok(RegistryAnswer::RecordedNew) => Ok(Self(swap_id)),
            Ok(RegistryAnswer::SeenBefore) => Err(SetupRefusal::SwapIdReused),
            Err(error) => Err(SetupRefusal::SwapIdRegistryUnavailable(
                error
                    .to_string()
                    .chars()
                    .take(REGISTRY_ERROR_MAX_CHARS)
                    .collect(),
            )),
        }
    }

    /// The reserved identifier.
    #[must_use]
    pub const fn swap_id(&self) -> &SwapId {
        &self.0
    }
}

// ---------------------------------------------------------------------------
// Terms and secrets of one attempt
// ---------------------------------------------------------------------------

/// The worst exchange the user accepts for this attempt (RVW-15). A quote
/// or an offer beyond it is refused whatever the maker's own quote says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PriceLimit {
    /// The highest price of one XMR, in sat, the user accepts.
    MaxPriceSatPerXmr(u64),
    /// The least Monero, in piconero, the user accepts for the lock amount.
    MinXmrPiconero(u64),
}

impl PriceLimit {
    /// The least XMR in piconero the limit accepts for `btc` sat. A limit
    /// of zero is refused: it would accept nothing as a price and
    /// everything as an amount, and neither is a decision by the user.
    fn least_xmr(self, btc: u64) -> Result<u64, SetupRefusal> {
        match self {
            Self::MaxPriceSatPerXmr(0) | Self::MinXmrPiconero(0) => {
                Err(SetupRefusal::PriceLimitUnusable)
            }
            Self::MaxPriceSatPerXmr(price) => expected_xmr(btc, price),
            Self::MinXmrPiconero(amount) => Ok(amount),
        }
    }
}

/// What the taker decided before opening the setup stream.
///
/// Not `Clone`: the terms hold the reservation of their swap identifier
/// (RVW-17), and a copy would let one reservation start two attempts.
#[derive(Debug, PartialEq, Eq)]
pub struct SetupTerms {
    profile: NetworkProfile,
    swap_id: SwapId,
    btc: u64,
    refund_address: String,
    refund_script: ScriptPubkey,
    quote: AcceptedQuote,
    least_xmr: u64,
    tolerance_percent: u64,
    fee_limits: LocalFeeLimits,
}

impl SetupTerms {
    /// Assembles the terms of an attempt. All of this happens before the
    /// setup stream is opened.
    ///
    /// The swap identifier must have been recorded as new by the durable
    /// registry (RVW-17, XMR-16, SET-79). Refuses an amount outside the
    /// accepted quote (NET-60), a quote that yields no Monero or less than
    /// `price_limit` accepts (RVW-15), and a refund address that is not a
    /// supported type on the swap's network (BTC-92). `tolerance_percent`
    /// is the whole-percent price tolerance of SET-22, applied to the
    /// maker's offer against its own quote; `price_limit` bounds that offer
    /// in absolute terms.
    ///
    /// The age of the quote is checked when the stream is opened and again
    /// at `Commit` ([`Self::check_quote_fresh`], NET-60 item 6).
    // The reservation is taken by value on purpose: it is used up here.
    #[allow(clippy::too_many_arguments, clippy::needless_pass_by_value)]
    pub fn new(
        profile: NetworkProfile,
        swap_id: ReservedSwapId,
        btc: u64,
        refund_address: &str,
        quote: AcceptedQuote,
        price_limit: PriceLimit,
        tolerance_percent: u64,
        fee_limits: LocalFeeLimits,
    ) -> Result<Self, SetupRefusal> {
        let ReservedSwapId(swap_id) = swap_id;
        quote.check_amount(btc)?;
        // RVW-15: the user's limit, before anything is sent to the maker.
        let least_xmr = price_limit.least_xmr(btc)?;
        let expected = expected_xmr(btc, quote.price())?;
        if expected == 0 {
            return Err(SetupRefusal::ExpectedXmrZero { btc });
        }
        let price_too_high =
            matches!(price_limit, PriceLimit::MaxPriceSatPerXmr(max) if quote.price() > max);
        if price_too_high || expected < least_xmr {
            return Err(SetupRefusal::QuoteBeyondLimit {
                quoted_price: quote.price(),
                expected,
                least_accepted: least_xmr,
            });
        }
        let refund_script =
            ScriptPubkey::from_address(refund_address, &profile).map_err(|source| {
                SetupRefusal::Address {
                    role: AddressRole::Refund,
                    source,
                }
            })?;
        Ok(Self {
            profile,
            swap_id,
            btc,
            refund_address: refund_address.to_owned(),
            refund_script,
            quote,
            least_xmr,
            tolerance_percent,
            fee_limits,
        })
    }

    /// NET-60 item 6, section 07 item 14: the accepted quote must be
    /// younger than 180 s. Called by the networking layer before the setup
    /// stream is opened and again at the moment of `Commit`.
    pub fn check_quote_fresh(&self, now_secs: u64) -> Result<(), SetupRefusal> {
        self.quote.check_fresh(now_secs)
    }

    /// The least XMR in piconero the user's price limit accepts (RVW-15).
    #[must_use]
    pub const fn least_xmr(&self) -> u64 {
        self.least_xmr
    }

    /// The network profile (SET-88).
    #[must_use]
    pub const fn profile(&self) -> &NetworkProfile {
        &self.profile
    }

    /// The swap identifier (SET-77).
    #[must_use]
    pub const fn swap_id(&self) -> &SwapId {
        &self.swap_id
    }

    /// The lock amount in sat (SET-17).
    #[must_use]
    pub const fn btc(&self) -> u64 {
        self.btc
    }

    /// The refund address string sent in Message0 (SET-24, SET-26).
    #[must_use]
    pub fn refund_address(&self) -> &str {
        &self.refund_address
    }

    /// The output script of the refund address (SET-26).
    #[must_use]
    pub const fn refund_script(&self) -> &ScriptPubkey {
        &self.refund_script
    }

    /// The spot price request for these terms (SET-17).
    #[must_use]
    pub fn spot_price_request(&self) -> SpotPriceRequest {
        SpotPriceRequest {
            btc: self.btc,
            blockchain_network: NetworkPair {
                bitcoin: self.profile.bitcoin_wire_name.to_owned(),
                monero: self.profile.monero.wire_name().to_owned(),
            },
        }
    }
}

/// The taker's secrets of one attempt (SET-77).
///
/// `b` and `s_b` belong to the swap identifier; `v_b` must be fresh for
/// every attempt (SET-78).
#[derive(Clone, Copy, Debug)]
pub struct TakerSecrets<'a> {
    /// `b`.
    pub bitcoin: &'a BitcoinSecretKey,
    /// `s_b`.
    pub spend_share: &'a CrossCurveSecret,
    /// `v_b`.
    pub view_share: &'a MoneroViewKey,
}

// ---------------------------------------------------------------------------
// Spot price (SET-18 to SET-23)
// ---------------------------------------------------------------------------

/// The XMR amount the maker offered in setup, checked against the accepted
/// quote (SET-21, SET-22). It is the amount later required in the Monero
/// lock (XMR-66).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OfferedXmr(u64);

impl OfferedXmr {
    /// The offered amount in piconero.
    #[must_use]
    pub const fn piconero(&self) -> u64 {
        self.0
    }
}

/// SET-22: the offer must not be below the accepted quote by more than the
/// tolerance: reject when `offered * 100 + expected * p < expected * 100`.
pub fn check_price(
    btc: u64,
    quoted_price: u64,
    offered: u64,
    tolerance_percent: u64,
) -> Result<OfferedXmr, SetupRefusal> {
    let expected = expected_xmr(btc, quoted_price)?;
    let (offered_wide, expected_wide) = (u128::from(offered), u128::from(expected));
    if offered_wide * 100 + expected_wide * u128::from(tolerance_percent) < expected_wide * 100 {
        return Err(SetupRefusal::OfferBelowQuote { offered, expected });
    }
    Ok(OfferedXmr(offered))
}

/// Handles the spot price response: an `Err` envelope or a refusal ends the
/// attempt (SET-23); an offer is checked against the accepted quote (SET-22).
pub fn check_spot_price_response(
    terms: &SetupTerms,
    response: Envelope<SpotPriceResponse>,
) -> Result<OfferedXmr, SetupRefusal> {
    match response {
        Envelope::Err(error) => Err(SetupRefusal::MakerError(error)),
        Envelope::Ok(SpotPriceResponse::Error(error)) => {
            Err(SetupRefusal::SpotPriceDeclined(error))
        }
        Envelope::Ok(SpotPriceResponse::Xmr(offered)) => {
            // RVW-15: the user's limit bounds the offer in absolute terms;
            // SET-22 only compares it with the maker's own quote.
            if offered == 0 || offered < terms.least_xmr {
                return Err(SetupRefusal::OfferBeyondLimit {
                    offered,
                    least_accepted: terms.least_xmr,
                });
            }
            check_price(
                terms.btc,
                terms.quote.price(),
                offered,
                terms.tolerance_percent,
            )
        }
    }
}

// ---------------------------------------------------------------------------
// Message0 (SET-24)
// ---------------------------------------------------------------------------

/// Builds Message0 with a fresh cross-curve proof (SET-24, SET-77, SET-78).
/// `rng` must be a cryptographic generator; the proof randomness is never
/// derived from the seed (XMR-17).
pub fn build_message0<R: RngCore + CryptoRng>(
    terms: &SetupTerms,
    secrets: &TakerSecrets<'_>,
    rng: &mut R,
) -> Message0 {
    Message0 {
        swap_id: terms.swap_id,
        b: secrets.bitcoin.public_key(),
        s_b_monero: secrets.spend_share.public_ed25519(),
        s_b_bitcoin: secrets.spend_share.public_secp(),
        dleq_proof_s_b: dleq::prove(secrets.spend_share, rng),
        v_b: secrets.view_share.clone(),
        refund_address: terms.refund_address.clone(),
    }
}

// ---------------------------------------------------------------------------
// Message1 (SET-28 to SET-39)
// ---------------------------------------------------------------------------

/// Everything derived from a Message1 that passed all nine checks of SET-29.
/// Only a value of this type allows the lock transaction to be built and the
/// taker's inputs to be revealed (SET-29, SET-51).
#[derive(Clone, Debug)]
pub struct VerifiedMessage1 {
    maker_key: SecpPublicKey,
    maker_share_secp: SecpPublicKey,
    maker_share_ed25519: MoneroPublicShare,
    joint: JointMoneroKeys,
    shared: SharedScript,
    redeem_address: String,
    punish_address: String,
    redeem_script: ScriptPubkey,
    punish_script: ScriptPubkey,
    fee_rate: u64,
    redeem_multiplier: u64,
    fees: FeeSchedule,
    deposit: u64,
    offered_xmr: OfferedXmr,
    cooperative_redeem_at_risk: bool,
}

impl VerifiedMessage1 {
    /// `A` (BTC-1).
    #[must_use]
    pub const fn maker_key(&self) -> &SecpPublicKey {
        &self.maker_key
    }

    /// `S_a^P`, the encryption key of the redeem adaptor signature (BTC-39).
    #[must_use]
    pub const fn maker_share_secp(&self) -> &SecpPublicKey {
        &self.maker_share_secp
    }

    /// `S_a^Q` (XMR-21).
    #[must_use]
    pub const fn maker_share_ed25519(&self) -> &MoneroPublicShare {
        &self.maker_share_ed25519
    }

    /// The joint Monero keys of the lock address (XMR-21 to XMR-23).
    #[must_use]
    pub const fn joint_keys(&self) -> &JointMoneroKeys {
        &self.joint
    }

    /// The shared script for `(A, B)`; the lock transaction pays it (BTC-10).
    #[must_use]
    pub const fn shared_script(&self) -> &SharedScript {
        &self.shared
    }

    /// `base` and `redeem_fee` (SET-36).
    #[must_use]
    pub const fn fees(&self) -> &FeeSchedule {
        &self.fees
    }

    /// The anti-spam deposit in sat. The user must see it before commitment
    /// (SET-60, SET-64).
    #[must_use]
    pub const fn deposit(&self) -> u64 {
        self.deposit
    }

    /// The XMR amount the taker will require in the Monero lock (SET-21).
    #[must_use]
    pub const fn offered_xmr(&self) -> OfferedXmr {
        self.offered_xmr
    }

    /// Whether a punish would be unrecoverable even with an honest maker;
    /// the taker should warn or refuse (FSM-78).
    #[must_use]
    pub const fn cooperative_redeem_at_risk(&self) -> bool {
        self.cooperative_redeem_at_risk
    }

    /// The maker's redeem and punish address strings, for the swap record (SET-73).
    #[must_use]
    pub fn maker_addresses(&self) -> (&str, &str) {
        (&self.redeem_address, &self.punish_address)
    }

    /// The maker's proposal, for the swap record (SET-73).
    #[must_use]
    pub const fn fee_proposal(&self) -> (u64, u64) {
        (self.fee_rate, self.redeem_multiplier)
    }
}

/// Applies checks 2 to 9 of SET-29 to a decoded Message1, in order, and
/// stops at the first failure. Check 1 is the decoder's.
///
/// After check 9 the joint keys are formed and the degenerate cases of
/// XMR-24 are refused. Nothing that depends on `S_a` is built or signed
/// before the proof has verified (XMR-44).
pub fn check_message1(
    terms: &SetupTerms,
    offered_xmr: OfferedXmr,
    secrets: &TakerSecrets<'_>,
    message: &Message1,
) -> Result<VerifiedMessage1, SetupRefusal> {
    let taker_key = secrets.bitcoin.public_key();
    let taker_share = secrets.spend_share.public_secp();
    let deposit = message.amnesty_amount;

    // Check 2 (SET-30).
    if message.a == taker_key {
        return Err(SetupRefusal::MakerKeyEqualsTakerKey);
    }
    if message.s_a_bitcoin == taker_share {
        return Err(SetupRefusal::MakerShareEqualsTakerShare);
    }
    // Check 3 (SET-31).
    let expected = terms.quote.expected_deposit(terms.btc)?;
    if deposit != expected {
        return Err(SetupRefusal::DepositDiffersFromQuote {
            announced: deposit,
            expected,
        });
    }
    // Check 4 (SET-32).
    fees::check_deposit_ratio(terms.btc, deposit)?;
    // Check 5 (SET-34). The multiplier range is a decode rule (SET-28) and is rechecked here.
    fees::check_fee_rate(message.fee_rate, &terms.fee_limits)?;
    fees::check_redeem_multiplier(message.redeem_multiplier)?;
    // Check 6.
    fees::check_amount_bounds(terms.btc, deposit)?;
    // The maker's scripts are needed from check 7 on (BTC-92).
    //
    // SPEC-GAP(SET-29): the table does not say where an unusable redeem or
    // punish address fails. It is a local failure placed here, after check 6
    // and before the first check that needs the scripts. See QUESTIONS.md.
    let address = |text: &str, role: AddressRole| {
        ScriptPubkey::from_address(text, &terms.profile)
            .map_err(|source| SetupRefusal::Address { role, source })
    };
    let redeem_script = address(&message.redeem_address, AddressRole::Redeem)?;
    let punish_script = address(&message.punish_address, AddressRole::Punish)?;
    let schedule = FeeSchedule::derive(
        message.fee_rate,
        message.redeem_multiplier,
        deposit,
        &redeem_script,
        &punish_script,
        &terms.refund_script,
    )?;
    // Check 7 (SET-37).
    fees::check_path_budget(&schedule, deposit, &terms.fee_limits)?;
    // Check 8 (SET-38). Check 2 guarantees the shared script exists.
    let shared = SharedScript::new(&message.a, &taker_key).map_err(GraphError::from)?;
    fees::check_funding_and_dust(
        terms.btc,
        deposit,
        &schedule,
        shared.script_pubkey(),
        &redeem_script,
        &punish_script,
        &terms.refund_script,
    )?;
    // Check 9 (XMR-38, XMR-39): subgroup membership, then the proof.
    let maker_share_ed25519 = MoneroPublicShare::from_bytes(message.s_a_monero)?;
    dleq::verify(
        &message.dleq_proof_s_a,
        &message.s_a_bitcoin,
        &maker_share_ed25519,
    )?;
    // XMR-21 to XMR-24.
    let joint = JointMoneroKeys::combine(
        &maker_share_ed25519,
        &secrets.spend_share.public_ed25519(),
        &message.v_a,
        secrets.view_share,
    )?;

    Ok(VerifiedMessage1 {
        maker_key: message.a,
        maker_share_secp: message.s_a_bitcoin,
        maker_share_ed25519,
        joint,
        shared,
        redeem_address: message.redeem_address.clone(),
        punish_address: message.punish_address.clone(),
        redeem_script,
        punish_script,
        fee_rate: message.fee_rate,
        redeem_multiplier: message.redeem_multiplier,
        cooperative_redeem_at_risk: schedule.cooperative_redeem_at_risk(terms.btc),
        fees: schedule,
        deposit,
        offered_xmr,
    })
}

// ---------------------------------------------------------------------------
// Lock transaction and Message2 (SET-40 to SET-51)
// ---------------------------------------------------------------------------

/// A lock transaction that passed the shape rules, with the transaction
/// graph built on its outpoint and the ownership challenge the wallet has
/// to sign (SET-44, SET-45, BTC-17).
#[derive(Clone, Debug)]
pub struct LockPlan {
    lock: CheckedLock,
    graph: TransactionGraph,
    challenge: [u8; 32],
}

impl LockPlan {
    /// Checks the wallet's unsigned lock transaction and builds every
    /// template on its outpoint (SET-44, BTC-21, BTC-32).
    ///
    /// Requires a [`VerifiedMessage1`]: the taker's inputs are not looked at,
    /// let alone disclosed, before all checks of SET-29 passed (SET-51).
    pub fn new(
        terms: &SetupTerms,
        verified: &VerifiedMessage1,
        secrets: &TakerSecrets<'_>,
        unsigned_lock: Transaction,
        prevouts: Vec<TxOut>,
    ) -> Result<Self, SetupRefusal> {
        let lock = CheckedLock::check(unsigned_lock, prevouts, &verified.shared, terms.btc)?;
        let graph = TransactionGraph::build(&GraphParams {
            profile: terms.profile,
            maker_key: verified.maker_key,
            taker_key: secrets.bitcoin.public_key(),
            lock_outpoint: lock.outpoint(),
            lock_amount: terms.btc,
            deposit: verified.deposit,
            fees: verified.fees,
            redeem_script: verified.redeem_script.clone(),
            punish_script: verified.punish_script.clone(),
            refund_script: terms.refund_script.clone(),
        })?;
        // SET-47: computed from the taker's own values, never taken from a peer.
        let challenge = lock.ownership_challenge(&terms.swap_id, &verified.shared);
        Ok(Self {
            lock,
            graph,
            challenge,
        })
    }

    /// The challenge every input key signs (SET-45).
    #[must_use]
    pub const fn ownership_challenge(&self) -> &[u8; 32] {
        &self.challenge
    }

    /// The checked lock transaction (BTC-10).
    #[must_use]
    pub const fn lock(&self) -> &CheckedLock {
        &self.lock
    }

    /// The transaction graph (BTC-21).
    #[must_use]
    pub const fn graph(&self) -> &TransactionGraph {
        &self.graph
    }

    /// Checks the wallet's ownership proofs and encodes Message2 (SET-40,
    /// SET-46). One proof per input, in input order.
    pub fn message2(&self, proofs: &[OwnershipProof]) -> Result<Vec<u8>, SetupRefusal> {
        self.lock.check_ownership_proofs(&self.challenge, proofs)?;
        Ok(wire::encode_message2(
            self.lock.unsigned(),
            self.lock.prevouts(),
            proofs,
        ))
    }
}

// ---------------------------------------------------------------------------
// Message3 (SET-52 to SET-55)
// ---------------------------------------------------------------------------

/// The refund path the maker signed (SET-59, FSM-82).
#[derive(Clone, Debug, PartialEq)]
pub enum RefundSignatures {
    /// The full refund adaptor signature. Preferred whenever present
    /// (SET-53 rule 2, FSM-82).
    Full {
        /// The maker's adaptor signature on the full refund under `S_b^P`.
        encsig: EncryptedSignature,
    },
    /// The partial refund adaptor signature with the reclaim signature.
    Partial {
        /// The maker's adaptor signature on the partial refund under `S_b^P`.
        encsig: EncryptedSignature,
        /// The maker's plain signature on reclaim, normalized to low-S.
        reclaim_sig: Signature,
    },
}

/// The maker's signatures after every check of SET-53 passed. Plain
/// signatures are stored normalized to low-S (SET-55).
#[derive(Clone, Debug, PartialEq)]
pub struct VerifiedMessage3 {
    cancel_sig: Signature,
    refund: RefundSignatures,
}

impl VerifiedMessage3 {
    /// The maker's cancel signature, low-S (BTC-34).
    #[must_use]
    pub const fn cancel_sig(&self) -> &Signature {
        &self.cancel_sig
    }

    /// The refund signature set (BTC-34).
    #[must_use]
    pub const fn refund(&self) -> &RefundSignatures {
        &self.refund
    }
}

/// Which refund the maker signed (FSM-82).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefundVariant {
    /// The full refund: the whole cancel output returns in one transaction.
    Full,
    /// The partial refund, then the reclaim of the deposit after its
    /// timelock. The maker can withhold the deposit first (FSM-107).
    PartialWithReclaim,
}

/// The final terms of a swap, for the user's approval before `Commit`
/// (SET-64, RVW-15, FSM-78, FSM-116). Every number is in the unit the
/// field names; nothing here is secret.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FinalTerms {
    /// The amount locked, in sat.
    pub btc: u64,
    /// The fee of the lock transaction, in sat, paid on top of `btc`.
    pub lock_fee: u64,
    /// The Monero the maker must lock, in piconero (SET-21, XMR-66).
    pub xmr_piconero: u64,
    /// The least Monero the user's price limit accepts (RVW-15).
    pub least_xmr_piconero: u64,
    /// The anti-spam deposit in sat; zero with the full refund (BTC-61).
    pub deposit: u64,
    /// Which refund the maker signed (FSM-82).
    pub refund_variant: RefundVariant,
    /// What the maker's redeem transaction pays in fees, in sat (happy path).
    pub redeem_path_fee: u64,
    /// What the taker pays in fees to get its Bitcoin back: cancel and the
    /// refund, and the reclaim when there is a deposit, in sat (FSM-116 b).
    pub refund_path_fee: u64,
    /// What cancel and punish pay in fees, in sat (FSM-78).
    pub punish_path_fee: u64,
    /// What the maker's early refund pays in fees, in sat.
    pub early_refund_path_fee: u64,
    /// Whether a punish would be unrecoverable even with an honest maker:
    /// the cooperative redeem is refused for this swap (FSM-78). Warn or
    /// refuse (section 07 item 15).
    pub cooperative_redeem_at_risk: bool,
    /// When the accepted quote was received, in seconds (NET-60 item 6).
    pub quote_received_at_secs: u64,
}

impl FinalTerms {
    /// Collects the final terms from what the handshake verified.
    #[must_use]
    pub fn new(
        terms: &SetupTerms,
        plan: &LockPlan,
        verified: &VerifiedMessage1,
        signatures: &VerifiedMessage3,
    ) -> Self {
        let fees = verified.fees();
        // FSM-82: when a record holds both sets the full refund is used.
        let refund_variant = match signatures.refund() {
            RefundSignatures::Full { .. } => RefundVariant::Full,
            RefundSignatures::Partial { .. } => RefundVariant::PartialWithReclaim,
        };
        let refund_transactions = match refund_variant {
            RefundVariant::Full => 2,
            RefundVariant::PartialWithReclaim => 3,
        };
        Self {
            btc: terms.btc(),
            lock_fee: plan.lock().fee(),
            xmr_piconero: verified.offered_xmr().piconero(),
            least_xmr_piconero: terms.least_xmr(),
            deposit: verified.deposit(),
            refund_variant,
            redeem_path_fee: fees.redeem_fee,
            refund_path_fee: fees.base.saturating_mul(refund_transactions),
            punish_path_fee: fees.base.saturating_mul(2),
            early_refund_path_fee: fees.base,
            cooperative_redeem_at_risk: verified.cooperative_redeem_at_risk(),
            quote_received_at_secs: terms.quote.received_at_secs(),
        }
    }
}

/// Verifies Message3 against the locally built templates (SET-53 to SET-55,
/// BTC-36). A failure is local: nothing is sent and the taker never locks.
pub fn check_message3(
    plan: &LockPlan,
    secrets: &TakerSecrets<'_>,
    deposit: u64,
    message: &Message3,
) -> Result<VerifiedMessage3, SetupRefusal> {
    let graph = &plan.graph;
    let maker_key = graph.shared().maker_key();
    let taker_share = secrets.spend_share.public_secp();

    // Rule 1.
    if !graph.verify(TxKind::Cancel, maker_key, &message.tx_cancel_sig)? {
        return Err(SetupRefusal::CancelSignatureInvalid);
    }
    let cancel_sig = message.tx_cancel_sig.clone().normalized();

    // Rule 2: a full refund signature, when present, must verify and wins.
    //
    // SPEC-GAP(SET-53): a present but invalid full refund signature is read
    // as a failure, with no fallback to an accompanying valid partial set.
    // See QUESTIONS.md.
    if let Some(encsig) = &message.tx_full_refund_encsig {
        graph
            .verify_refund_encsig(TxKind::FullRefund, &taker_share, encsig)
            .map_err(|_| SetupRefusal::FullRefundEncsigInvalid)?;
        return Ok(VerifiedMessage3 {
            cancel_sig,
            refund: RefundSignatures::Full {
                encsig: encsig.clone(),
            },
        });
    }
    // SET-54: with a zero deposit only the full refund shape is acceptable.
    if deposit == 0 {
        return Err(SetupRefusal::FullRefundEncsigMissing);
    }
    // Rule 3, and rule 4 for everything else.
    let (Some(encsig), Some(reclaim_sig)) =
        (&message.tx_partial_refund_encsig, &message.tx_reclaim_sig)
    else {
        return Err(SetupRefusal::PartialRefundSetIncomplete);
    };
    graph
        .verify_refund_encsig(TxKind::PartialRefund, &taker_share, encsig)
        .map_err(|_| SetupRefusal::PartialRefundEncsigInvalid)?;
    if !graph.verify(TxKind::Reclaim, maker_key, reclaim_sig)? {
        return Err(SetupRefusal::ReclaimSignatureInvalid);
    }
    Ok(VerifiedMessage3 {
        cancel_sig,
        refund: RefundSignatures::Partial {
            encsig: encsig.clone(),
            reclaim_sig: reclaim_sig.clone().normalized(),
        },
    })
}

// ---------------------------------------------------------------------------
// Message4 (SET-56, SET-57)
// ---------------------------------------------------------------------------

/// Builds Message4: the taker's signatures on punish, cancel and early
/// refund, and on reclaim, withhold and mercy when the deposit is nonzero
/// (SET-56, BTC-37).
///
/// Requires a [`VerifiedMessage3`]: the taker hands over its punish
/// signature only once it holds a verified refund path (XMR-50). The three
/// optional signatures follow the deposit, not the shape of Message3.
pub fn build_message4(
    plan: &LockPlan,
    _verified: &VerifiedMessage3,
    secrets: &TakerSecrets<'_>,
    deposit: u64,
) -> Result<Message4, SetupRefusal> {
    let sign = |kind: TxKind| plan.graph.sign(kind, secrets.bitcoin);
    let with_deposit = |kind: TxKind| {
        if deposit > 0 {
            sign(kind).map(Some)
        } else {
            Ok(None)
        }
    };
    Ok(Message4 {
        tx_punish_sig: sign(TxKind::Punish)?,
        tx_cancel_sig: sign(TxKind::Cancel)?,
        tx_early_refund_sig: sign(TxKind::EarlyRefund)?,
        tx_reclaim_sig: with_deposit(TxKind::Reclaim)?,
        tx_withhold_sig: with_deposit(TxKind::Withhold)?,
        tx_mercy_sig: with_deposit(TxKind::Mercy)?,
    })
}

// ---------------------------------------------------------------------------
// Decision, confirmation and timers (SET-63 to SET-76, SET-80)
// ---------------------------------------------------------------------------

/// SET-80: the negotiation, steps 1 to 7, must finish within 120 s of the
/// stream being opened.
pub fn check_negotiation_time(opened_at_secs: u64, now_secs: u64) -> Result<(), SetupRefusal> {
    match now_secs.checked_sub(opened_at_secs) {
        Some(elapsed) if elapsed <= SETUP_NEGOTIATION_TIMEOUT_SECS => Ok(()),
        _ => Err(SetupRefusal::NegotiationTimedOut),
    }
}

/// SET-66: the decision must be sent within 180 s of Message4, with
/// `margin_secs` to spare. When this refuses, the taker sends `Abort` so the
/// maker frees the inputs at once.
pub fn check_decision_window(
    message4_sent_at_secs: u64,
    now_secs: u64,
    margin_secs: u64,
) -> Result<(), SetupRefusal> {
    let budget = SETUP_DECISION_TIMEOUT_SECS.saturating_sub(margin_secs);
    match now_secs.checked_sub(message4_sent_at_secs) {
        Some(elapsed) if elapsed < budget => Ok(()),
        _ => Err(SetupRefusal::DecisionWindowClosed),
    }
}

/// Proof that the setup of SET-16 completed: every check passed, `Commit`
/// was sent and the maker's persistence confirmation was read on the same
/// stream (SET-72 rules 1 and 2).
///
/// Holding this value does not yet allow a broadcast: the durable record,
/// the publish deadline and the broadcast marker are the state machine's
/// (SET-72 rules 3 to 5).
#[derive(Clone, Debug)]
pub struct CommittedSetup {
    plan: LockPlan,
    message1: VerifiedMessage1,
    message3: VerifiedMessage3,
    confirmation_read_at_secs: u64,
}

impl CommittedSetup {
    /// Handles what arrived after `Commit` (SET-68 to SET-70).
    ///
    /// Anything but the confirmation, read within 60 s, means the swap is
    /// not started and the lock transaction must never be published, even
    /// though the maker may have stored the swap (SET-69).
    pub fn confirm(
        plan: LockPlan,
        message1: VerifiedMessage1,
        message3: VerifiedMessage3,
        commit_sent_at_secs: u64,
        confirmation: Envelope<()>,
        now_secs: u64,
    ) -> Result<Self, SetupRefusal> {
        if let Envelope::Err(error) = confirmation {
            return Err(SetupRefusal::MakerError(error));
        }
        match now_secs.checked_sub(commit_sent_at_secs) {
            Some(elapsed) if elapsed <= SETUP_CONFIRMATION_TIMEOUT_SECS => {}
            _ => return Err(SetupRefusal::ConfirmationTimedOut),
        }
        Ok(Self {
            plan,
            message1,
            message3,
            confirmation_read_at_secs: now_secs,
        })
    }

    /// The lock plan: checked lock transaction and graph.
    #[must_use]
    pub const fn plan(&self) -> &LockPlan {
        &self.plan
    }

    /// What Message1 established.
    #[must_use]
    pub const fn message1(&self) -> &VerifiedMessage1 {
        &self.message1
    }

    /// The maker's verified signatures.
    #[must_use]
    pub const fn message3(&self) -> &VerifiedMessage3 {
        &self.message3
    }

    /// When the confirmation was read, in seconds.
    #[must_use]
    pub const fn confirmation_read_at_secs(&self) -> u64 {
        self.confirmation_read_at_secs
    }

    /// The publish deadline: half the maker's lock-mempool timeout after the
    /// confirmation was read (SET-74). No first broadcast after it.
    #[must_use]
    pub const fn publish_deadline_secs(&self, profile: &NetworkProfile) -> u64 {
        self.confirmation_read_at_secs
            .saturating_add(profile.publish_deadline_secs)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::OnceLock;

    use rand_chacha::ChaCha20Rng;
    use rand_core::SeedableRng;

    use super::*;
    use crate::{
        bitcoin::{
            lock::tests::funded_lock,
            script::{tests::oracle_addresses, AddressKind},
        },
        crypto::{adaptor, dleq::CrossCurveProof, ecdsa},
        params::SwapNetwork,
        wire::quote::decode_quote,
    };

    pub(crate) const BTC: u64 = 1_000_000;
    const PRICE: u64 = 500_000; // sat per XMR
    const OFFERED: u64 = 2_000_000_000_000; // exactly btc * 10^12 / price
    /// The worst price the test taker accepts: ten percent above the quote.
    pub(crate) const LIMIT: PriceLimit = PriceLimit::MaxPriceSatPerXmr(550_000);

    /// A registry that lives as long as the value. For tests only: it is
    /// not durable. `broken` makes it fail the way unreadable storage does.
    #[derive(Default)]
    pub(crate) struct MemoryRegistry {
        seen: std::collections::HashSet<SwapId>,
        pub(crate) broken: bool,
    }

    impl SwapIdRegistry for MemoryRegistry {
        type Error = &'static str;

        fn record(&mut self, swap_id: &SwapId) -> Result<RegistryAnswer, Self::Error> {
            if self.broken {
                return Err("the registry file cannot be read");
            }
            if self.seen.insert(*swap_id) {
                Ok(RegistryAnswer::RecordedNew)
            } else {
                Ok(RegistryAnswer::SeenBefore)
            }
        }
    }

    /// Reserves an identifier in a registry of its own.
    pub(crate) fn reserved(swap_id: SwapId) -> ReservedSwapId {
        ReservedSwapId::reserve(&mut MemoryRegistry::default(), swap_id).expect("a new identifier")
    }

    pub(crate) fn address(kind: AddressKind, seed: u8) -> String {
        oracle_addresses(SwapNetwork::Mainnet, seed)
            .into_iter()
            .find(|(each, _)| *each == kind)
            .expect("every kind is present")
            .1
    }

    pub(crate) fn quote(ratio: &str) -> AcceptedQuote {
        let body = format!(
            r#"{{"price":{PRICE},"min_quantity":10000,"max_quantity":50000000,"refund_policy":{{"type":"PartialRefund","content":{{"anti_spam_deposit_ratio":{ratio}}}}}}}"#
        );
        AcceptedQuote::check(
            &decode_quote(body.as_bytes(), 4096).expect("decodes"),
            1_000,
        )
        .expect("acceptable")
    }

    /// The taker's side of one attempt.
    pub(crate) struct Taker {
        pub bitcoin: BitcoinSecretKey,
        pub spend_share: CrossCurveSecret,
        pub view_share: MoneroViewKey,
        pub terms: SetupTerms,
    }

    impl Taker {
        pub(crate) fn secrets(&self) -> TakerSecrets<'_> {
            TakerSecrets {
                bitcoin: &self.bitcoin,
                spend_share: &self.spend_share,
                view_share: &self.view_share,
            }
        }
    }

    pub(crate) fn taker(ratio: &str) -> Taker {
        let mut rng = ChaCha20Rng::from_seed([0xa0; 32]);
        let terms = SetupTerms::new(
            SwapNetwork::Mainnet.profile(),
            reserved(SwapId::random(&mut rng)),
            BTC,
            &address(AddressKind::P2wpkh, 1),
            quote(ratio),
            LIMIT,
            5,
            LocalFeeLimits::from_estimate_per_kvb(2_000, BTC).expect("fits"),
        )
        .expect("valid terms");
        Taker {
            bitcoin: BitcoinSecretKey::random(&mut rng),
            spend_share: CrossCurveSecret::random(&mut rng),
            view_share: MoneroViewKey::random(&mut rng),
            terms,
        }
    }

    /// A simulated maker. Its cross-curve proof is computed once and shared.
    pub(crate) struct Maker {
        pub bitcoin: BitcoinSecretKey,
        pub spend_share: CrossCurveSecret,
        pub view_share: MoneroViewKey,
        pub proof: CrossCurveProof,
    }

    pub(crate) fn maker() -> &'static Maker {
        static MAKER: OnceLock<Maker> = OnceLock::new();
        MAKER.get_or_init(|| {
            let mut rng = ChaCha20Rng::from_seed([0xa1; 32]);
            let spend_share = CrossCurveSecret::random(&mut rng);
            let proof = dleq::prove(&spend_share, &mut rng);
            Maker {
                bitcoin: BitcoinSecretKey::random(&mut rng),
                view_share: MoneroViewKey::random(&mut rng),
                spend_share,
                proof,
            }
        })
    }

    impl Maker {
        pub(crate) fn message1(&self, deposit: u64) -> Message1 {
            Message1 {
                a: self.bitcoin.public_key(),
                s_a_monero: self.spend_share.public_ed25519().to_bytes(),
                s_a_bitcoin: self.spend_share.public_secp(),
                dleq_proof_s_a: self.proof.clone(),
                v_a: self.view_share.clone(),
                redeem_address: address(AddressKind::P2wpkh, 2),
                punish_address: address(AddressKind::P2tr, 3),
                fee_rate: 2_000,
                redeem_multiplier: 250,
                amnesty_amount: deposit,
            }
        }

        /// Signs what an honest 5.0.4 maker sends for the deposit (SET-52).
        pub(crate) fn message3(
            &self,
            graph: &TransactionGraph,
            taker_share: &SecpPublicKey,
            deposit: u64,
        ) -> Message3 {
            let sign = |kind| graph.sign(kind, &self.bitcoin).expect("exists");
            let encsig = |kind| {
                adaptor::encrypted_sign(
                    &self.bitcoin,
                    taker_share,
                    graph.template(kind).expect("exists").digest(),
                )
            };
            if deposit == 0 {
                Message3 {
                    tx_cancel_sig: sign(TxKind::Cancel),
                    tx_full_refund_encsig: Some(encsig(TxKind::FullRefund)),
                    tx_partial_refund_encsig: None,
                    tx_reclaim_sig: None,
                }
            } else {
                Message3 {
                    tx_cancel_sig: sign(TxKind::Cancel),
                    tx_full_refund_encsig: None,
                    tx_partial_refund_encsig: Some(encsig(TxKind::PartialRefund)),
                    tx_reclaim_sig: Some(sign(TxKind::Reclaim)),
                }
            }
        }
    }

    fn offered() -> OfferedXmr {
        check_price(BTC, PRICE, OFFERED, 5).expect("exact offer")
    }

    /// Runs the handshake up to the lock plan for a deposit ratio.
    pub(crate) fn negotiated(
        ratio: &str,
    ) -> (Taker, VerifiedMessage1, LockPlan, Vec<BitcoinSecretKey>) {
        let taker = taker(ratio);
        let deposit = taker
            .terms
            .quote
            .expected_deposit(BTC)
            .expect("valid ratio");
        let verified = check_message1(
            &taker.terms,
            offered(),
            &taker.secrets(),
            &maker().message1(deposit),
        )
        .expect("honest maker");
        let (tx, prevouts, keys) = funded_lock(verified.shared_script(), BTC, 2, 1_500);
        let plan = LockPlan::new(&taker.terms, &verified, &taker.secrets(), tx, prevouts)
            .expect("well-formed lock");
        (taker, verified, plan, keys)
    }

    /// Runs the whole handshake and returns the committed setup.
    pub(crate) fn committed(ratio: &str) -> (Taker, CommittedSetup, Vec<BitcoinSecretKey>) {
        let (taker, verified, plan, keys) = negotiated(ratio);
        let message3 = maker().message3(
            plan.graph(),
            &taker.spend_share.public_secp(),
            verified.deposit(),
        );
        let verified3 = check_message3(&plan, &taker.secrets(), verified.deposit(), &message3)
            .expect("honest maker");
        let setup =
            CommittedSetup::confirm(plan, verified, verified3, 2_000, Envelope::Ok(()), 2_010)
                .expect("confirmed in time");
        (taker, setup, keys)
    }

    #[test]
    fn quote_checks() {
        // NET-60 item 3 and NET-55.
        let decode = |body: &str| decode_quote(body.as_bytes(), 4096).expect("decodes");
        let policy = r#""refund_policy":{"type":"FullRefund"}"#;
        for body in [
            format!(r#"{{"price":0,"min_quantity":0,"max_quantity":0,{policy}}}"#),
            format!(r#"{{"price":5,"min_quantity":0,"max_quantity":0,{policy}}}"#),
            format!(r#"{{"price":0,"min_quantity":1,"max_quantity":9,{policy}}}"#),
            format!(r#"{{"price":5,"min_quantity":10,"max_quantity":9,{policy}}}"#),
        ] {
            assert_eq!(
                AcceptedQuote::check(&decode(&body), 0).unwrap_err(),
                SetupRefusal::NoOffer
            );
        }
        // NET-60 item 4.
        let high = r#"{"price":5,"min_quantity":1,"max_quantity":9,"refund_policy":{"type":"PartialRefund","content":{"anti_spam_deposit_ratio":0.2000001}}}"#;
        assert_eq!(
            AcceptedQuote::check(&decode(high), 0).unwrap_err(),
            SetupRefusal::QuoteDepositRatioTooHigh
        );
        assert!(!quote("0.2").deposit_ratio().is_zero());

        // NET-60 item 6: younger than 180 s, received at t = 1000.
        let accepted = quote("0");
        accepted.check_fresh(1_000).expect("just received");
        accepted.check_fresh(1_179).expect("179 s old");
        assert_eq!(
            accepted.check_fresh(1_180).unwrap_err(),
            SetupRefusal::QuoteExpired
        );
        assert_eq!(
            accepted.check_fresh(999).unwrap_err(),
            SetupRefusal::QuoteExpired
        );

        // The amount is chosen within the quoted range.
        accepted.check_amount(10_000).expect("minimum");
        accepted.check_amount(50_000_000).expect("maximum");
        assert_eq!(
            accepted.check_amount(9_999).unwrap_err(),
            SetupRefusal::AmountOutsideQuote
        );
        assert_eq!(
            accepted.check_amount(50_000_001).unwrap_err(),
            SetupRefusal::AmountOutsideQuote
        );
    }

    #[test]
    fn terms_refuse_reused_identifiers_and_bad_refund_addresses() {
        let mut rng = ChaCha20Rng::from_seed([0xa2; 32]);
        let limits = LocalFeeLimits::from_estimate_per_kvb(2_000, BTC).expect("fits");
        let swap_id = SwapId::random(&mut ChaCha20Rng::from_seed([1; 32]));
        let new = |btc, refund: &str| {
            SetupTerms::new(
                SwapNetwork::Mainnet.profile(),
                reserved(swap_id),
                btc,
                refund,
                quote("0"),
                LIMIT,
                5,
                limits,
            )
        };
        // XMR-16, SET-79, RVW-17: the answer comes from the registry, and
        // the first use is what records the identifier.
        let mut registry = MemoryRegistry::default();
        let first = ReservedSwapId::reserve(&mut registry, swap_id).expect("new");
        assert_eq!(first.swap_id(), &swap_id);
        assert_eq!(
            ReservedSwapId::reserve(&mut registry, swap_id).unwrap_err(),
            SetupRefusal::SwapIdReused
        );
        // An identifier stays recorded whatever became of its attempt.
        assert_eq!(
            ReservedSwapId::reserve(&mut registry, swap_id).unwrap_err(),
            SetupRefusal::SwapIdReused
        );
        // A registry that cannot answer is not "never seen": it fails closed.
        registry.broken = true;
        let other = SwapId::random(&mut ChaCha20Rng::from_seed([3; 32]));
        assert!(matches!(
            ReservedSwapId::reserve(&mut registry, other).unwrap_err(),
            SetupRefusal::SwapIdRegistryUnavailable(_)
        ));
        // And an answer it never gave cannot be claimed once it works again.
        registry.broken = false;
        ReservedSwapId::reserve(&mut registry, other).expect("recorded only now");
        assert_eq!(
            new(5, &address(AddressKind::P2wpkh, 1)).unwrap_err(),
            SetupRefusal::AmountOutsideQuote
        );
        // BTC-92: a testnet refund address on a mainnet swap.
        let testnet = oracle_addresses(SwapNetwork::Testnet, 1)[0].1.clone();
        assert_eq!(
            new(BTC, &testnet).unwrap_err(),
            SetupRefusal::Address {
                role: AddressRole::Refund,
                source: ScriptError::WrongNetwork
            }
        );
        let terms = new(BTC, &address(AddressKind::P2tr, 1)).expect("valid");
        // SET-17: the request states the amount and the profile's network names.
        let request = terms.spot_price_request();
        assert_eq!(request.btc, BTC);
        assert_eq!(
            (
                request.blockchain_network.bitcoin.as_str(),
                request.blockchain_network.monero.as_str()
            ),
            ("Mainnet", "Mainnet")
        );
        let _ = SwapId::random(&mut rng);
    }

    #[test]
    fn price_check() {
        // SET-22 with a 5 percent tolerance: expected = 2 XMR.
        assert_eq!(expected_xmr(BTC, PRICE), Ok(OFFERED));
        assert_eq!(
            check_price(BTC, PRICE, OFFERED, 5).map(|o| o.piconero()),
            Ok(OFFERED)
        );
        // Exactly 5 percent below passes; one piconero less fails.
        let floor = OFFERED / 100 * 95;
        check_price(BTC, PRICE, floor, 5).expect("at the tolerance");
        assert_eq!(
            check_price(BTC, PRICE, floor - 1, 5).unwrap_err(),
            SetupRefusal::OfferBelowQuote {
                offered: floor - 1,
                expected: OFFERED
            }
        );
        // More than quoted is fine; zero tolerance demands at least the quote.
        check_price(BTC, PRICE, OFFERED * 2, 0).expect("generous");
        check_price(BTC, PRICE, OFFERED, 0).expect("exact");
        assert!(check_price(BTC, PRICE, OFFERED - 1, 0).is_err());
        // Rule 1 and rule 2.
        assert_eq!(
            check_price(BTC, 0, OFFERED, 5).unwrap_err(),
            SetupRefusal::ZeroPrice
        );
        assert_eq!(
            check_price(u64::MAX, 1, u64::MAX, 5).unwrap_err(),
            SetupRefusal::ExpectedXmrOverflow
        );
        // Rounding: floor(7 * 10^12 / 3).
        assert_eq!(expected_xmr(7, 3), Ok(2_333_333_333_333));
    }

    #[test]
    fn spot_price_response_handling() {
        let taker = taker("0");
        assert_eq!(
            check_spot_price_response(&taker.terms, Envelope::Ok(SpotPriceResponse::Xmr(OFFERED)))
                .map(|o| o.piconero()),
            Ok(OFFERED)
        );
        // SET-23: refusals and Err envelopes end the attempt.
        let declined = check_spot_price_response(
            &taker.terms,
            Envelope::Ok(SpotPriceResponse::Error(SpotPriceError::BalanceTooLow {
                buy: BTC,
            })),
        )
        .unwrap_err();
        assert!(matches!(declined, SetupRefusal::SpotPriceDeclined(_)) && declined.is_transient());
        let final_refusal = check_spot_price_response(
            &taker.terms,
            Envelope::Ok(SpotPriceResponse::Error(
                SpotPriceError::AmountBelowMinimum {
                    min: 2 * BTC,
                    buy: BTC,
                },
            )),
        )
        .unwrap_err();
        assert!(!final_refusal.is_transient());
        let error =
            check_spot_price_response(&taker.terms, Envelope::Err(SetupError::InvalidDleqProof))
                .unwrap_err();
        assert_eq!(
            error,
            SetupRefusal::MakerError(SetupError::InvalidDleqProof)
        );
        // A low offer: inside the user's limit, outside the tolerance on
        // the maker's own quote (SET-22).
        assert!(matches!(
            check_spot_price_response(
                &taker.terms,
                Envelope::Ok(SpotPriceResponse::Xmr(1_850_000_000_000))
            )
            .unwrap_err(),
            SetupRefusal::OfferBelowQuote { .. }
        ));
        // RVW-15: beyond the user's limit, whatever the quote said.
        assert!(matches!(
            check_spot_price_response(
                &taker.terms,
                Envelope::Ok(SpotPriceResponse::Xmr(OFFERED / 2))
            )
            .unwrap_err(),
            SetupRefusal::OfferBeyondLimit { .. }
        ));
    }

    #[test]
    fn terms_carry_the_worst_price_the_user_accepts() {
        // RVW-15: checked when the terms are formed, before any stream exists.
        let mut rng = ChaCha20Rng::from_seed([0xa7; 32]);
        let mut new = |btc: u64, quote: AcceptedQuote, limit: PriceLimit, tolerance: u64| {
            SetupTerms::new(
                SwapNetwork::Mainnet.profile(),
                reserved(SwapId::random(&mut rng)),
                btc,
                &address(AddressKind::P2wpkh, 1),
                quote,
                limit,
                tolerance,
                LocalFeeLimits::from_estimate_per_kvb(2_000, btc).expect("fits"),
            )
        };
        // The quote is PRICE sat per XMR: OFFERED piconero for BTC sat.
        for limit in [
            PriceLimit::MaxPriceSatPerXmr(PRICE),
            PriceLimit::MaxPriceSatPerXmr(PRICE + 1),
            PriceLimit::MinXmrPiconero(OFFERED),
            PriceLimit::MinXmrPiconero(1),
        ] {
            new(BTC, quote("0"), limit, 5).expect("the quote is within the limit");
        }
        for limit in [
            PriceLimit::MaxPriceSatPerXmr(PRICE - 1),
            PriceLimit::MinXmrPiconero(OFFERED + 1),
        ] {
            assert!(matches!(
                new(BTC, quote("0"), limit, 5).unwrap_err(),
                SetupRefusal::QuoteBeyondLimit {
                    quoted_price: PRICE,
                    expected: OFFERED,
                    ..
                }
            ));
        }
        // A limit of zero is no decision by the user.
        for limit in [
            PriceLimit::MaxPriceSatPerXmr(0),
            PriceLimit::MinXmrPiconero(0),
        ] {
            assert_eq!(
                new(BTC, quote("0"), limit, 5).unwrap_err(),
                SetupRefusal::PriceLimitUnusable
            );
        }
        // A price so high that the amount buys no piconero at all.
        let worthless = AcceptedQuote::check(
            &Quote {
                price: u64::MAX,
                ..decode_quote(
                    br#"{"price":1,"min_quantity":1,"max_quantity":50000000,"refund_policy":{"type":"FullRefund"}}"#,
                    4096,
                )
                .expect("decodes")
            },
            1_000,
        )
        .expect("an offer, formally");
        assert_eq!(
            new(
                10_000,
                worthless,
                PriceLimit::MaxPriceSatPerXmr(u64::MAX),
                5
            )
            .unwrap_err(),
            SetupRefusal::ExpectedXmrZero { btc: 10_000 }
        );

        // The maker's offer is bound by the same limit, also where the
        // tolerance on its own quote would let it through.
        let least = OFFERED - OFFERED / 40; // 2.5 percent below the quote
        let terms = new(BTC, quote("0"), PriceLimit::MinXmrPiconero(least), 5).expect("valid");
        assert_eq!(terms.least_xmr(), least);
        let offer = |piconero| {
            check_spot_price_response(&terms, Envelope::Ok(SpotPriceResponse::Xmr(piconero)))
        };
        assert_eq!(offer(least).expect("at the limit").piconero(), least);
        for beyond in [least - 1, 0] {
            assert_eq!(
                offer(beyond).unwrap_err(),
                SetupRefusal::OfferBeyondLimit {
                    offered: beyond,
                    least_accepted: least
                }
            );
        }
        // A tolerance of 100 percent accepts any offer under SET-22; the
        // limit still refuses a zero offer and one below it.
        let loose = new(BTC, quote("0"), PriceLimit::MinXmrPiconero(1), 100).expect("valid");
        assert!(matches!(
            check_spot_price_response(&loose, Envelope::Ok(SpotPriceResponse::Xmr(0))).unwrap_err(),
            SetupRefusal::OfferBeyondLimit { .. }
        ));

        // NET-60 item 6: the quote of the terms was received at 1000 s.
        terms.check_quote_fresh(1_179).expect("179 s old");
        assert_eq!(
            terms.check_quote_fresh(1_180).unwrap_err(),
            SetupRefusal::QuoteExpired
        );
    }

    #[test]
    fn final_terms_show_what_the_user_approves() {
        // SET-64, RVW-15, FSM-78, FSM-82.
        for (ratio, variant, refund_transactions) in [
            ("0", RefundVariant::Full, 2),
            ("0.02", RefundVariant::PartialWithReclaim, 3),
        ] {
            let (taker, verified, plan, _) = negotiated(ratio);
            let message3 = maker().message3(
                plan.graph(),
                &taker.spend_share.public_secp(),
                verified.deposit(),
            );
            let signatures = check_message3(&plan, &taker.secrets(), verified.deposit(), &message3)
                .expect("honest maker");
            let shown = FinalTerms::new(&taker.terms, &plan, &verified, &signatures);
            let fees = verified.fees();
            assert_eq!(shown.btc, BTC);
            assert_eq!(shown.xmr_piconero, verified.offered_xmr().piconero());
            assert_eq!(shown.least_xmr_piconero, taker.terms.least_xmr());
            assert_eq!(shown.lock_fee, plan.lock().fee());
            assert_eq!(shown.deposit, verified.deposit());
            assert_eq!(shown.deposit == 0, variant == RefundVariant::Full);
            assert_eq!(shown.refund_variant, variant);
            assert_eq!(shown.redeem_path_fee, fees.redeem_fee);
            assert_eq!(shown.refund_path_fee, fees.base * refund_transactions);
            assert_eq!(shown.punish_path_fee, fees.base * 2);
            assert_eq!(shown.early_refund_path_fee, fees.base);
            assert_eq!(
                shown.cooperative_redeem_at_risk,
                fees.cooperative_redeem_at_risk(BTC)
            );
            assert_eq!(shown.quote_received_at_secs, 1_000);
        }
    }

    #[test]
    fn message0_carries_the_takers_public_values_and_a_fresh_proof() {
        // SET-24, SET-78.
        let taker = taker("0");
        let mut rng = ChaCha20Rng::from_seed([0xa3; 32]);
        let first = build_message0(&taker.terms, &taker.secrets(), &mut rng);
        assert_eq!(first.swap_id, *taker.terms.swap_id());
        assert_eq!(first.b, taker.bitcoin.public_key());
        assert_eq!(first.s_b_bitcoin, taker.spend_share.public_secp());
        assert_eq!(first.s_b_monero, taker.spend_share.public_ed25519());
        assert_eq!(first.refund_address, taker.terms.refund_address());
        dleq::verify(&first.dleq_proof_s_b, &first.s_b_bitcoin, &first.s_b_monero)
            .expect("the maker's check passes");
        let second = build_message0(&taker.terms, &taker.secrets(), &mut rng);
        assert_ne!(first.dleq_proof_s_b, second.dleq_proof_s_b);
    }

    #[test]
    fn honest_message1_passes_for_both_variants() {
        for (ratio, deposit) in [("0", 0u64), ("0.02", 20_000), ("0.2", 200_000)] {
            let taker = taker(ratio);
            let verified = check_message1(
                &taker.terms,
                offered(),
                &taker.secrets(),
                &maker().message1(deposit),
            )
            .expect("honest maker");
            assert_eq!(verified.deposit(), deposit);
            assert_eq!(verified.offered_xmr().piconero(), OFFERED);
            assert_eq!(verified.maker_key(), &maker().bitcoin.public_key());
            // SET-35: P2TR punish and P2WPKH refund give 150 without and 181 with a deposit.
            assert_eq!(
                verified.fees().max_vsize,
                if deposit == 0 { 150 } else { 181 }
            );
            assert!(!verified.cooperative_redeem_at_risk());
            // XMR-21, XMR-22: both sides derive the same lock address.
            let makers_view = JointMoneroKeys::combine(
                &maker().spend_share.public_ed25519(),
                &taker.spend_share.public_ed25519(),
                &maker().view_share,
                &taker.view_share,
            )
            .expect("valid");
            assert_eq!(
                verified.joint_keys().spend_public(),
                makers_view.spend_public()
            );
        }
    }

    fn refusal(ratio: &str, deposit: u64, edit: impl FnOnce(&mut Message1)) -> SetupRefusal {
        let taker = taker(ratio);
        let mut message = maker().message1(deposit);
        edit(&mut message);
        check_message1(&taker.terms, offered(), &taker.secrets(), &message).unwrap_err()
    }

    #[test]
    fn message1_check_2_distinct_keys() {
        // SET-30: the maker echoes the taker's key, or the taker's share and proof.
        let reference = taker("0");
        assert_eq!(
            refusal("0", 0, |m| m.a = reference.bitcoin.public_key()),
            SetupRefusal::MakerKeyEqualsTakerKey
        );
        assert_eq!(
            refusal("0", 0, |m| {
                m.s_a_bitcoin = reference.spend_share.public_secp();
                m.s_a_monero = reference.spend_share.public_ed25519().to_bytes();
            }),
            SetupRefusal::MakerShareEqualsTakerShare
        );
    }

    #[test]
    fn message1_check_3_deposit_equals_the_quote() {
        // SET-31: exact equality with floor(btc * ratio).
        assert_eq!(
            refusal("0.02", 20_001, |_| {}),
            SetupRefusal::DepositDiffersFromQuote {
                announced: 20_001,
                expected: 20_000
            }
        );
        assert_eq!(
            refusal("0.02", 19_999, |_| {}),
            SetupRefusal::DepositDiffersFromQuote {
                announced: 19_999,
                expected: 20_000
            }
        );
        // A zero quote ratio demands a zero deposit, and the reverse.
        assert_eq!(
            refusal("0", 1, |_| {}),
            SetupRefusal::DepositDiffersFromQuote {
                announced: 1,
                expected: 0
            }
        );
        assert_eq!(
            refusal("0.02", 0, |_| {}),
            SetupRefusal::DepositDiffersFromQuote {
                announced: 0,
                expected: 20_000
            }
        );
        // A nonzero ratio that rounds to zero is refused outright.
        assert_eq!(
            refusal("0.0000001", 0, |_| {}),
            SetupRefusal::DepositRoundsToZero
        );
    }

    #[test]
    fn message1_checks_4_to_6_ratio_rate_and_bounds() {
        // Check 4 cannot fire after check 3 for a quote within NET-60; test the rule directly.
        assert_eq!(
            fees::check_deposit_ratio(BTC, 200_001).unwrap_err(),
            FeeRefusal::DepositRatioTooHigh {
                deposit: 200_001,
                btc: BTC
            }
        );
        // Check 5 (SET-34): the taker's window is 1000..=6000 for an estimate of 2000.
        for rate in [0u64, 999, 6_001] {
            assert!(matches!(
                refusal("0", 0, |m| m.fee_rate = rate),
                SetupRefusal::Fee(FeeRefusal::FeeRateOutOfRange { .. })
            ));
        }
        // The multiplier is rechecked even though the decoder enforces it (SET-28).
        assert_eq!(
            refusal("0", 0, |m| m.redeem_multiplier = 401),
            SetupRefusal::Fee(FeeRefusal::MultiplierOutOfRange(401))
        );
    }

    #[test]
    fn message1_address_rules() {
        // BTC-92: maker addresses on another network or of an unsupported type.
        let testnet = oracle_addresses(SwapNetwork::Testnet, 9)[0].1.clone();
        assert_eq!(
            refusal("0", 0, |m| m.redeem_address = testnet.clone()),
            SetupRefusal::Address {
                role: AddressRole::Redeem,
                source: ScriptError::WrongNetwork
            }
        );
        assert_eq!(
            refusal("0", 0, |m| m.punish_address = "garbage".to_owned()),
            SetupRefusal::Address {
                role: AddressRole::Punish,
                source: ScriptError::InvalidAddress
            }
        );
        // BTC-96: redeem and punish may be the same address.
        let taker = taker("0");
        let mut message = maker().message1(0);
        message.punish_address = message.redeem_address.clone();
        check_message1(&taker.terms, offered(), &taker.secrets(), &message).expect("allowed");
    }

    #[test]
    fn message1_check_7_path_budget() {
        // SET-37: with a deposit the path is four transactions. At 6000 sat/kvB and
        // V = 181 the base fee is 1086 and the path costs 4344, within 100,000.
        // A small amount shrinks the budget to floor(btc / 3).
        let mut rng = ChaCha20Rng::from_seed([0xa4; 32]);
        let small = 12_000;
        let terms = SetupTerms::new(
            SwapNetwork::Mainnet.profile(),
            reserved(SwapId::random(&mut rng)),
            small,
            &address(AddressKind::P2wpkh, 1),
            quote("0.1"),
            LIMIT,
            5,
            LocalFeeLimits::from_estimate_per_kvb(2_000, small).expect("fits"),
        )
        .expect("valid");
        let reference = taker("0");
        let mut message = maker().message1(1_200);
        message.fee_rate = 6_000;
        let offered = check_price(small, PRICE, 24_000_000_000, 5).expect("exact");
        assert_eq!(
            check_message1(&terms, offered, &reference.secrets(), &message).unwrap_err(),
            SetupRefusal::Fee(FeeRefusal::PathBudgetExceeded {
                fees: 4_344,
                budget: 4_000
            })
        );
    }

    #[test]
    fn message1_check_8_funding_and_dust() {
        // SET-38 rule 7: at 2000 sat/kvB with a deposit, base = 362 and the minimum is 1018.
        let mut rng = ChaCha20Rng::from_seed([0xa5; 32]);
        let amount = 100_000;
        let terms = |ratio: &str| {
            SetupTerms::new(
                SwapNetwork::Mainnet.profile(),
                reserved(SwapId::random(&mut ChaCha20Rng::from_seed([2; 32]))),
                amount,
                &address(AddressKind::P2wpkh, 1),
                quote(ratio),
                LIMIT,
                5,
                LocalFeeLimits::from_estimate_per_kvb(2_000, amount).expect("fits"),
            )
            .expect("valid")
        };
        let reference = taker("0");
        let offered = check_price(amount, PRICE, 200_000_000_000, 5).expect("exact");
        let result = check_message1(
            &terms("0.01"),
            offered,
            &reference.secrets(),
            &maker().message1(1_000),
        );
        assert_eq!(
            result.unwrap_err(),
            SetupRefusal::Fee(FeeRefusal::DepositTooSmall {
                deposit: 1_000,
                minimum: 1_018
            })
        );
        check_message1(
            &terms("0.01018"),
            offered,
            &reference.secrets(),
            &maker().message1(1_018),
        )
        .expect("at the minimum");
        let _ = SwapId::random(&mut rng);
    }

    #[test]
    fn message1_check_9_proof_and_share() {
        // XMR-38 step 3, XMR-39: a torsioned share is refused before the proof is looked at.
        use sigma_fun::ed25519::curve25519_dalek::{
            constants::EIGHT_TORSION, edwards::CompressedEdwardsY,
        };
        let torsioned = (CompressedEdwardsY(maker().spend_share.public_ed25519().to_bytes())
            .decompress()
            .expect("valid")
            + EIGHT_TORSION[1])
            .compress()
            .to_bytes();
        assert_eq!(
            refusal("0", 0, |m| m.s_a_monero = torsioned),
            SetupRefusal::MakerShare(KeyError::Ed25519Torsion)
        );
        let mut identity = [0u8; 32];
        identity[0] = 1;
        assert_eq!(
            refusal("0", 0, |m| m.s_a_monero = identity),
            SetupRefusal::MakerShare(KeyError::Ed25519Identity)
        );

        // XMR-38: two keys with different discrete logs do not pass with either one's proof.
        let other = CrossCurveSecret::random(&mut ChaCha20Rng::from_seed([0xa6; 32]));
        assert_eq!(
            refusal("0", 0, |m| m.s_a_bitcoin = other.public_secp()),
            SetupRefusal::Proof(DleqRefusal::ProofInvalid)
        );
        assert_eq!(
            refusal("0", 0, |m| m.s_a_monero = other.public_ed25519().to_bytes()),
            SetupRefusal::Proof(DleqRefusal::ProofInvalid)
        );
        // A proof for another secret.
        let (_, foreign) = dleq::tests::shared();
        assert_eq!(
            refusal("0", 0, |m| m.dleq_proof_s_a = foreign.clone()),
            SetupRefusal::Proof(DleqRefusal::ProofInvalid)
        );

        // SET-85: the courtesy error for a proof failure is InvalidDleqProof.
        assert_eq!(
            SetupRefusal::Proof(DleqRefusal::ProofInvalid).courtesy_error(),
            Some(SetupError::InvalidDleqProof)
        );
    }

    #[test]
    fn message1_degenerate_joint_keys_are_refused() {
        // XMR-24: v_a = -v_b gives a zero joint view key.
        use sigma_fun::ed25519::curve25519_dalek::scalar::Scalar as EdScalar;
        let reference = taker("0");
        let v_b =
            EdScalar::from_canonical_bytes(*reference.view_share.to_bytes()).expect("canonical");
        let negated = MoneroViewKey::from_canonical_bytes((-v_b).to_bytes()).expect("canonical");
        assert_eq!(
            refusal("0", 0, |m| m.v_a = negated.clone()),
            SetupRefusal::MakerShare(KeyError::JointViewKeyZero)
        );
    }

    #[test]
    fn courtesy_errors_never_disclose_local_limits() {
        // SET-85.
        assert_eq!(
            SetupRefusal::Fee(FeeRefusal::FeeRateOutOfRange {
                rate: 1,
                min: 2,
                max: 3
            })
            .courtesy_error(),
            None
        );
        assert_eq!(
            SetupRefusal::Fee(FeeRefusal::PathBudgetExceeded { fees: 2, budget: 1 })
                .courtesy_error(),
            None
        );
        assert_eq!(SetupRefusal::MakerKeyEqualsTakerKey.courtesy_error(), None);
        assert_eq!(SetupRefusal::CancelSignatureInvalid.courtesy_error(), None);
        assert_eq!(
            SetupRefusal::Fee(FeeRefusal::DepositTooSmall {
                deposit: 1,
                minimum: 2
            })
            .courtesy_error(),
            Some(SetupError::AntiSpamDepositTooSmall {
                deposit: 1,
                minimum: 2
            })
        );
        assert!(matches!(
            SetupRefusal::Fee(FeeRefusal::DepositRatioTooHigh {
                deposit: 3,
                btc: 10
            })
            .courtesy_error(),
            Some(SetupError::AntiSpamDepositRatioTooHigh { .. })
        ));
    }

    #[test]
    fn lock_plan_and_message2() {
        let (taker, verified, plan, keys) = negotiated("0.02");
        // BTC-32: every template is built on the lock outpoint.
        assert_eq!(
            plan.graph()
                .template(TxKind::Cancel)
                .expect("exists")
                .spends(),
            plan.lock().outpoint()
        );
        assert_eq!(plan.graph().templates().len(), 9);
        // SET-45, SET-47: the challenge is the taker's own computation.
        assert_eq!(
            plan.ownership_challenge(),
            &plan
                .lock()
                .ownership_challenge(taker.terms.swap_id(), verified.shared_script())
        );
        let proofs: Vec<OwnershipProof> = keys
            .iter()
            .map(|key| {
                OwnershipProof::from_wallet(
                    key.public_key(),
                    ecdsa::sign(key, plan.ownership_challenge()).to_der(),
                )
            })
            .collect();
        let payload = plan.message2(&proofs).expect("valid proofs");
        let Envelope::Ok(decoded) = wire::decode_message2(&payload).expect("decodes") else {
            panic!("not an error envelope");
        };
        assert_eq!(&decoded.unsigned_tx, plan.lock().unsigned());
        assert_eq!(decoded.proofs, proofs);
        // SET-46: a proof signed over anything else is refused before sending.
        let wrong: Vec<OwnershipProof> = keys
            .iter()
            .map(|key| {
                OwnershipProof::from_wallet(key.public_key(), ecdsa::sign(key, &[0; 32]).to_der())
            })
            .collect();
        assert_eq!(
            plan.message2(&wrong).unwrap_err(),
            SetupRefusal::Lock(LockRefusal::OwnershipSignatureInvalid)
        );

        // SET-44: a lock that pays the wrong amount or another script is refused.
        let (mut tx, prevouts, _) = funded_lock(verified.shared_script(), BTC, 1, 1_000);
        tx.outputs[0].value -= 1;
        assert_eq!(
            LockPlan::new(&taker.terms, &verified, &taker.secrets(), tx, prevouts).unwrap_err(),
            SetupRefusal::Lock(LockRefusal::SharedOutputValue)
        );
    }

    #[test]
    fn honest_message3_passes_for_both_variants() {
        for ratio in ["0", "0.02"] {
            let (taker, verified, plan, _) = negotiated(ratio);
            let message = maker().message3(
                plan.graph(),
                &taker.spend_share.public_secp(),
                verified.deposit(),
            );
            let checked = check_message3(&plan, &taker.secrets(), verified.deposit(), &message)
                .expect("honest maker");
            match (verified.deposit(), checked.refund()) {
                (0, RefundSignatures::Full { .. }) | (1.., RefundSignatures::Partial { .. }) => {}
                other => panic!("unexpected variant {other:?}"),
            }
            assert!(!checked.cancel_sig().is_high_s());
        }
    }

    fn message3_refusal(
        ratio: &str,
        edit: impl FnOnce(&mut Message3, &TransactionGraph, &Taker),
    ) -> SetupRefusal {
        let (taker, verified, plan, _) = negotiated(ratio);
        let mut message = maker().message3(
            plan.graph(),
            &taker.spend_share.public_secp(),
            verified.deposit(),
        );
        edit(&mut message, plan.graph(), &taker);
        check_message3(&plan, &taker.secrets(), verified.deposit(), &message).unwrap_err()
    }

    #[test]
    fn message3_rule_1_cancel_signature() {
        // SET-53 rule 1: a signature on another template, or by another key.
        assert_eq!(
            message3_refusal("0", |m, graph, _| m.tx_cancel_sig = graph
                .sign(TxKind::Punish, &maker().bitcoin)
                .expect("exists")),
            SetupRefusal::CancelSignatureInvalid
        );
        assert_eq!(
            message3_refusal("0", |m, graph, taker| {
                m.tx_cancel_sig = graph.sign(TxKind::Cancel, &taker.bitcoin).expect("exists");
            }),
            SetupRefusal::CancelSignatureInvalid
        );
    }

    #[test]
    fn message3_rule_2_full_refund() {
        // SET-53 rule 2: encrypted to another key, or over the partial refund digest.
        assert_eq!(
            message3_refusal("0", |m, graph, _| {
                m.tx_full_refund_encsig = Some(adaptor::encrypted_sign(
                    &maker().bitcoin,
                    &maker().spend_share.public_secp(),
                    graph.template(TxKind::FullRefund).expect("exists").digest(),
                ));
            }),
            SetupRefusal::FullRefundEncsigInvalid
        );
        // A present but invalid full refund signature is a failure even when a
        // valid partial set accompanies it.
        assert_eq!(
            message3_refusal("0.02", |m, graph, taker| {
                m.tx_full_refund_encsig = Some(adaptor::encrypted_sign(
                    &maker().bitcoin,
                    &taker.spend_share.public_secp(),
                    graph
                        .template(TxKind::PartialRefund)
                        .expect("exists")
                        .digest(),
                ));
            }),
            SetupRefusal::FullRefundEncsigInvalid
        );
        // SET-54: with a zero deposit the full refund signature is required.
        assert_eq!(
            message3_refusal("0", |m, _, _| m.tx_full_refund_encsig = None),
            SetupRefusal::FullRefundEncsigMissing
        );
    }

    #[test]
    fn message3_full_refund_is_preferred_with_a_deposit() {
        // SET-53 rule 2, SET-54, FSM-82: a valid full refund signature wins over the partial set.
        let (taker, verified, plan, _) = negotiated("0.02");
        let mut message = maker().message3(
            plan.graph(),
            &taker.spend_share.public_secp(),
            verified.deposit(),
        );
        message.tx_full_refund_encsig = Some(adaptor::encrypted_sign(
            &maker().bitcoin,
            &taker.spend_share.public_secp(),
            plan.graph()
                .template(TxKind::FullRefund)
                .expect("exists")
                .digest(),
        ));
        let checked =
            check_message3(&plan, &taker.secrets(), verified.deposit(), &message).expect("valid");
        assert!(matches!(checked.refund(), RefundSignatures::Full { .. }));
        // SET-56: Message4 still carries the three deposit signatures.
        let message4 =
            build_message4(&plan, &checked, &taker.secrets(), verified.deposit()).expect("signs");
        assert!(
            message4.tx_reclaim_sig.is_some()
                && message4.tx_withhold_sig.is_some()
                && message4.tx_mercy_sig.is_some()
        );
    }

    #[test]
    fn message3_rule_3_partial_refund() {
        // SET-53 rules 3 and 4.
        assert_eq!(
            message3_refusal("0.02", |m, _, _| m.tx_partial_refund_encsig = None),
            SetupRefusal::PartialRefundSetIncomplete
        );
        assert_eq!(
            message3_refusal("0.02", |m, _, _| m.tx_reclaim_sig = None),
            SetupRefusal::PartialRefundSetIncomplete
        );
        assert_eq!(
            message3_refusal("0.02", |m, graph, taker| {
                m.tx_partial_refund_encsig = Some(adaptor::encrypted_sign(
                    &maker().bitcoin,
                    &taker.spend_share.public_secp(),
                    graph.template(TxKind::FullRefund).expect("exists").digest(),
                ));
            }),
            SetupRefusal::PartialRefundEncsigInvalid
        );
        assert_eq!(
            message3_refusal("0.02", |m, graph, _| {
                m.tx_reclaim_sig = Some(
                    graph
                        .sign(TxKind::Withhold, &maker().bitcoin)
                        .expect("exists"),
                );
            }),
            SetupRefusal::ReclaimSignatureInvalid
        );
    }

    #[test]
    fn message3_high_s_signatures_are_normalized() {
        // SET-55.
        let (taker, verified, plan, _) = negotiated("0.02");
        let mut message = maker().message3(
            plan.graph(),
            &taker.spend_share.public_secp(),
            verified.deposit(),
        );
        let flip = |signature: &Signature| {
            let mut inner = signature.inner().clone();
            inner.s = -inner.s;
            Signature::from_inner(inner)
        };
        let low_cancel = message.tx_cancel_sig.clone();
        message.tx_cancel_sig = flip(&low_cancel);
        let low_reclaim = message.tx_reclaim_sig.clone().expect("present");
        message.tx_reclaim_sig = Some(flip(&low_reclaim));
        let checked = check_message3(&plan, &taker.secrets(), verified.deposit(), &message)
            .expect("both verify");
        assert_eq!(checked.cancel_sig(), &low_cancel);
        match checked.refund() {
            RefundSignatures::Partial { reclaim_sig, .. } => assert_eq!(reclaim_sig, &low_reclaim),
            RefundSignatures::Full { .. } => panic!("partial expected"),
        }
    }

    #[test]
    fn message4_signatures_verify_for_the_maker() {
        // SET-56 to SET-58: the maker rebuilds each template and verifies against B.
        for ratio in ["0", "0.02"] {
            let (taker, verified, plan, _) = negotiated(ratio);
            let message3 = maker().message3(
                plan.graph(),
                &taker.spend_share.public_secp(),
                verified.deposit(),
            );
            let checked = check_message3(&plan, &taker.secrets(), verified.deposit(), &message3)
                .expect("honest");
            let message4 = build_message4(&plan, &checked, &taker.secrets(), verified.deposit())
                .expect("signs");
            let key = taker.bitcoin.public_key();
            let verify = |kind, signature: &Signature| {
                plan.graph().verify(kind, &key, signature).expect("exists")
            };
            assert!(verify(TxKind::Punish, &message4.tx_punish_sig));
            assert!(verify(TxKind::Cancel, &message4.tx_cancel_sig));
            assert!(verify(TxKind::EarlyRefund, &message4.tx_early_refund_sig));
            for signature in [
                &message4.tx_punish_sig,
                &message4.tx_cancel_sig,
                &message4.tx_early_refund_sig,
            ] {
                assert!(!signature.is_high_s());
            }
            if verified.deposit() == 0 {
                assert!(
                    message4.tx_reclaim_sig.is_none()
                        && message4.tx_withhold_sig.is_none()
                        && message4.tx_mercy_sig.is_none()
                );
            } else {
                assert!(verify(
                    TxKind::Reclaim,
                    message4.tx_reclaim_sig.as_ref().expect("present")
                ));
                assert!(verify(
                    TxKind::Withhold,
                    message4.tx_withhold_sig.as_ref().expect("present")
                ));
                assert!(verify(
                    TxKind::Mercy,
                    message4.tx_mercy_sig.as_ref().expect("present")
                ));
            }
            // The maker can complete cancel with its own signature and the taker's.
            let maker_cancel = plan
                .graph()
                .sign(TxKind::Cancel, &maker().bitcoin)
                .expect("exists");
            plan.graph()
                .complete(TxKind::Cancel, &message4.tx_cancel_sig, &maker_cancel)
                .expect("completes");
        }
    }

    #[test]
    fn timers() {
        // SET-80: negotiation 120 s.
        check_negotiation_time(100, 220).expect("exactly 120 s");
        assert_eq!(
            check_negotiation_time(100, 221).unwrap_err(),
            SetupRefusal::NegotiationTimedOut
        );
        assert_eq!(
            check_negotiation_time(100, 99).unwrap_err(),
            SetupRefusal::NegotiationTimedOut
        );
        // SET-66: decision within 180 s, with margin.
        check_decision_window(100, 249, 30).expect("149 s elapsed, 150 s budget");
        assert_eq!(
            check_decision_window(100, 250, 30).unwrap_err(),
            SetupRefusal::DecisionWindowClosed
        );
        assert_eq!(
            check_decision_window(100, 280, 0).unwrap_err(),
            SetupRefusal::DecisionWindowClosed
        );
        assert_eq!(
            check_decision_window(100, 99, 0).unwrap_err(),
            SetupRefusal::DecisionWindowClosed
        );
    }

    #[test]
    fn confirmation_handling() {
        // SET-68 to SET-70, SET-74.
        let (_, setup, _) = committed("0");
        assert_eq!(setup.confirmation_read_at_secs(), 2_010);
        assert_eq!(
            setup.publish_deadline_secs(&SwapNetwork::Mainnet.profile()),
            2_310
        );
        assert_eq!(
            setup.publish_deadline_secs(&SwapNetwork::Regtest.profile()),
            2_025
        );

        let attempt = |confirmation: Envelope<()>, now: u64| {
            let (taker, verified, plan, _) = negotiated("0");
            let message3 = maker().message3(plan.graph(), &taker.spend_share.public_secp(), 0);
            let checked = check_message3(&plan, &taker.secrets(), 0, &message3).expect("honest");
            CommittedSetup::confirm(plan, verified, checked, 2_000, confirmation, now).map(|_| ())
        };
        attempt(Envelope::Ok(()), 2_060).expect("exactly 60 s");
        // SET-69: late, or an Err envelope: the swap is not started.
        assert_eq!(
            attempt(Envelope::Ok(()), 2_061).unwrap_err(),
            SetupRefusal::ConfirmationTimedOut
        );
        assert_eq!(
            attempt(Envelope::Ok(()), 1_999).unwrap_err(),
            SetupRefusal::ConfirmationTimedOut
        );
        assert_eq!(
            attempt(
                Envelope::Err(SetupError::LockInputVerificationFailed),
                2_001
            )
            .unwrap_err(),
            SetupRefusal::MakerError(SetupError::LockInputVerificationFailed)
        );
        // SET-81: only transient failures may be retried.
        assert!(SetupRefusal::ConfirmationTimedOut.is_transient());
        assert!(
            SetupRefusal::MakerError(SetupError::LockInputVerificationInconclusive).is_transient()
        );
        assert!(!SetupRefusal::MakerError(SetupError::LockInputVerificationFailed).is_transient());
        assert!(!SetupRefusal::CancelSignatureInvalid.is_transient());
    }
}
