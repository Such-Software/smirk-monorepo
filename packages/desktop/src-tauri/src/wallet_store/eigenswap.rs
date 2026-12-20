//! Read-only trade inspection and insert-only restore of authenticated archives.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use eigenswap_core::{checkpoint, keys::SwapId, trade_view::TradeView};
use sha2::{Digest, Sha256};

pub(super) const PREFIX: &str = "smirk.eigenswap.recovered.v1.";
const LIST: u8 = 0;
const READ: u8 = 1;
const RESTORE: u8 = 2;
const VERIFY: u8 = 3;
const ARM_LOCK: u8 = 5;
const BEGIN_RELAY: u8 = 6;
const ACCEPT_RELAY: u8 = 7;

// The funding wallet supplies its exact wire and refund script. The encrypted
// setup record contains the native engine's signed cancel/refund graph.
fn arm_lock(
    store: &WalletStore,
    wallet: &[u8; 32],
    id: &SwapId,
    key: &[u8; 32],
    payload: &[u8],
) -> Result<Value> {
    use eigenswap_core::{machine::State, params::SwapNetwork};
    const HEADER: usize = 1 + 22 + 4;
    if payload.len() < HEADER {
        return Err(refused());
    }
    let network = match payload[0] {
        0 => SwapNetwork::Mainnet,
        1 => SwapNetwork::Testnet,
        2 => SwapNetwork::Regtest,
        _ => return Err(refused()),
    };
    let refund_script = &payload[1..23];
    if !refund_script.starts_with(&[0, 20]) {
        return Err(refused());
    }
    let len = u32::from_be_bytes(payload[23..27].try_into().map_err(|_| refused())?) as usize;
    if len == 0 || len > 64000 {
        return Err(refused());
    }
    let wire = payload.get(HEADER..HEADER + len).ok_or_else(refused)?;
    let rest = payload.get(HEADER + len..).ok_or_else(refused)?;
    let payout_len = usize::from(*rest.first().ok_or_else(refused)?);
    if payout_len == 0 || payout_len > 128 {
        return Err(refused());
    }
    let payout = std::str::from_utf8(rest.get(1..1 + payout_len).ok_or_else(refused)?)
        .map_err(|_| refused())?;
    let rest = rest.get(1 + payout_len..).ok_or_else(refused)?;
    let context_len = u16::from_be_bytes(
        rest.get(..2)
            .ok_or_else(refused)?
            .try_into()
            .map_err(|_| refused())?,
    ) as usize;
    if context_len > checkpoint::MAX_CONTEXT {
        return Err(refused());
    }
    let sealed_context = rest.get(2..2 + context_len).ok_or_else(refused)?;
    let archive = rest.get(2 + context_len..).ok_or_else(refused)?;
    let (record, position, _) =
        checkpoint::open(wallet, id, key, archive).map_err(|_| refused())?;
    let context = checkpoint::open_context(key, archive, record.profile().monero, sealed_context)
        .map_err(|_| refused())?;
    if context.payout != payout {
        return Err(fail("eigenswap-funding-record-mismatch"));
    }
    let refund = record.signed_refund().map_err(|_| refused())?.1;
    if record.profile().network != network
        || !matches!(
            position,
            State::LockSigned {
                broadcast_started: false
            }
        )
        || record.signed_lock().serialize() != wire
        || refund.outputs.first().map(|o| o.script_pubkey.as_slice()) != Some(refund_script)
        || record.signed_cancel().is_err()
    {
        return Err(fail("eigenswap-funding-record-mismatch"));
    }
    retain_setup(store, wallet, id, key, archive, sealed_context, true)?;
    Ok(
        serde_json::json!({"swap_id":hex::encode(id.as_bytes()),"txid":record.signed_lock().txid().to_string()}),
    )
}

// Preserve the sealed record on the native side even when the renderer
// disappears after Commit. This is inspection only. BEGIN_RELAY still
// requires the independently checked wire and the approved publication window.
pub(crate) fn retain_setup(
    store: &WalletStore,
    wallet: &[u8; 32],
    id: &SwapId,
    key: &[u8; 32],
    archive: &[u8],
    sealed_context: &[u8],
    wire_checked: bool,
) -> Result<()> {
    let fp = hex::encode(wallet);
    let name = format!(
        "{PREFIX}{fp}.{}.{}",
        hex::encode(id.as_bytes()),
        hex::encode(Sha256::digest(key))
    );
    let mut state = store.locked()?;
    state.current()?;
    if state
        .values
        .get(HEADER_KEY)
        .and_then(|v| v.get("fingerprint"))
        .and_then(Value::as_str)
        != Some(fp.as_str())
    {
        return Err(fail("eigenswap-wallet-changed"));
    }
    if state.values.contains_key(&format!("{name}.live"))
        || state.values.contains_key(&format!("{name}.execution"))
    {
        return Err(fail("eigenswap-checkpoint-already-present"));
    }
    let encoded = STANDARD.encode(archive);
    let context_name = format!("{name}.context");
    let encoded_context = STANDARD.encode(sealed_context);
    let check_name = format!("{name}.wire_checked");
    if let Some(previous) = state.values.get(&name) {
        if previous.as_str() != Some(encoded.as_str())
            || state.values.get(&context_name).and_then(Value::as_str) != Some(&encoded_context)
        {
            return Err(fail("eigenswap-checkpoint-already-present"));
        }
        if wire_checked && state.values.get(&check_name) != Some(&Value::Bool(true)) {
            WalletStore::apply(
                &mut state,
                Mutation::Set {
                    items: Map::from_iter([(check_name.clone(), Value::Bool(true))]),
                },
            )?;
        }
    } else {
        WalletStore::apply(
            &mut state,
            Mutation::Set {
                items: Map::from_iter([
                    (check_name.clone(), Value::Bool(wire_checked)),
                    (name.clone(), Value::String(encoded.clone())),
                    (context_name.clone(), Value::String(encoded_context.clone())),
                ]),
            },
        )?;
    }
    state.current()?;
    if (wire_checked && state.values.get(&check_name) != Some(&Value::Bool(true)))
        || state.values.get(&name).and_then(Value::as_str) != Some(encoded.as_str())
        || state.values.get(&context_name).and_then(Value::as_str) != Some(encoded_context.as_str())
    {
        return Err(fail("eigenswap-checkpoint-missing"));
    }
    Ok(())
}

