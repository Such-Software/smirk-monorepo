//! Known-answer tests against data captured from a regtest run of the
//! reference maker and taker (VEC, `tests/vectors/README.md`).
//!
//! The capture files carry labels chosen by the capture tooling. Only the
//! bytes are used here, and each is checked against a clause. A mismatch is
//! a finding for `docs/eigenswap/spec/QUESTIONS.md`, never something to
//! paper over in the test.

use std::{fs, path::PathBuf};

use rand_chacha::ChaCha20Rng;
use rand_core::SeedableRng;
use serde_json::Value;

use crate::{
    bitcoin::{
        extract::{extract_maker_share, find_signature_for_key},
        fees::{FeeSchedule, LocalFeeLimits},
        graph::{GraphError, GraphParams, TransactionGraph, TxKind},
        lock::{ownership_challenge, CheckedLock, OwnershipProof},
        script::{ScriptPubkey, SharedScript},
        tx::Transaction,
    },
    crypto::{
        adaptor::{self, EncryptedSignature},
        dleq,
        ecdsa::{self, Signature},
    },
    keys::{
        derive_upstream_swap_keys, upstream_swap_key_seed, BitcoinSecretKey, CrossCurveSecret,
        JointMoneroKeys, MakerSpendShare, MoneroPublicShare, MoneroSpendKey, MoneroViewKey,
        SecpPublicKey, SwapId,
    },
    machine::{step, tests::endpoint, Event, Progress, State, SwapRecord, TakerPolicy},
    monero::{LockEvidence, LockTransactionBytes},
    params::{MoneroNetwork, NetworkProfile, SwapNetwork},
    setup::{
        build_message4, check_message1, check_message3, check_spot_price_response, AcceptedQuote,
        CommittedSetup, LockPlan, RefundSignatures, SetupTerms, TakerSecrets,
    },
    setup::{tests::reserved, PriceLimit},
    wire::{
        cbor::WireNumber,
        frame::{encode_frame, FrameReader},
        post_setup::{
            decode_acknowledgment, decode_cooperative_redeem_response,
            decode_encrypted_signature_request, decode_transfer_proof_request,
            encode_cooperative_redeem_request, encode_cooperative_redeem_response,
            encode_encrypted_signature_request, encode_transfer_proof_request,
            CooperativeRedeemResponse, ACKNOWLEDGMENT,
        },
        quote::{decode_quote, Decimal, QUOTE_REQUEST_BODY},
        setup::{
            decode_decision, decode_message0, decode_message1, decode_message2, decode_message3,
            decode_message4, decode_persistence_confirmation, decode_spot_price_request,
            decode_spot_price_response, encode_decision, encode_message0, encode_message1,
            encode_message2, encode_message3, encode_message4, encode_persistence_confirmation,
            encode_setup_error_envelope, encode_spot_price_request, encode_spot_price_response,
            Decision, DecodedMessage2, Envelope, Message0, Message1, Message3, Message4,
            SetupError, SpotPriceResponse,
        },
    },
};

const SCENARIOS: [&str; 7] = [
    "happy_path",
    "refund_full",
    "punish",
    "partial_refund_reclaim",
    "partial_refund_withhold",
    "partial_refund_mercy",
    "early_refund",
];

const SETUP_PROTOCOL: &str = crate::params::SETUP_PROTOCOL_ID;

fn vectors_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/vectors")
}

fn load(scenario: &str, relative: &str) -> Value {
    let path = vectors_dir().join(scenario).join(relative);
    let text =
        fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

fn hex(text: &str) -> Vec<u8> {
    assert_eq!(text.len() % 2, 0, "odd hex length");
    (0..text.len() / 2)
        .map(|index| u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).expect("hex digit"))
        .collect()
}

fn hex_n<const N: usize>(text: &str) -> [u8; N] {
    hex(text)
        .try_into()
        .unwrap_or_else(|_| panic!("expected {N} bytes: {text}"))
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key]
        .as_str()
        .unwrap_or_else(|| panic!("missing text field {key}"))
}

/// A number the capture wrote either as a JSON number or as decimal text.
fn number(value: &Value, key: &str) -> u64 {
    match &value[key] {
        Value::String(text) => text
            .parse()
            .unwrap_or_else(|_| panic!("{key} is not a number")),
        other => other
            .as_u64()
            .unwrap_or_else(|| panic!("{key} is not a number")),
    }
}

/// The number inside a label such as `CancelTimelock(180)`.
fn wrapped_number(label: &str) -> u32 {
    let start = label.find('(').expect("opening parenthesis") + 1;
    label[start..label.len() - 1]
        .parse()
        .expect("number in parentheses")
}

fn list(value: &Value) -> &[Value] {
    value.as_array().expect("a JSON array")
}

fn entry<'a>(entries: &'a Value, kind: &str) -> &'a Value {
    list(entries)
        .iter()
        .find(|entry| entry["kind"] == kind)
        .unwrap_or_else(|| panic!("no entry of kind {kind}"))
}

fn secp_key(text: &str) -> SecpPublicKey {
    SecpPublicKey::from_bytes(hex_n(text)).expect("captured key is valid")
}

fn kind_of(name: &str) -> Option<TxKind> {
    Some(match name {
        "cancel" => TxKind::Cancel,
        "redeem" => TxKind::Redeem,
        "early_refund" => TxKind::EarlyRefund,
        "punish" => TxKind::Punish,
        "full_refund" => TxKind::FullRefund,
        "partial_refund" => TxKind::PartialRefund,
        "reclaim" => TxKind::Reclaim,
        "withhold" => TxKind::Withhold,
        "mercy" => TxKind::Mercy,
        _ => return None,
    })
}

/// One captured application message.
struct Captured {
    protocol: String,
    from_taker: bool,
    /// `None` for the two large frames that are kept for `happy_path` only.
    bytes: Option<Vec<u8>>,
}

/// Everything one scenario fixes at setup, rebuilt from the captured inputs.
struct Scenario {
    name: &'static str,
    profile: NetworkProfile,
    swap_id: SwapId,
    maker_key: BitcoinSecretKey,
    taker_key: BitcoinSecretKey,
    maker_share: CrossCurveSecret,
    taker_share: CrossCurveSecret,
    maker_view: MoneroViewKey,
    taker_view: MoneroViewKey,
    btc: u64,
    xmr: u64,
    deposit: u64,
    fee_rate: u64,
    multiplier: u64,
    redeem_address: String,
    punish_address: String,
    refund_address: String,
    lock_fee: u64,
    secrets_file: Value,
    messages: Vec<Captured>,
    message2: DecodedMessage2,
    lock: CheckedLock,
    graph: TransactionGraph,
}

