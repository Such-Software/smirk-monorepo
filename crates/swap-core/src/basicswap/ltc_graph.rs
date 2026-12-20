//! Public-data graph for BasicSwap v0.19.0 ordinary native SegWit Litecoin.
//!
//! This constructs and checks transaction templates. A supplied lock transaction
//! does not prove funding, input ownership, SegWit prevouts, nonmalleability,
//! unspentness, inclusion, change ownership, fee policy, or deadline safety.
//! Signatures, adaptor proofs, custody, chain admission and broadcast are absent.

use super::chain_pair::UtxoAsset;
use super::{Error, Result};
use bitcoin::{
    absolute::LockTime,
    consensus::{deserialize, serialize},
    hashes::Hash,
    opcodes::all::{OP_CHECKMULTISIG, OP_CHECKSIG, OP_CSV, OP_DROP, OP_ELSE, OP_ENDIF, OP_IF},
    script::Builder,
    secp256k1::PublicKey,
    sighash::{EcdsaSighashType, SighashCache},
    transaction::Version,
    Amount, OutPoint, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Witness,
};
use sha2::{Digest, Sha256};

#[cfg(test)]
const MAX_MONEY: u64 = 84_000_000 * 100_000_000;
const MAX_LOCK_BYTES: usize = 100_000;
const MAX_LOCK_ITEMS: usize = 256;
const TIME_FLAG: u32 = 1 << 22;
const CLAIM_FEE_BUFFER: u64 = 12;
const P2WPKH_DUST: u64 = 294;
const P2WSH_DUST: u64 = 330;

/// Canonical, enabled BIP68 relative delay. The two negotiated delays share a mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CsvDelay(u32);
impl CsvDelay {
    pub fn from_sequence(sequence: u32) -> Result<Self> {
        if sequence & !(TIME_FLAG | 0xffff) != 0 || sequence & 0xffff == 0 {
            return Err(Error("CSV delay has disabled, reserved, or zero bits"));
        }
        Ok(Self(sequence))
    }
    pub fn blocks(blocks: u16) -> Result<Self> {
        Self::from_sequence(u32::from(blocks))
    }
    /// Round upwards to BIP68's 512-second units, as BasicSwap does.
    pub fn seconds(seconds: u32) -> Result<Self> {
        let units = seconds
            .checked_add(511)
            .ok_or(Error("CSV seconds overflow"))?
            / 512;
        if units > 0xffff {
            return Err(Error("CSV seconds exceed BIP68 range"));
        }
        Self::from_sequence(TIME_FLAG | units)
    }
    pub fn sequence(self) -> u32 {
        self.0
    }
}

/// Explicit satoshis per 1000 virtual bytes, bounded by upstream's default maximum.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FeeRate(u64);
impl FeeRate {
    pub fn sat_per_kvb(value: u64) -> Result<Self> {
        if value == 0 || value > 10_000_000 {
            return Err(Error("fee rate outside graph bounds"));
        }
        Ok(Self(value))
    }
    /// Stock BasicSwap offers use a minimum of one atomic unit per vbyte for
    /// both supported UTXO chains. Unlike a wallet send we cannot raise the
    /// peer's signed rate. Keep historical graph decoding on sat_per_kvb.
    pub(in crate::basicswap) fn for_new_swap(value: u64, amount: u64) -> Result<Self> {
        let rate = Self::sat_per_kvb(value)?;
        if value < 1_000 {
            return Err(Error("swap fee below 1 sat/vB relay floor"));
        }
        // The ordinary SegWit refund and refund-spend are each 150 vB with
        // the maximum-size signatures reserved in Graph::build.
        let fee = (rate.0 * 150).div_ceil(1_000);
        if amount < fee * 2 + P2WPKH_DUST {
            return Err(Error("swap fees leave no spendable refund"));
        }
        Ok(rate)
    }

    pub fn value(self) -> u64 {
        self.0
    }
    fn fee(self, tx: &Transaction, witness: &[Vec<u8>]) -> Result<u64> {
        let mut sized = tx.clone();
        sized.input[0].witness = Witness::from_slice(witness);
        let size = u64::try_from(sized.vsize()).map_err(|_| Error("transaction size overflow"))?;
        self.0
            .checked_mul(size)
            .and_then(|n| n.checked_add(999))
            .map(|n| n / 1000)
            .ok_or(Error("fee arithmetic overflow"))
    }
}