// Keep the original reviewed archive immutable. The active archive and its resealed
// transport context advance together under the same wallet store lock.
fn record_relay(store: &WalletStore, op: u8, bytes: &[u8], now: u64) -> Result<Value> {
    use eigenswap_core::machine::{self, Event, State as SwapState, TakerPolicy};
    if bytes.len() != 112 {
        return Err(refused());
    }
    let wallet: &[u8; 32] = bytes[..32].try_into().map_err(|_| refused())?;
    let id = SwapId::from_bytes(bytes[32..48].try_into().map_err(|_| refused())?);
    let key: &[u8; 32] = bytes[48..80].try_into().map_err(|_| refused())?;
    let fp = hex::encode(wallet);
    let name = format!(
        "{PREFIX}{fp}.{}.{}",
        hex::encode(id.as_bytes()),
        hex::encode(Sha256::digest(key))
    );
    let current = format!("{name}.execution");
    let mut store_state = store.locked()?;
    store_state.current()?;
    if store_state
        .values
        .get(HEADER_KEY)
        .and_then(|h| h["fingerprint"].as_str())
        != Some(fp.as_str())
        || store_state.values.contains_key(&format!("{name}.live"))
    {
        return Err(fail("eigenswap-wallet-changed"));
    }
    if op == BEGIN_RELAY
        && store_state.values.get(&format!("{name}.wire_checked")) != Some(&Value::Bool(true))
    {
        return Err(fail("eigenswap-funding-record-mismatch"));
    }
    let advanced = store_state.values.get(&current);
    if advanced.is_some_and(|entry| entry["restored"] == true) {
        // Imported execution is driven only by resume and fresh chain evidence.
        return Err(fail("eigenswap-relay-state-mismatch"));
    }
    let archive = advanced
        .map(|v| &v["archive"])
        .or_else(|| store_state.values.get(&name))
        .and_then(Value::as_str)
        .ok_or_else(refused)?;
    let context = advanced
        .map(|v| &v["context"])
        .or_else(|| store_state.values.get(&format!("{name}.context")))
        .and_then(Value::as_str)
        .ok_or_else(refused)?;
    if archive.len() > checkpoint::MAX_ARCHIVE.div_ceil(3) * 4
        || context.len() > checkpoint::MAX_CONTEXT.div_ceil(3) * 4
    {
        return Err(refused());
    }
    let archive = STANDARD.decode(archive).map_err(|_| refused())?;
    let context = STANDARD.decode(context).map_err(|_| refused())?;
    let (record, position, progress) =
        checkpoint::open(wallet, &id, key, &archive).map_err(|_| refused())?;
    let ctx = checkpoint::open_context(key, &archive, record.profile().monero, &context)
        .map_err(|_| refused())?;
    let txid = record.signed_lock().txid().to_string();
    if hex::encode(&bytes[80..]) != txid {
        return Err(fail("eigenswap-funding-record-mismatch"));
    }
    let receipt = serde_json::json!({"txid":txid,"operation":op});
    let next = match (op, &position) {
        (
            BEGIN_RELAY,
            SwapState::LockSigned {
                broadcast_started: false,
            },
        ) if now <= record.publish_deadline_secs() => SwapState::LockSigned {
            broadcast_started: true,
        },
        (
            BEGIN_RELAY,
            SwapState::LockSigned {
                broadcast_started: true,
            },
        ) => return Err(fail("eigenswap-relay-already-started")),
        (
            ACCEPT_RELAY,
            SwapState::LockSigned {
                broadcast_started: true,
            },
        ) => machine::step(
            &record,
            &TakerPolicy::default(),
            &progress,
            &position,
            &Event::LockBroadcastAccepted,
        )
        .next_state()
        .clone(),
        (ACCEPT_RELAY, SwapState::BtcLocked) => return Ok(receipt),
        _ => return Err(fail("eigenswap-relay-state-mismatch")),
    };
    let archive = checkpoint::seal(wallet, key, &record, &next, &progress, &mut OsRng)
        .map_err(|_| refused())?;
    let context =
        checkpoint::seal_context(key, &archive, record.profile().monero, &ctx, &mut OsRng)
            .map_err(|_| refused())?;
    let entry =
        serde_json::json!({"archive":STANDARD.encode(archive),"context":STANDARD.encode(context)});
    execution_backup::commit(store_state, &current, wallet, &id, key, &entry, None)?;
    Ok(receipt)
}

