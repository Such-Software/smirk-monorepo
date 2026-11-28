//! Authenticated, bounded recovery snapshots of one eigenswap. The outer
//! identifiers select a wallet and swap. Authentication covers both of them.
use crate::{
    keys::SwapId,
    machine::{Progress, State, SwapRecord},
    persist::{decode_record, decode_state, encode_record, encode_state},
};
use chacha20poly1305::{
    aead::{AeadInPlace, KeyInit},
    XChaCha20Poly1305, XNonce,
};
use rand_core::CryptoRngCore;
use zeroize::Zeroizing;

const MAGIC: &[u8; 8] = b"SMIRKEI1";
const HEADER: usize = 8 + 32 + 16;
const NONCE: usize = 24;
const MAX_COMPONENT: usize = 2 * 1024 * 1024;
/// Bounds include the two individually bounded record and state encodings.
pub const MAX_ARCHIVE: usize = HEADER + NONCE + 16 + 4 + 2 * MAX_COMPONENT;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum CheckpointError {
    #[error("eigenswap checkpoint size or format is invalid")]
    Format,
    #[error("eigenswap checkpoint belongs to a different wallet or swap")]
    Scope,
    #[error("eigenswap checkpoint authentication failed")]
    Authentication,
    #[error("eigenswap checkpoint record or state is invalid")]
    Record,
    #[error("eigenswap checkpoint randomness is unavailable")]
    Entropy,
}

/// Derive the wallet fingerprint and the dedicated key for one swap. Only
/// that derived key is needed to inspect an archive in the desktop process.
#[must_use]
pub fn wallet_key(seed: &[u8; 64], swap: &SwapId) -> ([u8; 32], Zeroizing<[u8; 32]>) {
    use hkdf::Hkdf;
    use sha2::{Digest, Sha256};
    let wallet: [u8; 32] = Sha256::digest(Sha256::digest(seed)).into();
    let mut key = Zeroizing::new([0; 32]);
    let hk = Hkdf::<Sha256>::new(Some(&wallet), seed);
    hk.expand_multi_info(
        &[b"Smirk/eigenswap/checkpoint/v1\0", swap.as_bytes()],
        key.as_mut(),
    )
    .expect("fixed-size HKDF output");
    (wallet, key)
}

/// Create a recovery snapshot under a wallet-derived per-swap key. The
/// persisted state is validated against the record before export.
pub fn seal(
    wallet: &[u8; 32],
    key: &[u8; 32],
    record: &SwapRecord,
    state: &State,
    progress: &Progress,
    rng: &mut impl CryptoRngCore,
) -> Result<Vec<u8>, CheckpointError> {
    let record_bytes = encode_record(record);
    let state_bytes = encode_state(state, progress);
    if record_bytes.len() > MAX_COMPONENT || state_bytes.len() > MAX_COMPONENT {
        return Err(CheckpointError::Format);
    }
    decode_state(&state_bytes, record).map_err(|_| CheckpointError::Record)?;
    let mut archive =
        Vec::with_capacity(HEADER + NONCE + 16 + 4 + record_bytes.len() + state_bytes.len());
    archive.extend_from_slice(MAGIC);
    archive.extend_from_slice(wallet);
    archive.extend_from_slice(record.swap_id().as_bytes());
    let mut nonce = [0; NONCE];
    rng.try_fill_bytes(&mut nonce)
        .map_err(|_| CheckpointError::Entropy)?;
    let mut body = Zeroizing::new(Vec::with_capacity(
        4 + record_bytes.len() + state_bytes.len() + 16,
    ));
    body.extend_from_slice(&(record_bytes.len() as u32).to_be_bytes());
    body.extend_from_slice(&record_bytes);
    body.extend_from_slice(&state_bytes);
    XChaCha20Poly1305::new(key.into())
        .encrypt_in_place(&XNonce::from(nonce), &archive, &mut *body)
        .map_err(|_| CheckpointError::Authentication)?;
    archive.extend_from_slice(&nonce);
    archive.extend_from_slice(&body);
    Ok(archive)
}

