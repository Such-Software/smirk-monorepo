//! Source-closed desktop enrollment boundary. No funding or protocol command lives here.

mod profile;

use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};
use tauri::{utils::config::Config, Listener, Manager};
use tauri_plugin_store::StoreExt;

const IDENTIFIER: &str = "cash.smirk.wallet.native-first-leader";
const HEADER_KEY: &str = "smirk_keystore_v1";
const STORE_ID: [u8; 16] = [
    121, 41, 165, 4, 47, 102, 78, 140, 184, 31, 7, 188, 22, 86, 103, 183,
];

/// An actual desktop case requires a reviewed source edit and a fresh allocation.
/// The browser R6 allocation is intentionally absent from this binary.
const ADMISSION: Option<Admission> = include!("native_first_leader_admission.rs");

#[derive(Clone, Copy)]
struct Admission {
    wallet_fingerprint: &'static str,
    encrypted_header_digest: &'static str,
    bundled_assets_digest: &'static str,
    source_contract_digest: &'static str,
}

#[derive(Clone)]
pub struct Prepared {
    profile: Arc<profile::ProfileLock>,
    path: PathBuf,
    admission: Admission,
}

fn contract() -> Config {
    serde_json::from_str(include_str!("../tauri.native-first-leader.conf.json"))
        .expect("checked-in native first leader configuration is invalid")
}

pub(crate) fn configure_windows(config: &mut Config) {
    let expected = contract();
    if config.identifier != IDENTIFIER
        || config.product_name != expected.product_name
        || config.plugins.0.get("smirkNativeFirstLeader")
            != expected.plugins.0.get("smirkNativeFirstLeader")
    {
        return;
    }
    for window in &mut config.app.windows {
        if window.data_store_identifier.is_none() {
            window.data_store_identifier = Some(STORE_ID);
        }
    }
}

fn fixed_config(config: &Config) -> Result<(), String> {
    let expected = contract();
    if config.identifier != IDENTIFIER
        || config.product_name != expected.product_name
        || config.plugins.0.get("smirkNativeFirstLeader")
            != expected.plugins.0.get("smirkNativeFirstLeader")
    {
        return Err(
            "native first leader compiled application identity differs from the fixed overlay"
                .into(),
        );
    }
    if config.app.windows.len() != 1
        || config.app.windows[0].label != "main"
        || config.app.windows[0].data_store_identifier != Some(STORE_ID)
        || config.app.windows[0].data_directory.is_some()
        || config.app.windows[0].incognito
    {
        return Err("native first leader requires its isolated main webview store".into());
    }
    let updater = config.plugins.0.get("updater");
    if updater.and_then(|value| value.get("active")) != Some(&serde_json::Value::Bool(false))
        || !updater
            .and_then(|value| value.get("endpoints"))
            .and_then(serde_json::Value::as_array)
            .is_some_and(Vec::is_empty)
    {
        return Err("native first leader updater must be disabled".into());
    }
    Ok(())
}

