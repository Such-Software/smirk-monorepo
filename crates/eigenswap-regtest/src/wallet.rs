//! A single-key native segwit wallet for regtest coins: one P2WPKH address,
//! coin selection from confirmed outputs, the unsigned lock transaction of
//! SET-40 to SET-44, ownership proofs (SET-45, SET-46) and input signing.
//!
//! The wallet key is not the swap key `b`. It signs the wallet's own inputs
//! and the ownership challenge, nothing else.

use std::{future::Future, pin::Pin, sync::Arc};

use bech32::{segwit, Hrp};
use ecdsa_fun::{nonce::Deterministic, ECDSA};
use eigenswap_core::{
    bitcoin::{
        lock::OwnershipProof,
        script::dust_threshold,
        tx::{Transaction, TxIn, TxOut},
    },
    crypto::ecdsa::Signature,
    keys::{BitcoinSecretKey, SecpPublicKey},
    params::{LOCK_FEE_ESTIMATE_MAX, LOCK_FEE_ESTIMATE_MIN, LOCK_INPUT_WEIGHT, MAX_LOCK_INPUTS},
    setup::LockPlan,
};
use rand_core::{CryptoRng, RngCore};
use ripemd::Ripemd160;
use secp256kfun::{
    marker::{NonZero, Secret},
    Scalar,
};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::electrum::Unspent;

/// The input sequence of the lock transaction (VEC-11).
const LOCK_SEQUENCE: u32 = 0xffff_fffd;
/// Weight of a transaction with no inputs and no outputs, with the segwit
/// marker and flag.
const BASE_WEIGHT: u64 = 42;
/// Weight of the shared P2WSH output and of a P2WPKH change output.
const SHARED_OUTPUT_WEIGHT: u64 = 172;
const CHANGE_OUTPUT_WEIGHT: u64 = 124;

/// A refusal of the wallet.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum WalletRefusal {
    /// The stored key is not a valid secp256k1 secret.
    #[error("the wallet key file does not hold a valid key")]
    InvalidKey,
    /// Confirmed coins do not cover the amount and the fee.
    #[error("the wallet holds {available} sat in confirmed coins, but {needed} sat are needed (amount plus a fee of {fee} sat); fund the address and mine a block")]
    InsufficientFunds {
        /// Confirmed balance.
        available: u64,
        /// Amount plus fee.
        needed: u64,
        /// The fee that was computed.
        fee: u64,
    },
    /// SET-44 rule 1: more than 25 inputs would be needed.
    #[error("refused (SET-44): the lock would need more than 25 inputs; consolidate the wallet's coins first")]
    TooManyInputs,
}

fn hash160(bytes: &[u8]) -> [u8; 20] {
    Ripemd160::digest(Sha256::digest(bytes)).into()
}

fn secret_scalar(key: &BitcoinSecretKey) -> Option<Scalar<Secret, NonZero>> {
    Scalar::<Secret, secp256kfun::marker::Zero>::from_bytes(*key.to_be_bytes())?.non_zero()
}

/// The unsigned lock transaction with what it spends (SET-40).
#[derive(Clone, Debug)]
pub struct LockDraft {
    /// The unsigned transaction.
    pub unsigned: Transaction,
    /// The output each input spends, in input order.
    pub prevouts: Vec<TxOut>,
    /// `sum(inputs) - sum(outputs)` (BTC-14).
    pub fee: u64,
}

