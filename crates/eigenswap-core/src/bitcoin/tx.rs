//! Minimal Bitcoin transaction model: consensus serialization, identifiers,
//! weight and the BIP 143 signature hash (BTC-5, BTC-21, BTC-32).

use core::fmt;

use sha2::{Digest, Sha256};

use crate::params::SIGHASH_ALL;

/// Largest raw transaction the decoder accepts. Standard transactions are at
/// most 400,000 weight units; a swap transaction is a few hundred bytes.
pub const MAX_RAW_TRANSACTION_BYTES: usize = 400_000;

/// A refusal raised while decoding a raw transaction from an untrusted
/// source (BTC-78, BTC-90).
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum TxDecodeError {
    /// The input is longer than [`MAX_RAW_TRANSACTION_BYTES`].
    #[error("refused (BTC-78): raw transaction exceeds the size bound")]
    TooLarge,
    /// The input ended before the structure was complete.
    #[error("refused (BTC-78): raw transaction is truncated")]
    Truncated,
    /// A count or length cannot be satisfied by the remaining bytes.
    #[error("refused (BTC-78): raw transaction declares a length beyond its end")]
    LengthOutOfBounds,
    /// A compact size is not minimally encoded.
    #[error("refused (BTC-78): raw transaction has a non-minimal compact size")]
    NonMinimalCompactSize,
    /// The segwit marker is present with an unknown flag, or with no witness data.
    #[error("refused (BTC-78): raw transaction has an invalid segwit marker or flag")]
    InvalidSegwitFlag,
    /// Bytes remain after the lock time.
    #[error("refused (BTC-78): raw transaction has trailing bytes")]
    TrailingBytes,
}

/// A transaction identifier in consensus serialization order, which is the
/// reverse of the usual hex display (BTC-32, SET-41, SET-45).
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct Txid([u8; 32]);

impl Txid {
    /// Wraps 32 bytes in consensus order (SET-41).
    #[must_use]
    pub const fn from_consensus_bytes(bytes: [u8; 32]) -> Self {
        Self(bytes)
    }

    /// The 32 bytes in consensus order (SET-41, SET-45).
    #[must_use]
    pub const fn to_consensus_bytes(&self) -> [u8; 32] {
        self.0
    }
}

impl fmt::Display for Txid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for byte in self.0.iter().rev() {
            write!(f, "{byte:02x}")?;
        }
        Ok(())
    }
}

impl fmt::Debug for Txid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Txid({self})")
    }
}

/// A transaction output reference. Outputs are always identified by
/// outpoint, never by script alone (BTC-4).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct OutPoint {
    /// Identifier of the transaction that created the output.
    pub txid: Txid,
    /// Index of the output.
    pub vout: u32,
}

/// A transaction input.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TxIn {
    /// The output being spent.
    pub previous_output: OutPoint,
    /// Script signature. Empty for every segwit spend in the graph (BTC-7).
    pub script_sig: Vec<u8>,
    /// Raw 32-bit sequence field (BTC-21, BTC-51).
    pub sequence: u32,
    /// Witness stack items (BTC-7).
    pub witness: Vec<Vec<u8>>,
}

/// A transaction output.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TxOut {
    /// Value in satoshi.
    pub value: u64,
    /// Output script.
    pub script_pubkey: Vec<u8>,
}

/// A Bitcoin transaction (BTC-21).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Transaction {
    /// Raw 32-bit version field.
    pub version: u32,
    /// Consensus lock time.
    pub lock_time: u32,
    /// Inputs in order.
    pub inputs: Vec<TxIn>,
    /// Outputs in order.
    pub outputs: Vec<TxOut>,
}

/// Length in bytes of the compact-size encoding of `n` (SET-0 `cs`).
#[must_use]
pub const fn compact_size_len(n: u64) -> u64 {
    match n {
        0..=252 => 1,
        253..=0xffff => 3,
        0x1_0000..=0xffff_ffff => 5,
        _ => 9,
    }
}

pub(crate) fn write_compact_size(out: &mut Vec<u8>, n: u64) {
    if let Ok(small) = u8::try_from(n) {
        if small < 253 {
            out.push(small);
            return;
        }
    }
    if let Ok(value) = u16::try_from(n) {
        out.push(253);
        out.extend_from_slice(&value.to_le_bytes());
    } else if let Ok(value) = u32::try_from(n) {
        out.push(254);
        out.extend_from_slice(&value.to_le_bytes());
    } else {
        out.push(255);
        out.extend_from_slice(&n.to_le_bytes());
    }
}

