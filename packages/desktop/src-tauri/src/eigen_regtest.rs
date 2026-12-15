//! Desktop test order entry point. The harness enforces both chain identities,
//! authenticated maker identity, and loopback endpoints before handling test coins.
use eigenswap_regtest::wallet::DesktopFundingSigner;
use std::{
    future::Future,
    path::Path,
    pin::Pin,
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::ipc::Channel;

use eigenswap_maker_regtest::offer::{self, Offer};
use eigenswap_regtest::{commands, store};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::Manager;
use tokio::sync::Mutex;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "kebab-case", deny_unknown_fields)]
enum OrderRequest {
    Available,
    FundingSignature {
        nonce: String,
        wire: String,
    },
    MakerResponse {
        nonce: String,
        wire: String,
    },
    MakerStatus,
    ContinueOffer,
    CreateOffer {
        electrum: String,
        monerod: String,
        wallet_rpc: Option<String>,
        wallet_address: String,
        bitcoin_address: String,
        listen_port: u16,
        host_onion: Option<String>,
        bitcoin_sat: String,
        monero_piconero: String,
    },
    Initialize {
        electrum: String,
        monerod: String,
        maker: String,
        peer: String,
        funding_public: Option<String>,
    },
    Balance,
    Quote,
    Start {
        quote_id: u32,
        backup_wallet: Option<String>,
        backup_proofs: Option<String>,
        amount_sat: String,
        max_btc_fee_sat: String,
        destination: String,
    },
    Status,
    Resume,
}

#[derive(Default)]
struct Orders(
    Mutex<Review>,
    Mutex<MakerWorker>,
    Arc<Pending>,
    Arc<Pending>,
);
#[derive(Default)]
struct Pending(std::sync::Mutex<Option<(String, tokio::sync::oneshot::Sender<String>)>>);
struct RendererSigner {
    channel: Channel<Value>,
    pending: Arc<Pending>,
    timeout: Duration,
}
impl std::fmt::Debug for RendererSigner {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Desktop funding signer")
    }
}
struct ClearPending<'a>(&'a Pending);
impl Drop for ClearPending<'_> {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.0 .0.lock() {
            slot.take();
        }
    }
}
impl DesktopFundingSigner for RendererSigner {
    fn sign(
        &self,
        request: Value,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, String>> + Send + '_>> {
        Box::pin(async move {
            let nonce =
                hex::encode(eigenswap_core::keys::SwapId::random(&mut rand_core::OsRng).as_bytes());
            let (send, receive) = tokio::sync::oneshot::channel();
            {
                let mut slot = self
                    .pending
                    .0
                    .lock()
                    .map_err(|_| "Wallet signer is unavailable.")?;
                if slot.is_some() {
                    return Err("Another funding request is pending.".into());
                }
                *slot = Some((nonce.clone(), send));
            }
            let _clear = ClearPending(&self.pending);
            self.channel
                .send(json!({"nonce":nonce,"request":request}))
                .map_err(|_| "The unlocked wallet is unavailable.")?;
            let wire = tokio::time::timeout(self.timeout, receive)
                .await
                .map_err(|_| "The wallet signature expired.")?
                .map_err(|_| "The wallet was closed.")?;
            if wire.is_empty() {
                return Err("The unlocked wallet refused the funding request.".into());
            }
            hex::decode(wire).map_err(|_| "Invalid wallet signature.".into())
        })
    }
}

