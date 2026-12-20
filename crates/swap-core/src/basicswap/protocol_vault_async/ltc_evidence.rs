//! Fixed backend-relative LTC source checks shared by the original native owners.
use super::*;
use crate::basicswap::chain_pair::{ChainPair, PrivacyAsset, UtxoAsset};

pub(super) const RELEASE_MARGIN_SECONDS: u64 = 3600;
// Conservative admission allowance, not a bound on proof-of-work confirmation time.
pub(super) const COMPLETION_BUDGET_SECONDS: u64 = 2 * (6 * 150 + 10 * 300) + 3600;
pub(super) const MINIMUM_FUNDING_CSV_SECONDS: u64 =
    COMPLETION_BUDGET_SECONDS + RELEASE_MARGIN_SECONDS;

/// Conservative pair-relative admission allowance, not a chain confirmation guarantee.
pub(super) fn completion_budget_seconds(pair: ChainPair) -> u64 {
    2 * (6 * pair.utxo.block_seconds() + 10 * pair.privacy.block_seconds()) + RELEASE_MARGIN_SECONDS
}

pub(super) fn minimum_funding_csv_seconds(pair: ChainPair) -> u64 {
    completion_budget_seconds(pair) + RELEASE_MARGIN_SECONDS
}

/// A lagging backend must not extend the remaining window for an irreversible
/// action. This only narrows admission. Refund and swipe maturity always use MTP.
pub(super) fn remaining_window(mtp: u64, now: u64, maturity: u64, margin: u64) -> Result<u64> {
    maturity.checked_sub(mtp.max(now))
        .and_then(|remaining| remaining.checked_sub(margin))
        .filter(|remaining| *remaining > 0)
        .ok_or(Failure::Clock)
}

pub(super) fn check_completion_budget(
    now: u64,
    msg4_until: u64,
    msg5_until: u64,
    sequence: bitcoin::Sequence,
) -> Result<u64> {
    check_completion_budget_for_pair(
        ChainPair {
            utxo: UtxoAsset::Litecoin,
            privacy: PrivacyAsset::Wownero,
        },
        now,
        msg4_until,
        msg5_until,
        sequence,
    )
}

pub(super) fn check_completion_budget_for_pair(
    pair: ChainPair,
    now: u64,
    msg4_until: u64,
    msg5_until: u64,
    sequence: bitcoin::Sequence,
) -> Result<u64> {
    let completion_until = now
        .checked_add(completion_budget_seconds(pair))
        .ok_or(Failure::Clock)?;
    let delay = csv_seconds(sequence)?;
    if completion_until >= msg4_until
        || completion_until >= msg5_until
        || delay <= minimum_funding_csv_seconds(pair)
    {
        return Err(Failure::Clock);
    }
    Ok(delay)
}

#[cfg(test)]
mod pair_budget_tests {
    use super::*;
    use crate::basicswap::ltc_graph::CsvDelay;

    #[test]
    fn delayed_blocks_consume_only_the_remaining_safety_window() {
        for utxo in [UtxoAsset::Litecoin, UtxoAsset::Bitcoin] {
            let pair = ChainPair { utxo, privacy: PrivacyAsset::Monero };
            for margin in [minimum_funding_csv_seconds(pair), RELEASE_MARGIN_SECONDS] {
                let mtp = 1_700_000_000;
                let delayed = mtp + 8 * utxo.block_seconds();
                let maturity = delayed + margin + 120;
                assert_eq!(remaining_window(mtp, delayed, maturity, margin).unwrap(), 120);
                assert!(remaining_window(mtp, delayed + 120, maturity, margin).is_err());
                assert!(remaining_window(delayed + 120, mtp, maturity, margin).is_err());
            }
        }
    }

    #[test]
    fn pair_budgets_preserve_legacy_and_follow_each_chain_timing() {
        for (utxo, privacy, expected) in [
            (UtxoAsset::Litecoin, PrivacyAsset::Wownero, 11_400),
            (UtxoAsset::Bitcoin, PrivacyAsset::Monero, 13_200),
            (UtxoAsset::Litecoin, PrivacyAsset::Monero, 7_800),
            (UtxoAsset::Bitcoin, PrivacyAsset::Wownero, 16_800),
        ] {
            let pair = ChainPair { utxo, privacy };
            assert_eq!(completion_budget_seconds(pair), expected);
            assert_eq!(
                minimum_funding_csv_seconds(pair),
                expected + RELEASE_MARGIN_SECONDS
            );
        }
        let legacy = ChainPair {
            utxo: UtxoAsset::Litecoin,
            privacy: PrivacyAsset::Wownero,
        };
        assert_eq!(completion_budget_seconds(legacy), COMPLETION_BUDGET_SECONDS);
        assert_eq!(
            minimum_funding_csv_seconds(legacy),
            MINIMUM_FUNDING_CSV_SECONDS
        );
    }

