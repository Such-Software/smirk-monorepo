//! The commands. Each one runs the regtest guard first, does its work and
//! returns one JSON object and an exit code (RVW-23): 0 done, 1 failed,
//! 2 still waiting with nothing at stake in the wait, 3 refused by the
//! regtest guard, 4 the chain sources could not be read, 5 waiting while a
//! timelock runs (be back by `return_by`), 6 funds lost unless the maker
//! cooperates (punished, or the deposit withheld).

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use eigenswap_core::{bitcoin::graph::TxKind, machine::TakerPolicy, setup::PriceLimit};
use eigenswap_net::identity::NetworkIdentity;
use rand_core::OsRng;
use serde_json::{json, Value};

use crate::{
    driver::{kebab, run, state_name, waiting_for, Live, Outcome, Position, RunOptions},
    guard::{Endpoints, Environment, Loopback, MakerRoute},
    hex,
    log::Log,
    registry::FileRegistry,
    store::{read_json, write_atomic, write_json, DataDirLock, StoreError, SwapDir},
    swap::{self, SwapRequest},
    wallet::Wallet,
    HarnessError,
};

/// The usage text.
pub const USAGE: &str = "eigenswap-regtest: REGTEST-ONLY taker harness

usage: eigenswap-regtest <command> --data-dir DIR [options]

commands:
  init      create the wallet and store the endpoints; prints the funding address
              --electrum IP:PORT --monerod IP:PORT --maker IP:PORT --maker-peer-id ID
  balance   the wallet's confirmed and unconfirmed coins
  quote     ask the maker for a quote
  swap      start a swap and drive it
              --amount-sat N --xmr-address A [--stop-after STATE]
              [--fee-estimate-sat-per-kvb N]
  resume    continue the stored swap [--stop-after STATE] [--cancel-refund]
  status    the stored swap and the chains, without changing anything
  archive   move the stored swap aside so that a new one can start; an
            unfinished swap only with --unfinished

options for every command:
  --data-dir DIR     where the wallet and the swap are stored (required)
  --wait-secs N      how long swap and resume keep polling (default 600)
  --poll-secs N      seconds between polls (default 2)
  --debug-secrets    also log secret keys (never do this outside regtest)
  --expect-height N  first wait until the Electrum server's tip is at least N
                     (--tip-wait-secs, default 30), then go on; exit 2 if not
  --request-timeout-secs N  give up on a request to the maker after N seconds
                     instead of 60 (never more than 60)
  the four endpoint options of init override the stored ones

Every endpoint must be a loopback IP address, and the Electrum server must
serve Bitcoin regtest. Nothing overrides that.
STATE is a state name in lower case with hyphens, for example btc-locked.
Each command prints one JSON object on stdout; diagnostics go to stderr and
to harness.log in the data directory.";

#[derive(Clone, Copy, Debug, Default)]
enum Caller {
    #[default]
    Cli,
    Desktop {
        tor: Option<Loopback>,
    },
}

/// A parsed command line.
#[derive(Clone, Debug, Default)]
pub struct Arguments {
    /// The command name.
    pub command: String,
    values: BTreeMap<String, String>,
    flags: Vec<String>,
    caller: Caller,
    signer: Option<Arc<dyn crate::wallet::DesktopFundingSigner>>,
}

const VALUE_OPTIONS: [&str; 10] = [
    "--data-dir",
    "--electrum",
    "--monerod",
    "--maker",
    "--maker-peer-id",
    "--amount-sat",
    "--xmr-address",
    "--stop-after",
    "--fee-estimate-sat-per-kvb",
    "--wait-secs",
];
const MORE_VALUE_OPTIONS: [&str; 9] = [
    "--poll-secs",
    "--expect-height",
    "--tip-wait-secs",
    "--request-timeout-secs",
    "--max-price-sat-per-xmr",
    "--min-xmr-piconero",
    "--reviewed-quote",
    "--max-btc-fee-sat",
    "--desktop-funding-public",
];
const FLAG_OPTIONS: [&str; 3] = ["--debug-secrets", "--cancel-refund", "--unfinished"];