fn len_u64(len: usize) -> u64 {
    u64::try_from(len).expect("usize fits in u64 on supported targets")
}

pub(crate) fn sha256d(data: &[u8]) -> [u8; 32] {
    Sha256::digest(Sha256::digest(data)).into()
}

impl TxOut {
    pub(crate) fn write(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.value.to_le_bytes());
        write_compact_size(out, len_u64(self.script_pubkey.len()));
        out.extend_from_slice(&self.script_pubkey);
    }
}

impl Transaction {
    fn has_witness(&self) -> bool {
        self.inputs.iter().any(|input| !input.witness.is_empty())
    }

    fn write(&self, out: &mut Vec<u8>, with_witness: bool) {
        out.extend_from_slice(&self.version.to_le_bytes());
        if with_witness {
            out.extend_from_slice(&[0x00, 0x01]);
        }
        write_compact_size(out, len_u64(self.inputs.len()));
        for input in &self.inputs {
            out.extend_from_slice(&input.previous_output.txid.0);
            out.extend_from_slice(&input.previous_output.vout.to_le_bytes());
            write_compact_size(out, len_u64(input.script_sig.len()));
            out.extend_from_slice(&input.script_sig);
            out.extend_from_slice(&input.sequence.to_le_bytes());
        }
        write_compact_size(out, len_u64(self.outputs.len()));
        for output in &self.outputs {
            output.write(out);
        }
        if with_witness {
            for input in &self.inputs {
                write_compact_size(out, len_u64(input.witness.len()));
                for item in &input.witness {
                    write_compact_size(out, len_u64(item.len()));
                    out.extend_from_slice(item);
                }
            }
        }
        out.extend_from_slice(&self.lock_time.to_le_bytes());
    }

    /// Serialization without witness data; its double SHA-256 is the
    /// transaction identifier (BTC-32).
    #[must_use]
    pub fn serialize_without_witness(&self) -> Vec<u8> {
        let mut out = Vec::new();
        self.write(&mut out, false);
        out
    }

    /// Network serialization: the BIP 144 form when any input carries a
    /// witness, the legacy form otherwise.
    #[must_use]
    pub fn serialize(&self) -> Vec<u8> {
        let mut out = Vec::new();
        self.write(&mut out, self.has_witness());
        out
    }

    /// The transaction identifier. It does not commit to witnesses (BTC-32, BTC-78).
    #[must_use]
    pub fn txid(&self) -> Txid {
        Txid(sha256d(&self.serialize_without_witness()))
    }

    /// Weight in weight units: three times the base size plus the total size.
    #[must_use]
    pub fn weight(&self) -> u64 {
        let base = len_u64(self.serialize_without_witness().len());
        let total = len_u64(self.serialize().len());
        base * 3 + total
    }

    /// Virtual size: weight divided by four, rounded up (BTC-66, SET-35).
    #[must_use]
    pub fn vsize(&self) -> u64 {
        self.weight().div_ceil(4)
    }

    /// Decodes a raw transaction from an untrusted source. Total and
    /// bounded: every length is checked against the remaining input before
    /// anything is allocated (BTC-78, BTC-90).
    pub fn deserialize(raw: &[u8]) -> Result<Self, TxDecodeError> {
        if raw.len() > MAX_RAW_TRANSACTION_BYTES {
            return Err(TxDecodeError::TooLarge);
        }
        let mut reader = Reader { rest: raw };
        let version = reader.u32()?;
        let segwit = reader.rest.len() >= 2 && reader.rest[0] == 0x00;
        if segwit {
            if reader.rest[1] != 0x01 {
                return Err(TxDecodeError::InvalidSegwitFlag);
            }
            reader.take(2)?;
        }
        // An input is at least 41 bytes, an output at least 9.
        let input_count = reader.count(41)?;
        let mut inputs = Vec::with_capacity(input_count);
        for _ in 0..input_count {
            let txid = Txid(reader.array::<32>()?);
            let vout = reader.u32()?;
            let script_sig = reader.var_bytes()?;
            let sequence = reader.u32()?;
            inputs.push(TxIn {
                previous_output: OutPoint { txid, vout },
                script_sig,
                sequence,
                witness: Vec::new(),
            });
        }
        let output_count = reader.count(9)?;
        let mut outputs = Vec::with_capacity(output_count);
        for _ in 0..output_count {
            let value = u64::from_le_bytes(reader.array::<8>()?);
            let script_pubkey = reader.var_bytes()?;
            outputs.push(TxOut {
                value,
                script_pubkey,
            });
        }
        if segwit {
            let mut any = false;
            for input in &mut inputs {
                let items = reader.count(1)?;
                let mut witness = Vec::with_capacity(items);
                for _ in 0..items {
                    witness.push(reader.var_bytes()?);
                }
                any |= !witness.is_empty();
                input.witness = witness;
            }
            if !any {
                return Err(TxDecodeError::InvalidSegwitFlag);
            }
        }
        let lock_time = reader.u32()?;
        if !reader.rest.is_empty() {
            return Err(TxDecodeError::TrailingBytes);
        }
        Ok(Self {
            version,
            lock_time,
            inputs,
            outputs,
        })
    }

