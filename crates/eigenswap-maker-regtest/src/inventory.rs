//! Fixed-price intake and fail-closed custody reservations. The wallet
//! observer supplies a fresh unlocked balance before each reservation.
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

use eigenswap_core::{
    keys::SwapId,
    wire::setup::{NetworkPair, SpotPriceError, SpotPriceRequest},
};
use eigenswap_regtest::store::{self, DataDirLock, StoreError};
use libp2p::PeerId;
use serde::{Deserialize, Serialize};

const MAX_RESERVATIONS: usize = 4096;
const MAX_BOOK_BYTES: u64 = 2 * 1024 * 1024;
const SWEEP_RESERVE_PICONERO: u64 = 3_000_000_000;
const PICONERO_PER_XMR: u128 = 1_000_000_000_000;

#[derive(Clone, Copy, Debug)]
pub struct PricePolicy {
    pub sat_per_xmr: u64,
    pub minimum_sat: u64,
    pub maximum_sat: u64,
}

impl PricePolicy {
    pub fn price(self, request: &SpotPriceRequest) -> Result<u64, SpotPriceError> {
        let network = NetworkPair {
            bitcoin: "Regtest".into(),
            monero: "Mainnet".into(),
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
}

impl Reservation {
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
            })
        {
            return Err(InventoryError::Corrupt);
        }
        Ok(book)
    }

    fn write(&self, book: &Book) -> Result<(), InventoryError> {
        let value = serde_json::to_value(book).map_err(|_| InventoryError::Corrupt)?;
        store::write_json(&self.book, &value)?;
        Ok(())
    }

    pub fn reservation(&self, id: &SwapId) -> Result<Option<Reservation>, InventoryError> {
        Ok(self.read()?.orders.remove(&id_text(id)))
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
        let mut book = self.read()?;
        let id = id_text(id);
        let order = Reservation {
            peer: peer.to_string(),
            message0_sha256: eigenswap_regtest::hex::encode(&message0_sha256),
            btc_sat,
            xmr_piconero,
            stage: ReservationStage::Setup,
        };
        if let Some(existing) = book.orders.get(&id) {
            return if existing == &order {
                Ok(existing.clone())
            } else {
                Err(InventoryError::ConflictingSwap)
            };
        }
        let used = book
            .orders
            .values()
            .try_fold(0_u64, |sum, row| sum.checked_add(row.liability()?));
        let remaining = used.and_then(|used| fresh_unlocked_piconero.checked_sub(used));
        if btc_sat == 0
            || xmr_piconero == 0
            || book.orders.len() >= MAX_RESERVATIONS
            || !matches!((remaining, order.liability()), (Some(available), Some(cost)) if cost <= available)
        {
            return Err(InventoryError::Unavailable);
        }
        book.orders.insert(id, order.clone());
        self.write(&book)?;
        Ok(order)
    }

    /// Advance only after writing the independently recoverable setup state,
    /// before acknowledging persistence on the wire.
    pub fn commit(&mut self, id: &SwapId, peer: &PeerId) -> Result<(), InventoryError> {
        let mut book = self.read()?;
        let order = book
            .orders
            .get_mut(&id_text(id))
            .ok_or(InventoryError::InvalidTransition)?;
        if order.peer != peer.to_string() {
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
