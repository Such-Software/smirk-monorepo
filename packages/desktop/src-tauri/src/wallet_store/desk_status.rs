//! Session-only, one-way local status. Fixed destination, closed schema, no reader or commands.
use super::{caller, WalletStore};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

const FILE: &str = "desk-status-v1.json";
static WRITE: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Observation {
    Current,
    Scanning,
    Unknown,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    btc: Observation,
    ltc: Observation,
    wow: Observation,
    xmr: Observation,
    pending: bool,
    review: bool,
}

fn publish(root: &Path, snapshot: Option<Snapshot>) -> Result<(), String> {
    let _guard = WRITE.lock().map_err(|_| "Status writer unavailable")?;
    let destination = root.join(FILE);
    let Some(snapshot) = snapshot else {
        return match std::fs::remove_file(destination) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("Could not remove the local status file".into()),
        };
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "Invalid system clock")?
        .as_secs();
    let data = serde_json::json!({
        "version":"smirk.desk/v1", "as_of":now, "valid_until":now+45,
        "live":false, "status":snapshot
    });
    let mut temp =
        tempfile::NamedTempFile::new_in(root).map_err(|_| "Cannot create local status")?;
    serde_json::to_writer(&mut temp, &data).map_err(|_| "Cannot write local status")?;
    temp.persist(destination)
        .map_err(|_| "Cannot replace local status")?;
    Ok(())
}

#[tauri::command]
pub fn smirk_publish_desk_status(
    webview: tauri::Webview,
    state: tauri::State<'_, Arc<WalletStore>>,
    snapshot: Option<Snapshot>,
) -> Result<(), String> {
    caller(&webview).map_err(|_| "Only the bundled wallet can publish status")?;
    let root = webview
        .app_handle()
        .path()
        .app_data_dir()
        .map_err(|_| "Missing app data")?;
    state
        .current(&root)
        .map_err(|_| "Wallet store unavailable")?;
    publish(&root, snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desk_status_is_bounded_private_and_revocable() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let path = root.join(FILE);
        let mut data = serde_json::json!({"btc":"current","ltc":"unknown","wow":"scanning",
            "xmr":"current","pending":false,"review":true});
        publish(root, Some(serde_json::from_value(data.clone()).unwrap())).unwrap();
        let read =
            || serde_json::from_slice::<serde_json::Value>(&std::fs::read(&path).unwrap()).unwrap();
        let saved = read();
        assert_eq!(saved["live"], false);
        assert_eq!(saved["status"], data);
        assert_eq!(
            saved["valid_until"].as_u64().unwrap() - saved["as_of"].as_u64().unwrap(),
            45
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(path.metadata().unwrap().permissions().mode() & 0o077, 0);
        }
        data["review"] = false.into();
        publish(root, Some(serde_json::from_value(data.clone()).unwrap())).unwrap();
        assert_eq!(read()["status"], data);
        data["address"] = "reject".into();
        assert!(serde_json::from_value::<Snapshot>(data).is_err());
        publish(root, None).unwrap();
        publish(root, None).unwrap();
        assert!(!path.exists());
    }
}