/// A temporary store read error is distinct from replacing the wallet profile.
#[cfg(feature = "private-transport")]
pub(crate) fn monitor_wallet_current(store: &WalletStore, wallet: &[u8; 32]) -> Result<bool> {
    let mut state = store.locked()?;
    state.current()?;
    Ok(state.values.get(HEADER_KEY).and_then(|v| v["fingerprint"].as_str())
        == Some(hex::encode(wallet).as_str()))
}

/// Durable one-use setup identifiers survive abandoned network handshakes.
#[cfg(feature = "private-transport")]
pub(crate) fn reserve_setup_id(
    store: &WalletStore,
    wallet: &[u8; 32],
    id: SwapId,
) -> std::result::Result<eigenswap_core::setup::ReservedSwapId, String> {
    use eigenswap_core::setup::{RegistryAnswer, ReservedSwapId, SwapIdRegistry};
    struct Registry<'a> {
        store: &'a WalletStore,
        fingerprint: String,
    }
    impl SwapIdRegistry for Registry<'_> {
        type Error = Failure;
        fn record(&mut self, id: &SwapId) -> super::Result<RegistryAnswer> {
            let mut state = self.store.locked()?;
            state.current()?;
            if state
                .values
                .get(HEADER_KEY)
                .and_then(|v| v["fingerprint"].as_str())
                != Some(self.fingerprint.as_str())
            {
                return Err(fail("eigenswap-wallet-changed"));
            }
            let slot = format!(
                "smirk.eigenswap.setup.v1.{}.{}",
                self.fingerprint,
                hex::encode(id.as_bytes())
            );
            if state.values.contains_key(&slot) {
                return Ok(RegistryAnswer::SeenBefore);
            }
            WalletStore::apply(
                &mut state,
                Mutation::Set {
                    items: Map::from_iter([(slot.clone(), Value::Bool(true))]),
                },
            )?;
            state.current()?;
            if state.values.get(&slot) != Some(&Value::Bool(true)) {
                return Err(fail("eigenswap-setup-id-missing"));
            }
            Ok(RegistryAnswer::RecordedNew)
        }
    }
    ReservedSwapId::reserve(
        &mut Registry {
            store,
            fingerprint: hex::encode(wallet),
        },
        id,
    )
    .map_err(|_| "eigenswap-setup-id-unavailable".to_string())
}

fn refused() -> Failure {
    fail("eigenswap-checkpoint-invalid")
}

/// The renderer supplies neither a filesystem path nor a storage key name.
/// A wallet recovered with a different derived key has a disjoint slot.
pub(super) fn checkpoint_command(store: &WalletStore, request: &[u8]) -> Result<Value> {
    checkpoint_with_source(store, request, None)
}

