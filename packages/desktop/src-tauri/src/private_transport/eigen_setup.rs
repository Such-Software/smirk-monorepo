//! Ordinary wallet setup. The renderer holds its Bitcoin lease until native recovery is sealed.
use super::{caller, fail, socks_address, Owner, Result};
use crate::wallet_store::{eigenswap::reserve_setup_id, WalletStore};
use base64::{engine::general_purpose::STANDARD, Engine};
use eigenswap_core::{
    bitcoin::{
        fees::LocalFeeLimits,
        lock::OwnershipProof,
        tx::{Transaction, TxOut},
    },
    checkpoint::{seal_funding, ExecutionContext},
    keys::{BitcoinSecretKey, CrossCurveSecret, MoneroViewKey, SecpPublicKey, SwapId},
    machine::SwapRecord,
    params::SwapNetwork,
    setup::{
        FinalTerms, LockPlan, PriceLimit, SetupTerms, TakerSecrets, VerifiedMessage1,
        VerifiedMessage3,
    },
    wire::setup::Decision,
};
use eigenswap_net::{
    client::MakerClient,
    identity::NetworkIdentity,
    provider::Requirement,
    setup::{HookRefusal, LockFunding, SetupHooks},
    socks5::Socks5Provider,
    target::AddressSource,
    transport::DialPlan,
};
use rand_core::OsRng;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tauri::Manager;