impl Scenario {
    fn load(name: &'static str) -> Self {
        let secrets_file = load(name, "crypto/setup_secrets_and_fees.json");
        let maker = entry(&secrets_file, "maker_secrets");
        let taker = entry(&secrets_file, "taker_secrets");
        let fees = entry(&secrets_file, "btc_fee_schedule");

        // The capture ran on Bitcoin regtest with per-scenario timelocks (VEC).
        let profile = NetworkProfile {
            cancel_timelock: wrapped_number(text(taker, "cancel_timelock")),
            punish_timelock: wrapped_number(text(taker, "punish_timelock")),
            reclaim_timelock: wrapped_number(text(taker, "remaining_refund_timelock")),
            ..SwapNetwork::Regtest.profile()
        };
        let maker_key = BitcoinSecretKey::from_be_bytes(hex_n(text(maker, "a"))).expect("valid");
        let taker_key = BitcoinSecretKey::from_be_bytes(hex_n(text(taker, "b"))).expect("valid");
        let maker_share =
            CrossCurveSecret::from_le_bytes(hex_n(text(maker, "s_a_le"))).expect("in range");
        let taker_share =
            CrossCurveSecret::from_le_bytes(hex_n(text(taker, "s_b_le"))).expect("in range");
        let (btc, deposit) = (number(maker, "btc_sat"), number(maker, "amnesty_sat"));
        let (fee_rate, multiplier) = (
            number(maker, "fee_rate_sat_per_kvb"),
            number(maker, "redeem_multiplier_hundredths"),
        );
        let redeem_address = text(maker, "redeem_address").to_owned();
        let punish_address = text(maker, "punish_address").to_owned();
        let refund_address = text(taker, "refund_address").to_owned();

        // BTC-92: scripts from addresses, compared with the captured scripts.
        let script = |address: &str, captured: &str| {
            let script = ScriptPubkey::from_address(address, &profile).expect("regtest address");
            assert_eq!(
                script.as_bytes(),
                hex(text(fees, captured)),
                "{name}: {captured}"
            );
            script
        };
        let redeem_script = script(&redeem_address, "redeem_script");
        let punish_script = script(&punish_address, "punish_script");
        let refund_script = script(&refund_address, "refund_script");

        // BTC-66, BTC-67, SET-35, SET-36.
        let schedule = FeeSchedule::derive(
            fee_rate,
            multiplier,
            deposit,
            &redeem_script,
            &punish_script,
            &refund_script,
        )
        .expect("fits");
        assert_eq!(
            schedule.max_vsize,
            number(fees, "max_vsize"),
            "{name}: max_vsize"
        );
        assert_eq!(schedule.base, number(fees, "base_sat"), "{name}: base");
        assert_eq!(
            schedule.redeem_fee,
            number(fees, "redeem_fee_sat"),
            "{name}: redeem fee"
        );

        // BTC-2, BTC-3.
        let shared =
            SharedScript::new(&maker_key.public_key(), &taker_key.public_key()).expect("distinct");
        assert_eq!(
            shared.witness_script().as_slice(),
            hex(text(fees, "witness_script")),
            "{name}"
        );
        assert_eq!(
            shared.script_pubkey().as_slice(),
            hex(text(fees, "shared_script_pubkey")),
            "{name}"
        );

        let messages: Vec<Captured> = list(&load(name, "network/messages.json"))
            .iter()
            .map(|message| Captured {
                protocol: text(message, "protocol").to_owned(),
                from_taker: text(message, "from") == "taker",
                bytes: message
                    .get("hex")
                    .map(|value| hex(value.as_str().expect("hex text"))),
            })
            .collect();

        // The lock outpoint comes from the transaction the taker sent in Message2 (BTC-10).
        let taker_frames = setup_bodies(&messages, true);
        let Envelope::Ok(message2) =
            decode_message2(taker_frames[2].as_ref().expect("Message2 is kept")).expect("decodes")
        else {
            panic!("{name}: Message2 is not an Ok envelope");
        };
        let prevouts = message2
            .witness_utxos
            .iter()
            .map(|utxo| utxo.clone().expect("present"))
            .collect();
        let lock = CheckedLock::check(message2.unsigned_tx.clone(), prevouts, &shared, btc)
            .unwrap_or_else(|error| panic!("{name}: reference lock refused: {error}"));
        let graph = TransactionGraph::build(&GraphParams {
            profile,
            maker_key: maker_key.public_key(),
            taker_key: taker_key.public_key(),
            lock_outpoint: lock.outpoint(),
            lock_amount: btc,
            deposit,
            fees: schedule,
            redeem_script,
            punish_script,
            refund_script,
        })
        .expect("builds");

        Self {
            name,
            profile,
            swap_id: SwapId::from_bytes(hex_n(&text(taker, "swap_id").replace('-', ""))),
            maker_view: MoneroViewKey::from_canonical_bytes(hex_n(text(maker, "v_a")))
                .expect("canonical"),
            taker_view: MoneroViewKey::from_canonical_bytes(hex_n(text(taker, "v_b")))
                .expect("canonical"),
            xmr: number(maker, "xmr_pico"),
            lock_fee: number(taker, "tx_lock_fee_sat"),
            maker_key,
            taker_key,
            maker_share,
            taker_share,
            btc,
            deposit,
            fee_rate,
            multiplier,
            redeem_address,
            punish_address,
            refund_address,
            secrets_file,
            messages,
            message2,
            lock,
            graph,
        }
    }

    fn secrets(&self) -> TakerSecrets<'_> {
        TakerSecrets {
            bitcoin: &self.taker_key,
            spend_share: &self.taker_share,
            view_share: &self.taker_view,
        }
    }

    fn digest(&self, kind: TxKind) -> [u8; 32] {
        *self.graph.template(kind).expect("exists").digest()
    }

    /// Captured setup frame bodies of one direction, in order.
    fn setup(&self, from_taker: bool) -> Vec<Option<Vec<u8>>> {
        setup_bodies(&self.messages, from_taker)
    }

    fn message3(&self) -> Message3 {
        let frames = self.setup(false);
        match decode_message3(frames[2].as_ref().expect("kept")).expect("decodes") {
            Envelope::Ok(message) => message,
            Envelope::Err(error) => panic!("{}: {error:?}", self.name),
        }
    }

    fn message4(&self) -> Message4 {
        let frames = self.setup(true);
        match decode_message4(frames[3].as_ref().expect("kept")).expect("decodes") {
            Envelope::Ok(message) => message,
            Envelope::Err(error) => panic!("{}: {error:?}", self.name),
        }
    }

    /// The maker's refund adaptor signature from the captured Message3.
    fn refund_encsig(&self) -> (TxKind, EncryptedSignature) {
        let message = self.message3();
        match (
            message.tx_full_refund_encsig,
            message.tx_partial_refund_encsig,
        ) {
            (Some(encsig), None) => (TxKind::FullRefund, encsig),
            (None, Some(encsig)) => (TxKind::PartialRefund, encsig),
            other => panic!("{}: unexpected refund shape {other:?}", self.name),
        }
    }

    fn on_chain(&self) -> Vec<(String, Value)> {
        list(&load(self.name, "bitcoin/transactions.json"))
            .iter()
            .map(|tx| (text(tx, "name").to_owned(), tx.clone()))
            .collect()
    }
}

/// The plain signature the reference made for a transaction with a key, from
/// the signature events of a scenario.
fn captured_signature(name: &str, tx_name: &str, key: &SecpPublicKey) -> Signature {
    let key_hex: String = key
        .to_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let events = load(name, "crypto/signature_events.json");
    let found = list(&events)
        .iter()
        .find(|event| {
            event["kind"] == "btc_sign"
                && event["tx_name"] == tx_name
                && event["public_key"] == key_hex.as_str()
        })
        .unwrap_or_else(|| panic!("{name}: no captured signature on {tx_name} by {key_hex}"));
    Signature::from_bytes(hex_n(text(found, "signature"))).expect("in range")
}

/// Unframes the captured setup frames of one direction (SET-4, VEC-5).
fn setup_bodies(messages: &[Captured], from_taker: bool) -> Vec<Option<Vec<u8>>> {
    messages
        .iter()
        .filter(|message| message.protocol == SETUP_PROTOCOL && message.from_taker == from_taker)
        .map(|message| {
            message.bytes.as_ref().map(|framed| {
                let mut reader = FrameReader::new();
                reader.push(framed).expect("within the buffer bound");
                let body = reader
                    .next_frame()
                    .expect("valid frame")
                    .expect("complete frame");
                assert_eq!(reader.buffered(), 0, "exactly one frame per capture entry");
                // SET-4: our framing reproduces the captured length prefix.
                assert_eq!(&encode_frame(&body).expect("fits"), framed);
                body
            })
        })
        .collect()
}

fn ok<T>(envelope: Envelope<T>) -> T {
    match envelope {
        Envelope::Ok(value) => value,
        Envelope::Err(error) => panic!("unexpected setup error {error:?}"),
    }
}

