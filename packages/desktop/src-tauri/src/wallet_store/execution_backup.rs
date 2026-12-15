//! A portable copy of the same execution that the native driver can reopen.
//! The wallet commits the complete copy and execution together, before effects.
//! A folder grant is optional and never gives a file authority to start a trade.
use super::portable::ExecutionBackup;
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use eigenswap_core::{checkpoint, keys::SwapId};

fn invalid() -> Failure {
    fail("eigenswap-execution-backup-invalid")
}

fn decode(value: &Value, limit: usize) -> Result<Vec<u8>> {
    let s = value
        .as_str()
        .filter(|s| s.len() <= limit.div_ceil(3) * 4)
        .ok_or_else(invalid)?;
    let bytes = STANDARD.decode(s).map_err(|_| invalid())?;
    if bytes.len() > limit {
        return Err(invalid());
    }
    Ok(bytes)
}

// Use the native store as the source of pinned rings, including one about
// to be written. An old execution handle cannot remove a newer ring.
pub(super) fn commit(
    state: std::sync::MutexGuard<'_, State>,
    slot: &str,
    wallet: &[u8; 32],
    id: &SwapId,
    key: &[u8; 32],
    entry: &Value,
    new_ring: Option<([u8; 32], Vec<u8>)>,
) -> Result<()> {
    let prefix = format!("{slot}.ring.");
    let mut rings = Vec::new();
    for (name, value) in &state.values {
        if let Some(scope) = name.strip_prefix(&prefix) {
            let scope = hex::decode(scope)
                .map_err(|_| invalid())?
                .try_into()
                .map_err(|_| invalid())?;
            rings.push((scope, decode(value, portable::MAX_RING_WIRE)?));
        }
    }
    let mut items = Map::new();
    if let Some((scope, wire)) = new_ring {
        let name = format!("{prefix}{}", hex::encode(scope));
        if state.values.contains_key(&name) {
            return Err(invalid());
        }
        items.insert(name, Value::String(STANDARD.encode(&wire)));
        rings.push((scope, wire));
    }
    let data = ExecutionBackup {
        archive: decode(&entry["archive"], checkpoint::MAX_ARCHIVE)?,
        context: decode(&entry["context"], checkpoint::MAX_CONTEXT)?,
        rings,
    };
    let backup = portable::seal_execution_backup(wallet, id, key, &data, &mut OsRng);
    // Refuse the initial relay without a portable record. Once funds may be
    // locked, an optional copy must not block the durable local recovery path.
    // Invalidate the old copy on failure so a retry cannot export stale bytes.
    if backup.is_err() && !state.values.contains_key(slot) {
        return Err(invalid());
    }
    items.insert(slot.to_owned(), entry.clone());
    save(state, slot, items, backup.ok().as_deref())
}

fn save(
    mut state: std::sync::MutexGuard<'_, State>,
    slot: &str,
    mut items: Map<String, Value>,
    bytes: Option<&[u8]>,
) -> Result<()> {
    items.insert(
        format!("{slot}.backup"),
        bytes.map_or(Value::Null, |wire| Value::String(STANDARD.encode(wire))),
    );
    WalletStore::apply(
        &mut state,
        Mutation::Set {
            items: items.clone(),
        },
    )?;
    state.current()?;
    if items
        .iter()
        .any(|(name, value)| state.values.get(name) != Some(value))
    {
        return Err(invalid());
    }
    #[cfg(target_os = "macos")]
    if let Some(folder) = state.folder.clone() {
        drop(state);
        if let Some(wire) = bytes {
            folder.copy_one(wire);
        } else {
            folder.mark_incomplete();
        }
    }
    Ok(())
}

// Restore only into an unused swap ID. Even an authentic older snapshot
// must never roll back an advanced wallet, a signed sweep or a released signature.
pub(super) fn restore(
    state: std::sync::MutexGuard<'_, State>,
    name: &str,
    bytes: &[u8],
    data: &ExecutionBackup,
    wallet: &[u8; 32],
    id: &SwapId,
) -> Result<()> {
    let slot = format!("{name}.execution");
    let setup = format!(
        "smirk.eigenswap.setup.v1.{}.{}",
        hex::encode(wallet),
        hex::encode(id.as_bytes())
    );
    let mut items = Map::from_iter([
        (
            slot.clone(),
            serde_json::json!({"archive":STANDARD.encode(&data.archive),"context":STANDARD.encode(&data.context),"restored":true}),
        ),
        (setup.clone(), Value::Bool(true)),
    ]);
    for (scope, wire) in &data.rings {
        items.insert(
            format!("{slot}.ring.{}", hex::encode(scope)),
            Value::String(STANDARD.encode(wire)),
        );
    }
    if let Some(existing) = state.values.get(&format!("{slot}.backup")) {
        if existing.as_str() == Some(STANDARD.encode(bytes).as_str())
            && items.iter().all(|(k, v)| state.values.get(k) == Some(v))
        {
            return Ok(());
        }
        return Err(fail("eigenswap-checkpoint-already-present"));
    }
    let prefix = format!(
        "{}{}.{}.",
        eigenswap::PREFIX,
        hex::encode(wallet),
        hex::encode(id.as_bytes())
    );
    if state.values.contains_key(&setup) || state.values.keys().any(|k| k.starts_with(&prefix)) {
        return Err(fail("eigenswap-checkpoint-already-present"));
    }
    save(state, &slot, items, Some(bytes))
}
