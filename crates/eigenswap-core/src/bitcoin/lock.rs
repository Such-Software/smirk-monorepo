//! The lock transaction as the taker must shape it, and the input ownership
//! proofs (BTC-10 to BTC-17, BTC-97, SET-44 to SET-47).
//!
//! The wallet builds, funds and signs the lock transaction. This module
//! checks its shape before anything is disclosed to the maker, fixes the
//! lock outpoint that every presigned transaction commits to, and checks the
//! signed form against the unsigned one before broadcast.

use ripemd::Ripemd160;
use sha2::{Digest, Sha256};

use crate::{
    bitcoin::{
        script::SharedScript,
        tx::{compact_size_len, OutPoint, Transaction, TxOut, Txid},
    },
    crypto::ecdsa::{self, Signature},
    keys::{SecpPublicKey, SwapId},
    params::{MAX_LOCK_INPUTS, MAX_LOCK_OUTPUTS, MAX_REDUCED_PSBT_BYTES, SIGHASH_ALL},
};

/// ASCII tag of the ownership challenge (SET-45).
const OWNERSHIP_TAG: &[u8] = b"eigenwallet/utxo-ownership/v1";

/// A refusal of a lock transaction or of an ownership proof.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum LockRefusal {
    /// SET-44 rule 1, BTC-11: between 1 and 25 inputs.
    #[error("refused (SET-44 rule 1, BTC-11): lock transaction has {0} inputs, allowed 1 to 25")]
    InputCount(usize),
    /// SET-44 rule 1, BTC-11: an outpoint appears twice.
    #[error("refused (SET-44 rule 1, BTC-11): lock transaction spends an outpoint twice")]
    DuplicateOutpoint,
    /// SET-42, BTC-12: one spent output must be supplied per input.
    #[error("refused (SET-42, BTC-12): number of spent outputs differs from the number of inputs")]
    PrevoutCount,
    /// SET-44 rule 2, BTC-11: every input spends a native P2WPKH output.
    #[error("refused (SET-44 rule 2, BTC-11): input {0} does not spend a P2WPKH output")]
    NotP2wpkh(usize),
    /// SET-44 rule 4, BTC-10: at most 5 outputs.
    #[error(
        "refused (SET-44 rule 4, BTC-10): lock transaction has {0} outputs, allowed at most 5"
    )]
    OutputCount(usize),
    /// SET-44 rule 5, BTC-10: exactly one output pays the shared script.
    #[error(
        "refused (SET-44 rule 5, BTC-10): {0} outputs pay the shared script, expected exactly one"
    )]
    SharedOutputCount(usize),
    /// SET-44 rule 5, BTC-10: the shared output's value is not the agreed amount.
    #[error(
        "refused (SET-44 rule 5, BTC-10): shared output value differs from the agreed lock amount"
    )]
    SharedOutputValue,
    /// SET-44 rule 6, BTC-12: the transaction sent in setup must be unsigned.
    #[error("refused (SET-44 rule 6, BTC-12): input {0} carries a script signature or witness")]
    NotUnsigned(usize),
    /// SET-44 rule 7: inputs are worth less than outputs, or a sum overflows.
    #[error("refused (SET-44 rule 7): inputs are worth less than the outputs")]
    NegativeFee,
    /// SET-44 rule 8, BTC-12: the reduced PSBT exceeds 10,000 bytes.
    #[error("refused (SET-44 rule 8, BTC-12): reduced PSBT is {0} bytes, allowed at most 10000")]
    PsbtTooLarge(usize),
    /// BTC-17: the signed transaction is not the one the templates were built on.
    #[error(
        "refused (BTC-17): signed lock transaction has a different id than the one sent in setup"
    )]
    SignedTxidMismatch,
    /// BTC-97: the fee differs from the intended lock fee.
    #[error("refused (BTC-97): lock fee differs from the intended fee")]
    FeeMismatch,
    /// BTC-97, BTC-13: an input of the signed transaction is not a valid P2WPKH spend.
    #[error(
        "refused (BTC-97): input {0} of the signed lock transaction is not a valid P2WPKH spend"
    )]
    InvalidInputSignature(usize),
    /// SET-46: the proof key's HASH160 is not the witness program of the spent output.
    #[error("refused (SET-46): ownership proof key does not match the spent output")]
    OwnershipKeyMismatch,
    /// SET-46: the proof signature is not strict DER, is high-S or does not verify.
    #[error("refused (SET-46): ownership proof signature is not a valid low-S DER signature on the challenge")]
    OwnershipSignatureInvalid,
    /// SET-46: one proof per input, in input order.
    #[error("refused (SET-46): number of ownership proofs differs from the number of inputs")]
    OwnershipProofCount,
}

