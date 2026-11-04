use super::*;
#[cfg(feature = "engine-control")]
use futures::task::noop_waker_ref;
use futures::{executor::block_on, future::pending};
use rand_core::RngCore;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
#[cfg(feature = "engine-control")]
use std::{
    future::Future,
    pin::Pin,
    task::{Context, Poll},
};

#[derive(Clone, Default)]
struct Store(Arc<Mutex<StoreState>>);
#[derive(Default)]
struct StoreState {
    bytes: Option<Vec<u8>>,
    writes: usize,
    fail_at: Option<usize>,
    cancel_at: Option<usize>,
}
impl CheckpointStore for Store {
    async fn load(&mut self) -> swap_core::basicswap::Result<Option<Vec<u8>>> {
        Ok(self.0.lock().unwrap().bytes.clone())
    }
    async fn replace(
        &mut self,
        expected: Option<[u8; 32]>,
        bytes: &[u8],
    ) -> swap_core::basicswap::Result<()> {
        let (fail, cancel) = {
            let mut state = self.0.lock().unwrap();
            assert_eq!(
                state
                    .bytes
                    .as_ref()
                    .map(|v| <[u8; 32]>::from(Sha256::digest(v))),
                expected
            );
            state.writes += 1;
            // Model an uncertain write which actually committed.
            state.bytes = Some(bytes.to_vec());
            (
                state.fail_at == Some(state.writes),
                state.cancel_at == Some(state.writes),
            )
        };
        if cancel {
            pending::<()>().await;
        }
        if fail {
            return Err(effect_journal::expected_context([0; 32], [0; 32], &[])
                .err()
                .unwrap());
        }
        Ok(())
    }
}

fn key() -> Zeroizing<[u8; 32]> {
    let mut key = Zeroizing::new([0; 32]);
    OsRng.fill_bytes(key.as_mut());
    key
}
fn id(byte: u8) -> MessageId {
    MessageId::from_hex(&hex::encode([byte; 28])).unwrap()
}
fn mandate(side: LocalSide) -> Mandate {
    Mandate {
        case_id: [1; 32],
        backend_base_url: "https://backend.example.invalid/api/v1".into(),
        backend_identity_digest: [2; 32],
        direction: Direction::LtcForWow,
        side,
        ltc_atoms: 10_000_000,
        wow_atoms: 200_000_000_000,
        peer_messaging_address: "PublicPeerMessagingAddressMarker1".into(),
        valid_until: 8000,
        offer_ttl_secs: 3600,
        lock_secs: 7200,
        max_ltc_fee_rate: 1000,
        max_wow_fee_rate: 2000,
        selected_fee_rates: Some(SelectedFeeRates {
            ltc: 500,
            wow: 1000,
        }),
    }
}
fn admission(m: &Mandate) -> EngineAdmission {
    EngineAdmission {
        instance_id: [3; 32],
        evidence_digest: [4; 32],
        case_id: m.case_id,
        endpoint: "127.0.0.1:12345".parse().unwrap(),
        source_commit: REFERENCE_COMMIT.into(),
        version: REFERENCE_VERSION.into(),
        network: "mainnet".into(),
        protocol_version: 7,
        local_messaging_address: "PublicLocalMessagingAddressMarker1".into(),
        dedicated_wallets: true,
        exclusive_case: true,
        valid_until: 8000,
    }
}
fn offer(m: &Mandate, a: &EngineAdmission) -> Value {
    let own = m.side == LocalSide::Maker;
    let (from, to) = m.coins();
    let (amount_from, amount_to) = match m.direction {
        Direction::LtcForWow => ("0.10000000", "2.00000000000"),
        Direction::WowForLtc => ("2.00000000000", "0.10000000"),
    };
    json!({ "offer_id": id(5).to_hex(), "swap_type": 5, "coin_from": from, "coin_to": to,
        "amount_from": amount_from, "amount_to": amount_to, "min_bid_amount": amount_from,
        "addr_from": if own { &a.local_messaging_address } else { &m.peer_messaging_address },
        "addr_to": if own { &m.peer_messaging_address } else { &a.local_messaging_address },
        "created_at": 1000, "expire_at": 4600, "is_expired": false, "is_revoked": false,
        "is_own_offer": own, "rate_negotiable": false, "amount_negotiable": true,
        "message_nets": "nostr", "auto_accept_type": 0, "lock_time_1": m.sequence(), "lock_time_2": m.sequence(),
        "feerate_from": if own && m.selected_fee_rates.is_some() { m.publication_rates().unwrap().0 } else { m.max_fee_from() }, "feerate_to": m.max_fee_to(), "local_automation_strat_id": 0,
        "tracking_mode": 1, "tracking_max_fills": 1, "tracking_total_budget": amount_from })
}
fn bid(m: &Mandate, a: &EngineAdmission, state: u32) -> Value {
    let sent = m.side == LocalSide::Taker;
    let (from, to) = m.coins();
    let (amount_from, amount_to) = match m.direction {
        Direction::LtcForWow => ("0.10000000", "2.00000000000"),
        Direction::WowForLtc => ("2.00000000000", "0.10000000"),
    };
    json!({ "offer_id": id(5).to_hex(), "coin_from": from, "coin_to": to, "amt_from": amount_from, "amt_to": amount_to,
        "addr_from": if sent { &a.local_messaging_address } else { &m.peer_messaging_address },
        "bid_state_ind": state, "created_at": 1000, "expired_at": 4600, "was_sent": if sent { json!(true) } else { Value::Null },
        "was_received": if sent { Value::Null } else { json!(true) }, "reverse_bid": m.direction == Direction::WowForLtc, "message_nets": "nostr" })
}
#[derive(Clone)]
struct Mock(Arc<Mutex<MockState>>);
struct MockState {
    offer: Value,
    bid: Value,
    posts: Vec<(String, Value)>,
    lose_post: bool,
    accept_response_state: u32,
    accept_response: Option<Value>,
    empty_offer_listing: bool,
    offer_reads: usize,
    exchanges: usize,
    network: Value,
    version: Value,
    send_deadlines: Vec<std::time::Instant>,
}
impl Mock {
    fn new(m: &Mandate, a: &EngineAdmission) -> Self {
        Self(Arc::new(Mutex::new(MockState {
            offer: offer(m, a),
            bid: bid(m, a, 3),
            posts: Vec::new(),
            lose_post: false,
            accept_response_state: 5,
            accept_response: None,
            empty_offer_listing: false,
            offer_reads: 0,
            exchanges: 0,
            network: json!({"network":"mainnet"}),
            version: json!({"current_version":REFERENCE_VERSION}),
            send_deadlines: Vec::new(),
        })))
    }
    fn posts(&self) -> usize {
        self.0.lock().unwrap().posts.len()
    }
}
impl EngineTransport for Mock {
    fn endpoint(&self) -> std::net::SocketAddr {
        "127.0.0.1:12345".parse().unwrap()
    }
    fn exchange(&mut self, request: &Request) -> Result<Zeroizing<Vec<u8>>> {
        let mut state = self.0.lock().unwrap();
        state.exchanges += 1;
        let value = if let Some(body) = request.body() {
            state.send_deadlines.push(
                request
                    .send_deadline()
                    .expect("POST requires retained monotonic expiry"),
            );
            state
                .posts
                .push((request.path().into(), serde_json::from_slice(body).unwrap()));
            if state.lose_post {
                return Err(refuse("synthetic response loss after remote commit"));
            }
            match request.path() {
                "/json/offers/new" => json!({"offer_id":id(5).to_hex()}),
                "/json/bids/new" => json!({"bid_id":id(6).to_hex()}),
                path if path == format!("/json/bids/{}", id(6).to_hex()) => {
                    if let Some(response) = state.accept_response.clone() {
                        state.bid = response;
                    } else {
                        let response_state = state.accept_response_state;
                        state.bid["bid_state_ind"] = json!(response_state);
                    }
                    state.bid.clone()
                }
                _ => return Err(refuse("unexpected test POST path")),
            }
        } else {
            match request.path() {
                "/json" => state.network.clone(),
                "/json/updatestatus" => state.version.clone(),
                path if path == format!("/json/offers/{}?with_extra_info=true", id(5).to_hex()) => {
                    state.offer_reads += 1;
                    if state.empty_offer_listing {
                        json!([])
                    } else {
                        json!([state.offer])
                    }
                }
                path if path == format!("/json/bids/{}", id(6).to_hex()) => state.bid.clone(),
                _ => return Err(refuse("unexpected test GET path")),
            }
        };
        Ok(Zeroizing::new(serde_json::to_vec(&value).unwrap()))
    }
}