#[derive(Default)]
struct MakerWorker {
    task: Option<tokio::task::JoinHandle<Result<(), String>>>,
    failure: Option<String>,
    onion: Arc<std::sync::Mutex<Option<String>>>,
}
impl MakerWorker {
    async fn dispatch(
        &mut self,
        app: tauri::AppHandle,
        dir: &Path,
        request: OrderRequest,
        signer: Option<Arc<dyn DesktopFundingSigner>>,
    ) -> Result<Value, String> {
        if self.task.as_ref().is_some_and(|t| t.is_finished()) {
            if let Some(done) = self.task.take() {
                self.failure = match done.await {
                    Ok(Ok(())) => None,
                    Ok(Err(msg)) => Some(msg),
                    Err(_) => Some("The private maker worker stopped.".into()),
                };
            }
        }
        let start = match request {
            OrderRequest::CreateOffer {
                electrum,
                monerod,
                wallet_rpc,
                wallet_address,
                bitcoin_address,
                listen_port,
                host_onion,
                bitcoin_sat,
                monero_piconero,
            } => Some(Some(Offer {
                electrum: bounded_text(electrum, 64)?,
                monerod: bounded_text(monerod, 64)?,
                wallet_rpc: wallet_rpc
                    .map(|rpc| bounded_text(rpc, 64))
                    .transpose()?
                    .unwrap_or_default(),
                wallet_address: bounded_text(wallet_address, 128)?,
                bitcoin_address: bounded_text(bitcoin_address, 128)?,
                listen_port,
                host_onion: match host_onion.as_deref() {Some("on") => true, None => false, _ => return Err("Invalid onion hosting selection.".into())},
                bitcoin_sat: positive(&bitcoin_sat)?,
                monero_piconero: positive(&monero_piconero)?,
            })),
            OrderRequest::ContinueOffer => Some(None),
            OrderRequest::MakerStatus => None,
            _ => return Err("Unknown maker operation.".into()),
        };
        if let Some(terms) = start {
            if self.task.is_some() {
                return Err("The approved maker offer is already running.".into());
            }
            let path = dir.to_owned();
            let owner = if let Some(signer) = signer {
                let saved;
                let offer = if let Some(offer) = &terms {
                    offer
                } else {
                    saved = serde_json::from_value::<Offer>(
                        store::read_json(&dir.join("offer.json"))
                            .map_err(|_| "Could not read the saved maker offer.")?,
                    )
                    .map_err(|_| "Invalid saved maker offer.")?;
                    &saved
                };
                Some(Box::new(
                    eigenswap_maker_regtest::wallet::OrdinaryMakerWallet::new(
                        offer.wallet_address.clone(),
                        signer,
                    )
                    .map_err(|_| "Invalid ordinary Monero wallet address.")?,
                )
                    as Box<dyn eigenswap_maker_regtest::wallet::MakerWallet>)
            } else {
                None
            };
            self.failure = None;
            let onion = self.onion.clone();
            *onion.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = None;
            self.task = Some(tokio::spawn(async move {
                let (sender, ready) = tokio::sync::oneshot::channel();
                let worker = offer::serve_with_listener(&path, terms, owner, Some(sender));
                tokio::pin!(worker);
                let (port, publish) = tokio::select! {
                    result = &mut worker => return result.map_err(|error| error.to_string()),
                    result = ready => match result { Ok(listener) => listener, Err(_) => return worker.await.map_err(|error| error.to_string()) },
                };
                if !publish { return worker.await.map_err(|error| error.to_string()); }
                #[cfg(feature = "private-transport")]
                {
                    use rand_core::RngCore;
                    let id = rand_core::OsRng.next_u64();
                    let transport = app.state::<crate::private_transport::Owner>();
                    let result = async {
                        let (address, mut hosting) = crate::private_transport::start_maker(&transport, id, port).await?;
                        *onion.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(address);
                        tokio::select! {
                            result = worker => result.map_err(|error| error.to_string()),
                            _ = hosting.changed() => Err("Managed Tor stopped. Reopen the saved offer to continue.".into()),
                        }
                    }.await;
                    crate::private_transport::stop_maker(&transport, id).await;
                    *onion.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = None;
                    result
                }
                #[cfg(not(feature = "private-transport"))]
                { let _ = (port, app); Err("Managed Tor is unavailable in this build.".into()) }
            }));
        }
        let stored = dir
            .join("offer.json")
            .try_exists()
            .map_err(|_| "Private offer storage is unavailable.")?;
        let path = dir.join("status.json");
        let status = if path
            .try_exists()
            .map_err(|_| "Private offer status is unavailable.")?
        {
            store::read_json(&path).map_err(|_| "The saved maker status could not be read.")?
        } else {
            Value::Null
        };
        let terms = if stored {
            let saved: Offer = serde_json::from_value(
                store::read_json(&dir.join("offer.json"))
                    .map_err(|_| "Could not read the saved maker offer.")?,
            )
            .map_err(|_| "Invalid saved maker offer.")?;
            saved.wallet_rpc.is_empty().then(|| json!({"amount":saved.monero_piconero.to_string(), "walletAddress":saved.wallet_address,"payout":saved.bitcoin_address,"bitcoinSat":saved.bitcoin_sat.to_string()}))
        } else {
            None
        };
        Ok(
            json!({"makerOnion": self.onion.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone(),"walletMaker":terms,"makerSaved":stored,"makerRunning":self.task.is_some(),"makerError":self.failure,"makerReport":status}),
        )
    }
}

