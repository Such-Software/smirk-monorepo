use eigenswap_core::{
    keys::{MoneroPublicShare, SwapId},
    wire::{
        frame::FrameReader,
        setup::{
            decode_message0, decode_message1, decode_spot_price_request, encode_message0,
            encode_spot_price_request, Envelope, Message0, SpotPriceError,
        },
    },
};
use eigenswap_maker_regtest::{
    funding::verify_lock_payload,
    intake::{IntakeError, PricedRequest},
    inventory::{Inventory, InventoryError, PricePolicy, ReservationStage},
};
use eigenswap_regtest::hex;
use libp2p::identity::Keypair;
use serde_json::Value;

const WALLET: &str = "0123456789012345678901234567890123456789012345678901234567890123";
const STOCK_TAKER: &str =
    include_str!("../../eigenswap-core/tests/vectors/happy_path/network/messages.json");
const POLICY: PricePolicy = PricePolicy {
    network: eigenswap_core::params::SwapNetwork::Regtest,
    sat_per_xmr: 1_000_000,
    minimum_sat: 20_000,
    maximum_sat: 10_000_000,
};

fn setup_frames() -> Vec<Vec<u8>> {
    let frames: Vec<Value> = serde_json::from_str(STOCK_TAKER).unwrap();
    frames
        .into_iter()
        .filter(|frame| frame["label"] == "swap_setup frame")
        .map(|frame| {
            let framed = hex::decode(frame["hex"].as_str().unwrap()).unwrap();
            let mut reader = FrameReader::new();
            reader.push(&framed).unwrap();
            reader.next_frame().unwrap().unwrap()
        })
        .collect()
}

#[test]
fn stock_taker_setup_is_parsed_and_bound_to_a_regtest_reservation() {
    let frames = setup_frames();
    let (spot, message0) = (&frames[0], &frames[2]);
    let priced = PricedRequest::decode(POLICY, spot).expect("stock regtest request");
    let xmr = priced.xmr_piconero();
    let Envelope::Ok(mut request) = decode_spot_price_request(spot).unwrap() else {
        panic!("stock capture must hold a spot request")
    };
    let btc = request.btc;
    request.blockchain_network.bitcoin = "Mainnet".into();
    assert!(matches!(
        PricedRequest::decode(POLICY, &encode_spot_price_request(&request)),
        Err(IntakeError::Spot(
            SpotPriceError::BlockchainNetworkMismatch { .. }
        ))
    ));

    let Envelope::Ok(decoded) = decode_message0(message0).unwrap() else {
        panic!("stock capture must hold Message0")
    };
    let wallet = tempfile::tempdir().unwrap();
    let mut inventory = Inventory::open(wallet.path(), WALLET).unwrap();
    let peer = Keypair::generate_ed25519().public().to_peer_id();
    let mainnet = PricePolicy {
        network: eigenswap_core::params::SwapNetwork::Mainnet,
        ..POLICY
    };
    assert!(PricedRequest::decode(mainnet, spot).is_err());
    let mainnet_request =
        PricedRequest::decode(mainnet, &encode_spot_price_request(&request)).unwrap();
    assert!(matches!(
        mainnet_request.reserve(&mut inventory, &peer, message0, u64::MAX),
        Err(IntakeError::RefundAddress)
    ));
    let foreign = encode_message0(&Message0 {
        swap_id: decoded.swap_id,
        b: decoded.b,
        s_b_monero: MoneroPublicShare::from_bytes(decoded.s_b_monero).unwrap(),
        s_b_bitcoin: decoded.s_b_bitcoin,
        dleq_proof_s_b: decoded.dleq_proof_s_b,
        v_b: decoded.v_b,
        refund_address: "1BoatSLRHtKNngkdXEeobR76b53LETtpyT".into(),
    });
    assert!(matches!(
        priced.reserve(&mut inventory, &peer, &foreign, u64::MAX),
        Err(IntakeError::RefundAddress)
    ));
    assert!(inventory.reservation(&decoded.swap_id).unwrap().is_none());

    let prepared = PricedRequest::decode(POLICY, spot)
        .unwrap()
        .reserve(&mut inventory, &peer, message0, xmr + 3_000_000_000)
        .unwrap();
    let stored = prepared.reservation();
    assert_eq!((stored.btc_sat, stored.xmr_piconero), (btc, xmr));
    assert_eq!(stored.stage, ReservationStage::Setup);
    assert_eq!(
        inventory.reservation(&decoded.swap_id).unwrap(),
        Some(stored.clone())
    );
    let Envelope::Ok(maker) = decode_message1(&frames[3]).unwrap() else {
        panic!("stock capture must hold maker Message1")
    };
    assert!(verify_lock_payload(&frames[4], &prepared, &maker.a, 1).is_ok());
    assert!(verify_lock_payload(&frames[4], &prepared, &maker.a, u64::MAX).is_err());
    assert!(verify_lock_payload(&frames[4], &prepared, &decoded.b, 1).is_err());
}