type Harness = (
    Controller<Store, Mock>,
    Store,
    Mock,
    Zeroizing<[u8; 32]>,
    Mandate,
    EngineAdmission,
);
fn controller(side: LocalSide) -> Harness {
    let m = mandate(side);
    let a = admission(&m);
    let mock = Mock::new(&m, &a);
    let store = Store::default();
    let key = key();
    let c = block_on(Controller::create(
        store.clone(),
        key.clone(),
        [7; 32],
        m.clone(),
        a.clone(),
        mock.clone(),
        1000,
    ))
    .unwrap();
    (c, store, mock, key, m, a)
}

#[cfg(feature = "engine-control")]
#[test]
fn exact_maker_flow_retains_commands_and_reports_only_public_state() {
    let (mut c, store, mock, key, m, a) = controller(LocalSide::Maker);
    let offer = block_on(c.create_offer(1000)).unwrap();
    assert_eq!(offer.offer_id, id(5));
    let accepted = block_on(c.accept_bid(id(6), 1001)).unwrap();
    assert_eq!(accepted.bid_id, Some(id(6)));
    assert_eq!(block_on(c.accept_bid(id(6), 1002)).unwrap(), accepted);
    assert!(block_on(c.accept_bid(id(8), 1002)).is_err());
    assert_eq!(mock.posts(), 2);
    {
        let state = mock.0.lock().unwrap();
        let posted = &state.posts[0].1;
        assert_eq!(posted["automation_strat_id"], -1);
        assert_eq!(posted["offer_mode"], "one_time");
        assert_eq!(posted["amt_bid_min"], posted["amt_from"]);
    }
    // This is a public invalid marker, never a private view key.
    mock.0.lock().unwrap().bid["xmr_b_shared_viewkey"] = json!("PUBLIC INVALID NON KEY MARKER");
    mock.0.lock().unwrap().bid["bid_state_ind"] = json!(8);
    let progress = c.progress(id(6), 9000).unwrap(); // expiry does not disable observation
    assert_eq!(progress.state, 8);
    assert!(!serde_json::to_string(&progress)
        .unwrap()
        .contains("viewkey"));
    assert!(!serde_json::to_string(&progress)
        .unwrap()
        .contains("PUBLIC INVALID"));
    assert!(!c.status().unwrap().quarantined);
    drop(c);
    let mut reopened = block_on(Controller::open_recovery(
        store,
        key,
        [7; 32],
        m,
        a,
        mock.clone(),
    ))
    .unwrap();
    assert!(reopened.status().unwrap().recovery_only);
    assert!(block_on(reopened.accept_bid(id(6), 9000)).is_err());
    assert_eq!(reopened.progress(id(6), 9000).unwrap().state, 8);
    assert_eq!(mock.posts(), 2);
}

#[cfg(feature = "engine-control")]
#[test]
fn actual_stock_accepted_serializer_acknowledges_one_accept() {
    let fixture: Value =
        serde_json::from_slice(include_bytes!("../tests/fixtures/stock-bid-roles.json")).unwrap();
    let (mut c, store, mock, key, m, a) = controller(LocalSide::Maker);
    {
        let mut state = mock.0.lock().unwrap();
        state.bid = fixture["roles"]["Maker"]["wire"].clone();
        state.accept_response = Some(fixture["roles"]["Maker"]["accepted_wire"].clone());
    }
    block_on(c.create_offer(1000)).unwrap();
    let receipt = block_on(c.accept_bid(id(6), 1001)).unwrap();
    assert_eq!(receipt.bid_id, Some(id(6)));
    let status = c.status().unwrap();
    assert!(!status.quarantined);
    assert!(!status.pending.contains(&Operation::AcceptBid));
    assert!(status.receipts.contains(&receipt));
    assert_eq!(c.progress(id(6), 1002).unwrap().state, 5);
    assert_eq!(block_on(c.accept_bid(id(6), 1002)).unwrap(), receipt);
    assert_eq!(mock.posts(), 2);
    drop(c);
    let mut reopened = block_on(Controller::open_recovery(
        store,
        key,
        [7; 32],
        m,
        a,
        mock.clone(),
    ))
    .unwrap();
    assert!(reopened.status().unwrap().recovery_only);
    assert_eq!(reopened.progress(id(6), 9000).unwrap().state, 5);
    assert!(block_on(reopened.accept_bid(id(6), 9000)).is_err());
    assert_eq!(mock.posts(), 2);
}

