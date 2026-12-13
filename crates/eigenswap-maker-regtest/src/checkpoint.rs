//! Authenticated maker setup records. Keys remain native, outside command output.
use chacha20poly1305::{
    aead::{AeadInPlace, KeyInit},
    XChaCha20Poly1305, XNonce,
};
use eigenswap_core::keys::SwapId;
use rand_core::{OsRng, RngCore};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

const MAGIC: &[u8; 8] = b"SMIRKEM1";
const HEADER_LEN: usize = 8 + 32 + 16;
const NONCE_LEN: usize = 24;
pub(crate) const MAX_ARCHIVE: usize = 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum ArchiveError {
    #[error("the maker setup checkpoint is invalid or belongs to another wallet or order")]
    Format,
    #[error("the maker setup checkpoint could not be encrypted or authenticated")]
    Authentication,
}

#[derive(Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
#[serde(deny_unknown_fields)]
pub(crate) struct Record {
    // Checkpoints written before production hosting existed are always regtest.
    #[serde(default)]
    pub network: Option<String>,
    pub bitcoin: [u8; 32],
    pub spend: [u8; 32],
    pub view: [u8; 32],
    pub peer: String,
    pub message0: Vec<u8>,
    pub message4: Vec<u8>,
    pub redeem_address: String,
    pub punish_address: String,
    pub fee_sat_per_kvb: u64,
    pub redeem_multiplier: u64,
    pub lock_txid: String,
    pub lock_vout: u32,
    pub btc_sat: u64,
    pub xmr_piconero: u64,
}

fn header(
    magic: &[u8; 8],
    wallet_hex: &str,
    id: &SwapId,
) -> Result<[u8; HEADER_LEN], ArchiveError> {
    let wallet =
        eigenswap_regtest::hex::decode_array::<32>(wallet_hex).ok_or(ArchiveError::Format)?;
    let mut header = [0; HEADER_LEN];
    header[..8].copy_from_slice(magic);
    header[8..40].copy_from_slice(&wallet);
    header[40..].copy_from_slice(id.as_bytes());
    Ok(header)
}

fn seal_record<T: Serialize>(
    magic: &[u8; 8],
    wallet: &str,
    id: &SwapId,
    key: &[u8; 32],
    record: &T,
) -> Result<Vec<u8>, ArchiveError> {
    let header = header(magic, wallet, id)?;
    let mut nonce = [0; NONCE_LEN];
    OsRng
        .try_fill_bytes(&mut nonce)
        .map_err(|_| ArchiveError::Authentication)?;
    let mut content = Zeroizing::new(serde_json::to_vec(record).map_err(|_| ArchiveError::Format)?);
    if content.len() + HEADER_LEN + NONCE_LEN + 16 > MAX_ARCHIVE {
        return Err(ArchiveError::Format);
    }
    XChaCha20Poly1305::new(key.into())
        .encrypt_in_place(&XNonce::from(nonce), &header, &mut *content)
        .map_err(|_| ArchiveError::Authentication)?;
    let mut archive = header.to_vec();
    archive.extend_from_slice(&nonce);
    archive.extend_from_slice(&content);
    Ok(archive)
}

fn open_record<T: DeserializeOwned>(
    magic: &[u8; 8],
    wallet: &str,
    id: &SwapId,
    key: &[u8; 32],
    archive: &[u8],
) -> Result<T, ArchiveError> {
    let header = header(magic, wallet, id)?;
    if !(HEADER_LEN + NONCE_LEN + 16..=MAX_ARCHIVE).contains(&archive.len())
        || archive[..HEADER_LEN] != header
    {
        return Err(ArchiveError::Format);
    }
    let mut content = Zeroizing::new(archive[HEADER_LEN + NONCE_LEN..].to_vec());
    XChaCha20Poly1305::new(key.into())
        .decrypt_in_place(
            XNonce::from_slice(&archive[HEADER_LEN..HEADER_LEN + NONCE_LEN]),
            &header,
            &mut *content,
        )
        .map_err(|_| ArchiveError::Authentication)?;
    serde_json::from_slice(&content).map_err(|_| ArchiveError::Format)
}