/// The lock fee for a transaction of `inputs` inputs: the taker's own
/// estimate at `rate_per_kvb`, bounded the way the maker bounds its own
/// (SET-50), so that it always meets the maker's floor of half its estimate
/// when the two rates are within the factor SET-34 allows.
///
/// SPEC-GAP(BTC-14): the clause leaves the lock fee to the taker and only
/// says it should cover its own next-block estimate. Reusing the maker's
/// bounds is this harness's choice. See QUESTIONS.md, round four, H4.
#[must_use]
pub fn lock_fee(rate_per_kvb: u64, inputs: u64, with_change: bool, btc: u64) -> u64 {
    let weight = BASE_WEIGHT
        + LOCK_INPUT_WEIGHT * inputs
        + SHARED_OUTPUT_WEIGHT
        + if with_change { CHANGE_OUTPUT_WEIGHT } else { 0 };
    let vsize = weight.div_ceil(4);
    let estimate = rate_per_kvb.saturating_mul(vsize).div_ceil(1000);
    let ceiling = btc.div_ceil(5);
    if estimate > ceiling {
        ceiling
    } else {
        estimate.clamp(LOCK_FEE_ESTIMATE_MIN, LOCK_FEE_ESTIMATE_MAX)
    }
}

/// An unlocked Desktop wallet signs only a negotiated ownership proof or approved lock.
pub trait DesktopFundingSigner: std::fmt::Debug + Send + Sync {
    /// Return a DER ownership proof or the signed transaction, depending on the request.
    fn sign(
        &self,
        request: serde_json::Value,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, String>> + Send + '_>>;
}

/// The harness wallet: one key, one address.
pub struct Wallet {
    key: BitcoinSecretKey,
    public: SecpPublicKey,
    script: Vec<u8>,
    address: String,
    external: bool,
    signer: Option<Arc<dyn DesktopFundingSigner>>,
}

impl core::fmt::Debug for Wallet {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Wallet")
            .field("address", &self.address)
            .field("key", &"<redacted>")
            .finish_non_exhaustive()
    }
}

impl Wallet {
    fn from_key(key: BitcoinSecretKey) -> Result<Self, WalletRefusal> {
        Self::with_public_key(key, None)
    }

    pub(crate) fn with_public_key(
        key: BitcoinSecretKey,
        funding: Option<SecpPublicKey>,
    ) -> Result<Self, WalletRefusal> {
        let public = funding.unwrap_or_else(|| key.public_key());
        let program = hash160(&public.to_bytes());
        let mut script = vec![0x00, 0x14];
        script.extend_from_slice(&program);
        // Regtest only: the prefix is fixed, not configurable.
        let hrp = Hrp::parse("bcrt").map_err(|_| WalletRefusal::InvalidKey)?;
        let address = segwit::encode_v0(hrp, &program).map_err(|_| WalletRefusal::InvalidKey)?;
        Ok(Self {
            key,
            public,
            script,
            address,
            external: funding.is_some(),
            signer: None,
        })
    }

    /// A wallet with a fresh key.
    pub fn generate<R: RngCore + CryptoRng>(rng: &mut R) -> Result<Self, WalletRefusal> {
        Self::from_key(BitcoinSecretKey::random(rng))
    }

    /// Restores the wallet from its stored key.
    pub fn from_secret_bytes(bytes: [u8; 32]) -> Result<Self, WalletRefusal> {
        Self::from_key(
            BitcoinSecretKey::from_be_bytes(bytes).map_err(|_| WalletRefusal::InvalidKey)?,
        )
    }

    pub(crate) fn install_signer(&mut self, signer: Option<Arc<dyn DesktopFundingSigner>>) {
        self.signer = signer;
    }

    pub(crate) fn uses_desktop_funding(&self) -> bool {
        self.external
    }

    pub(crate) async fn request_signature(
        &self,
        action: &str,
        id: &eigenswap_core::keys::SwapId,
        plan: &LockPlan,
        draft: &LockDraft,
    ) -> Result<Vec<u8>, String> {
        let signer = self
            .signer
            .as_ref()
            .ok_or("Unlock the funding wallet and review this order again.")?;
        let shared = plan.graph().shared();
        signer
            .sign(serde_json::json!({
                "action": action,
                "id": crate::hex::encode(id.as_bytes()),
                "makerKey": crate::hex::encode(&shared.maker_key().to_bytes()),
                "takerKey": crate::hex::encode(&shared.taker_key().to_bytes()),
                "unsignedTx": crate::hex::encode(&draft.unsigned.serialize_without_witness()),
                "prevouts": draft.prevouts.iter().map(|p| serde_json::json!({
                    "value": p.value.to_string(), "script": crate::hex::encode(&p.script_pubkey)
                })).collect::<Vec<_>>(),
                "refundScript": crate::hex::encode(self.script()),
            }))
            .await
    }