#[cfg(feature = "engine-control")]
#[test]
fn unexpected_accept_reports_preserve_intent_and_only_allow_observation_after_restart() {
    let fixture: Value =
        serde_json::from_slice(include_bytes!("../tests/fixtures/stock-bid-roles.json")).unwrap();
    // Real pinned stock persistence/serializer shape, including the null
    // inactive role, with only the reported state varied by the fake engine.
    let received = fixture["roles"]["Maker"]["wire"].clone();
    for reported_state in [3, 23, 6, 8, 17, 18, 22, 25, 31] {
        let (mut c, store, mock, key, m, a) = controller(LocalSide::Maker);
        block_on(c.create_offer(1000)).unwrap();
        {
            let mut state = mock.0.lock().unwrap();
            state.bid = received.clone();
            state.accept_response_state = reported_state;
        }
        assert!(block_on(c.accept_bid(id(6), 1001)).is_err());
        let retained = store.0.lock().unwrap().bytes.clone();
        let status = c.status().unwrap();
        assert!(status.quarantined);
        assert!(status.pending.contains(&Operation::AcceptBid));
        assert!(status
            .receipts
            .iter()
            .all(|receipt| receipt.operation != Operation::AcceptBid));
        assert_eq!(mock.posts(), 2, "one publish and one accept submission");
        assert_eq!(c.progress(id(6), 1002).unwrap().state, reported_state);
        assert!(c.progress(id(8), 1002).is_err());
        assert!(block_on(c.accept_bid(id(6), 1002)).is_err());
        assert_eq!(store.0.lock().unwrap().bytes, retained);
        assert_eq!(mock.posts(), 2);
        drop(c);

        let mut reopened = block_on(Controller::open_recovery(
            store.clone(),
            key,
            [7; 32],
            m,
            a,
            mock.clone(),
        ))
        .unwrap();
        let status = reopened.status().unwrap();
        assert!(status.recovery_only && status.quarantined);
        assert!(status.pending.contains(&Operation::AcceptBid));
        assert_eq!(
            reopened.progress(id(6), 9000).unwrap().state,
            reported_state
        );
        assert!(reopened.progress(id(8), 9000).is_err());
        assert!(block_on(reopened.accept_bid(id(6), 9000)).is_err());
        // A later peer report of acceptance does not manufacture the missing
        // receipt, change the retained intent or reopen command authority.
        mock.0.lock().unwrap().bid["bid_state_ind"] = json!(5);
        assert_eq!(reopened.progress(id(6), 9001).unwrap().state, 5);
        assert!(block_on(reopened.accept_bid(id(6), 9001)).is_err());
        assert!(reopened.status().unwrap().quarantined);
        assert_eq!(store.0.lock().unwrap().bytes, retained);
        assert_eq!(mock.posts(), 2);
    }
}

#[cfg(feature = "engine-control")]
#[test]
fn acknowledged_progress_survives_empty_expired_offer_listing_without_writes() {
    for side in [LocalSide::Maker, LocalSide::Taker] {
        let (mut c, store, mock, key, m, a) = controller(side);
        if side == LocalSide::Maker {
            block_on(c.create_offer(1000)).unwrap();
            block_on(c.accept_bid(id(6), 1001)).unwrap();
        } else {
            block_on(c.create_bid(id(5), 1000)).unwrap();
        }
        let (offer_reads, posts) = {
            let mut state = mock.0.lock().unwrap();
            // The actual listOffers(sent=False) excludes this expired row,
            // regardless of its exact ID. The known bid remains observable.
            state.offer["is_expired"] = json!(true);
            state.empty_offer_listing = true;
            state.bid["bid_state_ind"] = json!(8);
            (state.offer_reads, state.posts.len())
        };
        let retained = store.0.lock().unwrap().bytes.clone();
        assert_eq!(c.progress(id(6), 9000).unwrap().state, 8);
        assert!(c.progress(id(8), 9000).is_err());
        assert_eq!(mock.0.lock().unwrap().offer_reads, offer_reads);
        assert_eq!(mock.posts(), posts);
        assert_eq!(store.0.lock().unwrap().bytes, retained);
        drop(c);
        let mut reopened = block_on(Controller::open_recovery(
            store.clone(),
            key,
            [7; 32],
            m,
            a,
            mock.clone(),
        ))
        .unwrap();
        assert!(reopened.status().unwrap().recovery_only);
        assert_eq!(reopened.progress(id(6), 9001).unwrap().state, 8);
        assert!(block_on(reopened.accept_bid(id(6), 9001)).is_err());
        assert!(block_on(reopened.create_bid(id(5), 9001)).is_err());
        assert_eq!(mock.0.lock().unwrap().offer_reads, offer_reads);
        assert_eq!(mock.posts(), posts);
        assert_eq!(store.0.lock().unwrap().bytes, retained);
    }
}

#[cfg(feature = "engine-control")]
#[test]
fn expired_offer_observation_keeps_exact_bid_and_runtime_guards() {
    for side in [LocalSide::Maker, LocalSide::Taker] {
        for (field, value) in [
            ("offer_id", json!(id(8).to_hex())),
            ("addr_from", json!("DifferentPublicMessagingAddress1")),
            ("amt_from", json!("0.10000001")),
            ("amt_to", json!("2.00000000001")),
            ("was_sent", json!(side != LocalSide::Taker)),
            ("was_received", json!(side == LocalSide::Taker)),
            ("reverse_bid", json!(true)),
            ("bid_state_ind", json!(99)),
            ("network", json!("regtest")),
            ("version", json!("unknown")),
        ] {
            let (mut c, store, mock, _, _, _) = controller(side);
            if side == LocalSide::Maker {
                block_on(c.create_offer(1000)).unwrap();
                block_on(c.accept_bid(id(6), 1001)).unwrap();
            } else {
                block_on(c.create_bid(id(5), 1000)).unwrap();
            }
            let (offer_reads, posts) = {
                let mut state = mock.0.lock().unwrap();
                state.empty_offer_listing = true;
                match field {
                    "network" => state.network["network"] = value,
                    "version" => state.version["current_version"] = value,
                    _ => state.bid[field] = value,
                }
                (state.offer_reads, state.posts.len())
            };
            let retained = store.0.lock().unwrap().bytes.clone();
            assert!(c.progress(id(6), 9000).is_err());
            assert_eq!(mock.0.lock().unwrap().offer_reads, offer_reads);
            assert_eq!(mock.posts(), posts);
            assert_eq!(store.0.lock().unwrap().bytes, retained);
        }
    }
}

#[cfg(feature = "engine-control")]
#[test]
fn pending_create_bid_cannot_select_an_unacknowledged_candidate_during_observation() {
    let (mut c, store, mock, key, m, a) = controller(LocalSide::Taker);
    mock.0.lock().unwrap().lose_post = true;
    assert!(block_on(c.create_bid(id(5), 1000)).is_err());
    assert!(c.status().unwrap().pending.contains(&Operation::CreateBid));
    let retained = store.0.lock().unwrap().bytes.clone();
    // This candidate's public fields match the case, but no retained response
    // associates its identifier with the uncertain create command.
    assert!(c.progress(id(6), 1001).is_err());
    assert!(block_on(c.create_bid(id(5), 1001)).is_err());
    assert_eq!(mock.posts(), 1);
    assert_eq!(store.0.lock().unwrap().bytes, retained);
    drop(c);
    let mut reopened = block_on(Controller::open_recovery(
        store.clone(),
        key,
        [7; 32],
        m,
        a,
        mock.clone(),
    ))
    .unwrap();
    assert!(reopened.status().unwrap().recovery_only);
    assert!(reopened.progress(id(6), 9000).is_err());
    assert!(block_on(reopened.create_bid(id(5), 9000)).is_err());
    assert!(reopened.status().unwrap().quarantined);
    assert_eq!(mock.posts(), 1);
    assert_eq!(store.0.lock().unwrap().bytes, retained);
}

