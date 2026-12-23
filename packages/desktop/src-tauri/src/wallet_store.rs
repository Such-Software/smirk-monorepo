//! The sole owner of the compiled profile's wallet snapshot. No caller supplies a path.
#[cfg(feature = "private-transport")]
pub(crate) mod eigen_execution;
pub mod eigenswap;
mod execution_backup;
mod portable;
pub mod backup_folder;
pub mod desk_status;
use rand_core::{OsRng, RngCore};
use serde::{
    de::{self, MapAccess, Visitor},
    Deserialize, Deserializer, Serialize,
};
use serde_json::{Map, Value};
use std::{
    fmt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::Manager;

#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;
#[cfg(any(windows, test))]
mod windows_acl;
#[cfg(unix)]
use unix::Disk;
#[cfg(windows)]
use windows::Disk;
#[cfg(all(windows, feature = "private-transport"))]
pub(crate) use windows::connector_image;
#[cfg(test)]
mod tests;

pub const STORE_NAME: &str = "smirk-storage.json";
const HEADER_KEY: &str = "smirk_keystore_v1";
// A refusal preserves the existing file; this is not a truncation or migration limit.
const MAX_BYTES: usize = 256 * 1024 * 1024;
type Result<T> = std::result::Result<T, Failure>;
#[derive(Debug, Clone, Serialize)]
pub struct Failure {
    pub cause: &'static str,
    pub os_code: Option<i32>,
    pub outcome_unknown: bool,
}
impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.cause)
    }
}
impl std::error::Error for Failure {}
fn fail(cause: &'static str) -> Failure {
    Failure {
        cause,
        os_code: None,
        outcome_unknown: false,
    }
}
fn io(cause: &'static str, e: std::io::Error) -> Failure {
    Failure {
        cause,
        os_code: e.raw_os_error(),
        outcome_unknown: false,
    }
}

/// Reject duplicate keys throughout the JSON tree, not just at the root.
struct Strict(Value);
impl<'de> Deserialize<'de> for Strict {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Value;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("JSON with unique object keys")
            }
            fn visit_bool<E: de::Error>(self, v: bool) -> std::result::Result<Value, E> {
                Ok(Value::Bool(v))
            }
            fn visit_i64<E: de::Error>(self, v: i64) -> std::result::Result<Value, E> {
                Ok(v.into())
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> std::result::Result<Value, E> {
                Ok(v.into())
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> std::result::Result<Value, E> {
                serde_json::Number::from_f64(v)
                    .map(Value::Number)
                    .ok_or_else(|| E::custom("nonfinite number"))
            }
            fn visit_str<E: de::Error>(self, v: &str) -> std::result::Result<Value, E> {
                Ok(v.into())
            }
            fn visit_string<E: de::Error>(self, v: String) -> std::result::Result<Value, E> {
                Ok(v.into())
            }
            fn visit_none<E: de::Error>(self) -> std::result::Result<Value, E> {
                Ok(Value::Null)
            }
            fn visit_unit<E: de::Error>(self) -> std::result::Result<Value, E> {
                Ok(Value::Null)
            }
            fn visit_seq<A: de::SeqAccess<'de>>(
                self,
                mut a: A,
            ) -> std::result::Result<Value, A::Error> {
                let mut v = Vec::new();
                while let Some(Strict(x)) = a.next_element()? {
                    v.push(x)
                }
                Ok(v.into())
            }
            fn visit_map<A: MapAccess<'de>>(
                self,
                mut a: A,
            ) -> std::result::Result<Value, A::Error> {
                let mut v = Map::new();
                while let Some(k) = a.next_key::<String>()? {
                    if v.contains_key(&k) {
                        return Err(de::Error::custom("duplicate key"));
                    }
                    let Strict(x) = a.next_value()?;
                    v.insert(k, x);
                }
                Ok(Value::Object(v))
            }
        }
        d.deserialize_any(V).map(Strict)
    }
}
fn decode(bytes: &[u8]) -> Result<Map<String, Value>> {
    if bytes.len() > MAX_BYTES {
        return Err(fail("wallet-store-size-limit"));
    }
    let Strict(v) =
        serde_json::from_slice(bytes).map_err(|_| fail("wallet-store-existing-json-invalid"))?;
    match v {
        Value::Object(m) => Ok(m),
        _ => Err(fail("wallet-store-existing-map-required")),
    }
}