/// `HASH160`: RIPEMD-160 of SHA-256.
fn hash160(data: &[u8]) -> [u8; 20] {
    Ripemd160::digest(Sha256::digest(data)).into()
}

/// The 20-byte witness program of a native P2WPKH output script, if it is one.
fn p2wpkh_program(script: &[u8]) -> Option<&[u8]> {
    match script {
        [0x00, 0x14, program @ ..] if program.len() == 20 => Some(program),
        _ => None,
    }
}

fn checked_sum(mut values: impl Iterator<Item = u64>) -> Result<u64, LockRefusal> {
    values
        .try_fold(0u64, u64::checked_add)
        .ok_or(LockRefusal::NegativeFee)
}

fn len_u64(len: usize) -> u64 {
    u64::try_from(len).expect("usize fits in u64 on supported targets")
}

/// Size in bytes of the BIP 174 version 0 serialization of the reduced PSBT:
/// the unsigned transaction and one witness UTXO per input, nothing else
/// (BTC-12, SET-44 rule 8).
#[must_use]
pub fn reduced_psbt_len(tx: &Transaction, prevouts: &[TxOut]) -> usize {
    let tx_len = len_u64(tx.serialize_without_witness().len());
    // Magic, then the global map: key length, key type 0x00, value, separator.
    let mut total = 5 + 1 + 1 + compact_size_len(tx_len) + tx_len + 1;
    for prevout in prevouts {
        let script = len_u64(prevout.script_pubkey.len());
        let utxo = 8 + compact_size_len(script) + script;
        // Key length, key type 0x01, value, separator.
        total += 1 + 1 + compact_size_len(utxo) + utxo + 1;
    }
    // Each output map is only its separator.
    total += len_u64(tx.outputs.len());
    usize::try_from(total).unwrap_or(usize::MAX)
}

/// An unsigned lock transaction that satisfies every shape rule the maker
/// checks, with the lock outpoint all templates are built on (BTC-10, SET-44).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CheckedLock {
    tx: Transaction,
    prevouts: Vec<TxOut>,
    shared_vout: u32,
    fee: u64,
    txid: Txid,
}

impl CheckedLock {
    /// Checks the unsigned lock transaction and the outputs it spends
    /// against SET-44 rules 1, 2 and 4 to 8 (BTC-10 to BTC-12).
    ///
    /// Rule 3 (the spent outputs exist and are unspent) and the fee floor of
    /// SET-50 depend on chain state and on the maker; they are not checked here.
    pub fn check(
        tx: Transaction,
        prevouts: Vec<TxOut>,
        shared: &SharedScript,
        lock_amount: u64,
    ) -> Result<Self, LockRefusal> {
        if tx.inputs.is_empty() || tx.inputs.len() > MAX_LOCK_INPUTS {
            return Err(LockRefusal::InputCount(tx.inputs.len()));
        }
        if prevouts.len() != tx.inputs.len() {
            return Err(LockRefusal::PrevoutCount);
        }
        for (index, input) in tx.inputs.iter().enumerate() {
            if tx.inputs[..index]
                .iter()
                .any(|earlier| earlier.previous_output == input.previous_output)
            {
                return Err(LockRefusal::DuplicateOutpoint);
            }
            if !input.script_sig.is_empty() || !input.witness.is_empty() {
                return Err(LockRefusal::NotUnsigned(index));
            }
            if p2wpkh_program(&prevouts[index].script_pubkey).is_none() {
                return Err(LockRefusal::NotP2wpkh(index));
            }
        }
        if tx.outputs.len() > MAX_LOCK_OUTPUTS {
            return Err(LockRefusal::OutputCount(tx.outputs.len()));
        }
        let shared_outputs: Vec<usize> = tx
            .outputs
            .iter()
            .enumerate()
            .filter(|(_, output)| output.script_pubkey == shared.script_pubkey())
            .map(|(index, _)| index)
            .collect();
        let [shared_index] = shared_outputs.as_slice() else {
            return Err(LockRefusal::SharedOutputCount(shared_outputs.len()));
        };
        if tx.outputs[*shared_index].value != lock_amount {
            return Err(LockRefusal::SharedOutputValue);
        }
        let input_value = checked_sum(prevouts.iter().map(|prevout| prevout.value))?;
        let output_value = checked_sum(tx.outputs.iter().map(|output| output.value))?;
        let fee = input_value
            .checked_sub(output_value)
            .ok_or(LockRefusal::NegativeFee)?;
        let psbt_len = reduced_psbt_len(&tx, &prevouts);
        if psbt_len > MAX_REDUCED_PSBT_BYTES {
            return Err(LockRefusal::PsbtTooLarge(psbt_len));
        }
        let shared_vout = u32::try_from(*shared_index).expect("at most 5 outputs");
        let txid = tx.txid();
        Ok(Self {
            tx,
            prevouts,
            shared_vout,
            fee,
            txid,
        })
    }