#[cfg(feature = "engine-control")]
#[test]
fn taking_both_directions_uses_exact_offer_and_creates_one_bid() {
    for direction in [Direction::LtcForWow, Direction::WowForLtc] {
        let mut m = mandate(LocalSide::Taker);
        m.direction = direction;
        let a = admission(&m);
        let mock = Mock::new(&m, &a);
        let mut c = block_on(Controller::create(
            Store::default(),
            key(),
            [7; 32],
            m,
            a,
            mock.clone(),
            1000,
        ))
        .unwrap();
        let receipt = block_on(c.create_bid(id(5), 1000)).unwrap();
        assert_eq!(receipt.bid_id, Some(id(6)));
        assert_eq!(block_on(c.create_bid(id(5), 1000)).unwrap(), receipt);
        assert!(block_on(c.create_bid(id(8), 1000)).is_err());
        assert_eq!(mock.posts(), 1);
    }
}

#[cfg(feature = "engine-control")]
#[test]
fn uncertain_post_is_never_retried_in_same_or_reopened_handle() {
    let (mut c, store, mock, key, m, a) = controller(LocalSide::Maker);
    mock.0.lock().unwrap().lose_post = true;
    assert!(block_on(c.create_offer(1000)).is_err());
    assert!(c.status().unwrap().quarantined);
    assert!(block_on(c.create_offer(1001)).is_err());
    assert_eq!(mock.posts(), 1);
    drop(c);
    let mut reopened = block_on(Controller::open_recovery(
        store,
        key,
        [7; 32],
        m,
        a,
        mock.clone(),
    ))
    .unwrap();
    assert!(reopened.status().unwrap().quarantined);
    assert!(block_on(reopened.create_offer(1002)).is_err());
    assert_eq!(mock.posts(), 1);
}

#[cfg(feature = "engine-control")]
#[test]
fn repeated_stale_timestamp_cannot_erase_native_elapsed_time() {
    let (mut c, _, mock, _, _, _) = controller(LocalSide::Maker);
    c.observed_at = std::time::Instant::now()
        .checked_sub(std::time::Duration::from_secs(10))
        .unwrap();
    assert!(block_on(c.create_offer(1000)).is_err());
    assert!(c.current_time().unwrap() >= 1010);
    assert!(block_on(c.create_offer(1000)).is_err());
    assert_eq!(mock.posts(), 0);
}

#[cfg(feature = "engine-control")]
#[test]
fn missing_or_mismatching_offer_terms_refuse_before_post() {
    for (field, value) in [
        ("coin_from", json!("Bitcoin")),
        ("amount_from", json!("0.10000001")),
        ("addr_from", json!("DifferentPublicPeerAddressMarker")),
        ("feerate_from", Value::Null),
        ("feerate_to", json!(0)),
        ("feerate_from", json!(1001)),
        ("lock_time_2", json!(0)),
        ("rate_negotiable", json!(true)),
        ("message_nets", json!("smsg")),
        ("is_expired", json!(true)),
        ("min_bid_amount", json!("0.00000001")),
    ] {
        let (mut c, _, mock, _, _, _) = controller(LocalSide::Taker);
        mock.0.lock().unwrap().offer[field] = value;
        assert!(block_on(c.create_bid(id(5), 1000)).is_err());
        assert_eq!(mock.posts(), 0);
    }
}

#[cfg(feature = "engine-control")]
#[test]
fn accept_rechecks_exact_bid_and_own_automation() {
    for (field, value) in [
        ("addr_from", json!("WrongPublicPeerMessagingAddress1")),
        ("amt_to", json!("1.00000000000")),
        ("offer_id", json!(id(8).to_hex())),
        ("was_received", json!(false)),
        ("bid_state_ind", json!(8)),
        ("expired_at", json!(1001)),
    ] {
        let (mut c, _, mock, _, _, _) = controller(LocalSide::Maker);
        block_on(c.create_offer(1000)).unwrap();
        mock.0.lock().unwrap().bid[field] = value;
        assert!(block_on(c.accept_bid(id(6), 1001)).is_err());
        assert_eq!(mock.posts(), 1);
    }
    let (mut c, _, mock, _, _, _) = controller(LocalSide::Maker);
    block_on(c.create_offer(1000)).unwrap();
    mock.0.lock().unwrap().offer["auto_accept_type"] = json!(1);
    assert!(block_on(c.accept_bid(id(6), 1001)).is_err());
    assert_eq!(mock.posts(), 1);
}

#[cfg(feature = "engine-control")]
#[test]
fn uncertain_checkpoint_or_cancel_never_grants_another_post() {
    for write in [2, 3] {
        let (mut c, store, mock, _, _, _) = controller(LocalSide::Maker);
        store.0.lock().unwrap().fail_at = Some(write);
        assert!(block_on(c.create_offer(1000)).is_err());
        assert!(c.status().is_err());
        assert!(block_on(c.create_offer(1001)).is_err());
        assert_eq!(mock.posts(), usize::from(write == 3));
    }
    let (mut c, store, mock, key, m, a) = controller(LocalSide::Maker);
    store.0.lock().unwrap().cancel_at = Some(2);
    let mut future = Box::pin(c.create_offer(1000));
    assert!(matches!(
        Pin::as_mut(&mut future).poll(&mut Context::from_waker(noop_waker_ref())),
        Poll::Pending
    ));
    drop(future);
    assert!(c.status().is_err());
    assert_eq!(mock.posts(), 0);
    drop(c);
    let recovered = block_on(Controller::open_recovery(store, key, [7; 32], m, a, mock)).unwrap();
    assert!(recovered.status().unwrap().quarantined);
}

#[test]
fn admission_is_bound_and_missing_facts_refuse() {
    let m = mandate(LocalSide::Maker);
    for field in [
        "source", "network", "custody", "case", "endpoint", "evidence",
    ] {
        let mut a = admission(&m);
        match field {
            "source" => a.source_commit.clear(),
            "network" => a.network = "regtest".into(),
            "custody" => a.dedicated_wallets = false,
            "case" => a.case_id = [9; 32],
            "endpoint" => a.endpoint = "192.0.2.1:12345".parse().unwrap(),
            _ => a.evidence_digest = [0; 32],
        }
        assert!(block_on(Controller::create(
            Store::default(),
            key(),
            [7; 32],
            m.clone(),
            a,
            Mock::new(&m, &admission(&m)),
            1000
        ))
        .is_err());
    }
    let mut m = m;
    m.max_ltc_fee_rate = 0;
    assert!(m.validate().is_err());
}

