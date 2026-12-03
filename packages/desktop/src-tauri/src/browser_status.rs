//! Chromium native messaging with separate, session-only desktop grants.
use serde::{Deserialize, Serialize};
#[cfg(unix)]
use std::fs::{self, DirBuilder, OpenOptions};
use std::{
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tauri::Manager;

#[cfg(unix)]
pub(crate) mod unix;
#[cfg(windows)]
pub(crate) mod windows;
#[cfg(unix)]
use unix::{receive, Listener};
#[cfg(windows)]
use windows::{receive, Listener};

const ORIGIN: &str = "chrome-extension://mbohhckapcchfmanheggbkekofhajnci/";
const HOST: &str = "cash.smirk.wallet_status";
const STATUS: &[u8] = b"smirk-status-v1\n";

fn socket_path(config: &tauri::Config) -> Result<PathBuf, String> {
    Ok(dirs::data_dir()
        .ok_or("Cannot locate desktop application data.")?
        .join(&config.identifier)
        .join("browser-status")
        .join("link"))
}

#[derive(Default)]
struct Service(Mutex<Option<Listener>>, Mutex<Option<Listener>>);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    version: u8,
    action: String,
}

fn host(input: &mut impl Read, output: &mut impl Write, path: &Path) -> io::Result<()> {
    let mut len = [0; 4];
    input.read_exact(&mut len)?;
    let len = u32::from_ne_bytes(len);
    if len == 0 || len > 256 {
        return Err(io::Error::other("Invalid browser status frame length."));
    }
    let mut frame = vec![0; len as usize];
    input.read_exact(&mut frame)?;
    let request: Request = serde_json::from_slice(&frame)?;
    if request.version != 1 || !matches!(request.action.as_str(), "status" | "readBackendChainsTor")
    {
        return Err(io::Error::other("Unsupported browser status request."));
    }
    let body = if request.action == "status" {
        let mut received = [0u8; STATUS.len()];
        let available =
            receive(path, &mut received, Duration::from_secs(1)).is_ok() && received == STATUS;
        serde_json::json!({"version":1,"desktop": if available {"available"} else {"unavailable"}})
    } else {
        let mut byte = [255u8];
        let mask = (receive(
            &path.with_file_name("backend-read"),
            &mut byte,
            Duration::from_secs(6),
        )
        .is_ok()
            && byte[0] < 32)
            .then_some(byte[0]);
        serde_json::json!({"version":1,"enabledChains":mask})
    };
    let body = serde_json::to_vec(&body)?;
    output.write_all(&(body.len() as u32).to_ne_bytes())?;
    output.write_all(&body)?;
    output.flush()
}

#[derive(Serialize)]
struct Manifest<'a> {
    name: &'static str,
    description: &'static str,
    path: &'a Path,
    #[serde(rename = "type")]
    kind: &'static str,
    allowed_origins: [&'static str; 1],
}

#[cfg(unix)]
fn register(root: &Path) -> io::Result<()> {
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};

    if !root.is_absolute() {
        return Err(io::Error::other("Browser data directory must be absolute."));
    }
    let path = host_executable()?;
    let folder = root.join("NativeMessagingHosts");
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&folder)?;
    let manifest = serde_json::to_vec_pretty(&Manifest {
        name: HOST,
        description: "Smirk Desktop availability",
        path: &path,
        kind: "stdio",
        allowed_origins: [ORIGIN],
    })?;
    let file = folder.join(format!("{HOST}.json"));
    let replace = match fs::symlink_metadata(&file) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => false,
        Err(error) => return Err(error),
        Ok(meta) => {
            if !meta.is_file() || meta.len() > 4096 {
                return Err(io::Error::other("Unexpected browser status manifest."));
            }
            let existing = fs::read(&file)?;
            if existing == manifest {
                return Ok(());
            }
            // Linux AppImages retain their release-specific filenames after
            // upgrades. Renew only a registration with Smirk's exact schema.
            let owned = cfg!(target_os = "linux")
                && serde_json::from_slice::<serde_json::Value>(&existing).is_ok_and(|mut old| {
                    let Some(fields) = old.as_object_mut() else {
                        return false;
                    };
                    fields.remove("path").is_some_and(|path| {
                        path.as_str()
                            .is_some_and(|path| Path::new(path).is_absolute())
                    }) && serde_json::from_slice::<serde_json::Value>(&manifest).is_ok_and(
                        |mut new| {
                            new.as_object_mut().unwrap().remove("path");
                            old == new
                        },
                    )
                });
            if !owned {
                return Err(io::Error::other(
                    "A different Smirk host registration already exists for this browser.",
                ));
            }
            true
        }
    };
    let tmp = folder.join(format!(".{HOST}.{}.tmp", std::process::id()));
    let mut staged = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)?;
    let result = staged
        .write_all(&manifest)
        .and_then(|()| staged.sync_all())
        .and_then(|()| {
            if replace {
                fs::rename(&tmp, file)
            } else {
                fs::hard_link(&tmp, file)
            }
        });
    let _ = fs::remove_file(tmp);
    result
}