    /// The unsigned transaction exactly as sent in setup (BTC-12, BTC-17).
    #[must_use]
    pub const fn unsigned(&self) -> &Transaction {
        &self.tx
    }

    /// The spent output of every input, in input order (BTC-12, SET-42).
    #[must_use]
    pub fn prevouts(&self) -> &[TxOut] {
        &self.prevouts
    }

    /// The lock outpoint `(lock_txid, v)` used by all later transactions (BTC-10).
    #[must_use]
    pub const fn outpoint(&self) -> OutPoint {
        OutPoint {
            txid: self.txid,
            vout: self.shared_vout,
        }
    }

    /// The lock fee: inputs minus outputs (BTC-14).
    #[must_use]
    pub const fn fee(&self) -> u64 {
        self.fee
    }

    /// The ownership challenge for this lock transaction, computed from the
    /// taker's own values (SET-45, SET-47).
    #[must_use]
    pub fn ownership_challenge(&self, swap_id: &SwapId, shared: &SharedScript) -> [u8; 32] {
        ownership_challenge(swap_id, shared.maker_key(), shared.taker_key(), &self.txid)
    }

    /// Checks one ownership proof per input, in input order (SET-46).
    pub fn check_ownership_proofs(
        &self,
        challenge: &[u8; 32],
        proofs: &[OwnershipProof],
    ) -> Result<(), LockRefusal> {
        if proofs.len() != self.tx.inputs.len() {
            return Err(LockRefusal::OwnershipProofCount);
        }
        for (proof, prevout) in proofs.iter().zip(&self.prevouts) {
            proof.check(challenge, &prevout.script_pubkey)?;
        }
        Ok(())
    }

    /// Checks the wallet's signed lock transaction once more before
    /// broadcast (BTC-17, BTC-97).
    ///
    /// The identifier must equal the one the templates were built on, which
    /// fixes inputs, sequences, outputs, version and lock time, and with
    /// them the single shared output, its value and its index. The fee must
    /// equal the intended fee, and every input must be a valid P2WPKH spend
    /// with `SIGHASH_ALL`.
    pub fn check_signed(&self, signed: &Transaction, intended_fee: u64) -> Result<(), LockRefusal> {
        if signed.txid() != self.txid {
            return Err(LockRefusal::SignedTxidMismatch);
        }
        if self.fee != intended_fee {
            return Err(LockRefusal::FeeMismatch);
        }
        for (index, (input, prevout)) in signed.inputs.iter().zip(&self.prevouts).enumerate() {
            let refusal = LockRefusal::InvalidInputSignature(index);
            let [signature, key] = input.witness.as_slice() else {
                return Err(refusal);
            };
            let program = p2wpkh_program(&prevout.script_pubkey).ok_or(refusal)?;
            if hash160(key) != program {
                return Err(refusal);
            }
            let key_bytes: [u8; 33] = key.as_slice().try_into().map_err(|_| refusal)?;
            let key = SecpPublicKey::from_bytes(key_bytes).map_err(|_| refusal)?;
            let (sighash_byte, der) = signature.split_last().ok_or(refusal)?;
            if *sighash_byte != SIGHASH_ALL {
                return Err(refusal);
            }
            let signature = Signature::from_der(der).ok_or(refusal)?;
            // BIP 143: the script code of a P2WPKH spend is the P2PKH script of the program.
            let mut script_code = vec![0x76, 0xa9, 0x14];
            script_code.extend_from_slice(program);
            script_code.extend_from_slice(&[0x88, 0xac]);
            let digest = signed
                .segwit_v0_sighash_all(index, &script_code, prevout.value)
                .ok_or(refusal)?;
            if signature.is_high_s() || !ecdsa::verify(&key, &digest, &signature) {
                return Err(refusal);
            }
        }
        Ok(())
    }
}