#[cfg(feature = "engine-control")]
#[test]
fn runtime_network_version_and_unknown_state_never_fall_back() {
    for invalid in [
        json!({"network":"regtest"}),
        json!({}),
        json!({"network":null}),
    ] {
        let (mut c, _, mock, _, _, _) = controller(LocalSide::Maker);
        mock.0.lock().unwrap().network = invalid;
        assert!(block_on(c.create_offer(1000)).is_err());
        assert_eq!(mock.posts(), 0);
    }
    let (mut c, _, mock, _, _, _) = controller(LocalSide::Maker);
    mock.0.lock().unwrap().version = json!({"current_version":"0.20.0"});
    assert!(block_on(c.create_offer(1000)).is_err());
    assert_eq!(mock.posts(), 0);
    mock.0.lock().unwrap().version = json!({"current_version":REFERENCE_VERSION});
    block_on(c.create_offer(1000)).unwrap();
    mock.0.lock().unwrap().bid["bid_state_ind"] = json!(99);
    assert!(c.progress(id(6), 1001).is_err());
    assert_eq!(mock.posts(), 1);
}

#[cfg(not(feature = "engine-control"))]
#[test]
fn mutation_is_disabled_by_default() {
    let (mut c, _, mock, _, _, _) = controller(LocalSide::Maker);
    assert!(block_on(c.create_offer(1000)).is_err());
    assert_eq!(mock.posts(), 0);
}

