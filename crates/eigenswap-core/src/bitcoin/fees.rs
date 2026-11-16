//! The deterministic fee schedule and the taker's limits on it
//! (BTC-64 to BTC-73, SET-34 to SET-39, SET-50).
//!
//! Both parties derive `base` and `redeem_fee` from one rate, one multiplier
//! and the three address scripts. A difference in this arithmetic makes every
//! setup signature invalid, so each formula is a separate, tested function.

use crate::{
    bitcoin::{
        script::{dust_threshold, ScriptPubkey},
        tx::compact_size_len,
    },
    params::{
        COOPERATIVE_REDEEM_DIVISOR, DEPOSIT_RATIO_DIVISOR, FEE_RATE_FLOOR,
        FEE_SCHEDULE_SIGNATURE_LEN, LOCK_FEE_ESTIMATE_MAX, LOCK_FEE_ESTIMATE_MIN,
        LOCK_FEE_MIN_BTC_EXCLUSIVE, LOCK_INPUT_WEIGHT, MAX_BTC_SAT, MAX_PATH_FEE_CAP,
        MAX_RATE_MULTIPLE, PATH_FEE_DIVISOR, REDEEM_MULTIPLIER_MAX, REDEEM_MULTIPLIER_MIN,
        SHARED_SCRIPT_PUBKEY_LEN, SHARED_WITNESS_SCRIPT_LEN,
    },
};

/// A refusal of the maker's fee proposal or of the amounts it implies. Each
/// variant names the clause it enforces and carries the figures a setup
/// error message would report (SET-82).
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum FeeRefusal {
    /// SET-32, BTC-69 item 1: the lock amount is zero.
    #[error("refused (SET-32): lock amount is zero")]
    ZeroLockAmount,
    /// SET-32, BTC-61, BTC-69 item 1: `5 * deposit > btc`.
    #[error("refused (SET-32, BTC-61): deposit {deposit} sat exceeds one fifth of {btc} sat")]
    DepositRatioTooHigh {
        /// Announced deposit in sat.
        deposit: u64,
        /// Lock amount in sat.
        btc: u64,
    },
    /// SET-34: the taker's own estimate cannot be turned into limits.
    #[error("refused (SET-34): taker fee estimate overflows the limit arithmetic")]
    EstimateOverflow,
    /// SET-34, BTC-69 item 2, BTC-72: the rate is zero, below the floor or outside the window.
    #[error("refused (SET-34, BTC-72): fee rate {rate} sat/kvB is outside {min}..={max}")]
    FeeRateOutOfRange {
        /// Proposed rate in sat per 1,000 vB.
        rate: u64,
        /// Smallest accepted rate.
        min: u64,
        /// Largest accepted rate.
        max: u64,
    },
    /// BTC-69 item 3, SET-28: the multiplier is outside 200 to 400.
    #[error("refused (BTC-69 item 3, SET-28): redeem multiplier {0} is outside 200..=400")]
    MultiplierOutOfRange(u64),
    /// SET-29 check 6, BTC-69 item 4: the lock amount exceeds 21,000,000 BTC.
    #[error("refused (SET-29 check 6): lock amount exceeds 21,000,000 BTC")]
    LockAmountAboveSupply,
    /// SET-29 check 6, BTC-69 item 4: the deposit exceeds the lock amount.
    #[error("refused (SET-29 check 6): deposit exceeds the lock amount")]
    DepositAboveLockAmount,
    /// SET-36: the fee arithmetic overflows 64 bits.
    #[error("refused (SET-36): fee schedule arithmetic overflows")]
    FeeOverflow,
    /// SET-37, BTC-69 item 5: the worst spending path costs more than the budget.
    #[error("refused (SET-37): spending path fees {fees} sat exceed the budget of {budget} sat")]
    PathBudgetExceeded {
        /// `max(base * path_len, redeem_fee)` in sat.
        fees: u64,
        /// `max_path_fee` in sat.
        budget: u64,
    },
    /// SET-38 rule 7, BTC-69 item 6: the deposit is below the minimum.
    #[error(
        "refused (SET-38 rule 7): deposit {deposit} sat is below the minimum of {minimum} sat"
    )]
    DepositTooSmall {
        /// Announced deposit in sat.
        deposit: u64,
        /// Minimum deposit in sat.
        minimum: u64,
    },
    /// SET-38 rules 1 to 6 and 8, BTC-69 item 6: an output would be zero,
    /// negative or below its dust threshold.
    #[error(
        "refused (SET-38 rule {rule}): output would be below its dust threshold or not positive"
    )]
    OutputBelowDust {
        /// The rule number within SET-38.
        rule: u8,
    },
}