/// A native P2WPKH destination, supplied as its public hash160.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Destination([u8; 20]);
impl Destination {
    pub fn p2wpkh(hash: [u8; 20]) -> Self {
        Self(hash)
    }
    pub fn script(self) -> ScriptBuf {
        Builder::new().push_int(0).push_slice(self.0).into_script()
    }
}

/// Public graph inputs only. Negotiation, authentication and policy admission are separate.
///
/// Same-mode unequal delays are representable here, but ordinary protocol-v7
/// LTC/WOW offers use equal negotiated delays and a minimum time-based policy.
/// This type does not admit such offers or establish response margins. The
/// refund-spend's fixed one-block delay has a different origin from lock1/lock2.
#[derive(Clone, Debug)]
pub struct Terms {
    asset: UtxoAsset,
    leader: [u8; 33],
    follower: [u8; 33],
    amount: u64,
    lock1: CsvDelay,
    lock2: CsvDelay,
    fee_rate: FeeRate,
    leader_destination: Destination,
    follower_destination: Destination,
}
impl Terms {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        leader: [u8; 33],
        follower: [u8; 33],
        amount: u64,
        lock1: CsvDelay,
        lock2: CsvDelay,
        fee_rate: FeeRate,
        leader_destination: Destination,
        follower_destination: Destination,
    ) -> Result<Self> {
        Self::new_for_asset(
            UtxoAsset::Litecoin,
            leader,
            follower,
            amount,
            lock1,
            lock2,
            fee_rate,
            leader_destination,
            follower_destination,
        )
    }
    #[allow(clippy::too_many_arguments)]
    pub fn new_for_asset(
        asset: UtxoAsset,
        leader: [u8; 33],
        follower: [u8; 33],
        amount: u64,
        lock1: CsvDelay,
        lock2: CsvDelay,
        fee_rate: FeeRate,
        leader_destination: Destination,
        follower_destination: Destination,
    ) -> Result<Self> {
        PublicKey::from_slice(&leader).map_err(|_| Error("invalid leader public key"))?;
        PublicKey::from_slice(&follower).map_err(|_| Error("invalid follower public key"))?;
        if leader == follower {
            return Err(Error("role public keys must differ"));
        }
        if !(P2WSH_DUST..=asset.max_money()).contains(&amount) {
            return Err(Error(match asset {
                UtxoAsset::Litecoin => "swap amount outside Litecoin range or dust bound",
                UtxoAsset::Bitcoin => "swap amount outside Bitcoin range or dust bound",
            }));
        }
        if lock1.0 & TIME_FLAG != lock2.0 & TIME_FLAG {
            return Err(Error("negotiated CSV delays use different modes"));
        }
        Ok(Self {
            asset,
            leader,
            follower,
            amount,
            lock1,
            lock2,
            fee_rate,
            leader_destination,
            follower_destination,
        })
    }
    pub fn asset(&self) -> UtxoAsset {
        self.asset
    }
    pub fn leader_key(&self) -> &[u8; 33] {
        &self.leader
    }
    pub fn follower_key(&self) -> &[u8; 33] {
        &self.follower
    }
    pub fn lock_script(&self) -> ScriptBuf {
        Builder::new()
            .push_int(2)
            .push_slice(self.leader)
            .push_slice(self.follower)
            .push_int(2)
            .push_opcode(OP_CHECKMULTISIG)
            .into_script()
    }
    pub fn refund_script(&self) -> ScriptBuf {
        Builder::new()
            .push_opcode(OP_IF)
            .push_int(1)
            .push_opcode(OP_CSV)
            .push_opcode(OP_DROP)
            .push_int(2)
            .push_slice(self.leader)
            .push_slice(self.follower)
            .push_int(2)
            .push_opcode(OP_CHECKMULTISIG)
            .push_opcode(OP_ELSE)
            .push_int(i64::from(self.lock2.0))
            .push_opcode(OP_CSV)
            .push_opcode(OP_DROP)
            .push_slice(self.follower)
            .push_opcode(OP_CHECKSIG)
            .push_opcode(OP_ENDIF)
            .into_script()
    }
    pub fn lock_output(&self) -> TxOut {
        TxOut {
            value: Amount::from_sat(self.amount),
            script_pubkey: self.lock_script().to_p2wsh(),
        }
    }
}

