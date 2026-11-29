//! Recognized chain families. Selection alone grants no protocol or spending authority.
use super::{Error, Result};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UtxoAsset { Bitcoin, Litecoin }
impl UtxoAsset {
    pub const fn coin_id(self) -> u64 { match self { Self::Bitcoin => 2, Self::Litecoin => 3 } }
    pub const fn symbol(self) -> &'static str { match self { Self::Bitcoin => "btc", Self::Litecoin => "ltc" } }
    /// Stock BasicSwap chainparams `min_amount` (0.001 coin). An offer total must be strictly greater.
    /// Mirrored in packages/core/src/swaps/basicswap/offer-amount-limits.ts; change both together.
    pub const fn min_offer_atoms(self) -> u64 { 100_000 }
    pub const fn max_money(self) -> u64 { match self { Self::Bitcoin => 21_000_000 * 100_000_000, Self::Litecoin => 84_000_000 * 100_000_000 } }
    pub const fn block_seconds(self) -> u64 { match self { Self::Bitcoin => 600, Self::Litecoin => 150 } }
    pub const fn bip44_coin_type(self) -> u32 { match self { Self::Bitcoin => 0, Self::Litecoin => 2 } }
    pub const fn from_coin_id(value: u64) -> Option<Self> { match value { 2 => Some(Self::Bitcoin), 3 => Some(Self::Litecoin), _ => None } }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PrivacyAsset { Monero, Wownero }
impl PrivacyAsset {
    pub const fn coin_id(self) -> u64 { match self { Self::Monero => 6, Self::Wownero => 9 } }
    pub const fn symbol(self) -> &'static str { match self { Self::Monero => "xmr", Self::Wownero => "wow" } }
    pub const fn decimals(self) -> u32 { match self { Self::Monero => 12, Self::Wownero => 11 } }
    /// Stock BasicSwap chainparams `min_amount` (0.001 coin). An offer total must be strictly greater.
    /// The atomic value follows the coin's decimals: 0.001 XMR is ten times as many atoms as 0.001 WOW.
    pub const fn min_offer_atoms(self) -> u64 { match self { Self::Monero => 1_000_000_000, Self::Wownero => 100_000_000 } }
    pub const fn ring_len(self) -> usize { match self { Self::Monero => 16, Self::Wownero => 22 } }
    pub const fn block_seconds(self) -> u64 { match self { Self::Monero => 120, Self::Wownero => 300 } }
    pub const fn from_coin_id(value: u64) -> Option<Self> { match value { 6 => Some(Self::Monero), 9 => Some(Self::Wownero), _ => None } }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChainPair { pub utxo: UtxoAsset, pub privacy: PrivacyAsset }
impl Default for ChainPair {
    fn default() -> Self { Self::LTC_WOW }
}
impl ChainPair {
    pub const LTC_WOW: Self = Self { utxo: UtxoAsset::Litecoin, privacy: PrivacyAsset::Wownero };
    pub const fn new(utxo: UtxoAsset, privacy: PrivacyAsset) -> Self { Self { utxo, privacy } }
    pub const fn is_legacy(self) -> bool { matches!(self.utxo, UtxoAsset::Litecoin) && matches!(self.privacy, PrivacyAsset::Wownero) }
    pub const fn offer_ids(self, utxo_first: bool) -> (u64, u64) {
        if utxo_first { (self.utxo.coin_id(), self.privacy.coin_id()) } else { (self.privacy.coin_id(), self.utxo.coin_id()) }
    }
    pub fn from_offer_ids(from: u64, to: u64) -> Result<(Self, bool)> {
        if let (Some(utxo), Some(privacy)) = (UtxoAsset::from_coin_id(from), PrivacyAsset::from_coin_id(to)) {
            return Ok((Self { utxo, privacy }, true));
        }
        if let (Some(privacy), Some(utxo)) = (PrivacyAsset::from_coin_id(from), UtxoAsset::from_coin_id(to)) {
            return Ok((Self { utxo, privacy }, false));
        }
        Err(Error("swap pair must contain one recognized UTXO and privacy asset"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recognized_offer_pairs_roundtrip_and_reject_same_family_or_unknown_coins() {
        for utxo in [UtxoAsset::Bitcoin, UtxoAsset::Litecoin] {
            for privacy in [PrivacyAsset::Monero, PrivacyAsset::Wownero] {
                let pair = ChainPair::new(utxo, privacy);
                for first in [true, false] {
                    let (from, to) = pair.offer_ids(first);
                    assert_eq!(ChainPair::from_offer_ids(from, to).unwrap(), (pair, first));
                }
            }
        }
        for (from, to) in [(2,3),(6,9),(2,2),(0,9),(3,100)] { assert!(ChainPair::from_offer_ids(from,to).is_err()); }
    }
    #[test]
    #[cfg(feature = "basicswap-negotiation")]
    fn directions_preserve_legacy_tags_and_roundtrip_each_pair_and_offer_order() {
        use crate::basicswap::negotiation::Direction;
        assert_eq!(Direction::LtcForWow.tag(), 1);
        assert_eq!(Direction::WowForLtc.tag(), 2);
        let mut tags = std::collections::HashSet::new();
        for utxo in [UtxoAsset::Bitcoin, UtxoAsset::Litecoin] {
            for privacy in [PrivacyAsset::Monero, PrivacyAsset::Wownero] {
                let pair = ChainPair::new(utxo, privacy);
                for first in [true, false] {
                    let (from, to) = pair.offer_ids(first);
                    let direction = Direction::from_offer_ids(from, to).unwrap();
                    assert!(tags.insert(direction.tag()));
                    assert_eq!(direction.pair(), pair);
                    assert_eq!(direction.utxo_first(), first);
                    assert_eq!(Direction::from_tag(direction.tag()), Some(direction));
                    assert_eq!(Direction::from_name(direction.name()), Some(direction));
                }
            }
        }
        assert!(Direction::from_tag(0).is_none());
        assert!(Direction::from_tag(u8::MAX).is_none());
        assert!(Direction::from_name("btc-for-btc").is_none());
    }
    #[test]
    fn legacy_pair_and_chain_units_stay_explicit() {
        assert!(ChainPair::default().is_legacy());
        assert!(UtxoAsset::Bitcoin.max_money() < UtxoAsset::Litecoin.max_money());
        assert_ne!(UtxoAsset::Bitcoin.bip44_coin_type(), UtxoAsset::Litecoin.bip44_coin_type());
        assert_ne!(PrivacyAsset::Monero.decimals(), PrivacyAsset::Wownero.decimals());
        assert_ne!(PrivacyAsset::Monero.ring_len(), PrivacyAsset::Wownero.ring_len());
    }
}
