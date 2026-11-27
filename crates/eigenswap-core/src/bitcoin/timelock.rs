//! Relative timelock arithmetic and stage evaluation (BTC-51 to BTC-53, FSM-6).
//!
//! No timelock is enforced by script (BTC-9): each exists only as the
//! sequence number of a presigned transaction. Heights and confirmation
//! counts are always passed in; nothing here reads a clock or a chain.

use crate::params::{NetworkProfile, SEQUENCE_DISABLE_FLAG, SEQUENCE_TYPE_FLAG};

/// Largest block count a BIP 68 relative lock can express.
const MAX_RELATIVE_BLOCKS: u32 = 0xFFFF;

/// The sequence field of a BIP 68 relative lock of `blocks` blocks: the
/// count itself, with the disable flag and the time-type flag clear
/// (BTC-51). Returns `None` for zero or for a count BIP 68 cannot express.
#[must_use]
pub const fn relative_block_sequence(blocks: u32) -> Option<u32> {
    if blocks == 0 || blocks > MAX_RELATIVE_BLOCKS {
        return None;
    }
    debug_assert!(blocks & (SEQUENCE_DISABLE_FLAG | SEQUENCE_TYPE_FLAG) == 0);
    Some(blocks)
}

/// `conf(tx)`: confirmations of a transaction mined at `inclusion_height`
/// as seen from `tip_height`; zero when unseen or in the mempool (BTC-0,
/// BTC-84, FSM-2).
///
/// A height of zero means "in mempool". A tip below the inclusion height is
/// treated as equal to it, giving one confirmation (BTC-84).
#[must_use]
pub const fn confirmations(tip_height: u32, inclusion_height: Option<u32>) -> u32 {
    match inclusion_height {
        None | Some(0) => 0,
        Some(height) => {
            if tip_height < height {
                1
            } else {
                (tip_height - height).saturating_add(1)
            }
        }
    }
}

/// Whether a timelock of `timelock` blocks on a transaction with the given
/// confirmations has expired: `conf(X) >= T` (BTC-52).
#[must_use]
pub const fn is_expired(timelock: u32, confirmations: u32) -> bool {
    confirmations >= timelock
}

/// Blocks left on a timelock: `T` while unconfirmed or unseen, otherwise
/// `max(0, T - conf(X))` (BTC-52).
#[must_use]
pub const fn blocks_left(timelock: u32, confirmations: u32) -> u32 {
    timelock.saturating_sub(confirmations)
}

/// Earliest height at which a transaction with relative lock `timelock` on a
/// parent mined at `parent_height` can be mined (BTC-51, FSM-6).
#[must_use]
pub const fn earliest_height(parent_height: u32, timelock: u32) -> u32 {
    parent_height.saturating_add(timelock)
}

/// Confirmation counts the stage evaluation reads (BTC-53).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ChainView {
    /// `conf(lock)`.
    pub lock_confirmations: u32,
    /// `conf(cancel)`.
    pub cancel_confirmations: u32,
    /// `conf(partial refund)`; ignored when the swap has no deposit.
    pub partial_refund_confirmations: u32,
}

/// The current stage of a swap (BTC-53).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    /// The punish timelock has expired. This does not mean punish was published.
    Punish,
    /// The reclaim timelock on the partial refund has expired.
    Reclaim,
    /// The partial refund is confirmed and the reclaim timelock is running.
    WaitingForReclaim {
        /// `T_reclaim - conf(partial refund)`.
        blocks_left: u32,
    },
    /// The cancel timelock has expired.
    Cancel {
        /// `T_punish - conf(cancel)`.
        punish_blocks_left: u32,
    },
    /// No timelock has expired.
    Running {
        /// `T_cancel - conf(lock)`.
        cancel_blocks_left: u32,
    },
}