fn checkpoint_with_source(
    store: &WalletStore,
    request: &[u8],
    live_source: Option<&Path>,
) -> Result<Value> {
    let (op, bytes) = request.split_first().ok_or_else(refused)?;
    let wallet: &[u8; 32] = bytes
        .get(..32)
        .ok_or_else(refused)?
        .try_into()
        .map_err(|_| refused())?;
    if matches!(*op, BEGIN_RELAY | ACCEPT_RELAY) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| refused())?
            .as_secs();
        return record_relay(store, *op, bytes, now);
    }
    if *op == ARM_LOCK {
        if bytes.len() < 80
            || bytes.len()
                > 80 + 27 + 64000 + 131 + checkpoint::MAX_CONTEXT + checkpoint::MAX_ARCHIVE
        {
            return Err(refused());
        }
        let id = SwapId::from_bytes(bytes[32..48].try_into().map_err(|_| refused())?);
        return arm_lock(
            store,
            wallet,
            &id,
            bytes[48..80].try_into().map_err(|_| refused())?,
            &bytes[80..],
        );
    }
    let fp = hex::encode(wallet);
    let prefix = format!("{PREFIX}{fp}.");
    let mut state = store.locked()?;
    state.current()?;
    if state
        .values
        .get(HEADER_KEY)
        .and_then(|v| v.get("fingerprint"))
        .and_then(Value::as_str)
        != Some(&fp)
    {
        return Err(fail("eigenswap-wallet-changed"));
    }
    if *op == LIST && bytes.len() == 32 {
        let ids: std::collections::BTreeSet<_> = state
            .values
            .keys()
            .filter_map(|k| k.strip_prefix(&prefix)?.split_once('.').map(|(id, _)| id))
            .collect();
        return serde_json::to_value(ids).map_err(|_| refused());
    }

    #[cfg(all(unix, feature = "eigen-regtest"))]
    let capture = *op == 4 && live_source.is_some();
    #[cfg(not(all(unix, feature = "eigen-regtest")))]
    let capture = {
        let _ = live_source;
        false
    };
    if (!matches!(*op, READ | RESTORE | VERIFY) && !capture)
        || bytes.len() < 80
        || bytes.len() > 80 + portable::MAX_EXECUTION_BACKUP
    {
        return Err(refused());
    }
    let id = SwapId::from_bytes(bytes[32..48].try_into().map_err(|_| refused())?);
    let key: &[u8; 32] = bytes[48..80].try_into().map_err(|_| refused())?;
    let name = format!(
        "{prefix}{}.{}",
        hex::encode(id.as_bytes()),
        hex::encode(Sha256::digest(key))
    );
    let rest = &bytes[80..];
    let live_name = format!("{name}.live");
    #[cfg(all(unix, feature = "eigen-regtest"))]
    if capture {
        if !rest.is_empty() {
            return Err(refused());
        }
        let dir = live_source.ok_or_else(refused)?;
        let (live, public) =
            capture_private_order(dir, &fp, wallet, &id, key, state.values.get(&live_name))?;
        if let Some(value) = live {
            #[cfg(target_os = "macos")]
            let copy = state.folder.clone().map(|folder| {
                (
                    folder,
                    value["archive"]
                        .as_str()
                        .and_then(|v| STANDARD.decode(v).ok()),
                )
            });
            WalletStore::apply(
                &mut state,
                Mutation::Set {
                    items: Map::from_iter([(live_name, value)]),
                },
            )?;
            state.current()?;
            #[cfg(target_os = "macos")]
            if let Some((folder, Some(bytes))) = copy {
                drop(state);
                folder.copy_one(&bytes);
            }
        }
        return Ok(public);
    }
    let saved;
    let portable = if matches!(*op, RESTORE | VERIFY) && rest.starts_with(b"SMIRKEI2") {
        Some(portable::open_execution_backup(wallet, &id, key, rest).map_err(|_| refused())?)
    } else {
        None
    };
    let archive = if *op == READ {
        if !rest.is_empty() {
            return Err(refused());
        }
        let encoded = state
            .values
            .get(&live_name)
            .or_else(|| state.values.get(&format!("{name}.execution")))
            .map(|v| &v["archive"])
            .or_else(|| state.values.get(&name))
            .and_then(Value::as_str)
            .ok_or_else(|| fail("eigenswap-checkpoint-missing"))?;
        if encoded.len() > checkpoint::MAX_ARCHIVE.div_ceil(3) * 4 {
            return Err(refused());
        }
        saved = STANDARD.decode(encoded).map_err(|_| refused())?;
        &saved
    } else if let Some(data) = &portable {
        &data.archive
    } else {
        rest
    };
    let (record, position, _) =
        checkpoint::open(wallet, &id, key, archive).map_err(|_| refused())?;
    let mut public =
        serde_json::to_value(TradeView::from_record(&record, &position)).map_err(|_| refused())?;
    if portable.is_some() || (*op == READ && !state.values.contains_key(&live_name)) {
        let active = state.values.get(&format!("{name}.execution"));
        if portable.is_some() || active.is_some() {
            public["ordinary_execution"] = Value::Bool(true);
            if portable.is_some() || active.is_some_and(|entry| entry["restored"] == true) {
                public["restored_execution"] = Value::Bool(true);
            }
        }
        let sealed = if let Some(data) = &portable {
            Some(data.context.clone())
        } else if let Some(stored) = active
            .map(|v| &v["context"])
            .or_else(|| state.values.get(&format!("{name}.context")))
        {
            let encoded = stored
                .as_str()
                .filter(|v| v.len() <= checkpoint::MAX_CONTEXT.div_ceil(3) * 4)
                .ok_or_else(refused)?;
            Some(STANDARD.decode(encoded).map_err(|_| refused())?)
        } else {
            None
        };
        if let Some(sealed) = sealed {
            let context = checkpoint::open_context(key, archive, record.profile().monero, &sealed)
                .map_err(|_| refused())?;
            let graph = record.graph();
            let spends: Vec<_> = graph.templates().iter().map(|template| {
                let input = template.spends();
                serde_json::json!({"kind":format!("{:?}",template.kind()),"txid":template.txid().to_string(),
                    "fundingTxid":input.txid.to_string(),"vout":input.vout})
            }).collect();
            public["funding_recovery"] = serde_json::json!({"payout":context.payout,"txid":record.signed_lock().txid().to_string(),
                "network":record.profile().bitcoin_wire_name, "script":hex::encode(graph.shared().script_pubkey()),"spends":spends});
        }
    }
    if *op == RESTORE {
        if let Some(data) = &portable {
            execution_backup::restore(state, &name, rest, data, wallet, &id)?;
            return Ok(public);
        }
        if state.values.contains_key(&format!("{name}.execution")) {
            return Err(fail("eigenswap-checkpoint-already-present"));
        }
        if let Some(live) = state.values.get(&live_name) {
            if live["archive"].as_str() != Some(STANDARD.encode(archive).as_str()) {
                return Err(fail("eigenswap-checkpoint-already-present"));
            }
            return Ok(public);
        }
        let value = Value::String(STANDARD.encode(archive));
        match state.values.get(&name) {
            Some(prior) if prior == &value => {}
            Some(_) => return Err(fail("eigenswap-checkpoint-already-present")),
            None => {
                WalletStore::apply(
                    &mut state,
                    Mutation::Set {
                        items: Map::from_iter([(name, value)]),
                    },
                )?;
                state.current()?;
            }
        }
    }
    #[cfg(target_os = "macos")]
    if *op == RESTORE {
        let folder = state.folder.clone();
        drop(state);
        if let Some(folder) = folder {
            folder.copy_one(archive);
        }
    }
    Ok(public)
}