fn host_executable() -> io::Result<PathBuf> {
    #[cfg(target_os = "linux")]
    if let Some(path) = std::env::var_os("APPIMAGE") {
        let path = PathBuf::from(path);
        if !path.is_absolute() || !path.is_file() {
            return Err(io::Error::other(
                "The AppImage is no longer at its launch path.",
            ));
        }
        return path.canonicalize();
    }
    // Chromium accepts the Windows absolute path without the extended-length
    // prefix that fs::canonicalize adds.
    #[cfg(windows)]
    return std::env::current_exe();
    #[cfg(unix)]
    std::env::current_exe()?.canonicalize()
}

fn register_browser(choice: &str) -> io::Result<()> {
    #[cfg(windows)]
    return windows::register(choice);
    #[cfg(unix)]
    {
        let (base, chrome) = if cfg!(target_os = "macos") {
            (dirs::data_dir(), "Google/Chrome")
        } else {
            (dirs::config_dir(), "google-chrome")
        };
        let dir = if choice == "chrome" {
            chrome
        } else {
            "BraveSoftware/Brave-Browser"
        };
        register(
            &base
                .ok_or_else(|| io::Error::other("Cannot locate browser data directory."))?
                .join(dir),
        )
    }
}

/// Runs before Tauri or wallet storage is initialized. Recognize rejected
/// Chromium extension origins too, so they never launch a wallet window.
pub fn native_entry() -> Option<Result<(), String>> {
    let mut args = std::env::args_os().skip(1);
    let flag = args.next()?;
    if flag == "--register-browser-status-host" {
        return Some(match (args.next(), args.next()) {
            (Some(choice), None) if matches!(choice.to_str(), Some("chrome" | "brave")) => {
                register_browser(choice.to_str().unwrap()).map_err(|e| e.to_string())
            }
            _ => Err("Usage: --register-browser-status-host <chrome|brave>".into()),
        });
    }
    #[cfg(unix)]
    if flag == "--install-browser-status-host" {
        return Some(match (args.next(), args.next()) {
            (Some(root), None) => register(Path::new(&root)).map_err(|e| e.to_string()),
            _ => {
                Err("Usage: --install-browser-status-host <absolute browser data directory>".into())
            }
        });
    }
    if !flag.to_string_lossy().starts_with("chrome-extension:") {
        return None;
    }
    if flag != ORIGIN {
        return Some(Err("Unregistered extension origin.".into()));
    }
    Some(
        socket_path(crate::application::compiled_config()).and_then(|path| {
            host(&mut io::stdin().lock(), &mut io::stdout().lock(), &path)
                .map_err(|e| e.to_string())
        }),
    )
}

pub(crate) fn caller(webview: &tauri::Webview) -> Result<(), String> {
    if webview.label() != "main"
        || webview.window().label() != "main"
        || !webview
            .url()
            .is_ok_and(|u| crate::application::is_bundled_main_document(&u))
    {
        return Err("Only the bundled wallet window can change browser status sharing.".into());
    }
    Ok(())
}

#[tauri::command]
fn enabled(webview: tauri::Webview, state: tauri::State<'_, Service>) -> Result<bool, String> {
    caller(&webview)?;
    Ok(state
        .0
        .lock()
        .map_err(|_| "Browser status state is unavailable.")?
        .is_some())
}

#[tauri::command]
fn set(
    webview: tauri::Webview,
    state: tauri::State<'_, Service>,
    choice: &str,
) -> Result<bool, String> {
    caller(&webview)?;
    let mut service = state
        .0
        .lock()
        .map_err(|_| "Browser status state is unavailable.")?;
    match choice {
        "off" => {
            state
                .1
                .lock()
                .map_err(|_| "Browser read state unavailable.")?
                .take();
            service.take();
            return Ok(false);
        }
        "chrome" | "brave" => register_browser(choice).map_err(|e| e.to_string())?,
        #[cfg(unix)]
        "registered" => (),
        _ => return Err("Unknown browser registration.".into()),
    }
    if service.is_none() {
        *service = Some(
            Listener::start(socket_path(webview.app_handle().config())?)
                .map_err(|e| e.to_string())?,
        );
    }
    Ok(true)
}

