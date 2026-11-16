//! Source-closed desktop enrollment boundary. No funding or protocol command lives here.

use crate::wallet_store::{Enrollment, WalletStore};

use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{utils::config::Config, Manager};

const IDENTIFIER: &str = "cash.smirk.wallet.native-first-leader";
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
    store: Arc<WalletStore>,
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
        ("wallet_store.rs", include_bytes!("wallet_store.rs")),
        (
            "wallet_store/unix.rs",
            include_bytes!("wallet_store/unix.rs"),
        ),
        (
            "wallet_store/windows.rs",
            include_bytes!("wallet_store/windows.rs"),
        ),
        (
            "wallet_store/windows_acl.rs",
            include_bytes!("wallet_store/windows_acl.rs"),
        ),
        (
            "native-wallet-store.ts",
            include_bytes!("../../src/native-wallet-store.ts"),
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
    let store = WalletStore::open(&path, true).map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    unsafe {
        libc::umask(0o077);
    }
    Ok(Prepared {
        store,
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
    enrollment: Enrollment,
}
struct Owner {
    prepared: Prepared,
    active: Arc<Mutex<Option<Lease>>>,
}
impl Prepared {
    pub fn store(&self) -> Arc<WalletStore> {
        self.store.clone()
    }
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
    fn verify(&self, webview: &tauri::Webview, binding: &Binding) -> ResultIpc<Enrollment> {
        caller(webview)?;
        if binding.wallet_fingerprint != self.prepared.admission.wallet_fingerprint
            || binding.encrypted_header_digest != self.prepared.admission.encrypted_header_digest
        {
            return Err(fail("compiled-desktop-binding-required"));
        }
        let path = webview
            .app_handle()
            .path()
            .app_data_dir()
            .map_err(|_| fail("wallet-store-resolver"))?;
        if path != self.prepared.path {
            return Err(fail("wallet-store-profile-changed"));
        }
        let managed = webview
            .app_handle()
            .try_state::<Arc<WalletStore>>()
            .ok_or_else(|| fail("wallet-store-not-loaded"))?;
        if !Arc::ptr_eq(&self.prepared.store, &managed) {
            return Err(fail("wallet-store-owner-replaced"));
        }
        self.prepared
            .store
            .current(&path)
            .map_err(|e| profile_fail(e.to_string()))?;
        let enrollment = self
            .prepared
            .store
            .enrollment()
            .map_err(|e| profile_fail(e.to_string()))?;
        header_matches(&enrollment.header, binding)?;
        self.prepared
            .store
            .check_enrollment(&enrollment)
            .map_err(|e| profile_fail(e.to_string()))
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
    let enrollment = match state.verify(&webview, &binding) {
        Ok(verified) => verified,
        Err(error) => {
            *active = None;
            return Err(error);
        }
    };
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    let token = hex::encode(bytes);
    *active = Some(Lease {
        token: token.clone(),
        binding,
        enrollment,
    });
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
    let checked = state.verify(&webview, &lease.binding).and_then(|_| {
        state
            .prepared
            .store
            .check_enrollment(&lease.enrollment)
            .map_err(|e| profile_fail(e.to_string()))
    });
    match checked {
        Ok(enrollment) => active.as_mut().expect("held lease").enrollment = enrollment,
        Err(error) => {
            *active = None;
            return Err(error);
        }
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
    let on_navigation = active.clone();
    let on_load = active.clone();
    let on_event = active.clone();
    tauri::plugin::Builder::new("native-first-leader")
        .setup(move |app, _| {
            app.manage(Owner { prepared, active });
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
}
