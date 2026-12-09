//! Fixed-price intake and fail-closed custody reservations. The wallet
//! observer supplies a fresh unlocked balance before each reservation.
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

use eigenswap_core::{
    bitcoin::lock::CheckedLock,
    keys::SwapId,
    params::{SwapNetwork, MAX_LOCK_INPUTS},
    wire::setup::{NetworkPair, SpotPriceError, SpotPriceRequest},
};
use eigenswap_regtest::store::{self, DataDirLock, StoreError};
use libp2p::PeerId;
use serde::{Deserialize, Serialize};

const MAX_RESERVATIONS: usize = 4096;
const MAX_BOOK_BYTES: u64 = 16 * 1024 * 1024;
pub(crate) const SWEEP_RESERVE_PICONERO: u64 = 3_000_000_000;
const PICONERO_PER_XMR: u128 = 1_000_000_000_000;

#[derive(Clone, Copy, Debug)]
pub struct PricePolicy {
    pub network: SwapNetwork,
    pub sat_per_xmr: u64,
    pub minimum_sat: u64,
    pub maximum_sat: u64,
}

impl PricePolicy {
    pub fn price(self, request: &SpotPriceRequest) -> Result<u64, SpotPriceError> {
        let network = NetworkPair {
            bitcoin: self.network.profile().bitcoin_wire_name.into(),
            monero: self.network.profile().monero.wire_name().into(),
        };
        if request.blockchain_network != network {
            return Err(SpotPriceError::BlockchainNetworkMismatch {
                cli: request.blockchain_network.clone(),
                asb: network,
            });
        }
        if self.minimum_sat == 0 || self.minimum_sat > self.maximum_sat || self.sat_per_xmr == 0 {
            return Err(SpotPriceError::Other);
        }
        if request.btc < self.minimum_sat {
            return Err(SpotPriceError::AmountBelowMinimum {
                min: self.minimum_sat,
                buy: request.btc,
            });
        }
        if request.btc > self.maximum_sat {
            return Err(SpotPriceError::AmountAboveMaximum {
                max: self.maximum_sat,
                buy: request.btc,
            });
        }
        u64::try_from(u128::from(request.btc) * PICONERO_PER_XMR / u128::from(self.sat_per_xmr))
            .ok()
            .filter(|amount| *amount > 0)
            .ok_or(SpotPriceError::Other)
    }
}