    #[test]
    fn pair_completion_refuses_cutoff_overflow_and_insufficient_csv() {
        let pair = ChainPair {
            utxo: UtxoAsset::Bitcoin,
            privacy: PrivacyAsset::Monero,
        };
        let budget = completion_budget_seconds(pair);
        let delay = bitcoin::Sequence(
            CsvDelay::seconds((minimum_funding_csv_seconds(pair) + 512) as u32)
                .unwrap()
                .sequence(),
        );
        assert!(check_completion_budget_for_pair(
            pair,
            1_000,
            1_001 + budget,
            1_001 + budget,
            delay
        )
        .is_ok());
        assert!(check_completion_budget_for_pair(
            pair,
            1_000,
            1_000 + budget,
            1_001 + budget,
            delay
        )
        .is_err());
        assert!(check_completion_budget_for_pair(
            pair,
            1_000,
            1_001 + budget,
            1_000 + budget,
            delay
        )
        .is_err());
        assert!(
            check_completion_budget_for_pair(pair, u64::MAX, u64::MAX, u64::MAX, delay).is_err()
        );
        let short = bitcoin::Sequence(CsvDelay::seconds(512).unwrap().sequence());
        assert!(check_completion_budget_for_pair(
            pair,
            1_000,
            1_001 + budget,
            1_001 + budget,
            short
        )
        .is_err());
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct LtcAnchor {
    pub(super) height: u64,
    pub(super) hash: [u8; 32],
    pub(super) source: [u8; 32],
}
pub(super) struct LtcTip {
    pub(super) height: String,
    pub(super) median_time: String,
}
pub(super) struct LtcTransaction {
    pub(super) transaction_hex: String,
    pub(super) block_height: Option<String>,
    pub(super) block_hash32: Option<String>,
    pub(super) previous_median_time: Option<String>,
    pub(super) unspent: bool,
}
pub(super) struct LtcObservation {
    pub(super) tip: LtcTip,
    pub(super) lock: LtcTransaction,
    pub(super) refund: Option<LtcTransaction>,
    pub(super) claim: Option<LtcTransaction>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RawHeader {
    pub(super) height: String,
    pub(super) hex: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RawTip {
    pub(super) height: String,
    pub(super) hash: String,
    pub(super) headers: Vec<RawHeader>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RawAnchor {
    pub(super) height: String,
    pub(super) hash: String,
    pub(super) hex: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RawInclusion {
    pub(super) height: String,
    pub(super) header: String,
    pub(super) block_hash: String,
    pub(super) position: String,
    pub(super) merkle: Vec<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RawTransaction {
    pub(super) transaction: String,
    pub(super) raw: String,
    pub(super) inclusion: Option<RawInclusion>,
    pub(super) birth_previous_headers: Vec<RawHeader>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RawUnspentRow {
    pub(super) transaction: String,
    pub(super) index: String,
    pub(super) value: String,
    pub(super) height: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RawUnspent {
    pub(super) script_pubkey: String,
    pub(super) rows: Vec<RawUnspentRow>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RawUnspentPair {
    pub(super) lock: RawUnspent,
    pub(super) refund: RawUnspent,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RawLtcObservation {
    pub(super) schema_version: u8,
    pub(super) source_id: String,
    pub(super) tip: RawTip,
    pub(super) prior_anchor: Option<RawAnchor>,
    #[serde(default, deserialize_with = "present_transaction")]
    pub(super) refund_spend: Option<Option<RawTransaction>>,
    #[serde(default, deserialize_with = "present_transaction")]
    pub(super) swipe: Option<Option<RawTransaction>>,
    pub(super) lock: Option<RawTransaction>,
    pub(super) refund: Option<RawTransaction>,
    pub(super) claim: Option<RawTransaction>,
    pub(super) unspent: RawUnspentPair,
}
fn present_transaction<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> core::result::Result<Option<Option<RawTransaction>>, D::Error> {
    Ok(Some(Option::<RawTransaction>::deserialize(d)?))
}
pub(super) fn inspect_ltc_source(
    raw: &[u8],
    prior: Option<&LtcAnchor>,
) -> Result<(RawLtcObservation, LtcAnchor, u64)> {
    if raw.is_empty() || raw.len() > 2 * 1024 * 1024 {
        return Err(Failure::Encoding);
    }
    let source: RawLtcObservation = serde_json::from_slice(raw).map_err(|_| Failure::Encoding)?;
    if source.schema_version != 1 || source.refund_spend.is_some() != source.swipe.is_some() {
        return Err(Failure::Identity);
    }
    let source_id = owner_keys::hex32(&source.source_id).map_err(Failure::Protocol)?;
    let height = decimal(&source.tip.height)?;
    let (tip, mtp) = headers(&source.tip.headers, height)?;
    if source_id == [0; 32] || tip.block_hash().to_string() != source.tip.hash {
        return Err(Failure::Identity);
    }
    use bitcoin::hashes::Hash;
    let hash = tip.block_hash().to_byte_array();
    if let Some(prior) = prior {
        let anchor = source.prior_anchor.as_ref().ok_or(Failure::Reserved)?;
        let h = header(&anchor.hex)?;
        if source_id != prior.source
            || height < prior.height
            || decimal(&anchor.height)? != prior.height
            || h.block_hash().to_byte_array() != prior.hash
            || h.block_hash().to_string() != anchor.hash
            || (height == prior.height && hash != prior.hash)
        {
            return Err(Failure::Protocol(crate::basicswap::Error(
                "LTC source reorg",
            )));
        }
    }
    Ok((
        source,
        LtcAnchor {
            height,
            hash,
            source: source_id,
        },
        mtp,
    ))
}
pub(super) fn decimal(value: &str) -> Result<u64> {
    if value.is_empty()
        || value.len() > 20
        || (value.len() > 1 && value.starts_with('0'))
        || !value.bytes().all(|v| v.is_ascii_digit())
    {
        return Err(Failure::Encoding);
    }
    value.parse().map_err(|_| Failure::Encoding)
}
pub(super) fn bounded_hex(value: &str, maximum: usize) -> Result<Vec<u8>> {
    if value.is_empty()
        || value.len() > maximum * 2
        || !value.len().is_multiple_of(2)
        || !value
            .bytes()
            .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v))
    {
        return Err(Failure::Encoding);
    }
    hex::decode(value).map_err(|_| Failure::Encoding)
}
pub(super) fn header(raw: &str) -> Result<bitcoin::block::Header> {
    let raw = bounded_hex(raw, 80)?;
    if raw.len() != 80 {
        return Err(Failure::Encoding);
    }
    bitcoin::consensus::deserialize(&raw).map_err(|_| Failure::Encoding)
}
pub(super) fn headers(raw: &[RawHeader], last: u64) -> Result<(bitcoin::block::Header, u64)> {
    if raw.len() != 11 || last < 10 {
        return Err(Failure::Encoding);
    }
    let mut previous = None;
    let mut times = Vec::new();
    for (offset, item) in raw.iter().enumerate() {
        if decimal(&item.height)? != last - 10 + offset as u64 {
            return Err(Failure::Identity);
        }
        let h = header(&item.hex)?;
        if previous
            .as_ref()
            .is_some_and(|p: &bitcoin::block::Header| h.prev_blockhash != p.block_hash())
        {
            return Err(Failure::Identity);
        }
        times.push(u64::from(h.time));
        previous = Some(h);
    }
    times.sort_unstable();
    Ok((previous.ok_or(Failure::Identity)?, times[5]))
}
pub(super) fn source_transaction(tx: &LtcTransaction) -> Result<bitcoin::Transaction> {
    let raw = bounded_hex(&tx.transaction_hex, 100_000)?;
    let tx: bitcoin::Transaction =
        bitcoin::consensus::deserialize(&raw).map_err(|_| Failure::Encoding)?;
    if bitcoin::consensus::serialize(&tx) != raw {
        return Err(Failure::Encoding);
    }
    Ok(tx)
}
pub(super) fn raw_transaction(
    raw: &RawTransaction,
    tip_height: u64,
    parent: bool,
) -> Result<LtcTransaction> {
    use bitcoin::hashes::{sha256d, Hash};
    use std::str::FromStr;
    let bytes = bounded_hex(&raw.raw, 100_000)?;
    let tx: bitcoin::Transaction =
        bitcoin::consensus::deserialize(&bytes).map_err(|_| Failure::Encoding)?;
    if bitcoin::consensus::serialize(&tx) != bytes
        || tx.compute_txid().to_string() != raw.transaction
    {
        return Err(Failure::Identity);
    }
    let (height, block, mtp) = if let Some(inclusion) = &raw.inclusion {
        let height = decimal(&inclusion.height)?;
        if height == 0 || height > tip_height || inclusion.merkle.len() > 32 {
            return Err(Failure::Identity);
        }
        let h = header(&inclusion.header)?;
        if h.block_hash().to_string() != inclusion.block_hash {
            return Err(Failure::Identity);
        }
        let mut merkle = tx.compute_txid().to_byte_array();
        let mut position = decimal(&inclusion.position)?;
        for sibling in &inclusion.merkle {
            let sibling = bitcoin::TxMerkleNode::from_str(sibling)
                .map_err(|_| Failure::Encoding)?
                .to_byte_array();
            let mut pair = [0u8; 64];
            if position & 1 == 0 {
                pair[..32].copy_from_slice(&merkle);
                pair[32..].copy_from_slice(&sibling);
            } else {
                pair[..32].copy_from_slice(&sibling);
                pair[32..].copy_from_slice(&merkle);
            }
            merkle = sha256d::Hash::hash(&pair).to_byte_array();
            position >>= 1;
        }
        if position != 0 || merkle != h.merkle_root.to_byte_array() {
            return Err(Failure::Identity);
        }
        let mtp = if parent {
            let (previous, mtp) = headers(
                &raw.birth_previous_headers,
                height.checked_sub(1).ok_or(Failure::Clock)?,
            )?;
            if h.prev_blockhash != previous.block_hash() {
                return Err(Failure::Identity);
            }
            Some(mtp.to_string())
        } else {
            if !raw.birth_previous_headers.is_empty() {
                return Err(Failure::Identity);
            }
            None
        };
        (
            Some(height.to_string()),
            Some(inclusion.block_hash.clone()),
            mtp,
        )
    } else {
        if !raw.birth_previous_headers.is_empty() {
            return Err(Failure::Identity);
        }
        (None, None, None)
    };
    Ok(LtcTransaction {
        transaction_hex: raw.raw.clone(),
        block_height: height,
        block_hash32: block,
        previous_median_time: mtp,
        unspent: false,
    })
}
pub(super) fn positive_unspent(
    raw: &RawUnspent,
    parent: &bitcoin::Transaction,
    index: u32,
) -> Result<bool> {
    let output = parent.output.get(index as usize).ok_or(Failure::Identity)?;
    if raw.script_pubkey != hex::encode(output.script_pubkey.as_bytes()) || raw.rows.len() > 64 {
        return Err(Failure::Identity);
    }
    let mut found = false;
    let mut seen = std::collections::BTreeSet::new();
    for row in &raw.rows {
        let transaction = owner_keys::hex32(&row.transaction).map_err(Failure::Protocol)?;
        let vout = decimal(&row.index)?;
        let value = decimal(&row.value)?;
        let _height = decimal(&row.height)?;
        if !seen.insert((transaction, vout)) {
            return Err(Failure::Identity);
        }
        if row.transaction == parent.compute_txid().to_string() && vout == u64::from(index) {
            if found || value != output.value.to_sat() {
                return Err(Failure::Identity);
            }
            found = true;
        }
    }
    Ok(found)
}
pub(super) fn confirmed(tx: &LtcTransaction, tip: &LtcTip, minimum: u64) -> Result<(u64, u64)> {
    let height = decimal(tx.block_height.as_ref().ok_or(Failure::Reserved)?)?;
    let hash = owner_keys::hex32(tx.block_hash32.as_ref().ok_or(Failure::Reserved)?)
        .map_err(Failure::Protocol)?;
    let mtp = tx
        .previous_median_time
        .as_ref()
        .map(|v| decimal(v))
        .transpose()?
        .unwrap_or(0);
    let top = decimal(&tip.height)?;
    if hash == [0; 32]
        || height == 0
        || height > top
        || top - height + 1 < minimum
        || mtp > decimal(&tip.median_time)?
    {
        return Err(Failure::Clock);
    }
    Ok((height, mtp))
}
pub(super) fn csv_seconds(sequence: bitcoin::Sequence) -> Result<u64> {
    let raw = sequence.to_consensus_u32();
    if raw & (1 << 22) == 0 || raw & !((1 << 22) | 0xffff) != 0 {
        return Err(Failure::Identity);
    }
    u64::from(raw & 0xffff)
        .checked_mul(512)
        .ok_or(Failure::Clock)
}
