//! Maker validation and signatures for a zero-deposit, privately scoped order.
//! The caller still owns durable trade-state persistence before acknowledging a
//! commit, and all chain effects after setup.

use std::{fs::File, io::Read};

use eigenswap_core::{
    bitcoin::{
        fees::{
            check_amount_bounds, check_fee_rate, check_funding_and_dust, check_path_budget,
            check_redeem_multiplier, FeeRefusal, FeeSchedule, LocalFeeLimits,
        },
        graph::{GraphError, GraphParams, TransactionGraph, TxKind},
        lock::CheckedLock,
        script::{ScriptError, ScriptPubkey, SharedScript},
        tx::OutPoint,
    },
    crypto::dleq,
    keys::{BitcoinSecretKey, CrossCurveSecret, MoneroViewKey, SwapId},
    wire::setup::{
        decode_decision, decode_message0, decode_message4, encode_decision, encode_message1,
        encode_message3, encode_message4, Decision, Envelope, Message1, Message3, Message4,
        SetupError,
    },
};
use eigenswap_regtest::guard::Environment;
use libp2p::PeerId;
use rand_core::OsRng;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::{
    checkpoint::{self, Record},
    funding::verify_and_reserve_lock,
    intake::PreparedIntake,
    inventory::{Inventory, InventoryError, ReservationStage},
};

pub use crate::checkpoint::ArchiveError;

mod settlement;
pub use settlement::{LiveMakerOrder, MoneroLockPlan, RecoveryStatus, SettlementError};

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
    #[error(transparent)]
    Inventory(#[from] InventoryError),
    #[error(transparent)]
    Archive(#[from] ArchiveError),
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
        Self::with_keys(intake, terms, MakerKeys::random())
    }

    fn with_keys(
        intake: PreparedIntake,
        terms: MakerTerms,
        keys: MakerKeys,
    ) -> Result<Self, MakerSetupError> {
        let profile = intake.network.profile();
        let redeem_script = ScriptPubkey::from_address(&terms.redeem_address, &profile)?;
        let punish_script = ScriptPubkey::from_address(&terms.punish_address, &profile)?;
        let refund_script = ScriptPubkey::from_address(&intake.message0.refund_address, &profile)?;
        let btc = intake.reservation.btc_sat;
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
        let outpoint = lock.outpoint();
        let graph = self.graph(outpoint)?;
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
            SignedSetup {
                setup: self,
                graph,
                outpoint,
            },
            encode_message3(&message3),
        ))
    }

    fn graph(&self, outpoint: OutPoint) -> Result<TransactionGraph, GraphError> {
        TransactionGraph::build(&GraphParams {
            profile: self.intake.network.profile(),
            maker_key: self.keys.bitcoin.public_key(),
            taker_key: self.intake.message0.b,
            lock_outpoint: outpoint,
            lock_amount: self.intake.reservation.btc_sat,
            deposit: 0,
            fees: self.fees,
            redeem_script: self.redeem_script.clone(),
            punish_script: self.punish_script.clone(),
            refund_script: self.refund_script.clone(),
        })
    }
}

/// The maker sent or prepared Message3. Signatures provided by the taker must
/// agree with this exact graph before a Commit decision can be considered.
pub struct SignedSetup {
    setup: MakerSetup,
    graph: TransactionGraph,
    outpoint: OutPoint,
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

    /// Store a recoverable order before permitting any persistence response.
    /// The acknowledgement itself remains the settlement owner's responsibility.
    pub fn persist_commit(
        &self,
        inventory: &mut Inventory,
        peer: &PeerId,
        key: &[u8; 32],
        message4: &[u8],
        decision: &[u8],
    ) -> Result<Option<SwapId>, MakerSetupError> {
        let Some(signatures) = self.verify_taker(message4, decision)? else {
            return Ok(None);
        };
        let intake = &self.setup.intake;
        let id = intake.message0.swap_id;
        let lock_txid = self.outpoint.txid.to_string();
        let record = Record {
            network: Some(intake.network.profile().bitcoin_wire_name.into()),
            bitcoin: *self.setup.keys.bitcoin.to_be_bytes(),
            spend: *self.setup.keys.spend.to_le_bytes(),
            view: *self.setup.keys.view.to_bytes(),
            peer: peer.to_string(),
            message0: intake.message0_bytes.to_vec(),
            message4: encode_message4(&signatures),
            redeem_address: self.setup.terms.redeem_address.clone(),
            punish_address: self.setup.terms.punish_address.clone(),
            fee_sat_per_kvb: self.setup.terms.fee_sat_per_kvb,
            redeem_multiplier: self.setup.terms.redeem_multiplier,
            lock_txid: lock_txid.clone(),
            lock_vout: self.outpoint.vout,
            btc_sat: intake.reservation.btc_sat,
            xmr_piconero: intake.reservation.xmr_piconero,
        };
        let archive = checkpoint::seal(inventory.wallet_id(), &id, key, &record)?;
        inventory.archive_and_commit(&id, peer, &lock_txid, &archive)?;
        Ok(Some(id))
    }

    /// Restore a verified setup record and repair a marker lost between
    /// checkpoint insertion and commit. No wire acknowledgement is replayed.
    pub fn restore_committed(
        inventory: &mut Inventory,
        id: &SwapId,
        key: &[u8; 32],
    ) -> Result<LiveMakerOrder, MakerSetupError> {
        Self::restore_on_network(
            inventory,
            id,
            key,
            eigenswap_core::params::SwapNetwork::Regtest,
        )
    }