#[test]
fn setup_frames_decode_and_reencode_byte_for_byte() {
    // VEC-5 to VEC-8, VEC-10, SET-16: order, envelope and every layout.
    for name in SCENARIOS {
        let scenario = Scenario::load(name);
        let taker = scenario.setup(true);
        let maker = scenario.setup(false);
        assert_eq!((taker.len(), maker.len()), (5, 4), "{name}: frame counts");

        // Step 1 and 2 (SET-17, SET-18).
        let body = taker[0].as_ref().expect("kept");
        let request = ok(decode_spot_price_request(body).expect("decodes"));
        assert_eq!(
            &encode_spot_price_request(&request),
            body,
            "{name}: spot price request"
        );
        assert_eq!(request.btc, scenario.btc);
        assert_eq!(
            request.blockchain_network.bitcoin,
            scenario.profile.bitcoin_wire_name
        );
        assert_eq!(
            request.blockchain_network.monero,
            scenario.profile.monero.wire_name()
        );
        let body = maker[0].as_ref().expect("kept");
        let response = ok(decode_spot_price_response(body).expect("decodes"));
        assert_eq!(
            response,
            SpotPriceResponse::Xmr(scenario.xmr),
            "{name}: offered XMR"
        );
        assert_eq!(
            &encode_spot_price_response(&response),
            body,
            "{name}: spot price response"
        );

        // Step 3 (SET-24). The two large frames are kept for one scenario.
        if let Some(body) = &taker[1] {
            let decoded = ok(decode_message0(body).expect("decodes"));
            let message = Message0 {
                swap_id: decoded.swap_id,
                b: decoded.b,
                s_b_monero: MoneroPublicShare::from_bytes(decoded.s_b_monero).expect("valid share"),
                s_b_bitcoin: decoded.s_b_bitcoin,
                dleq_proof_s_b: decoded.dleq_proof_s_b,
                v_b: decoded.v_b,
                refund_address: decoded.refund_address,
            };
            assert_eq!(&encode_message0(&message), body, "{name}: Message0");
            assert_eq!(message.swap_id, scenario.swap_id);
            assert_eq!(message.b, scenario.taker_key.public_key());
            assert_eq!(message.s_b_bitcoin, scenario.taker_share.public_secp());
            assert_eq!(message.s_b_monero, scenario.taker_share.public_ed25519());
            assert_eq!(*message.v_b.to_bytes(), *scenario.taker_view.to_bytes());
            assert_eq!(message.refund_address, scenario.refund_address);
        }
        // Step 4 (SET-28).
        if let Some(body) = &maker[1] {
            let message = ok(decode_message1(body).expect("decodes"));
            assert_eq!(&encode_message1(&message), body, "{name}: Message1");
            assert_eq!(message.a, scenario.maker_key.public_key());
            assert_eq!(message.s_a_bitcoin, scenario.maker_share.public_secp());
            assert_eq!(
                message.s_a_monero,
                scenario.maker_share.public_ed25519().to_bytes()
            );
            assert_eq!(*message.v_a.to_bytes(), *scenario.maker_view.to_bytes());
            assert_eq!(message.redeem_address, scenario.redeem_address);
            assert_eq!(message.punish_address, scenario.punish_address);
            assert_eq!(message.fee_rate, scenario.fee_rate);
            assert_eq!(message.redeem_multiplier, scenario.multiplier);
            assert_eq!(message.amnesty_amount, scenario.deposit);
        }
        // Step 5 (SET-40 to SET-46).
        let body = taker[2].as_ref().expect("kept");
        let message2 = &scenario.message2;
        let prevouts: Vec<_> = message2
            .witness_utxos
            .iter()
            .map(|utxo| utxo.clone().expect("present"))
            .collect();
        assert_eq!(
            &encode_message2(&message2.unsigned_tx, &prevouts, &message2.proofs),
            body,
            "{name}: Message2"
        );
        assert_eq!(message2.output_maps, message2.unsigned_tx.outputs.len());
        // Step 6 (SET-52, VEC-7, VEC-8).
        let body = maker[2].as_ref().expect("kept");
        let message3 = scenario.message3();
        assert_eq!(&encode_message3(&message3), body, "{name}: Message3");
        assert_eq!(
            message3.tx_full_refund_encsig.is_some(),
            scenario.deposit == 0,
            "{name}"
        );
        assert_eq!(
            message3.tx_partial_refund_encsig.is_some(),
            scenario.deposit > 0,
            "{name}"
        );
        assert_eq!(
            message3.tx_reclaim_sig.is_some(),
            scenario.deposit > 0,
            "{name}"
        );
        // Step 7 (SET-56).
        let body = taker[3].as_ref().expect("kept");
        let message4 = scenario.message4();
        assert_eq!(&encode_message4(&message4), body, "{name}: Message4");
        assert_eq!(
            message4.tx_reclaim_sig.is_some(),
            scenario.deposit > 0,
            "{name}"
        );
        assert_eq!(
            message4.tx_withhold_sig.is_some(),
            scenario.deposit > 0,
            "{name}"
        );
        assert_eq!(
            message4.tx_mercy_sig.is_some(),
            scenario.deposit > 0,
            "{name}"
        );
        // Steps 8 and 9 (SET-63, SET-68).
        let body = taker[4].as_ref().expect("kept");
        assert_eq!(
            ok(decode_decision(body).expect("decodes")),
            Decision::Commit
        );
        assert_eq!(&encode_decision(Decision::Commit), body, "{name}: decision");
        let body = maker[3].as_ref().expect("kept");
        ok(decode_persistence_confirmation(body).expect("decodes"));
        assert_eq!(
            &encode_persistence_confirmation(),
            body,
            "{name}: confirmation"
        );
    }
}

#[test]
fn cross_curve_proofs_from_the_wire_verify() {
    // XMR-38, SET-25, SET-29 check 9: the real proofs of both parties.
    let scenario = Scenario::load("happy_path");
    let message0 =
        ok(decode_message0(scenario.setup(true)[1].as_ref().expect("kept")).expect("decodes"));
    let taker_share = MoneroPublicShare::from_bytes(message0.s_b_monero).expect("valid share");
    dleq::verify(
        &message0.dleq_proof_s_b,
        &message0.s_b_bitcoin,
        &taker_share,
    )
    .expect("taker proof");
    let message1 =
        ok(decode_message1(scenario.setup(false)[1].as_ref().expect("kept")).expect("decodes"));
    let maker_share = MoneroPublicShare::from_bytes(message1.s_a_monero).expect("valid share");
    dleq::verify(
        &message1.dleq_proof_s_a,
        &message1.s_a_bitcoin,
        &maker_share,
    )
    .expect("maker proof");

    // Neither proof transfers to the other party's keys, and a flipped bit is refused.
    assert!(dleq::verify(
        &message1.dleq_proof_s_a,
        &message0.s_b_bitcoin,
        &taker_share
    )
    .is_err());
    assert!(dleq::verify(
        &message0.dleq_proof_s_b,
        &message1.s_a_bitcoin,
        &maker_share
    )
    .is_err());
    let mut raw = message1.dleq_proof_s_a.to_raw();
    raw.bit_responses[200].z1_ed25519[3] ^= 0x10;
    let tampered = dleq::CrossCurveProof::from_raw(&raw);
    assert!(
        tampered.is_err()
            || dleq::verify(
                &tampered.expect("decodes"),
                &message1.s_a_bitcoin,
                &maker_share
            )
            .is_err()
    );
}