    /// The BIP 143 segwit v0 signature hash with `SIGHASH_ALL` for the input
    /// at `input_index`, spending an output of `amount` under `script_code`
    /// (BTC-5). Returns `None` when the index is out of range.
    ///
    /// `script_code` is the bare witness script; its length prefix is added here.
    #[must_use]
    pub fn segwit_v0_sighash_all(
        &self,
        input_index: usize,
        script_code: &[u8],
        amount: u64,
    ) -> Option<[u8; 32]> {
        let input = self.inputs.get(input_index)?;

        let mut prevouts = Vec::with_capacity(self.inputs.len() * 36);
        let mut sequences = Vec::with_capacity(self.inputs.len() * 4);
        for each in &self.inputs {
            prevouts.extend_from_slice(&each.previous_output.txid.0);
            prevouts.extend_from_slice(&each.previous_output.vout.to_le_bytes());
            sequences.extend_from_slice(&each.sequence.to_le_bytes());
        }
        let mut outputs = Vec::new();
        for output in &self.outputs {
            output.write(&mut outputs);
        }

        let mut preimage = Vec::with_capacity(156 + script_code.len());
        preimage.extend_from_slice(&self.version.to_le_bytes());
        preimage.extend_from_slice(&sha256d(&prevouts));
        preimage.extend_from_slice(&sha256d(&sequences));
        preimage.extend_from_slice(&input.previous_output.txid.0);
        preimage.extend_from_slice(&input.previous_output.vout.to_le_bytes());
        write_compact_size(&mut preimage, len_u64(script_code.len()));
        preimage.extend_from_slice(script_code);
        preimage.extend_from_slice(&amount.to_le_bytes());
        preimage.extend_from_slice(&input.sequence.to_le_bytes());
        preimage.extend_from_slice(&sha256d(&outputs));
        preimage.extend_from_slice(&self.lock_time.to_le_bytes());
        preimage.extend_from_slice(&u32::from(SIGHASH_ALL).to_le_bytes());
        Some(sha256d(&preimage))
    }
}

struct Reader<'a> {
    rest: &'a [u8],
}