impl Arguments {
    /// Parses the arguments after the program name. An option this tool
    /// does not know is an error: there is no way to pass a network name
    /// or to switch a check off.
    pub fn parse(arguments: &[String]) -> Result<Self, HarnessError> {
        let mut parsed = Self::default();
        let mut rest = arguments.iter();
        parsed.command = rest
            .next()
            .cloned()
            .ok_or_else(|| HarnessError::Usage(USAGE.to_owned()))?;
        while let Some(argument) = rest.next() {
            let name = argument.as_str();
            if VALUE_OPTIONS.contains(&name) || MORE_VALUE_OPTIONS.contains(&name) {
                let value = rest
                    .next()
                    .ok_or_else(|| HarnessError::Usage(format!("{name} needs a value")))?;
                parsed.values.insert(name.to_owned(), value.clone());
            } else if FLAG_OPTIONS.contains(&name) {
                parsed.flags.push(name.to_owned());
            } else {
                return Err(HarnessError::Usage(format!(
                    "unknown option {name}\n\n{USAGE}"
                )));
            }
        }
        Ok(parsed)
    }

    fn value(&self, name: &str) -> Option<&str> {
        self.values.get(name).map(String::as_str)
    }

    fn flag(&self, name: &str) -> bool {
        self.flags.iter().any(|flag| flag == name)
    }

    fn number(&self, name: &str) -> Result<Option<u64>, HarnessError> {
        self.value(name)
            .map(|text| {
                text.parse().map_err(|_| {
                    HarnessError::Usage(format!("{name} needs a whole number, got {text:?}"))
                })
            })
            .transpose()
    }

    fn data_dir(&self) -> Result<PathBuf, HarnessError> {
        self.value("--data-dir")
            .map(PathBuf::from)
            .ok_or_else(|| HarnessError::Usage("--data-dir is required".into()))
    }
}

/// The endpoints: from the command line, else from `config.json`.
fn endpoints(arguments: &Arguments, data_dir: &Path) -> Result<Endpoints, HarnessError> {
    let stored = read_json(&data_dir.join("config.json")).unwrap_or(Value::Null);
    let pick = |option: &str, key: &str| -> Result<String, HarnessError> {
        arguments
            .value(option)
            .map(str::to_owned)
            .or_else(|| stored.get(key).and_then(Value::as_str).map(str::to_owned))
            .ok_or_else(|| {
                HarnessError::Usage(format!("{option} is required (run init first, or pass it)"))
            })
    };
    let peer = pick("--maker-peer-id", "maker_peer_id")?;
    let address = pick("--maker", "maker")?;
    let maker = if let (true, Caller::Desktop { tor }) =
        (address.starts_with("/onion3/"), arguments.caller)
    {
        let invalid = || HarnessError::Usage("Enter a v3 onion maker address and port.".into());
        let parsed: multiaddr::Multiaddr = address.parse().map_err(|_| invalid())?;
        let mut parts = parsed.iter();
        match (parts.next(), parts.next()) {
            (Some(multiaddr::Protocol::Onion3(onion)), None) if onion.port() != 0 => {
                MakerRoute::Onion {
                    service: *onion.hash(),
                    port: onion.port(),
                    proxy: tor,
                }
            }
            _ => return Err(invalid()),
        }
    } else {
        MakerRoute::Local(Loopback::parse("maker", &address)?)
    };
    Ok(Endpoints {
        electrum: Loopback::parse("Electrum", &pick("--electrum", "electrum")?)?,
        monerod: Loopback::parse("Monero daemon", &pick("--monerod", "monerod")?)?,
        maker,
        maker_peer: peer
            .parse()
            .map_err(|_| HarnessError::Usage(format!("{peer:?} is not a peer ID")))?,
    })
}

