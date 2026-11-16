//! Public, backend-relative timing only. No field is an authorization to spend.
use super::{ltc_evidence::*, *};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct DeadlineObservation {
    schema: u8,
    source32: String,
    anchor_height: String,
    anchor_hash32: String,
    chain_median_time: String,
    observed_at: Option<String>,
    refund_matures_at_mtp: Option<String>,
    release_before_mtp: Option<String>,
    peer_recovery_matures_at_mtp: Option<String>,
    refund_spend_matures_at_height: Option<String>,
    trust: String,
    financial_authority: bool,
}

pub(super) fn metadata(
    mut value: serde_json::Value,
    observation: Option<&DeadlineObservation>,
) -> Result<serde_json::Value> {
    if let Some(observation) = observation {
        value["deadlines"] = serde_json::to_value(observation).map_err(|_| Failure::Encoding)?;
    }
    Ok(value)
}

#[derive(Clone, Copy)]
pub(super) enum SecondDelay {
    Time(u64),
    Blocks(u64),
}
impl DeadlineObservation {
    /// Call only after the owning graph and the selected source evidence were checked.
    /// Missing inclusion or parent MTP stays unknown, never a zero-time birth.
    pub(super) fn capture(
        anchor: &LtcAnchor,
        tip: &LtcTip,
        lock: &LtcTransaction,
        refund: Option<&LtcTransaction>,
        first_seconds: u64,
        second: SecondDelay,
        observed_at: Option<u64>,
    ) -> Self {
        let maturity = |tx: &LtcTransaction, delay: u64| {
            tx.previous_median_time.as_ref()?;
            let (_, birth) = confirmed(tx, tip, 1).ok()?;
            birth.checked_add(delay)
        };
        let first = maturity(lock, first_seconds);
        let (second_time, second_height) = match second {
            SecondDelay::Time(delay) => (refund.and_then(|tx| maturity(tx, delay)), None),
            SecondDelay::Blocks(delay) => (
                None,
                refund.and_then(|tx| {
                    let (height, _) = confirmed(tx, tip, 1).ok()?;
                    height.checked_add(delay)
                }),
            ),
        };
        Self {
            schema: 1,
            source32: hex::encode(anchor.source),
            anchor_height: anchor.height.to_string(),
            anchor_hash32: hex::encode(anchor.hash),
            chain_median_time: tip.median_time.clone(),
            observed_at: observed_at.map(|v| v.to_string()),
            refund_matures_at_mtp: first.map(|v| v.to_string()),
            release_before_mtp: first
                .and_then(|v| v.checked_sub(RELEASE_MARGIN_SECONDS))
                .map(|v| v.to_string()),
            peer_recovery_matures_at_mtp: second_time.map(|v| v.to_string()),
            refund_spend_matures_at_height: second_height.map(|v| v.to_string()),
            trust: "selected-backend-node".into(),
            financial_authority: false,
        }
    }
    pub(super) fn check(&self, anchor: &LtcAnchor) -> Result<()> {
        let height = decimal(&self.anchor_height)?;
        if self.schema != 1
            || self.trust != "selected-backend-node"
            || self.financial_authority
            || self.source32 != hex::encode(anchor.source)
            || height > anchor.height
            || self.anchor_hash32.len() != 64
            || hex::decode(&self.anchor_hash32)
                .map_err(|_| Failure::Identity)?
                .iter()
                .all(|v| *v == 0)
            || (height == anchor.height && self.anchor_hash32 != hex::encode(anchor.hash))
        {
            return Err(Failure::Identity);
        }
        decimal(&self.chain_median_time)?;
        for value in [
            &self.observed_at,
            &self.refund_matures_at_mtp,
            &self.release_before_mtp,
            &self.peer_recovery_matures_at_mtp,
            &self.refund_spend_matures_at_height,
        ]
        .into_iter()
        .flatten()
        {
            decimal(value)?;
        }
        if let Some(before) = &self.release_before_mtp {
            let first = self
                .refund_matures_at_mtp
                .as_ref()
                .ok_or(Failure::Identity)?;
            if decimal(before)?.checked_add(RELEASE_MARGIN_SECONDS) != Some(decimal(first)?) {
                return Err(Failure::Identity);
            }
        }
        if self.peer_recovery_matures_at_mtp.is_some()
            && self.refund_spend_matures_at_height.is_some()
        {
            return Err(Failure::Identity);
        }
        Ok(())
    }
    pub(super) fn observed_at(&mut self, now: u64) {
        self.observed_at = Some(now.to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn tx(height: Option<&str>, birth: Option<&str>) -> LtcTransaction {
        LtcTransaction {
            transaction_hex: String::new(),
            block_height: height.map(str::to_owned),
            block_hash32: height.map(|_| "11".repeat(32)),
            previous_median_time: birth.map(str::to_owned),
            unspent: true,
        }
    }
    #[test]
    fn timing_uses_parent_mtp_and_second_parent_independently() {
        let a = LtcAnchor {
            height: 120,
            hash: [1; 32],
            source: [2; 32],
        };
        let tip = LtcTip {
            height: "120".into(),
            median_time: "50000".into(),
        };
        let d = DeadlineObservation::capture(
            &a,
            &tip,
            &tx(Some("90"), Some("10000")),
            Some(&tx(Some("110"), Some("30000"))),
            15360,
            SecondDelay::Time(7680),
            Some(50001),
        );
        assert_eq!(d.refund_matures_at_mtp.as_deref(), Some("25360"));
        assert_eq!(d.release_before_mtp.as_deref(), Some("21760"));
        assert_eq!(d.peer_recovery_matures_at_mtp.as_deref(), Some("37680"));
        assert!(d.refund_spend_matures_at_height.is_none());
        assert!(!d.financial_authority);
    }
    #[test]
    fn historical_absence_is_preserved_and_changed_anchor_cannot_look_current() {
        let original = serde_json::json!({"schema":1,"kind":"historical"});
        assert_eq!(metadata(original.clone(), None).unwrap(), original);
        let anchor = LtcAnchor {
            height: 120,
            hash: [1; 32],
            source: [2; 32],
        };
        let tip = LtcTip {
            height: "120".into(),
            median_time: "50000".into(),
        };
        let d = DeadlineObservation::capture(
            &anchor,
            &tip,
            &tx(Some("90"), Some("10000")),
            None,
            15360,
            SecondDelay::Time(7680),
            Some(50001),
        );
        d.check(&anchor).unwrap();
        assert!(d
            .check(&LtcAnchor {
                height: 120,
                hash: [3; 32],
                source: [2; 32]
            })
            .is_err());
        assert!(d
            .check(&LtcAnchor {
                height: 119,
                hash: [1; 32],
                source: [2; 32]
            })
            .is_err());
        assert!(d
            .check(&LtcAnchor {
                height: 121,
                hash: [1; 32],
                source: [3; 32]
            })
            .is_err());
    }
    #[test]
    fn missing_parent_is_unknown_and_block_delay_is_not_time() {
        let a = LtcAnchor {
            height: 120,
            hash: [1; 32],
            source: [2; 32],
        };
        let tip = LtcTip {
            height: "120".into(),
            median_time: "50000".into(),
        };
        let d = DeadlineObservation::capture(
            &a,
            &tip,
            &tx(Some("90"), None),
            Some(&tx(Some("110"), Some("30000"))),
            15360,
            SecondDelay::Blocks(1),
            None,
        );
        assert!(d.refund_matures_at_mtp.is_none());
        assert!(d.release_before_mtp.is_none());
        assert!(d.peer_recovery_matures_at_mtp.is_none());
        assert_eq!(d.refund_spend_matures_at_height.as_deref(), Some("111"));
        assert!(d.observed_at.is_none());
    }
}