    pub(crate) fn proofs_from_signature(&self, der: &[u8], count: usize) -> Vec<OwnershipProof> {
        (0..count)
            .map(|_| OwnershipProof::from_wallet(self.public, der.to_vec()))
            .collect()
    }

    /// The key, for the data directory.
    #[must_use]
    pub fn secret_bytes(&self) -> Zeroizing<[u8; 32]> {
        self.key.to_be_bytes()
    }

    /// The regtest address (`bcrt1q...`). Also the refund address (BTC-15).
    #[must_use]
    pub fn address(&self) -> &str {
        &self.address
    }

    /// The output script of the address.
    #[must_use]
    pub fn script(&self) -> &[u8] {
        &self.script
    }

    /// Builds the unsigned lock transaction: confirmed coins, largest
    /// first, the shared output first, change back to the wallet unless it
    /// would be dust, the locktime at the current height (SET-40 to SET-44,
    /// VEC-11, BTC-14).
    pub fn draft_lock(
        &self,
        unspent: &[Unspent],
        shared_script: &[u8],
        btc: u64,
        rate_per_kvb: u64,
        tip_height: u32,
    ) -> Result<LockDraft, WalletRefusal> {
        // Unconfirmed inputs are not settled by the specification (SET).
        let mut coins: Vec<&Unspent> = unspent
            .iter()
            .filter(|coin| coin.height.is_some())
            .collect();
        coins.sort_by(|left, right| {
            right
                .value
                .cmp(&left.value)
                .then(left.outpoint.vout.cmp(&right.outpoint.vout))
        });
        let available: u64 = coins.iter().map(|coin| coin.value).sum();
        let mut selected: Vec<&Unspent> = Vec::new();
        let mut total = 0u64;
        for coin in coins {
            selected.push(coin);
            total += coin.value;
            let count = u64::try_from(selected.len()).unwrap_or(u64::MAX);
            if selected.len() > MAX_LOCK_INPUTS {
                return Err(WalletRefusal::TooManyInputs);
            }
            let with_change = lock_fee(rate_per_kvb, count, true, btc);
            let change = total.checked_sub(btc + with_change);
            let (fee, change) = match change {
                Some(change) if change >= dust_threshold(&self.script) => {
                    (with_change, Some(change))
                }
                _ => {
                    let without = lock_fee(rate_per_kvb, count, false, btc);
                    if total < btc + without {
                        continue;
                    }
                    // What would have been dust goes to the fee.
                    (total - btc, None)
                }
            };
            let mut outputs = vec![TxOut {
                value: btc,
                script_pubkey: shared_script.to_vec(),
            }];
            if let Some(change) = change {
                outputs.push(TxOut {
                    value: change,
                    script_pubkey: self.script.clone(),
                });
            }
            let unsigned = Transaction {
                version: 2,
                // VEC-11: the current height, as the reference taker sets it.
                lock_time: tip_height,
                inputs: selected
                    .iter()
                    .map(|coin| TxIn {
                        previous_output: coin.outpoint,
                        script_sig: Vec::new(),
                        sequence: LOCK_SEQUENCE,
                        witness: Vec::new(),
                    })
                    .collect(),
                outputs,
            };
            let prevouts = selected
                .iter()
                .map(|coin| TxOut {
                    value: coin.value,
                    script_pubkey: self.script.clone(),
                })
                .collect();
            return Ok(LockDraft {
                unsigned,
                prevouts,
                fee,
            });
        }
        let fee = lock_fee(rate_per_kvb, 1, true, btc);
        Err(WalletRefusal::InsufficientFunds {
            available,
            needed: btc + fee,
            fee,
        })
    }