#[test]
fn templates_match_the_reference_in_every_scenario() {
    // VEC-12, VEC-14, BTC-21, BTC-5, BTC-32: bytes, identifiers and digests.
    for name in SCENARIOS {
        let scenario = Scenario::load(name);
        let templates = load(name, "bitcoin/templates.json");
        let mut matched = 0;
        for captured in list(&templates) {
            let label = text(captured, "name");
            let kind = kind_of(label).unwrap_or_else(|| panic!("{name}: unknown template {label}"));
            let template = match scenario.graph.template(kind) {
                Ok(template) => template,
                Err(GraphError::NoSuchTemplate(_)) => {
                    // BTC-31: the reference also builds a partial refund with a zero
                    // deposit output when the deposit is zero; it is never signed.
                    assert!(
                        scenario.deposit == 0 && kind.needs_deposit(),
                        "{name}: {label}"
                    );
                    continue;
                }
                Err(error) => panic!("{name}: {label}: {error}"),
            };
            assert_eq!(
                template.unsigned().serialize_without_witness(),
                hex(text(captured, "unsigned_tx_hex")),
                "{name}: {label} bytes"
            );
            assert_eq!(
                template.txid().to_string(),
                text(captured, "txid"),
                "{name}: {label} txid"
            );
            assert_eq!(
                template.digest().as_slice(),
                hex(text(captured, "sighash_all_bip143")),
                "{name}: {label} sighash"
            );
            assert_eq!(
                template.spent_amount(),
                number(&captured["input"], "prev_value_sat"),
                "{name}: {label}"
            );
            let paid: u64 = template
                .unsigned()
                .outputs
                .iter()
                .map(|output| output.value)
                .sum();
            assert_eq!(
                template.spent_amount() - paid,
                number(captured, "fee_sat"),
                "{name}: {label} fee"
            );
            matched += 1;
        }
        assert_eq!(
            matched,
            scenario.graph.templates().len(),
            "{name}: every local template was compared"
        );
    }
}

#[test]
fn signature_events_reproduce_bit_for_bit() {
    // XMR-46 to XMR-52, XMR-56: verification, and determinism of both signers.
    let mut seen = std::collections::BTreeMap::<String, usize>::new();
    let (mut plain_total, mut plain_equal_to_untagged) = (0usize, 0usize);
    let mut verdicts = [0usize; 2];
    for name in SCENARIOS {
        for event in list(&load(name, "crypto/signature_events.json")) {
            let kind = text(event, "kind");
            *seen.entry(kind.to_owned()).or_default() += 1;
            let digest = || hex_n::<32>(text(event, "digest"));
            let signature =
                || Signature::from_bytes(hex_n(text(event, "signature"))).expect("in range");
            let encsig =
                || EncryptedSignature::from_bytes(hex_n(text(event, "encsig"))).expect("decodes");
            let secret = || {
                BitcoinSecretKey::from_be_bytes(hex_n(text(event, "secret_key"))).expect("valid")
            };
            match kind {
                "btc_sign" => {
                    assert_eq!(secret().public_key(), secp_key(text(event, "public_key")));
                    // XMR-46, VEC-13: the captured signature verifies and is low-S.
                    assert!(
                        ecdsa::verify(&secret().public_key(), &digest(), &signature()),
                        "{name}"
                    );
                    assert!(!signature().is_high_s(), "{name}");
                    // BTC-6: any secure nonce is acceptable for plain signatures. Ours
                    // follows XMR-56 as written and yields other bytes than the
                    // reference, whose signatures match the untagged deterministic
                    // generator of the pinned crate. See QUESTIONS.md, round two.
                    let ours = ecdsa::sign(&secret(), &digest());
                    assert!(!ours.is_high_s());
                    assert!(ecdsa::verify(&secret().public_key(), &digest(), &ours));
                    plain_total += 1;
                    let untagged =
                        ecdsa_fun::ECDSA::<ecdsa_fun::nonce::Deterministic<sha2::Sha256>>::default(
                        )
                        .sign(&secret().scalar(), &digest())
                        .to_bytes();
                    plain_equal_to_untagged += usize::from(untagged == signature().to_bytes());
                }
                "btc_encsign" => {
                    let encryption_key = secp_key(text(event, "encryption_key"));
                    let ours = adaptor::encrypted_sign(&secret(), &encryption_key, &digest());
                    assert_eq!(
                        ours.to_bytes(),
                        encsig().to_bytes(),
                        "{name}: adaptor signature is deterministic"
                    );
                    adaptor::verify_encrypted(
                        &secret().public_key(),
                        &encryption_key,
                        &digest(),
                        &ours,
                    )
                    .expect("verifies");
                }
                "btc_verify_sig" => {
                    // The reference also records the failed attempts of its witness
                    // search (BTC-76 step 2); our verdict must agree either way.
                    let verdict = ecdsa::verify(
                        &secp_key(text(event, "public_key")),
                        &digest(),
                        &signature(),
                    );
                    assert_eq!(
                        verdict.to_string(),
                        text(event, "ok"),
                        "{name}: verify verdict"
                    );
                    verdicts[usize::from(verdict)] += 1;
                }
                "btc_verify_encsig" => {
                    let verdict = adaptor::verify_encrypted(
                        &secp_key(text(event, "public_key")),
                        &secp_key(text(event, "encryption_key")),
                        &digest(),
                        &encsig(),
                    )
                    .is_ok();
                    assert_eq!(
                        verdict.to_string(),
                        text(event, "ok"),
                        "{name}: adaptor verify verdict"
                    );
                }
                "btc_decrypt_sig" => {
                    // The capture writes the decryption key big-endian (XMR-5).
                    let mut key = hex_n::<32>(text(event, "decryption_key"));
                    key.reverse();
                    let key = CrossCurveSecret::from_le_bytes(key).expect("in range");
                    assert_eq!(
                        adaptor::decrypt(&key, &encsig()),
                        signature(),
                        "{name}: decryption"
                    );
                }
                "btc_recover" => {
                    let recovered = adaptor::recover_decryption_key(
                        &secp_key(text(event, "encryption_key")),
                        &signature(),
                        &encsig(),
                    )
                    .expect("recovers");
                    assert_eq!(
                        recovered.as_slice(),
                        hex(text(event, "recovered_secret")),
                        "{name}: recovery"
                    );
                }
                other => panic!("{name}: unhandled signature event {other}"),
            }
        }
    }
    // Finding of round two: every captured plain signature is the untagged form.
    assert_eq!(
        plain_equal_to_untagged, plain_total,
        "reference plain nonce derivation"
    );
    // Both verdicts occur: the reference records failed attempts of its witness search.
    assert!(verdicts[0] > 0 && verdicts[1] > 0, "{verdicts:?}");
    for kind in [
        "btc_sign",
        "btc_encsign",
        "btc_verify_sig",
        "btc_verify_encsig",
        "btc_decrypt_sig",
        "btc_recover",
    ] {
        assert!(
            seen.get(kind).copied().unwrap_or(0) > 0,
            "no {kind} event in the capture"
        );
    }
}

