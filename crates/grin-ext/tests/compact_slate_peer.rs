//! Actual pinned peer round production over disposable synthetic mainnet inputs.
use grin_core_reference::{
    core::{transaction::Weighting, FeeFields},
    libtx::{build, proof},
};
use grin_ext::slate::CommitsV4;
use grin_ext::*;
use grin_keychain_reference::{ExtKeychain, Keychain, SwitchCommitmentType as RefSwitch};
use grin_wallet_libwallet::{Context, Slate, SlateState, SlateVersion, VersionedSlate};
use hmac::{Hmac, Mac};
use sha2::Sha512;

const AMOUNT: u64 = 11_000_000_000;
const FEE: u64 = 23_000_000;
const INPUT: u64 = 30_000_000_000;
fn master() -> [u8; 64] {
    let seed = random_secret_nonce();
    let mut mac = Hmac::<Sha512>::new_from_slice(b"IamVoldemort").expect("fixed derivation domain");
    mac.update(&seed);
    mac.finalize().into_bytes().into()
}
fn input(ext: &[u8; 64]) -> UnspentOutput {
    let path = [0, 0, 0, 0];
    let blind = derive_blind(ext, &path, INPUT, SwitchCommitmentType::Regular).unwrap();
    UnspentOutput {
        path,
        amount: INPUT,
        commitment: pedersen_commit(INPUT, &blind).unwrap(),
        is_coinbase: false,
    }
}
fn reference(slate: &SlateV4) -> Slate {
    Slate::deserialize_upgrade(&serialize_slate_v4(slate).unwrap())
        .expect("reference parses public initial slate")
}
fn ours(slate: Slate) -> SlateV4 {
    use grin_core_reference::ser::{self, ProtocolVersion};
    let value = VersionedSlate::into_version(slate, SlateVersion::V4).unwrap();
    let json = parse_slate_v4(&serde_json::to_string(&value).unwrap())
        .expect("Smirk parses actual reference JSON response");
    let VersionedSlate::V4(v4) = value else {
        panic!("explicit V4 reference");
    };
    let binary = ser::ser_vec(
        &grin_wallet_libwallet::slate_versions::v4_bin::SlateV4Bin(v4),
        ProtocolVersion(2),
    )
    .unwrap();
    assert!(
        serialize_slate_v4_bin(&json).unwrap() == binary,
        "actual reference JSON and raw binary signatures agree"
    );
    let packet = SlatepackBin::plain(binary, None).to_bytes();
    let armor = slatepack_armor(&packet);
    let decoded = grin_wallet_libwallet::SlatepackArmor::decode(armor.as_bytes())
        .expect("reference armor decoder");
    assert!(
        decoded == packet,
        "actual reference accepts the public manual envelope"
    );
    let wrapped = SlatepackBin::from_bytes(&slatepack_dearmor(&armor).unwrap()).unwrap();
    let result = deserialize_slate_v4_bin(&wrapped.payload)
        .expect("actual reference binary response decodes");
    assert!(
        result == json,
        "same public partial survives JSON, binary and armored exchange"
    );
    result
}
fn reference_reply(initial: &SlateV4, invoice: bool) -> (SlateV4, Vec<UnspentOutput>) {
    let keychain = ExtKeychain::from_seed(&random_secret_nonce(), false).unwrap();
    let parent = ExtKeychain::derive_key_id(0, 0, 0, 0, 0);
    let mut context = Context::new(keychain.secp(), &parent, false, false);
    let mut slate = reference(initial);
    slate.tx = Some(Slate::empty_transaction());
    let output_id = ExtKeychain::derive_key_id(4, 0, 0, 1, 0);
    let mut inputs = Vec::new();
    let elems = if invoice {
        let input_id = ExtKeychain::derive_key_id(4, 0, 0, 0, 0);
        slate.fee_fields = FeeFields::new(0, FEE).unwrap();
        context.add_input(&input_id, &None, INPUT);
        context.add_output(&output_id, &None, INPUT - AMOUNT - FEE);
        inputs.push(UnspentOutput {
            path: [0, 0, 0, 0],
            amount: INPUT,
            commitment: keychain
                .commit(INPUT, &input_id, RefSwitch::Regular)
                .unwrap()
                .0,
            is_coinbase: false,
        });
        vec![
            build::input(INPUT, input_id),
            build::output(INPUT - AMOUNT - FEE, output_id),
        ]
    } else {
        context.add_output(&output_id, &None, AMOUNT);
        vec![build::output(AMOUNT, output_id)]
    };
    slate
        .add_transaction_elements(&keychain, &proof::ProofBuilder::new(&keychain), elems)
        .unwrap();
    slate.fill_round_1(&keychain, &mut context).unwrap();
    slate
        .fill_round_2(&keychain, &context.sec_key, &context.sec_nonce)
        .unwrap();
    slate.adjust_offset(&keychain, &context).unwrap();
    slate
        .remove_other_sigdata(&keychain, &context.sec_nonce, &context.sec_key)
        .unwrap();
    slate.amount = 0;
    if !invoice {
        slate.fee_fields = FeeFields::zero();
    }
    slate.state = if invoice {
        SlateState::Invoice2
    } else {
        SlateState::Standard2
    };
    (ours(slate), inputs)
}
fn validate(value: serde_json::Value) {
    grin_core_reference::global::set_local_chain_type(
        grin_core_reference::global::ChainTypes::Mainnet,
    );
    let tx: grin_core_reference::core::Transaction =
        serde_json::from_value(value).expect("reference transaction JSON");
    tx.validate(Weighting::AsTransaction)
        .expect("independent complete mainnet transaction validation");
}
#[test]
fn smirk_send_accepts_actual_reference_compact_s2() {
    let ext = master();
    let inputs = vec![input(&ext)];
    let original = create_send_transaction(&CreateSendTxParams {
        extended_private_key: ext,
        legacy_extended_private_key: None,
        inputs: inputs.clone(),
        amount: AMOUNT,
        fee: FEE,
        kernel_features: KernelFeatures::Plain { fee: FEE },
        change_path: [0, 0, 1, 0],
        kernel_offset: random_secret_nonce(),
        kernel_nonce: random_secret_nonce(),
        bp_rewind_nonce: random_secret_nonce(),
        bp_private_nonce: random_secret_nonce(),
        slate_id: None,
    })
    .unwrap();
    let (response, _) = reference_reply(&original.slate, false);
    assert!(response.sigs.len() == 1 && response.amt == 0 && response.fee == 0);
    let finalized = finalize_send_slate(&FinalizeSendParams {
        s2_slate: response,
        sender_context: original.context,
        sender_inputs: inputs,
        change_output: original.change_output,
    })
    .expect("actual compact reference S2 finalizes");
    validate(finalized.tx_json);
    validate_binary(&finalized.tx_bytes);
}
#[test]
fn smirk_invoice_accepts_actual_reference_compact_i2() {
    let original = create_invoice(&CreateInvoiceParams {
        extended_private_key: master(),
        amount: AMOUNT,
        fee: FEE,
        kernel_features: KernelFeatures::Plain { fee: FEE },
        output_path: [0, 0, 0, 0],
        kernel_offset: [0; 32],
        receiver_kernel_nonce: random_secret_nonce(),
        bp_rewind_nonce: random_secret_nonce(),
        bp_private_nonce: random_secret_nonce(),
        slate_id: None,
    })
    .unwrap();
    let (response, inputs) = reference_reply(&original.slate, true);
    assert!(response.sigs.len() == 1 && response.amt == 0);
    let finalized = finalize_invoice(&FinalizeInvoiceParams {
        i2_slate: response,
        receiver_context: original.context,
        sender_inputs: inputs,
    })
    .expect("actual compact reference I2 finalizes");
    validate(finalized.tx_json);
    validate_binary(&finalized.tx_bytes);
}