#[derive(Default)]
pub(super) struct Orders {
    busy: tokio::sync::Mutex<()>,
    pending: Mutex<Option<(String, tokio::sync::oneshot::Sender<Value>)>>,
}
struct Clear<'a>(&'a Orders);
impl Drop for Clear<'_> {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.0.pending.lock() {
            slot.take();
        }
    }
}
struct Wallet<'a> {
    orders: &'a Orders,
    channel: tauri::ipc::Channel<Value>,
    cap: u64,
    signed: Option<(Transaction, u64)>,
    proofs: Vec<OwnershipProof>,
}
impl Wallet<'_> {
    async fn ask(&self, request: Value) -> std::result::Result<Value, HookRefusal> {
        let nonce = hex::encode(SwapId::random(&mut OsRng).as_bytes());
        let (send, recv) = tokio::sync::oneshot::channel();
        {
            let mut slot = self.orders.pending.lock().map_err(|_| invalid())?;
            if slot.is_some() {
                return Err(invalid());
            }
            *slot = Some((nonce.clone(), send));
        }
        let _clear = Clear(self.orders);
        self.channel
            .send(json!({"nonce":nonce,"request":request}))
            .map_err(|_| invalid())?;
        recv.await.map_err(|_| invalid())
    }
}
fn invalid() -> HookRefusal {
    HookRefusal("The wallet declined the setup request.".into())
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Draft {
    unsigned_tx: String,
    prevouts: Vec<Prevout>,
    proofs: Vec<Proof>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Prevout {
    value_atoms: String,
    script_pub_key: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Proof {
    public_key: String,
    signature: String,
}
impl SetupHooks for Wallet<'_> {
    async fn fund_lock(
        &mut self,
        terms: &SetupTerms,
        verified: &VerifiedMessage1,
    ) -> std::result::Result<LockFunding, HookRefusal> {
        let shared = verified.shared_script();
        let response=self.ask(json!({"action":"fund","id":hex::encode(terms.swap_id().as_bytes()),"makerKey":hex::encode(shared.maker_key().to_bytes()),
      "takerKey":hex::encode(shared.taker_key().to_bytes()),"principal":terms.btc().to_string(),"ratePerKvb":verified.fee_proposal().0.to_string()})).await?;
        let draft: Draft = serde_json::from_value(response).map_err(|_| invalid())?;
        if draft.prevouts.is_empty()
            || draft.prevouts.len() > 25
            || draft.proofs.len() != draft.prevouts.len()
            || draft.unsigned_tx.len() > 128000
        {
            return Err(invalid());
        }
        let tx = Transaction::deserialize(&hex::decode(draft.unsigned_tx).map_err(|_| invalid())?)
            .map_err(|_| invalid())?;
        let prevouts = draft
            .prevouts
            .into_iter()
            .map(|input| {
                Ok(TxOut {
                    value: input.value_atoms.parse().map_err(|_| invalid())?,
                    script_pubkey: hex::decode(input.script_pub_key).map_err(|_| invalid())?,
                })
            })
            .collect::<std::result::Result<Vec<_>, HookRefusal>>()?;
        self.proofs = draft
            .proofs
            .into_iter()
            .map(|proof| {
                Ok(OwnershipProof::from_wallet(
                    SecpPublicKey::from_bytes(
                        hex::decode(proof.public_key)
                            .map_err(|_| invalid())?
                            .try_into()
                            .map_err(|_| invalid())?,
                    )
                    .map_err(|_| invalid())?,
                    hex::decode(proof.signature).map_err(|_| invalid())?,
                ))
            })
            .collect::<std::result::Result<Vec<_>, HookRefusal>>()?;
        Ok(LockFunding {
            unsigned_lock: tx,
            prevouts,
        })
    }
    async fn prove_ownership(
        &mut self,
        _: &LockPlan,
    ) -> std::result::Result<Vec<OwnershipProof>, HookRefusal> {
        Ok(std::mem::take(&mut self.proofs))
    }
    async fn decide(
        &mut self,
        plan: &LockPlan,
        _: &VerifiedMessage1,
        _: &VerifiedMessage3,
        terms: &FinalTerms,
    ) -> Decision {
        if terms.cooperative_redeem_at_risk || terms.lock_fee > self.cap {
            return Decision::Abort;
        }
        let request = json!({"action":"approve","txid":plan.lock().outpoint().txid.to_string(),"principal":terms.btc.to_string(),
     "xmr":terms.xmr_piconero.to_string(),"deposit":terms.deposit.to_string(),"fee":terms.lock_fee.to_string(),
     "redeemFee":terms.redeem_path_fee.to_string(),"refundFee":terms.refund_path_fee.to_string(),"punishFee":terms.punish_path_fee.to_string(),
     "earlyRefundFee":terms.early_refund_path_fee.to_string()});
        let Ok(reply) = self.ask(request).await else {
            return Decision::Abort;
        };
        let Some(wire) = reply.as_str().filter(|v| v.len() <= 128000) else {
            return Decision::Abort;
        };
        let Some(tx) = hex::decode(wire)
            .ok()
            .and_then(|bytes| Transaction::deserialize(&bytes).ok())
        else {
            return Decision::Abort;
        };
        if plan.lock().check_signed(&tx, terms.lock_fee).is_err() {
            return Decision::Abort;
        }
        self.signed = Some((tx, terms.lock_fee));
        Decision::Commit
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Order {
    address: String,
    peer: String,
    fingerprint: String,
    id: String,
    checkpoint_key: Vec<u8>,
    refund: String,
    payout: String,
    amount: u64,
    fee_cap: u64,
    rate_per_kvb: u64,
    min_xmr: u64,
    restore_height: u64,
    quote_price: String,
    quote_min: String,
    quote_max: String,
    quote_deposit: String,
}
#[tauri::command]
pub(super) async fn eigen_setup_reply(
    webview: tauri::Webview,
    orders: tauri::State<'_, Orders>,
    nonce: String,
    value: Value,
) -> Result<()> {
    caller(&webview)?;
    let mut slot = orders
        .pending
        .lock()
        .map_err(|_| fail("eigen-wallet-unavailable"))?;
    if !slot
        .as_ref()
        .is_some_and(|(expected, _)| expected == &nonce)
    {
        return Err(fail("eigen-stale-review"));
    }
    slot.take()
        .unwrap()
        .1
        .send(value)
        .map_err(|_| fail("eigen-stale-review"))
}
#[tauri::command]
pub(super) async fn eigen_setup(
    webview: tauri::Webview,
    state: tauri::State<'_, Owner>,
    orders: tauri::State<'_, Orders>,
    store: tauri::State<'_, Arc<WalletStore>>,
    mut order: Order,
    signer: tauri::ipc::JavaScriptChannelId,
) -> Result<Value> {
    caller(&webview)?;
    if webview.app_handle().config().identifier != "cash.smirk.wallet.eigen-regtest" {
        return Err(fail("eigen-isolated-order-required"));
    }
    let _busy = orders
        .busy
        .try_lock()
        .map_err(|_| fail("eigen-quote-busy"))?;
    let bad = || fail("eigen-invalid-order");
    if order.address.len() > 512
        || order.peer.len() > 128
        || order.payout.len() != 95
        || order.fee_cap == 0
        || order.rate_per_kvb == 0
        || order.min_xmr == 0
        || order.restore_height == 0
    {
        return Err(bad());
    }
    let wallet: [u8; 32] = hex::decode(order.fingerprint)
        .map_err(|_| bad())?
        .try_into()
        .map_err(|_| bad())?;
    let mut key = zeroize::Zeroizing::new([0u8; 32]);
    let input: &mut [u8; 32] = order
        .checkpoint_key
        .as_mut_slice()
        .try_into()
        .map_err(|_| bad())?;
    key.copy_from_slice(input);
    input.fill(0);
    let id = SwapId::from_bytes(
        hex::decode(order.id)
            .map_err(|_| bad())?
            .try_into()
            .map_err(|_| bad())?,
    );
    let identity = NetworkIdentity::generate();
    let socks = socks_address(&state).await?;
    let plan = DialPlan {
        provider: Arc::new(Socks5Provider::local_tor(socks).map_err(|_| bad())?),
        requirements: vec![
            Requirement::HideAddressFromPeer,
            Requirement::HidePeerFromOperator,
        ],
        address: order.address.parse().map_err(|_| bad())?,
        expected_peer: order.peer.parse().map_err(|_| bad())?,
        source: AddressSource::Untrusted,
        upgrade_timeout: None,
    };
    let mut client = MakerClient::connect(&plan, &identity)
        .await
        .map_err(|_| fail("eigen-connect-failed"))?;
    let received = client
        .quote()
        .await
        .map_err(|_| fail("eigen-quote-failed"))?;
    let quote = &received.quote;
    if quote.price.to_string() != order.quote_price
        || quote.min_quantity.to_string() != order.quote_min
        || quote.max_quantity.to_string() != order.quote_max
        || quote.refund_policy.anti_spam_deposit_ratio.to_string() != order.quote_deposit
    {
        return Err(fail("eigen-quote-changed"));
    }
    let terms = SetupTerms::new(
        SwapNetwork::Regtest.profile(),
        reserve_setup_id(&store, &wallet, id)?,
        order.amount,
        &order.refund,
        received.accept().map_err(|_| bad())?,
        PriceLimit::MinXmrPiconero(order.min_xmr),
        0,
        LocalFeeLimits::from_estimate_per_kvb(order.rate_per_kvb, order.amount)
            .map_err(|_| bad())?,
    )
    .map_err(|_| bad())?;
    let secrets = TakerSecrets {
        bitcoin: &BitcoinSecretKey::random(&mut OsRng),
        spend_share: &CrossCurveSecret::random(&mut OsRng),
        view_share: &MoneroViewKey::random(&mut OsRng),
    };
    let mut hooks = Wallet {
        orders: &orders,
        channel: signer.channel_on(webview),
        cap: order.fee_cap,
        signed: None,
        proofs: Vec::new(),
    };
    let setup = client
        .setup(&terms, &secrets, &mut hooks, &mut OsRng)
        .await
        .map_err(|_| fail("eigen-setup-refused"))?;
    let (signed, fee) = hooks.signed.ok_or_else(bad)?;
    let record = SwapRecord::new(
        &setup,
        &terms,
        &secrets,
        client.endpoint().map_err(|_| bad())?,
        signed,
        fee,
        order.restore_height,
    )
    .map_err(|_| bad())?;
    let ctx = ExecutionContext {
        payout: order.payout,
        transport_secret: identity.to_secret_bytes(),
    };
    let recovery = seal_funding(&wallet, &key, &record, &ctx, &mut OsRng)
        .map_err(|_| fail("eigen-recovery-unavailable"))?;
    key.fill(0);
    client.close().await;
    Ok(
        json!({"archive":STANDARD.encode(recovery.archive),"context":STANDARD.encode(recovery.context)}),
    )
}

#[tauri::command]
pub(super) async fn eigen_resume(
    webview: tauri::Webview,
    state: tauri::State<'_, Owner>,
    orders: tauri::State<'_, Orders>,
    store: tauri::State<'_, Arc<WalletStore>>,
    fingerprint: String,
    id: String,
    mut key: Vec<u8>,
) -> Result<Value> {
    caller(&webview)?;
    if webview.app_handle().config().identifier != "cash.smirk.wallet.eigen-regtest" {
        return Err(fail("eigen-isolated-order-required"));
    }
    #[cfg(not(all(unix, feature = "eigen-regtest")))]
    {
        let _ = (&state, &orders, &store, &fingerprint, &id, &mut key);
        Err(fail("eigen-isolated-order-required"))
    }
    #[cfg(all(unix, feature = "eigen-regtest"))]
    {
        use crate::wallet_store::eigen_execution::Execution;
        use eigenswap_regtest::{
            guard::{Endpoints, Environment},
            live::{run_with_wallet_journal, Live, RunOptions},
            log::Log,
            store::{create_private_dir, read_json, SwapDir},
        };
        let _busy = orders
            .busy
            .try_lock()
            .map_err(|_| fail("eigen-quote-busy"))?;
        let bad = || fail("eigen-recovery-unavailable");
        let fp = hex::decode(&fingerprint)
            .map_err(|_| bad())?
            .try_into()
            .map_err(|_| bad())?;
        let swap = SwapId::from_bytes(
            hex::decode(&id)
                .map_err(|_| bad())?
                .try_into()
                .map_err(|_| bad())?,
        );
        let mut secret = zeroize::Zeroizing::new([0u8; 32]);
        if key.len() != 32 {
            return Err(bad());
        }
        secret.copy_from_slice(&key);
        key.fill(0);
        let (mut journal, mut position) =
            Execution::open(store.inner().clone(), fp, swap, secret).map_err(|_| bad())?;
        if journal.record.profile().network != SwapNetwork::Regtest {
            return Err(bad());
        }
        let root = webview
            .app_handle()
            .path()
            .app_local_data_dir()
            .map_err(|_| bad())?
            .join("eigen-private-chain");
        let config = read_json(&root.join("config.json"))
            .map_err(|_| fail("eigen-private-chains-unconfigured"))?;
        let maker = journal.record.maker();
        let endpoints = Endpoints::for_wallet(
            config["electrum"].as_str().ok_or_else(bad)?,
            config["monerod"].as_str().ok_or_else(bad)?,
            maker.address(),
            maker.peer().as_bytes(),
            socks_address(&state).await?,
        )
        .map_err(|_| bad())?;
        let env = Environment::open_for_resume(endpoints)
            .await
            .map_err(|_| fail("eigen-private-chain-unavailable"))?;
        let local = root
            .join("wallet-orders")
            .join(hex::encode(fp))
            .join(hex::encode(swap.as_bytes()));
        create_private_dir(&local).map_err(|_| bad())?;
        let dir = SwapDir::in_data_dir(&local);
        dir.create().map_err(|_| bad())?;
        let mut live = Live::from_wallet_journal(
            env,
            dir,
            Arc::new(Log::new(None, false)),
            journal.record.clone(),
            journal.runtime_context(),
        )
        .map_err(|_| bad())?;
        run_with_wallet_journal(
            &mut live,
            &Default::default(),
            &mut position,
            &RunOptions {
                stop_after: None,
                wait: std::time::Duration::from_secs(6),
                poll: std::time::Duration::from_secs(2),
            },
            &mut journal,
        )
        .await
        .map_err(|_| bad())?;
        // Only the wallet-facing stage leaves the process; sensitive run diagnostics stay private.
        serde_json::to_value(eigenswap_core::trade_view::TradeView::from_record(
            &journal.record,
            &position.state,
        ))
        .map_err(|_| bad())
    }
}
