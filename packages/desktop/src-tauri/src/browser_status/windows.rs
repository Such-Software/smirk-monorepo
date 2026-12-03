use super::{host_executable, Manifest, HOST, ORIGIN, STATUS};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{self, ErrorKind, Read, Write},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    ptr::{null, null_mut},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::*,
    Security::{Authorization::*, *},
    Storage::FileSystem::*,
    System::{Pipes::*, Threading::*},
};
use winreg::{enums::HKEY_CURRENT_USER, RegKey};

struct Allocation(*mut std::ffi::c_void);

impl Drop for Allocation {
    fn drop(&mut self) {
        unsafe {
            LocalFree(self.0);
        }
    }
}

fn user_sid(process: HANDLE) -> io::Result<String> {
    let mut token = null_mut();
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let token = unsafe { OwnedHandle::from_raw_handle(token) };
    let mut size = 0;
    unsafe {
        GetTokenInformation(token.as_raw_handle(), TokenUser, null_mut(), 0, &mut size);
    }
    if size < size_of::<TOKEN_USER>() as u32 || size > 65536 {
        return Err(io::Error::other("Invalid browser status token size."));
    }
    let mut buf = vec![0usize; (size as usize).div_ceil(size_of::<usize>())];
    if unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            buf.as_mut_ptr().cast(),
            size,
            &mut size,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let user = unsafe { &*buf.as_ptr().cast::<TOKEN_USER>() };
    let mut sid = null_mut();
    if unsafe { ConvertSidToStringSidW(user.User.Sid, &mut sid) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let _allocation = Allocation(sid.cast());
    let n = (0..256)
        .find(|&n| unsafe { *sid.add(n) } == 0)
        .ok_or_else(|| io::Error::other("Invalid browser status SID."))?;
    String::from_utf16(unsafe { std::slice::from_raw_parts(sid, n) }).map_err(io::Error::other)
}

fn pipe_name(path: &Path, sid: &str) -> Vec<u16> {
    let mut hash = Sha256::new();
    hash.update(sid);
    for component in path.as_os_str().encode_wide() {
        hash.update(component.to_le_bytes());
    }
    format!(
        r"\\.\pipe\SmirkBrowserStatus-{}",
        hex::encode(hash.finalize())
    )
    .encode_utf16()
    .chain(Some(0))
    .collect()
}

// The signer host on Windows is a hard link to this exact installed binary.
// File identity also handles alternate spellings of the same path.
pub(crate) fn file_identity(path: &Path) -> io::Result<(u32, u32, u32)> {
    let file = File::open(path)?;
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if info.nFileIndexLow == 0 && info.nFileIndexHigh == 0 {
        return Err(io::Error::other("Executable file identity unavailable."));
    }
    Ok((
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
    ))
}
pub(crate) fn same_file(a: &Path, b: &Path) -> io::Result<bool> {
    Ok(file_identity(a)? == file_identity(b)?)
}

fn same_executable(pipe: &File, sid: &str, server: bool) -> bool {
    let mut pid = 0;
    let read = unsafe {
        if server {
            GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut pid)
        } else {
            GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut pid)
        }
    };
    if read == 0 || pid == 0 {
        return false;
    }
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return false;
    }
    let process = unsafe { OwnedHandle::from_raw_handle(process) };
    if !user_sid(process.as_raw_handle()).is_ok_and(|peer| peer == sid) {
        return false;
    }
    let mut image = vec![0u16; 32768];
    let mut len = image.len() as u32;
    if unsafe {
        QueryFullProcessImageNameW(process.as_raw_handle(), 0, image.as_mut_ptr(), &mut len)
    } == 0
    {
        return false;
    }
    let peer = fs::canonicalize(OsString::from_wide(&image[..len as usize]));
    let ours = std::env::current_exe().and_then(fs::canonicalize);
    matches!((peer, ours), (Ok(peer), Ok(ours)) if peer == ours || same_file(&peer, &ours).unwrap_or(false))
}