/// Loads the wallet key from the data directory.
pub fn load_wallet(data_dir: &Path) -> Result<Wallet, HarnessError> {
    let path = data_dir.join("wallet.key");
    let text = zeroize::Zeroizing::new(std::fs::read_to_string(&path).map_err(|_| {
        HarnessError::Store(StoreError::Unexpected(format!(
            "{} does not exist: run init first",
            path.display()
        )))
    })?);
    let bytes =
        hex::decode_array::<32>(text.trim()).ok_or(crate::wallet::WalletRefusal::InvalidKey)?;
    let config = read_json(&data_dir.join("config.json"))?;
    let public = config
        .get("funding_public_key")
        .map(|v| {
            v.as_str()
                .and_then(hex::decode_array::<33>)
                .and_then(|bytes| eigenswap_core::keys::SecpPublicKey::from_bytes(bytes).ok())
                .ok_or(crate::wallet::WalletRefusal::InvalidKey)
        })
        .transpose()?;
    Ok(Wallet::with_public_key(
        eigenswap_core::keys::BitcoinSecretKey::from_be_bytes(bytes)
            .map_err(|_| crate::wallet::WalletRefusal::InvalidKey)?,
        public,
    )?)
}

async fn wallet_json(env: &mut Environment, wallet: &Wallet) -> Result<Value, HarnessError> {
    let unspent = env.electrum.unspent(wallet.script()).await?;
    let sum = |confirmed: bool| -> u64 {
        unspent
            .iter()
            .filter(|coin| coin.height.is_some() == confirmed)
            .map(|coin| coin.value)
            .sum()
    };
    Ok(json!({
        "address": wallet.address(),
        "confirmed_sat": sum(true),
        "unconfirmed_sat": sum(false),
        "coins": unspent.iter().map(|coin| json!({
            "txid": coin.outpoint.txid.to_string(), "vout": coin.outpoint.vout,
            "value_sat": coin.value, "height": coin.height,
        })).collect::<Vec<_>>(),
        "bitcoin_tip_height": env.electrum.tip_height().await?,
    }))
}