fn hex32(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

fn asset_digest(context: &tauri::Context<tauri::Wry>) -> String {
    let mut assets: Vec<_> = context.assets().iter().collect();
    assets.sort_by(|a, b| a.0.cmp(&b.0));
    let mut hash = Sha256::new();
    for (name, bytes) in assets {
        hash.update((name.len() as u64).to_be_bytes());
        hash.update(name.as_bytes());
        hash.update((bytes.len() as u64).to_be_bytes());
        hash.update(&bytes);
    }
    hex::encode(hash.finalize())
}

fn source_contract_digest() -> String {
    let sources: &[(&str, &[u8])] = &[
        ("Cargo.toml", include_bytes!("../Cargo.toml")),
        ("build.rs", include_bytes!("../build.rs")),
        ("application.rs", include_bytes!("application.rs")),
        ("main.rs", include_bytes!("main.rs")),
        (
            "native_first_leader.rs",
            include_bytes!("native_first_leader.rs"),
        ),
        (
            "profile.rs",
            include_bytes!("native_first_leader/profile.rs"),
        ),
        (
            "overlay.json",
            include_bytes!("../tauri.native-first-leader.conf.json"),
        ),
        (
            "capability.json",
            include_bytes!("../capabilities/native-first-leader.json"),
        ),
        (
            "adapter.ts",
            include_bytes!("../../src/native-first-leader-platform.ts"),
        ),
        ("chrome-shim.ts", include_bytes!("../../src/chrome-shim.ts")),
        ("desktop-main.ts", include_bytes!("../../src/main.ts")),
        (
            "keystore.ts",
            include_bytes!("../../../core/src/keystore.ts"),
        ),
        (
            "session-state.ts",
            include_bytes!("../../../core/src/state/session-state.ts"),
        ),
        ("vite.config.ts", include_bytes!("../../vite.config.ts")),
    ];
    let mut hash = Sha256::new();
    for (name, bytes) in sources {
        hash.update((name.len() as u64).to_be_bytes());
        hash.update(name.as_bytes());
        hash.update((bytes.len() as u64).to_be_bytes());
        hash.update(bytes);
    }
    hex::encode(hash.finalize())
}

#[cfg(target_os = "macos")]
fn fixed_profile_path() -> Result<PathBuf, String> {
    use std::{
        ffi::{CStr, OsString},
        os::unix::ffi::OsStringExt,
    };
    let uid = unsafe { libc::geteuid() };
    if uid != unsafe { libc::getuid() } {
        return Err("native first leader refuses a changed effective user".into());
    }
    let mut passwd = unsafe { std::mem::zeroed::<libc::passwd>() };
    let mut result = std::ptr::null_mut();
    let mut buffer = vec![0u8; 16 * 1024];
    let status = unsafe {
        libc::getpwuid_r(
            uid,
            &mut passwd,
            buffer.as_mut_ptr().cast(),
            buffer.len(),
            &mut result,
        )
    };
    if status != 0 || result.is_null() {
        return Err(format!("native profile account lookup failed: {status}"));
    }
    let home = PathBuf::from(OsString::from_vec(
        unsafe { CStr::from_ptr(passwd.pw_dir) }.to_bytes().to_vec(),
    ));
    if !home.is_absolute() || std::env::var_os("HOME").as_deref() != Some(home.as_os_str()) {
        return Err("native profile HOME differs from the OS account".into());
    }
    let expected = home.join("Library/Application Support").join(IDENTIFIER);
    if dirs::data_dir().as_ref().map(|path| path.join(IDENTIFIER)) != Some(expected.clone()) {
        return Err("native profile app-data resolver differs from the fixed account path".into());
    }
    Ok(expected)
}

#[cfg(not(target_os = "macos"))]
fn fixed_profile_path() -> Result<PathBuf, String> {
    Err("native first leader profile ownership is unavailable on this platform".into())
}

/// No path, store, or webview is touched until a compiled admission exists.
pub fn prepare(context: &tauri::Context<tauri::Wry>) -> Result<Prepared, String> {
    let admission = ADMISSION.ok_or("native first leader has no compiled desktop admission")?;
    if !hex32(admission.wallet_fingerprint)
        || !hex32(admission.encrypted_header_digest)
        || !hex32(admission.bundled_assets_digest)
        || !hex32(admission.source_contract_digest)
    {
        return Err("native first leader admission has invalid public digests".into());
    }
    fixed_config(context.config())?;
    crate::application::require_macos_store()?;
    if source_contract_digest() != admission.source_contract_digest {
        return Err("native first leader source contract differs from the reviewed digest".into());
    }
    if asset_digest(context) != admission.bundled_assets_digest {
        return Err("native first leader bundled assets differ from the reviewed digest".into());
    }
    let path = fixed_profile_path()?;
    let profile = Arc::new(profile::lock_at(&path)?);
    profile.current(&path)?;
    // An existing store must be a private regular inode before the plugin can
    // read it. A fresh profile may provision its first store after startup.
    profile.store_file(false)?;
    #[cfg(target_os = "macos")]
    unsafe {
        libc::umask(0o077);
    }
    Ok(Prepared {
        profile,
        path,
        admission,
    })
}

#[derive(Debug, Serialize)]
struct Failure {
    cause: String,
}
fn fail(cause: &'static str) -> Failure {
    Failure {
        cause: cause.into(),
    }
}
fn profile_fail(cause: String) -> Failure {
    Failure { cause }
}
type ResultIpc<T> = Result<T, Failure>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Binding {
    wallet_fingerprint: String,
    encrypted_header_digest: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LeaseRef {
    opaque_lease: String,
}

struct Lease {
    token: String,
    binding: Binding,
    store: Arc<tauri_plugin_store::Store<tauri::Wry>>,
    file: profile::StoreFile,
    epoch: u64,
}
struct Owner {
    prepared: Prepared,
    active: Arc<Mutex<Option<Lease>>>,
    invalidation: Arc<AtomicU64>,
}

fn header_matches(header: &serde_json::Value, binding: &Binding) -> ResultIpc<()> {
    let fingerprint = header
        .get("fingerprint")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| fail("encrypted-header-fingerprint-absent"))?;
    if fingerprint != binding.wallet_fingerprint {
        return Err(fail("wallet-fingerprint-changed"));
    }
    let bytes = serde_json::to_vec(header).map_err(|_| fail("encrypted-header-invalid"))?;
    if hex::encode(Sha256::digest(&bytes)) != binding.encrypted_header_digest {
        return Err(fail("encrypted-header-changed"));
    }
    Ok(())
}

fn invalidate_epoch(epoch: &AtomicU64) {
    epoch.fetch_add(1, Ordering::SeqCst);
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StoreChangeDto {
    path: String,
    #[serde(rename = "resourceId")]
    _resource_id: u32,
    key: String,
    value: serde_json::Value,
    exists: bool,
}

fn store_event_invalidates(payload: &str, expected_path: &Path) -> bool {
    let Ok(event) = serde_json::from_str::<StoreChangeDto>(payload) else {
        return true;
    };
    if Path::new(&event.path) != expected_path
        || event.key.is_empty()
        || (!event.exists && !event.value.is_null())
    {
        return true;
    }
    event.key == HEADER_KEY
}

fn record_store_event(epoch: &AtomicU64, payload: &str, expected_path: &Path) {
    if store_event_invalidates(payload, expected_path) {
        invalidate_epoch(epoch);
    }
}

fn epoch_current(epoch: &AtomicU64, expected: u64) -> bool {
    epoch.load(Ordering::SeqCst) == expected
}

fn same_store_owner<T>(left: &Arc<T>, right: &Arc<T>) -> bool {
    Arc::ptr_eq(left, right)
}

fn caller(webview: &tauri::Webview) -> ResultIpc<()> {
    let url = webview.url().map_err(|_| fail("origin-unavailable"))?;
    origin(webview.label(), webview.window().label(), &url)
}

fn origin(label: &str, window_label: &str, url: &url::Url) -> ResultIpc<()> {
    let bundled = (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost"));
    if label != "main"
        || window_label != "main"
        || !bundled
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(url.path(), "/" | "/index.html")
    {
        return Err(fail("bundled-main-required"));
    }
    Ok(())
}

impl Owner {
    fn verify(
        &self,
        webview: &tauri::Webview,
        binding: &Binding,
    ) -> ResultIpc<(
        Arc<tauri_plugin_store::Store<tauri::Wry>>,
        profile::StoreFile,
    )> {
        caller(webview)?;
        self.prepared
            .profile
            .current(&self.prepared.path)
            .map_err(profile_fail)?;
        if binding.wallet_fingerprint != self.prepared.admission.wallet_fingerprint
            || binding.encrypted_header_digest != self.prepared.admission.encrypted_header_digest
        {
            return Err(fail("compiled-desktop-binding-required"));
        }
        if webview.app_handle().path().app_data_dir().ok() != Some(self.prepared.path.clone()) {
            return Err(fail("wallet-store-profile-changed"));
        }
        let file = self
            .prepared
            .profile
            .store_file(true)
            .map_err(profile_fail)?
            .ok_or_else(|| fail("wallet-store-file-absent"))?;
        let store = webview
            .app_handle()
            .get_store(profile::STORE_NAME)
            .ok_or_else(|| fail("wallet-store-not-loaded"))?;
        let header = store
            .get(HEADER_KEY)
            .ok_or_else(|| fail("encrypted-header-absent"))?;
        header_matches(&header, binding)?;
        let after = self
            .prepared
            .profile
            .store_file(true)
            .map_err(profile_fail)?
            .ok_or_else(|| fail("wallet-store-file-absent"))?;
        if !file.same_inode(&after) {
            return Err(fail("wallet-store-file-replaced"));
        }
        self.prepared
            .profile
            .current(&self.prepared.path)
            .map_err(profile_fail)?;
        Ok((store, after))
    }
}

#[tauri::command]
fn begin_enrollment(
    webview: tauri::Webview,
    state: tauri::State<'_, Owner>,
    binding: Binding,
) -> ResultIpc<LeaseRef> {
    let mut active = state.active.lock().map_err(|_| fail("owner-unknown"))?;
    if active.is_some() {
        return Err(fail("enrollment-lease-pending"));
    }
    let epoch = state.invalidation.load(Ordering::SeqCst);
    let (store, file) = match state.verify(&webview, &binding) {
        Ok(verified) => verified,
        Err(error) => {
            *active = None;
            return Err(error);
        }
    };
    if !epoch_current(&state.invalidation, epoch) {
        return Err(fail("wallet-store-changed"));
    }
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    let token = hex::encode(bytes);
    *active = Some(Lease {
        token: token.clone(),
        binding,
        store,
        file,
        epoch,
    });
    if !epoch_current(&state.invalidation, epoch) {
        *active = None;
        return Err(fail("wallet-store-changed"));
    }
    Ok(LeaseRef {
        opaque_lease: token,
    })
}

#[tauri::command]
fn check_enrollment(
    webview: tauri::Webview,
    state: tauri::State<'_, Owner>,
    opaque_lease: String,
) -> ResultIpc<bool> {
    caller(&webview)?;
    let mut active = state.active.lock().map_err(|_| fail("owner-unknown"))?;
    let lease = active
        .as_ref()
        .ok_or_else(|| fail("enrollment-lease-absent"))?;
    if lease.token != opaque_lease {
        *active = None;
        return Err(fail("enrollment-lease-unknown"));
    }
    if !epoch_current(&state.invalidation, lease.epoch) {
        *active = None;
        return Err(fail("wallet-store-changed"));
    }
    let (store, file) = match state.verify(&webview, &lease.binding) {
        Ok(verified) => verified,
        Err(error) => {
            *active = None;
            return Err(error);
        }
    };
    if !same_store_owner(&lease.store, &store) || !lease.file.same_inode(&file) {
        *active = None;
        return Err(fail("wallet-store-owner-replaced"));
    }
    if !epoch_current(&state.invalidation, lease.epoch) {
        *active = None;
        return Err(fail("wallet-store-changed"));
    }
    Ok(true)
}

#[tauri::command]
fn close_enrollment(
    webview: tauri::Webview,
    state: tauri::State<'_, Owner>,
    opaque_lease: String,
) -> ResultIpc<()> {
    caller(&webview)?;
    let mut active = state.active.lock().map_err(|_| fail("owner-unknown"))?;
    if !active
        .as_ref()
        .is_some_and(|lease| lease.token == opaque_lease)
    {
        *active = None;
        return Err(fail("enrollment-lease-unknown"));
    }
    *active = None;
    Ok(())
}

pub fn plugin(prepared: Prepared) -> tauri::plugin::TauriPlugin<tauri::Wry> {
    let active = Arc::new(Mutex::new(None));
    let invalidation = Arc::new(AtomicU64::new(0));
    let on_store_change = invalidation.clone();
    let store_path = prepared.path.join(profile::STORE_NAME);
    let on_navigation = active.clone();
    let on_load = active.clone();
    let on_event = active.clone();
    tauri::plugin::Builder::new("native-first-leader")
        .setup(move |app, _| {
            app.listen_any("store://change", move |event| {
                record_store_event(&on_store_change, event.payload(), &store_path)
            });
            app.manage(Owner {
                prepared,
                active,
                invalidation,
            });
            Ok(())
        })
        .on_navigation(move |webview, url| {
            if webview.label() == "main" {
                if let Ok(mut lease) = on_navigation.lock() {
                    *lease = None;
                }
                return origin(webview.label(), webview.window().label(), url).is_ok();
            }
            true
        })
        .on_page_load(move |webview, _| {
            if webview.label() == "main" {
                if let Ok(mut lease) = on_load.lock() {
                    *lease = None;
                }
            }
        })
        .on_event(move |_, event| {
            if let tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } = event
            {
                if label == "main" {
                    if let Ok(mut lease) = on_event.lock() {
                        *lease = None;
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            begin_enrollment,
            check_enrollment,
            close_enrollment
        ])
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store_event(path: &Path, key: &str) -> String {
        serde_json::json!({"path": path, "resourceId": 7, "key": key, "value": {"synthetic": true}, "exists": true}).to_string()
    }
    #[test]
    fn source_has_no_desktop_admission() {
        assert!(ADMISSION.is_none());
    }
    #[test]
    fn ordinary_identity_is_not_the_enrollment_identity() {
        let ordinary: Config = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert!(fixed_config(&ordinary).is_err());
    }

    #[test]
    fn only_bundled_main_can_call() {
        let local = url::Url::parse("tauri://localhost/index.html").unwrap();
        let remote = url::Url::parse("https://localhost:1420/index.html").unwrap();
        let replaced = url::Url::parse("https://tauri.localhost/elsewhere").unwrap();
        assert!(origin("main", "main", &local).is_ok());
        assert!(origin("tab", "main", &local).is_err());
        assert!(origin("main", "other", &local).is_err());
        assert!(origin("main", "main", &remote).is_err());
        assert!(origin("main", "main", &replaced).is_err());
    }

    #[test]
    fn encrypted_header_binding_rejects_mutation() {
        let mut header = serde_json::json!({"version": 1, "fingerprint": "b".repeat(64), "encryptedMnemonic": "ciphertext"});
        let binding = Binding {
            wallet_fingerprint: "b".repeat(64),
            encrypted_header_digest: hex::encode(Sha256::digest(
                serde_json::to_vec(&header).unwrap(),
            )),
        };
        assert!(header_matches(&header, &binding).is_ok());
        header["encryptedMnemonic"] = serde_json::json!("changed");
        assert!(header_matches(&header, &binding).is_err());
        header["fingerprint"] = serde_json::json!("c".repeat(64));
        assert!(header_matches(&header, &binding).is_err());
    }

    #[test]
    fn store_invalidation_progresses_while_a_lease_mutex_is_held() {
        let epoch = Arc::new(AtomicU64::new(0));
        let observed = epoch.load(Ordering::SeqCst);
        let active = Mutex::new(());
        let held = active.lock().unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        let callback_epoch = epoch.clone();
        let path = PathBuf::from("/synthetic/profile/smirk-storage.json");
        let payload = store_event(&path, HEADER_KEY);
        let callback = std::thread::spawn(move || {
            record_store_event(&callback_epoch, &payload, &path);
            sender.send(()).unwrap();
        });
        receiver
            .recv_timeout(std::time::Duration::from_secs(1))
            .unwrap();
        assert!(!epoch_current(&epoch, observed));
        drop(held);
        callback.join().unwrap();
    }

    #[test]
    fn owning_store_nonheader_writes_preserve_the_lease_epoch() {
        let path = Path::new("/synthetic/profile/smirk-storage.json");
        let fingerprint = "b".repeat(64);
        let epoch = AtomicU64::new(0);
        for key in [
            "smirk:popup-state".to_owned(),
            format!("smirk_wow_spend_required_v1:{fingerprint}"),
            format!("smirk_ltc_spend_required_v1:{fingerprint}"),
            format!("smirk:utxo-addressbook:v1:{fingerprint}:ltc"),
            "other-ordinary-key".to_owned(),
        ] {
            record_store_event(&epoch, &store_event(path, &key), path);
        }
        assert!(epoch_current(&epoch, 0));
        for payload in [
            store_event(path, HEADER_KEY),
            store_event(Path::new("/other/profile/smirk-storage.json"), "smirk:popup-state"),
            serde_json::json!({"path": path, "key": "smirk:popup-state", "value": 1, "exists": true}).to_string(),
            serde_json::json!({"path": path, "resourceId": "invalid", "key": "smirk:popup-state", "value": 1, "exists": true}).to_string(),
            serde_json::json!({"path": path, "resourceId": null, "key": "smirk:popup-state", "value": 1, "exists": true}).to_string(),
            serde_json::json!({"path": path, "resourceId": 7, "key": "", "value": 1, "exists": true}).to_string(),
            serde_json::json!({"path": path, "resourceId": 7, "key": "smirk:popup-state", "exists": true}).to_string(),
            serde_json::json!({"path": path, "resourceId": 7, "key": "smirk:popup-state", "value": 1, "exists": "unknown"}).to_string(),
            serde_json::json!({"path": path, "resourceId": 7, "key": "smirk:popup-state", "value": 1, "exists": false}).to_string(),
            "malformed".to_owned(),
        ] {
            let before = epoch.load(Ordering::SeqCst);
            record_store_event(&epoch, &payload, path);
            assert!(!epoch_current(&epoch, before));
        }
    }

    #[test]
    fn reloaded_store_with_identical_data_is_a_different_owner() {
        let first = Arc::new(serde_json::json!({"fingerprint": "public"}));
        let same = first.clone();
        let reloaded = Arc::new((*first).clone());
        assert!(same_store_owner(&first, &same));
        assert!(!same_store_owner(&first, &reloaded));
    }
}