impl<'a> Reader<'a> {
    fn take(&mut self, len: usize) -> Result<&'a [u8], TxDecodeError> {
        if self.rest.len() < len {
            return Err(TxDecodeError::Truncated);
        }
        let (head, tail) = self.rest.split_at(len);
        self.rest = tail;
        Ok(head)
    }

    fn array<const N: usize>(&mut self) -> Result<[u8; N], TxDecodeError> {
        let mut out = [0u8; N];
        out.copy_from_slice(self.take(N)?);
        Ok(out)
    }

    fn u32(&mut self) -> Result<u32, TxDecodeError> {
        Ok(u32::from_le_bytes(self.array::<4>()?))
    }

    fn compact_size(&mut self) -> Result<u64, TxDecodeError> {
        let first = self.take(1)?[0];
        let (value, minimum) = match first {
            253 => (u64::from(u16::from_le_bytes(self.array::<2>()?)), 253),
            254 => (u64::from(u32::from_le_bytes(self.array::<4>()?)), 0x1_0000),
            255 => (u64::from_le_bytes(self.array::<8>()?), 0x1_0000_0000),
            small => (u64::from(small), 0),
        };
        if value < minimum {
            return Err(TxDecodeError::NonMinimalCompactSize);
        }
        Ok(value)
    }

    /// Reads an element count and checks that `count * min_element_len`
    /// bytes can still follow, so a hostile count never drives an allocation.
    fn count(&mut self, min_element_len: usize) -> Result<usize, TxDecodeError> {
        let count =
            usize::try_from(self.compact_size()?).map_err(|_| TxDecodeError::LengthOutOfBounds)?;
        let needed = count
            .checked_mul(min_element_len)
            .ok_or(TxDecodeError::LengthOutOfBounds)?;
        if needed > self.rest.len() {
            return Err(TxDecodeError::LengthOutOfBounds);
        }
        Ok(count)
    }

    fn var_bytes(&mut self) -> Result<Vec<u8>, TxDecodeError> {
        let len = self.count(1)?;
        Ok(self.take(len)?.to_vec())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use bitcoin::{
        consensus::encode::{deserialize as oracle_deserialize, serialize as oracle_serialize},
        hashes::Hash as _,
        sighash::{EcdsaSighashType, SighashCache},
        Amount,
    };
    use rand_chacha::ChaCha20Rng;
    use rand_core::{RngCore, SeedableRng};

    use super::*;

    /// A pseudo-random but structurally valid transaction.
    pub(crate) fn sample_transaction(
        seed: u8,
        inputs: usize,
        outputs: usize,
        witness: bool,
    ) -> Transaction {
        let mut rng = ChaCha20Rng::from_seed([seed; 32]);
        let mut bytes = |len: usize| {
            let mut out = vec![0u8; len];
            rng.fill_bytes(&mut out);
            out
        };
        let inputs = (0..inputs)
            .map(|index| {
                let mut txid = [0u8; 32];
                txid.copy_from_slice(&bytes(32));
                TxIn {
                    previous_output: OutPoint {
                        txid: Txid(txid),
                        vout: u32::try_from(index).expect("small"),
                    },
                    script_sig: Vec::new(),
                    sequence: 0xffff_fffd,
                    witness: if witness {
                        vec![bytes(71), bytes(33)]
                    } else {
                        Vec::new()
                    },
                }
            })
            .collect();
        let outputs = (0..outputs)
            .map(|index| TxOut {
                value: 10_000 + u64::try_from(index).expect("small") * 777,
                script_pubkey: {
                    let mut script = vec![0x00, 0x14];
                    script.extend_from_slice(&bytes(20));
                    script
                },
            })
            .collect();
        Transaction {
            version: 2,
            lock_time: 0,
            inputs,
            outputs,
        }
    }

    pub(crate) fn oracle(tx: &Transaction) -> bitcoin::Transaction {
        oracle_deserialize(&tx.serialize()).expect("the oracle accepts our serialization")
    }

    #[test]
    fn serialization_identifier_and_weight_agree_with_the_oracle() {
        for (seed, inputs, outputs, witness) in [
            (1, 1, 1, false),
            (2, 1, 2, true),
            (3, 3, 5, true),
            (4, 25, 2, false),
            (5, 2, 1, true),
        ] {
            let tx = sample_transaction(seed, inputs, outputs, witness);
            let theirs = oracle(&tx);
            assert_eq!(oracle_serialize(&theirs), tx.serialize());
            assert_eq!(
                theirs.compute_txid().to_byte_array(),
                tx.txid().to_consensus_bytes()
            );
            assert_eq!(theirs.weight().to_wu(), tx.weight());
            assert_eq!(u64::try_from(theirs.vsize()).expect("fits"), tx.vsize());
            assert_eq!(theirs.compute_txid().to_string(), tx.txid().to_string());
            // Round trip through our own decoder.
            assert_eq!(
                Transaction::deserialize(&tx.serialize()).expect("decodes"),
                tx
            );
            // The identifier ignores witnesses (BTC-32).
            let mut stripped = tx.clone();
            for input in &mut stripped.inputs {
                input.witness.clear();
            }
            assert_eq!(stripped.txid(), tx.txid());
        }
    }

    #[test]
    fn sighash_agrees_with_the_oracle() {
        let script_code: Vec<u8> = (0..70).collect();
        for (seed, inputs) in [(10, 1), (11, 3)] {
            let mut tx = sample_transaction(seed, inputs, 2, false);
            tx.version = 3;
            tx.inputs[0].sequence = 30;
            let theirs = oracle(&tx);
            let mut cache = SighashCache::new(&theirs);
            for index in 0..inputs {
                let expected = cache
                    .p2wsh_signature_hash(
                        index,
                        bitcoin::Script::from_bytes(&script_code),
                        Amount::from_sat(123_456),
                        EcdsaSighashType::All,
                    )
                    .expect("valid index");
                assert_eq!(
                    tx.segwit_v0_sighash_all(index, &script_code, 123_456),
                    Some(expected.to_byte_array())
                );
            }
            assert_eq!(
                tx.segwit_v0_sighash_all(inputs, &script_code, 123_456),
                None
            );
        }
    }

    #[test]
    fn sighash_commits_to_every_field() {
        // BTC-9: the timelock exists only because the signature commits to the sequence.
        let script_code = [0x51u8; 70];
        let tx = sample_transaction(12, 1, 1, false);
        let base = tx
            .segwit_v0_sighash_all(0, &script_code, 50_000)
            .expect("index 0");
        let mut variants = Vec::new();
        let mut edit = |change: &dyn Fn(&mut Transaction)| {
            let mut copy = tx.clone();
            change(&mut copy);
            variants.push(
                copy.segwit_v0_sighash_all(0, &script_code, 50_000)
                    .expect("index 0"),
            );
        };
        edit(&|t| t.version = 3);
        edit(&|t| t.lock_time = 1);
        edit(&|t| t.inputs[0].sequence = 1);
        edit(&|t| t.inputs[0].previous_output.vout = 7);
        edit(&|t| t.inputs[0].previous_output.txid.0[0] ^= 1);
        edit(&|t| t.outputs[0].value += 1);
        edit(&|t| t.outputs[0].script_pubkey[5] ^= 1);
        variants.push(
            tx.segwit_v0_sighash_all(0, &script_code, 50_001)
                .expect("index 0"),
        );
        variants.push(
            tx.segwit_v0_sighash_all(0, &[0x52u8; 70], 50_000)
                .expect("index 0"),
        );
        for variant in variants {
            assert_ne!(variant, base);
        }
    }

    #[test]
    fn compact_size_boundaries() {
        for (value, len) in [
            (0u64, 1u64),
            (252, 1),
            (253, 3),
            (0xffff, 3),
            (0x1_0000, 5),
            (0xffff_ffff, 5),
            (0x1_0000_0000, 9),
        ] {
            assert_eq!(compact_size_len(value), len);
            let mut out = Vec::new();
            write_compact_size(&mut out, value);
            assert_eq!(len_u64(out.len()), len);
            let mut reader = Reader { rest: &out };
            assert_eq!(reader.compact_size(), Ok(value));
        }
        let mut reader = Reader {
            rest: &[253, 252, 0],
        };
        assert_eq!(
            reader.compact_size(),
            Err(TxDecodeError::NonMinimalCompactSize)
        );
    }

    #[test]
    fn decoder_is_total_and_bounded() {
        let good = sample_transaction(20, 2, 2, true).serialize();
        for cut in 0..good.len() {
            assert!(Transaction::deserialize(&good[..cut]).is_err());
        }
        let mut trailing = good.clone();
        trailing.push(0);
        assert_eq!(
            Transaction::deserialize(&trailing),
            Err(TxDecodeError::TrailingBytes)
        );
        assert_eq!(
            Transaction::deserialize(&vec![0u8; MAX_RAW_TRANSACTION_BYTES + 1]),
            Err(TxDecodeError::TooLarge)
        );
        // A count of 2^32 inputs in a five-byte body must not allocate.
        let hostile = [2, 0, 0, 0, 254, 0, 0, 0, 1, 0];
        assert_eq!(
            Transaction::deserialize(&hostile),
            Err(TxDecodeError::LengthOutOfBounds)
        );
        // Unknown segwit flag.
        let mut bad_flag = good.clone();
        bad_flag[5] = 2;
        assert_eq!(
            Transaction::deserialize(&bad_flag),
            Err(TxDecodeError::InvalidSegwitFlag)
        );

        let mut rng = ChaCha20Rng::from_seed([21; 32]);
        for _ in 0..3000 {
            let mut noise = good.clone();
            let index = usize::try_from(rng.next_u32()).expect("fits") % noise.len();
            noise[index] ^= u8::try_from(rng.next_u32() & 0xff).expect("masked");
            let ours = Transaction::deserialize(&noise);
            // Whatever we accept, the oracle accepts identically.
            if let Ok(tx) = ours {
                let theirs: bitcoin::Transaction =
                    oracle_deserialize(&noise).expect("oracle agrees");
                assert_eq!(
                    theirs.compute_txid().to_byte_array(),
                    tx.txid().to_consensus_bytes()
                );
            }
        }
    }
}
