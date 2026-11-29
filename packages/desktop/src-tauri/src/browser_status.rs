//! macOS Chromium native messaging with separate, session-only desktop grants.
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, DirBuilder, OpenOptions},
    io::{self, ErrorKind, Read, Write},
    os::unix::{
        ffi::OsStrExt,
        fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt},
        io::AsRawFd,
        net::{UnixListener, UnixStream},
    },
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::Duration,
};
use tauri::Manager;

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

fn private_directory(dir: &Path) -> io::Result<()> {
    match DirBuilder::new().mode(0o700).create(dir) {
        Ok(()) => (),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e),
    }
    let info = fs::symlink_metadata(dir)?;
    if !info.is_dir() || info.uid() != unsafe { libc::geteuid() } || info.mode() & 0o077 != 0 {
        return Err(io::Error::new(
            ErrorKind::PermissionDenied,
            "The browser status directory must be private to this user.",
        ));
    }
    Ok(())
}

// Darwin exposes the peer PID on a connected local socket. A status claim
// is accepted only from the same installed executable as this host.
fn same_executable(stream: &UnixStream) -> bool {
    let mut uid: libc::uid_t = 0;
    let mut gid: libc::gid_t = 0;
    if unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) } != 0
        || uid != unsafe { libc::geteuid() }
    {
        return false;
    }
    let mut pid: libc::pid_t = 0;
    let mut size = size_of_val(&pid) as libc::socklen_t;
    let mut path = [0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let read = unsafe {
        if libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_LOCAL,
            libc::LOCAL_PEERPID,
            (&mut pid as *mut libc::pid_t).cast(),
            &mut size,
        ) != 0
            || pid <= 0
        {
            return false;
        }
        libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32)
    };
    if read <= 0 {
        return false;
    }
    let Some(end) = path.iter().position(|&b| b == 0) else {
        return false;
    };
    let peer = fs::metadata(std::ffi::OsStr::from_bytes(&path[..end]));
    let current = std::env::current_exe().and_then(fs::metadata);
    matches!((peer, current), (Ok(a), Ok(b)) if a.dev() == b.dev() && a.ino() == b.ino())
}

struct Listener {
    path: PathBuf,
    active: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Listener {
    fn start(path: PathBuf) -> io::Result<Self> {
        Self::serve(path, || STATUS.to_vec())
    }

    fn serve(path: PathBuf, reply: impl Fn() -> Vec<u8> + Send + 'static) -> io::Result<Self> {
        private_directory(path.parent().unwrap())?;
        // The wallet store already excludes another desktop process for this
        // profile. Remove only our stale socket after an unclean shutdown.
        if let Ok(meta) = fs::symlink_metadata(&path) {
            if !meta.file_type().is_socket() || meta.uid() != unsafe { libc::geteuid() } {
                return Err(io::Error::new(
                    ErrorKind::AlreadyExists,
                    "Unexpected browser status path.",
                ));
            }
            fs::remove_file(&path)?;
        }
        let socket = UnixListener::bind(&path)?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
        let active = Arc::new(AtomicBool::new(true));
        let running = Arc::clone(&active);
        let worker = thread::Builder::new()
            .name("browser-status".into())
            .spawn(move || {
                for connection in socket.incoming() {
                    if !running.load(Ordering::Acquire) {
                        break;
                    }
                    match connection {
                        Ok(mut stream) if same_executable(&stream) => {
                            if stream
                                .set_write_timeout(Some(Duration::from_secs(1)))
                                .is_ok()
                            {
                                let body = reply();
                                if running.load(Ordering::Acquire) {
                                    let _ = stream.write_all(&body);
                                }
                            }
                        }
                        Err(e) if e.kind() != ErrorKind::Interrupted => break,
                        _ => (),
                    }
                }
            })?;
        Ok(Self {
            path,
            active,
            thread: Some(worker),
        })
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Release);
        // Wake accept before joining. No polling while idle.
        if UnixStream::connect(&self.path).is_ok() {
            if let Some(worker) = self.thread.take() {
                let _ = worker.join();
            }
        }
        let _ = fs::remove_file(&self.path);
    }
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
        let available = UnixStream::connect(path).is_ok_and(|mut stream| {
            let mut received = [0u8; STATUS.len()];
            same_executable(&stream)
                && stream
                    .set_read_timeout(Some(Duration::from_secs(1)))
                    .is_ok()
                && stream.read_exact(&mut received).is_ok()
                && received == STATUS
        });
        serde_json::json!({"version":1,"desktop": if available {"available"} else {"unavailable"}})
    } else {
        let mask = UnixStream::connect(path.with_file_name("backend-read"))
            .ok()
            .and_then(|mut stream| {
                if !same_executable(&stream) {
                    return None;
                }
                stream.set_read_timeout(Some(Duration::from_secs(6))).ok()?;
                let mut byte = [0u8];
                stream.read_exact(&mut byte).ok()?;
                (byte[0] < 32).then_some(byte[0])
            });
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

fn register(root: &Path) -> io::Result<()> {
    if !root.is_absolute() {
        return Err(io::Error::other("Browser data directory must be absolute."));
    }
    let path = std::env::current_exe()?.canonicalize()?;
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
    if file.try_exists()? {
        let meta = fs::symlink_metadata(&file)?;
        if meta.is_file() && meta.len() == manifest.len() as u64 && fs::read(&file)? == manifest {
            return Ok(());
        }
        return Err(io::Error::other(
            "A different Smirk host registration already exists for this browser.",
        ));
    }
    let tmp = folder.join(format!(".{HOST}.{}.tmp", std::process::id()));
    let mut staged = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)?;
    let result = staged
        .write_all(&manifest)
        .and_then(|()| staged.sync_all())
        .and_then(|()| fs::hard_link(&tmp, file));
    let _ = fs::remove_file(tmp);
    result
}

/// Runs before Tauri or wallet storage is initialized. Recognize rejected
/// Chromium extension origins too, so they never launch a wallet window.
pub fn native_entry() -> Option<Result<(), String>> {
    let mut args = std::env::args_os().skip(1);
    let flag = args.next()?;
    if flag == "--install-browser-status-host" {
        return Some(match (args.next(), args.next()) {
            (Some(root), None) => register(Path::new(&root)).map_err(|e| e.to_string()),
            _ => {
                Err("Usage: --install-browser-status-host <absolute browser data directory>".into())
            }
        });
    }
    if !flag.as_bytes().starts_with(b"chrome-extension:") {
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

fn caller(webview: &tauri::Webview) -> Result<(), String> {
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
        "chrome" | "brave" => {
            let dir = if choice == "chrome" {
                "Google/Chrome"
            } else {
                "BraveSoftware/Brave-Browser"
            };
            register(
                &dirs::data_dir()
                    .ok_or("Cannot locate browser data directory.")?
                    .join(dir),
            )
            .map_err(|e| e.to_string())?;
        }
        // An owner with a custom browser data directory has already installed
        // the manifest there with --install-browser-status-host.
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