pub(crate) fn seal(
    wallet: &str,
    id: &SwapId,
    key: &[u8; 32],
    record: &Record,
) -> Result<Vec<u8>, ArchiveError> {
    seal_record(MAGIC, wallet, id, key, record)
}

pub(crate) fn open(
    wallet: &str,
    id: &SwapId,
    key: &[u8; 32],
    archive: &[u8],
) -> Result<Record, ArchiveError> {
    open_record(MAGIC, wallet, id, key, archive)
}

#[derive(Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
#[serde(deny_unknown_fields)]
pub(crate) struct MoneroEffect {
    pub txid: [u8; 32],
    pub transaction: Vec<u8>,
    pub tx_key: [u8; 32],
    pub fee: u64,
}

const LOCK_EFFECT: &[u8; 8] = b"SMIRKEL1";

pub(crate) fn seal_monero(
    wallet: &str,
    id: &SwapId,
    key: &[u8; 32],
    record: &MoneroEffect,
) -> Result<Vec<u8>, ArchiveError> {
    seal_record(LOCK_EFFECT, wallet, id, key, record)
}

pub(crate) fn open_monero(
    wallet: &str,
    id: &SwapId,
    key: &[u8; 32],
    archive: &[u8],
) -> Result<MoneroEffect, ArchiveError> {
    open_record(LOCK_EFFECT, wallet, id, key, archive)
}

#[derive(Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
#[serde(deny_unknown_fields)]
pub(crate) struct BitcoinEffect {
    pub signature_request: Vec<u8>,
    pub transaction: Vec<u8>,
}

const REDEEM_EFFECT: &[u8; 8] = b"SMIRKER1";

pub(crate) fn seal_bitcoin(
    wallet: &str,
    id: &SwapId,
    key: &[u8; 32],
    record: &BitcoinEffect,
) -> Result<Vec<u8>, ArchiveError> {
    seal_record(REDEEM_EFFECT, wallet, id, key, record)
}

pub(crate) fn open_bitcoin(
    wallet: &str,
    id: &SwapId,
    key: &[u8; 32],
    archive: &[u8],
) -> Result<BitcoinEffect, ArchiveError> {
    open_record(REDEEM_EFFECT, wallet, id, key, archive)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RecoveryEffect {
    pub early: bool,
    pub transaction: Vec<u8>,
}

const RECOVERY_EFFECT: &[u8; 8] = b"SMIRKEC1";

pub(crate) fn seal_recovery(
    wallet: &str,
    id: &SwapId,
    key: &[u8; 32],
    record: &RecoveryEffect,
) -> Result<Vec<u8>, ArchiveError> {
    seal_record(RECOVERY_EFFECT, wallet, id, key, record)
}

pub(crate) fn open_recovery(
    wallet: &str,
    id: &SwapId,
    key: &[u8; 32],
    archive: &[u8],
) -> Result<RecoveryEffect, ArchiveError> {
    open_record(RECOVERY_EFFECT, wallet, id, key, archive)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SweepEffect {
    pub txid: [u8; 32],
    pub transaction: Vec<u8>,
}

const SWEEP_EFFECT: &[u8; 8] = b"SMIRKES1";

pub(crate) fn seal_sweep(
    wallet: &str,
    id: &SwapId,
    key: &[u8; 32],
    record: &SweepEffect,
) -> Result<Vec<u8>, ArchiveError> {
    seal_record(SWEEP_EFFECT, wallet, id, key, record)
}

pub(crate) fn open_sweep(
    wallet: &str,
    id: &SwapId,
    key: &[u8; 32],
    archive: &[u8],
) -> Result<SweepEffect, ArchiveError> {
    open_record(SWEEP_EFFECT, wallet, id, key, archive)
}