fn connect(name: &[u16], access: u32) -> io::Result<File> {
    let handle = unsafe {
        CreateFileW(
            name.as_ptr(),
            access,
            0,
            null(),
            OPEN_EXISTING,
            SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
            null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { File::from_raw_handle(handle) })
}

pub(crate) fn verified_connection(
    path: &Path,
    timeout: Duration,
    duplex: bool,
) -> io::Result<File> {
    let sid = user_sid(unsafe { GetCurrentProcess() })?;
    let name = pipe_name(path, &sid);
    let start = Instant::now();
    let pipe = loop {
        match connect(
            &name,
            if duplex {
                GENERIC_READ | GENERIC_WRITE
            } else {
                GENERIC_READ
            },
        ) {
            Ok(pipe) => break pipe,
            Err(error)
                if error.raw_os_error() == Some(ERROR_PIPE_BUSY as i32)
                    && start.elapsed() < timeout =>
            {
                thread::sleep(Duration::from_millis(10));
            }
            Err(error) => return Err(error),
        }
    };
    if !same_executable(&pipe, &sid, true) {
        return Err(io::Error::new(
            ErrorKind::PermissionDenied,
            "Unexpected desktop process.",
        ));
    }
    Ok(pipe)
}

pub(crate) fn read_exact_timeout(
    pipe: &mut File,
    body: &mut [u8],
    timeout: Duration,
) -> io::Result<()> {
    let start = Instant::now();
    loop {
        let mut pending = 0;
        if unsafe {
            PeekNamedPipe(
                pipe.as_raw_handle(),
                null_mut(),
                0,
                null_mut(),
                &mut pending,
                null_mut(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        if pending as usize >= body.len() {
            return pipe.read_exact(body);
        }
        if start.elapsed() >= timeout {
            return Err(io::Error::new(
                ErrorKind::TimedOut,
                "Desktop status timed out.",
            ));
        }
        thread::sleep(Duration::from_millis(10));
    }
}

pub(super) fn receive(path: &Path, body: &mut [u8], timeout: Duration) -> io::Result<()> {
    read_exact_timeout(
        &mut verified_connection(path, timeout, false)?,
        body,
        timeout,
    )
}

pub(crate) struct Listener {
    name: Vec<u16>,
    duplex: bool,
    active: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}

impl Listener {
    pub(super) fn start(path: std::path::PathBuf) -> io::Result<Self> {
        Self::serve(path, || STATUS.to_vec())
    }

    pub(super) fn serve(
        path: std::path::PathBuf,
        reply: impl Fn() -> Vec<u8> + Send + 'static,
    ) -> io::Result<Self> {
        Self::serve_stream(path, false, move |pipe, running| {
            let body = reply();
            if running.load(Ordering::Acquire) {
                let _ = pipe.write_all(&body);
            }
        })
    }

    pub(crate) fn serve_stream(
        path: std::path::PathBuf,
        duplex: bool,
        reply: impl Fn(&mut File, &AtomicBool) + Send + 'static,
    ) -> io::Result<Self> {
        let sid = user_sid(unsafe { GetCurrentProcess() })?;
        let name = pipe_name(&path, &sid);
        let sddl: Vec<u16> = format!("O:{sid}D:P(A;;FA;;;{sid})(A;;FA;;;SY)")
            .encode_utf16()
            .chain(Some(0))
            .collect();
        let mut descriptor = null_mut();
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                null_mut(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let descriptor = Allocation(descriptor);
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.0,
            bInheritHandle: 0,
        };
        let handle = unsafe {
            CreateNamedPipeW(
                name.as_ptr(),
                (if duplex {
                    PIPE_ACCESS_DUPLEX
                } else {
                    PIPE_ACCESS_OUTBOUND
                }) | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_REJECT_REMOTE_CLIENTS,
                1,
                8192,
                if duplex { 8192 } else { 0 },
                0,
                &attributes,
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let mut pipe = unsafe { File::from_raw_handle(handle) };
        let active = Arc::new(AtomicBool::new(true));
        let running = Arc::clone(&active);
        let worker = thread::Builder::new()
            .name("browser-status".into())
            .spawn(move || {
                while running.load(Ordering::Acquire) {
                    let connected =
                        unsafe { ConnectNamedPipe(pipe.as_raw_handle(), null_mut()) } != 0;
                    if !connected {
                        match io::Error::last_os_error()
                            .raw_os_error()
                            .map(|code| code as u32)
                        {
                            Some(ERROR_PIPE_CONNECTED) => (),
                            Some(ERROR_NO_DATA) => {
                                unsafe {
                                    DisconnectNamedPipe(pipe.as_raw_handle());
                                }
                                continue;
                            }
                            _ => break,
                        }
                    }
                    if running.load(Ordering::Acquire) && same_executable(&pipe, &sid, false) {
                        reply(&mut pipe, &running);
                        if running.load(Ordering::Acquire) {
                            // A disconnect would otherwise discard data the host has yet to read.
                            unsafe {
                                FlushFileBuffers(pipe.as_raw_handle());
                            }
                        }
                    }
                    unsafe {
                        DisconnectNamedPipe(pipe.as_raw_handle());
                    }
                }
            })?;
        Ok(Self {
            name,
            duplex,
            active,
            worker: Some(worker),
        })
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Release);
        let _ = connect(
            &self.name,
            if self.duplex {
                GENERIC_READ | GENERIC_WRITE
            } else {
                GENERIC_READ
            },
        );
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

pub(super) fn register(choice: &str) -> io::Result<()> {
    let browser = match choice {
        "chrome" => r"Software\Google\Chrome",
        "brave" => r"Software\BraveSoftware\Brave-Browser",
        _ => return Err(io::Error::other("Unknown browser registration.")),
    };
    let path = host_executable()?;
    let folder = dirs::data_local_dir()
        .ok_or_else(|| io::Error::other("Cannot locate desktop application data."))?
        .join(&crate::application::compiled_config().identifier)
        .join("browser-status");
    fs::create_dir_all(&folder)?;
    let manifest = serde_json::to_vec_pretty(&Manifest {
        name: HOST,
        description: "Smirk Desktop availability",
        path: &path,
        kind: "stdio",
        allowed_origins: [ORIGIN],
    })?;
    let file = folder.join(format!("{HOST}.json"));
    let tmp = folder.join(format!(".{HOST}.{}.tmp", std::process::id()));
    let mut staged = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
    let result = staged.write_all(&manifest).and_then(|()| staged.sync_all());
    drop(staged);
    let result = result.and_then(|()| fs::rename(&tmp, &file));
    let _ = fs::remove_file(tmp);
    result?;
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(format!(r"{browser}\NativeMessagingHosts\{HOST}"))?;
    key.set_value("", &file.as_os_str())
}