struct ReferenceInitiator {
    keychain: ExtKeychain,
    context: Context,
    original: Slate,
}
fn reference_initial(invoice: bool) -> (SlateV4, ReferenceInitiator) {
    grin_core_reference::global::set_local_chain_type(
        grin_core_reference::global::ChainTypes::Mainnet,
    );
    let keychain = ExtKeychain::from_seed(&random_secret_nonce(), false).unwrap();
    let parent = ExtKeychain::derive_key_id(0, 0, 0, 0, 0);
    let mut context = Context::new(keychain.secp(), &parent, false, true);
    let mut slate = Slate::blank(2, invoice);
    slate.version_info.version = 4;
    slate.amount = AMOUNT;
    slate.fee_fields = if invoice {
        FeeFields::zero()
    } else {
        FeeFields::new(0, FEE).unwrap()
    };
    let output_id = ExtKeychain::derive_key_id(4, 0, 0, 1, 0);
    let elements = if invoice {
        context.add_output(&output_id, &None, AMOUNT);
        vec![build::output(AMOUNT, output_id)]
    } else {
        let input_id = ExtKeychain::derive_key_id(4, 0, 0, 0, 0);
        context.add_input(&input_id, &None, INPUT);
        context.add_output(&output_id, &None, INPUT - AMOUNT - FEE);
        vec![
            build::input(INPUT, input_id),
            build::output(INPUT - AMOUNT - FEE, output_id),
        ]
    };
    slate
        .add_transaction_elements(&keychain, &proof::ProofBuilder::new(&keychain), elements)
        .unwrap();
    slate.fill_round_1(&keychain, &mut context).unwrap();
    slate.adjust_offset(&keychain, &context).unwrap();
    let original = slate.clone();
    slate.compact().unwrap();
    (
        ours(slate),
        ReferenceInitiator {
            keychain,
            context,
            original,
        },
    )
}
fn reference_finalize(peer: ReferenceInitiator, response: &SlateV4) {
    use grin_core_reference::core::Inputs;
    let mut slate = reference(response);
    slate.amount = AMOUNT;
    let original = peer.original.tx.as_ref().unwrap();
    let mut tx = slate.tx.take().unwrap();
    if let Inputs::FeaturesAndCommit(inputs) = &original.body.inputs {
        for input in inputs {
            let exists = match &tx.body.inputs {
                Inputs::FeaturesAndCommit(current) => {
                    current.iter().any(|value| value.commit == input.commit)
                }
                _ => false,
            };
            if !exists {
                tx = tx.with_input(*input);
            }
        }
    } else {
        panic!("reference retained full input features");
    }
    for output in original.outputs() {
        if !tx
            .outputs()
            .iter()
            .any(|value| value.commitment() == output.commitment())
        {
            tx = tx.with_output(*output);
        }
    }
    slate.tx = Some(tx);
    slate.update_kernel().unwrap();
    let mut context = peer.context;
    slate.fill_round_1(&peer.keychain, &mut context).unwrap();
    slate
        .fill_round_2(&peer.keychain, &context.sec_key, &context.sec_nonce)
        .expect("reference verifies actual Smirk partial and signs its own");
    slate
        .finalize(&peer.keychain)
        .expect("reference finalizes the complete restored transaction");
    grin_core_reference::global::set_local_chain_type(
        grin_core_reference::global::ChainTypes::Mainnet,
    );
    slate
        .tx
        .as_ref()
        .unwrap()
        .validate(Weighting::AsTransaction)
        .expect("reference mainnet consensus validation");
}
#[test]
fn reference_send_accepts_actual_smirk_s2_and_finalizes() {
    let (initial, peer) = reference_initial(false);
    assert!(initial.coms.is_none());
    let response = sign_incoming_send_slate(&SignIncomingSendParams {
        extended_private_key: master(),
        s1_slate: initial,
        output_path: [0, 0, 0, 0],
        receiver_kernel_nonce: random_secret_nonce(),
        bp_rewind_nonce: random_secret_nonce(),
        bp_private_nonce: random_secret_nonce(),
    })
    .unwrap();
    reference_finalize(peer, &response.slate);
}
#[test]
fn reference_fee_omitted_invoice_accepts_smirk_i2_and_finalizes() {
    let (initial, peer) = reference_initial(true);
    assert!(initial.fee == 0 && initial.coms.is_none());
    let ext = master();
    let inputs = vec![input(&ext)];
    let quoted = grin_ext::wallet_flows::quote_invoice_fee(&initial, &inputs).unwrap();
    assert!(quoted == FEE);
    let params = SignInvoiceParams {
        extended_private_key: ext,
        legacy_extended_private_key: None,
        i1_slate: initial,
        inputs,
        change_path: [0, 0, 1, 0],
        sender_kernel_nonce: random_secret_nonce(),
        sender_kernel_offset: random_secret_nonce(),
        bp_rewind_nonce: random_secret_nonce(),
        bp_private_nonce: random_secret_nonce(),
    };
    let response = sign_invoice(&params).unwrap();
    let replay = sign_invoice(&params).unwrap();
    assert!(
        serialize_slate_v4(&response.slate).unwrap() == serialize_slate_v4(&replay.slate).unwrap(),
        "retained producer inputs replay exact JSON bytes"
    );
    assert!(
        serialize_slate_v4_bin(&response.slate).unwrap()
            == serialize_slate_v4_bin(&replay.slate).unwrap(),
        "retained producer inputs replay exact binary bytes"
    );
    assert!(response.slate.fee == quoted);
    reference_finalize(peer, &response.slate);
}

