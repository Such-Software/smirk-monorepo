//! Dedicated native messaging host. The status listener has no route to this socket.
use crate::browser_status::{
    caller,
    unix::{same_executable, Listener},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsStr,
    fs,
    io::{self, Read, Write},
    os::unix::{
        fs::{symlink, OpenOptionsExt},
        net::UnixStream,
    },
    path::{Path, PathBuf},
    sync::{mpsc, Arc, Mutex},
    time::Duration,
};
use tauri::{Emitter, Manager};

const HOST: &str = "cash.smirk.wallet_signer";
const ORIGIN: &str = "chrome-extension://mbohhckapcchfmanheggbkekofhajnci";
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
fn request(bytes: &[u8]) -> io::Result<Request> {
    let w: Wire = serde_json::from_slice(bytes)?;
    if w.version != 1 || !hex32(&w.link_token) {
        return Err(invalid());
    }
    if w.action != "openBtcPaymentDraft" && (w.recipient.is_some() || w.amount_sats.is_some()) {
        return Err(invalid());
    }
    if !matches!(w.action.as_str(),"signWebsiteLogin"|"signNostrNote") && w.message.is_some() {
        return Err(invalid());
    }
    match w.action.as_str() {
        "openSwap" if w.origin.as_deref() == Some(ORIGIN) && w.challenge.as_deref().is_some_and(hex32) => (),
        "shareNostrIdentity" | "signNostrNote" if w.challenge.as_deref().is_some_and(hex32)
            && w.origin.as_ref().is_some_and(|s| s.len() <= 255 && url::Url::parse(s).is_ok_and(|u| u.scheme()=="https" && u.origin().ascii_serialization()==*s))
            && (w.action == "shareNostrIdentity" || w.message.as_ref().is_some_and(|s| s.len() <= 1300)) => (),
        "signWebsiteLogin" if w.challenge.as_deref().is_some_and(hex32)
            && w.origin.as_ref().is_some_and(|s| s.len() <= 255 && url::Url::parse(s).is_ok_and(|u| u.scheme()=="https" && u.origin().ascii_serialization()==*s))
            && w.message.as_ref().is_some_and(|s| s.len() <= 512 && s.starts_with("Smirk Authentication Challenge\n")) => (),

        "openBtcPaymentDraft"
            if w.origin.as_deref() == Some(ORIGIN)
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
        "pair" | "status" | "revoke" if w.origin.is_none() && w.challenge.is_none() => (),
        "receivePrimaryBtc"
            if w.origin.as_deref() == Some(ORIGIN) && w.challenge.as_deref().is_some_and(hex32) =>
        {
            ()
        }
        "signProof"
            if w.challenge.as_deref().is_some_and(hex32)
                && w.origin.as_deref().is_some_and(|s| {
                    s == ORIGIN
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
        "smirk-desktop-pair-v1:{}",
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
fn socket_path() -> io::Result<PathBuf> {
    let id = &crate::application::compiled_config().identifier;
    Ok(dirs::data_dir()
        .ok_or_else(invalid)?
        .join(id)
        .join("desktop-signer")
        .join("link"))
}
fn state(s: &str) -> Value {
    json!({"version":1,"state":s})
}
fn exchange(bytes: &[u8]) -> io::Result<Vec<u8>> {
    request(bytes)?;
    let mut stream = UnixStream::connect(socket_path()?)?;
    if !same_executable(&stream) {
        return Err(invalid());
    }
    stream.set_read_timeout(Some(TIMEOUT + Duration::from_secs(2)))?;
    stream.set_write_timeout(Some(Duration::from_secs(2)))?;
    send(&mut stream, bytes)?;
    frame(&mut stream)
}
#[cfg(any(target_os = "linux", test))]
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
fn register(root: &Path) -> io::Result<()> {
    if !root.is_absolute() || !root.is_dir() {
        return Err(invalid());
    }
    let dir = root.join("NativeMessagingHosts");
    fs::create_dir_all(&dir)?;
    let launcher = dir.join(HOST);
    install_launcher(&launcher)?;
    let manifest = json!({"name":HOST,"description":"Smirk Desktop approved identity proofs","path":launcher,"type":"stdio","allowed_origins":[format!("{ORIGIN}/")]});
    let path = dir.join(format!("{HOST}.json"));
    let bytes = serde_json::to_vec_pretty(&manifest)?;
    if path.exists() {
        if fs::symlink_metadata(&path)?.is_file() && fs::read(&path)? == bytes {
            return Ok(());
        }
        return Err(invalid());
    }
    let mut file = fs::OpenOptions::new()
        .mode(0o600)
        .write(true)
        .create_new(true)
        .open(path)?;
    file.write_all(&bytes)?;
    file.sync_all()
}
pub fn native_entry() -> Option<io::Result<()>> {
    let mut args = std::env::args_os();
    let entry = args.next()?;
    let arg = args.next()?;
    if arg == "--install-desktop-signer-host" {
        return Some(match (args.next(), args.next()) {
            (Some(root), None) => register(Path::new(&root)),
            _ => Err(invalid()),
        });
    }
    let arg = if arg == "--desktop-signer-native" {
        match args.next() {
            Some(arg) => arg,
            None => return Some(Err(invalid())),
        }
    } else if Path::new(&entry).file_name() == Some(OsStr::new(HOST)) {
        arg
    } else {
        return None;
    };
    Some((|| {
        if arg != format!("{ORIGIN}/").as_str() {
            return Err(invalid());
        }
        let bytes = frame(&mut io::stdin().lock())?;
        let reply =
            exchange(&bytes).unwrap_or_else(|_| state("unavailable").to_string().into_bytes());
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
    let (base, chrome) = if cfg!(target_os = "macos") {
        (dirs::data_dir(), "Google/Chrome")
    } else {
        (dirs::config_dir(), "google-chrome")
    };
    let name = match browser.as_str() {
        "chrome" => chrome,
        "brave" => "BraveSoftware/Brave-Browser",
        _ => return Err("Unknown browser.".into()),
    };
    register(&base.ok_or("Browser data unavailable.")?.join(name))
        .map_err(|_| "Could not register desktop signer.".into())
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
            move |stream, active| {
                let reply = (|| -> Option<Value> {
                    stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
                    let req = request(&frame(stream).ok()?).ok()?;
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
    let body = match reply.state.as_str() {
        "nostrIdentity" | "nostrSigned" if reply.version==1 && reply.asset.is_none() && reply.address.is_none() && reply.signature.is_none()
            && reply.pubkey.as_deref().is_some_and(hex32) => {
                match (reply.state.as_str(),reply.sig) {
                    ("nostrIdentity",None) => json!({"version":1,"state":reply.state,"pubkey":reply.pubkey}),
                    ("nostrSigned",Some(sig)) if sig.len()==128 && sig.bytes().all(|b| b.is_ascii_hexdigit()) =>
                        json!({"version":1,"state":reply.state,"pubkey":reply.pubkey,"sig":sig}),
                    _ => return Err("Invalid Nostr signer reply.".into()),
                }
            }

        "paired" | "unpaired" | "denied" | "unavailable" | "draftOpened" | "swapOpened"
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
    #[test]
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