/// Virtual size of a presigned transaction with the given output script
/// lengths: one shared-script input, a worst-case witness of two 73-byte
/// signatures and the 70-byte script (BTC-66, SET-35).
#[must_use]
pub fn template_vsize(output_script_lens: &[usize]) -> u64 {
    // 4 version + 1 input count + 41 input + 1 output count + 4 lock time.
    let mut base: u64 = 51;
    for len in output_script_lens {
        let len = u64::try_from(*len).expect("usize fits in u64 on supported targets");
        base += 8 + compact_size_len(len) + len;
    }
    // Marker and flag, stack count, two signatures and the script with length prefixes.
    let script = u64::try_from(SHARED_WITNESS_SCRIPT_LEN).expect("70");
    let witness = 2 + 1 + 2 * (1 + FEE_SCHEDULE_SIGNATURE_LEN) + (1 + script);
    (4 * base + witness).div_ceil(4)
}

/// The two fee amounts every presigned transaction pays, with the size they
/// were derived from (BTC-67, SET-36).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FeeSchedule {
    /// `V`: the largest template virtual size (BTC-66, SET-35).
    pub max_vsize: u64,
    /// Fee of every presigned transaction except redeem, in sat.
    pub base: u64,
    /// Fee of the redeem transaction, in sat.
    pub redeem_fee: u64,
}

impl FeeSchedule {
    /// Derives the schedule from the maker's proposal and the three scripts
    /// (BTC-66, BTC-67, SET-35, SET-36).
    ///
    /// The template set follows the deposit (BTC-31, SET-35): partial refund,
    /// reclaim, withhold and mercy are sized only when the deposit is nonzero.
    pub fn derive(
        fee_rate: u64,
        redeem_multiplier: u64,
        deposit: u64,
        redeem: &ScriptPubkey,
        punish: &ScriptPubkey,
        refund: &ScriptPubkey,
    ) -> Result<Self, FeeRefusal> {
        let shared = SHARED_SCRIPT_PUBKEY_LEN;
        let (redeem, punish, refund) = (
            redeem.as_bytes().len(),
            punish.as_bytes().len(),
            refund.as_bytes().len(),
        );
        let mut sizes = vec![
            template_vsize(&[shared]), // cancel
            template_vsize(&[redeem]), // redeem
            template_vsize(&[refund]), // full refund, early refund
            template_vsize(&[punish]), // punish
        ];
        if deposit > 0 {
            sizes.push(template_vsize(&[refund, shared])); // partial refund
                                                           // Reclaim and mercy have the size of the full refund, withhold that of cancel.
        }
        let max_vsize = sizes.into_iter().max().expect("non-empty");
        let base = fee_rate
            .checked_mul(max_vsize)
            .ok_or(FeeRefusal::FeeOverflow)?
            .div_ceil(1000);
        let redeem_fee = base
            .checked_mul(redeem_multiplier)
            .ok_or(FeeRefusal::FeeOverflow)?
            .div_ceil(100);
        Ok(Self {
            max_vsize,
            base,
            redeem_fee,
        })
    }

    /// Whether a punish would be unrecoverable even with an honest maker:
    /// `max(redeem_fee, 2 * base) > floor(btc / 4)` (FSM-78, XMR-111).
    #[must_use]
    pub fn cooperative_redeem_at_risk(&self, btc: u64) -> bool {
        self.redeem_fee.max(self.base.saturating_mul(2)) > btc / COOPERATIVE_REDEEM_DIVISOR
    }
}

/// The taker's local limits on the maker's proposal. They are never sent
/// (SET-34, BTC-68).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LocalFeeLimits {
    /// Smallest accepted rate in sat per 1,000 vB.
    pub min_rate: u64,
    /// Largest accepted rate in sat per 1,000 vB.
    pub max_rate: u64,
    /// Largest accepted total fee of one spending path, in sat.
    pub max_path_fee: u64,
}