    pub fn restore_on_network(
        inventory: &mut Inventory,
        id: &SwapId,
        key: &[u8; 32],
        network: eigenswap_core::params::SwapNetwork,
    ) -> Result<LiveMakerOrder, MakerSetupError> {
        let invalid = ArchiveError::Format;
        let reservation = inventory.reservation(id)?.ok_or(ArchiveError::Format)?;
        if reservation.stage == ReservationStage::Aborted {
            return Err(invalid.into());
        }
        let mut archive = Vec::new();
        File::open(inventory.archive_path(id))
            .map_err(InventoryError::Io)?
            .take((checkpoint::MAX_ARCHIVE + 1) as u64)
            .read_to_end(&mut archive)
            .map_err(InventoryError::Io)?;
        let mut record = checkpoint::open(inventory.wallet_id(), id, key, &archive)?;
        let Envelope::Ok(message0) =
            decode_message0(&record.message0).map_err(|_| ArchiveError::Format)?
        else {
            return Err(invalid.into());
        };
        let hash = eigenswap_regtest::hex::encode(&Sha256::digest(&record.message0));
        if record.network.as_deref().unwrap_or("Regtest") != network.profile().bitcoin_wire_name
            || message0.swap_id != *id
            || reservation.message0_sha256 != hash
            || reservation.peer != record.peer
            || reservation.btc_sat != record.btc_sat
            || reservation.xmr_piconero != record.xmr_piconero
            || reservation.lock_txid() != Some(record.lock_txid.as_str())
        {
            return Err(invalid.into());
        }
        let setup = MakerSetup::with_keys(
            PreparedIntake {
                network,
                message0,
                message0_bytes: Zeroizing::new(std::mem::take(&mut record.message0)),
                reservation,
            },
            MakerTerms {
                redeem_address: std::mem::take(&mut record.redeem_address),
                punish_address: std::mem::take(&mut record.punish_address),
                fee_sat_per_kvb: record.fee_sat_per_kvb,
                redeem_multiplier: record.redeem_multiplier,
            },
            MakerKeys {
                bitcoin: BitcoinSecretKey::from_be_bytes(record.bitcoin)
                    .map_err(|_| ArchiveError::Format)?,
                spend: CrossCurveSecret::from_le_bytes(record.spend)
                    .map_err(|_| ArchiveError::Format)?,
                view: MoneroViewKey::from_canonical_bytes(record.view)
                    .map_err(|_| ArchiveError::Format)?,
            },
        )?;
        let outpoint = OutPoint {
            txid: eigenswap_regtest::electrum::parse_txid(&record.lock_txid)
                .ok_or(ArchiveError::Format)?,
            vout: record.lock_vout,
        };
        let graph = setup.graph(outpoint)?;
        let signed = Self {
            setup,
            graph,
            outpoint,
        };
        let taker = signed
            .verify_taker(&record.message4, &encode_decision(Decision::Commit))?
            .ok_or(ArchiveError::Format)?;
        let peer: PeerId = record.peer.parse().map_err(|_| ArchiveError::Format)?;
        inventory.finish_recovered_commit(id, &peer)?;
        Ok(LiveMakerOrder::new(signed, taker))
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
                network: eigenswap_core::params::SwapNetwork::Regtest,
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
        inventory
            .reserve_verified_funding(
                &setup.intake.message0.swap_id,
                &setup.intake.reservation,
                &checked,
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
        let key = Zeroizing::new([55u8; 32]);
        let id = signed
            .persist_commit(
                &mut inventory,
                &peer,
                &key,
                &encode_message4(&fourth),
                &encode_decision(Decision::Commit),
            )
            .unwrap()
            .unwrap();
        assert!(inventory.abort_setup(&id, &peer).is_err());
        drop(inventory);
        let book_path = dir.path().join("reservations.json");
        let mut book = eigenswap_regtest::store::read_json(&book_path).unwrap();
        book["orders"][hex::encode(id.as_bytes())]["stage"] = "setup".into();
        eigenswap_regtest::store::write_json(&book_path, &book).unwrap();
        let mut inventory = Inventory::open(dir.path(), &"a".repeat(64)).unwrap();
        assert!(inventory.abort_setup(&id, &peer).is_err());
        assert!(SignedSetup::restore_committed(&mut inventory, &id, &[0; 32]).is_err());
        assert!(SignedSetup::restore_on_network(
            &mut inventory,
            &id,
            &key,
            eigenswap_core::params::SwapNetwork::Mainnet,
        )
        .is_err());
        let restored = SignedSetup::restore_committed(&mut inventory, &id, &key).unwrap();
        assert_eq!(restored.taker_signatures(), &fourth);
        assert_eq!(restored.lock_outpoint(), signed.outpoint);
        assert_eq!(
            inventory.reservation(&id).unwrap().unwrap().stage,
            ReservationStage::Committed,
        );
        let encrypted = signed
            .graph
            .encrypted_sign_redeem(&taker, &maker.s_a_bitcoin)
            .unwrap();
        let redeem = signed
            .graph
            .complete_redeem_as_maker(
                &signed.setup.keys.bitcoin,
                &signed.setup.keys.spend,
                &encrypted,
            )
            .unwrap();
        let recovered = eigenswap_core::bitcoin::extract::extract_maker_share(
            &redeem,
            &signed.graph,
            &encrypted,
            &maker.s_a_bitcoin,
            &monero,
        )
        .unwrap();
        assert_eq!(
            recovered.to_le_bytes(),
            signed.setup.keys.spend.to_le_bytes()
        );
        assert!(signed
            .graph
            .complete_redeem_as_maker(&taker, &signed.setup.keys.spend, &encrypted,)
            .is_err());
        fourth.tx_punish_sig = sign(TxKind::Cancel);
        assert!(signed
            .verify_taker(
                &encode_message4(&fourth),
                &encode_decision(Decision::Commit)
            )
            .is_err());
    }
}