/// Only private orders explicitly bound at approval may enter this wallet.
/// Preserve an imported archive independently of the execution-owned copy.
#[cfg(all(unix, feature = "eigen-regtest"))]
fn capture_private_order(
    dir: &Path,
    fingerprint: &str,
    wallet: &[u8; 32],
    id: &SwapId,
    key: &[u8; 32],
    prior: Option<&Value>,
) -> Result<(Option<Value>, Value)> {
    use eigenswap_regtest::{commands, store as execution};
    let _owner =
        execution::DataDirLock::acquire(dir).map_err(|_| fail("eigenswap-checkpoint-busy"))?;
    let binding = execution::read_json(&dir.join("recovery-wallet.json")).map_err(|_| refused())?;
    let commitment = hex::encode(Sha256::digest(key));
    if binding.get("fingerprint").and_then(Value::as_str) != Some(fingerprint)
        || binding["commitments"]
            .get(hex::encode(id.as_bytes()))
            .and_then(Value::as_str)
            != Some(commitment.as_str())
    {
        return Err(refused());
    }
    let swap = execution::SwapDir::in_data_dir(dir);
    let (record, _, position) = commands::load(&swap).map_err(|_| refused())?;
    if record.swap_id() != id {
        return Err(refused());
    }
    let count = swap.authenticated_state_count().map_err(|_| refused())?;
    let public = serde_json::to_value(TradeView::from_record(&record, &position.state))
        .map_err(|_| refused())?;
    if let Some(previous) = prior {
        let n = previous["entries"]
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .ok_or_else(refused)?;
        let encoded = previous["archive"].as_str().ok_or_else(refused)?;
        if n > count || encoded.len() > checkpoint::MAX_ARCHIVE.div_ceil(3) * 4 {
            return Err(refused());
        }
        let archived = STANDARD.decode(encoded).map_err(|_| refused())?;
        let (old, old_state, old_progress) =
            checkpoint::open(wallet, id, key, &archived).map_err(|_| refused())?;
        if eigenswap_core::persist::encode_record(&old)
            != eigenswap_core::persist::encode_record(&record)
            || !swap
                .state_entry_matches(n, &old_state, &old_progress)
                .map_err(|_| refused())?
        {
            return Err(refused());
        }
        if n == count {
            return Ok((None, public));
        }
    }
    let archive = checkpoint::seal(
        wallet,
        key,
        &record,
        &position.state,
        &position.progress,
        &mut OsRng,
    )
    .map_err(|_| refused())?;
    checkpoint::open(wallet, id, key, &archive).map_err(|_| refused())?;
    Ok((
        Some(serde_json::json!({"entries":count,"archive":STANDARD.encode(archive)})),
        public,
    ))
}