#[tauri::command]
fn read_enabled(webview: tauri::Webview, state: tauri::State<'_, Service>) -> Result<bool, String> {
    caller(&webview)?;
    Ok(state
        .1
        .lock()
        .map_err(|_| "Browser read state unavailable.")?
        .is_some())
}

#[tauri::command]
async fn allow_read(
    webview: tauri::Webview,
    state: tauri::State<'_, Service>,
    allow: bool,
) -> Result<bool, String> {
    caller(&webview)?;
    if !allow {
        state
            .1
            .lock()
            .map_err(|_| "Browser read state unavailable.")?
            .take();
        return Ok(false);
    }
    #[cfg(not(feature = "private-transport"))]
    return Err("Tor is unavailable in this build.".into());
    #[cfg(feature = "private-transport")]
    {
        let app = webview.app_handle().clone();
        let approved = crate::private_transport::linked_backend(
            &app.state::<crate::private_transport::Owner>(),
        )
        .await
        .map_err(|_| "Enable desktop Tor and select a supported backend first.")?;
        let status = state.0.lock().map_err(|_| "Browser status unavailable.")?;
        if status.is_none() {
            return Err("Enable browser status sharing first.".into());
        }
        let mut read = state
            .1
            .lock()
            .map_err(|_| "Browser read state unavailable.")?;
        if read.is_none() {
            let path = socket_path(app.config())?.with_file_name("backend-read");
            *read =
                Some(
                    Listener::serve(path, move || {
                        let owner = app.state::<crate::private_transport::Owner>();
                        vec![tauri::async_runtime::block_on(
                            crate::private_transport::linked_chains(&owner, &approved),
                        )
                        .unwrap_or(255)]
                    })
                    .map_err(|_| "Could not start browser reads.")?,
                );
        }
        Ok(true)
    }
}

pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("browser-status")
        .setup(|app, _| {
            app.manage(Service::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            enabled,
            set,
            read_enabled,
            allow_read
        ])
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(body: &[u8]) -> Vec<u8> {
        [(body.len() as u32).to_ne_bytes().as_slice(), body].concat()
    }
    #[test]
    fn status_protocol_rejects_unknown_or_oversized_messages() {
        let path = Path::new("/unused");
        for frame in [
            request(br#"{"version":2,"action":"status"}"#),
            request(br#"{"version":1,"action":"status","url":"anything"}"#),
            request(br#"{"version":1,"action":"sign"}"#),
            request(
                br#"{"version":1,"action":"readBackendChainsTor","url":"https://bad.invalid"}"#,
            ),
            257u32.to_ne_bytes().to_vec(),
        ] {
            let mut output = Vec::new();
            assert!(host(&mut &frame[..], &mut output, path).is_err());
            assert!(output.is_empty());
        }
    }
    #[test]
    fn status_alone_never_grants_a_backend_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("private").join("link");
        let _status = Listener::start(path.clone()).unwrap();
        let probe = || {
            let mut output = Vec::new();
            host(
                &mut &request(br#"{"version":1,"action":"readBackendChainsTor"}"#)[..],
                &mut output,
                &path,
            )
            .unwrap();
            serde_json::from_slice::<serde_json::Value>(&output[4..]).unwrap()["enabledChains"]
                .clone()
        };
        assert!(probe().is_null());
        let grant = Listener::serve(path.with_file_name("backend-read"), || vec![10]).unwrap();
        assert_eq!(probe(), 10);
        drop(grant);
        assert!(probe().is_null());
    }

    #[test]
    fn status_requires_a_live_desktop_opt_in() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("b").join("s");
        let probe = || {
            let mut answer = Vec::new();
            host(
                &mut &request(br#"{"version":1,"action":"status"}"#)[..],
                &mut answer,
                &path,
            )
            .unwrap();
            assert_eq!(
                u32::from_ne_bytes(answer[..4].try_into().unwrap()) as usize,
                answer.len() - 4
            );
            serde_json::from_slice::<serde_json::Value>(&answer[4..]).unwrap()
        };
        assert_eq!(
            probe(),
            serde_json::json!({"desktop":"unavailable","version":1})
        );
        let enabled = Listener::start(path.clone()).unwrap();
        assert_eq!(
            probe(),
            serde_json::json!({"desktop":"available","version":1})
        );
        drop(enabled);
        assert_eq!(
            probe(),
            serde_json::json!({"desktop":"unavailable","version":1})
        );
    }
}
