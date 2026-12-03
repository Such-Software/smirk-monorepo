use super::STATUS;
#[cfg(target_os = "macos")]
use std::os::unix::ffi::OsStrExt;
use std::{
    fs::{self, DirBuilder},
    io::{self, ErrorKind, Read, Write},
    os::unix::{
        fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt},
        io::AsRawFd,
        net::{UnixListener, UnixStream},
    },
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread::{self, JoinHandle},
    time::Duration,
};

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
#[cfg(target_os = "macos")]
pub(crate) fn same_executable(stream: &UnixStream) -> bool {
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

#[cfg(target_os = "linux")]
pub(crate) fn same_executable(stream: &UnixStream) -> bool {
    let mut peer: libc::ucred = unsafe { std::mem::zeroed() };
    let mut size = size_of_val(&peer) as libc::socklen_t;
    if unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&mut peer as *mut libc::ucred).cast(),
            &mut size,
        )
    } != 0
        || size as usize != size_of_val(&peer)
        || peer.pid <= 0
        || peer.uid != unsafe { libc::geteuid() }
    {
        return false;
    }
    let peer_path = PathBuf::from(format!("/proc/{}/exe", peer.pid));
    let Ok(our_path) = std::env::current_exe() else {
        return false;
    };
    let (Ok(peer), Ok(ours)) = (fs::metadata(&peer_path), fs::metadata(&our_path)) else {
        return false;
    };
    if peer.dev() == ours.dev() && peer.ino() == ours.ino() {
        return true;
    }
    // Two AppImage launches can mount the same executable on different devices.
    // Compare the running images only after confirming the operating-system peer UID.
    std::env::var_os("APPIMAGE").is_some()
        && peer.len() == ours.len()
        && executable_digest(&peer_path)
            .is_ok_and(|peer| executable_digest(&our_path).is_ok_and(|ours| peer == ours))
}

#[cfg(target_os = "linux")]
fn executable_digest(path: &Path) -> io::Result<[u8; 32]> {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    io::copy(&mut fs::File::open(path)?, &mut hash)?;
    Ok(hash.finalize().into())
}

pub(super) fn receive(path: &Path, body: &mut [u8], timeout: Duration) -> io::Result<()> {
    let mut stream = UnixStream::connect(path)?;
    if !same_executable(&stream) {
        return Err(io::Error::new(
            ErrorKind::PermissionDenied,
            "Unexpected desktop process.",
        ));
    }
    stream.set_read_timeout(Some(timeout))?;
    stream.read_exact(body)
}

pub(crate) struct Listener {
    path: PathBuf,
    active: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Listener {
    pub(super) fn start(path: PathBuf) -> io::Result<Self> {
        Self::serve(path, || STATUS.to_vec())
    }

    pub(super) fn serve(
        path: PathBuf,
        reply: impl Fn() -> Vec<u8> + Send + 'static,
    ) -> io::Result<Self> {
        Self::serve_stream(path, move |stream, active| {
            let body = reply();
            if active.load(Ordering::Acquire) {
                let _ = stream.write_all(&body);
            }
        })
    }

    pub(crate) fn serve_stream(
        path: PathBuf,
        exchange: impl Fn(&mut UnixStream, &AtomicBool) + Send + 'static,
    ) -> io::Result<Self> {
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
                                if running.load(Ordering::Acquire) {
                                    exchange(&mut stream, &running);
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