#[test]
fn public_parsing_never_rounds_or_promotes_unknown_data() {
    assert_eq!(wire::atoms("0.00000001", 8).unwrap(), 1);
    for bad in [
        "-1",
        "NaN",
        "1e2",
        "0.000000001",
        "18446744073709551616",
        "1.2.3",
        "",
    ] {
        assert!(wire::atoms(bad, 8).is_err());
    }
    let error = decode::<wire::OfferCreated>(
        br#"{"offer_id":"a","error":"PUBLIC INVALID NON KEY MARKER"}"#,
    )
    .err()
    .unwrap();
    assert!(!error.to_string().contains("PUBLIC INVALID"));
    assert!(decode::<wire::OfferCreated>(br#"{"offer_id":"a","error":null}"#).is_err());
    assert!(decode::<wire::Network>(br#"{"network":"mainnet","network":"regtest"}"#).is_err());
}

#[test]
fn loopback_transport_refuses_remote_endpoints_redirects_and_bad_framing() {
    use std::{
        io::{Read, Write},
        net::TcpListener,
        time::Duration,
    };
    // Public invalid marker only, not an enrolled credential or wallet secret.
    let credential = || {
        Credentials::from_password(Zeroizing::new(b"PUBLIC INVALID AUTH MARKER".to_vec())).unwrap()
    };
    assert!(LoopbackHttp::new(
        "192.0.2.1:1".parse().unwrap(),
        credential(),
        Duration::from_secs(1)
    )
    .is_err());
    for (response,ok) in [
        ("HTTP/1.0 200 OK\r\nContent-Type: application/json\r\n\r\n{\"network\":\"mainnet\"}",true),
        ("HTTP/1.0 302 Found\r\nLocation: https://example.invalid/\r\nContent-Type: application/json\r\n\r\n{}",false),
        ("HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nContent-Length: 9\r\n\r\n{}",false),
        ("HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n",false),
    ] {
        let listener=TcpListener::bind("127.0.0.1:0").unwrap(); let address=listener.local_addr().unwrap();
        let server=std::thread::spawn(move || {
            let (mut stream,_)=listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let mut input=Zeroizing::new([0u8;4096]); let mut size=0;
            loop { let n=stream.read(&mut input[size..]).unwrap(); assert!(n>0); size+=n;
                if input[..size].windows(4).any(|w|w==b"\r\n\r\n") { break; } }
            assert!(input[..size].starts_with(b"GET /json HTTP/1.0\r\n"));
            stream.write_all(response.as_bytes()).unwrap();
        });
        let mut client=LoopbackHttp::new(address,credential(),Duration::from_secs(2)).unwrap();
        let result=client.exchange(&Request::get("/json".into()));
        assert_eq!(result.is_ok(),ok);
        server.join().unwrap();
    }
}

#[test]
fn connected_guard_and_post_deadline_refuse_before_any_http_bytes() {
    use std::{
        io::Read,
        net::TcpListener,
        time::{Duration, Instant},
    };
    for delayed_expiry in [false, true] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let server = std::thread::spawn(move || {
            let accept_until = Instant::now() + Duration::from_secs(3);
            let mut stream = loop {
                match listener.accept() {
                    Ok((stream, _)) => break stream,
                    Err(e)
                        if e.kind() == std::io::ErrorKind::WouldBlock
                            && Instant::now() < accept_until =>
                    {
                        std::thread::sleep(Duration::from_millis(1))
                    }
                    Err(e) => panic!("isolated accept failed: {:?}", e.kind()),
                }
            };
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut bytes = Zeroizing::new([0; 2048]);
            stream.read(&mut *bytes).unwrap()
        });
        let mut client = LoopbackHttp::new(
            endpoint,
            Credentials::from_password(Zeroizing::new(b"PUBLIC INVALID AUTH MARKER".to_vec()))
                .unwrap(),
            Duration::from_secs(2),
        )
        .unwrap();
        let deadline = Instant::now() + Duration::from_secs(1);
        let request = Request::post("/json/bids/new".into(), b"{}".to_vec(), deadline);
        let result = client.exchange_checked(&request, |stream| {
            assert_eq!(stream.peer_addr().unwrap(), endpoint);
            if delayed_expiry {
                while Instant::now() <= deadline {
                    std::thread::sleep(Duration::from_millis(2));
                }
                Ok(())
            } else {
                Err(refuse("test native connected owner differs"))
            }
        });
        assert!(result.is_err());
        assert_eq!(
            server.join().unwrap(),
            0,
            "refusal must precede every HTTP and credential byte"
        );
    }
}

#[cfg(feature = "engine-control")]
#[test]
fn transport_post_deadline_retains_the_earliest_peer_mandate_or_admission_expiry() {
    use std::time::Duration;
    for (peer_until, mandate_until, admission_until) in
        [(1600, 1700, 1800), (1800, 1600, 1700), (1800, 1700, 1600)]
    {
        let mut m = mandate(LocalSide::Taker);
        m.valid_until = mandate_until;
        let mut a = admission(&m);
        a.valid_until = admission_until;
        let mock = Mock::new(&m, &a);
        mock.0.lock().unwrap().offer["expire_at"] = json!(peer_until);
        let mut c = block_on(Controller::create(
            Store::default(),
            key(),
            [7; 32],
            m,
            a,
            mock.clone(),
            1000,
        ))
        .unwrap();
        let expected = c.observed_at
            + Duration::from_secs(peer_until.min(mandate_until).min(admission_until) - 1000);
        block_on(c.create_bid(id(5), 1000)).unwrap();
        assert_eq!(mock.0.lock().unwrap().send_deadlines.as_slice(), [expected]);
    }
}

#[test]
fn stock_nullable_bid_roles_preserve_exact_participant_checks() {
    for side in [LocalSide::Maker, LocalSide::Taker] {
        for direction in [Direction::LtcForWow, Direction::WowForLtc] {
            let mut m = mandate(side);
            m.direction = direction;
            let a = admission(&m);
            let raw = bid(&m, &a, if side == LocalSide::Maker { 3 } else { 1 });
            let parsed: wire::Bid = decode(&serde_json::to_vec(&raw).unwrap()).unwrap();
            assert!(parsed.check(id(6), id(5), &m, &a, 1001, true).is_ok());
            let active = if side == LocalSide::Taker {
                "was_sent"
            } else {
                "was_received"
            };
            for value in [Value::Null, json!(false), json!(0)] {
                let mut changed = raw.clone();
                changed[active] = value;
                let parsed: wire::Bid = decode(&serde_json::to_vec(&changed).unwrap()).unwrap();
                assert!(parsed.check(id(6), id(5), &m, &a, 1001, true).is_err());
            }
            for field in ["was_sent", "was_received"] {
                let mut changed = raw.clone();
                changed.as_object_mut().unwrap().remove(field);
                assert!(decode::<wire::Bid>(&serde_json::to_vec(&changed).unwrap()).is_err());
                for value in [json!(-1), json!(2), json!("false"), json!([]), json!({})] {
                    let mut changed = raw.clone();
                    changed[field] = value;
                    assert!(decode::<wire::Bid>(&serde_json::to_vec(&changed).unwrap()).is_err());
                }
            }
            let mut changed = raw.clone();
            changed["reverse_bid"] = Value::Null;
            assert!(decode::<wire::Bid>(&serde_json::to_vec(&changed).unwrap()).is_err());
            let mut changed = offer(&m, &a);
            changed["is_expired"] = Value::Null;
            assert!(decode::<wire::Offer>(&serde_json::to_vec(&changed).unwrap()).is_err());
        }
    }
}

#[test]
fn actual_stock_persistence_and_serializer_roles_match_native_checks() {
    let fixture: Value =
        serde_json::from_slice(include_bytes!("../tests/fixtures/stock-bid-roles.json")).unwrap();
    assert_eq!(fixture["reference_commit"], json!(REFERENCE_COMMIT));
    assert_eq!(
        fixture["generator_sha256"],
        json!(hex::encode(Sha256::digest(include_bytes!(
            "../../../scripts/generate-basicswap-bid-role-fixtures.py"
        ))))
    );
    for (role, side) in [("Maker", LocalSide::Maker), ("Taker", LocalSide::Taker)] {
        let m = mandate(side);
        let a = admission(&m);
        let raw = serde_json::to_vec(&fixture["roles"][role]["wire"]).unwrap();
        let parsed: wire::Bid = decode(&raw).unwrap();
        assert!(parsed.check(id(6), id(5), &m, &a, 1001, true).is_ok());
    }
}

#[test]
fn stock_received_offer_nullable_automation_is_not_own_authority() {
    let fixture: Value =
        serde_json::from_slice(include_bytes!("../tests/fixtures/stock-bid-roles.json")).unwrap();
    assert_eq!(fixture["reference_commit"], json!(REFERENCE_COMMIT));
    assert_eq!(
        fixture["generator_sha256"],
        json!(hex::encode(Sha256::digest(include_bytes!(
            "../../../scripts/generate-basicswap-bid-role-fixtures.py"
        ))))
    );
    let raw = fixture["received_offer"]["wire"].clone();
    assert!(raw["auto_accept_type"].is_null());
    let m = mandate(LocalSide::Taker);
    let a = admission(&m);
    let parsed: wire::Offer = decode(&serde_json::to_vec(&raw).unwrap()).unwrap();
    assert!(parsed.check(id(5), &m, &a, false, 1001, true).is_ok());
    for side in [LocalSide::Maker, LocalSide::Taker] {
        let m = mandate(side);
        let a = admission(&m);
        let own = side == LocalSide::Maker;
        let mut valid = offer(&m, &a);
        valid["auto_accept_type"] = Value::Null;
        let parsed: wire::Offer = decode(&serde_json::to_vec(&valid).unwrap()).unwrap();
        assert_eq!(parsed.check(id(5), &m, &a, own, 1001, true).is_ok(), !own);
        valid.as_object_mut().unwrap().remove("auto_accept_type");
        assert!(decode::<wire::Offer>(&serde_json::to_vec(&valid).unwrap()).is_err());
        for value in [
            json!(-1),
            json!(4294967296_u64),
            json!(0.0),
            json!(false),
            json!("0"),
            json!([]),
            json!({}),
        ] {
            valid["auto_accept_type"] = value;
            assert!(decode::<wire::Offer>(&serde_json::to_vec(&valid).unwrap()).is_err());
        }
    }
}

#[cfg(feature = "engine-control")]
#[test]
fn received_stock_offer_can_bid_but_null_own_automation_cannot_accept() {
    let fixture: Value =
        serde_json::from_slice(include_bytes!("../tests/fixtures/stock-bid-roles.json")).unwrap();
    let (mut c, _, mock, _, _, _) = controller(LocalSide::Taker);
    mock.0.lock().unwrap().offer = fixture["received_offer"]["wire"].clone();
    block_on(c.create_bid(id(5), 1001)).unwrap();
    assert_eq!(mock.posts(), 1);
    let (mut c, _, mock, _, _, _) = controller(LocalSide::Maker);
    block_on(c.create_offer(1000)).unwrap();
    mock.0.lock().unwrap().offer["auto_accept_type"] = Value::Null;
    assert!(block_on(c.accept_bid(id(6), 1001)).is_err());
    assert_eq!(
        mock.posts(),
        1,
        "only original offer creation, no accept POST"
    );
}

#[test]
fn selected_publication_rates_are_explicit_bounded_and_directional() {
    for direction in [Direction::LtcForWow, Direction::WowForLtc] {
        let mut m = mandate(LocalSide::Maker);
        m.direction = direction;
        let a = admission(&m);
        let command: Value =
            serde_json::from_slice(&wire::offer_command(&m, &a, 1000).unwrap()).unwrap();
        let (from, to) = if direction == Direction::LtcForWow {
            ("0.00000500", "0.00000001000")
        } else {
            ("0.00000001000", "0.00000500")
        };
        assert_eq!(command["fee_rate_from"], from);
        assert_eq!(command["fee_rate_to"], to);
        m.selected_fee_rates = None;
        assert!(m.validate().is_ok()); // legacy record remains readable
        assert!(wire::offer_command(&m, &a, 1000).is_err());
        for rates in [
            SelectedFeeRates { ltc: 0, wow: 1 },
            SelectedFeeRates { ltc: 1, wow: 0 },
            SelectedFeeRates { ltc: 1001, wow: 1 },
            SelectedFeeRates { ltc: 1, wow: 2001 },
        ] {
            m.selected_fee_rates = Some(rates);
            assert!(m.validate().is_err());
            assert!(wire::offer_command(&m, &a, 1000).is_err());
        }
    }
    for invalid in [
        json!({"ltc":1}),
        json!({"wow":1}),
        json!({"ltc":1,"wow":1,"extra":1}),
        json!({"ltc":"1","wow":1}),
        json!({"ltc":-1,"wow":1}),
    ] {
        let mut value = serde_json::to_value(mandate(LocalSide::Maker)).unwrap();
        value["selected_fee_rates"] = invalid;
        assert!(serde_json::from_value::<Mandate>(value).is_err());
    }
}

#[test]
fn incoming_fees_use_ceilings_own_from_uses_selection_and_to_remains_bounded() {
    for direction in [Direction::LtcForWow, Direction::WowForLtc] {
        for side in [LocalSide::Maker, LocalSide::Taker] {
            let mut m = mandate(side);
            m.direction = direction;
            let a = admission(&m);
            let own = side == LocalSide::Maker;
            let check = |value: Value| {
                serde_json::from_value::<wire::Offer>(value).unwrap().check(
                    id(5),
                    &m,
                    &a,
                    own,
                    1000,
                    true,
                )
            };
            let mut value = offer(&m, &a);
            assert!(check(value.clone()).is_ok());
            // The fixture's to rate is the ceiling, not the lower requested rate.
            value["feerate_from"] = json!(m.max_fee_from());
            assert_eq!(check(value.clone()).is_ok(), !own);
            value = offer(&m, &a);
            value["feerate_to"] = json!(m.max_fee_to() + 1);
            assert!(check(value).is_err());
            if !own {
                let mut value = offer(&m, &a);
                value["feerate_from"] = json!(m.max_fee_from() + 1);
                assert!(check(value).is_err());
            }
        }
    }
}

#[test]
fn missing_selections_refuse_before_any_probe_or_journal_intent() {
    let mut m = mandate(LocalSide::Maker);
    m.selected_fee_rates = None;
    let a = admission(&m);
    let mock = Mock::new(&m, &a);
    let store = Store::default();
    let mut c = block_on(Controller::create(
        store.clone(),
        key(),
        [7; 32],
        m,
        a,
        mock.clone(),
        1000,
    ))
    .unwrap();
    let before = store.0.lock().unwrap().bytes.clone();
    let writes = store.0.lock().unwrap().writes;
    assert!(block_on(c.create_offer(1000)).is_err());
    assert_eq!(mock.0.lock().unwrap().exchanges, 0);
    assert_eq!(store.0.lock().unwrap().writes, writes);
    assert_eq!(store.0.lock().unwrap().bytes, before);
    assert!(c.status().unwrap().receipts.is_empty());
}

// Historical ordered public schema from a6f979ad, independently encoded without
// the new field. Synthetic legacy checkpoints below are produced from this
// schema and the existing journal API, not by stripping a new checkpoint.
#[derive(Serialize)]
struct LegacyMandate<'a> {
    case_id: [u8; 32],
    backend_base_url: &'a str,
    backend_identity_digest: [u8; 32],
    direction: Direction,
    side: LocalSide,
    ltc_atoms: u64,
    wow_atoms: u64,
    peer_messaging_address: &'a str,
    valid_until: u64,
    offer_ttl_secs: u32,
    lock_secs: u32,
    max_ltc_fee_rate: u64,
    max_wow_fee_rate: u64,
}
fn legacy_mandate(m: &Mandate) -> LegacyMandate<'_> {
    LegacyMandate {
        case_id: m.case_id,
        backend_base_url: &m.backend_base_url,
        backend_identity_digest: m.backend_identity_digest,
        direction: m.direction,
        side: m.side,
        ltc_atoms: m.ltc_atoms,
        wow_atoms: m.wow_atoms,
        peer_messaging_address: &m.peer_messaging_address,
        valid_until: m.valid_until,
        offer_ttl_secs: m.offer_ttl_secs,
        lock_secs: m.lock_secs,
        max_ltc_fee_rate: m.max_ltc_fee_rate,
        max_wow_fee_rate: m.max_wow_fee_rate,
    }
}

#[test]
fn legacy_serialization_and_encrypted_acknowledged_or_uncertain_journals_reopen_unchanged() {
    for acknowledged in [false, true] {
        let mut m = mandate(LocalSide::Maker);
        m.selected_fee_rates = None;
        let a = admission(&m);
        let mock = Mock::new(&m, &a);
        let store = Store::default();
        let key = key();
        let legacy_bytes = encode(&legacy_mandate(&m)).unwrap();
        let decoded: Mandate = serde_json::from_slice(&legacy_bytes).unwrap();
        assert_eq!(decoded, m);
        assert_eq!(encode(&decoded).unwrap(), legacy_bytes);
        let legacy_transcript =
            encode(&("smirk-local-basicswap-mandate-v1", legacy_mandate(&m), &a)).unwrap();
        assert_eq!(transcript(&m, &a).unwrap(), legacy_transcript);
        let mut journal = block_on(EffectJournal::create(
            store.clone(),
            key.clone(),
            [7; 32],
            m.case_id,
            &legacy_transcript,
            &mut OsRng,
        ))
        .unwrap();
        // Old publication selected its ceilings. This opaque command must be
        // retained, never regenerated using the new selected-rate requirement.
        let command = RecordedCommand {
            operation: Operation::CreateOffer,
            path: "/json/offers/new".into(),
            body: encode(&json!({
                "coin_from":3,"coin_to":9,"swap_type":"adaptor_sig",
                "amt_from":"0.10000000","amt_to":"2.00000000000","amt_bid_min":"0.10000000",
                "addr_from":a.local_messaging_address,"addr_to":m.peer_messaging_address,
                "automation_strat_id":-1,"offer_mode":"one_time","lockseconds":7200,"valid_for_seconds":3600,
                "fee_rate_from":"0.00001000","fee_rate_to":"0.00000002000"
            })).unwrap(),
            at: 1000,
        };
        let effect_id = block_on(journal.record_intent(
            slot(Operation::CreateOffer),
            EffectKind::PeerMessage,
            &encode(&command).unwrap(),
            &mut OsRng,
        ))
        .unwrap();
        let receipt = CommandReceipt {
            operation: Operation::CreateOffer,
            offer_id: id(5),
            bid_id: None,
            effect_id,
        };
        if acknowledged {
            block_on(journal.acknowledge(
                slot(Operation::CreateOffer),
                effect_id,
                &encode(&receipt).unwrap(),
                &mut OsRng,
            ))
            .unwrap();
        }
        drop(journal);
        let bytes_before = store.0.lock().unwrap().bytes.clone();
        let mut reopened = block_on(Controller::open_recovery(
            store.clone(),
            key.clone(),
            [7; 32],
            m.clone(),
            a.clone(),
            mock.clone(),
        ))
        .unwrap();
        let state = reopened.status().unwrap();
        assert_eq!(state.quarantined, !acknowledged);
        assert_eq!(
            state.receipts,
            if acknowledged { vec![receipt] } else { vec![] }
        );
        assert!(block_on(reopened.create_offer(1001)).is_err());
        assert_eq!(mock.0.lock().unwrap().exchanges, 0);
        assert_eq!(store.0.lock().unwrap().bytes, bytes_before);
        m.selected_fee_rates = Some(SelectedFeeRates {
            ltc: 500,
            wow: 1000,
        });
        assert!(block_on(Controller::open_recovery(store, key, [7; 32], m, a, mock)).is_err());
    }
}

#[cfg(feature = "engine-control")]
#[test]
fn selected_rate_mismatch_after_post_keeps_uncertainty_and_cannot_retry() {
    let (mut c, store, mock, key, m, a) = controller(LocalSide::Maker);
    mock.0.lock().unwrap().offer["feerate_from"] = json!(m.max_fee_from());
    assert!(block_on(c.create_offer(1000)).is_err());
    assert!(c.status().unwrap().quarantined);
    assert!(block_on(c.create_offer(1001)).is_err());
    assert_eq!(mock.posts(), 1);
    let mut changed = m.clone();
    changed.selected_fee_rates.as_mut().unwrap().ltc += 1;
    assert!(block_on(Controller::open_recovery(
        store.clone(),
        key.clone(),
        [7; 32],
        changed,
        a.clone(),
        mock.clone()
    ))
    .is_err());
    assert!(
        block_on(Controller::open_recovery(store, key, [7; 32], m, a, mock))
            .unwrap()
            .status()
            .unwrap()
            .quarantined
    );
}

#[cfg(feature = "engine-control")]
#[test]
fn legacy_taker_requires_no_maker_selection_and_retains_incoming_ceiling_checks() {
    for direction in [Direction::LtcForWow, Direction::WowForLtc] {
        let mut m = mandate(LocalSide::Taker);
        m.direction = direction;
        m.selected_fee_rates = None;
        let a = admission(&m);
        let mock = Mock::new(&m, &a);
        let mut c = block_on(Controller::create(
            Store::default(),
            key(),
            [7; 32],
            m,
            a,
            mock.clone(),
            1000,
        ))
        .unwrap();
        assert_eq!(
            block_on(c.create_bid(id(5), 1000)).unwrap().bid_id,
            Some(id(6))
        );
        assert_eq!(mock.posts(), 1);
    }
}

fn stock_amount_cases() -> Vec<(Mandate, bool)> {
    let fixture: Value =
        serde_json::from_slice(include_bytes!("../tests/fixtures/stock-bid-roles.json")).unwrap();
    assert_eq!(fixture["reference_commit"], json!(REFERENCE_COMMIT));
    assert_eq!(
        fixture["generator_sha256"],
        json!(hex::encode(Sha256::digest(include_bytes!(
            "../../../scripts/generate-basicswap-bid-role-fixtures.py"
        ))))
    );
    fixture["stock_amounts"]["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|case| {
            let mut m = mandate(LocalSide::Maker);
            m.direction = serde_json::from_value(case["direction"].clone()).unwrap();
            m.ltc_atoms = case["ltc_atoms"].as_u64().unwrap();
            m.wow_atoms = case["wow_atoms"].as_u64().unwrap();
            (m, case["accepted"].as_bool().unwrap())
        })
        .collect()
}

