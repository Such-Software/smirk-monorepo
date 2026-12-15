//! A portable execution snapshot. The public prefix has the same layout as
//! SMIRKEI1. Inside the AEAD are the sealed archive, sealed context, a u8 ring
//! count and (32-byte output key, sealed ring) pairs. Each variable-length
//! field starts with its length as a big-endian u32.

use eigenswap_core::{
    checkpoint::{open, open_context, open_sweep_ring, CheckpointError, MAX_ARCHIVE, MAX_CONTEXT},
    keys::SwapId,
    machine::State,
};
const HEADER: usize = 8 + 32 + 16;
const NONCE: usize = 24;
const MAX_RING_BYTES: usize = 16384;
pub(super) const MAX_RING_WIRE: usize = MAX_RING_BYTES + NONCE + 16;
use chacha20poly1305::{
    aead::{AeadInPlace, KeyInit},
    XChaCha20Poly1305, XNonce,
};
use rand_core::CryptoRngCore;
use std::io::Read;
use zeroize::Zeroizing;

const MAGIC: &[u8; 8] = b"SMIRKEI2";
const MAX_RINGS: usize = 4;
const TAG: usize = 16;
/// Limit untrusted file reads before decoding or allocating.
pub const MAX_EXECUTION_BACKUP: usize = MAX_ARCHIVE + 68 * 1024;

/// All fields except ring scopes are independently sealed by the execution journal.
/// Preserve these exact bytes together when restoring the journal.
#[derive(Clone, PartialEq, Eq)]
pub struct ExecutionBackup {
    pub archive: Vec<u8>,
    pub context: Vec<u8>,
    pub rings: Vec<([u8; 32], Vec<u8>)>,
}

impl ExecutionBackup {
    fn validate(
        &self,
        wallet: &[u8; 32],
        id: &SwapId,
        key: &[u8; 32],
    ) -> Result<(), CheckpointError> {
        if self.rings.len() > MAX_RINGS {
            return Err(CheckpointError::Format);
        }
        let (record, state, _) = open(wallet, id, key, &self.archive)?;
        // A recovery file must never authorize a first broadcast.
        if matches!(
            state,
            State::SetupDone
                | State::LockSigned {
                    broadcast_started: false
                }
        ) {
            return Err(CheckpointError::Record);
        }
        open_context(key, &self.archive, record.profile().monero, &self.context)?;
        for (index, (scope, sealed)) in self.rings.iter().enumerate() {
            if self.rings[..index].iter().any(|(other, _)| other == scope) {
                return Err(CheckpointError::Format);
            }
            open_sweep_ring(key, scope, sealed)?;
        }
        Ok(())
    }
}

fn backup_key(key: &[u8; 32], header: &[u8]) -> Zeroizing<[u8; 32]> {
    let mut derived = Zeroizing::new([0; 32]);
    hkdf::Hkdf::<sha2::Sha256>::new(Some(header), key)
        .expand(b"Smirk/eigenswap/execution-backup/v2", derived.as_mut())
        .expect("fixed HKDF size");
    derived
}

fn append(body: &mut Vec<u8>, bytes: &[u8]) -> Result<(), CheckpointError> {
    let size = u32::try_from(bytes.len()).map_err(|_| CheckpointError::Format)?;
    body.extend_from_slice(&size.to_be_bytes());
    body.extend_from_slice(bytes);
    Ok(())
}

fn encode(data: &ExecutionBackup) -> Result<Zeroizing<Vec<u8>>, CheckpointError> {
    let size = 4
        + data.archive.len()
        + 4
        + data.context.len()
        + 1
        + data
            .rings
            .iter()
            .map(|(_, v)| 32 + 4 + v.len())
            .sum::<usize>();
    if size > MAX_EXECUTION_BACKUP - HEADER - NONCE - TAG {
        return Err(CheckpointError::Format);
    }
    let mut body = Zeroizing::new(Vec::with_capacity(size + TAG));
    append(&mut body, &data.archive)?;
    append(&mut body, &data.context)?;
    body.push(u8::try_from(data.rings.len()).map_err(|_| CheckpointError::Format)?);
    for (scope, sealed) in &data.rings {
        body.extend_from_slice(scope);
        append(&mut body, sealed)?;
    }
    Ok(body)
}