/// A structural lock transaction only. No funding evidence is implied.
#[derive(Clone, Debug)]
pub struct SuppliedLockTransaction(Transaction);
impl SuppliedLockTransaction {
    pub fn decode(bytes: &[u8]) -> Result<Self> {
        Self::decode_for_asset(UtxoAsset::Litecoin, bytes)
    }
    pub fn decode_for_asset(asset: UtxoAsset, bytes: &[u8]) -> Result<Self> {
        if bytes.len() > MAX_LOCK_BYTES {
            return Err(Error("supplied lock transaction exceeds size bound"));
        }
        let tx: Transaction =
            deserialize(bytes).map_err(|_| Error("invalid supplied lock encoding"))?;
        if serialize(&tx) != bytes {
            return Err(Error("noncanonical supplied lock encoding"));
        }
        if tx.version != Version::TWO || tx.lock_time != LockTime::ZERO {
            return Err(Error("supplied lock requires version 2 and zero locktime"));
        }
        if tx.input.is_empty()
            || tx.input.len() > MAX_LOCK_ITEMS
            || tx.output.is_empty()
            || tx.output.len() > MAX_LOCK_ITEMS
        {
            return Err(Error("supplied lock input or output count outside bounds"));
        }
        let mut seen = std::collections::HashSet::new();
        for input in &tx.input {
            if input.previous_output.is_null() || !seen.insert(input.previous_output) {
                return Err(Error("supplied lock has null or duplicate input"));
            }
            if !input.script_sig.is_empty() {
                return Err(Error("supplied lock requires empty input scriptSig"));
            }
        }
        output_money_bound(&tx, asset)?;
        Ok(Self(tx))
    }
    pub fn transaction(&self) -> &Transaction {
        &self.0
    }
}

fn output_money_bound(tx: &Transaction, asset: UtxoAsset) -> Result<()> {
    let mut total = 0_u64;
    for output in &tx.output {
        total = total
            .checked_add(output.value.to_sat())
            .ok_or(Error("supplied lock output sum overflow"))?;
        if total > asset.max_money() {
            return Err(Error(match asset {
                UtxoAsset::Litecoin => "supplied lock outputs exceed Litecoin range",
                UtxoAsset::Bitcoin => "supplied lock outputs exceed Bitcoin range",
            }));
        }
    }
    Ok(())
}