#[test]
fn reservations_bind_terms_survive_reopen_and_cannot_overbook() {
    let temp = tempfile::tempdir().unwrap();
    let first = SwapId::from_bytes([1; 16]);
    let second = SwapId::from_bytes([2; 16]);
    let peer = Keypair::generate_ed25519().public().to_peer_id();
    let other = Keypair::generate_ed25519().public().to_peer_id();
    let balance = 20_000_000_000;
    let reserve = 8_000_000_000;
    let mut book = Inventory::open(temp.path(), WALLET).unwrap();
    let original = book
        .reserve(&first, &peer, [1; 32], 1000, reserve, balance)
        .unwrap();
    assert_eq!(
        book.reserve(&first, &peer, [1; 32], 1000, reserve, balance)
            .unwrap(),
        original
    );
    assert!(matches!(
        book.reserve(&first, &peer, [2; 32], 1000, reserve, balance),
        Err(InventoryError::ConflictingSwap)
    ));
    assert!(matches!(
        book.reserve(&first, &other, [1; 32], 1000, reserve, balance),
        Err(InventoryError::ConflictingSwap)
    ));
    assert!(matches!(
        book.reserve(&second, &other, [1; 32], 1000, reserve, balance),
        Err(InventoryError::Unavailable)
    ));
    assert!(Inventory::open(temp.path(), WALLET).is_err());
    drop(book);
    let mut book = Inventory::open(temp.path(), WALLET).unwrap();
    assert_eq!(
        book.reservation(&first).unwrap().unwrap().stage,
        ReservationStage::Setup
    );
    assert!(matches!(
        book.abort_setup(&first, &other),
        Err(InventoryError::InvalidTransition)
    ));
    assert!(matches!(
        book.reserve(&second, &other, [1; 32], 1000, reserve, balance),
        Err(InventoryError::Unavailable)
    ));
}

#[test]
fn aborted_ids_are_retained_and_corrupt_inventory_is_refused() {
    let temp = tempfile::tempdir().unwrap();
    let first = SwapId::from_bytes([1; 16]);
    let second = SwapId::from_bytes([2; 16]);
    let peer = Keypair::generate_ed25519().public().to_peer_id();
    let budget = 11_000_000_000;
    let amount = 8_000_000_000;
    let mut book = Inventory::open(temp.path(), WALLET).unwrap();
    book.reserve(&first, &peer, [1; 32], 1000, amount, budget)
        .unwrap();
    book.abort_setup(&first, &peer).unwrap();
    book.reserve(&second, &peer, [2; 32], 1000, amount, budget)
        .unwrap();
    assert!(matches!(
        book.reserve(&first, &peer, [1; 32], 1000, amount, budget),
        Err(InventoryError::ConflictingSwap)
    ));
    drop(book);
    std::fs::write(temp.path().join("reservations.json"), b"corrupt").unwrap();
    assert!(Inventory::open(temp.path(), WALLET).is_err());
    assert_eq!(
        std::fs::read(temp.path().join("reservations.json")).unwrap(),
        b"corrupt"
    );
}