#[test]
fn on_chain_transactions_are_reproduced_and_secrets_extracted() {
    // VEC-11 to VEC-13, BTC-7, BTC-76, BTC-80, BTC-81.
    let mut extracted_from_redeem = 0;
    let mut extracted_from_refund = 0;
    for name in SCENARIOS {
        let scenario = Scenario::load(name);
        let (shared, graph) = (scenario.graph.shared(), &scenario.graph);
        for (label, captured) in scenario.on_chain() {
            let raw = hex(text(&captured, "raw_hex"));
            let parsed = Transaction::deserialize(&raw)
                .unwrap_or_else(|error| panic!("{name}: {label}: {error}"));
            assert_eq!(parsed.serialize(), raw, "{name}: {label} round trip");
            assert_eq!(
                parsed.txid().to_string(),
                text(&captured, "txid"),
                "{name}: {label} txid"
            );
            assert_eq!(
                parsed.weight(),
                number(&captured, "weight"),
                "{name}: {label} weight"
            );
            assert_eq!(
                parsed.vsize(),
                number(&captured, "vsize"),
                "{name}: {label} vsize"
            );

            if label == "lock" {
                // VEC-11, BTC-17, BTC-97: the signed lock is the transaction sent in setup.
                assert_eq!(
                    parsed.txid(),
                    scenario.lock.outpoint().txid,
                    "{name}: lock txid"
                );
                assert_eq!(parsed.version, 2);
                assert!(parsed
                    .inputs
                    .iter()
                    .all(|input| input.sequence == 0xFFFF_FFFD));
                scenario
                    .lock
                    .check_signed(&parsed, scenario.lock_fee)
                    .expect("valid signed lock");
                assert_eq!(scenario.lock.fee(), scenario.lock_fee);
                continue;
            }
            let Some(kind) = kind_of(&label) else {
                // The reference's optional on-chain backup; not part of the graph (BTC-20).
                assert_eq!(label, "unknown_spend", "{name}");
                assert_eq!(graph.identify(&parsed.txid()), None);
                continue;
            };
            assert_eq!(
                graph.identify(&parsed.txid()),
                Some(kind),
                "{name}: {label} identified by id"
            );
            let digest = scenario.digest(kind);

            // VEC-13: three items; taker-key signature, maker-key signature, script.
            let witness = &parsed.inputs[0].witness;
            assert_eq!(witness.len(), 3, "{name}: {label}");
            assert_eq!(
                witness[2],
                shared.witness_script().to_vec(),
                "{name}: {label}"
            );
            let item = |index: usize| {
                let (sighash_byte, der) = witness[index].split_last().expect("non-empty");
                assert_eq!(*sighash_byte, 0x01);
                Signature::from_der(der).expect("DER")
            };
            assert!(
                ecdsa::verify(shared.taker_key(), &digest, &item(0)),
                "{name}: {label} item 0"
            );
            assert!(
                ecdsa::verify(shared.maker_key(), &digest, &item(1)),
                "{name}: {label} item 1"
            );
            assert!(
                !item(0).is_high_s() && !item(1).is_high_s(),
                "{name}: {label} low-S"
            );
            assert_eq!(
                find_signature_for_key(witness, shared.taker_key(), &digest),
                Some(item(0))
            );

            // Rebuild the whole transaction and require the same bytes. Plain
            // signatures are taken from the capture (our plain nonces differ, see
            // QUESTIONS.md round two); adaptor signatures are regenerated here.
            let maker_plain = || captured_signature(name, &label, shared.maker_key());
            let taker_plain = || captured_signature(name, &label, shared.taker_key());
            let rebuilt = match kind {
                TxKind::Redeem => {
                    let encsig = graph
                        .encrypted_sign_redeem(
                            &scenario.taker_key,
                            &scenario.maker_share.public_secp(),
                        )
                        .expect("signs");
                    let taker_signature = adaptor::decrypt(&scenario.maker_share, &encsig);
                    // BTC-76, XMR-52, XMR-54: the taker learns s_a from the redeem.
                    let share = extract_maker_share(
                        &parsed,
                        graph,
                        &encsig,
                        &scenario.maker_share.public_secp(),
                        &scenario.maker_share.public_ed25519(),
                    )
                    .expect("extracts");
                    assert_eq!(
                        *share.to_le_bytes(),
                        *scenario.maker_share.to_le_bytes(),
                        "{name}: s_a"
                    );
                    extracted_from_redeem += 1;
                    graph
                        .complete(kind, &taker_signature, &maker_plain())
                        .expect("completes")
                }
                TxKind::FullRefund | TxKind::PartialRefund => {
                    let (signed_kind, encsig) = scenario.refund_encsig();
                    assert_eq!(
                        signed_kind, kind,
                        "{name}: the refund on chain is the one the maker signed"
                    );
                    // The maker's adaptor signature on the wire is the one our signer makes.
                    let regenerated = adaptor::encrypted_sign(
                        &scenario.maker_key,
                        &scenario.taker_share.public_secp(),
                        &digest,
                    );
                    assert_eq!(
                        regenerated.to_bytes(),
                        encsig.to_bytes(),
                        "{name}: refund adaptor signature"
                    );
                    // BTC-80: the maker learns s_b from the refund.
                    let published = find_signature_for_key(witness, shared.maker_key(), &digest)
                        .expect("present");
                    let recovered = adaptor::recover_decryption_key(
                        &scenario.taker_share.public_secp(),
                        &published,
                        &encsig,
                    )
                    .expect("recovers");
                    let mut expected = *scenario.taker_share.to_le_bytes();
                    expected.reverse();
                    assert_eq!(*recovered, expected, "{name}: s_b");
                    extracted_from_refund += 1;
                    // BTC-81: our own completion has the same identifier and the same
                    // maker-key item; only the taker's plain nonce differs.
                    let ours = graph
                        .complete_refund(kind, &scenario.taker_key, &scenario.taker_share, &encsig)
                        .expect("completes");
                    assert_eq!(ours.txid(), parsed.txid(), "{name}: {label}");
                    assert_eq!(
                        ours.inputs[0].witness[1..],
                        witness[1..],
                        "{name}: {label} maker item and script"
                    );
                    let maker_signature = adaptor::decrypt(&scenario.taker_share, &encsig);
                    graph
                        .complete(kind, &taker_plain(), &maker_signature)
                        .expect("completes")
                }
                _ => graph
                    .complete(kind, &taker_plain(), &maker_plain())
                    .expect("completes"),
            };
            assert_eq!(
                rebuilt.serialize(),
                raw,
                "{name}: {label} rebuilt byte for byte"
            );
        }
    }
    assert_eq!(extracted_from_redeem, 1, "happy_path has the redeem");
    assert_eq!(
        extracted_from_refund, 4,
        "one full and three partial refunds"
    );
}

#[test]
fn key_derivation_vector() {
    // VEC-15, XMR-12, XMR-13.
    for name in SCENARIOS {
        let events = load(name, "crypto/derivation_and_ownership.json");
        let scope = entry(&events, "taker_seed_scope");
        let sub_seed = upstream_swap_key_seed(&hex_n(text(scope, "root_seed")));
        assert_eq!(
            sub_seed.as_slice(),
            hex(text(scope, "scoped_seed_sha256_root_scope")),
            "{name}"
        );
        let derivation = entry(&events, "taker_key_derivation");
        assert_eq!(
            text(derivation, "ikm"),
            text(scope, "scoped_seed_sha256_root_scope")
        );
        let swap_id = SwapId::from_bytes(hex_n(text(derivation, "swap_id_bytes")));
        let (bitcoin, monero) = derive_upstream_swap_keys(&sub_seed, &swap_id).expect("in range");
        assert_eq!(
            bitcoin.to_be_bytes().as_slice(),
            hex(text(derivation, "b")),
            "{name}: b"
        );
        assert_eq!(
            monero.to_le_bytes().as_slice(),
            hex(text(derivation, "s_b_le")),
            "{name}: s_b"
        );
        // The derived keys are the ones the swap then used.
        let scenario = Scenario::load(name);
        assert_eq!(swap_id, scenario.swap_id);
        assert_eq!(bitcoin.public_key(), scenario.taker_key.public_key());
        assert_eq!(monero.public_secp(), scenario.taker_share.public_secp());
    }
}

#[test]
fn ownership_proof_vector() {
    // VEC-16, SET-45, SET-46.
    for name in SCENARIOS {
        let scenario = Scenario::load(name);
        let context = entry(&scenario.secrets_file, "ownership_challenge_context");
        let challenge = ownership_challenge(
            &scenario.swap_id,
            &scenario.maker_key.public_key(),
            &scenario.taker_key.public_key(),
            &scenario.lock.outpoint().txid,
        );
        assert_eq!(
            challenge.as_slice(),
            hex(text(context, "challenge_sha256_tag_tag_context")),
            "{name}: challenge"
        );
        assert_eq!(
            scenario.lock.outpoint().txid.to_string(),
            text(context, "tx_lock_txid_display")
        );
        // SET-45: the identifier enters the context in consensus order.
        assert!(text(context, "context").ends_with(
            &scenario
                .lock
                .outpoint()
                .txid
                .to_consensus_bytes()
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
        ));
        assert_eq!(
            &scenario
                .lock
                .ownership_challenge(&scenario.swap_id, scenario.graph.shared()),
            &challenge
        );

        // SET-46: the proofs the reference sent pass our pre-send check.
        scenario
            .lock
            .check_ownership_proofs(&challenge, &scenario.message2.proofs)
            .unwrap_or_else(|error| panic!("{name}: reference proofs refused: {error}"));
        let events = load(name, "crypto/derivation_and_ownership.json");
        let signed = entry(&events, "ownership_sign");
        assert_eq!(
            text(signed, "challenge"),
            text(context, "challenge_sha256_tag_tag_context")
        );
        let proof = OwnershipProof::from_wallet(
            secp_key(text(signed, "public_key")),
            hex(text(signed, "signature_der")),
        );
        assert!(
            scenario.message2.proofs.contains(&proof),
            "{name}: the signed proof is the one on the wire"
        );
        let wallet_key =
            BitcoinSecretKey::from_be_bytes(hex_n(text(signed, "secret_key"))).expect("valid");
        assert_eq!(&wallet_key.public_key(), proof.public_key());
        let compact =
            Signature::from_bytes(hex_n(text(signed, "signature_compact"))).expect("in range");
        assert_eq!(
            compact.to_der(),
            proof.signature_der(),
            "{name}: DER without a sighash byte"
        );
        assert!(!compact.is_high_s());
    }
}

