//! Dedicated native messaging host. The status listener has no route to this socket.
use crate::browser_status::caller;
#[cfg(unix)]
use crate::browser_status::unix::{same_executable, Listener};
#[cfg(windows)]
use crate::browser_status::windows::{self, Listener};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
#[cfg(unix)]
use std::os::unix::{
    fs::{symlink, OpenOptionsExt},
    net::UnixStream,
};
use std::{
    ffi::OsStr,
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{mpsc, Arc, Mutex},
    time::Duration,
};
use tauri::{Emitter, Manager};

const HOST: &str = "cash.smirk.wallet_signer";
const ORIGIN: &str = "chrome-extension://mbohhckapcchfmanheggbkekofhajnci";
const FIREFOX_ID: &str = "wallet@smirk.cash";
const FIREFOX_IDENTITY: &str = "firefox-addon:wallet@smirk.cash";
#[derive(Clone, Copy, PartialEq, Debug)]
enum Browser {
    Chromium,
    Firefox,
}
impl Browser {
    fn identity(self) -> &'static str {
        match self {
            Self::Chromium => ORIGIN,
            Self::Firefox => FIREFOX_IDENTITY,
        }
    }
}
const TIMEOUT: Duration = Duration::from_secs(60);
fn invalid() -> io::Error {
    io::Error::other("Invalid desktop signer request.")
}
fn frame(input: &mut impl Read) -> io::Result<Vec<u8>> {
    let mut n = [0; 4];
    input.read_exact(&mut n)?;
    let n = u32::from_ne_bytes(n) as usize;
    if !(1..=2048).contains(&n) {
        return Err(invalid());
    }
    let mut bytes = vec![0; n];
    input.read_exact(&mut bytes)?;
    Ok(bytes)
}
fn send(output: &mut impl Write, bytes: &[u8]) -> io::Result<()> {
    if bytes.is_empty() || bytes.len() > 2048 {
        return Err(invalid());
    }
    output.write_all(&(bytes.len() as u32).to_ne_bytes())?;
    output.write_all(bytes)?;
    output.flush()
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Wire {
    version: u8,
    action: String,
    link_token: String,
    origin: Option<String>,
    challenge: Option<String>,
    message: Option<String>,
    recipient: Option<String>,
    amount_sats: Option<String>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    id: String,
    action: String,
    link_hash: String,
    origin: Option<String>,
    challenge: Option<String>,
    message: Option<String>,
    recipient: Option<String>,
    amount_sats: Option<String>,
}
fn hex32(v: &str) -> bool {
    v.len() == 64
        && v.bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
fn request_for(browser: Browser, bytes: &[u8]) -> io::Result<Request> {
    let w: Wire = serde_json::from_slice(bytes)?;
    if w.version != 1 || !hex32(&w.link_token) {
        return Err(invalid());
    }
    if w.action != "openBtcPaymentDraft" && (w.recipient.is_some() || w.amount_sats.is_some()) {
        return Err(invalid());
    }
    if !matches!(w.action.as_str(),"signWebsiteLogin"|"signNostrNote"|"readSwapOffer"|"reviewSwapOffer") && w.message.is_some() {
        return Err(invalid());
    }
    match w.action.as_str() {
        "readSwapOffer" if w.origin.as_deref()==Some(browser.identity()) && w.challenge.as_deref().is_some_and(hex32)
            && w.message.as_deref().is_none_or(hex32) => (),
        "reviewSwapOffer" if w.origin.as_deref()==Some(browser.identity()) && w.challenge.as_deref().is_some_and(hex32)
            && w.message.as_ref().is_some_and(|s| s.len()<=1024 && s.starts_with('{')) => (),
        "openSwap" if w.origin.as_deref() == Some(browser.identity()) && w.challenge.as_deref().is_some_and(hex32) => (),
        "shareNostrIdentity" | "signNostrNote" if w.challenge.as_deref().is_some_and(hex32)
            && w.origin.as_ref().is_some_and(|s| s.len() <= 255 && url::Url::parse(s).is_ok_and(|u| u.scheme()=="https" && u.origin().ascii_serialization()==*s))
            && (w.action == "shareNostrIdentity" || w.message.as_ref().is_some_and(|s| s.len() <= 1300)) => (),
        "signWebsiteLogin" if w.challenge.as_deref().is_some_and(hex32)
            && w.origin.as_ref().is_some_and(|s| s.len() <= 255 && url::Url::parse(s).is_ok_and(|u| u.scheme()=="https" && u.origin().ascii_serialization()==*s))
            && w.message.as_ref().is_some_and(|s| s.len() <= 512 && s.starts_with("Smirk Authentication Challenge\n")) => (),

        "openBtcPaymentDraft"
            if w.origin.as_deref() == Some(browser.identity())
                && w.challenge.as_deref().is_some_and(hex32)
                && w.recipient.as_ref().is_some_and(|r| {
                    (14..=90).contains(&r.len()) && r.bytes().all(|b| b.is_ascii_alphanumeric())
                })
                && w.amount_sats.as_ref().is_some_and(|n| {
                    !n.starts_with('0')
                        && n.bytes().all(|b| b.is_ascii_digit())
                        && n.parse::<u64>()
                            .is_ok_and(|v| v > 0 && v <= 2_100_000_000_000_000)
                }) =>
        {
            ()
        }
        "pair" | "pairTor" | "requireTor" | "useDesktopNetwork" | "status" | "revoke" | "readTorMarket" | "readTorFeed" if w.origin.is_none() && w.challenge.is_none() => (),
        "receivePrimaryBtc"
            if w.origin.as_deref() == Some(browser.identity())
                && w.challenge.as_deref().is_some_and(hex32) =>
        {
            ()
        }
        "signProof"
            if w.challenge.as_deref().is_some_and(hex32)
                && w.origin.as_deref().is_some_and(|s| {
                    s == browser.identity()
                        || s.len() <= 255
                            && url::Url::parse(s).is_ok_and(|u| {
                                u.scheme() == "https" && u.origin().ascii_serialization() == s
                            })
                }) =>
        {
            ()
        }
        _ => return Err(invalid()),
    }
    use rand_core::{OsRng, RngCore};
    let mut nonce = [0; 16];
    OsRng.fill_bytes(&mut nonce);
    let link_hash = hex::encode(Sha256::digest(format!(
        "{}:{}",
        if browser == Browser::Firefox {
            "smirk-desktop-pair-firefox-v1"
        } else {
            "smirk-desktop-pair-v1"
        },
        w.link_token
    )));
    Ok(Request {
        id: hex::encode(nonce),
        action: w.action,
        link_hash,
        origin: w.origin,
        challenge: w.challenge,
        message: w.message,
        recipient: w.recipient,
        amount_sats: w.amount_sats,
    })
}
#[cfg(unix)]
fn bounded_socket_path(path: PathBuf) -> PathBuf {
    use std::os::unix::ffi::OsStrExt;
    let bytes = path.as_os_str().as_bytes();
    // Darwin has 104 bytes for sun_path, including its terminator. Use
    // the same deterministic fallback for long profiles on Linux.
    if bytes.len() < 104 {
        return path;
    }
    let uid = unsafe { libc::geteuid() };
    let digest = hex::encode(Sha256::digest(bytes));
    // Listener::serve_stream verifies the directory is private and owned
    // by this user before binding. Both peers still check the executable.
    Path::new("/tmp")
        .join(format!("smirk-signer-{uid}-{digest}"))
        .join("link")
}

fn socket_path() -> io::Result<PathBuf> {
    let id = &crate::application::compiled_config().identifier;
    let path = dirs::data_dir()
        .ok_or_else(invalid)?
        .join(id)
        .join("desktop-signer")
        .join("link");
    #[cfg(unix)]
    return Ok(bounded_socket_path(path));
    #[cfg(windows)]
    return Ok(path);
}
fn state(s: &str) -> Value {
    json!({"version":1,"state":s})
}
#[cfg(windows)]
fn windows_frame(stream: &mut fs::File, timeout: Duration) -> io::Result<Vec<u8>> {
    let mut size = [0; 4];
    windows::read_exact_timeout(stream, &mut size, timeout)?;
    let n = u32::from_ne_bytes(size) as usize;
    if !(1..=2048).contains(&n) {
        return Err(invalid());
    }
    let mut bytes = vec![0; n];
    windows::read_exact_timeout(stream, &mut bytes, Duration::from_secs(2))?;
    Ok(bytes)
}
fn exchange(browser: Browser, bytes: &[u8]) -> io::Result<Vec<u8>> {
    request_for(browser, bytes)?;
    #[cfg(unix)]
    let mut stream = {
        let s = UnixStream::connect(socket_path()?)?;
        if !same_executable(&s) {
            return Err(invalid());
        }
        s.set_read_timeout(Some(TIMEOUT + Duration::from_secs(2)))?;
        s.set_write_timeout(Some(Duration::from_secs(2)))?;
        s
    };
    #[cfg(windows)]
    let mut stream = windows::verified_connection(&socket_path()?, Duration::from_secs(2), true)?;
    stream.write_all(&[if browser == Browser::Firefox { 2 } else { 1 }])?;
    send(&mut stream, bytes)?;
    #[cfg(unix)]
    return frame(&mut stream);
    #[cfg(windows)]
    return windows_frame(&mut stream, TIMEOUT + Duration::from_secs(2));
}
#[cfg(any(target_os = "linux", all(test, unix)))]
fn appimage_launcher(image: &Path) -> io::Result<String> {
    let path = image.to_str().ok_or_else(invalid)?;
    if !image.is_absolute() || path.chars().any(char::is_control) {
        return Err(invalid());
    }
    Ok(format!(
        "#!/bin/sh\nexec '{}' --desktop-signer-native \"$@\"\n",
        path.replace('\'', "'\\''")
    ))
}
#[cfg(unix)]
fn install_launcher(launcher: &Path) -> io::Result<()> {
    #[cfg(target_os = "linux")]
    if let Some(image) = std::env::var_os("APPIMAGE") {
        use std::os::unix::fs::MetadataExt;
        let path = PathBuf::from(image);
        if !path.is_absolute() || !path.is_file() {
            return Err(invalid());
        }
        let content = appimage_launcher(&path.canonicalize()?)?;
        if let Ok(meta) = fs::symlink_metadata(launcher) {
            if meta.is_file()
                && meta.uid() == unsafe { libc::geteuid() }
                && meta.mode() & 0o077 == 0
                && meta.len() == content.len() as u64
                && fs::read(launcher)? == content.as_bytes()
            {
                return Ok(());
            }
            return Err(io::Error::other("Unexpected desktop signer launcher."));
        }
        let tmp = launcher.with_extension(format!("{}.tmp", std::process::id()));
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o700)
            .open(&tmp)?;
        let result = file
            .write_all(content.as_bytes())
            .and_then(|()| file.sync_all())
            .and_then(|()| fs::hard_link(&tmp, launcher));
        let _ = fs::remove_file(tmp);
        return result;
    }
    let exe = std::env::current_exe()?.canonicalize()?;
    match symlink(&exe, launcher) {
        Ok(()) => (),
        Err(e)
            if e.kind() == io::ErrorKind::AlreadyExists
                && fs::read_link(launcher).is_ok_and(|p| p == exe) =>
        {
            ()
        }
        Err(e) => return Err(e),
    }
    Ok(())
}
fn write_registration(dir: &Path, browser: Browser, launcher: &Path) -> io::Result<PathBuf> {
    let mut manifest = json!({"name":HOST,"description":"Smirk Desktop approved identity proofs","path":launcher,"type":"stdio"});
    match browser {
        Browser::Chromium => manifest["allowed_origins"] = json!([format!("{ORIGIN}/")]),
        Browser::Firefox => manifest["allowed_extensions"] = json!([FIREFOX_ID]),
    }
    let path = dir.join(format!("{HOST}.json"));
    let bytes = serde_json::to_vec_pretty(&manifest)?;
    if let Ok(meta) = fs::symlink_metadata(&path) {
        if meta.is_file() && meta.len() == bytes.len() as u64 && fs::read(&path)? == bytes {
            return Ok(path);
        }
        return Err(io::Error::other(
            "Another native host manifest occupies this path.",
        ));
    }
    let mut opts = fs::OpenOptions::new();
    #[cfg(unix)]
    opts.mode(0o600);
    let mut file = opts.write(true).create_new(true).open(&path)?;
    file.write_all(&bytes)?;
    file.sync_all()?;
    Ok(path)
}
#[cfg(unix)]
fn register(root: &Path, browser: Browser) -> io::Result<()> {
    if !root.is_absolute() || (browser == Browser::Chromium && !root.is_dir()) {
        return Err(invalid());
    }
    let dir = root.join(if browser == Browser::Firefox {
        if cfg!(target_os = "macos") {
            "NativeMessagingHosts"
        } else {
            "native-messaging-hosts"
        }
    } else {
        "NativeMessagingHosts"
    });
    fs::create_dir_all(&dir)?;
    let launcher = dir.join(HOST);
    install_launcher(&launcher)?;
    write_registration(&dir, browser, &launcher)?;
    Ok(())
}
#[cfg(windows)]
fn register_windows(choice: &str) -> io::Result<()> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let (key, browser) = match choice {
        "firefox" => (r"Software\Mozilla", Browser::Firefox),
        "brave" => (r"Software\BraveSoftware\Brave-Browser", Browser::Chromium),
        "chrome" => (r"Software\Google\Chrome", Browser::Chromium),
        _ => return Err(invalid()),
    };
    let exe = std::env::current_exe()?;
    let base = dirs::data_local_dir()
        .ok_or_else(invalid)?
        .join(&crate::application::compiled_config().identifier)
        .join("desktop-signer");
    // Give Chromium a distinct entry point while keeping its process identity
    // exactly equal to the installed desktop executable on NTFS.
    let (volume, high, low) = windows::file_identity(&exe)?;
    let dir = base
        .join(format!("{volume:x}-{high:x}-{low:x}"))
        .join(choice);
    fs::create_dir_all(&dir)?;
    let launcher = dir.join(format!("{HOST}.exe"));
    match fs::hard_link(&exe, &launcher) {
        Ok(()) => (),
        Err(e)
            if e.kind() == io::ErrorKind::AlreadyExists && windows::same_file(&exe, &launcher)? =>
        {
            ()
        }
        Err(e) => return Err(e),
    }
    let path = write_registration(&dir, browser, &launcher)?;
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(format!(r"{key}\NativeMessagingHosts\{HOST}"))?;
    key.set_value("", &path.as_os_str())
}
fn browser_caller(arg: &OsStr, rest: &[std::ffi::OsString]) -> io::Result<Browser> {
    if arg == format!("{ORIGIN}/").as_str() {
        if rest.is_empty()
            || (cfg!(windows)
                && rest.len() == 1
                && rest[0]
                    .to_str()
                    .and_then(|a| a.strip_prefix("--parent-window="))
                    .is_some_and(|id| id.parse::<u64>().is_ok()))
        {
            return Ok(Browser::Chromium);
        }
    }
    let manifest = Path::new(arg);
    if manifest.is_absolute()
        && manifest.file_name() == Some(OsStr::new("cash.smirk.wallet_signer.json"))
        && rest.len() == 1
        && rest[0] == FIREFOX_ID
    {
        return Ok(Browser::Firefox);
    }
    Err(invalid())
}
pub fn native_entry() -> Option<io::Result<()>> {
    let mut args = std::env::args_os();
    let entry = args.next()?;
    let arg = args.next()?;
    #[cfg(unix)]
    if arg == "--install-desktop-signer-host" || arg == "--install-desktop-signer-firefox-host" {
        return Some(match (args.next(), args.next()) {
            (Some(root), None) => register(
                Path::new(&root),
                if arg == "--install-desktop-signer-firefox-host" {
                    Browser::Firefox
                } else {
                    Browser::Chromium
                },
            ),
            _ => Err(invalid()),
        });
    }
    let arg = if arg == "--desktop-signer-native" {
        match args.next() {
            Some(arg) => arg,
            None => return Some(Err(invalid())),
        }
    } else if Path::new(&entry).file_name()
        == Some(OsStr::new(if cfg!(windows) {
            "cash.smirk.wallet_signer.exe"
        } else {
            HOST
        }))
    {
        arg
    } else {
        return None;
    };
    Some((|| {
        let browser = browser_caller(&arg, &args.collect::<Vec<_>>())?;
        let bytes = frame(&mut io::stdin().lock())?;
        let reply = exchange(browser, &bytes)
            .unwrap_or_else(|_| state("unavailable").to_string().into_bytes());
        send(&mut io::stdout().lock(), &reply)
    })())
}
type Pending = Arc<Mutex<Option<(String, mpsc::Sender<Value>)>>>;
#[derive(Default)]
struct Service {
    listener: Mutex<Option<Listener>>,
    pending: Pending,
}
#[tauri::command]
fn register_browser(webview: tauri::Webview, browser: String) -> Result<(), String> {
    caller(&webview)?;
    #[cfg(windows)]
    return register_windows(&browser).map_err(|e| format!("Could not register the browser: {e}"));
    #[cfg(unix)]
    {
        let (base, chrome, firefox_root) = if cfg!(target_os = "macos") {
            (
                dirs::data_dir(),
                "Google/Chrome",
                dirs::data_dir().map(|p| p.join("Mozilla")),
            )
        } else {
            (
                dirs::config_dir(),
                "google-chrome",
                dirs::home_dir().map(|p| p.join(".mozilla")),
            )
        };
        let (root, client) = match browser.as_str() {
            "chrome" => (base.map(|p| p.join(chrome)), Browser::Chromium),
            "brave" => (
                base.map(|p| p.join("BraveSoftware/Brave-Browser")),
                Browser::Chromium,
            ),
            "firefox" => (firefox_root, Browser::Firefox),
            _ => return Err("Unknown browser.".into()),
        };
        register(&root.ok_or("Browser data unavailable.")?, client)
            .map_err(|e| format!("Could not register the browser: {e}"))
    }
}
#[tauri::command]
fn listen(webview: tauri::Webview, state: tauri::State<'_, Service>) -> Result<(), String> {
    caller(&webview)?;
    let mut live = state.listener.lock().map_err(|_| "Signer unavailable.")?;
    if live.is_some() {
        return Ok(());
    }
    let pending = state.pending.clone();
    *live = Some(
        Listener::serve_stream(
            socket_path().map_err(|_| "No signer path.")?,
            #[cfg(windows)]
            true,
            move |stream, active| {
                let reply = (|| -> Option<Value> {
                    let mut identity = [0];
                    #[cfg(unix)]
                    let bytes = {
                        stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
                        stream.read_exact(&mut identity).ok()?;
                        frame(stream).ok()?
                    };
                    #[cfg(windows)]
                    let bytes = {
                        windows::read_exact_timeout(stream, &mut identity, Duration::from_secs(2))
                            .ok()?;
                        windows_frame(stream, Duration::from_secs(2)).ok()?
                    };
                    let browser = match identity {
                        [1] => Browser::Chromium,
                        [2] => Browser::Firefox,
                        _ => return None,
                    };
                    let req = request_for(browser, &bytes).ok()?;
                    let (tx, rx) = mpsc::channel();
                    let id = req.id.clone();
                    *pending.lock().ok()? = Some((id, tx));
                    let result = webview
                        .emit_to("main", "desktop-signer-request", req)
                        .ok()
                        .and_then(|_| rx.recv_timeout(TIMEOUT).ok());
                    pending.lock().ok()?.take();
                    result
                })()
                .unwrap_or_else(|| self::state("unavailable"));
                if active.load(std::sync::atomic::Ordering::Acquire) {
                    let _ = send(stream, reply.to_string().as_bytes());
                }
            },
        )
        .map_err(|_| "Could not start desktop signer.")?,
    );
    Ok(())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    pubkey: Option<String>,
    sig: Option<String>,
    report: Option<String>,
    version: u8,
    state: String,
    asset: Option<String>,
    address: Option<String>,
    signature: Option<String>,
}
#[tauri::command]
fn finish(
    webview: tauri::Webview,
    state: tauri::State<'_, Service>,
    id: String,
    reply: Reply,
) -> Result<(), String> {
    caller(&webview)?;
    if !matches!(reply.state.as_str(),"nostrIdentity"|"nostrSigned") && (reply.pubkey.is_some() || reply.sig.is_some()) {
        return Err("Invalid signer reply.".into());
    }
    if !matches!(reply.state.as_str(),"torRead"|"swapOffer") && reply.report.is_some() {
        return Err("Unexpected desktop read result.".into());
    }
    let body = match reply.state.as_str() {
        "swapOffer" if reply.version==1 && reply.asset.is_none() && reply.address.is_none() && reply.signature.is_none()
            && reply.report.as_ref().is_some_and(|s| s.len()<=1024) => json!({"version":1,"state":"swapOffer","report":reply.report}),
        "torRead" if reply.version == 1 && reply.asset.is_none() && reply.address.is_none() && reply.signature.is_none()
            && reply.report.as_ref().is_some_and(|s| !s.is_empty() && s.len() <= 1024) =>
        {
            json!({"version":1,"state":"torRead","report":reply.report})
        }
        "nostrIdentity" | "nostrSigned" if reply.version==1 && reply.asset.is_none() && reply.address.is_none() && reply.signature.is_none()
            && reply.pubkey.as_deref().is_some_and(hex32) => {
                match (reply.state.as_str(),reply.sig) {
                    ("nostrIdentity",None) => json!({"version":1,"state":reply.state,"pubkey":reply.pubkey}),
                    ("nostrSigned",Some(sig)) if sig.len()==128 && sig.bytes().all(|b| b.is_ascii_hexdigit()) =>
                        json!({"version":1,"state":reply.state,"pubkey":reply.pubkey,"sig":sig}),
                    _ => return Err("Invalid Nostr signer reply.".into()),
                }
            }

        "paired" | "pairedTor" | "torRequired" | "unpaired" | "denied" | "unavailable" | "draftOpened" | "swapOpened" | "offerSelected"
            if reply.version == 1
                && reply.asset.is_none()
                && reply.address.is_none()
                && reply.signature.is_none() =>
        {
            self::state(&reply.state)
        }
        "signed" | "receiveAddress"
            if reply.version == 1
                && reply.asset.as_deref() == Some("btc")
                && reply.address.as_ref().is_some_and(|x| x.len() <= 100)
                && reply.signature.as_ref().is_some_and(|s| s.len() == 88) =>
        {
            json!({"version":1,"state":reply.state,"asset":"btc","address":reply.address,"signature":reply.signature})
        }
        _ => return Err("Invalid signer reply.".into()),
    };
    let mut slot = state.pending.lock().map_err(|_| "Signer unavailable.")?;
    if !slot.as_ref().is_some_and(|p| p.0 == id) {
        return Err("Approval expired.".into());
    }
    slot.take()
        .unwrap()
        .1
        .send(body)
        .map_err(|_| "Approval expired.".into())
}
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("desktop-signer")
        .setup(|app, _| {
            app.manage(Service::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![listen, finish, register_browser])
        .build()
}
#[cfg(test)]
mod tests {
    use super::*;
    fn request(bytes: &[u8]) -> io::Result<Request> {
        request_for(Browser::Chromium, bytes)
    }
    #[cfg(unix)]
    #[test]
    fn long_profile_paths_remain_distinct_and_fit_the_unix_socket_limit() {
        use std::os::unix::ffi::OsStrExt;
        let base = PathBuf::from("/home").join("long-profile".repeat(12));
        let left = bounded_socket_path(base.join("left"));
        let right = bounded_socket_path(base.join("right"));
        assert!(left.as_os_str().as_bytes().len() < 104);
        assert_ne!(left, right);
        let short = PathBuf::from("/private/profile/link");
        assert_eq!(bounded_socket_path(short.clone()), short);
    }
    #[test]
    fn firefox_sender_uses_its_signed_addon_id_and_distinct_pairing_grant() {
        let dir = tempfile::tempdir().unwrap();
        let path =
            write_registration(dir.path(), Browser::Firefox, &dir.path().join(HOST)).unwrap();
        let manifest: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(manifest["allowed_extensions"], json!([FIREFOX_ID]));
        assert!(manifest.get("allowed_origins").is_none());
        assert_eq!(
            browser_caller(path.as_os_str(), &[FIREFOX_ID.into()]).unwrap(),
            Browser::Firefox
        );
        assert!(browser_caller(path.as_os_str(), &["wrong@smirk.cash".into()]).is_err());
        assert!(browser_caller(OsStr::new("relative.json"), &[FIREFOX_ID.into()]).is_err());
        let token = hex::encode([0x55; 32]);
        let pair =
            serde_json::to_vec(&json!({"version":1,"action":"pair","linkToken":token})).unwrap();
        assert_ne!(
            request_for(Browser::Chromium, &pair).unwrap().link_hash,
            request_for(Browser::Firefox, &pair).unwrap().link_hash
        );
        let receive = serde_json::to_vec(&json!({"version":1,"action":"receivePrimaryBtc","linkToken":token,"challenge":token,"origin":FIREFOX_IDENTITY})).unwrap();
        assert!(request_for(Browser::Firefox, &receive).is_ok());
        assert!(request_for(Browser::Chromium, &receive).is_err());
    }
    #[test]
    #[cfg(unix)]
    fn appimage_launcher_preserves_arguments_and_path() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let image = dir.path().join("Smirk Wallet's AppImage");
        fs::write(&image, br#"#!/bin/sh
test "$#" = 3 && test "$1" = --desktop-signer-native && test "$2" = origin && test "$3" = 'argument with spaces'
"#).unwrap();
        fs::set_permissions(&image, fs::Permissions::from_mode(0o700)).unwrap();
        let wrapper = dir.path().join("host");
        fs::write(&wrapper, appimage_launcher(&image).unwrap()).unwrap();
        assert!(std::process::Command::new("/bin/sh")
            .arg(&wrapper)
            .arg("origin")
            .arg("argument with spaces")
            .status()
            .unwrap()
            .success());
    }
    #[test]
    fn paired_identity_has_a_domain_separated_match_code_and_no_raw_token() {
        let token = hex::encode([0x55; 32]);
        let req = request(
            &serde_json::to_vec(&json!({"version":1,"action":"pair","linkToken":token})).unwrap(),
        )
        .unwrap();
        assert_eq!(
            req.link_hash,
            hex::encode(Sha256::digest(format!("smirk-desktop-pair-v1:{token}")))
        );
        assert!(!serde_json::to_string(&req).unwrap().contains(&token));
    }
    #[test]
    fn frames_and_origins_are_bounded() {
        let mut frame_too_large = (2049u32).to_ne_bytes().as_slice().to_vec();
        assert!(frame(&mut frame_too_large.as_slice()).is_err());
        frame_too_large.clear();
        let token = hex::encode([0x33; 32]);
        for origin in [ORIGIN, "https://example.org"] {
            assert!(request(&serde_json::to_vec(&json!({"version":1,"action":"signProof","linkToken":token,"origin":origin,"challenge":token})).unwrap()).is_ok());
        }
        for origin in [
            "https://example.org/",
            "https://example.org/path",
            "http://example.org",
        ] {
            assert!(request(&serde_json::to_vec(&json!({"version":1,"action":"signProof","linkToken":token,"origin":origin,"challenge":token})).unwrap()).is_err());
        }
    }
}