/// The ownership challenge: `SHA256(T || T || swap_id || A || B || lock_txid)`
/// with `T = SHA256("eigenwallet/utxo-ownership/v1")` and the transaction
/// identifier in consensus order (SET-45).
#[must_use]
pub fn ownership_challenge(
    swap_id: &SwapId,
    maker_key: &SecpPublicKey,
    taker_key: &SecpPublicKey,
    lock_txid: &Txid,
) -> [u8; 32] {
    let tag = Sha256::digest(OWNERSHIP_TAG);
    let mut hasher = Sha256::new();
    hasher.update(tag);
    hasher.update(tag);
    hasher.update(swap_id.as_bytes());
    hasher.update(maker_key.to_bytes());
    hasher.update(taker_key.to_bytes());
    hasher.update(lock_txid.to_consensus_bytes());
    hasher.finalize().into()
}

/// Proof that the taker controls the output spent by one lock input: the
/// compressed key behind the P2WPKH program and a DER signature over the
/// challenge (SET-46).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OwnershipProof {
    public_key: SecpPublicKey,
    signature_der: Vec<u8>,
}

impl OwnershipProof {
    /// Wraps a signature the wallet produced over the challenge with the
    /// key of one input. The challenge is used directly as the digest, with
    /// no further hashing (SET-46).
    ///
    /// Nothing is checked here; [`CheckedLock::check_ownership_proofs`]
    /// applies the maker's rules before the proofs are sent.
    #[must_use]
    pub const fn from_wallet(public_key: SecpPublicKey, signature_der: Vec<u8>) -> Self {
        Self {
            public_key,
            signature_der,
        }
    }

    /// The compressed public key (SET-46).
    #[must_use]
    pub const fn public_key(&self) -> &SecpPublicKey {
        &self.public_key
    }

    /// The strict DER signature without a sighash byte (SET-46).
    #[must_use]
    pub fn signature_der(&self) -> &[u8] {
        &self.signature_der
    }