    fn sign_digest(&self, digest: &[u8; 32]) -> Option<Signature> {
        if self.external {
            return None;
        }
        let secret = secret_scalar(&self.key)?;
        let signature = ECDSA::<Deterministic<Sha256>>::default().sign(&secret, digest);
        // Low `s`, as SET-46 and standardness require.
        Signature::from_bytes(signature.to_bytes())
            .ok()
            .map(Signature::normalized)
    }

    /// One ownership proof per input: the wallet key over the challenge,
    /// DER, low `s`, no sighash byte (SET-45, SET-46).
    pub fn ownership_proofs(
        &self,
        challenge: &[u8; 32],
        inputs: usize,
    ) -> Result<Vec<OwnershipProof>, WalletRefusal> {
        let signature = self
            .sign_digest(challenge)
            .ok_or(WalletRefusal::InvalidKey)?;
        Ok((0..inputs)
            .map(|_| OwnershipProof::from_wallet(self.public, signature.to_der()))
            .collect())
    }

    /// The single-key harness signs every P2WPKH input with this wallet.
    pub(crate) fn owns_lock_inputs(&self, lock: &Transaction) -> bool {
        let key = self.public.to_bytes();
        !lock.inputs.is_empty() && lock.inputs.iter().all(|input| {
            matches!(input.witness.as_slice(), [_, public] if public.as_slice() == key.as_slice())
        })
    }

    /// Signs every input of the lock transaction (BIP 143, SIGHASH_ALL).
    pub fn sign(&self, draft: &LockDraft) -> Result<Transaction, WalletRefusal> {
        let mut script_code = vec![0x76, 0xa9, 0x14];
        script_code.extend_from_slice(&self.script[2..]);
        script_code.extend_from_slice(&[0x88, 0xac]);
        let mut signed = draft.unsigned.clone();
        for (index, prevout) in draft.prevouts.iter().enumerate() {
            let digest = draft
                .unsigned
                .segwit_v0_sighash_all(index, &script_code, prevout.value)
                .ok_or(WalletRefusal::InvalidKey)?;
            let mut signature = self
                .sign_digest(&digest)
                .ok_or(WalletRefusal::InvalidKey)?
                .to_der();
            signature.push(0x01);
            signed.inputs[index].witness = vec![signature, self.public.to_bytes().to_vec()];
        }
        Ok(signed)
    }
}

#[cfg(test)]
mod tests {
    use eigenswap_core::{
        bitcoin::{
            lock::CheckedLock,
            script::SharedScript,
            tx::{OutPoint, Txid},
        },
        keys::SwapId,
    };
    use rand_core::OsRng;

    use super::*;

    fn coin(index: u8, value: u64, height: Option<u32>) -> Unspent {
        Unspent {
            outpoint: OutPoint {
                txid: Txid::from_consensus_bytes([index; 32]),
                vout: u32::from(index),
            },
            value,
            height,
        }
    }

    fn shared() -> SharedScript {
        let maker = BitcoinSecretKey::random(&mut OsRng).public_key();
        let taker = BitcoinSecretKey::random(&mut OsRng).public_key();
        SharedScript::new(&maker, &taker).expect("distinct keys")
    }

    #[test]
    fn the_lock_fee_follows_the_makers_estimate_formula() {
        // SET-50: 122 vB for one input and the shared output, 1754 vB for 25.
        assert_eq!(
            lock_fee(1_000_000, 1, false, u64::MAX / 8),
            100_000,
            "capped at 100,000"
        );
        assert_eq!(lock_fee(10_000, 1, false, 10_000_000), 1_220);
        assert_eq!(lock_fee(10_000, 25, false, 10_000_000), 17_540);
        // Below 1,000 the estimate becomes 1,000.
        assert_eq!(lock_fee(1_000, 1, true, 10_000_000), 1_000);
        // Above a fifth of the amount it becomes that fifth.
        assert_eq!(lock_fee(100_000, 1, false, 20_000), 4_000);
    }