/// Binary IPC carries an operation, wallet fingerprint and, for individual
/// records, a swap ID and dedicated key. Replies contain public fields only.
#[tauri::command(async)]
pub fn smirk_eigenswap_checkpoint(
    webview: tauri::Webview,
    state: tauri::State<'_, Arc<WalletStore>>,
    request: tauri::ipc::Request<'_>,
) -> Result<Value> {
    caller(&webview)?;
    state.current(
        &webview
            .app_handle()
            .path()
            .app_data_dir()
            .map_err(|_| fail("wallet-store-resolver"))?,
    )?;
    #[cfg(all(unix, feature = "eigen-regtest"))]
    if let tauri::ipc::InvokeBody::Raw(bytes) = request.body() {
        if bytes.first() == Some(&4) {
            let dir = webview
                .app_handle()
                .path()
                .app_local_data_dir()
                .map_err(|_| refused())?
                .join("eigen-private-chain");
            return checkpoint_with_source(&state, bytes, Some(&dir));
        }
    }
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => checkpoint_command(&state, bytes),
        _ => Err(refused()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const SYNTHETIC: &[u8] = include_bytes!(
        "../../../../../crates/eigenswap-core/tests/vectors/_codec/taker-checkpoint-v1.bin"
    );
    fn request(op: u8, archive: &[u8]) -> Vec<u8> {
        let mut req = vec![op];
        req.extend_from_slice(&SYNTHETIC[8..56]);
        let id = SwapId::from_bytes(SYNTHETIC[40..56].try_into().unwrap());
        let (_, key) = checkpoint::wallet_key(&[0x38; 64], &id);
        req.extend_from_slice(key.as_slice());
        req.extend_from_slice(archive);
        req
    }

    #[test]
    fn funding_receipt_requires_exact_wire_network_and_refund_and_survives_restart() {
        use eigenswap_core::{machine, params::SwapNetwork};
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().canonicalize().unwrap().join("wallet");
        let wallet: &[u8; 32] = SYNTHETIC[8..40].try_into().unwrap();
        let id = SwapId::from_bytes(SYNTHETIC[40..56].try_into().unwrap());
        let (_, key) = checkpoint::wallet_key(&[0x38; 64], &id);
        let (record, _, _) = checkpoint::open(wallet, &id, &key, SYNTHETIC).unwrap();
        let next = machine::start();
        let archive = checkpoint::seal(
            wallet,
            &key,
            &record,
            next.next_state(),
            &next.next_progress(),
            &mut rand_core::OsRng,
        )
        .unwrap();
        let wire = record.signed_lock().serialize();
        let refund = record.signed_refund().unwrap().1;
        let mut payload = vec![match record.profile().network {
            SwapNetwork::Mainnet => 0,
            SwapNetwork::Testnet => 1,
            SwapNetwork::Regtest => 2,
        }];
        payload.extend_from_slice(&refund.outputs[0].script_pubkey);
        payload.extend_from_slice(&(wire.len() as u32).to_be_bytes());
        payload.extend_from_slice(&wire);
        let payout = record.joint_keys().lock_address(record.profile().monero);
        let context = checkpoint::ExecutionContext {
            payout: payout.clone(),
            transport_secret: [0x42; 32].into(),
        };
        let sealed_context = checkpoint::seal_context(
            &key,
            &archive,
            record.profile().monero,
            &context,
            &mut rand_core::OsRng,
        )
        .unwrap();
        payload.push(payout.len() as u8);
        payload.extend_from_slice(payout.as_bytes());
        payload.extend_from_slice(&(sealed_context.len() as u16).to_be_bytes());
        payload.extend_from_slice(&sealed_context);
        payload.extend_from_slice(&archive);
        let store = WalletStore::open(&path, false).unwrap();
        store
            .mutate(Mutation::Set {
                items: Map::from_iter([(
                    HEADER_KEY.into(),
                    serde_json::json!({"fingerprint":hex::encode(wallet)}),
                )]),
            })
            .unwrap();
        for offset in [
            0,
            3,
            27 + wire.len() - 5,
            28 + wire.len(),
            30 + wire.len() + payout.len() + 40,
        ] {
            let mut altered = payload.clone();
            altered[offset] ^= 1;
            assert!(checkpoint_command(&store, &request(ARM_LOCK, &altered)).is_err());
        }
        // Simulate a lost IPC reply between successful setup and ARM_LOCK.
        retain_setup(&store, wallet, &id, &key, &archive, &sealed_context, false).unwrap();
        drop(store);
        let store = WalletStore::open(&path, false).unwrap();
        let pending = checkpoint_command(&store, &request(READ, &[])).unwrap();
        assert_eq!(
            pending["funding_recovery"]["txid"],
            record.signed_lock().txid().to_string()
        );
        assert!(pending["ordinary_execution"].is_null());
        let premature = request(
            BEGIN_RELAY,
            &hex::decode(record.signed_lock().txid().to_string()).unwrap(),
        );
        assert!(record_relay(&store, BEGIN_RELAY, &premature[1..], 0).is_err());
        assert!(
            retain_setup(&store, wallet, &id, &key, SYNTHETIC, &sealed_context, false).is_err()
        );
        let receipt = checkpoint_command(&store, &request(ARM_LOCK, &payload)).unwrap();
        assert_eq!(receipt["txid"], record.signed_lock().txid().to_string());
        drop(store);
        let reopened = WalletStore::open(&path, false).unwrap();
        let recovered = checkpoint_command(&reopened, &request(READ, &[])).unwrap();
        assert_eq!(recovered["funding_recovery"]["payout"], payout);
        assert_eq!(
            recovered["funding_recovery"]["script"],
            hex::encode(record.graph().shared().script_pubkey())
        );
        let targets = recovered["funding_recovery"]["spends"].as_array().unwrap();
        assert_eq!(targets.len(), record.graph().templates().len());
        for (target, template) in targets.iter().zip(record.graph().templates()) {
            assert_eq!(target["txid"], template.txid().to_string());
            assert_eq!(target["fundingTxid"], template.spends().txid.to_string());
            assert_eq!(target["vout"], template.spends().vout);
        }
        let guard = reopened.locked().unwrap();
        let stored = guard
            .values
            .iter()
            .find(|(name, _)| name.ends_with(".context"))
            .unwrap()
            .1
            .as_str()
            .unwrap();
        let encrypted = STANDARD.decode(stored).unwrap();
        let restored =
            checkpoint::open_context(&key, &archive, record.profile().monero, &encrypted).unwrap();
        assert_eq!(
            restored.transport_secret.as_slice(),
            context.transport_secret.as_slice()
        );
        assert!(
            checkpoint::open_context(&key, SYNTHETIC, record.profile().monero, &encrypted).is_err()
        );
        drop(guard);
        assert_eq!(recovered["funding_recovery"]["txid"], receipt["txid"]);
        assert_eq!(
            checkpoint_command(&reopened, &request(ARM_LOCK, &payload)).unwrap(),
            receipt
        );
        assert_eq!(
            checkpoint_command(&reopened, &request(READ, &[])).unwrap()["swap_id"],
            hex::encode(id.as_bytes())
        );
        let actual = hex::decode(record.signed_lock().txid().to_string()).unwrap();
        let req = request(BEGIN_RELAY, &actual);
        assert!(record_relay(&reopened, ACCEPT_RELAY, &req[1..], 0).is_err());
        assert!(record_relay(
            &reopened,
            BEGIN_RELAY,
            &req[1..],
            record.publish_deadline_secs() + 1
        )
        .is_err());
        record_relay(
            &reopened,
            BEGIN_RELAY,
            &req[1..],
            record.publish_deadline_secs(),
        )
        .unwrap();
        drop(reopened);
        let reopened = WalletStore::open(&path, false).unwrap();
        assert!(record_relay(&reopened, BEGIN_RELAY, &req[1..], 0).is_err());
        {
            let state = reopened.locked().unwrap();
            let first = state
                .values
                .iter()
                .find(|(k, _)| k.ends_with(".execution.backup"))
                .unwrap()
                .1;
            let body = STANDARD.decode(first.as_str().unwrap()).unwrap();
            let data = portable::open_execution_backup(wallet, &id, &key, &body).unwrap();
            let (_, phase, _) = checkpoint::open(wallet, &id, &key, &data.archive).unwrap();
            assert!(matches!(
                phase,
                machine::State::LockSigned {
                    broadcast_started: true
                }
            ));
        }
        let mut foreign = req.clone();
        *foreign.last_mut().unwrap() ^= 1;
        assert!(record_relay(&reopened, ACCEPT_RELAY, &foreign[1..], 0).is_err());
        let ack = record_relay(&reopened, ACCEPT_RELAY, &req[1..], 0).unwrap();
        assert_eq!(
            record_relay(&reopened, ACCEPT_RELAY, &req[1..], 0).unwrap(),
            ack
        );
        drop(reopened);
        let reopened = WalletStore::open(&path, false).unwrap();
        let current = checkpoint_command(&reopened, &request(READ, &[])).unwrap();
        assert_eq!(current["stage"], "awaiting-maker-payment");
        assert_eq!(current["funding_recovery"]["payout"], payout);
        #[cfg(feature = "private-transport")]
        {
            use crate::wallet_store::eigen_execution::Execution;
            use eigenswap_core::driver::Journal;
            let store = reopened;
            let backup = || {
                let guard = store.locked().unwrap();
                let (_, value) = guard
                    .values
                    .iter()
                    .find(|(name, _)| name.ends_with(".execution.backup"))
                    .unwrap();
                STANDARD.decode(value.as_str().unwrap()).unwrap()
            };
            let original = backup();
            #[cfg(target_os = "macos")]
            let copies = tmp.path().join("copies");
            #[cfg(target_os = "macos")]
            backup_folder::attach_fixture(&store, &copies, &hex::encode(wallet));
            let (mut first, current) =
                Execution::open(store.clone(), *wallet, id, key.clone()).unwrap();
            let (mut stale, _) = Execution::open(store.clone(), *wallet, id, key.clone()).unwrap();
            let ring_scope = [19; 32];
            assert!(first.sweep_ring(&ring_scope, None).unwrap().is_none());
            let ring = first
                .sweep_ring(&ring_scope, Some(b"synthetic ring"))
                .unwrap()
                .unwrap();
            assert_eq!(ring.as_slice(), b"synthetic ring");
            assert!(first.sweep_ring(&ring_scope, Some(b"replacement")).is_err());
            assert_eq!(
                stale
                    .sweep_ring(&ring_scope, None)
                    .unwrap()
                    .unwrap()
                    .as_slice(),
                ring.as_slice()
            );
            first.persist(&current.state, &current.progress).unwrap();
            first
                .persist(
                    &eigenswap_core::machine::State::WaitCancel,
                    &current.progress,
                )
                .unwrap();
            assert!(stale.persist(&current.state, &current.progress).is_err());
            let (_, saved) = Execution::open(store.clone(), *wallet, id, key.clone()).unwrap();
            assert!(matches!(
                saved.state,
                eigenswap_core::machine::State::WaitCancel
            ));
            // Lose the entire profile. Import just the latest portable file into
            // a fresh wallet, then reopen the real execution without any backend.
            let latest = backup();
            assert_ne!(original, latest);
            #[cfg(target_os = "macos")]
            {
                let files: Vec<_> = std::fs::read_dir(copies)
                    .unwrap()
                    .map(|e| std::fs::read(e.unwrap().path()).unwrap())
                    .collect();
                assert_eq!(files.len(), 3); // first replay, pinned ring, then WaitCancel
                assert!(files.contains(&original) && files.contains(&latest));
                let retry = tmp.path().join("retry");
                backup_folder::attach_fixture(&store, &retry, &hex::encode(wallet));
                let files: Vec<_> = std::fs::read_dir(retry)
                    .unwrap()
                    .map(|e| std::fs::read(e.unwrap().path()).unwrap())
                    .collect();
                assert_eq!(files, vec![latest.clone()]);
            }
            drop(first);
            drop(stale);
            drop(store);
            let target = tmp.path().canonicalize().unwrap().join("replacement");
            let restored = WalletStore::open(&target, false).unwrap();
            restored
                .mutate(Mutation::Set {
                    items: Map::from_iter([(
                        HEADER_KEY.into(),
                        serde_json::json!({"fingerprint":hex::encode(wallet)}),
                    )]),
                })
                .unwrap();
            let before = restored.locked().unwrap().generation;
            let checked = checkpoint_command(&restored, &request(VERIFY, &latest)).unwrap();
            assert_eq!(checked["ordinary_execution"], true);
            assert_eq!(checked["restored_execution"], true);
            assert_eq!(checked["funding_recovery"]["payout"], payout);
            assert!(checkpoint_command(&restored, &request(READ, &[])).is_err());
            let mut bad = latest.clone();
            *bad.last_mut().unwrap() ^= 1;
            assert!(checkpoint_command(&restored, &request(RESTORE, &bad)).is_err());
            assert_eq!(restored.locked().unwrap().generation, before);
            for _ in 0..2 {
                assert_eq!(
                    checkpoint_command(&restored, &request(RESTORE, &latest)).unwrap(),
                    checked
                );
            }
            for stale in [&original[..], &archive[..]] {
                assert!(checkpoint_command(&restored, &request(RESTORE, stale)).is_err());
            }
            assert_eq!(restored.locked().unwrap().generation, before + 1);
            drop(restored);
            let restored = WalletStore::open(&target, false).unwrap();
            assert_eq!(
                checkpoint_command(&restored, &request(READ, &[])).unwrap(),
                checked
            );
            assert!(record_relay(&restored, BEGIN_RELAY, &req[1..], 0).is_err());
            let (live, pos) = Execution::open(restored, *wallet, id, key.clone()).unwrap();
            assert!(live.restored());
            assert!(matches!(
                pos.state,
                eigenswap_core::machine::State::WaitCancel
            ));
            assert_eq!(
                live.runtime_context().transport_secret.as_slice(),
                context.transport_secret.as_slice()
            );
            assert_eq!(
                live.sweep_ring(&ring_scope, None)
                    .unwrap()
                    .unwrap()
                    .as_slice(),
                ring.as_slice()
            );
            // Excess retained ring history must not strand an active swap or
            // advertise a stale portable backup as the current one.
            for scope in 20..=23 {
                live.sweep_ring(&[scope; 32], Some(b"extra fixture"))
                    .unwrap();
            }
            assert!(live.sweep_ring(&[23; 32], None).unwrap().is_some());
            drop(live);
            let reopened = WalletStore::open(&target, false).unwrap();
            assert!(reopened
                .locked()
                .unwrap()
                .values
                .iter()
                .any(|(k, v)| k.ends_with(".execution.backup") && v.is_null()));
            assert!(Execution::open(reopened, *wallet, id, key.clone()).is_ok());
        }
    }

    #[test]
    fn imported_checkpoint_survives_restart_and_conflicting_archives_cannot_replace_it() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().canonicalize().unwrap().join("profile");
        let fp = hex::encode(&SYNTHETIC[8..40]);
        let store = WalletStore::open(&path, false).unwrap();
        store
            .mutate(Mutation::Set {
                items: Map::from_iter([(HEADER_KEY.into(), serde_json::json!({"fingerprint":fp}))]),
            })
            .unwrap();
        let generation = store.locked().unwrap().generation;
        let preview = checkpoint_command(&store, &request(VERIFY, SYNTHETIC)).unwrap();
        assert_eq!(preview["stage"], "awaiting-maker-payment");
        assert!(checkpoint_command(&store, &request(VERIFY, &SYNTHETIC[..100])).is_err());
        assert_eq!(store.locked().unwrap().generation, generation);
        assert!(checkpoint_command(&store, &request(READ, &[])).is_err());
        let first = request(RESTORE, SYNTHETIC);
        let id = SwapId::from_bytes(SYNTHETIC[40..56].try_into().unwrap());
        let (wallet, key) = checkpoint::wallet_key(&[0x38; 64], &id);
        let (record, state, progress) = checkpoint::open(&wallet, &id, &key, SYNTHETIC).unwrap();
        let alternate =
            checkpoint::seal(&wallet, &key, &record, &state, &progress, &mut OsRng).unwrap();
        assert_ne!(SYNTHETIC, alternate);
        let competing = request(RESTORE, &alternate);
        let barrier = std::sync::Barrier::new(2);
        let submit = |input: &[u8]| {
            barrier.wait();
            checkpoint_command(&store, input)
        };
        let (a, b) = std::thread::scope(|s| {
            let a = s.spawn(|| submit(&first));
            let b = s.spawn(|| submit(&competing));
            (a.join().unwrap(), b.join().unwrap())
        });
        let (view, winner) = match (a, b) {
            (Ok(view), Err(e)) if e.cause == "eigenswap-checkpoint-already-present" => {
                (view, first)
            }
            (Err(e), Ok(view)) if e.cause == "eigenswap-checkpoint-already-present" => {
                (view, competing)
            }
            _ => panic!("exactly one distinct checkpoint can be imported"),
        };
        assert_eq!(view["stage"], "awaiting-maker-payment");
        let generation = store.locked().unwrap().generation;
        assert_eq!(checkpoint_command(&store, &winner).unwrap(), view);
        assert_eq!(store.locked().unwrap().generation, generation);
        let mut wrong_key = request(READ, &[]);
        wrong_key[49] ^= 1;
        assert_eq!(
            checkpoint_command(&store, &wrong_key).unwrap_err().cause,
            "eigenswap-checkpoint-missing"
        );
        assert!(checkpoint_command(&store, &winner[..winner.len() - 1]).is_err());
        drop(store);
        let reopened = WalletStore::open(&path, false).unwrap();
        assert_eq!(
            checkpoint_command(&reopened, &request(READ, &[])).unwrap(),
            view
        );
        let mut list = vec![LIST];
        list.extend_from_slice(&wallet);
        assert_eq!(
            checkpoint_command(&reopened, &list).unwrap(),
            serde_json::json!([hex::encode(id.as_bytes())])
        );
        let mut wrong_wallet = request(READ, &[]);
        wrong_wallet[1] ^= 1;
        assert_eq!(
            checkpoint_command(&reopened, &wrong_wallet)
                .unwrap_err()
                .cause,
            "eigenswap-wallet-changed"
        );
    }
}