/// Unsigned templates. Validation compares canonical complete transaction bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Graph {
    pub asset: UtxoAsset,
    pub refund: Transaction,
    pub refund_spend: Transaction,
    pub swipe: Transaction,
    pub claim: Transaction,
}
impl Graph {
    pub fn build(lock: &SuppliedLockTransaction, terms: &Terms) -> Result<Self> {
        // A lock decoded through the legacy wrapper still needs the selected chain bound.
        output_money_bound(lock.transaction(), terms.asset)?;
        let expected = terms.lock_output();
        let mut matches = lock
            .0
            .output
            .iter()
            .enumerate()
            .filter(|(_, output)| output.script_pubkey == expected.script_pubkey);
        let Some((index, actual)) = matches.next() else {
            return Err(Error("swap lock output missing"));
        };
        if matches.next().is_some() {
            return Err(Error("duplicate swap lock output"));
        }
        if actual != &expected {
            return Err(Error("swap lock output amount mismatch"));
        }
        let vout = u32::try_from(index).map_err(|_| Error("swap output index overflow"))?;
        let lock_prevout = OutPoint::new(lock.0.compute_txid(), vout);
        let lock_script = terms.lock_script();
        let refund_script = terms.refund_script();
        let multisig = vec![vec![], vec![0; 72], vec![0; 72], vec![0; lock_script.len()]];
        let mut refund = child(
            lock_prevout,
            terms.lock1.0,
            expected.value,
            refund_script.to_p2wsh(),
        );
        let refund_fee = terms.fee_rate.fee(&refund, &multisig)?;
        subtract_fee(&mut refund, refund_fee, P2WSH_DUST)?;
        let refund_prevout = OutPoint::new(refund.compute_txid(), 0);
        let refund_value = refund.output[0].value;
        let mut refund_spend = child(
            refund_prevout,
            1,
            refund_value,
            terms.leader_destination.script(),
        );
        let refund_witness = vec![
            vec![],
            vec![0; 72],
            vec![0; 72],
            vec![1],
            vec![0; refund_script.len()],
        ];
        let fee = terms.fee_rate.fee(&refund_spend, &refund_witness)?;
        subtract_fee(&mut refund_spend, fee, P2WPKH_DUST)?;
        let mut swipe = child(
            refund_prevout,
            terms.lock2.0,
            refund_value,
            terms.follower_destination.script(),
        );
        let swipe_witness = vec![vec![0; 72], vec![], vec![0; refund_script.len()]];
        let fee = terms.fee_rate.fee(&swipe, &swipe_witness)?;
        subtract_fee(&mut swipe, fee, P2WPKH_DUST)?;
        let mut claim = child(
            lock_prevout,
            0,
            expected.value,
            terms.follower_destination.script(),
        );
        let fee = refund_fee
            .checked_add(CLAIM_FEE_BUFFER)
            .ok_or(Error("claim fee overflow"))?;
        subtract_fee(&mut claim, fee, P2WPKH_DUST)?;
        Ok(Self {
            asset: terms.asset,
            refund,
            refund_spend,
            swipe,
            claim,
        })
    }
    pub fn asset(&self) -> UtxoAsset {
        self.asset
    }
    pub fn validate(&self, lock: &SuppliedLockTransaction, terms: &Terms) -> Result<()> {
        if self != &Self::build(lock, terms)? {
            return Err(Error(
                "transaction graph differs from canonical public terms",
            ));
        }
        Ok(())
    }
    /// Canonical public graph identity. This does not establish funding or inclusion.
    pub fn digest(&self, lock: &SuppliedLockTransaction, terms: &Terms) -> Result<[u8; 32]> {
        self.validate(lock, terms)?;
        let mut h = Sha256::new();
        match self.asset {
            UtxoAsset::Litecoin => {
                h.update(b"Smirk/BasicSwap/v7/ltc-wow-mainnet/stock196/graph/v1\0")
            }
            UtxoAsset::Bitcoin => h.update(b"Smirk/BasicSwap/bitcoin-mainnet/graph/v1\0"),
        }
        for bytes in [
            serialize(lock.transaction()),
            serialize(&self.refund),
            serialize(&self.refund_spend),
            serialize(&self.swipe),
            serialize(&self.claim),
            terms.lock_script().into_bytes(),
            terms.refund_script().into_bytes(),
        ] {
            h.update(
                u32::try_from(bytes.len())
                    .map_err(|_| Error("statement graph length overflow"))?
                    .to_be_bytes(),
            );
            h.update(bytes);
        }
        Ok(h.finalize().into())
    }
    /// BIP143 SIGHASH_ALL, in refund/refund-spend/swipe/claim order.
    pub fn sighashes(
        &self,
        lock: &SuppliedLockTransaction,
        terms: &Terms,
    ) -> Result<[[u8; 32]; 4]> {
        self.validate(lock, terms)?;
        let lock_script = terms.lock_script();
        let refund_script = terms.refund_script();
        let mut hashes = [[0; 32]; 4];
        for (i, (tx, script, value)) in [
            (&self.refund, &lock_script, Amount::from_sat(terms.amount)),
            (
                &self.refund_spend,
                &refund_script,
                self.refund.output[0].value,
            ),
            (&self.swipe, &refund_script, self.refund.output[0].value),
            (&self.claim, &lock_script, Amount::from_sat(terms.amount)),
        ]
        .into_iter()
        .enumerate()
        {
            hashes[i] = SighashCache::new(tx)
                .p2wsh_signature_hash(0, script, value, EcdsaSighashType::All)
                .map_err(|_| Error("graph signature hash construction failed"))?
                .to_byte_array();
        }
        Ok(hashes)
    }
}
fn child(
    previous_output: OutPoint,
    sequence: u32,
    value: Amount,
    script_pubkey: ScriptBuf,
) -> Transaction {
    Transaction {
        version: Version::TWO,
        lock_time: LockTime::ZERO,
        input: vec![TxIn {
            previous_output,
            script_sig: ScriptBuf::new(),
            sequence: Sequence(sequence),
            witness: Witness::new(),
        }],
        output: vec![TxOut {
            value,
            script_pubkey,
        }],
    }
}
fn subtract_fee(tx: &mut Transaction, fee: u64, dust: u64) -> Result<()> {
    let remaining = tx.output[0]
        .value
        .to_sat()
        .checked_sub(fee)
        .ok_or(Error("fee exceeds output value"))?;
    if remaining < dust {
        return Err(Error("fee leaves dust or zero output"));
    }
    tx.output[0].value = Amount::from_sat(remaining);
    Ok(())
}

#[cfg(test)]
mod tests;
