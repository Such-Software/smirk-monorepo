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

fn refused() -> Failure {
    fail("eigenswap-checkpoint-invalid")
}

/// The renderer supplies neither a filesystem path nor a storage key name.
/// A wallet recovered with a different derived key has a disjoint slot.
pub(super) fn checkpoint_command(store: &WalletStore, request: &[u8]) -> Result<Value> {
    let (op, bytes) = request.split_first().ok_or_else(refused)?;
    let wallet: &[u8; 32] = bytes
        .get(..32)
        .ok_or_else(refused)?
        .try_into()
        .map_err(|_| refused())?;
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

    if !matches!(*op, READ | RESTORE | VERIFY)
        || bytes.len() < 80
        || bytes.len() > 80 + checkpoint::MAX_ARCHIVE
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
    let saved;
    let archive = if *op == READ {
        if !rest.is_empty() {
            return Err(refused());
        }
        let encoded = state
            .values
            .get(&name)
            .and_then(Value::as_str)
            .ok_or_else(|| fail("eigenswap-checkpoint-missing"))?;
        if encoded.len() > checkpoint::MAX_ARCHIVE.div_ceil(3) * 4 {
            return Err(refused());
        }
        saved = STANDARD.decode(encoded).map_err(|_| refused())?;
        &saved
    } else {
        rest
    };
    let (record, position, _) =
        checkpoint::open(wallet, &id, key, archive).map_err(|_| refused())?;
    let public =
        serde_json::to_value(TradeView::from_record(&record, &position)).map_err(|_| refused())?;
    if *op == RESTORE {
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