#[test]
fn fresh_amount_policy_matches_unchanged_stock_validator_in_both_directions() {
    for (m, accepted) in stock_amount_cases() {
        for side in [LocalSide::Maker, LocalSide::Taker] {
            let mut m = m.clone();
            m.side = side;
            assert_eq!(m.validate_stock_amounts().is_ok(), accepted, "{m:?}");
            let a = admission(&m);
            let mock = Mock::new(&m, &a);
            let store = Store::default();
            let result = block_on(Controller::create(
                store.clone(),
                key(),
                [7; 32],
                m,
                a,
                mock.clone(),
                1000,
            ));
            assert_eq!(result.is_ok(), accepted);
            assert_eq!(mock.0.lock().unwrap().exchanges, 0);
            if !accepted {
                let state = store.0.lock().unwrap();
                assert_eq!(state.writes, 0);
                assert!(state.bytes.is_none());
            }
        }
    }
}

#[cfg(feature = "engine-control")]
#[test]
fn legacy_invalid_amounts_remain_observable_but_cannot_author() {
    for side in [LocalSide::Maker, LocalSide::Taker] {
        let mut m = mandate(side);
        m.ltc_atoms = 100_000;
        let a = admission(&m);
        assert!(validate_public_context(&m, &a, a.endpoint).is_ok());
        assert!(m.validate_stock_amounts().is_err());
        let mock = Mock::new(&m, &a);
        mock.0.lock().unwrap().bid["amt_from"] = json!("0.00100000");
        let store = Store::default();
        let key = key();
        // The unchanged journal API models a checkpoint written before fresh
        // stock policy admission existed. No current authoring API creates it.
        let mut journal = block_on(EffectJournal::create(
            store.clone(),
            key.clone(),
            [7; 32],
            m.case_id,
            &transcript(&m, &a).unwrap(),
            &mut OsRng,
        ))
        .unwrap();
        let operation = if side == LocalSide::Maker {
            Operation::CreateOffer
        } else {
            Operation::CreateBid
        };
        let command = RecordedCommand {
            operation,
            path: if side == LocalSide::Maker {
                "/json/offers/new"
            } else {
                "/json/bids/new"
            }
            .into(),
            body: encode(&json!({"public_legacy_command":true})).unwrap(),
            at: 1000,
        };
        let effect_id = block_on(journal.record_intent(
            slot(operation),
            EffectKind::PeerMessage,
            &encode(&command).unwrap(),
            &mut OsRng,
        ))
        .unwrap();
        let receipt = CommandReceipt {
            operation,
            offer_id: id(5),
            bid_id: if side == LocalSide::Taker {
                Some(id(6))
            } else {
                None
            },
            effect_id,
        };
        block_on(journal.acknowledge(
            slot(operation),
            effect_id,
            &encode(&receipt).unwrap(),
            &mut OsRng,
        ))
        .unwrap();
        let before = store.0.lock().unwrap().bytes.clone();
        let writes = store.0.lock().unwrap().writes;
        // Also model an existing authoring handle: the new guard must run before
        // probe or cached acknowledgement, not merely at fresh construction.
        let mut old = Controller {
            journal,
            mandate: m.clone(),
            admission: a.clone(),
            transport: mock.clone(),
            last_now: 1000,
            observed_at: std::time::Instant::now(),
            quarantined: false,
        };
        assert!(block_on(old.create_offer(1001)).is_err());
        assert!(block_on(old.create_bid(id(5), 1001)).is_err());
        assert!(block_on(old.accept_bid(id(6), 1001)).is_err());
        assert_eq!(mock.0.lock().unwrap().exchanges, 0);
        drop(old);
        let mut recovered = block_on(Controller::open_recovery(
            store.clone(),
            key,
            [7; 32],
            m,
            a,
            mock.clone(),
        ))
        .unwrap();
        let progress = recovered.progress(id(6), 1001).unwrap();
        assert_eq!(progress.offer_id, id(5));
        assert_eq!(progress.bid_id, id(6));
        assert!(recovered.status().unwrap().recovery_only);
        assert!(block_on(recovered.accept_bid(id(6), 1001)).is_err());
        assert_eq!(mock.posts(), 0);
        assert_eq!(store.0.lock().unwrap().writes, writes);
        assert_eq!(store.0.lock().unwrap().bytes, before);
    }
}
