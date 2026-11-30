//! Maker validation and signatures for a zero-deposit, privately scoped order.
//! The caller still owns durable trade-state persistence before acknowledging a
//! commit, and all chain effects after setup.

use eigenswap_core::{
    bitcoin::{
        fees::{
            check_amount_bounds, check_fee_rate, check_funding_and_dust, check_path_budget,
            check_redeem_multiplier, FeeRefusal, FeeSchedule, LocalFeeLimits,
        },
        graph::{GraphError, GraphParams, TransactionGraph, TxKind},
        lock::CheckedLock,
        script::{ScriptError, ScriptPubkey, SharedScript},
    },
    crypto::dleq,
    keys::{BitcoinSecretKey, CrossCurveSecret, MoneroViewKey},
    wire::setup::{
        decode_decision, decode_message4, encode_message1, encode_message3, Decision, Envelope,
        Message1, Message3, Message4, SetupError,
    },
};
use eigenswap_regtest::guard::Environment;
use rand_core::OsRng;

use crate::{funding::verify_and_reserve_lock, intake::PreparedIntake, inventory::Inventory};

#[derive(Debug, thiserror::Error)]
pub enum MakerSetupError {
    #[error(transparent)]
    Script(#[from] ScriptError),
    #[error(transparent)]
    Fees(#[from] FeeRefusal),
    #[error(transparent)]
    Graph(#[from] GraphError),
    #[error("the taker's Bitcoin lock proposal was refused: {0:?}")]
    Lock(SetupError),
    #[error("the taker's setup signatures or decision were malformed")]
    Wire,
}

pub struct MakerTerms {
    pub redeem_address: String,
    pub punish_address: String,
    pub fee_sat_per_kvb: u64,
    pub redeem_multiplier: u64,
}

struct MakerKeys {
    bitcoin: BitcoinSecretKey,
    spend: CrossCurveSecret,
    view: MoneroViewKey,
}

impl MakerKeys {
    fn random() -> Self {
        Self {
            bitcoin: BitcoinSecretKey::random(&mut OsRng),
            spend: CrossCurveSecret::random(&mut OsRng),
            view: MoneroViewKey::random(&mut OsRng),
        }
    }
}

/// Setup with fixed destinations, fee policy, and fresh maker keys. Only a
/// verified Bitcoin prevout claim can advance it to Message3.
pub struct MakerSetup {
    intake: PreparedIntake,
    terms: MakerTerms,
    keys: MakerKeys,
    proof: dleq::CrossCurveProof,
    refund_script: ScriptPubkey,
    redeem_script: ScriptPubkey,
    punish_script: ScriptPubkey,
    fees: FeeSchedule,
}

impl MakerSetup {
    pub fn begin(intake: PreparedIntake, terms: MakerTerms) -> Result<Self, MakerSetupError> {
        let profile = Environment::profile();
        let redeem_script = ScriptPubkey::from_address(&terms.redeem_address, &profile)?;
        let punish_script = ScriptPubkey::from_address(&terms.punish_address, &profile)?;
        let refund_script = ScriptPubkey::from_address(&intake.message0.refund_address, &profile)?;
        let btc = intake.reservation.btc_sat;
        let keys = MakerKeys::random();
        let shared = SharedScript::new(&keys.bitcoin.public_key(), &intake.message0.b)?;
        let limits = LocalFeeLimits::from_estimate_per_kvb(terms.fee_sat_per_kvb, btc)?;
        check_amount_bounds(btc, 0)?;
        check_fee_rate(terms.fee_sat_per_kvb, &limits)?;
        check_redeem_multiplier(terms.redeem_multiplier)?;
        let fees = FeeSchedule::derive(
            terms.fee_sat_per_kvb,
            terms.redeem_multiplier,
            0,
            &redeem_script,
            &punish_script,
            &refund_script,
        )?;
        check_path_budget(&fees, 0, &limits)?;
        check_funding_and_dust(
            btc,
            0,
            &fees,
            shared.script_pubkey(),
            &redeem_script,
            &punish_script,
            &refund_script,
        )?;
        let proof = dleq::prove(&keys.spend, &mut OsRng);
        Ok(Self {
            intake,
            terms,
            keys,
            proof,
            refund_script,
            redeem_script,
            punish_script,
            fees,
        })
    }

    pub fn message1(&self) -> Vec<u8> {
        encode_message1(&Message1 {
            a: self.keys.bitcoin.public_key(),
            s_a_monero: self.keys.spend.public_ed25519().to_bytes(),
            s_a_bitcoin: self.keys.spend.public_secp(),
            dleq_proof_s_a: self.proof.clone(),
            v_a: self.keys.view.clone(),
            redeem_address: self.terms.redeem_address.clone(),
            punish_address: self.terms.punish_address.clone(),
            fee_rate: self.terms.fee_sat_per_kvb,
            redeem_multiplier: self.terms.redeem_multiplier,
            amnesty_amount: 0,
        })
    }

    pub async fn verify_funding(
        self,
        env: &mut Environment,
        inventory: &mut Inventory,
        message2: &[u8],
    ) -> Result<(SignedSetup, Vec<u8>), MakerSetupError> {
        let lock = verify_and_reserve_lock(
            env,
            inventory,
            message2,
            &self.intake,
            &self.keys.bitcoin.public_key(),
            self.terms.fee_sat_per_kvb.div_ceil(1000),
        )
        .await
        .map_err(MakerSetupError::Lock)?;
        self.sign_funding(&lock)
    }

    fn sign_funding(self, lock: &CheckedLock) -> Result<(SignedSetup, Vec<u8>), MakerSetupError> {
        let graph = TransactionGraph::build(&GraphParams {
            profile: Environment::profile(),
            maker_key: self.keys.bitcoin.public_key(),
            taker_key: self.intake.message0.b,
            lock_outpoint: lock.outpoint(),
            lock_amount: self.intake.reservation.btc_sat,
            deposit: 0,
            fees: self.fees,
            redeem_script: self.redeem_script.clone(),
            punish_script: self.punish_script.clone(),
            refund_script: self.refund_script.clone(),
        })?;
        let message3 = Message3 {
            tx_cancel_sig: graph.sign(TxKind::Cancel, &self.keys.bitcoin)?,
            tx_full_refund_encsig: Some(graph.encrypted_sign_full_refund_as_maker(
                &self.keys.bitcoin,
                &self.intake.message0.s_b_bitcoin,
            )?),
            tx_partial_refund_encsig: None,
            tx_reclaim_sig: None,
        };
        Ok((
            SignedSetup { setup: self, graph },
            encode_message3(&message3),
        ))
    }
}

/// The maker sent or prepared Message3. Signatures provided by the taker must
/// agree with this exact graph before a Commit decision can be considered.
pub struct SignedSetup {
    setup: MakerSetup,
    graph: TransactionGraph,
}

impl SignedSetup {
    pub fn verify_taker(
        &self,
        message4: &[u8],
        decision: &[u8],
    ) -> Result<Option<Message4>, MakerSetupError> {
        let Envelope::Ok(mut signatures) =
            decode_message4(message4).map_err(|_| MakerSetupError::Wire)?
        else {
            return Err(MakerSetupError::Wire);
        };
        if signatures.tx_reclaim_sig.is_some()
            || signatures.tx_withhold_sig.is_some()
            || signatures.tx_mercy_sig.is_some()
        {
            return Err(MakerSetupError::Wire);
        }
        let taker = &self.setup.intake.message0.b;
        for (kind, sig) in [
            (TxKind::Cancel, &signatures.tx_cancel_sig),
            (TxKind::Punish, &signatures.tx_punish_sig),
            (TxKind::EarlyRefund, &signatures.tx_early_refund_sig),
        ] {
            if !self.graph.verify(kind, taker, sig)? {
                return Err(GraphError::InvalidTakerSignature(kind).into());
            }
        }
        let Envelope::Ok(decision) =
            decode_decision(decision).map_err(|_| MakerSetupError::Wire)?
        else {
            return Err(MakerSetupError::Wire);
        };
        if decision == Decision::Abort {
            return Ok(None);
        }
        signatures.tx_cancel_sig = signatures.tx_cancel_sig.normalized();
        signatures.tx_punish_sig = signatures.tx_punish_sig.normalized();
        signatures.tx_early_refund_sig = signatures.tx_early_refund_sig.normalized();
        Ok(Some(signatures))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{intake::PricedRequest, inventory::PricePolicy};
    use eigenswap_core::{
        keys::MoneroPublicShare,
        wire::{
            frame::FrameReader,
            setup::{
                decode_message1, decode_message2, decode_message3, encode_decision, encode_message4,
            },
        },
    };
    use eigenswap_regtest::hex;
    use libp2p::identity::Keypair;
    use serde_json::Value;

    #[test]
    fn zero_deposit_maker_constructs_and_verifies_both_halves_of_setup() {
        let root = "../../eigenswap-core/tests/vectors/happy_path";
        let read = |path: &str| {
            let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src")
                .join(root)
                .join(path);
            serde_json::from_slice::<Vec<Value>>(&std::fs::read(path).unwrap()).unwrap()
        };
        let messages = read("network/messages.json");
        let frame = |index: usize| {
            let encoded = hex::decode(messages[index]["hex"].as_str().unwrap()).unwrap();
            let mut reader = FrameReader::new();
            reader.push(&encoded).unwrap();
            reader.next_frame().unwrap().unwrap()
        };
        let test_keys = read("crypto/setup_secrets_and_fees.json");
        let taker_secret = test_keys
            .iter()
            .find(|event| event["kind"] == "taker_secrets")
            .or_else(|| {
                test_keys
                    .iter()
                    .find(|event| event["stage"] == "taker_secrets")
            })
            .expect("the capture has a synthetic taker key");
        let taker = BitcoinSecretKey::from_be_bytes(
            hex::decode_array(taker_secret["b"].as_str().unwrap()).unwrap(),
        )
        .unwrap();

        let dir = tempfile::tempdir().unwrap();
        let mut inventory = Inventory::open(dir.path(), &"a".repeat(64)).unwrap();
        let peer = Keypair::generate_ed25519().public().to_peer_id();
        let intake = PricedRequest::decode(
            PricePolicy {
                sat_per_xmr: 1_000_000,
                minimum_sat: 20_000,
                maximum_sat: 10_000_000,
            },
            &frame(0),
        )
        .unwrap()
        .reserve(&mut inventory, &peer, &frame(2), u64::MAX)
        .unwrap();
        let address = "bcrt1qe84lvv02dr7p5kfuft7yhp4ecmfhj569sx8dvs";
        let setup = MakerSetup::begin(
            intake,
            MakerTerms {
                redeem_address: address.into(),
                punish_address: address.into(),
                fee_sat_per_kvb: 4_000,
                redeem_multiplier: 250,
            },
        )
        .unwrap();
        let first = setup.message1();
        assert_eq!(first, setup.message1());
        let Envelope::Ok(maker) = decode_message1(&first).unwrap() else {
            panic!("Message1")
        };
        let monero = MoneroPublicShare::from_bytes(maker.s_a_monero).unwrap();
        dleq::verify(&maker.dleq_proof_s_a, &maker.s_a_bitcoin, &monero).unwrap();
        assert_eq!(maker.amnesty_amount, 0);

        let Envelope::Ok(captured) = decode_message2(&frame(4)).unwrap() else {
            panic!("Message2")
        };
        let mut lock = captured.unsigned_tx;
        let shared = SharedScript::new(&maker.a, &taker.public_key()).unwrap();
        let btc = setup.intake.reservation.btc_sat;
        lock.outputs
            .iter_mut()
            .find(|output| output.value == btc)
            .unwrap()
            .script_pubkey = shared.script_pubkey().to_vec();
        let checked = CheckedLock::check(
            lock,
            captured
                .witness_utxos
                .into_iter()
                .collect::<Option<Vec<_>>>()
                .unwrap(),
            &shared,
            btc,
        )
        .unwrap();
        let (signed, third) = setup.sign_funding(&checked).unwrap();
        let Envelope::Ok(maker_refund) = decode_message3(&third).unwrap() else {
            panic!("Message3")
        };
        assert!(signed
            .graph
            .verify(TxKind::Cancel, &maker.a, &maker_refund.tx_cancel_sig)
            .unwrap());
        signed
            .graph
            .verify_refund_encsig(
                TxKind::FullRefund,
                &signed.setup.intake.message0.s_b_bitcoin,
                &maker_refund.tx_full_refund_encsig.unwrap(),
            )
            .unwrap();

        let sign = |kind| signed.graph.sign(kind, &taker).unwrap();
        let mut fourth = Message4 {
            tx_punish_sig: sign(TxKind::Punish),
            tx_cancel_sig: sign(TxKind::Cancel),
            tx_early_refund_sig: sign(TxKind::EarlyRefund),
            tx_reclaim_sig: None,
            tx_withhold_sig: None,
            tx_mercy_sig: None,
        };
        assert!(signed
            .verify_taker(
                &encode_message4(&fourth),
                &encode_decision(Decision::Commit)
            )
            .unwrap()
            .is_some());
        assert!(signed
            .verify_taker(&encode_message4(&fourth), &encode_decision(Decision::Abort))
            .unwrap()
            .is_none());
        fourth.tx_punish_sig = sign(TxKind::Cancel);
        assert!(signed
            .verify_taker(
                &encode_message4(&fourth),
                &encode_decision(Decision::Commit)
            )
            .is_err());
    }
}