fn validate_binary(bytes: &[u8]) {
    use grin_core_reference::ser::{self, DeserializationMode, ProtocolVersion};
    let mut source = bytes;
    let tx: grin_core_reference::core::Transaction =
        ser::deserialize(&mut source, ProtocolVersion(2), DeserializationMode::Full)
            .expect("reference full binary transaction decode");
    assert!(source.is_empty());
    tx.validate(Weighting::AsTransaction)
        .expect("reference binary transaction mainnet validation");
}

fn invoice_with_offset(legacy: bool) -> CreateInvoiceOutput {
    let mut original = create_invoice(&CreateInvoiceParams {
        extended_private_key: master(),
        amount: AMOUNT,
        fee: FEE,
        kernel_features: KernelFeatures::Plain { fee: FEE },
        output_path: [0, 0, 0, 0],
        kernel_offset: random_secret_nonce(),
        receiver_kernel_nonce: random_secret_nonce(),
        bp_rewind_nonce: random_secret_nonce(),
        bp_private_nonce: random_secret_nonce(),
        slate_id: None,
    })
    .unwrap();
    if legacy {
        original.slate.sigs[0].xs =
            public_key_from_secret_key(&original.context.output_blind).unwrap();
        let mut old = serde_json::to_value(&original.context).unwrap();
        old.as_object_mut().unwrap().remove("initial_offset");
        old.as_object_mut().unwrap().remove("original_slate");
        original.context = serde_json::from_value(old).unwrap();
        original.context.original_slate = Some(original.slate.clone());
    }
    original
}
#[test]
fn nonzero_invoice_offsets_accept_stock_and_legacy_payers_without_new_receiver_keys() {
    for legacy in [false, true] {
        let original = invoice_with_offset(legacy);
        let original_offset = original.slate.off;
        let (response, inputs) = reference_reply(&original.slate, true);
        let params = FinalizeInvoiceParams {
            i2_slate: response.clone(),
            receiver_context: original.context,
            sender_inputs: inputs,
        };
        let prepared = grin_ext::wallet_flows::prepare_finalize_invoice(&params).unwrap();
        assert!(
            prepared.sigs[0].part.is_none(),
            "preflight never produces our partial"
        );
        let expected = if legacy {
            grin_ext::blind::sub(&response.off, &original_offset)
        } else {
            response.off
        };
        assert!(
            prepared.off == expected,
            "only the complete-body-valid offset is selected"
        );
        let mut missing = params.clone();
        missing.receiver_context.original_slate = None;
        assert!(grin_ext::wallet_flows::prepare_finalize_invoice(&missing).is_err());
        let mut altered = params.clone();
        altered
            .receiver_context
            .original_slate
            .as_mut()
            .unwrap()
            .sigs[0]
            .nonce = public_key_from_secret_key(&random_secret_nonce()).unwrap();
        assert!(grin_ext::wallet_flows::prepare_finalize_invoice(&altered).is_err());
        let final_tx = finalize_invoice(&params).unwrap();
        validate(final_tx.tx_json);
        validate_binary(&final_tx.tx_bytes);
    }
}
#[test]
fn legacy_smirk_invoice_total_offset_convention_remains_balance_checked() {
    let original = invoice_with_offset(true);
    let ext = master();
    let selected = input(&ext);
    let input_blind =
        derive_blind(&ext, &selected.path, INPUT, SwitchCommitmentType::Regular).unwrap();
    let change_amount = INPUT - AMOUNT - FEE;
    let change_blind = derive_blind(
        &ext,
        &[0, 0, 1, 0],
        change_amount,
        SwitchCommitmentType::Regular,
    )
    .unwrap();
    let (commitment, proof, _) = create_recoverable_output(
        &ext,
        change_amount,
        &change_blind,
        &[0, 0, 1, 0],
        SwitchCommitmentType::Regular,
        &random_secret_nonce(),
    )
    .unwrap();
    let excess =
        grin_ext::blind::sender_blind_excess(&[input_blind], &[change_blind], &original.slate.off);
    let mut response = sender_round_i2(&SenderRoundI2Params {
        i1_slate: original.slate.clone(),
        sender_blind_excess: excess,
        sender_kernel_nonce: random_secret_nonce(),
    })
    .unwrap()
    .slate;
    response.coms = Some(vec![
        CommitsV4 {
            f: 0,
            c: selected.commitment,
            p: None,
        },
        CommitsV4 {
            f: 0,
            c: commitment,
            p: Some(proof),
        },
    ]);
    let params = FinalizeInvoiceParams {
        i2_slate: response,
        receiver_context: original.context,
        sender_inputs: vec![selected],
    };
    let prepared = grin_ext::wallet_flows::prepare_finalize_invoice(&params).unwrap();
    assert!(
        prepared.off == original.slate.off,
        "legacy total offset is retained only when it balances"
    );
    let final_tx = finalize_invoice(&params).unwrap();
    validate(final_tx.tx_json);
    validate_binary(&final_tx.tx_bytes);
}
#[test]
fn compact_send_preflight_rejects_mutations_and_canonicalizes_only_verified_legacy_parts() {
    let ext = master();
    let selected = vec![input(&ext)];
    let original = create_send_transaction(&CreateSendTxParams {
        extended_private_key: ext,
        legacy_extended_private_key: None,
        inputs: selected.clone(),
        amount: AMOUNT,
        fee: FEE,
        kernel_features: KernelFeatures::Plain { fee: FEE },
        change_path: [0, 0, 1, 0],
        kernel_offset: random_secret_nonce(),
        kernel_nonce: random_secret_nonce(),
        bp_rewind_nonce: random_secret_nonce(),
        bp_private_nonce: random_secret_nonce(),
        slate_id: None,
    })
    .unwrap();
    let (response, _) = reference_reply(&original.slate, false);
    let params = FinalizeSendParams {
        s2_slate: response,
        sender_context: original.context,
        sender_inputs: selected,
        change_output: original.change_output,
    };
    let canonical = grin_ext::wallet_flows::prepare_finalize_send(&params).unwrap();
    assert!(canonical.sigs[0].part.is_none());
    let mut legacy = params.clone();
    let aggregate_nonce = point_add(&canonical.sigs[0].nonce, &canonical.sigs[1].nonce).unwrap();
    let mut raw = canonical.sigs[1].part.unwrap();
    raw[..32].copy_from_slice(&aggregate_nonce[1..]);
    let mut json = serde_json::to_value(&legacy.s2_slate).unwrap();
    json["sigs"][0]["part"] = serde_json::Value::String(hex::encode(raw));
    legacy.s2_slate = serde_json::from_value(json).unwrap();
    let restored = grin_ext::wallet_flows::prepare_finalize_send(&legacy).unwrap();
    assert!(
        restored == canonical,
        "old raw JSON plus exact aggregate nonce canonicalizes after scalar verification"
    );
    for mutate in 0..16 {
        let mut changed = params.clone();
        match mutate {
            0 => changed.s2_slate.id.push('x'),
            1 => changed.s2_slate.amt = AMOUNT + 1,
            2 => changed.s2_slate.fee = FEE + 1,
            3 => changed.s2_slate.feat = 1,
            4 => changed.s2_slate.sigs.push(changed.s2_slate.sigs[0].clone()),
            5 => changed.s2_slate.sigs[0].part = None,
            6 => {
                let mut part = changed.s2_slate.sigs[0].part.unwrap();
                part[32] ^= 1;
                changed.s2_slate.sigs[0].part = Some(part);
            }
            7 => {
                let mut part = changed.s2_slate.sigs[0].part.unwrap();
                part[..32].copy_from_slice(
                    &public_key_from_secret_key(&random_secret_nonce()).unwrap()[1..],
                );
                changed.s2_slate.sigs[0].part = Some(part);
            }
            8 => changed.s2_slate.off = random_secret_nonce(),
            9 => changed.change_output.as_mut().unwrap().proof[0] ^= 1,
            10 => changed.change_output = None,
            11 => changed.sender_inputs.clear(),
            12 => {
                let output = changed.s2_slate.coms.as_ref().unwrap()[0].clone();
                changed.s2_slate.coms.as_mut().unwrap().push(output);
            }
            13 => changed
                .s2_slate
                .sigs
                .push(grin_ext::slate::ParticipantDataV4 {
                    xs: canonical.sigs[0].xs,
                    nonce: public_key_from_secret_key(&random_secret_nonce()).unwrap(),
                    part: None,
                }),
            14 => changed
                .s2_slate
                .sigs
                .push(grin_ext::slate::ParticipantDataV4 {
                    xs: public_key_from_secret_key(&random_secret_nonce()).unwrap(),
                    nonce: canonical.sigs[0].nonce,
                    part: None,
                }),
            15 => {
                changed.s2_slate.coms.as_mut().unwrap()[0]
                    .p
                    .as_mut()
                    .unwrap()[0] ^= 1
            }
            _ => unreachable!(),
        }
        assert!(
            grin_ext::wallet_flows::prepare_finalize_send(&changed).is_err(),
            "changed public transcript must refuse before own signing"
        );
    }
    let mut complete = params.clone();
    complete.s2_slate = canonical.clone();
    assert!(grin_ext::wallet_flows::prepare_finalize_send(&complete).unwrap() == canonical);
    let final_tx = finalize_send_slate(&params).unwrap();
    validate(final_tx.tx_json);
    validate_binary(&final_tx.tx_bytes);
}

