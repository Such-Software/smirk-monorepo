//! Authenticated maker setup records. Keys remain native, outside command output.
use chacha20poly1305::{
    aead::{AeadInPlace, KeyInit},
    XChaCha20Poly1305, XNonce,
};
use eigenswap_core::keys::SwapId;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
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

fn header(wallet_hex: &str, id: &SwapId) -> Result<[u8; HEADER_LEN], ArchiveError> {
    let wallet =
        eigenswap_regtest::hex::decode_array::<32>(wallet_hex).ok_or(ArchiveError::Format)?;
    let mut header = [0; HEADER_LEN];
    header[..8].copy_from_slice(MAGIC);
    header[8..40].copy_from_slice(&wallet);
    header[40..].copy_from_slice(id.as_bytes());
    Ok(header)
}

pub(crate) fn seal(
    wallet: &str,
    id: &SwapId,
    key: &[u8; 32],
    record: &Record,
) -> Result<Vec<u8>, ArchiveError> {
    let header = header(wallet, id)?;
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

pub(crate) fn open(
    wallet: &str,
    id: &SwapId,
    key: &[u8; 32],
    archive: &[u8],
) -> Result<Record, ArchiveError> {
    let header = header(wallet, id)?;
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
