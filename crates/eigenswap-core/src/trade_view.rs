//! Read-only presentation of the taker's last durable state. All amounts
//! are agreed lock amounts before fees, expressed as exact decimal strings.

use crate::machine::{State, SwapRecord};
use serde::Serialize;

/// Public economic stage. A sent transaction remains pending until the
/// protocol has accepted the required confirmation depth.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum TradeStage {
    ReadyToLock,
    CheckingLockBroadcast,
    AwaitingMakerPayment,
    CheckingMakerPayment,
    AwaitingMakerRedemption,
    PreparingSweep,
    SweepSent,
    Complete,
    AwaitingCancel,
    CancelDue,
    CancelPending,
    PreparingRefund,
    RefundPending,
    RefundSent,
    PartialRefundPending,
    PartialRefundSent,
    Refunded,
    AwaitingDepositReclaim,
    ReclaimDue,
    ReclaimPending,
    DepositReclaimed,
    CheckingWithhold,
    DepositWithheld,
    CheckingMercyPayment,
    MercyPaymentConfirmed,
    Punished,
    StoppedBeforeFunding,
}

impl From<&State> for TradeStage {
    fn from(state: &State) -> Self {
        match state {
            State::SetupDone
            | State::LockSigned {
                broadcast_started: false,
            } => Self::ReadyToLock,
            State::LockSigned {
                broadcast_started: true,
            } => Self::CheckingLockBroadcast,
            State::BtcLocked => Self::AwaitingMakerPayment,
            State::XmrCandidate { .. } | State::XmrSeen { .. } => Self::CheckingMakerPayment,
            State::XmrConfirmed { .. } | State::SigReady { .. } | State::SigSent { .. } => {
                Self::AwaitingMakerRedemption
            }
            State::BtcRedeemed { .. } | State::SweepBuilt { .. } => Self::PreparingSweep,
            State::SweepPublished { .. } => Self::SweepSent,
            State::Redeemed => Self::Complete,
            State::WaitCancel => Self::AwaitingCancel,
            State::CancelDue => Self::CancelDue,
            State::CancelPublished => Self::CancelPending,
            State::Canceled => Self::PreparingRefund,
            State::FullRefundPublished => Self::RefundPending,
            State::EarlyRefundSeen => Self::RefundSent,
            State::PartialRefundPublished => Self::PartialRefundPending,
            State::Refunded | State::EarlyRefunded => Self::Refunded,
            State::PartiallyRefunded | State::WaitReclaim => Self::AwaitingDepositReclaim,
            State::ReclaimDue => Self::ReclaimDue,
            State::ReclaimPublished => Self::ReclaimPending,
            State::ReclaimDone => Self::DepositReclaimed,
            State::WithholdSeen => Self::CheckingWithhold,
            State::Withheld => Self::DepositWithheld,
            State::MercySeen => Self::CheckingMercyPayment,
            State::MercyDone => Self::MercyPaymentConfirmed,
            State::Punished => Self::Punished,
            State::Aborted => Self::StoppedBeforeFunding,
        }
    }
}

/// Allowlisted snapshot for a BTC-paying taker. This contains no signing
/// authority and makes no claim about the current availability of a watcher.
#[derive(Debug, Serialize)]
pub struct TradeView {
    /// Version of the serialized snapshot.
    pub version: u8,
    /// The 16-byte wire identifier rendered as 32 lowercase hex digits.
    pub swap_id: String,
    /// Agreed bitcoin shared-output value in satoshis.
    pub btc_lock_sat: String,
    /// Agreed Monero lock value in piconero, before the sweep fee.
    pub xmr_lock_piconero: String,
    /// Last stage persisted by the swap machine.
    pub stage: TradeStage,
    /// Whether the machine considers this position final.
    pub terminal: bool,
}

impl TradeView {
    /// The machine persists refund intent before the broadcast effect. Call
    /// this only after a node acknowledged or observed that refund.
    pub fn observe_refund_submission(&mut self) {
        self.stage = match self.stage {
            TradeStage::RefundPending => TradeStage::RefundSent,
            TradeStage::PartialRefundPending => TradeStage::PartialRefundSent,
            _ => return,
        };
    }

    /// Project the state belonging to this durable swap record.
    #[must_use]
    pub fn from_record(record: &SwapRecord, state: &State) -> Self {
        use std::fmt::Write;
        let mut swap_id = String::with_capacity(32);
        for byte in record.swap_id().as_bytes() {
            write!(swap_id, "{byte:02x}").expect("writing to String is infallible");
        }
        Self {
            version: 1,
            swap_id,
            btc_lock_sat: record.parts().lock_amount.to_string(),
            xmr_lock_piconero: record.xmr_amount().to_string(),
            stage: state.into(),
            terminal: state.is_terminal(),
        }
    }
}