/// Runs the taker's own setup code over a captured handshake and then
/// compares what it would send with what the reference taker sent.
fn replay_setup(name: &'static str) {
    let scenario = Scenario::load(name);
    let taker = scenario.setup(true);
    let maker = scenario.setup(false);

    // The quote the taker accepted: the captured price and the ratio that
    // yields the captured deposit. (The quotes on the wire during setup report
    // a zero maximum, because the maker's balance was already committed.)
    let ratio = if scenario.deposit == 0 {
        "0.0".to_owned()
    } else {
        "0.05".to_owned()
    };
    let quote = format!(
        r#"{{"price":1000000,"min_quantity":20000,"max_quantity":5000000,"refund_policy":{{"type":"PartialRefund","content":{{"anti_spam_deposit_ratio":{ratio}}}}}}}"#
    );
    let quote = AcceptedQuote::check(&decode_quote(quote.as_bytes(), 4096).expect("decodes"), 0)
        .expect("ok");
    let fees = entry(&scenario.secrets_file, "btc_fee_schedule");
    let limits =
        LocalFeeLimits::from_estimate_per_kvb(scenario.fee_rate, scenario.btc).expect("fits");
    // SET-34: the limits the reference derived from the same rate.
    assert_eq!(limits.min_rate, number(fees, "limit_min_rate"), "{name}");
    assert_eq!(limits.max_rate, number(fees, "limit_max_rate"), "{name}");
    assert_eq!(
        limits.max_path_fee,
        number(fees, "limit_max_path_fee_sat"),
        "{name}"
    );
    let terms = SetupTerms::new(
        scenario.profile,
        reserved(scenario.swap_id),
        scenario.btc,
        &scenario.refund_address,
        quote,
        // The captured swaps ran at the maker's quote; the limit is one piconero.
        PriceLimit::MinXmrPiconero(1),
        5,
        limits,
    )
    .expect("valid terms");
    assert_eq!(
        &encode_spot_price_request(&terms.spot_price_request()),
        taker[0].as_ref().expect("kept")
    );
    let offered = check_spot_price_response(
        &terms,
        decode_spot_price_response(maker[0].as_ref().expect("kept")).expect("decodes"),
    )
    .expect("offer within tolerance");

    // Message1: the captured frame where it is kept, otherwise the captured
    // maker values with a proof made here for the captured share.
    let message1 = match &maker[1] {
        Some(body) => ok(decode_message1(body).expect("decodes")),
        None => Message1 {
            a: scenario.maker_key.public_key(),
            s_a_monero: scenario.maker_share.public_ed25519().to_bytes(),
            s_a_bitcoin: scenario.maker_share.public_secp(),
            dleq_proof_s_a: dleq::prove(
                &scenario.maker_share,
                &mut ChaCha20Rng::from_seed([0x5a; 32]),
            ),
            v_a: scenario.maker_view.clone(),
            redeem_address: scenario.redeem_address.clone(),
            punish_address: scenario.punish_address.clone(),
            fee_rate: scenario.fee_rate,
            redeem_multiplier: scenario.multiplier,
            amnesty_amount: scenario.deposit,
        },
    };
    let verified = check_message1(&terms, offered, &scenario.secrets(), &message1)
        .unwrap_or_else(|error| panic!("{name}: reference Message1 refused: {error}"));
    assert_eq!(verified.deposit(), scenario.deposit);
    assert_eq!(verified.fees().base, number(fees, "base_sat"));

    // XMR-21 to XMR-23, XMR-27: the lock address and the Hermes address.
    if list(&scenario.secrets_file)
        .iter()
        .any(|entry| entry["kind"] == "xmr_lock_constructed")
    {
        let constructed = entry(&scenario.secrets_file, "xmr_lock_constructed");
        let lock_address = verified.joint_keys().lock_address(MoneroNetwork::Mainnet);
        assert_eq!(
            lock_address,
            text(constructed, "lock_address"),
            "{name}: lock address"
        );
        let hermes = verified.joint_keys().hermes_address(
            MoneroNetwork::Mainnet,
            &scenario.taker_share.public_ed25519(),
        );
        assert!(
            text(constructed, "all_tx_keys").contains(&hermes),
            "{name}: Hermes address"
        );
    }

    // Message2 from the taker's own lock plan.
    let prevouts = scenario
        .message2
        .witness_utxos
        .iter()
        .map(|utxo| utxo.clone().expect("present"))
        .collect();
    let plan = LockPlan::new(
        &terms,
        &verified,
        &scenario.secrets(),
        scenario.message2.unsigned_tx.clone(),
        prevouts,
    )
    .expect("reference lock accepted");
    assert_eq!(
        &plan
            .message2(&scenario.message2.proofs)
            .expect("reference proofs accepted"),
        taker[2].as_ref().expect("kept"),
        "{name}: Message2"
    );

    // Message3 verified, Message4 produced: the same bytes the reference taker sent.
    let verified3 = check_message3(
        &plan,
        &scenario.secrets(),
        scenario.deposit,
        &scenario.message3(),
    )
    .unwrap_or_else(|error| panic!("{name}: reference Message3 refused: {error}"));
    assert_eq!(
        matches!(verified3.refund(), RefundSignatures::Full { .. }),
        scenario.deposit == 0,
        "{name}: refund variant"
    );
    // Message4: the same shape as the reference taker's, and both sets of
    // signatures verify for B on the same templates. The bytes differ only by
    // the plain nonce derivation (QUESTIONS.md, round two).
    let message4 =
        build_message4(&plan, &verified3, &scenario.secrets(), scenario.deposit).expect("signs");
    let reference4 = scenario.message4();
    let taker_public = scenario.taker_key.public_key();
    for (kind, ours, theirs) in [
        (
            TxKind::Punish,
            Some(&message4.tx_punish_sig),
            Some(&reference4.tx_punish_sig),
        ),
        (
            TxKind::Cancel,
            Some(&message4.tx_cancel_sig),
            Some(&reference4.tx_cancel_sig),
        ),
        (
            TxKind::EarlyRefund,
            Some(&message4.tx_early_refund_sig),
            Some(&reference4.tx_early_refund_sig),
        ),
        (
            TxKind::Reclaim,
            message4.tx_reclaim_sig.as_ref(),
            reference4.tx_reclaim_sig.as_ref(),
        ),
        (
            TxKind::Withhold,
            message4.tx_withhold_sig.as_ref(),
            reference4.tx_withhold_sig.as_ref(),
        ),
        (
            TxKind::Mercy,
            message4.tx_mercy_sig.as_ref(),
            reference4.tx_mercy_sig.as_ref(),
        ),
    ] {
        assert_eq!(
            ours.is_some(),
            theirs.is_some(),
            "{name}: {kind:?} presence"
        );
        for signature in [ours, theirs].into_iter().flatten() {
            assert!(
                plan.graph()
                    .verify(kind, &taker_public, signature)
                    .expect("exists"),
                "{name}: {kind:?}"
            );
            assert!(!signature.is_high_s());
        }
    }
    // Re-encoding the reference's Message4 is byte-exact (checked in the frame test).
    assert_eq!(
        ok(decode_message4(&encode_message4(&message4)).expect("decodes")),
        message4
    );

    // The record completes the taker's own transactions exactly as mined.
    let setup = CommittedSetup::confirm(
        plan,
        verified,
        verified3,
        100,
        decode_persistence_confirmation(maker[3].as_ref().expect("kept")).expect("decodes"),
        101,
    )
    .expect("confirmed");
    let on_chain = scenario.on_chain();
    let raw = |label: &str| {
        on_chain
            .iter()
            .find(|(each, _)| each == label)
            .map(|(_, tx)| hex(text(tx, "raw_hex")))
    };
    let signed_lock =
        Transaction::deserialize(&raw("lock").expect("lock is on chain")).expect("decodes");
    let record = SwapRecord::new(
        &setup,
        &terms,
        &scenario.secrets(),
        endpoint(),
        signed_lock,
        scenario.lock_fee,
        1,
    )
    .unwrap_or_else(|error| panic!("{name}: record refused: {error}"));
    // What the record completes spends the same outpoint with the same
    // identifier and the same maker-key witness item as the mined transaction.
    let same_spend = |ours: &Transaction, mined: &[u8], label: &str| {
        let mined = Transaction::deserialize(mined).expect("decodes");
        assert_eq!(ours.txid(), mined.txid(), "{name}: {label} txid");
        assert_eq!(
            ours.inputs[0].witness[1..],
            mined.inputs[0].witness[1..],
            "{name}: {label} maker item"
        );
        assert!(
            ours.weight().abs_diff(mined.weight()) <= 1,
            "{name}: {label} weight"
        );
    };
    if let Some(cancel) = raw("cancel") {
        same_spend(
            &record.signed_cancel().expect("completes"),
            &cancel,
            "cancel",
        );
    }
    for label in ["full_refund", "partial_refund"] {
        if let Some(refund) = raw(label) {
            let (kind, tx) = record.signed_refund().expect("completes");
            assert_eq!(Some(kind), kind_of(label));
            same_spend(&tx, &refund, label);
        }
    }
    if let Some(reclaim) = raw("reclaim") {
        same_spend(
            &record.signed_reclaim().expect("completes"),
            &reclaim,
            "reclaim",
        );
    }
    // XMR-63 to XMR-68: the maker's Monero lock, verified with the record's own
    // keys and amount, then handed to the state machine (FSM-30).
    let monero = load(name, "monero/transactions.json");
    if let Some(lock) = list(&monero["lock"]).first() {
        let txid: [u8; 32] = hex_n(text(lock, "txid"));
        let raw_lock = hex(text(&lock["node_view"], "as_hex"));
        let evidence = LockEvidence {
            candidate_txid: txid,
            transaction: LockTransactionBytes::Full(&raw_lock),
            source_flagged_untrusted: false,
            block_hardfork_version: None,
            earlier_output_keys: &[],
        };
        let verdict = record.verify_monero_lock(&evidence);
        let verified =
            verdict.unwrap_or_else(|refusal| panic!("{name}: Monero lock refused: {refusal}"));
        assert_eq!(
            (verified.txid, verified.amount),
            (txid, scenario.xmr),
            "{name}"
        );
        let transition = step(
            &record,
            &TakerPolicy::default(),
            &Progress::default(),
            &State::XmrCandidate { tx_hash: txid },
            &Event::LockVerified(verdict),
        );
        assert!(
            matches!(transition.next_state(), State::XmrSeen { .. }),
            "{name}"
        );
        assert_eq!(
            transition.next_progress().verified_lock,
            Some(verified),
            "{name}"
        );
    }
    if let Some(redeem) = raw("redeem") {
        let released = record.redeem_encsig().expect("signs");
        let candidate = Transaction::deserialize(&redeem).expect("decodes");
        let share = record
            .extract_maker_share(&candidate, &released)
            .expect("extracts");
        // XMR-80: the combined key opens the lock address.
        record.spend_key(&share).expect("opens the lock address");
    }
}