#[derive(Debug, thiserror::Error)]
pub enum InventoryError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("maker reservation book could not be read: {0}")]
    Io(#[from] std::io::Error),
    #[error("maker reservation book is malformed or belongs to another wallet")]
    Corrupt,
    #[error("the swap identifier is already assigned")]
    ConflictingSwap,
    #[error("the reservation cannot be advanced or released in its current state")]
    InvalidTransition,
    #[error("the maker's unlocked XMR cannot cover this order and existing reservations")]
    Unavailable,
    #[error("a Bitcoin input or lock transaction is already reserved by another order")]
    ConflictingFunding,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ReservationStage {
    Setup,
    Committed,
    Aborted,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Reservation {
    pub peer: String,
    pub message0_sha256: String,
    pub btc_sat: u64,
    pub xmr_piconero: u64,
    pub stage: ReservationStage,
    funding: Option<FundingClaim>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct FundingClaim {
    pub(crate) lock_txid: String,
    pub(crate) inputs: BTreeSet<(String, u32)>,
}

impl FundingClaim {
    fn valid(&self) -> bool {
        is_lower_hex(&self.lock_txid, 64)
            && (1..=MAX_LOCK_INPUTS).contains(&self.inputs.len())
            && self.inputs.iter().all(|(txid, _)| is_lower_hex(txid, 64))
    }
}

impl Reservation {
    fn matches_setup(&self, proposed: &Self) -> bool {
        self.stage == ReservationStage::Setup
            && self.peer == proposed.peer
            && self.message0_sha256 == proposed.message0_sha256
            && self.btc_sat == proposed.btc_sat
            && self.xmr_piconero == proposed.xmr_piconero
    }

    pub fn lock_txid(&self) -> Option<&str> {
        self.funding.as_ref().map(|claim| claim.lock_txid.as_str())
    }

    fn liability(&self) -> Option<u64> {
        if self.stage == ReservationStage::Aborted {
            return Some(0);
        }
        self.xmr_piconero.checked_add(SWEEP_RESERVE_PICONERO)
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Book {
    version: u8,
    wallet_id: String,
    orders: BTreeMap<String, Reservation>,
}

#[derive(Debug)]
pub struct Inventory {
    book: PathBuf,
    wallet_id: String,
    _owner: DataDirLock,
}

fn id_text(id: &SwapId) -> String {
    id.as_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn is_lower_hex(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

impl Inventory {
    /// Acquire single process ownership of a private maker data directory.
    pub fn open(directory: &Path, wallet_id: &str) -> Result<Self, InventoryError> {
        if !is_lower_hex(wallet_id, 64) {
            return Err(InventoryError::Corrupt);
        }
        store::create_private_dir(directory)?;
        let owner = DataDirLock::acquire(directory)?;
        let inventory = Self {
            book: directory.join("reservations.json"),
            wallet_id: wallet_id.into(),
            _owner: owner,
        };
        match inventory.book.try_exists()? {
            true => {
                inventory.read()?;
            }
            false => inventory.write(&Book {
                version: 1,
                wallet_id: wallet_id.into(),
                orders: BTreeMap::new(),
            })?,
        }
        Ok(inventory)
    }

    fn read(&self) -> Result<Book, InventoryError> {
        if self.book.metadata()?.len() > MAX_BOOK_BYTES {
            return Err(InventoryError::Corrupt);
        }
        let book: Book = serde_json::from_value(store::read_json(&self.book)?)
            .map_err(|_| InventoryError::Corrupt)?;
        if book.version != 1
            || book.wallet_id != self.wallet_id
            || book.orders.len() > MAX_RESERVATIONS
            || book.orders.iter().any(|(id, order)| {
                !is_lower_hex(id, 32)
                    || order.peer.parse::<PeerId>().is_err()
                    || !is_lower_hex(&order.message0_sha256, 64)
                    || order.btc_sat == 0
                    || order.xmr_piconero == 0
                    || order.liability().is_none()
                    || order.funding.as_ref().is_some_and(|claim| !claim.valid())
                    || (order.stage == ReservationStage::Committed && order.funding.is_none())
            })
        {
            return Err(InventoryError::Corrupt);
        }
        let mut txids = BTreeSet::new();
        let mut inputs = BTreeSet::new();
        for claim in book
            .orders
            .values()
            .filter(|order| order.stage != ReservationStage::Aborted)
            .filter_map(|order| order.funding.as_ref())
        {
            if !txids.insert(&claim.lock_txid)
                || claim.inputs.iter().any(|input| !inputs.insert(input))
            {
                return Err(InventoryError::Corrupt);
            }
        }
        Ok(book)
    }

    fn write(&self, book: &Book) -> Result<(), InventoryError> {
        let value = serde_json::to_value(book).map_err(|_| InventoryError::Corrupt)?;
        store::write_json(&self.book, &value)?;
        Ok(())
    }

    /// Recover the one counterparty authorized by a fixed-amount local offer.
    /// Unfinished setup has no acknowledged commitment and can be retired.
    pub(crate) fn recover_offer(&mut self) -> Result<Option<(SwapId, PeerId)>, InventoryError> {
        let mut active = None;
        for (encoded, row) in self.read()?.orders {
            if row.stage == ReservationStage::Aborted {
                continue;
            }
            let id = SwapId::from_bytes(
                eigenswap_regtest::hex::decode_array(&encoded).ok_or(InventoryError::Corrupt)?,
            );
            let peer = row.peer.parse().map_err(|_| InventoryError::Corrupt)?;
            if row.stage == ReservationStage::Setup && !self.archive_path(&id).try_exists()? {
                self.abort_setup(&id, &peer)?;
                continue;
            }
            if active.replace((id, peer)).is_some() {
                return Err(InventoryError::Corrupt);
            }
        }
        Ok(active)
    }

    pub fn reservation(&self, id: &SwapId) -> Result<Option<Reservation>, InventoryError> {
        Ok(self.read()?.orders.remove(&id_text(id)))
    }

    pub(crate) fn can_reserve(
        &self,
        xmr_piconero: u64,
        fresh_unlocked_piconero: u64,
    ) -> Result<bool, InventoryError> {
        Ok(Self::has_capacity(
            &self.read()?,
            xmr_piconero,
            fresh_unlocked_piconero,
        ))
    }

    fn has_capacity(book: &Book, xmr_piconero: u64, fresh_unlocked_piconero: u64) -> bool {
        let used = book
            .orders
            .values()
            .try_fold(0_u64, |sum, row| sum.checked_add(row.liability()?));
        let remaining = used.and_then(|used| fresh_unlocked_piconero.checked_sub(used));
        let cost = xmr_piconero.checked_add(SWEEP_RESERVE_PICONERO);
        book.orders.len() < MAX_RESERVATIONS
            && matches!((remaining, cost), (Some(available), Some(cost)) if cost <= available)
    }

    /// Reserves the agreed amounts for the authenticated peer. An exact retry
    /// in setup preserves the original reservation and consumes no second slot.
    pub fn reserve(
        &mut self,
        id: &SwapId,
        peer: &PeerId,
        message0_sha256: [u8; 32],
        btc_sat: u64,
        xmr_piconero: u64,
        fresh_unlocked_piconero: u64,
    ) -> Result<Reservation, InventoryError> {
        if self.archive_path(id).try_exists()? {
            return Err(InventoryError::ConflictingSwap);
        }
        let mut book = self.read()?;
        let id = id_text(id);
        let order = Reservation {
            peer: peer.to_string(),
            message0_sha256: eigenswap_regtest::hex::encode(&message0_sha256),
            btc_sat,
            xmr_piconero,
            stage: ReservationStage::Setup,
            funding: None,
        };
        if let Some(existing) = book.orders.get(&id) {
            return if existing.matches_setup(&order) {
                Ok(existing.clone())
            } else {
                Err(InventoryError::ConflictingSwap)
            };
        }
        if btc_sat == 0
            || xmr_piconero == 0
            || !Self::has_capacity(&book, xmr_piconero, fresh_unlocked_piconero)
        {
            return Err(InventoryError::Unavailable);
        }
        book.orders.insert(id, order.clone());
        self.write(&book)?;
        Ok(order)
    }

    /// Bind the exact verified lock and its inputs to the funded setup
    /// before signing Message3. Existing reservations survive restart.
    pub(crate) fn reserve_verified_funding(
        &mut self,
        id: &SwapId,
        reservation: &Reservation,
        lock: &CheckedLock,
    ) -> Result<(), InventoryError> {
        let claim = FundingClaim {
            lock_txid: lock.outpoint().txid.to_string(),
            inputs: lock
                .unsigned()
                .inputs
                .iter()
                .map(|input| {
                    (
                        input.previous_output.txid.to_string(),
                        input.previous_output.vout,
                    )
                })
                .collect(),
        };
        self.bind_funding(id, reservation, claim)
    }

    pub(crate) fn bind_funding(
        &mut self,
        id: &SwapId,
        reservation: &Reservation,
        claim: FundingClaim,
    ) -> Result<(), InventoryError> {
        let mut book = self.read()?;
        let id = id_text(id);
        let current = book
            .orders
            .get(&id)
            .ok_or(InventoryError::InvalidTransition)?;
        if !claim.valid() || !current.matches_setup(reservation) {
            return Err(InventoryError::InvalidTransition);
        }
        if let Some(existing) = &current.funding {
            return if existing == &claim {
                Ok(())
            } else {
                Err(InventoryError::ConflictingFunding)
            };
        }
        if book
            .orders
            .iter()
            .filter(|(other, order)| *other != &id && order.stage != ReservationStage::Aborted)
            .filter_map(|(_, order)| order.funding.as_ref())
            .any(|existing| {
                existing.lock_txid == claim.lock_txid || !existing.inputs.is_disjoint(&claim.inputs)
            })
        {
            return Err(InventoryError::ConflictingFunding);
        }
        book.orders
            .get_mut(&id)
            .ok_or(InventoryError::InvalidTransition)?
            .funding = Some(claim);
        self.write(&book)
    }

    pub(crate) fn archive_path(&self, id: &SwapId) -> PathBuf {
        self.book
            .with_file_name(format!("order-{}.smo", id_text(id)))
    }

    pub(crate) fn monero_effect_path(&self, id: &SwapId) -> PathBuf {
        self.book
            .with_file_name(format!("lock-{}.smo", id_text(id)))
    }

    pub(crate) fn bitcoin_effect_path(&self, id: &SwapId) -> PathBuf {
        self.book
            .with_file_name(format!("redeem-{}.smo", id_text(id)))
    }

    pub(crate) fn recovery_effect_path(&self, id: &SwapId) -> PathBuf {
        self.book
            .with_file_name(format!("cancel-{}.smo", id_text(id)))
    }

    pub(crate) fn wallet_id(&self) -> &str {
        &self.wallet_id
    }

    /// An authenticated checkpoint is inserted before the committed marker.
    /// Its presence alone prevents abort from freeing either reservation.
    pub(crate) fn archive_and_commit(
        &mut self,
        id: &SwapId,
        peer: &PeerId,
        lock_txid: &str,
        archive: &[u8],
    ) -> Result<(), InventoryError> {
        let record = self
            .reservation(id)?
            .ok_or(InventoryError::InvalidTransition)?;
        if record.peer != peer.to_string()
            || record.stage != ReservationStage::Setup
            || record.lock_txid() != Some(lock_txid)
            || self.archive_path(id).try_exists()?
        {
            return Err(InventoryError::InvalidTransition);
        }
        store::write_atomic(&self.archive_path(id), archive)?;
        self.commit(id, peer)
    }

    pub(crate) fn finish_recovered_commit(
        &mut self,
        id: &SwapId,
        peer: &PeerId,
    ) -> Result<(), InventoryError> {
        if !self.archive_path(id).try_exists()? {
            return Err(InventoryError::InvalidTransition);
        }
        self.commit(id, peer)
    }

    /// Advance only after writing the independently recoverable setup state,
    /// before acknowledging persistence on the wire.
    fn commit(&mut self, id: &SwapId, peer: &PeerId) -> Result<(), InventoryError> {
        let mut book = self.read()?;
        let order = book
            .orders
            .get_mut(&id_text(id))
            .ok_or(InventoryError::InvalidTransition)?;
        if order.peer != peer.to_string() || order.funding.is_none() {
            return Err(InventoryError::InvalidTransition);
        }
        match order.stage {
            ReservationStage::Setup => {}
            ReservationStage::Committed => return Ok(()),
            ReservationStage::Aborted => return Err(InventoryError::InvalidTransition),
        }
        order.stage = ReservationStage::Committed;
        self.write(&book)
    }

    /// Only call when the active setup definitively aborted before commit.
    /// After a restart, do not infer this condition from a disconnected peer.
    pub fn abort_setup(&mut self, id: &SwapId, peer: &PeerId) -> Result<(), InventoryError> {
        if self.archive_path(id).try_exists()? {
            return Err(InventoryError::InvalidTransition);
        }
        let mut book = self.read()?;
        let id = id_text(id);
        let order = book
            .orders
            .get_mut(&id)
            .ok_or(InventoryError::InvalidTransition)?;
        if order.peer != peer.to_string() || order.stage != ReservationStage::Setup {
            return Err(InventoryError::InvalidTransition);
        }
        order.stage = ReservationStage::Aborted;
        self.write(&book)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use libp2p::identity::Keypair;

    #[test]
    fn verified_bitcoin_inputs_stay_reserved_across_restart() {
        let dir = tempfile::tempdir().unwrap();
        let wallet_id = "0".repeat(64);
        let peer = Keypair::generate_ed25519().public().to_peer_id();
        let first = SwapId::from_bytes([1; 16]);
        let second = SwapId::from_bytes([2; 16]);
        let mut inventory = Inventory::open(dir.path(), &wallet_id).unwrap();
        let initial = inventory
            .reserve(&first, &peer, [1; 32], 1000, 1000, u64::MAX)
            .unwrap();
        let second_order = inventory
            .reserve(&second, &peer, [2; 32], 1000, 1000, u64::MAX)
            .unwrap();
        let claim = FundingClaim {
            lock_txid: "a".repeat(64),
            inputs: BTreeSet::from([("c".repeat(64), 3)]),
        };
        inventory
            .bind_funding(&first, &initial, claim.clone())
            .unwrap();
        inventory
            .bind_funding(&first, &initial, claim.clone())
            .unwrap();
        inventory.commit(&first, &peer).unwrap();
        drop(inventory);

        let mut inventory = Inventory::open(dir.path(), &wallet_id).unwrap();
        let prior = inventory.reservation(&first).unwrap().unwrap();
        assert_eq!(prior.lock_txid(), Some(claim.lock_txid.as_str()));
        assert_eq!(prior.stage, ReservationStage::Committed);
        assert!(matches!(
            inventory.abort_setup(&first, &peer),
            Err(InventoryError::InvalidTransition)
        ));
        let mut competing = claim;
        competing.lock_txid = "b".repeat(64);
        assert!(matches!(
            inventory.bind_funding(&second, &second_order, competing),
            Err(InventoryError::ConflictingFunding)
        ));
    }
}