/// Encrypt the entire execution snapshot, including the otherwise identifying ring scopes.
pub fn seal_execution_backup(
    wallet: &[u8; 32],
    id: &SwapId,
    key: &[u8; 32],
    data: &ExecutionBackup,
    rng: &mut impl CryptoRngCore,
) -> Result<Vec<u8>, CheckpointError> {
    data.validate(wallet, id, key)?;
    let mut body = encode(data)?;
    let mut nonce = [0; NONCE];
    rng.try_fill_bytes(&mut nonce)
        .map_err(|_| CheckpointError::Entropy)?;
    let mut bytes = Vec::with_capacity(HEADER + NONCE + body.len() + TAG);
    bytes.extend_from_slice(MAGIC);
    bytes.extend_from_slice(wallet);
    bytes.extend_from_slice(id.as_bytes());
    let secret = backup_key(key, &bytes);
    XChaCha20Poly1305::new((&*secret).into())
        .encrypt_in_place(&XNonce::from(nonce), &bytes, &mut *body)
        .map_err(|_| CheckpointError::Authentication)?;
    bytes.extend_from_slice(&nonce);
    bytes.extend_from_slice(&body);
    Ok(bytes)
}

fn fixed<const N: usize>(input: &mut &[u8]) -> Result<[u8; N], CheckpointError> {
    let mut bytes = [0; N];
    input
        .read_exact(&mut bytes)
        .map_err(|_| CheckpointError::Format)?;
    Ok(bytes)
}

fn component(input: &mut &[u8], max: usize) -> Result<Vec<u8>, CheckpointError> {
    let len = u32::from_be_bytes(fixed(input)?) as usize;
    if len > max || len > input.len() {
        return Err(CheckpointError::Format);
    }
    let (value, remaining) = input.split_at(len);
    *input = remaining;
    Ok(value.to_vec())
}

fn decode(mut input: &[u8]) -> Result<ExecutionBackup, CheckpointError> {
    let archive = component(&mut input, MAX_ARCHIVE)?;
    let context = component(&mut input, MAX_CONTEXT)?;
    let [count] = fixed(&mut input)?;
    if usize::from(count) > MAX_RINGS {
        return Err(CheckpointError::Format);
    }
    let mut rings = Vec::with_capacity(usize::from(count));
    for _ in 0..count {
        rings.push((fixed(&mut input)?, component(&mut input, MAX_RING_WIRE)?));
    }
    if !input.is_empty() {
        return Err(CheckpointError::Format);
    }
    Ok(ExecutionBackup {
        archive,
        context,
        rings,
    })
}