#[test]
fn taker_setup_replays_the_happy_path_capture() {
    replay_setup("happy_path");
}

#[test]
fn taker_setup_replays_a_partial_refund_capture() {
    replay_setup("partial_refund_reclaim");
}

#[test]
fn taker_setup_replays_a_full_refund_capture() {
    replay_setup("refund_full");
}

#[test]
fn post_setup_messages_decode_and_reencode() {
    // VEC-10, VEC-18, FSM-58 to FSM-74.
    let mut counts = [0usize; 4];
    for name in SCENARIOS {
        let scenario = Scenario::load(name);
        let lock_txid = list(&load(name, "monero/transactions.json")["lock"])
            .first()
            .map(|lock| hex_n::<32>(text(lock, "txid")));
        for message in &scenario.messages {
            let body = message.bytes.as_ref();
            match (message.protocol.as_str(), message.from_taker) {
                (crate::params::TRANSFER_PROOF_PROTOCOL_ID, false) => {
                    let body = body.expect("kept");
                    let request = decode_transfer_proof_request(body).expect("decodes");
                    assert_eq!(
                        &encode_transfer_proof_request(&request),
                        body,
                        "{name}: transfer proof"
                    );
                    assert_eq!(request.swap_id, scenario.swap_id);
                    assert_eq!(
                        Some(request.tx_lock_proof.tx_hash),
                        lock_txid,
                        "{name}: XMR-60"
                    );
                    let constructed = entry(&scenario.secrets_file, "xmr_lock_constructed");
                    assert_eq!(
                        request.tx_lock_proof.tx_key.as_slice(),
                        hex(text(constructed, "tx_key_for_lock_address")),
                        "{name}: transaction key"
                    );
                    counts[0] += 1;
                }
                (crate::params::ENCRYPTED_SIGNATURE_PROTOCOL_ID, true) => {
                    let body = body.expect("kept");
                    let (swap_id, encsig) =
                        decode_encrypted_signature_request(body).expect("decodes");
                    assert_eq!(
                        &encode_encrypted_signature_request(&swap_id, &encsig),
                        body,
                        "{name}"
                    );
                    assert_eq!(swap_id, scenario.swap_id);
                    // XMR-55, BTC-41: our deterministic signer regenerates the released bytes.
                    let ours = scenario
                        .graph
                        .encrypted_sign_redeem(
                            &scenario.taker_key,
                            &scenario.maker_share.public_secp(),
                        )
                        .expect("signs");
                    assert_eq!(
                        ours.to_bytes(),
                        encsig.to_bytes(),
                        "{name}: redeem adaptor signature"
                    );
                    counts[1] += 1;
                }
                (
                    crate::params::TRANSFER_PROOF_PROTOCOL_ID
                    | crate::params::ENCRYPTED_SIGNATURE_PROTOCOL_ID,
                    _,
                ) => {
                    // FSM-58: one byte. FSM-69 rule 3: or nothing, when the maker drops the request.
                    let body = body.expect("kept");
                    if !body.is_empty() {
                        assert_eq!(body.as_slice(), ACKNOWLEDGMENT, "{name}");
                        decode_acknowledgment(body).expect("decodes");
                        counts[2] += 1;
                    }
                }
                (crate::params::COOPERATIVE_REDEEM_PROTOCOL_ID, true) => {
                    assert_eq!(
                        &encode_cooperative_redeem_request(&scenario.swap_id),
                        body.expect("kept"),
                        "{name}"
                    );
                }
                (crate::params::COOPERATIVE_REDEEM_PROTOCOL_ID, false) => {
                    let body = body.expect("kept");
                    let response = decode_cooperative_redeem_response(body).expect("decodes");
                    assert_eq!(
                        &encode_cooperative_redeem_response(&response),
                        body,
                        "{name}"
                    );
                    let CooperativeRedeemResponse::Fullfilled {
                        swap_id,
                        s_a,
                        lock_transfer_proof,
                    } = response
                    else {
                        panic!("{name}: expected a fulfilled answer");
                    };
                    assert_eq!(swap_id, scenario.swap_id);
                    // XMR-107, FSM-77.
                    let share = MakerSpendShare::from_revealed_ed25519(
                        &s_a,
                        &scenario.maker_share.public_ed25519(),
                    )
                    .expect("matches S_a");
                    let joint = JointMoneroKeys::combine(
                        &scenario.maker_share.public_ed25519(),
                        &scenario.taker_share.public_ed25519(),
                        &scenario.maker_view,
                        &scenario.taker_view,
                    )
                    .expect("valid");
                    MoneroSpendKey::combine(&share, &scenario.taker_share, &joint)
                        .expect("opens the address");
                    assert_eq!(
                        Some(lock_transfer_proof.tx_hash),
                        lock_txid,
                        "{name}: XMR-108"
                    );
                    counts[3] += 1;
                }
                (crate::params::QUOTE_PROTOCOL_ID, true) => {
                    // VEC-1.
                    assert_eq!(body.expect("kept").as_slice(), QUOTE_REQUEST_BODY, "{name}");
                }
                (crate::params::QUOTE_PROTOCOL_ID, false) => {
                    // NET-52 to NET-54: a real quote with a reserve proof decodes.
                    let quote = decode_quote(body.expect("kept"), 64 * 1024).expect("decodes");
                    assert_eq!(quote.price, 1_000_000, "{name}");
                    let ratio = quote.refund_policy.anti_spam_deposit_ratio;
                    // SET-31: the quoted ratio yields exactly the deposit the maker announced.
                    assert_eq!(
                        ratio.floor_mul(scenario.btc),
                        Some(scenario.deposit),
                        "{name}: deposit"
                    );
                    if let Some(proof) = &quote.reserve_proof {
                        assert!(proof.proof.starts_with("ReserveProofV2"), "{name}: XMR-93");
                        assert!(proof.message.starts_with("12D3KooW"), "{name}: XMR-92");
                    }
                }
                (SETUP_PROTOCOL, _) => {}
                (other, _) => panic!("{name}: unexpected protocol {other}"),
            }
        }
    }
    assert!(counts.iter().all(|count| *count > 0), "{counts:?}");
}