#[derive(Default)]
struct Review {
    id: u32,
    terms: Option<(Instant, Value)>,
    backup_ids: [String; 3],
}

fn bounded_text(value: String, limit: usize) -> Result<String, String> {
    if value.is_empty() || value.len() > limit || value.bytes().any(|b| !b.is_ascii_graphic()) {
        return Err("Check the endpoint or address.".into());
    }
    Ok(value)
}

fn positive(value: &str) -> Result<u64, String> {
    if value.len() <= 20 && value.bytes().all(|byte| byte.is_ascii_digit()) {
        if let Ok(value) = value.parse::<u64>() {
            if value > 0 {
                return Ok(value);
            }
        }
    }
    Err("Enter a positive whole number in satoshis.".into())
}

async fn run(
    webview: &tauri::Webview,
    dir: &Path,
    command: &str,
    parameters: &[String],
) -> Result<Value, String> {
    run_signed(webview, dir, command, parameters, None).await
}

async fn run_signed(
    webview: &tauri::Webview,
    dir: &Path,
    command: &str,
    parameters: &[String],
    signer: Option<Arc<dyn DesktopFundingSigner>>,
) -> Result<Value, String> {
    let path = dir
        .to_str()
        .ok_or("The test order directory is unavailable.")?;
    let mut arguments = vec![command.into(), "--data-dir".into(), path.into()];
    arguments.extend_from_slice(parameters);
    #[cfg(feature = "private-transport")]
    let proxy = match webview.try_state::<crate::private_transport::Owner>() {
        Some(owner) => crate::private_transport::socks_address(&owner)
            .await
            .ok()
            .and_then(|addr| {
                eigenswap_regtest::guard::Loopback::parse("Desktop Tor", &addr.to_string()).ok()
            }),
        None => None,
    };
    #[cfg(not(feature = "private-transport"))]
    let proxy = {
        let _ = webview;
        None
    };
    let (_, report) = match signer {
        Some(s) => commands::execute_desktop_signed(&arguments, proxy, s).await,
        None => commands::execute_desktop(&arguments, proxy).await,
    };
    // All supported commands produce public reports. A failure can follow a
    // broadcast, so return it to the UI with the order's durable identity.
    Ok(desktop_report(report))
}

// The CLI adds a rate override suggestion to *any* error mentioning a fee.
// Preserve the actual refusal and the full recovery record, without offering
// a CLI-only override or misdiagnosing a reviewed budget as a rate conflict.
fn desktop_report(mut report: Value) -> Value {
    if let Some(Value::String(message)) = report.get_mut("error") {
        if let Some(index) = message.find(" the two fee estimates disagree (SET-34, VEC-19).") {
            if let Some(end) = message[index..].find("with an estimate from another source.") {
                let end = index + end + "with an estimate from another source.".len();
                message.replace_range(index..end, "");
            }
        }
    }
    report
}

#[cfg(test)]
mod report_tests {
    use super::*;

    #[test]
    fn fee_cap_preserves_the_reason_and_order_without_the_cli_hint() {
        let reason = "setup failed: the wallet could not complete the setup: the lock fee exceeds the reviewed BTC fee cap.";
        let report = json!({"error": format!("{reason} the two fee estimates disagree (SET-34, VEC-19). Retry later, or pass --fee-estimate-sat-per-kvb with an estimate from another source. Nothing was broadcast."), "order": 42});
        let shown = desktop_report(report);
        assert_eq!(shown["error"], format!("{reason} Nothing was broadcast."));
        assert_eq!(shown["order"], 42);
        let other = json!({"error": "Fee unavailable", "ok": false});
        assert_eq!(desktop_report(other.clone()), other);
    }
}