#[derive(Clone, PartialEq, Eq)]
struct Snapshot {
    identity: Vec<u64>,
    bytes: Vec<u8>,
}
struct State {
    disk: Disk,
    expected: Option<Snapshot>,
    values: Map<String, Value>,
    generation: u64,
    header_epoch: u64,
    #[cfg(target_os = "macos")]
    folder: Option<Arc<backup_folder::Folder>>,
    #[cfg(target_os = "macos")]
    folder_revision: u64,
    poisoned: bool,
}
pub struct WalletStore {
    path: PathBuf,
    owner: [u8; 32],
    state: Mutex<State>,
}
#[derive(Clone)]
pub(crate) struct Enrollment {
    owner: [u8; 32],
    generation: u64,
    header_epoch: u64,
    pub header: Value,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Mutation {
    Set { items: Map<String, Value> },
    Remove { keys: Vec<String> },
}
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    #[serde(skip_serializing_if = "Option::is_none")]
    old_value: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    new_value: Option<Value>,
}

impl State {
    fn current(&mut self) -> Result<()> {
        if self.poisoned {
            return Err(fail("wallet-store-owner-refused"));
        }
        match self.disk.read() {
            Ok(actual) if actual == self.expected => Ok(()),
            Ok(_) => {
                self.poisoned = true;
                Err(fail("wallet-store-external-change"))
            }
            Err(e) => {
                self.poisoned = true;
                Err(e)
            }
        }
    }
}
impl WalletStore {
    pub(crate) fn open(path: &Path, strict_private: bool) -> Result<Arc<Self>> {
        let disk = Disk::open(path, strict_private)?;
        let expected = disk.read()?;
        let values = match &expected {
            Some(s) => decode(&s.bytes)?,
            None => Map::new(),
        };
        let mut owner = [0u8; 32];
        OsRng
            .try_fill_bytes(&mut owner)
            .map_err(|_| fail("wallet-store-entropy"))?;
        Ok(Arc::new(Self {
            path: path.into(),
            owner,
            state: Mutex::new(State {
                disk,
                expected,
                values,
                generation: 0,
                header_epoch: 0,
                #[cfg(target_os = "macos")]
                folder: None,
                #[cfg(target_os = "macos")]
                folder_revision: 0,
                poisoned: false,
            }),
        }))
    }
    fn locked(&self) -> Result<std::sync::MutexGuard<'_, State>> {
        self.state
            .lock()
            .map_err(|_| fail("wallet-store-mutex-poisoned"))
    }
    pub(crate) fn current(&self, path: &Path) -> Result<()> {
        if path != self.path {
            return Err(fail("wallet-store-profile-changed"));
        }
        self.locked()?.current()
    }
    pub fn read(&self, keys: Option<Vec<String>>) -> Result<Map<String, Value>> {
        let mut s = self.locked()?;
        s.current()?;
        Ok(match keys {
            None => s.values.clone(),
            Some(keys) => keys
                .into_iter()
                .filter_map(|k| s.values.get(&k).cloned().map(|v| (k, v)))
                .collect(),
        })
    }
    pub fn mutate(&self, mutation: Mutation) -> Result<Map<String, Value>> {
        let mut s = self.locked()?;
        s.current()?;
        if let Mutation::Set { items } = &mutation {
            if items.keys().any(|key| key.starts_with(eigenswap::PREFIX)) {
                return Err(fail("eigenswap-checkpoint-reserved"));
            }
        }
        Self::apply(&mut s, mutation)
    }

    fn apply(s: &mut State, mutation: Mutation) -> Result<Map<String, Value>> {
        let mut next = s.values.clone();
        let mut changes = Map::new();
        let header_touched;
        match mutation {
            Mutation::Set { items } => {
                header_touched = items.contains_key(HEADER_KEY);
                for (k, v) in items {
                    let old = next.insert(k.clone(), v.clone());
                    changes.insert(
                        k,
                        serde_json::to_value(Change {
                            old_value: old,
                            new_value: Some(v),
                        })
                        .map_err(|_| fail("wallet-store-encoding"))?,
                    );
                }
            }
            Mutation::Remove { keys } => {
                header_touched = keys.iter().any(|k| k == HEADER_KEY);
                for k in keys {
                    if changes.contains_key(&k) {
                        continue;
                    }
                    let old = next.remove(&k);
                    changes.insert(
                        k,
                        serde_json::to_value(Change {
                            old_value: old,
                            new_value: None,
                        })
                        .map_err(|_| fail("wallet-store-encoding"))?,
                    );
                }
            }
        }
        if changes.is_empty() {
            return Ok(changes);
        }
        let generation = s
            .generation
            .checked_add(1)
            .ok_or_else(|| fail("wallet-store-generation-exhausted"))?;
        let epoch = s
            .header_epoch
            .checked_add(u64::from(header_touched))
            .ok_or_else(|| fail("wallet-store-header-epoch-exhausted"))?;
        let bytes = serde_json::to_vec(&next).map_err(|_| fail("wallet-store-encoding"))?;
        if bytes.len() > MAX_BYTES {
            return Err(fail("wallet-store-size-limit"));
        }
        let committed = match s.disk.commit(s.expected.as_ref(), &bytes) {
            Ok(v) => v,
            Err(e) => {
                if e.outcome_unknown {
                    s.poisoned = true
                }
                return Err(e);
            }
        };
        s.expected = Some(committed);
        s.values = next;
        s.generation = generation;
        #[cfg(target_os = "macos")]
        if header_touched {
            backup_folder::disconnect(s);
        }
        s.header_epoch = epoch;
        Ok(changes)
    }
    pub(crate) fn enrollment(&self) -> Result<Enrollment> {
        let mut s = self.locked()?;
        s.current()?;
        if s.expected.is_none() {
            return Err(fail("wallet-store-file-absent"));
        }
        Ok(Enrollment {
            owner: self.owner,
            generation: s.generation,
            header_epoch: s.header_epoch,
            header: s
                .values
                .get(HEADER_KEY)
                .cloned()
                .ok_or_else(|| fail("encrypted-header-absent"))?,
        })
    }
    pub(crate) fn check_enrollment(&self, prior: &Enrollment) -> Result<Enrollment> {
        let now = self.enrollment()?;
        if now.owner != prior.owner
            || now.generation < prior.generation
            || now.header_epoch != prior.header_epoch
            || now.header != prior.header
        {
            return Err(fail("wallet-store-enrollment-changed"));
        }
        Ok(now)
    }
}
fn caller(webview: &tauri::Webview) -> Result<()> {
    let url = webview.url().map_err(|_| fail("wallet-store-caller-url"))?;
    origin(webview.label(), webview.window().label(), &url)
}
fn origin(label: &str, window_label: &str, url: &url::Url) -> Result<()> {
    if label != "main"
        || window_label != "main"
        || !crate::application::is_bundled_main_document(url)
    {
        return Err(fail("wallet-store-bundled-main-required"));
    }
    Ok(())
}