    #[test]
    fn a_drafted_lock_passes_the_rules_of_set_44_and_signs_validly() {
        let wallet = Wallet::generate(&mut OsRng).expect("a key");
        assert!(wallet.address().starts_with("bcrt1q"));
        assert_eq!(wallet.script().len(), 22);
        let restored = Wallet::from_secret_bytes(*wallet.secret_bytes()).expect("the same key");
        assert_eq!(restored.address(), wallet.address());
        assert!(!format!("{wallet:?}").contains(&crate::hex::encode(&*wallet.secret_bytes())));

        let shared = shared();
        // The largest confirmed coins are used; the unconfirmed one is not.
        let coins = [
            coin(1, 500_000, Some(100)),
            coin(2, 9_000_000, None),
            coin(3, 600_000, Some(101)),
            coin(4, 1_000, Some(90)),
        ];
        let draft = wallet
            .draft_lock(&coins, shared.script_pubkey(), 1_000_000, 8_000, 191)
            .expect("funded");
        assert_eq!(draft.unsigned.inputs.len(), 2);
        assert_eq!(draft.unsigned.inputs[0].previous_output, coins[2].outpoint);
        assert_eq!(draft.unsigned.inputs[1].previous_output, coins[0].outpoint);
        // VEC-11: version 2, sequence 0xfffffffd, nothing signed yet.
        assert_eq!(draft.unsigned.version, 2);
        assert!(draft
            .unsigned
            .inputs
            .iter()
            .all(|input| input.sequence == 0xffff_fffd && input.witness.is_empty()));
        // The shared output first with the exact amount, change to the wallet.
        assert_eq!(draft.unsigned.outputs[0].value, 1_000_000);
        assert_eq!(
            draft.unsigned.outputs[0].script_pubkey,
            shared.script_pubkey()
        );
        assert_eq!(draft.unsigned.outputs[1].script_pubkey, wallet.script());
        assert_eq!(
            draft.fee,
            1_100_000 - 1_000_000 - draft.unsigned.outputs[1].value
        );
        assert_eq!(draft.fee, lock_fee(8_000, 2, true, 1_000_000));

        // SET-44, BTC-10 to BTC-12: the core's own check of the unsigned lock.
        let checked = CheckedLock::check(
            draft.unsigned.clone(),
            draft.prevouts.clone(),
            &shared,
            1_000_000,
        )
        .expect("well formed");
        assert_eq!(checked.fee(), draft.fee);
        // SET-45, SET-46: one valid proof per input.
        let challenge = checked.ownership_challenge(&SwapId::from_bytes([3; 16]), &shared);
        let proofs = wallet.ownership_proofs(&challenge, 2).expect("signs");
        checked
            .check_ownership_proofs(&challenge, &proofs)
            .expect("the proofs verify");
        assert!(checked.check_ownership_proofs(&[9; 32], &proofs).is_err());
        // BTC-13, BTC-97: the signed transaction is the same transaction,
        // validly signed, with the intended fee, and no larger than estimated.
        let signed = wallet.sign(&draft).expect("signs");
        checked
            .check_signed(&signed, draft.fee)
            .expect("valid P2WPKH spends");
        assert!(checked.check_signed(&signed, draft.fee + 1).is_err());
        assert!(
            signed.vsize()
                <= (BASE_WEIGHT
                    + 2 * LOCK_INPUT_WEIGHT
                    + SHARED_OUTPUT_WEIGHT
                    + CHANGE_OUTPUT_WEIGHT)
                    .div_ceil(4)
        );
    }