impl LocalFeeLimits {
    /// Derives the limits from the taker's own estimate `e` in sat per 1,000
    /// weight units and the lock amount (SET-34).
    pub fn from_estimate_per_kwu(estimate: u64, btc: u64) -> Result<Self, FeeRefusal> {
        let own = estimate
            .checked_mul(4)
            .ok_or(FeeRefusal::EstimateOverflow)?;
        Self::from_estimate_per_kvb(own, btc)
    }

    /// Derives the limits from the taker's own estimate in sat per 1,000
    /// virtual bytes and the lock amount (BTC-68, SET-34).
    pub fn from_estimate_per_kvb(estimate: u64, btc: u64) -> Result<Self, FeeRefusal> {
        let own = estimate.max(FEE_RATE_FLOOR);
        Ok(Self {
            min_rate: own.div_ceil(2).max(FEE_RATE_FLOOR),
            max_rate: own
                .checked_mul(MAX_RATE_MULTIPLE)
                .ok_or(FeeRefusal::EstimateOverflow)?,
            max_path_fee: MAX_PATH_FEE_CAP.min(btc / PATH_FEE_DIVISOR),
        })
    }
}

/// SET-32, BTC-61: the lock amount is nonzero and the deposit is at most a
/// fifth of it. Exactly the integer test `5 * deposit > btc`.
pub fn check_deposit_ratio(btc: u64, deposit: u64) -> Result<(), FeeRefusal> {
    if btc == 0 {
        return Err(FeeRefusal::ZeroLockAmount);
    }
    if u128::from(deposit) * u128::from(DEPOSIT_RATIO_DIVISOR) > u128::from(btc) {
        return Err(FeeRefusal::DepositRatioTooHigh { deposit, btc });
    }
    Ok(())
}

/// SET-34, BTC-72: the rate is positive, at or above the floor and inside
/// the taker's window.
pub fn check_fee_rate(rate: u64, limits: &LocalFeeLimits) -> Result<(), FeeRefusal> {
    if rate == 0 || rate < limits.min_rate || rate > limits.max_rate || rate < FEE_RATE_FLOOR {
        return Err(FeeRefusal::FeeRateOutOfRange {
            rate,
            min: limits.min_rate.max(FEE_RATE_FLOOR),
            max: limits.max_rate,
        });
    }
    Ok(())
}

/// BTC-69 item 3, SET-28: the multiplier is within 200 to 400.
pub fn check_redeem_multiplier(multiplier: u64) -> Result<(), FeeRefusal> {
    if (REDEEM_MULTIPLIER_MIN..=REDEEM_MULTIPLIER_MAX).contains(&multiplier) {
        Ok(())
    } else {
        Err(FeeRefusal::MultiplierOutOfRange(multiplier))
    }
}

/// SET-29 check 6, BTC-69 item 4: amounts are within the Bitcoin supply and
/// the deposit does not exceed the lock amount.
pub fn check_amount_bounds(btc: u64, deposit: u64) -> Result<(), FeeRefusal> {
    if btc > MAX_BTC_SAT {
        return Err(FeeRefusal::LockAmountAboveSupply);
    }
    if deposit > btc {
        return Err(FeeRefusal::DepositAboveLockAmount);
    }
    Ok(())
}

/// SET-37, BTC-69 item 5: `max(base * path_len, redeem_fee)` is within the
/// budget, with a path of 2 transactions without a deposit and 4 with one.
pub fn check_path_budget(
    schedule: &FeeSchedule,
    deposit: u64,
    limits: &LocalFeeLimits,
) -> Result<(), FeeRefusal> {
    let path_len: u64 = if deposit == 0 { 2 } else { 4 };
    let path = schedule
        .base
        .checked_mul(path_len)
        .ok_or(FeeRefusal::FeeOverflow)?;
    let fees = path.max(schedule.redeem_fee);
    if fees > limits.max_path_fee {
        return Err(FeeRefusal::PathBudgetExceeded {
            fees,
            budget: limits.max_path_fee,
        });
    }
    Ok(())
}