#[test]
fn legacy_ownership_verification_preserves_keys_and_refuses_foreign_or_changed_context() {
    let ext = master();
    let selected = input(&ext);
    assert!(grin_ext::wallet_flows::verify_output(&ext, None, &selected));
    assert!(!grin_ext::wallet_flows::verify_output(
        &master(),
        None,
        &selected
    ));
    let mut changed_input = selected.clone();
    changed_input.amount += 1;
    assert!(!grin_ext::wallet_flows::verify_output(
        &ext,
        None,
        &changed_input
    ));
    let original = create_invoice(&CreateInvoiceParams {
        extended_private_key: ext,
        amount: AMOUNT,
        fee: FEE,
        kernel_features: KernelFeatures::Plain { fee: FEE },
        output_path: [0, 0, 4, 0],
        kernel_offset: random_secret_nonce(),
        receiver_kernel_nonce: random_secret_nonce(),
        bp_rewind_nonce: random_secret_nonce(),
        bp_private_nonce: random_secret_nonce(),
        slate_id: None,
    })
    .unwrap();
    let own = grin_ext::wallet_flows::ChangeOutputInfo {
        path: original.output.path,
        amount: original.output.amount,
        commitment: original.output.commitment,
        proof: original.output.proof.clone(),
    };
    let context = serde_json::to_string(&original.context).unwrap();
    assert!(grin_ext::wallet_flows::verify_legacy_session(
        &ext,
        None,
        &original.slate,
        &context,
        &[],
        Some(&own)
    )
    .unwrap());
    assert!(!grin_ext::wallet_flows::verify_legacy_session(
        &master(),
        None,
        &original.slate,
        &context,
        &[],
        Some(&own)
    )
    .unwrap());
    let mut wrong = original.context.clone();
    wrong.kernel_nonce = random_secret_nonce();
    assert!(!grin_ext::wallet_flows::verify_legacy_session(
        &ext,
        None,
        &original.slate,
        &serde_json::to_string(&wrong).unwrap(),
        &[],
        Some(&own)
    )
    .unwrap());
    assert!(!grin_ext::wallet_flows::verify_legacy_session(
        &ext,
        None,
        &original.slate,
        &context,
        &[],
        None
    )
    .unwrap());
}