/// Waits, for a bounded time, until the Electrum server's tip has reached
/// the height the operator expects. The server learns of a new block a few
/// seconds after the node mines it; a balance or a confirmation count read
/// in between is stale, not wrong, and this is how to rule that out.
async fn await_tip(
    env: &mut Environment,
    arguments: &Arguments,
    log: &Log,
) -> Result<(), HarnessError> {
    let Some(expected) = arguments.number("--expect-height")? else {
        return Ok(());
    };
    let wait = Duration::from_secs(arguments.number("--tip-wait-secs")?.unwrap_or(30));
    let deadline = tokio::time::Instant::now() + wait;
    loop {
        let tip = u64::from(env.electrum.tip_height().await?);
        if tip >= expected {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(HarnessError::Waiting(format!(
                "the Electrum server's tip is at height {tip}, not yet at the expected height {expected}, after waiting {} s; run the command again",
                wait.as_secs()
            )));
        }
        log.info(format!("Electrum tip {tip}, waiting for height {expected}"));
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

async fn init(
    arguments: &Arguments,
    data_dir: &Path,
    log: &Log,
) -> Result<(u8, Value), HarnessError> {
    let endpoints = endpoints(arguments, data_dir)?;
    // The guard runs before anything is created.
    let mut env = Environment::open(endpoints).await?;
    crate::store::create_private_dir(data_dir)?;
    // RVW-22: taken here, once the directory exists, so that two `init`
    // runs on a new directory cannot both create a key.
    let _lock = DataDirLock::acquire(data_dir)?;
    let key_path = data_dir.join("wallet.key");
    let created = !key_path.exists();
    let config_path = data_dir.join("config.json");
    let mut config = if config_path
        .try_exists()
        .map_err(|_| HarnessError::Refused("Cannot inspect the funding wallet profile.".into()))?
    {
        read_json(&config_path)?
    } else {
        json!({})
    };
    if let Some(public) = arguments.value("--desktop-funding-public") {
        if !matches!(arguments.caller, Caller::Desktop { .. })
            || (config_path.exists() && config["funding_public_key"].as_str() != Some(public))
            || hex::decode_array::<33>(public)
                .and_then(|bytes| eigenswap_core::keys::SecpPublicKey::from_bytes(bytes).ok())
                .is_none()
        {
            return Err(HarnessError::Refused("The Desktop funding key requires a fresh profile and a valid compressed public key.".into()));
        }
        config["funding_public_key"] = json!(public);
    }
    config["electrum"] = json!(endpoints.electrum.address().to_string());
    config["monerod"] = json!(endpoints.monerod.address().to_string());
    config["maker"] = json!(endpoints.maker.address());
    config["maker_peer_id"] = json!(endpoints.maker_peer.to_string());
    if created {
        let wallet = Wallet::generate(&mut OsRng)?;
        write_atomic(&key_path, hex::encode(&*wallet.secret_bytes()).as_bytes())?;
    }
    // Desktop recognizes an initialized profile by its config. A failed
    // config write can reuse the already-created local checkpoint key.
    write_json(&config_path, &config)?;
    let wallet = load_wallet(data_dir)?;
    log.info(format!(
        "wallet {} at {}",
        if created {
            "created"
        } else {
            "already present"
        },
        wallet.address()
    ));
    Ok((
        0,
        json!({
            "wallet_created": created,
            "funding_address": wallet.address(),
            "electrum_server": env.electrum.server_version().await.unwrap_or_default(),
            "next": "fund the address (fund-btc ADDRESS AMOUNT), then run balance",
        }),
    ))
}

/// The amounts that came back to the wallet on the refund paths.
fn returned(live: &Live, wallet: &Wallet) -> Value {
    let graph = live.record().graph();
    let mut total = 0u64;
    let mut parts = serde_json::Map::new();
    for (name, kind) in [
        ("full_refund", TxKind::FullRefund),
        ("partial_refund", TxKind::PartialRefund),
        ("reclaim", TxKind::Reclaim),
        ("early_refund", TxKind::EarlyRefund),
        ("mercy", TxKind::Mercy),
    ] {
        let confirmed = live
            .snapshot()
            .transactions
            .get(name)
            .is_some_and(|(_, status)| status.confirmations() > 0);
        if let (true, Ok(template)) = (confirmed, graph.template(kind)) {
            let amount: u64 = template
                .unsigned()
                .outputs
                .iter()
                .filter(|output| output.script_pubkey == wallet.script())
                .map(|output| output.value)
                .sum();
            total += amount;
            parts.insert(name.to_owned(), json!(amount));
        }
    }
    if parts.is_empty() {
        // Not on a refund path: there is nothing to report here.
        return Value::Null;
    }
    let locked = live
        .record()
        .signed_lock()
        .outputs
        .iter()
        .find(|output| output.script_pubkey.as_slice() == graph.shared().script_pubkey().as_slice())
        .map_or(0, |output| output.value);
    json!({
        "locked_sat": locked,
        "returned_to_wallet_sat": total,
        "by_transaction": parts,
        "not_returned_sat": locked.saturating_sub(total),
    })
}

async fn drive(
    arguments: &Arguments,
    data_dir: &Path,
    log: Arc<Log>,
    start: bool,
) -> Result<(u8, Value), HarnessError> {
    let endpoints = endpoints(arguments, data_dir)?;
    // RVW-18: a new swap needs both chains; a stored one must reach its
    // Bitcoin timelock actions even while the Monero daemon is down.
    let mut env = if start {
        Environment::open(endpoints).await?
    } else {
        Environment::open_for_resume(endpoints).await?
    };
    if let Some(reason) = &env.monero_unavailable {
        log.warn(format!(
            "the Monero daemon did not answer the regtest guard, so it is not used in this run: {reason}"
        ));
    }
    let mut wallet = load_wallet(data_dir)?;
    wallet.install_signer(arguments.signer.clone());
    await_tip(&mut env, arguments, &log).await?;
    let request_timeout = arguments
        .number("--request-timeout-secs")?
        .map(Duration::from_secs);
    let dir = SwapDir::in_data_dir(data_dir);
    let offline = arguments.flag("--cancel-refund");
    let options = RunOptions {
        stop_after: arguments.value("--stop-after").map(str::to_owned),
        wait: Duration::from_secs(arguments.number("--wait-secs")?.unwrap_or(600)),
        poll: Duration::from_secs(arguments.number("--poll-secs")?.unwrap_or(2).max(1)),
    };

    let (record, identity, mut position) = if start {
        if offline {
            return Err(HarnessError::Usage(
                "--cancel-refund belongs to resume".into(),
            ));
        }
        let binding = data_dir.join("recovery-wallet.json");
        let recovery_ids = if binding
            .try_exists()
            .map_err(|_| HarnessError::Refused("Cannot read wallet recovery binding.".into()))?
        {
            let bound = read_json(&binding)?;
            if let Some(ids) = bound["attempts"].as_array() {
                let parsed = ids
                    .iter()
                    .map(|id| {
                        id.as_str()
                            .and_then(hex::decode_array)
                            .map(eigenswap_core::keys::SwapId::from_bytes)
                    })
                    .collect::<Option<Vec<_>>>();
                Some(parsed.and_then(|v| v.try_into().ok()).ok_or_else(|| {
                    HarnessError::Refused("Invalid wallet recovery identifiers.".into())
                })?)
            } else {
                None
            }
        } else {
            None
        };
        let request = SwapRequest {
            recovery_ids,
            amount_sat: arguments
                .number("--amount-sat")?
                .ok_or_else(|| HarnessError::Usage("swap needs --amount-sat".into()))?,
            xmr_address: arguments
                .value("--xmr-address")
                .ok_or_else(|| HarnessError::Usage("swap needs --xmr-address".into()))?
                .to_owned(),
            fee_estimate_per_kvb: arguments.number("--fee-estimate-sat-per-kvb")?,
            price_limit: match (
                arguments.number("--max-price-sat-per-xmr")?,
                arguments.number("--min-xmr-piconero")?,
            ) {
                (Some(_), Some(_)) => {
                    return Err(HarnessError::Usage(
                        "give --max-price-sat-per-xmr or --min-xmr-piconero, not both".into(),
                    ));
                }
                (Some(price), None) => Some(PriceLimit::MaxPriceSatPerXmr(price)),
                (None, Some(amount)) => Some(PriceLimit::MinXmrPiconero(amount)),
                (None, None) => None,
            },
            reviewed: match (
                arguments.value("--reviewed-quote"),
                arguments.number("--max-btc-fee-sat")?,
            ) {
                (Some(quote), Some(cap)) if cap > 0 => Some((
                    serde_json::from_str(quote)
                        .map_err(|_| HarnessError::Usage("invalid reviewed quote".into()))?,
                    cap,
                )),
                (None, None) => None,
                _ => {
                    return Err(HarnessError::Usage(
                        "a reviewed quote and a positive BTC fee cap are required together".into(),
                    ))
                }
            },
            request_timeout,
            test_keys: None,
        };
        Box::pin(begin(&mut env, &wallet, data_dir, &dir, &log, &request)).await?
    } else {
        load(&dir)?
    };

    let mut live = Live::new(env, record, dir, Arc::clone(&log), identity, offline)
        .with_request_timeout(request_timeout);
    let outcome = Box::pin(run(
        &mut live,
        &TakerPolicy::default(),
        &mut position,
        &options,
    ))
    .await?;
    let text = match outcome {
        Outcome::Completed => "completed",
        Outcome::Stopped => "stopped",
        Outcome::Waiting => "waiting",
        Outcome::NeedsMaker => "needs-maker",
    };
    // RVW-23: the exit code says what the outcome means for the funds.
    let standing = live.standing(&position, outcome);
    let code = standing.exit_code();
    let mut report = live.report(&position);
    report["outcome"] = json!(text);
    report["standing"] = json!(standing.name());
    report["refund"] = returned(&live, &wallet);
    if matches!(outcome, Outcome::Waiting | Outcome::NeedsMaker) {
        report["waiting_for"] = json!(waiting_for(&live, &position, offline));
        report["next"] = json!("do what waiting_for says, then run resume with the same options");
    }
    if outcome == Outcome::Stopped {
        report["next"] =
            json!("run resume to continue, or resume --cancel-refund to take the refund path");
    }
    Ok((code, report))
}

/// Starts a swap after moving a finished or never-started one aside.
pub async fn begin(
    env: &mut Environment,
    wallet: &Wallet,
    data_dir: &Path,
    dir: &SwapDir,
    log: &Log,
    request: &SwapRequest,
) -> Result<
    (
        eigenswap_core::machine::SwapRecord,
        NetworkIdentity,
        Position,
    ),
    HarnessError,
> {
    if dir.exists() && !dir.has_record() {
        // A directory without a record: setup never committed, so nothing
        // was broadcast (SET-72).
        log.info(format!(
            "archived a setup that never committed to {}",
            dir.archive(data_dir, "setup-not-committed")?.display()
        ));
    } else if dir.exists() {
        // RVW-21: a stored swap that cannot be read is a hard stop that
        // names the cause; it is never archived or replaced.
        match load(dir) {
            Ok((_, _, position)) if !position.state.is_terminal() => {
                return Err(HarnessError::Refused(format!(
                    "an unfinished swap is stored (state {}); run resume, or resume --cancel-refund",
                    state_name(&position.state)
                )));
            }
            Ok((record, _, position)) => {
                let label = format!(
                    "{:?}-{}",
                    record.swap_id(),
                    kebab(&state_name(&position.state))
                );
                log.info(format!(
                    "archived the finished swap to {}",
                    dir.archive(data_dir, &label)?.display()
                ));
            }
            Err(error) => return Err(error),
        }
    }
    let mut registry = FileRegistry::in_data_dir(data_dir);
    match Box::pin(swap::start(env, wallet, dir, &mut registry, log, request)).await {
        Ok(started) => Ok(started),
        Err(error) => {
            // Only an attempt that never wrote a record is set aside.
            if dir.exists() && !dir.has_record() {
                let _ = dir.archive(data_dir, "setup-not-committed");
            }
            Err(error)
        }
    }
}

/// Loads the stored swap: record, identity and last durable state.
pub fn load(
    dir: &SwapDir,
) -> Result<
    (
        eigenswap_core::machine::SwapRecord,
        NetworkIdentity,
        Position,
    ),
    HarnessError,
> {
    if !dir.exists() {
        return Err(HarnessError::Refused(
            "no swap is stored in this data directory; run swap first".into(),
        ));
    }
    let record = dir.read_record()?;
    let (state, progress) = dir
        .last_state(&record)?
        .ok_or_else(|| HarnessError::Refused("the stored swap has no state entry".into()))?;
    crate::store::CheckpointJournal::open(dir, &record, &state, &progress, false)?;
    let identity_path = dir.path("identity.key");
    let identity = std::fs::read_to_string(&identity_path)
        .ok()
        .and_then(|text| hex::decode(text.trim()))
        .and_then(|bytes| NetworkIdentity::from_stored_secret(&bytes).ok())
        .ok_or_else(|| {
            HarnessError::Refused(format!("{} is missing or invalid", identity_path.display()))
        })?;
    Ok((record, identity, Position { state, progress }))
}

async fn status(
    arguments: &Arguments,
    data_dir: &Path,
    log: Arc<Log>,
) -> Result<(u8, Value), HarnessError> {
    let endpoints = endpoints(arguments, data_dir)?;
    let mut env = Environment::open_for_resume(endpoints).await?;
    await_tip(&mut env, arguments, &log).await?;
    let wallet = load_wallet(data_dir)?;
    let wallet_view = wallet_json(&mut env, &wallet).await?;
    let dir = SwapDir::in_data_dir(data_dir);
    if !dir.exists() {
        return Ok((0, json!({"swap": null, "wallet": wallet_view})));
    }
    let (record, identity, position) = load(&dir)?;
    let entries = dir.state_count()?;
    let meta = read_json(&dir.path("meta.json")).unwrap_or(Value::Null);
    let profile = *record.profile();
    let mut live = Live::new(env, record, dir, log, identity, true);
    // Observation only: nothing is stepped, written or broadcast.
    let observed = live.observe_only(&position).await;
    let mut report = live.report(&position);
    report["state_log_entries"] = json!(entries);
    report["meta"] = meta;
    report["timelocks"] = json!({"cancel": profile.cancel_timelock, "punish": profile.punish_timelock, "reclaim": profile.reclaim_timelock});
    report["waiting_for"] = json!(waiting_for(&live, &position, false));
    report["refund"] = returned(&live, &wallet);
    // RVW-23: what the swap's standing is now, as `resume` would name it;
    // `status` itself exits 0, or 4 when the sources cannot be read.
    let now = if position.state.is_terminal() {
        Outcome::Completed
    } else {
        Outcome::Waiting
    };
    report["standing"] = json!(live.standing(&position, now).name());
    // RVW-23: unreadable sources are not an ordinary answer.
    let code = if observed.is_err() { 4 } else { 0 };
    Ok((code, json!({"swap": report, "wallet": wallet_view})))
}

/// Runs one command. Returns the exit code and the JSON object to print.
pub async fn execute(arguments: &[String]) -> (u8, Value) {
    execute_with_route(arguments, Caller::Cli, None).await
}

/// Run from Desktop with its active Tor listener. An unavailable listener keeps
/// onion orders offline while allowing their independent chain recovery actions.
pub async fn execute_desktop(arguments: &[String], proxy: Option<Loopback>) -> (u8, Value) {
    execute_with_route(arguments, Caller::Desktop { tor: proxy }, None).await
}

/// Run an approved order with the unlocked wallet's purpose-bound signer.
pub async fn execute_desktop_signed(
    arguments: &[String],
    proxy: Option<Loopback>,
    signer: Arc<dyn crate::wallet::DesktopFundingSigner>,
) -> (u8, Value) {
    execute_with_route(arguments, Caller::Desktop { tor: proxy }, Some(signer)).await
}

async fn execute_with_route(
    arguments: &[String],
    caller: Caller,
    signer: Option<Arc<dyn crate::wallet::DesktopFundingSigner>>,
) -> (u8, Value) {
    let mut parsed = match Arguments::parse(arguments) {
        Ok(parsed) => parsed,
        Err(error) => {
            return (
                error.exit_code(),
                json!({"ok": false, "exit_code": error.exit_code(), "error": error.to_string()}),
            )
        }
    };
    parsed.caller = caller;
    parsed.signer = signer;
    let data_dir = parsed.data_dir().ok();
    let log = Arc::new(Log::new(
        data_dir.as_deref().filter(|dir| dir.is_dir()),
        parsed.flag("--debug-secrets"),
    ));
    log.info(format!(
        "command {} (version {})",
        parsed.command,
        env!("CARGO_PKG_VERSION")
    ));
    let outcome = Box::pin(async {
        let data_dir = parsed.data_dir()?;
        // RVW-22: one process at a time drives a data directory, for as long
        // as the command runs. Commands that only read take no lock.
        let _lock = match parsed.command.as_str() {
            // `init` locks inside, after the regtest guard has run and the
            // directory exists.
            "swap" | "resume" | "archive" => {
                if data_dir.is_dir() {
                    Some(DataDirLock::acquire(&data_dir)?)
                } else {
                    None
                }
            }
            _ => None,
        };
        match parsed.command.as_str() {
            "init" => init(&parsed, &data_dir, &log).await,
            "balance" => {
                let mut env = Environment::open(endpoints(&parsed, &data_dir)?).await?;
                await_tip(&mut env, &parsed, &log).await?;
                Ok((0, wallet_json(&mut env, &load_wallet(&data_dir)?).await?))
            }
            "quote" => {
                let env = Environment::open(endpoints(&parsed, &data_dir)?).await?;
                let client = swap::dial(&env, &NetworkIdentity::generate()).await?;
                let mut client = match parsed.number("--request-timeout-secs")? {
                    Some(seconds) => client.with_request_timeout(Duration::from_secs(seconds)),
                    None => client,
                };
                let received = client.quote().await;
                // The stream and the connection are closed either way.
                client.close().await;
                let received = received.map_err(|error| swap::silent_maker("quote", error))?;
                Ok((0, swap::quote_json(&received)))
            }
            "swap" => Box::pin(drive(&parsed, &data_dir, Arc::clone(&log), true)).await,
            "resume" => Box::pin(drive(&parsed, &data_dir, Arc::clone(&log), false)).await,
            "status" => Box::pin(status(&parsed, &data_dir, Arc::clone(&log))).await,
            "archive" => {
                // The guard first, as for every command.
                Environment::open(endpoints(&parsed, &data_dir)?).await?;
                let dir = SwapDir::in_data_dir(&data_dir);
                // RVW-21: only a directory without a record is a setup
                // that never committed; a record that cannot be read is a
                // hard stop, not something to move aside.
                let (label, state) = if dir.exists() && !dir.has_record() {
                    ("setup-not-committed".to_owned(), None)
                } else {
                    let (record, _, position) = load(&dir)?;
                    let state = state_name(&position.state);
                    // RVW-23: an unfinished swap that is archived is no longer
                    // driven, timelocks included. Only on explicit request.
                    if !position.state.is_terminal() && !parsed.flag("--unfinished") {
                        return Err(HarnessError::Refused(format!(
                            "the stored swap is unfinished ({state}); archiving it stops all driving, refunds included. Finish it with resume, or pass --unfinished to archive it anyway"
                        )));
                    }
                    (
                        format!("{}-{}", hex::encode(record.swap_id().as_bytes()), kebab(&state)),
                        Some((state, position.state.is_terminal())),
                    )
                };
                let target = dir.archive(&data_dir, &label)?;
                log.info(format!("archived the stored swap to {}", target.display()));
                Ok((
                    0,
                    json!({
                        "archived_to": target.display().to_string(),
                        "state": state.as_ref().map(|(name, _)| name),
                        "was_finished": state.as_ref().map(|(_, terminal)| terminal),
                        "note": "an unfinished swap that is archived is no longer driven: its coins stay where they are",
                    }),
                ))
            }
            other => Err(HarnessError::Usage(format!(
                "unknown command {other}\n\n{USAGE}"
            ))),
        }
    })
    .await;
    match outcome {
        Ok((code, mut value)) => {
            value["command"] = json!(parsed.command);
            value["ok"] = json!(code == 0);
            value["exit_code"] = json!(code);
            (code, value)
        }
        Err(error) => {
            log.warn(format!("command failed: {error}"));
            (
                error.exit_code(),
                json!({
                    "command": parsed.command, "ok": false, "exit_code": error.exit_code(),
                    "error": error.to_string(),
                    "regtest_guard_refusal": matches!(&error, HarnessError::Guard(refusal) if refusal.exit_code() == 3),
                    // Exit 2 is a wait in every case, a busy data directory included.
                    "outcome": if error.exit_code() == 2 { "waiting" } else { "failed" },
                }),
            )
        }
    }
}