fn valid_output(value: Option<u64>, script: &[u8], rule: u8) -> Result<u64, FeeRefusal> {
    match value {
        Some(value) if value > 0 && value >= dust_threshold(script) => Ok(value),
        _ => Err(FeeRefusal::OutputBelowDust { rule }),
    }
}

/// The minimum deposit reported in `AntiSpamDepositTooSmall`:
/// `max(base + dust(shared), 2 * base + dust(refund))` (SET-38 rule 7).
pub fn minimum_deposit(
    schedule: &FeeSchedule,
    shared: &[u8],
    refund: &ScriptPubkey,
) -> Result<u64, FeeRefusal> {
    let with_shared = schedule
        .base
        .checked_add(dust_threshold(shared))
        .ok_or(FeeRefusal::FeeOverflow)?;
    let with_refund = schedule
        .base
        .checked_mul(2)
        .and_then(|double| double.checked_add(refund.dust()))
        .ok_or(FeeRefusal::FeeOverflow)?;
    Ok(with_shared.max(with_refund))
}

/// SET-38, BTC-69 item 6: every output of every template that exists is
/// positive and at or above its dust threshold. A subtraction that would go
/// negative fails its rule.
pub fn check_funding_and_dust(
    btc: u64,
    deposit: u64,
    schedule: &FeeSchedule,
    shared: &[u8],
    redeem: &ScriptPubkey,
    punish: &ScriptPubkey,
    refund: &ScriptPubkey,
) -> Result<(), FeeRefusal> {
    valid_output(Some(btc), shared, 1)?;
    valid_output(btc.checked_sub(schedule.redeem_fee), redeem.as_bytes(), 2)?;
    valid_output(btc.checked_sub(schedule.base), refund.as_bytes(), 3)?;
    let cancel = valid_output(btc.checked_sub(schedule.base), shared, 4)?;
    valid_output(cancel.checked_sub(schedule.base), punish.as_bytes(), 5)?;
    valid_output(cancel.checked_sub(schedule.base), refund.as_bytes(), 6)?;
    if deposit > 0 {
        let minimum = minimum_deposit(schedule, shared, refund)?;
        if deposit < minimum {
            return Err(FeeRefusal::DepositTooSmall { deposit, minimum });
        }
        let spent = deposit.checked_add(schedule.base);
        valid_output(
            spent.and_then(|spent| cancel.checked_sub(spent)),
            refund.as_bytes(),
            8,
        )?;
    }
    Ok(())
}

/// The maker's estimate behind its lock fee floor, for a maker rate of
/// `maker_rate_sat_per_vb` (already rounded up, at least 1). The maker
/// requires `lock_fee >= floor(estimate / 2)` (BTC-70, SET-50).
///
/// Returns `None` when `btc` is not above 546 sat, in which case the maker
/// ends the stream, or when the arithmetic overflows.
#[must_use]
pub fn maker_lock_fee_estimate(
    maker_rate_sat_per_vb: u64,
    input_count: usize,
    output_script_lens: &[usize],
    btc: u64,
) -> Option<u64> {
    if btc <= LOCK_FEE_MIN_BTC_EXCLUSIVE {
        return None;
    }
    let inputs = u64::try_from(input_count).ok()?;
    let outputs = u64::try_from(output_script_lens.len()).ok()?;
    let mut weight = 4 * (8 + compact_size_len(inputs) + compact_size_len(outputs)) + 2;
    weight = weight.checked_add(LOCK_INPUT_WEIGHT.checked_mul(inputs)?)?;
    for len in output_script_lens {
        let len = u64::try_from(*len).ok()?;
        weight = weight.checked_add(4 * (8 + compact_size_len(len) + len))?;
    }
    let vbytes = weight.div_ceil(4);
    let estimate = maker_rate_sat_per_vb.max(1).checked_mul(vbytes)?;
    let relative_cap = btc.div_ceil(DEPOSIT_RATIO_DIVISOR);
    Some(if estimate > relative_cap {
        relative_cap
    } else {
        estimate.clamp(LOCK_FEE_ESTIMATE_MIN, LOCK_FEE_ESTIMATE_MAX)
    })
}