fn primary_address(keychain: &ExtKeychain) -> grin_wallet_libwallet::SlatepackAddress {
    let parent = ExtKeychain::derive_key_id(2, 0, 0, 0, 0);
    let key = grin_wallet_libwallet::address::address_from_derivation_path(keychain, &parent, 0)
        .unwrap();
    grin_wallet_libwallet::SlatepackAddress::try_from(&key).unwrap()
}

#[test]
fn reference_send_verifies_smirk_receiver_proof_and_finalizes() {
    let (mut initial, peer) = reference_initial(false);
    let seed = random_secret_nonce();
    let mut mac = Hmac::<Sha512>::new_from_slice(b"IamVoldemort").unwrap();
    mac.update(&seed);
    let receiver = primary_address(&ExtKeychain::from_seed(&seed, false).unwrap());
    let sender = primary_address(&peer.keychain);
    initial.proof = Some(grin_ext::slate::PaymentInfoV4 {
        saddr: sender.pub_key.to_bytes(),
        raddr: receiver.pub_key.to_bytes(),
        rsig: None,
    });
    let mut params = SignIncomingSendParams {
        extended_private_key: mac.finalize().into_bytes().into(),
        s1_slate: ours(reference(&initial)),
        output_path: [0, 0, 0, 0],
        receiver_kernel_nonce: random_secret_nonce(),
        bp_rewind_nonce: random_secret_nonce(),
        bp_private_nonce: random_secret_nonce(),
    };
    let response = sign_incoming_send_slate(&params).unwrap();
    let reply = ours(reference(&response.slate));
    let signed = reference(&reply);
    let proof = signed.payment_proof.as_ref().unwrap();
    assert_eq!(proof.receiver_address, receiver.pub_key);
    assert_eq!(proof.sender_address, Some(sender.pub_key));
    let excess = signed.calc_excess(peer.keychain.secp()).unwrap();
    assert_eq!(response.kernel_excess, excess.0);
    // grin-wallet internal::tx::verify_slate_payment_proof, using the
    // peer's calculated excess, original amount and sender address.
    let mut message = AMOUNT.to_be_bytes().to_vec();
    message.extend_from_slice(&excess.0);
    message.extend_from_slice(sender.pub_key.as_bytes());
    let signature = proof.promise_signature.unwrap();
    receiver.pub_key.verify_strict(&message, &signature).unwrap();
    message[..8].copy_from_slice(&(AMOUNT + 1).to_be_bytes());
    assert!(receiver.pub_key.verify_strict(&message, &signature).is_err());
    reference_finalize(peer, &reply);

    params.receiver_kernel_nonce = random_secret_nonce();
    params.s1_slate.proof.as_mut().unwrap().raddr = sender.pub_key.to_bytes();
    assert!(sign_incoming_send_slate(&params).unwrap_err().contains("receiver"));
    params.receiver_kernel_nonce = random_secret_nonce();
    params.s1_slate.proof = reply.proof;
    assert!(sign_incoming_send_slate(&params).unwrap_err().contains("proof request"));
}