/// Restore only after authenticating the caller's independently selected
/// scope. No unencrypted record or state leaves the native engine.
pub fn open(
    wallet: &[u8; 32],
    swap_id: &SwapId,
    key: &[u8; 32],
    archive: &[u8],
) -> Result<(SwapRecord, State, Progress), CheckpointError> {
    if !(HEADER + NONCE + 16 + 4..=MAX_ARCHIVE).contains(&archive.len()) || &archive[..8] != MAGIC {
        return Err(CheckpointError::Format);
    }
    if &archive[8..40] != wallet || &archive[40..HEADER] != swap_id.as_bytes() {
        return Err(CheckpointError::Scope);
    }
    let nonce: [u8; NONCE] = archive[HEADER..HEADER + NONCE]
        .try_into()
        .map_err(|_| CheckpointError::Format)?;
    let mut body = Zeroizing::new(archive[HEADER + NONCE..].to_vec());
    XChaCha20Poly1305::new(key.into())
        .decrypt_in_place(&XNonce::from(nonce), &archive[..HEADER], &mut *body)
        .map_err(|_| CheckpointError::Authentication)?;
    let size =
        u32::from_be_bytes(body[..4].try_into().map_err(|_| CheckpointError::Format)?) as usize;
    let end = 4 + size.min(MAX_COMPONENT);
    if size > MAX_COMPONENT || end > body.len() || body.len() - end > MAX_COMPONENT {
        return Err(CheckpointError::Format);
    }
    let record = decode_record(&body[4..end]).map_err(|_| CheckpointError::Record)?;
    if record.swap_id() != swap_id {
        return Err(CheckpointError::Scope);
    }
    let (state, progress) =
        decode_state(&body[end..], &record).map_err(|_| CheckpointError::Record)?;
    Ok((record, state, progress))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::machine::tests::record;
    use rand_chacha::{rand_core::SeedableRng, ChaCha20Rng};

    /// Run explicitly after a reviewed wire-format change. The input is the
    /// deterministic local test wallet and maker produced by machine::tests.
    #[test]
    #[ignore = "regenerates the synthetic desktop import vector"]
    fn regenerate_synthetic_checkpoint() {
        let (_, record) = record("0");
        let (wallet, key) = wallet_key(&[0x38; 64], record.swap_id());
        let bytes = seal(
            &wallet,
            &key,
            &record,
            &State::BtcLocked,
            &Progress::default(),
            &mut ChaCha20Rng::from_seed([5; 32]),
        )
        .unwrap();
        std::fs::write(
            concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/tests/vectors/_codec/taker-checkpoint-v1.bin"
            ),
            bytes,
        )
        .unwrap();
    }

    #[test]
    fn authenticated_round_trip_refuses_wrong_wallet_swap_key_and_damaged_bytes() {
        let (_, original) = record("0");
        let wallet = [0x16; 32];
        let key = [0x32; 32];
        let state = State::LockSigned {
            broadcast_started: true,
        };
        let progress = Progress::default();
        let bytes = seal(
            &wallet,
            &key,
            &original,
            &state,
            &progress,
            &mut ChaCha20Rng::from_seed([5; 32]),
        )
        .unwrap();
        let (restored, restored_state, restored_progress) =
            open(&wallet, original.swap_id(), &key, &bytes).unwrap();
        assert!(encode_record(&restored).as_slice() == encode_record(&original).as_slice());
        assert!(
            encode_state(&restored_state, &restored_progress).as_slice()
                == encode_state(&state, &progress).as_slice()
        );
        assert!(open(&[0; 32], original.swap_id(), &key, &bytes).is_err());
        assert!(open(&wallet, &SwapId::from_bytes([1; 16]), &key, &bytes).is_err());
        assert!(open(&wallet, original.swap_id(), &[0; 32], &bytes).is_err());
        assert!(open(&wallet, original.swap_id(), &key, &bytes[..bytes.len() - 1]).is_err());
        let mut corrupt = bytes;
        corrupt[HEADER + NONCE + 1] ^= 1;
        assert!(open(&wallet, original.swap_id(), &key, &corrupt).is_err());
    }
}