#[tauri::command]
pub fn smirk_wallet_store_read(
    webview: tauri::Webview,
    state: tauri::State<'_, Arc<WalletStore>>,
    keys: Option<Vec<String>>,
) -> Result<Map<String, Value>> {
    caller(&webview)?;
    state.current(
        &webview
            .app_handle()
            .path()
            .app_data_dir()
            .map_err(|_| fail("wallet-store-resolver"))?,
    )?;
    state.read(keys)
}
#[tauri::command]
pub fn smirk_wallet_store_mutate(
    webview: tauri::Webview,
    state: tauri::State<'_, Arc<WalletStore>>,
    mutation: Mutation,
) -> Result<Map<String, Value>> {
    caller(&webview)?;
    state.current(
        &webview
            .app_handle()
            .path()
            .app_data_dir()
            .map_err(|_| fail("wallet-store-resolver"))?,
    )?;
    state.mutate(mutation)
}

/// Open the same desktop profile Tauri will register, before constructing its WebView.
pub fn prepare_desktop_store(config: &tauri::Config) -> Result<Arc<WalletStore>> {
    let root = dirs::data_dir().ok_or_else(|| fail("wallet-store-profile-unavailable"))?;
    WalletStore::open(&root.join(&config.identifier), false)
}

/// Plugin initialization precedes Tauri window creation. A failed load or lock
/// prevents the app from exposing a usable storage adapter.
pub fn plugin(prepared: Option<Arc<WalletStore>>) -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("wallet-snapshot-owner")
        .setup(move |app, _| {
            let path = app.path().app_data_dir()?;
            let store = match prepared {
                Some(store) => {
                    store.current(&path)?;
                    store
                }
                None => WalletStore::open(&path, false)?,
            };
            if !app.manage(store) {
                return Err(fail("wallet-store-owner-already-installed").into());
            }
            Ok(())
        })
        .build()
}