#[test]
fn encrypted_sender_round_trips_with_reference_in_both_directions() {
    use grin_core_reference::ser::{self, DeserializationMode, ProtocolVersion};
    use grin_wallet_libwallet::{SlatepackAddress, SlatepackBin as PeerBin};
    grin_core_reference::global::set_local_chain_type(
        grin_core_reference::global::ChainTypes::Mainnet,
    );
    let sender = primary_address(&ExtKeychain::from_seed(&random_secret_nonce(), false).unwrap());
    let address = String::try_from(&sender).unwrap();
    let keychain = ExtKeychain::from_seed(&random_secret_nonce(), false).unwrap();
    let parent = ExtKeychain::derive_key_id(2, 0, 0, 0, 0);
    let key = grin_wallet_libwallet::address::address_from_derivation_path(&keychain, &parent, 0)
        .unwrap();
    let recipient = SlatepackAddress::try_from(&key).unwrap();
    let payload = b"synthetic slate";
    let bin = pack_encrypted(payload, Some(address.clone()), &recipient.pub_key.to_bytes()).unwrap();
    let bytes = bin.to_bytes();
    let PeerBin(mut peer) = ser::deserialize(
        &mut bytes.as_slice(),
        ProtocolVersion(4),
        DeserializationMode::default(),
    )
    .unwrap();
    assert!(peer.sender.is_none());
    let secret = grin_wallet_libwallet::dalek_ser::dalek_seckey_serde::deserialize(
        serde_json::Value::String(hex::encode(key.0)),
    )
    .unwrap();
    peer.try_decrypt_payload(Some(&secret)).unwrap();
    assert_eq!(peer.sender, Some(sender));
    assert_eq!(peer.payload, payload);

    // Also exercise the optional recipient list and forward-compatible padding.
    peer.add_recipient(recipient.clone());
    peer.future_test_mode = true;
    peer.try_encrypt_payload(vec![recipient]).unwrap();
    let encoded = ser::ser_vec(&PeerBin(peer), ProtocolVersion(4)).unwrap();
    let bin = SlatepackBin::from_bytes(&encoded).unwrap();
    assert!(bin.sender.is_none());
    let (opened, reply_to) =
        grin_ext::slatepack_encryption::unpack_encrypted_with_sender(&bin, &key.0).unwrap();
    assert_eq!(opened, payload);
    assert_eq!(reply_to, Some(address));
}