/// Authenticate both the envelope and each journal component. Authentication
/// cannot establish freshness. A caller must reconcile an older snapshot
/// against any existing journal and the chains before resuming execution.
pub fn open_execution_backup(
    wallet: &[u8; 32],
    id: &SwapId,
    key: &[u8; 32],
    bytes: &[u8],
) -> Result<ExecutionBackup, CheckpointError> {
    if !(HEADER + NONCE + TAG..=MAX_EXECUTION_BACKUP).contains(&bytes.len()) || &bytes[..8] != MAGIC
    {
        return Err(CheckpointError::Format);
    }
    if &bytes[8..40] != wallet || &bytes[40..HEADER] != id.as_bytes() {
        return Err(CheckpointError::Scope);
    }
    let header = &bytes[..HEADER];
    let mut input = &bytes[HEADER..];
    let nonce: [u8; NONCE] = fixed(&mut input)?;
    let secret = backup_key(key, header);
    let mut body = Zeroizing::new(input.to_vec());
    XChaCha20Poly1305::new((&*secret).into())
        .decrypt_in_place(&XNonce::from(nonce), header, &mut *body)
        .map_err(|_| CheckpointError::Authentication)?;
    let data = decode(&body)?;
    data.validate(wallet, id, key)?;
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use eigenswap_core::checkpoint::{
        seal, seal_context, seal_sweep_ring, wallet_key, ExecutionContext,
    };
    use rand_chacha::{rand_core::SeedableRng, ChaCha20Rng};
    use rand_core::RngCore;

    const SYNTHETIC: &[u8] = include_bytes!(
        "../../../../../crates/eigenswap-core/tests/vectors/_codec/taker-checkpoint-v1.bin"
    );

    struct Fixture {
        id: SwapId,
        wallet: [u8; 32],
        key: Zeroizing<[u8; 32]>,
        rng: ChaCha20Rng,
    }

    impl Fixture {
        fn new() -> Self {
            let id = SwapId::from_bytes(SYNTHETIC[40..HEADER].try_into().unwrap());
            let (wallet, key) = wallet_key(&[0x38; 64], &id);
            Self {
                id,
                wallet,
                key,
                rng: ChaCha20Rng::from_seed([7; 32]),
            }
        }

        fn data(&mut self, state: &State) -> ExecutionBackup {
            let (record, _, progress) = open(&self.wallet, &self.id, &self.key, SYNTHETIC).unwrap();
            let archive = seal(
                &self.wallet,
                &self.key,
                &record,
                state,
                &progress,
                &mut self.rng,
            )
            .unwrap();
            let network = record.profile().monero;
            let ctx = ExecutionContext {
                payout: record.joint_keys().lock_address(network),
                transport_secret: [0x42; 32].into(),
            };
            let context = seal_context(&self.key, &archive, network, &ctx, &mut self.rng).unwrap();
            ExecutionBackup {
                archive,
                context,
                rings: Vec::new(),
            }
        }

        fn pack(&mut self, data: &ExecutionBackup) -> Result<Vec<u8>, CheckpointError> {
            seal_execution_backup(&self.wallet, &self.id, &self.key, data, &mut self.rng)
        }

        fn unpack(&self, bytes: &[u8]) -> Result<ExecutionBackup, CheckpointError> {
            open_execution_backup(&self.wallet, &self.id, &self.key, bytes)
        }

        // Exercise inner validation even if a writer produced a valid outer tag.
        fn rejects(&mut self, data: &ExecutionBackup) {
            assert!(self.pack(data).is_err());
            let mut header = SYNTHETIC[..HEADER].to_vec();
            header[..8].copy_from_slice(MAGIC);
            let secret = backup_key(&self.key, &header);
            let mut body = encode(data).unwrap();
            let mut nonce = [0; NONCE];
            self.rng.try_fill_bytes(&mut nonce).unwrap();
            XChaCha20Poly1305::new((&*secret).into())
                .encrypt_in_place(&XNonce::from(nonce), &header, &mut *body)
                .unwrap();
            header.extend_from_slice(&nonce);
            header.extend_from_slice(&body);
            assert!(self.unpack(&header).is_err());
        }
    }

    #[test]
    fn round_trip_retains_the_exact_journal_and_hides_all_ring_scopes() {
        let mut f = Fixture::new();
        let mut data = f.data(&State::LockSigned {
            broadcast_started: true,
        });
        let first = f.pack(&data).unwrap();
        assert!(f.unpack(&first).unwrap() == data);
        assert_ne!(first, f.pack(&data).unwrap());
        assert_eq!(&first[..8], MAGIC);
        assert_eq!(&first[8..HEADER], &SYNTHETIC[8..HEADER]);
        assert!(open(&f.wallet, &f.id, &f.key, &first).is_err());
        assert!(f.unpack(SYNTHETIC).is_err());

        data = f.data(&State::WaitCancel);
        for i in 1..=4 {
            let scope = [i; 32];
            let sealed = seal_sweep_ring(&f.key, &scope, &[i; MAX_RING_BYTES], &mut f.rng).unwrap();
            data.rings.push((scope, sealed));
        }
        let bytes = f.pack(&data).unwrap();
        assert!(bytes.len() <= MAX_EXECUTION_BACKUP);
        for (scope, _) in &data.rings {
            assert!(!bytes.windows(scope.len()).any(|window| window == scope));
        }
        assert!(f.unpack(&bytes).unwrap() == data);
    }

    #[test]
    fn rejects_wrong_scope_tampering_truncation_and_extra_bytes() {
        let mut f = Fixture::new();
        let data = f.data(&State::BtcLocked);
        let bytes = f.pack(&data).unwrap();
        let other = SwapId::from_bytes([1; 16]);
        assert!(open_execution_backup(&[0; 32], &f.id, &f.key, &bytes).is_err());
        assert!(open_execution_backup(&f.wallet, &other, &f.key, &bytes).is_err());
        assert!(open_execution_backup(&f.wallet, &f.id, &[0; 32], &bytes).is_err());
        for at in [0, 8, 40, HEADER, HEADER + NONCE, bytes.len() - 1] {
            let mut corrupt = bytes.clone();
            corrupt[at] ^= 1;
            assert!(f.unpack(&corrupt).is_err());
            assert!(f.unpack(&bytes[..at]).is_err());
        }
        let mut changed = bytes.clone();
        changed[8..40].fill(0);
        assert!(matches!(
            open_execution_backup(&[0; 32], &f.id, &f.key, &changed),
            Err(CheckpointError::Authentication)
        ));
        changed = bytes;
        changed.push(0);
        assert!(f.unpack(&changed).is_err());
        changed.resize(MAX_EXECUTION_BACKUP + 1, 0);
        assert!(matches!(f.unpack(&changed), Err(CheckpointError::Format)));
    }

    #[test]
    fn refuses_unstarted_orders_mixed_checkpoints_and_invalid_ring_sets() {
        let mut f = Fixture::new();
        for phase in [
            State::SetupDone,
            State::LockSigned {
                broadcast_started: false,
            },
        ] {
            let data = f.data(&phase);
            f.rejects(&data);
        }
        let mut data = f.data(&State::BtcLocked);
        let mut mixed = data.clone();
        mixed.context = f.data(&State::BtcLocked).context;
        f.rejects(&mixed);
        mixed.archive[HEADER] ^= 1;
        f.rejects(&mixed);

        let scope = [9; 32];
        let seal = seal_sweep_ring(&f.key, &scope, b"fixture", &mut f.rng).unwrap();
        data.rings.push(([8; 32], seal.clone()));
        f.rejects(&data);
        data.rings[0] = (scope, seal.clone());
        data.rings.push((scope, seal));
        f.rejects(&data);
        data.rings.clear();
        for i in 1..=5 {
            let scope = [i; 32];
            let wire = seal_sweep_ring(&f.key, &scope, b"fixture", &mut f.rng).unwrap();
            data.rings.push((scope, wire));
        }
        f.rejects(&data);
    }

    #[test]
    fn framed_decoder_rejects_short_fields_oversized_lengths_and_trailing_data() {
        let data = ExecutionBackup {
            archive: vec![1],
            context: vec![2],
            rings: vec![([3; 32], vec![4])],
        };
        let mut bytes = encode(&data).unwrap();
        for n in 0..bytes.len() {
            assert!(decode(&bytes[..n]).is_err());
        }
        for at in [0, 5, 43] {
            let mut oversized = bytes.clone();
            oversized[at..at + 4].fill(0xff);
            assert!(decode(&oversized).is_err());
        }
        bytes.push(0);
        assert!(decode(&bytes).is_err());
    }
}
