//! Local Windows profile custody and same-volume write-through replacement.
use super::*;
use std::{
    ffi::c_void,
    fs::File,
    io::{Read, Write},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle},
    },
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    Security::{Authorization::*, *},
    Storage::FileSystem::*,
    System::{
        SystemServices::{ACCESS_ALLOWED_ACE_TYPE, ACCESS_DENIED_ACE_TYPE},
        Threading::{GetCurrentProcess, OpenProcessToken},
        WindowsProgramming::DRIVE_FIXED,
    },
};
struct Allocation(*mut c_void);
impl Drop for Allocation {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                LocalFree(self.0);
            }
        }
    }
}
fn wide(p: &Path) -> Result<Vec<u16>> {
    let mut s: Vec<_> = p.as_os_str().encode_wide().collect();
    if s.is_empty() || s.len() > 32760 || s.contains(&0) {
        return Err(fail("wallet-store-windows-path"));
    }
    s.push(0);
    Ok(s)
}
fn error(stage: &'static str) -> Failure {
    io(stage, std::io::Error::last_os_error())
}
fn sid_text(sid: PSID) -> Result<String> {
    let mut p = null_mut();
    if unsafe { ConvertSidToStringSidW(sid, &mut p) } == 0 {
        return Err(error("wallet-store-sid"));
    }
    let _a = Allocation(p.cast());
    let mut n = 0;
    while n < 256 && unsafe { *p.add(n) } != 0 {
        n += 1
    }
    if n == 256 {
        return Err(fail("wallet-store-sid-bound"));
    }
    String::from_utf16(unsafe { std::slice::from_raw_parts(p, n) })
        .map_err(|_| fail("wallet-store-sid-encoding"))
}
fn user_sid() -> Result<String> {
    let mut h = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut h) } == 0 {
        return Err(error("wallet-store-user-token"));
    }
    let f = unsafe { File::from_raw_handle(h) };
    let mut size = 0;
    unsafe {
        GetTokenInformation(f.as_raw_handle(), TokenUser, null_mut(), 0, &mut size);
    }
    if size < std::mem::size_of::<TOKEN_USER>() as u32 || size > 65536 {
        return Err(fail("wallet-store-user-bound"));
    }
    let mut buf = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
    if unsafe {
        GetTokenInformation(
            f.as_raw_handle(),
            TokenUser,
            buf.as_mut_ptr().cast(),
            size,
            &mut size,
        )
    } == 0
    {
        return Err(error("wallet-store-user"));
    }
    let user = unsafe { &*buf.as_ptr().cast::<TOKEN_USER>() };
    sid_text(user.User.Sid)
}
fn private_security(user: &str) -> Result<Allocation> {
    let s: Vec<u16> = format!("O:{user}D:P(A;;FA;;;{user})(A;;FA;;;SY)")
        .encode_utf16()
        .chain(Some(0))
        .collect();
    let mut p = null_mut();
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            s.as_ptr(),
            SDDL_REVISION_1,
            &mut p,
            null_mut(),
        )
    } == 0
    {
        return Err(error("wallet-store-private-security"));
    }
    Ok(Allocation(p))
}
fn open(
    p: &Path,
    access: u32,
    share: u32,
    disposition: u32,
    directory: bool,
    security: Option<&Allocation>,
) -> Result<File> {
    let path = wide(p)?;
    let sa = security.map(|s| SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: s.0,
        bInheritHandle: 0,
    });
    let h = unsafe {
        CreateFileW(
            path.as_ptr(),
            access | READ_CONTROL,
            share,
            sa.as_ref().map_or(null(), |x| x),
            disposition,
            FILE_FLAG_OPEN_REPARSE_POINT
                | if directory {
                    FILE_FLAG_BACKUP_SEMANTICS
                } else {
                    FILE_ATTRIBUTE_NORMAL
                },
            null_mut(),
        )
    };
    if h == INVALID_HANDLE_VALUE {
        return Err(error("wallet-store-open"));
    }
    Ok(unsafe { File::from_raw_handle(h) })
}
fn identity(f: &File, directory: bool) -> Result<Vec<u64>> {
    let mut m = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
    if unsafe { GetFileInformationByHandle(f.as_raw_handle(), m.as_mut_ptr()) } == 0 {
        return Err(error("wallet-store-file-identity"));
    }
    let m = unsafe { m.assume_init() };
    // Full 128-bit file IDs cover ReFS as well as NTFS. ChangeTime detects
    // same-file metadata/content changes even when LastWriteTime is restored.
    let mut id = std::mem::MaybeUninit::<FILE_ID_INFO>::uninit();
    let mut basic = std::mem::MaybeUninit::<FILE_BASIC_INFO>::uninit();
    if unsafe {
        GetFileInformationByHandleEx(
            f.as_raw_handle(),
            FileIdInfo,
            id.as_mut_ptr().cast(),
            std::mem::size_of::<FILE_ID_INFO>() as u32,
        )
    } == 0
        || unsafe {
            GetFileInformationByHandleEx(
                f.as_raw_handle(),
                FileBasicInfo,
                basic.as_mut_ptr().cast(),
                std::mem::size_of::<FILE_BASIC_INFO>() as u32,
            )
        } == 0
    {
        return Err(error("wallet-store-extended-file-identity"));
    }
    let id = unsafe { id.assume_init() };
    let basic = unsafe { basic.assume_init() };
    if unsafe { GetFileType(f.as_raw_handle()) } != FILE_TYPE_DISK
        || m.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (m.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
        || (!directory && m.nNumberOfLinks != 1)
    {
        return Err(fail("wallet-store-file-type-or-links"));
    }
    Ok(vec![
        id.VolumeSerialNumber,
        u64::from_le_bytes(id.FileId.Identifier[..8].try_into().unwrap()),
        u64::from_le_bytes(id.FileId.Identifier[8..].try_into().unwrap()),
        (u64::from(m.nFileSizeHigh) << 32) | u64::from(m.nFileSizeLow),
        (u64::from(m.ftCreationTime.dwHighDateTime) << 32)
            | u64::from(m.ftCreationTime.dwLowDateTime),
        (u64::from(m.ftLastWriteTime.dwHighDateTime) << 32)
            | u64::from(m.ftLastWriteTime.dwLowDateTime),
        u64::from(m.dwFileAttributes),
        u64::from(m.nNumberOfLinks),
        basic.ChangeTime as u64,
    ])
}
fn custody(f: &File, user: &str, leaf: bool, private: bool) -> Result<()> {
    let mut owner = null_mut();
    let mut acl = null_mut();
    let mut descriptor = null_mut();
    let result = unsafe {
        GetSecurityInfo(
            f.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            &mut acl,
            null_mut(),
            &mut descriptor,
        )
    };
    if result != 0 {
        return Err(io(
            "wallet-store-security",
            std::io::Error::from_raw_os_error(result as i32),
        ));
    }
    let _d = Allocation(descriptor);
    if owner.is_null() || acl.is_null() || unsafe { IsValidAcl(acl) } == 0 {
        return Err(fail("wallet-store-security-invalid"));
    }
    let owner_name = sid_text(owner)?;
    if !super::windows_acl::owner_allowed(&owner_name, user, leaf) {
        return Err(fail("wallet-store-owner"));
    }
    let count = unsafe { (*acl).AceCount };
    if count > 256 {
        return Err(fail("wallet-store-acl-bound"));
    }
    for index in 0..u32::from(count) {
        let mut a = null_mut();
        if unsafe { GetAce(acl, index, &mut a) } == 0 || a.is_null() {
            return Err(error("wallet-store-ace"));
        }
        let header = unsafe { &*a.cast::<ACE_HEADER>() };
        // Inherit-only entries do not grant access to this file/directory.
        if header.AceFlags & INHERIT_ONLY_ACE as u8 != 0 {
            continue;
        }
        if header.AceType == ACCESS_DENIED_ACE_TYPE as u8 {
            continue;
        }
        if header.AceType != ACCESS_ALLOWED_ACE_TYPE as u8
            || usize::from(header.AceSize) < std::mem::size_of::<ACCESS_ALLOWED_ACE>()
        {
            return Err(fail("wallet-store-ace-type-unsupported"));
        }
        let ace = unsafe { &*a.cast::<ACCESS_ALLOWED_ACE>() };
        let sid: PSID = std::ptr::addr_of!(ace.SidStart).cast_mut().cast();
        let available =
            usize::from(header.AceSize) - std::mem::offset_of!(ACCESS_ALLOWED_ACE, SidStart);
        if available < 8 {
            return Err(fail("wallet-store-ace-sid-bound"));
        }
        let count = unsafe { *sid.cast::<u8>().add(1) } as usize;
        if 8 + count * 4 > available {
            return Err(fail("wallet-store-ace-sid-bound"));
        }
        if unsafe { IsValidSid(sid) } == 0 {
            return Err(fail("wallet-store-ace-sid"));
        }
        let who = sid_text(sid)?;
        if !super::windows_acl::grant_allowed(&who, user, ace.Mask, leaf, private) {
            return Err(fail("wallet-store-acl-other-writer"));
        }
    }
    Ok(())
}
pub(super) struct Disk {
    path: PathBuf,
    directories: Vec<(PathBuf, File, Vec<u64>)>,
    lock: File,
    user: String,
    strict: bool,
}
impl Disk {
    pub(super) fn open(path: &Path, strict: bool) -> Result<Self> {
        use std::path::{Component, Prefix};
        let parts: Vec<_> = path.components().collect();
        if !path.is_absolute()
            || !matches!(parts.first(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)|Prefix::VerbatimDisk(_)))
            || parts
                .iter()
                .skip(2)
                .any(|p| !matches!(p, Component::Normal(_)))
        {
            return Err(fail("wallet-profile-local-drive-required"));
        }
        let drive = PathBuf::from(parts[0].as_os_str()).join("\\");
        if unsafe { GetDriveTypeW(wide(&drive)?.as_ptr()) } != DRIVE_FIXED {
            return Err(fail("wallet-profile-fixed-drive-required"));
        }
        let user = user_sid()?;
        let security = private_security(&user)?;
        let mut current = PathBuf::new();
        let mut directories = Vec::new();
        for (i, part) in parts.iter().enumerate() {
            current.push(part.as_os_str());
            if i < 1 {
                continue;
            }
            let leaf = i == parts.len() - 1;
            if leaf {
                let sa = SECURITY_ATTRIBUTES {
                    nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                    lpSecurityDescriptor: security.0,
                    bInheritHandle: 0,
                };
                if unsafe { CreateDirectoryW(wide(&current)?.as_ptr(), &sa) } == 0 {
                    let e = std::io::Error::last_os_error();
                    if e.raw_os_error() != Some(ERROR_ALREADY_EXISTS as i32) {
                        return Err(io("wallet-profile-create", e));
                    }
                }
            }
            let f = open(
                &current,
                FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                OPEN_EXISTING,
                true,
                None,
            )?;
            let id = identity(&f, true)?;
            custody(&f, &user, leaf, strict && leaf)?;
            directories.push((current.clone(), f, id));
        }
        let lock = open(
            &path.join(".smirk-storage.lock"),
            GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ,
            OPEN_ALWAYS,
            false,
            Some(&security),
        )?;
        identity(&lock, false)?;
        custody(&lock, &user, true, true)?;
        let d = Self {
            path: path.into(),
            directories,
            lock,
            user,
            strict,
        };
        d.current()?;
        Ok(d)
    }
    fn current(&self) -> Result<()> {
        for (i, (path, held, id)) in self.directories.iter().enumerate() {
            let named = open(
                path,
                FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                OPEN_EXISTING,
                true,
                None,
            )?;
            if identity(&named, true)?[0..3] != id[0..3] || identity(held, true)?[0..3] != id[0..3]
            {
                return Err(fail("wallet-profile-replaced"));
            }
            custody(
                held,
                &self.user,
                i == self.directories.len() - 1,
                self.strict && i == self.directories.len() - 1,
            )?;
        }
        let named = open(
            &self.path.join(".smirk-storage.lock"),
            FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            OPEN_EXISTING,
            false,
            None,
        )?;
        if identity(&named, false)?[0..3] != identity(&self.lock, false)?[0..3] {
            return Err(fail("wallet-profile-lock-replaced"));
        }
        custody(&self.lock, &self.user, true, true)
    }
    pub(super) fn read(&self) -> Result<Option<Snapshot>> {
        self.current()?;
        let mut f = match open(
            &self.path.join(STORE_NAME),
            GENERIC_READ,
            FILE_SHARE_READ,
            OPEN_EXISTING,
            false,
            None,
        ) {
            Ok(f) => f,
            Err(e) if e.os_code == Some(ERROR_FILE_NOT_FOUND as i32) => return Ok(None),
            Err(e) => return Err(e),
        };
        custody(&f, &self.user, true, self.strict)?;
        let before = identity(&f, false)?;
        if before[3] > MAX_BYTES as u64 {
            return Err(fail("wallet-store-size-limit"));
        }
        let mut bytes = Vec::new();
        (&mut f)
            .take(MAX_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| io("wallet-store-read", e))?;
        if bytes.len() as u64 != before[3]
            || bytes.len() > MAX_BYTES
            || identity(&f, false)? != before
        {
            return Err(fail("wallet-store-read-changed"));
        }
        self.current()?;
        Ok(Some(Snapshot {
            identity: before,
            bytes,
        }))
    }
    pub(super) fn commit(&self, expected: Option<&Snapshot>, bytes: &[u8]) -> Result<Snapshot> {
        if self.read()?.as_ref() != expected {
            return Err(fail("wallet-store-external-change"));
        }
        let mut random = [0u8; 16];
        OsRng
            .try_fill_bytes(&mut random)
            .map_err(|_| fail("wallet-store-entropy"))?;
        let suffix: String = random.iter().map(|b| format!("{b:02x}")).collect();
        let temp = self.path.join(format!(".smirk-storage-{suffix}.tmp"));
        let security = private_security(&self.user)?;
        let mut f = open(
            &temp,
            GENERIC_READ | GENERIC_WRITE,
            0,
            CREATE_NEW,
            false,
            Some(&security),
        )?;
        custody(&f, &self.user, true, true)?;
        f.write_all(bytes)
            .map_err(|e| io("wallet-store-temp-write", e))?;
        f.sync_all().map_err(|e| io("wallet-store-file-sync", e))?;
        let created = identity(&f, false)?;
        drop(f);
        if self.read()?.as_ref() != expected {
            return Err(fail("wallet-store-external-change"));
        }
        // No COPY_ALLOWED: a same-directory rename cannot silently become copy/delete.
        // MoveFileEx retains the new private DACL, unlike ReplaceFile's ACL merge.
        if unsafe {
            MoveFileExW(
                wide(&temp)?.as_ptr(),
                wide(&self.path.join(STORE_NAME))?.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        } == 0
        {
            let mut e = error("wallet-store-replace");
            e.outcome_unknown = true;
            return Err(e);
        }
        let result = (|| {
            let actual = self
                .read()?
                .ok_or_else(|| fail("wallet-store-committed-file-absent"))?;
            if actual.bytes != bytes || actual.identity[0..3] != created[0..3] {
                return Err(fail("wallet-store-commit-readback"));
            }
            let f = open(
                &self.path.join(STORE_NAME),
                GENERIC_READ,
                FILE_SHARE_READ,
                OPEN_EXISTING,
                false,
                None,
            )?;
            custody(&f, &self.user, true, true)?;
            Ok(actual)
        })();
        result.map_err(|mut e: Failure| {
            e.outcome_unknown = true;
            e
        })
    }
}

// Hold each directory against rename and keep the executable locked against
// writing/deletion across CreateProcess. The bytes come from the wallet image.
#[cfg(feature = "private-transport")]
pub(crate) struct ConnectorImage {
    pub(crate) path: PathBuf,
    _file: File,
    _directory: Disk,
}

#[cfg(feature = "private-transport")]
pub(crate) fn connector_image(root: &Path, bytes: &[u8]) -> Result<ConnectorImage> {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(bytes);
    let path = root.with_file_name(format!("tor-connector-{}", hex::encode(digest)));
    let directory = Disk::open(&path, true)?;
    let path = path.join("smirk-connector.exe");
    let security = private_security(&directory.user)?;
    if !path
        .try_exists()
        .map_err(|e| io("tor-connector-exists", e))?
    {
        // Only a completely written, synced file becomes executable. An
        // interrupted previous copy leaves a replaceable staging file.
        let temp = path.with_extension("staging");
        let mut writer = open(&temp, GENERIC_WRITE, 0, OPEN_ALWAYS, false, Some(&security))?;
        identity(&writer, false)?;
        custody(&writer, &directory.user, true, true)?;
        writer
            .set_len(0)
            .and_then(|_| writer.write_all(bytes))
            .and_then(|_| writer.sync_all())
            .map_err(|e| io("tor-connector-install", e))?;
        drop(writer);
        if unsafe {
            MoveFileExW(
                wide(&temp)?.as_ptr(),
                wide(&path)?.as_ptr(),
                MOVEFILE_WRITE_THROUGH,
            )
        } == 0
        {
            return Err(error("tor-connector-install"));
        }
    }
    let mut file = open(
        &path,
        GENERIC_READ,
        FILE_SHARE_READ,
        OPEN_EXISTING,
        false,
        None,
    )?;
    if identity(&file, false)?[3] != bytes.len() as u64 {
        return Err(fail("tor-connector-size"));
    }
    custody(&file, &directory.user, true, true)?;
    directory.current()?;
    let mut digest_read = Sha256::new();
    std::io::copy(&mut file, &mut digest_read).map_err(|e| io("tor-connector-read", e))?;
    if digest_read.finalize() != digest {
        return Err(fail("tor-connector-digest"));
    }
    Ok(ConnectorImage {
        path,
        _file: file,
        _directory: directory,
    })
}

#[cfg(all(test, feature = "private-transport"))]
#[test]
fn connector_image_reopens_only_identical_private_bytes() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("tor");
    let bytes = b"synthetic connector";
    let installed = connector_image(&root, bytes).unwrap();
    let path = installed.path.clone();
    assert!(std::fs::write(&path, b"xxxxxxxxxxxxxxxxxxx").is_err());
    drop(installed);
    drop(connector_image(&root, bytes).unwrap());
    std::fs::write(&path, vec![0; bytes.len()]).unwrap();
    assert!(
        matches!(connector_image(&root, bytes), Err(error) if error.cause == "tor-connector-digest")
    );
}