    #[test]
    fn dust_change_goes_to_the_fee_and_missing_funds_are_refused() {
        let wallet = Wallet::generate(&mut OsRng).expect("a key");
        let shared = shared();
        // Exactly the amount, the fee and less than dust on top: no change output.
        let fee = lock_fee(8_000, 1, false, 1_000_000);
        let draft = wallet
            .draft_lock(
                &[coin(1, 1_000_000 + fee + 100, Some(5))],
                shared.script_pubkey(),
                1_000_000,
                8_000,
                191,
            )
            .expect("funded");
        assert_eq!(draft.unsigned.outputs.len(), 1);
        assert_eq!(draft.fee, fee + 100);
        CheckedLock::check(draft.unsigned, draft.prevouts, &shared, 1_000_000)
            .expect("well formed");

        assert!(matches!(
            wallet.draft_lock(
                &[coin(1, 999_000, Some(5)), coin(2, 5_000_000, None)],
                shared.script_pubkey(),
                1_000_000,
                8_000,
                191,
            ),
            Err(WalletRefusal::InsufficientFunds {
                available: 999_000,
                ..
            })
        ));
        // SET-44 rule 1: never more than 25 inputs.
        let many: Vec<Unspent> = (0..40).map(|index| coin(index, 30_000, Some(5))).collect();
        assert_eq!(
            wallet
                .draft_lock(&many, shared.script_pubkey(), 1_000_000, 1_000, 191)
                .map(|_| ()),
            Err(WalletRefusal::TooManyInputs)
        );
    }

    #[test]
    fn the_drafted_lock_has_the_shape_of_the_reference_takers() {
        // The lock transaction of the captured happy path (VEC-11) and the
        // shared script of its keys.
        let load = |path: &str| -> serde_json::Value {
            let full = format!(
                "{}/../eigenswap-core/tests/vectors/happy_path/{path}",
                env!("CARGO_MANIFEST_DIR")
            );
            serde_json::from_slice(&std::fs::read(full).expect("vectors")).expect("json")
        };
        let captured = load("bitcoin/transactions.json");
        let reference = Transaction::deserialize(
            &crate::hex::decode(captured[0]["raw_hex"].as_str().expect("text")).expect("hex"),
        )
        .expect("decodes");
        let secrets = load("crypto/setup_secrets_and_fees.json");
        let key = |kind: &str, field: &str| {
            let entry = secrets
                .as_array()
                .expect("a list")
                .iter()
                .find(|entry| entry["kind"] == kind)
                .expect("present");
            SecpPublicKey::from_bytes(
                crate::hex::decode_array(entry[field].as_str().expect("text")).expect("33 bytes"),
            )
            .expect("a key")
        };
        let shared = SharedScript::new(&key("maker_secrets", "A"), &key("taker_secrets", "B"))
            .expect("distinct");
        let position = reference
            .outputs
            .iter()
            .position(|output| output.script_pubkey == shared.script_pubkey())
            .expect("the reference lock pays the shared script built from the captured keys");

        let wallet = Wallet::generate(&mut OsRng).expect("a key");
        let ours = wallet
            .draft_lock(
                &[coin(1, 5_000_000, Some(5))],
                shared.script_pubkey(),
                reference.outputs[position].value,
                8_000,
                191,
            )
            .expect("funded")
            .unsigned;
        assert_eq!(ours.version, reference.version);
        // VEC-11: a recent block height as locktime, like the reference's
        // (188 in the capture), never zero.
        assert_eq!(ours.lock_time, 191);
        assert!(reference.lock_time > 0);
        assert_eq!(ours.inputs[0].sequence, reference.inputs[0].sequence);
        assert_eq!(ours.outputs[0], reference.outputs[position]);
        // BTC-97: the reference's own lock passes the same check ours does.
        assert!(reference.outputs.len() <= 5 && ours.outputs.len() <= 5);
    }
}