/// The smallest lock fee a maker with the given estimate accepts:
/// `floor(estimate / 2)` (BTC-70, SET-50).
#[must_use]
pub const fn lock_fee_floor(maker_estimate: u64) -> u64 {
    maker_estimate / 2
}

/// The fee the taker may retry with after `TransactionFeeTooLow`:
/// `ceil(estimate / 2)` (SET-50).
#[must_use]
pub const fn lock_fee_retry(reported_estimate: u64) -> u64 {
    reported_estimate.div_ceil(2)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::{
        bitcoin::script::{tests::oracle_addresses, AddressKind},
        params::SwapNetwork,
    };

    pub(crate) fn script(kind: AddressKind) -> ScriptPubkey {
        let profile = SwapNetwork::Mainnet.profile();
        let address = oracle_addresses(SwapNetwork::Mainnet, 0x33)
            .into_iter()
            .find(|(each, _)| *each == kind)
            .expect("every kind is present")
            .1;
        ScriptPubkey::from_address(&address, &profile).expect("decodes")
    }

    const SHARED: [u8; 34] = {
        let mut script = [0u8; 34];
        script[1] = 0x20;
        script
    };

    #[test]
    fn template_sizes_match_the_reference_values() {
        // SET-35 reference values and the closed form of BTC-66.
        assert_eq!(template_vsize(&[34]), 150);
        assert_eq!(template_vsize(&[22, 34]), 181);
        assert_eq!(template_vsize(&[34, 34]), 193);
        for len in [22usize, 23, 25, 34] {
            let len64 = u64::try_from(len).expect("small");
            assert_eq!(template_vsize(&[len]), 116 + len64);
            assert_eq!(template_vsize(&[len, 34]), 159 + len64);
        }
    }

    #[test]
    fn template_size_is_the_weight_of_a_worst_case_transaction() {
        // The formula is the virtual size of an actual transaction with 73-byte signatures.
        use crate::bitcoin::tx::{OutPoint, Transaction, TxIn, TxOut, Txid};
        for outputs in [
            vec![34usize],
            vec![22],
            vec![25],
            vec![22, 34],
            vec![34, 34],
        ] {
            let tx = Transaction {
                version: 3,
                lock_time: 0,
                inputs: vec![TxIn {
                    previous_output: OutPoint {
                        txid: Txid::from_consensus_bytes([1; 32]),
                        vout: 0,
                    },
                    script_sig: Vec::new(),
                    sequence: 1,
                    witness: vec![vec![0x30; 73], vec![0x30; 73], vec![0x21; 70]],
                }],
                outputs: outputs
                    .iter()
                    .map(|len| TxOut {
                        value: 1,
                        script_pubkey: vec![0; *len],
                    })
                    .collect(),
            };
            assert_eq!(tx.vsize(), template_vsize(&outputs), "{outputs:?}");
        }
    }

    #[test]
    fn max_vsize_follows_the_deposit_and_the_longest_script() {
        // BTC-66.
        let p2wpkh = script(AddressKind::P2wpkh);
        let p2tr = script(AddressKind::P2tr);
        let p2pkh = script(AddressKind::P2pkh);
        let vsize =
            |deposit, redeem: &ScriptPubkey, punish: &ScriptPubkey, refund: &ScriptPubkey| {
                FeeSchedule::derive(1000, 200, deposit, redeem, punish, refund)
                    .expect("fits")
                    .max_vsize
            };
        assert_eq!(vsize(0, &p2wpkh, &p2wpkh, &p2wpkh), 150);
        assert_eq!(vsize(0, &p2tr, &p2pkh, &p2wpkh), 150);
        assert_eq!(vsize(5000, &p2wpkh, &p2wpkh, &p2wpkh), 181);
        assert_eq!(vsize(5000, &p2wpkh, &p2wpkh, &p2tr), 193);
        assert_eq!(vsize(5000, &p2tr, &p2tr, &p2pkh), 184);
    }

    #[test]
    fn fee_amounts_match_the_check_values() {
        // BTC-67 check values.
        let p2wpkh = script(AddressKind::P2wpkh);
        let schedule = FeeSchedule::derive(1250, 250, 1, &p2wpkh, &p2wpkh, &p2wpkh).expect("fits");
        assert_eq!((schedule.max_vsize, schedule.base), (181, 227));
        let schedule = FeeSchedule::derive(1001, 200, 1, &p2wpkh, &p2wpkh, &p2wpkh).expect("fits");
        assert_eq!((schedule.base, schedule.redeem_fee), (182, 364));
        // base = 101, m = 230: the multiplier applies after base is rounded.
        let manual = FeeSchedule {
            max_vsize: 0,
            base: 101,
            redeem_fee: (101u64 * 230).div_ceil(100),
        };
        assert_eq!(manual.redeem_fee, 233);
        // BTC-42 rule 4: redeem pays at least twice base for every allowed multiplier.
        for multiplier in [200, 201, 250, 399, 400] {
            let schedule =
                FeeSchedule::derive(1777, multiplier, 0, &p2wpkh, &p2wpkh, &p2wpkh).expect("fits");
            assert!(schedule.redeem_fee >= 2 * schedule.base);
            assert!(schedule.redeem_fee <= 4 * schedule.base);
        }
        assert_eq!(
            FeeSchedule::derive(u64::MAX, 200, 0, &p2wpkh, &p2wpkh, &p2wpkh).unwrap_err(),
            FeeRefusal::FeeOverflow
        );
    }

    #[test]
    fn local_limits() {
        // SET-34, BTC-68.
        let limits = LocalFeeLimits::from_estimate_per_kwu(500, 3_000_000).expect("fits");
        assert_eq!(
            limits,
            LocalFeeLimits {
                min_rate: 1000,
                max_rate: 6000,
                max_path_fee: 100_000
            }
        );
        // The floor applies even when the estimate is lower.
        let low = LocalFeeLimits::from_estimate_per_kwu(10, 90_000).expect("fits");
        assert_eq!(
            low,
            LocalFeeLimits {
                min_rate: 1000,
                max_rate: 3000,
                max_path_fee: 30_000
            }
        );
        let odd = LocalFeeLimits::from_estimate_per_kvb(2501, 1).expect("fits");
        assert_eq!(
            (odd.min_rate, odd.max_rate, odd.max_path_fee),
            (1251, 7503, 0)
        );
        assert_eq!(
            LocalFeeLimits::from_estimate_per_kwu(u64::MAX, 1).unwrap_err(),
            FeeRefusal::EstimateOverflow
        );

        check_fee_rate(1000, &limits).expect("at the floor");
        check_fee_rate(6000, &limits).expect("at the ceiling");
        for rate in [0, 999, 6001] {
            assert!(matches!(
                check_fee_rate(rate, &limits).unwrap_err(),
                FeeRefusal::FeeRateOutOfRange { .. }
            ));
        }
        // BTC-72: a window that somehow reached below the floor still refuses sub-floor rates.
        let loose = LocalFeeLimits {
            min_rate: 1,
            max_rate: 5000,
            max_path_fee: 1,
        };
        assert!(check_fee_rate(999, &loose).is_err());
    }

    #[test]
    fn deposit_ratio_and_amount_bounds() {
        // SET-32: exactly 5 * deposit > btc.
        assert_eq!(
            check_deposit_ratio(0, 0).unwrap_err(),
            FeeRefusal::ZeroLockAmount
        );
        check_deposit_ratio(1000, 200).expect("exactly one fifth");
        assert_eq!(
            check_deposit_ratio(1000, 201).unwrap_err(),
            FeeRefusal::DepositRatioTooHigh {
                deposit: 201,
                btc: 1000
            }
        );
        check_deposit_ratio(1004, 200).expect("below one fifth");
        assert!(check_deposit_ratio(999, 200).is_err());
        assert!(check_deposit_ratio(u64::MAX, u64::MAX).is_err());
        // SET-29 check 6.
        check_amount_bounds(MAX_BTC_SAT, MAX_BTC_SAT).expect("at the bound");
        assert_eq!(
            check_amount_bounds(MAX_BTC_SAT + 1, 0).unwrap_err(),
            FeeRefusal::LockAmountAboveSupply
        );
        assert_eq!(
            check_amount_bounds(10, 11).unwrap_err(),
            FeeRefusal::DepositAboveLockAmount
        );
        // BTC-69 item 3.
        for multiplier in [200, 300, 400] {
            check_redeem_multiplier(multiplier).expect("in range");
        }
        for multiplier in [0, 199, 401] {
            assert_eq!(
                check_redeem_multiplier(multiplier).unwrap_err(),
                FeeRefusal::MultiplierOutOfRange(multiplier)
            );
        }
    }

    #[test]
    fn path_budget() {
        // SET-37: 2 transactions without a deposit, 4 with one; redeem counts on its own.
        let limits = LocalFeeLimits {
            min_rate: 1000,
            max_rate: 3000,
            max_path_fee: 1000,
        };
        let schedule = FeeSchedule {
            max_vsize: 181,
            base: 250,
            redeem_fee: 500,
        };
        check_path_budget(&schedule, 0, &limits).expect("500 within 1000");
        check_path_budget(&schedule, 1, &limits).expect("exactly 1000");
        let schedule = FeeSchedule {
            max_vsize: 181,
            base: 251,
            redeem_fee: 502,
        };
        check_path_budget(&schedule, 0, &limits).expect("502 within 1000");
        assert_eq!(
            check_path_budget(&schedule, 1, &limits).unwrap_err(),
            FeeRefusal::PathBudgetExceeded {
                fees: 1004,
                budget: 1000
            }
        );
        let schedule = FeeSchedule {
            max_vsize: 150,
            base: 300,
            redeem_fee: 1200,
        };
        assert_eq!(
            check_path_budget(&schedule, 0, &limits).unwrap_err(),
            FeeRefusal::PathBudgetExceeded {
                fees: 1200,
                budget: 1000
            }
        );
    }

    #[test]
    fn funding_and_dust_rules() {
        let p2wpkh = script(AddressKind::P2wpkh);
        let p2pkh = script(AddressKind::P2pkh);
        let schedule = FeeSchedule::derive(1000, 200, 1, &p2wpkh, &p2wpkh, &p2wpkh).expect("fits");
        assert_eq!(schedule.base, 181);

        // BTC-69 check value: with P2WPKH and P = 1000 the smallest deposit is 656 sat.
        assert_eq!(minimum_deposit(&schedule, &SHARED, &p2wpkh), Ok(656));
        let check = |btc, deposit| {
            check_funding_and_dust(btc, deposit, &schedule, &SHARED, &p2wpkh, &p2wpkh, &p2wpkh)
        };
        check(100_000, 656).expect("at the minimum");
        assert_eq!(
            check(100_000, 655).unwrap_err(),
            FeeRefusal::DepositTooSmall {
                deposit: 655,
                minimum: 656
            }
        );
        check(100_000, 0).expect("no deposit");

        // Rule 1: the lock output itself.
        assert_eq!(
            check(329, 0).unwrap_err(),
            FeeRefusal::OutputBelowDust { rule: 1 }
        );
        // 294 + 2 * 181 = 656 is the smallest amount that passes every rule without a deposit.
        check(656, 0).expect("smallest full refund amount");
        // With redeem_fee = 2 * base, rule 2 is the first to fail one satoshi below.
        assert_eq!(
            check(655, 0).unwrap_err(),
            FeeRefusal::OutputBelowDust { rule: 2 }
        );
        // Rule 3: a legacy refund script fails the early refund while redeem still fits.
        assert_eq!(
            check_funding_and_dust(700, 0, &schedule, &SHARED, &p2wpkh, &p2wpkh, &p2pkh)
                .unwrap_err(),
            FeeRefusal::OutputBelowDust { rule: 3 }
        );
        // Rule 4: the cancel output, isolated with a schedule whose fees are tiny.
        let tiny = FeeSchedule {
            max_vsize: 150,
            base: 10,
            redeem_fee: 20,
        };
        assert_eq!(
            check_funding_and_dust(335, 0, &tiny, &SHARED, &p2wpkh, &p2wpkh, &p2wpkh).unwrap_err(),
            FeeRefusal::OutputBelowDust { rule: 4 }
        );
        // Rule 6: the full refund output to a legacy refund script.
        assert_eq!(
            check_funding_and_dust(907, 0, &schedule, &SHARED, &p2wpkh, &p2wpkh, &p2pkh)
                .unwrap_err(),
            FeeRefusal::OutputBelowDust { rule: 6 }
        );
        // Rule 2 fires when the redeem fee alone eats the amount.
        let greedy = FeeSchedule {
            max_vsize: 150,
            base: 10,
            redeem_fee: 99_900,
        };
        assert_eq!(
            check_funding_and_dust(100_000, 0, &greedy, &SHARED, &p2wpkh, &p2wpkh, &p2wpkh)
                .unwrap_err(),
            FeeRefusal::OutputBelowDust { rule: 2 }
        );
        // A fee above the amount is a failed rule, not an arithmetic panic.
        let absurd = FeeSchedule {
            max_vsize: 150,
            base: u64::MAX,
            redeem_fee: u64::MAX,
        };
        assert!(
            check_funding_and_dust(100_000, 0, &absurd, &SHARED, &p2wpkh, &p2wpkh, &p2wpkh)
                .is_err()
        );
        assert!(check_funding_and_dust(
            100_000, 20_000, &absurd, &SHARED, &p2wpkh, &p2wpkh, &p2wpkh
        )
        .is_err());

        // Rule 8: the partial refund output. deposit + 2 * base + dust(refund) must fit.
        // With btc = 2000 and deposit = 1400: 2000 - 181 - 1400 - 181 = 238 < 294.
        assert_eq!(
            check(2000, 1400).unwrap_err(),
            FeeRefusal::OutputBelowDust { rule: 8 }
        );
        check(2000, 1344).expect("2000 - 181 - 1344 - 181 = 294");

        // A legacy punish address raises rule 5 to the P2PKH dust threshold.
        let legacy =
            |btc| check_funding_and_dust(btc, 0, &schedule, &SHARED, &p2wpkh, &p2pkh, &p2wpkh);
        legacy(546 + 2 * 181).expect("at the P2PKH threshold");
        assert_eq!(
            legacy(545 + 2 * 181).unwrap_err(),
            FeeRefusal::OutputBelowDust { rule: 5 }
        );
    }

    #[test]
    fn maker_lock_fee_floor() {
        // BTC-70 and SET-50 check values.
        let estimate = |rate, inputs| maker_lock_fee_estimate(rate, inputs, &[34], 10_000_000);
        assert_eq!(estimate(10, 1), Some(1220));
        assert_eq!(lock_fee_floor(1220), 610);
        assert_eq!(estimate(1, 1), Some(1000));
        assert_eq!(lock_fee_floor(1000), 500);
        assert_eq!(estimate(10, 25), Some(17_540));
        assert_eq!(lock_fee_floor(17_540), 8770);
        // Upper clamp and the relative cap of one fifth of the amount.
        assert_eq!(estimate(1000, 25), Some(100_000));
        assert_eq!(maker_lock_fee_estimate(10, 1, &[34], 5000), Some(1000));
        assert_eq!(maker_lock_fee_estimate(10, 1, &[34], 5001), Some(1001));
        // The maker cannot estimate at or below 546 sat.
        assert_eq!(maker_lock_fee_estimate(10, 1, &[34], 546), None);
        assert_eq!(maker_lock_fee_estimate(10, 1, &[34], 547), Some(110));
        // A change output adds its size.
        assert!(maker_lock_fee_estimate(10, 1, &[34, 22], 10_000_000) > estimate(10, 1));
        // SET-50: the retry fee after a refusal.
        assert_eq!(lock_fee_retry(1220), 610);
        assert_eq!(lock_fee_retry(1221), 611);
    }

    #[test]
    fn cooperative_redeem_risk() {
        // FSM-78: refused above a quarter of the lock amount.
        let schedule = FeeSchedule {
            max_vsize: 150,
            base: 1000,
            redeem_fee: 2500,
        };
        assert!(!schedule.cooperative_redeem_at_risk(10_000));
        assert!(schedule.cooperative_redeem_at_risk(9_999));
        let schedule = FeeSchedule {
            max_vsize: 150,
            base: 1500,
            redeem_fee: 2999,
        };
        assert!(!schedule.cooperative_redeem_at_risk(12_000));
        assert!(schedule.cooperative_redeem_at_risk(11_999));
    }
}