    /// Applies the maker's rules to one proof: HASH160 of the key is the
    /// witness program of the spent output, and the signature is strict DER,
    /// low-S and valid on the challenge (SET-46, SET-48 check 5).
    pub fn check(&self, challenge: &[u8; 32], spent_script: &[u8]) -> Result<(), LockRefusal> {
        let program = p2wpkh_program(spent_script).ok_or(LockRefusal::OwnershipKeyMismatch)?;
        if hash160(&self.public_key.to_bytes()) != program {
            return Err(LockRefusal::OwnershipKeyMismatch);
        }
        let signature = Signature::from_der(&self.signature_der)
            .ok_or(LockRefusal::OwnershipSignatureInvalid)?;
        // Strict DER: the canonical re-encoding must equal the bytes supplied.
        if signature.to_der() != self.signature_der
            || signature.is_high_s()
            || !ecdsa::verify(&self.public_key, challenge, &signature)
        {
            return Err(LockRefusal::OwnershipSignatureInvalid);
        }
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use bitcoin::{
        hashes::Hash as _,
        secp256k1::{ecdsa::Signature as OracleSignature, Message, PublicKey, Secp256k1},
    };
    use rand_chacha::ChaCha20Rng;
    use rand_core::SeedableRng;

    use super::*;
    use crate::{
        bitcoin::{
            script::tests::key,
            tx::{tests::oracle, TxIn},
        },
        keys::BitcoinSecretKey,
    };

    pub(crate) fn wallet_key(seed: u8) -> BitcoinSecretKey {
        BitcoinSecretKey::random(&mut ChaCha20Rng::from_seed([seed; 32]))
    }

    pub(crate) fn p2wpkh_script(key: &SecpPublicKey) -> Vec<u8> {
        let mut script = vec![0x00, 0x14];
        script.extend_from_slice(&hash160(&key.to_bytes()));
        script
    }

    /// An unsigned lock funded by `inputs` wallet keys, paying `lock_amount`
    /// to the shared script at index 0 and change last.
    pub(crate) fn funded_lock(
        shared: &SharedScript,
        lock_amount: u64,
        inputs: usize,
        fee: u64,
    ) -> (Transaction, Vec<TxOut>, Vec<BitcoinSecretKey>) {
        let keys: Vec<BitcoinSecretKey> = (0..inputs)
            .map(|index| wallet_key(100 + u8::try_from(index).expect("small")))
            .collect();
        let per_input = (lock_amount + fee + 5_000) / u64::try_from(inputs).expect("small") + 1;
        let prevouts: Vec<TxOut> = keys
            .iter()
            .map(|key| TxOut {
                value: per_input,
                script_pubkey: p2wpkh_script(&key.public_key()),
            })
            .collect();
        let total: u64 = prevouts.iter().map(|prevout| prevout.value).sum();
        let tx = Transaction {
            version: 2,
            lock_time: 0,
            inputs: (0..inputs)
                .map(|index| TxIn {
                    previous_output: OutPoint {
                        txid: Txid::from_consensus_bytes(
                            [u8::try_from(index).expect("small") + 1; 32],
                        ),
                        vout: 0,
                    },
                    script_sig: Vec::new(),
                    sequence: 0xffff_fffd,
                    witness: Vec::new(),
                })
                .collect(),
            outputs: vec![
                TxOut {
                    value: lock_amount,
                    script_pubkey: shared.script_pubkey().to_vec(),
                },
                TxOut {
                    value: total - lock_amount - fee,
                    script_pubkey: p2wpkh_script(&keys[0].public_key()),
                },
            ],
        };
        (tx, prevouts, keys)
    }

    /// Signs every P2WPKH input the way a wallet would.
    pub(crate) fn sign_lock(
        tx: &Transaction,
        prevouts: &[TxOut],
        keys: &[BitcoinSecretKey],
    ) -> Transaction {
        let mut signed = tx.clone();
        for (index, (key, prevout)) in keys.iter().zip(prevouts).enumerate() {
            let mut script_code = vec![0x76, 0xa9, 0x14];
            script_code.extend_from_slice(&prevout.script_pubkey[2..]);
            script_code.extend_from_slice(&[0x88, 0xac]);
            let digest = tx
                .segwit_v0_sighash_all(index, &script_code, prevout.value)
                .expect("valid index");
            let mut signature = ecdsa::sign(key, &digest).to_der();
            signature.push(0x01);
            signed.inputs[index].witness = vec![signature, key.public_key().to_bytes().to_vec()];
        }
        signed
    }

    fn shared() -> SharedScript {
        SharedScript::new(&key(1), &key(2)).expect("distinct")
    }

    #[test]
    fn a_well_formed_lock_passes_and_fixes_the_outpoint() {
        let shared = shared();
        let (tx, prevouts, _) = funded_lock(&shared, 500_000, 2, 1_500);
        let lock = CheckedLock::check(tx.clone(), prevouts, &shared, 500_000).expect("well formed");
        assert_eq!(lock.fee(), 1_500);
        assert_eq!(
            lock.outpoint(),
            OutPoint {
                txid: tx.txid(),
                vout: 0
            }
        );

        // BTC-10: the shared output may be at any index.
        let (mut tx, prevouts, _) = funded_lock(&shared, 500_000, 1, 900);
        tx.outputs.swap(0, 1);
        let lock = CheckedLock::check(tx, prevouts, &shared, 500_000).expect("well formed");
        assert_eq!(lock.outpoint().vout, 1);
    }

    #[test]
    fn each_shape_rule_is_enforced() {
        let shared = shared();
        let amount = 400_000;
        let base = || funded_lock(&shared, amount, 2, 1_000);
        let check = |tx: Transaction, prevouts: Vec<TxOut>| {
            CheckedLock::check(tx, prevouts, &shared, amount)
        };

        // SET-44 rule 1.
        let (mut tx, prevouts, _) = base();
        tx.inputs.clear();
        assert_eq!(check(tx, prevouts).unwrap_err(), LockRefusal::InputCount(0));
        let (tx, prevouts, _) = funded_lock(&shared, amount, 26, 1_000);
        assert_eq!(
            check(tx, prevouts).unwrap_err(),
            LockRefusal::InputCount(26)
        );
        let (tx, prevouts, _) = funded_lock(&shared, amount, 25, 1_000);
        check(tx, prevouts).expect("25 inputs are allowed");
        let (mut tx, prevouts, _) = base();
        tx.inputs[1].previous_output = tx.inputs[0].previous_output;
        assert_eq!(
            check(tx, prevouts).unwrap_err(),
            LockRefusal::DuplicateOutpoint
        );

        // SET-42.
        let (tx, mut prevouts, _) = base();
        prevouts.pop();
        assert_eq!(check(tx, prevouts).unwrap_err(), LockRefusal::PrevoutCount);

        // SET-44 rule 2: P2WSH, P2TR and P2PKH inputs are refused.
        for script in [
            {
                let mut s = vec![0x00, 0x20];
                s.extend_from_slice(&[7; 32]);
                s
            },
            {
                let mut s = vec![0x51, 0x20];
                s.extend_from_slice(&[7; 32]);
                s
            },
            {
                let mut s = vec![0x76, 0xa9, 0x14];
                s.extend_from_slice(&[7; 20]);
                s.extend_from_slice(&[0x88, 0xac]);
                s
            },
            vec![0x00, 0x14, 1, 2, 3],
        ] {
            let (tx, mut prevouts, _) = base();
            prevouts[1].script_pubkey = script;
            assert_eq!(check(tx, prevouts).unwrap_err(), LockRefusal::NotP2wpkh(1));
        }

        // SET-44 rule 4.
        let (mut tx, prevouts, _) = base();
        for _ in 0..4 {
            tx.outputs.push(TxOut {
                value: 1,
                script_pubkey: vec![
                    0x00, 0x14, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
                ],
            });
        }
        assert_eq!(
            check(tx, prevouts).unwrap_err(),
            LockRefusal::OutputCount(6)
        );

        // SET-44 rule 5.
        let (mut tx, prevouts, _) = base();
        tx.outputs[0].script_pubkey[5] ^= 1;
        assert_eq!(
            check(tx, prevouts).unwrap_err(),
            LockRefusal::SharedOutputCount(0)
        );
        let (mut tx, prevouts, _) = base();
        tx.outputs[1].script_pubkey = shared.script_pubkey().to_vec();
        assert_eq!(
            check(tx, prevouts).unwrap_err(),
            LockRefusal::SharedOutputCount(2)
        );
        let (mut tx, prevouts, _) = base();
        tx.outputs[0].value -= 1;
        assert_eq!(
            check(tx, prevouts).unwrap_err(),
            LockRefusal::SharedOutputValue
        );

        // SET-44 rule 6.
        let (mut tx, prevouts, _) = base();
        tx.inputs[0].witness = vec![vec![1]];
        assert_eq!(
            check(tx, prevouts).unwrap_err(),
            LockRefusal::NotUnsigned(0)
        );
        let (mut tx, prevouts, _) = base();
        tx.inputs[1].script_sig = vec![0x51];
        assert_eq!(
            check(tx, prevouts).unwrap_err(),
            LockRefusal::NotUnsigned(1)
        );

        // SET-44 rule 7.
        let (mut tx, prevouts, _) = base();
        tx.outputs[1].value += 1_001;
        assert_eq!(check(tx, prevouts).unwrap_err(), LockRefusal::NegativeFee);
        let (tx, mut prevouts, _) = base();
        prevouts[0].value = u64::MAX;
        assert_eq!(check(tx, prevouts).unwrap_err(), LockRefusal::NegativeFee);

        // SET-44 rule 8: a huge change script pushes the reduced PSBT over 10,000 bytes.
        let (mut tx, prevouts, _) = base();
        tx.outputs[1].script_pubkey = vec![0x6a; 10_000];
        assert!(matches!(
            check(tx, prevouts).unwrap_err(),
            LockRefusal::PsbtTooLarge(_)
        ));
    }

    #[test]
    fn reduced_psbt_size_agrees_with_the_oracle() {
        let shared = shared();
        for inputs in [1, 2, 25] {
            let (tx, prevouts, _) = funded_lock(&shared, 300_000, inputs, 2_000);
            let mut psbt = bitcoin::Psbt::from_unsigned_tx(oracle(&tx)).expect("unsigned");
            for (input, prevout) in psbt.inputs.iter_mut().zip(&prevouts) {
                input.witness_utxo = Some(bitcoin::TxOut {
                    value: bitcoin::Amount::from_sat(prevout.value),
                    script_pubkey: bitcoin::ScriptBuf::from_bytes(prevout.script_pubkey.clone()),
                });
            }
            assert_eq!(
                psbt.serialize().len(),
                reduced_psbt_len(&tx, &prevouts),
                "{inputs} inputs"
            );
            assert!(reduced_psbt_len(&tx, &prevouts) <= MAX_REDUCED_PSBT_BYTES);
        }
    }

    #[test]
    fn ownership_challenge_layout() {
        // SET-45: tag hash as published, 114 bytes of context, tagged twice.
        let tag: [u8; 32] = Sha256::digest(OWNERSHIP_TAG).into();
        assert_eq!(OWNERSHIP_TAG.len(), 29);
        assert_eq!(
            tag,
            crate::params::hex_array::<32>(
                "05611761df40f4ed0d2b2fa14d414ffd619c38ec5f5bb908ff9db1864395d7fc"
            )
            .expect("hex")
        );
        let swap_id = SwapId::from_bytes([3; 16]);
        let (a, b) = (key(1), key(2));
        let txid = Txid::from_consensus_bytes([9; 32]);
        let mut context = Vec::new();
        context.extend_from_slice(&[3; 16]);
        context.extend_from_slice(&a.to_bytes());
        context.extend_from_slice(&b.to_bytes());
        context.extend_from_slice(&[9; 32]);
        assert_eq!(context.len(), 114);
        let mut preimage = Vec::new();
        preimage.extend_from_slice(&tag);
        preimage.extend_from_slice(&tag);
        preimage.extend_from_slice(&context);
        let expected: [u8; 32] = Sha256::digest(&preimage).into();
        assert_eq!(ownership_challenge(&swap_id, &a, &b, &txid), expected);

        // The challenge binds the swap, both keys and the lock transaction.
        let base = ownership_challenge(&swap_id, &a, &b, &txid);
        assert_ne!(
            ownership_challenge(&SwapId::from_bytes([4; 16]), &a, &b, &txid),
            base
        );
        assert_ne!(ownership_challenge(&swap_id, &b, &a, &txid), base);
        assert_ne!(ownership_challenge(&swap_id, &a, &key(5), &txid), base);
        assert_ne!(
            ownership_challenge(&swap_id, &a, &b, &Txid::from_consensus_bytes([8; 32])),
            base
        );
    }

    #[test]
    fn ownership_proofs() {
        let shared = shared();
        let (tx, prevouts, keys) = funded_lock(&shared, 300_000, 2, 1_000);
        let lock = CheckedLock::check(tx, prevouts, &shared, 300_000).expect("well formed");
        let swap_id = SwapId::from_bytes([1; 16]);
        let challenge = lock.ownership_challenge(&swap_id, &shared);
        let proofs: Vec<OwnershipProof> = keys
            .iter()
            .map(|key| {
                OwnershipProof::from_wallet(key.public_key(), ecdsa::sign(key, &challenge).to_der())
            })
            .collect();
        lock.check_ownership_proofs(&challenge, &proofs)
            .expect("valid proofs");

        // The signature is over the challenge itself and verifies under libsecp256k1.
        let secp = Secp256k1::verification_only();
        for proof in &proofs {
            let signature = OracleSignature::from_der(proof.signature_der()).expect("strict DER");
            let key = PublicKey::from_slice(&proof.public_key().to_bytes()).expect("valid key");
            secp.verify_ecdsa(&Message::from_digest(challenge), &signature, &key)
                .expect("verifies");
        }

        // SET-46: one per input, in input order.
        assert_eq!(
            lock.check_ownership_proofs(&challenge, &proofs[..1])
                .unwrap_err(),
            LockRefusal::OwnershipProofCount
        );
        let swapped = vec![proofs[1].clone(), proofs[0].clone()];
        assert_eq!(
            lock.check_ownership_proofs(&challenge, &swapped)
                .unwrap_err(),
            LockRefusal::OwnershipKeyMismatch
        );
        // A proof for another swap's challenge does not verify.
        let other = lock.ownership_challenge(&SwapId::from_bytes([2; 16]), &shared);
        assert_eq!(
            lock.check_ownership_proofs(&other, &proofs).unwrap_err(),
            LockRefusal::OwnershipSignatureInvalid
        );
        // A high-S signature is refused, as the maker's verifier does.
        let low = Signature::from_der(proofs[0].signature_der()).expect("DER");
        let mut high = low.inner().clone();
        high.s = -high.s;
        let high_proof =
            OwnershipProof::from_wallet(keys[0].public_key(), Signature::from_inner(high).to_der());
        assert_eq!(
            high_proof
                .check(&challenge, &lock.prevouts()[0].script_pubkey)
                .unwrap_err(),
            LockRefusal::OwnershipSignatureInvalid
        );
        // A sighash byte appended, or any non-strict encoding, is refused.
        let mut with_sighash = proofs[0].signature_der().to_vec();
        with_sighash.push(0x01);
        assert_eq!(
            OwnershipProof::from_wallet(keys[0].public_key(), with_sighash)
                .check(&challenge, &lock.prevouts()[0].script_pubkey)
                .unwrap_err(),
            LockRefusal::OwnershipSignatureInvalid
        );
        assert_eq!(
            OwnershipProof::from_wallet(keys[0].public_key(), Vec::new())
                .check(&challenge, &lock.prevouts()[0].script_pubkey)
                .unwrap_err(),
            LockRefusal::OwnershipSignatureInvalid
        );
    }

    #[test]
    fn signed_lock_is_checked_before_broadcast() {
        // BTC-17, BTC-97.
        let shared = shared();
        let (tx, prevouts, keys) = funded_lock(&shared, 300_000, 2, 1_000);
        let lock = CheckedLock::check(tx.clone(), prevouts.clone(), &shared, 300_000)
            .expect("well formed");
        let signed = sign_lock(&tx, &prevouts, &keys);
        lock.check_signed(&signed, 1_000)
            .expect("the same transaction, signed");
        // The oracle sees the same identifier.
        assert_eq!(
            oracle(&signed).compute_txid().to_byte_array(),
            lock.outpoint().txid.to_consensus_bytes()
        );

        assert_eq!(
            lock.check_signed(&signed, 999).unwrap_err(),
            LockRefusal::FeeMismatch
        );

        // A rebuilt transaction (other change value, other sequence) has another id.
        let mut rebuilt = signed.clone();
        rebuilt.outputs[1].value -= 1;
        assert_eq!(
            lock.check_signed(&rebuilt, 1_000).unwrap_err(),
            LockRefusal::SignedTxidMismatch
        );
        let mut bumped = signed.clone();
        bumped.inputs[0].sequence = 0xffff_fffe;
        assert_eq!(
            lock.check_signed(&bumped, 1_000).unwrap_err(),
            LockRefusal::SignedTxidMismatch
        );

        // Still unsigned, a wrong key, a wrong sighash byte, a corrupted signature.
        assert_eq!(
            lock.check_signed(&tx, 1_000).unwrap_err(),
            LockRefusal::InvalidInputSignature(0)
        );
        let mut wrong_key = signed.clone();
        wrong_key.inputs[1].witness[1] = keys[0].public_key().to_bytes().to_vec();
        assert_eq!(
            lock.check_signed(&wrong_key, 1_000).unwrap_err(),
            LockRefusal::InvalidInputSignature(1)
        );
        let mut wrong_sighash = signed.clone();
        *wrong_sighash.inputs[0].witness[0]
            .last_mut()
            .expect("non-empty") = 0x81;
        assert_eq!(
            lock.check_signed(&wrong_sighash, 1_000).unwrap_err(),
            LockRefusal::InvalidInputSignature(0)
        );
        let mut corrupted = signed;
        corrupted.inputs[1].witness[0][10] ^= 1;
        assert_eq!(
            lock.check_signed(&corrupted, 1_000).unwrap_err(),
            LockRefusal::InvalidInputSignature(1)
        );
    }
}