/// Evaluates the stage in the order of BTC-53; the first match wins.
#[must_use]
pub const fn evaluate_stage(
    profile: &NetworkProfile,
    has_deposit: bool,
    view: &ChainView,
) -> Stage {
    if is_expired(profile.punish_timelock, view.cancel_confirmations) {
        return Stage::Punish;
    }
    if has_deposit && is_expired(profile.reclaim_timelock, view.partial_refund_confirmations) {
        return Stage::Reclaim;
    }
    if has_deposit && view.partial_refund_confirmations >= 1 {
        return Stage::WaitingForReclaim {
            blocks_left: blocks_left(profile.reclaim_timelock, view.partial_refund_confirmations),
        };
    }
    if is_expired(profile.cancel_timelock, view.lock_confirmations) {
        return Stage::Cancel {
            punish_blocks_left: blocks_left(profile.punish_timelock, view.cancel_confirmations),
        };
    }
    Stage::Running {
        cancel_blocks_left: blocks_left(profile.cancel_timelock, view.lock_confirmations),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::params::SwapNetwork;

    #[test]
    fn sequence_encoding() {
        // BTC-51: T_cancel = 30 serializes as 1e 00 00 00.
        assert_eq!(
            relative_block_sequence(30).map(u32::to_le_bytes),
            Some([0x1e, 0, 0, 0])
        );
        assert_eq!(relative_block_sequence(0), None);
        assert_eq!(relative_block_sequence(0xFFFF), Some(0xFFFF));
        assert_eq!(relative_block_sequence(0x1_0000), None);
        assert_eq!(relative_block_sequence(SEQUENCE_TYPE_FLAG | 5), None);
        assert_eq!(relative_block_sequence(SEQUENCE_DISABLE_FLAG | 5), None);
        for network in [
            SwapNetwork::Mainnet,
            SwapNetwork::Testnet,
            SwapNetwork::Regtest,
        ] {
            let profile = network.profile();
            for lock in [
                profile.cancel_timelock,
                profile.punish_timelock,
                profile.reclaim_timelock,
            ] {
                assert_eq!(relative_block_sequence(lock), Some(lock));
            }
        }
    }

    #[test]
    fn confirmation_counting() {
        // BTC-0, BTC-84.
        assert_eq!(confirmations(100, None), 0);
        assert_eq!(confirmations(100, Some(0)), 0);
        assert_eq!(confirmations(100, Some(100)), 1);
        assert_eq!(confirmations(100, Some(91)), 10);
        assert_eq!(confirmations(99, Some(100)), 1);
        assert_eq!(confirmations(u32::MAX, Some(1)), u32::MAX);
    }

    #[test]
    fn expiry_and_blocks_left() {
        // BTC-52.
        assert!(!is_expired(30, 29));
        assert!(is_expired(30, 30));
        assert!(is_expired(30, 31));
        assert_eq!(blocks_left(30, 0), 30);
        assert_eq!(blocks_left(30, 12), 18);
        assert_eq!(blocks_left(30, 30), 0);
        assert_eq!(blocks_left(30, 500), 0);
        // BTC-51, FSM-6: the earliest heights of cancel, refund and punish on mainnet.
        let profile = SwapNetwork::Mainnet.profile();
        let lock_height = 800_000;
        let cancel_height = earliest_height(lock_height, profile.cancel_timelock);
        assert_eq!(cancel_height, 800_030);
        assert_eq!(earliest_height(cancel_height, 1), 800_031);
        assert_eq!(
            earliest_height(cancel_height, profile.punish_timelock),
            lock_height + 174
        );
        // A transaction with lock T on a parent at height h is minable once the parent has T confirmations.
        assert_eq!(
            confirmations(cancel_height - 1, Some(lock_height)),
            profile.cancel_timelock
        );
    }

    #[test]
    fn stage_order_first_match_wins() {
        // BTC-53.
        let profile = SwapNetwork::Mainnet.profile();
        let stage = |deposit, lock, cancel, partial| {
            evaluate_stage(
                &profile,
                deposit,
                &ChainView {
                    lock_confirmations: lock,
                    cancel_confirmations: cancel,
                    partial_refund_confirmations: partial,
                },
            )
        };
        assert_eq!(
            stage(false, 0, 0, 0),
            Stage::Running {
                cancel_blocks_left: 30
            }
        );
        assert_eq!(
            stage(false, 29, 0, 0),
            Stage::Running {
                cancel_blocks_left: 1
            }
        );
        assert_eq!(
            stage(false, 30, 0, 0),
            Stage::Cancel {
                punish_blocks_left: 144
            }
        );
        assert_eq!(
            stage(false, 100, 143, 0),
            Stage::Cancel {
                punish_blocks_left: 1
            }
        );
        assert_eq!(stage(false, 200, 144, 0), Stage::Punish);
        // Rule 1 wins over the deposit rules.
        assert_eq!(stage(true, 200, 144, 5), Stage::Punish);
        // Rules 2 and 3 only exist with a deposit.
        assert_eq!(
            stage(true, 40, 3, 1),
            Stage::WaitingForReclaim { blocks_left: 1 }
        );
        assert_eq!(stage(true, 40, 3, 2), Stage::Reclaim);
        assert_eq!(
            stage(false, 40, 3, 2),
            Stage::Cancel {
                punish_blocks_left: 141
            }
        );
        // Regtest uses its own row.
        let regtest = SwapNetwork::Regtest.profile();
        let view = ChainView {
            lock_confirmations: 105,
            ..ChainView::default()
        };
        assert_eq!(
            evaluate_stage(&regtest, false, &view),
            Stage::Running {
                cancel_blocks_left: 1
            }
        );
    }
}