/// The fields of one line of the codec vector file. The file is not valid
/// JSON on every line (some names carry unescaped quotes), so the two fields
/// used are cut out by position.
fn codec_vectors() -> Vec<(String, Vec<u8>)> {
    let path = vectors_dir().join("_codec/codec_vectors.jsonl");
    let content = fs::read_to_string(&path).expect("codec vectors");
    content
        .lines()
        .filter_map(|line| {
            let name_start = line.find("\"name\":\"")? + 8;
            let hex_marker = line.find("\",\"encoding\":\"")?;
            let hex_start = line.find("\"hex\":\"")? + 7;
            let hex_end = hex_start + line[hex_start..].find('"')?;
            Some((
                line[name_start..hex_marker].to_owned(),
                hex(&line[hex_start..hex_end]),
            ))
        })
        .collect()
}

#[test]
fn codec_vectors_round_trip() {
    let vectors = codec_vectors();
    let find = |name: &str| {
        vectors
            .iter()
            .find(|(each, _)| each == name)
            .unwrap_or_else(|| panic!("no codec vector {name}"))
            .1
            .clone()
    };
    let mut checked = 0;
    for (name, bytes) in &vectors {
        if name.starts_with("setup_spot_price_response_error") {
            let response = ok(decode_spot_price_response(bytes).expect(name));
            assert!(matches!(response, SpotPriceResponse::Error(_)), "{name}");
            assert_eq!(&encode_spot_price_response(&response), bytes, "{name}");
            checked += 1;
        } else if name.starts_with("setup_error_") {
            let Envelope::Err(error) = decode_message1(bytes).expect(name) else {
                panic!("{name}: not an Err envelope");
            };
            assert_eq!(&encode_setup_error_envelope(&error), bytes, "{name}");
            checked += 1;
        } else if name.starts_with("coop_redeem_response") {
            let response = decode_cooperative_redeem_response(bytes).expect(name);
            assert_eq!(
                &encode_cooperative_redeem_response(&response),
                bytes,
                "{name}"
            );
            checked += 1;
        } else if name.starts_with("quote_response_ratio") || name == "quote_response_zero_quote" {
            decode_quote(bytes, 4096).expect(name);
            checked += 1;
        }
    }
    assert!(checked >= 25, "only {checked} codec vectors were exercised");

    // SET-63, SET-68, FSM-74.
    assert_eq!(
        encode_decision(Decision::Commit),
        find("setup_decision_commit")
    );
    assert_eq!(
        encode_decision(Decision::Abort),
        find("setup_decision_abort")
    );
    assert_eq!(
        encode_persistence_confirmation(),
        find("setup_swap_persisted")
    );
    assert_eq!(
        encode_cooperative_redeem_request(&SwapId::from_bytes(hex_n(
            "00112233445566778899aabbccddeeff"
        ))),
        find("coop_redeem_request")
    );
    assert_eq!(find("request_response_cbor_unit_response"), ACKNOWLEDGMENT);
    assert_eq!(find("quote_request_unit"), QUOTE_REQUEST_BODY);
    // SET-17: the codec vector is the bare record; on the wire it sits in `Ok` (VEC-5).
    let mut enveloped = hex("a1624f6b");
    enveloped.extend_from_slice(&find("setup_spot_price_request_mainnet_1000000_sat"));
    let request = ok(decode_spot_price_request(&enveloped).expect("decodes"));
    assert_eq!(encode_spot_price_request(&request), enveloped);
    // SET-10: the taker also accepts reversed keys.
    let mut reversed = hex("a1624f6b");
    reversed.extend_from_slice(&find("setup_spot_price_request_keys_reversed"));
    assert_eq!(
        ok(decode_spot_price_request(&reversed).expect("decodes")),
        request
    );

    // SET-83 against VEC-9: the captured error carries floats, half precision
    // for 0.25 and double precision for 0.2. See QUESTIONS.md, round two.
    let Envelope::Err(SetupError::AntiSpamDepositRatioTooHigh { ratio, max }) = decode_message1(
        &find("setup_error_anti_spam_deposit_ratio_too_high_0.25_max_0.2"),
    )
    .expect("decodes") else {
        panic!("expected the ratio error");
    };
    assert_eq!(
        (ratio, max),
        (WireNumber::Float(0.25), WireNumber::Float(0.2))
    );

    // NET-53 against VEC-2: the captured quote for a ratio of 0.000001 prints
    // an exponent. See QUESTIONS.md, round two.
    let body = find("quote_response_ratio_0.000001");
    assert!(body.windows(4).any(|window| window == b"1e-6"));
    let quote = decode_quote(&body, 4096).expect("decodes");
    assert_eq!(
        quote.refund_policy.anti_spam_deposit_ratio,
        Decimal::parse("0.000001").expect("parses")
    );
    assert_eq!(
        quote
            .refund_policy
            .anti_spam_deposit_ratio
            .floor_mul(5_000_000),
        Some(5)
    );
    // The reference decoder's tolerance cases (codec vectors without bytes):
    // a null `content` on FullRefund and a null `reserve_proof` are accepted.
    for body in [
        r#"{"price":1000000,"min_quantity":1,"max_quantity":2,"refund_policy":{"type":"FullRefund","content":null}}"#,
        r#"{"price":1000000,"min_quantity":1,"max_quantity":2,"refund_policy":{"type":"FullRefund"},"reserve_proof":null}"#,
        r#"{"price":1000000,"min_quantity":1,"max_quantity":2,"refund_policy":{"type":"PartialRefund","content":{"anti_spam_deposit_ratio":"0.05"}},"x":1}"#,
    ] {
        decode_quote(body.as_bytes(), 4096).expect(body);
    }
    for (token, deposit) in [
        ("0.05", 50_000u64),
        ("0.2", 200_000),
        ("0.0001", 100),
        ("0.001", 1_000),
        ("0.015", 15_000),
        ("0.07", 70_000),
        ("0.123456789", 123_456),
    ] {
        let quote =
            decode_quote(&find(&format!("quote_response_ratio_{token}")), 4096).expect(token);
        assert_eq!(
            quote
                .refund_policy
                .anti_spam_deposit_ratio
                .floor_mul(1_000_000),
            Some(deposit),
            "{token}"
        );
    }
}