#[tauri::command]
async fn order(
    webview: tauri::Webview,
    state: tauri::State<'_, Orders>,
    request: OrderRequest,
    signer: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<Value, String> {
    let url = webview
        .url()
        .map_err(|_| "The wallet origin is unavailable.")?;
    let local = (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost"));
    if !local || webview.label() != "main" || webview.window().label() != "main" {
        return Err("The bundled wallet must submit test orders.".into());
    }
    if let OrderRequest::FundingSignature {
        ref nonce,
        ref wire,
    }
    | OrderRequest::MakerResponse {
        ref nonce,
        ref wire,
    } = request
    {
        let maker = matches!(request, OrderRequest::MakerResponse { .. });
        if wire.len() > if maker { 4 * 1024 * 1024 } else { 64000 } {
            return Err("Wallet response is too large.".into());
        }
        let pending = if maker { &state.3 } else { &state.2 };
        let mut slot = pending
            .0
            .lock()
            .map_err(|_| "Wallet signing is unavailable.")?;
        if !slot.as_ref().is_some_and(|(n, _)| n == nonce) {
            return Err("This wallet signature request expired.".into());
        }
        let (_, send) = slot.take().ok_or("Wallet signature request expired.")?;
        send.send(wire.clone())
            .map_err(|_| "Wallet signature request expired.")?;
        return Ok(json!({"ok":true}));
    }
    let dir = webview
        .app_handle()
        .path()
        .app_local_data_dir()
        .map_err(|_| "The test order directory is unavailable.")?
        .join("eigen-private-chain");
    if matches!(
        request,
        OrderRequest::MakerStatus | OrderRequest::ContinueOffer | OrderRequest::CreateOffer { .. }
    ) {
        let wallet_signer = signer.map(|channel| {
            Arc::new(RendererSigner {
                channel: channel.channel_on(webview.clone()),
                pending: state.3.clone(),
                timeout: Duration::from_secs(90),
            }) as Arc<dyn DesktopFundingSigner>
        });
        return state
            .1
            .lock()
            .await
            .dispatch(webview.app_handle().clone(), &dir.join("offer"), request, wallet_signer)
            .await;
    }
    let config = dir.join("config.json");
    let swap = store::SwapDir::in_data_dir(&dir);
    if matches!(request, OrderRequest::Available) {
        let binding = dir.join("recovery-wallet.json");
        let fingerprint = if binding
            .try_exists()
            .map_err(|_| "Could not read the recovery wallet binding.")?
        {
            store::read_json(&binding).map_err(|_| "Could not read the recovery wallet binding.")?
                ["fingerprint"]
                .clone()
        } else {
            Value::Null
        };
        let funding_public = if config.is_file() {
            store::read_json(&config).map_err(|_| "Could not read the funding wallet profile.")?
                ["funding_public_key"]
                .clone()
        } else {
            Value::Null
        };
        return Ok(
            json!({"initialized": config.is_file(), "fundingPublic":funding_public, "savedOrder": swap.has_record(),"backupWallet":fingerprint}),
        );
    }
    let mut approved = state
        .0
        .try_lock()
        .map_err(|_| "A test order operation is still running.")?;
    match request {
        OrderRequest::Initialize {
            electrum,
            monerod,
            maker,
            peer,
            funding_public,
        } => {
            if config.exists() || swap.has_record() {
                return Err("This desktop test profile already has saved settings.".into());
            }
            let mut params = vec![
                "--electrum".into(),
                bounded_text(electrum, 64)?,
                "--monerod".into(),
                bounded_text(monerod, 64)?,
                "--maker".into(),
                bounded_text(maker, 128)?,
                "--maker-peer-id".into(),
                bounded_text(peer, 128)?,
            ];
            if let Some(public) = funding_public {
                params.extend(["--desktop-funding-public".into(), bounded_text(public, 66)?]);
            }
            let result = run(&webview, &dir, "init", &params).await?;
            Ok(result)
        }
        OrderRequest::Balance => run(&webview, &dir, "balance", &[]).await,
        OrderRequest::Quote if !swap.has_record() => {
            approved.terms = None;
            let mut result = run(&webview, &dir, "quote", &[]).await?;
            if result.get("usable") == Some(&Value::Bool(true)) {
                let mut terms = result.clone();
                for key in ["command", "ok", "exit_code"] {
                    terms
                        .as_object_mut()
                        .ok_or("Invalid quote report.")?
                        .remove(key);
                }
                approved.id = approved
                    .id
                    .checked_add(1)
                    .ok_or("Restart to review a new quote.")?;
                approved.terms = Some((Instant::now(), terms));
                approved.backup_ids = std::array::from_fn(|_| {
                    hex::encode(
                        eigenswap_core::keys::SwapId::random(&mut rand_core::OsRng).as_bytes(),
                    )
                });
                result["backupIds"] = json!(approved.backup_ids);
                result["quoteId"] = json!(approved.id);
                for field in ["price_sat_per_xmr", "min_quantity_sat", "max_quantity_sat"] {
                    result[field] = Value::String(result[field].to_string());
                }
            }
            Ok(result)
        }
        OrderRequest::Start {
            quote_id,
            backup_wallet,
            backup_proofs,
            amount_sat,
            max_btc_fee_sat,
            destination,
        } if !swap.has_record() => {
            let amount = positive(&amount_sat)?;
            let cap = positive(&max_btc_fee_sat)?;
            let destination = bounded_text(destination, 128)?;
            if approved.id != quote_id {
                return Err("Review the current test quote first.".into());
            }
            let (at, quote) = approved
                .terms
                .take()
                .ok_or("Review the current test quote first.")?;
            if at.elapsed().as_secs() >= 180 {
                return Err("The quote expired. Request a fresh quote.".into());
            }
            let price = quote["price_sat_per_xmr"]
                .as_u64()
                .ok_or("Invalid quote price.")?;
            let binding = dir.join("recovery-wallet.json");
            let mut commitments = serde_json::Map::new();
            if backup_wallet.is_some() != backup_proofs.is_some() {
                return Err("The recovery wallet proof is incomplete.".into());
            }
            if let Some(fp) = backup_wallet.as_deref() {
                let proofs: [String; 3] =
                    serde_json::from_str(backup_proofs.as_deref().unwrap_or(""))
                        .map_err(|_| "Invalid recovery key commitments.")?;
                for (id, proof) in approved.backup_ids.iter().zip(proofs) {
                    if proof.len() != 64
                        || !proof
                            .bytes()
                            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                    {
                        return Err("Invalid recovery key commitment.".into());
                    }
                    commitments.insert(id.clone(), json!(proof));
                }
                let store = webview.state::<std::sync::Arc<crate::wallet_store::WalletStore>>();
                let enrollment = store
                    .enrollment()
                    .map_err(|_| "Unlock the Desktop wallet to bind its recovery copy.")?;
                if fp.len() != 64
                    || enrollment.header.get("fingerprint").and_then(Value::as_str) != Some(fp)
                {
                    return Err("The selected recovery wallet changed.".into());
                }
            }
            let external = store::read_json(&config)
                .map_err(|_| "Could not verify funding wallet.")?["funding_public_key"]
                .is_string();
            let callback: Option<Arc<dyn DesktopFundingSigner>> = if external {
                if backup_wallet.is_none() {
                    return Err("Unlock the wallet that owns this funding address.".into());
                }
                Some(Arc::new(RendererSigner {
                    timeout: Duration::from_secs(12),
                    channel: signer
                        .ok_or("Unlock the funding wallet to sign this order.")?
                        .channel_on(webview.clone()),
                    pending: state.2.clone(),
                }))
            } else {
                None
            };
            // Write the binding before any setup can persist or submit a lock.
            // Only an order without a durable record can enter this branch.
            store::write_json(&binding, &json!({"fingerprint":backup_wallet,"attempts":backup_wallet.as_ref().map(|_|&approved.backup_ids),"commitments":commitments}))
                .map_err(|_| "The recovery wallet binding could not be saved.")?;
            run_signed(
                &webview,
                &dir,
                "swap",
                &[
                    "--amount-sat".into(),
                    amount.to_string(),
                    "--max-btc-fee-sat".into(),
                    cap.to_string(),
                    "--xmr-address".into(),
                    destination,
                    "--max-price-sat-per-xmr".into(),
                    price.to_string(),
                    "--reviewed-quote".into(),
                    quote.to_string(),
                    "--wait-secs".into(),
                    "8".into(),
                ],
                callback,
            )
            .await
        }
        OrderRequest::Status => run(&webview, &dir, "status", &[]).await,
        OrderRequest::Resume => {
            run(
                &webview,
                &dir,
                "resume",
                &["--wait-secs".into(), "8".into()],
            )
            .await
        }
        _ => Err("Resume the existing test order in this desktop profile.".into()),
    }
}

pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("eigen-regtest")
        .setup(|app, _| {
            app.manage(Orders::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![order])
        .build()
}
