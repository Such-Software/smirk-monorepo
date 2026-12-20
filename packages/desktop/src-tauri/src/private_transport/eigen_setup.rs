//! Ordinary wallet setup. The renderer holds its Bitcoin lease until native recovery is sealed.
use super::{caller, fail, socks_address, Owner, Result};
use crate::wallet_store::{eigenswap::reserve_setup_id, WalletStore};
use base64::{engine::general_purpose::STANDARD, Engine};
use eigenswap_core::{
    bitcoin::{
        fees::{lock_fee_floor, maker_lock_fee_estimate, LocalFeeLimits},
        lock::OwnershipProof,
        tx::{Transaction, TxOut},
    },
    checkpoint::{seal_funding, ExecutionContext},
    keys::{BitcoinSecretKey, CrossCurveSecret, MoneroViewKey, SecpPublicKey, SwapId},
    machine::SwapRecord,
    setup::{
        FinalTerms, LockPlan, PriceLimit, SetupRefusal, SetupTerms, TakerSecrets, VerifiedMessage1,
        VerifiedMessage3,
    },
    wire::setup::Decision,
};
use eigenswap_net::{
    client::MakerClient,
    identity::NetworkIdentity,
    provider::Requirement,
    setup::{HookRefusal, LockFunding, SetupFailure, SetupHooks},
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
    minimum_fee: Option<u64>,
    signed: Option<(Transaction, u64)>,
    proofs: Vec<OwnershipProof>,
    proofs_released: bool,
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
// Match the maker's SET-50 calculation before sending Message2 with our inputs.
fn lock_minimum(rate_per_kvb: u64, inputs: usize, scripts: &[usize], amount: u64) -> Option<u64> {
    maker_lock_fee_estimate(rate_per_kvb.div_ceil(1000), inputs, scripts, amount)
        .map(lock_fee_floor)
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
        let scripts: Vec<_> = tx
            .outputs
            .iter()
            .map(|out| out.script_pubkey.len())
            .collect();
        let minimum = lock_minimum(
            verified.fee_proposal().0,
            tx.inputs.len(),
            &scripts,
            terms.btc(),
        )
        .ok_or_else(invalid)?;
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
        self.minimum_fee = Some(minimum);
        Ok(LockFunding {
            unsigned_lock: tx,
            prevouts,
        })
    }
    async fn prove_ownership(
        &mut self,
        plan: &LockPlan,
    ) -> std::result::Result<Vec<OwnershipProof>, HookRefusal> {
        let fee = plan.lock().fee();
        if fee < self.minimum_fee.ok_or_else(invalid)? {
            return Err(invalid());
        }
        self.minimum_fee = None;
        if fee > self.cap {
            return Err(invalid());
        }
        // Message2 may leave the process after this point, even if the stream fails.
        self.proofs_released = true;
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
    base: String,
    token: String,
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
// Only fixed reason codes cross IPC. Stream and maker errors can contain untrusted text.
fn setup_failure(failure: SetupFailure, minimum_fee: Option<u64>, proofs_released: bool) -> String {
    match failure {
        SetupFailure::CommitUnconfirmed(_) => fail("eigen-commit-unconfirmed"),
        SetupFailure::Aborted(_) => fail("eigen-setup-aborted"),
        SetupFailure::Stream(_) if proofs_released => fail("eigen-stream-after-proofs"),
        _ if proofs_released => fail("eigen-refused-after-proofs"),
        SetupFailure::Wallet(_) => match minimum_fee {
            Some(minimum) => fail(format!("eigen-lock-minimum-{minimum}")),
            None => fail("eigen-funding-refused"),
        },
        SetupFailure::Stream(_) => fail("eigen-setup-stream"),
        SetupFailure::Refused(reason) => fail(match reason {
            SetupRefusal::Fee(_) => "eigen-setup-fees",
            SetupRefusal::QuoteExpired => "eigen-setup-expired",
            SetupRefusal::OfferBelowQuote { .. } | SetupRefusal::OfferBeyondLimit { .. } => {
                "eigen-setup-price"
            }
            SetupRefusal::SpotPriceDeclined(_) | SetupRefusal::MakerError(_) => "eigen-maker-declined",
            _ => "eigen-setup-validation",
        }),
    }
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
    let network = super::eigen_chains::wallet_network(&webview.app_handle().config().identifier)?;
    let token = zeroize::Zeroizing::new(std::mem::take(&mut order.token));
    let source = super::eigen_chains::authenticate(&state, &order.base, &token, network).await?;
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
        network.profile(),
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
        minimum_fee: None,
        signed: None,
        proofs: Vec::new(),
        proofs_released: false,
    };
    let setup = client
        .setup(&terms, &secrets, &mut hooks, &mut OsRng)
        .await
        .map_err(|failure| setup_failure(failure, hooks.minimum_fee, hooks.proofs_released))?;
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
    crate::wallet_store::eigenswap::retain_setup(
        &store,
        &wallet,
        record.swap_id(),
        &key,
        &recovery.archive,
        &recovery.context,
        false,
    )
    .map_err(|_| fail("eigen-recovery-unavailable"))?;
    key.fill(0);
    if super::linked_backend(&state).await? != source {
        return Err(fail("backend-changed"));
    }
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
    key: Vec<u8>,
    base: String,
    token: String,
) -> Result<Value> {
    caller(&webview)?;
    let network = super::eigen_chains::wallet_network(&webview.app_handle().config().identifier)?;
    let token = zeroize::Zeroizing::new(token);
    let raw_key = zeroize::Zeroizing::new(key);
    let secret = zeroize::Zeroizing::new(
        raw_key
            .as_slice()
            .try_into()
            .map_err(|_| fail("eigen-recovery-unavailable"))?,
    );
    let fp = hex::decode(fingerprint)
        .ok()
        .and_then(|v| v.try_into().ok())
        .ok_or_else(|| fail("eigen-recovery-unavailable"))?;
    let swap = SwapId::from_bytes(
        hex::decode(id)
            .ok()
            .and_then(|v| v.try_into().ok())
            .ok_or_else(|| fail("eigen-recovery-unavailable"))?,
    );
    let _busy = orders
        .busy
        .try_lock()
        .map_err(|_| fail("eigen-quote-busy"))?;
    let (mut journal, mut position) = crate::wallet_store::eigen_execution::Execution::open(
        store.inner().clone(),
        fp,
        swap,
        secret,
    )
    .map_err(|_| fail("eigen-recovery-unavailable"))?;
    if journal.record.profile().network != network {
        return Err(fail("eigen-chain-profile-mismatch"));
    }
    if !position.state.is_terminal() {
        let source = super::eigen_chains::authenticate(&state, &base, &token, network).await?;
        let nodes = super::eigen_backend::WalletNodes {
            owner: &state,
            source: &source,
            token: &token,
        };
        super::eigen_runtime::tick(&nodes, &mut journal, &mut position).await?;
    }
    serde_json::to_value(eigenswap_core::trade_view::TradeView::from_record(
        &journal.record,
        &position.state,
    ))
    .map_err(|_| fail("eigen-recovery-unavailable"))
}

#[cfg(test)]
mod tests {
    use super::{lock_minimum, setup_failure, HookRefusal, SetupFailure, SetupRefusal};

    #[test]
    fn setup_errors_keep_disclosure_and_commit_boundaries_without_raw_messages() {
        let wallet = || SetupFailure::Wallet(HookRefusal("private".into()));
        let expired = || SetupFailure::Refused(SetupRefusal::QuoteExpired);
        assert_eq!(setup_failure(wallet(), None, false), "eigen-funding-refused");
        assert_eq!(setup_failure(wallet(), Some(612), false), "eigen-lock-minimum-612");
        assert_eq!(setup_failure(expired(), None, false), "eigen-setup-expired");
        assert_eq!(setup_failure(expired(), None, true), "eigen-refused-after-proofs");
        assert_eq!(
            setup_failure(SetupFailure::CommitUnconfirmed("private".into()), None, true),
            "eigen-commit-unconfirmed"
        );
    }

    #[test]
    fn desktop_lock_minimum_uses_the_rate_and_actual_input_and_change_counts() {
        assert_eq!(lock_minimum(2006, 1, &[34, 22], 20_000), Some(500));
        assert_eq!(lock_minimum(7001, 1, &[34, 22], 20_000), Some(612));
        assert_eq!(lock_minimum(7001, 2, &[34, 22], 20_000), Some(884));
        assert_eq!(lock_minimum(7001, 1, &[34], 20_000), Some(500));
        assert_eq!(lock_minimum(2006, 1, &[34, 22], 547), Some(55));
        assert_eq!(lock_minimum(2006, 1, &[34, 22], 546), None);
    }
}
