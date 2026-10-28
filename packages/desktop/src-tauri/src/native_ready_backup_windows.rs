//! Exclusive Windows save/readback with a protected current-user and SYSTEM DACL.
use super::*;
use std::{
    ffi::c_void,
    fs::File,
    io::{Read, Write},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, IntoRawHandle},
    },
    path::{Component, Path, Prefix},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{
        CloseHandle, LocalFree, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE,
    },
    Security::Authorization::{
        ConvertSecurityDescriptorToStringSecurityDescriptorW, ConvertSidToStringSidW,
        ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo, SDDL_REVISION_1,
        SE_FILE_OBJECT,
    },
    Security::{
        GetTokenInformation, TokenUser, DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION,
        PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
    },
    Storage::FileSystem::{
        CreateFileW, GetFileInformationByHandle, GetFileType, BY_HANDLE_FILE_INFORMATION,
        CREATE_NEW, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_FLAG_WRITE_THROUGH,
        FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TYPE_DISK, OPEN_EXISTING,
    },
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};
use zeroize::Zeroizing;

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
fn os_error(stage: &'static str) -> Failure {
    io_fail(stage, std::io::Error::last_os_error())
}
fn wide(path: &Path) -> Result<Vec<u16>> {
    let mut value: Vec<u16> = path.as_os_str().encode_wide().collect();
    if value.is_empty() || value.len() > 32766 || value.contains(&0) {
        return Err(fail("file-input"));
    }
    value.push(0);
    Ok(value)
}
fn drive_path(path: &Path) -> bool {
    path.is_absolute()
        && matches!(path.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
}
fn local_text(pointer: *mut u16, length: Option<u32>) -> Result<Vec<u16>> {
    if pointer.is_null() {
        return Err(fail("security-text"));
    }
    let _allocation = Allocation(pointer.cast());
    let maximum = length.map(|value| value as usize).unwrap_or(8192);
    if maximum == 0 || maximum > 8192 {
        return Err(fail("security-text-bounds"));
    }
    let mut result = Vec::new();
    for offset in 0..maximum {
        let value = unsafe { *pointer.add(offset) };
        if value == 0 {
            return Ok(result);
        }
        result.push(value);
    }
    Err(fail("security-text-bounds"))
}
fn security_text(descriptor: PSECURITY_DESCRIPTOR) -> Result<Vec<u16>> {
    let mut text = null_mut();
    let mut length = 0;
    if unsafe {
        ConvertSecurityDescriptorToStringSecurityDescriptorW(
            descriptor,
            SDDL_REVISION_1,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut text,
            &mut length,
        )
    } == 0
    {
        return Err(os_error("security-description"));
    }
    local_text(text, Some(length))
}
struct PrivateSecurity {
    descriptor: Allocation,
    expected: Vec<u16>,
}
fn current_user_security() -> Result<PrivateSecurity> {
    let mut token: HANDLE = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(os_error("current-user-token"));
    }
    let work = (|| {
        let mut size = 0;
        unsafe {
            GetTokenInformation(token, TokenUser, null_mut(), 0, &mut size);
        }
        if size < std::mem::size_of::<TOKEN_USER>() as u32 || size > 64 * 1024 {
            return Err(fail("current-user-bounds"));
        }
        let mut buffer = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
        if unsafe {
            GetTokenInformation(
                token,
                TokenUser,
                buffer.as_mut_ptr().cast(),
                size,
                &mut size,
            )
        } == 0
        {
            return Err(os_error("current-user-query"));
        }
        let user = unsafe { &*buffer.as_ptr().cast::<TOKEN_USER>() };
        let mut sid_text = null_mut();
        if unsafe { ConvertSidToStringSidW(user.User.Sid, &mut sid_text) } == 0 {
            return Err(os_error("current-user-sid"));
        }
        let sid = String::from_utf16(&local_text(sid_text, None)?)
            .map_err(|_| fail("current-user-encoding"))?;
        // Protected ACL, no inherited entries. Identifiers remain inside this native operation.
        let text = format!("O:{sid}D:P(A;;FA;;;{sid})(A;;FA;;;SY)");
        let encoded: Vec<u16> = text.encode_utf16().chain(Some(0)).collect();
        let mut descriptor = null_mut();
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                encoded.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                null_mut(),
            )
        } == 0
        {
            return Err(os_error("private-security"));
        }
        let descriptor = Allocation(descriptor);
        let expected = security_text(descriptor.0)?;
        Ok(PrivateSecurity {
            descriptor,
            expected,
        })
    })();
    // Close exactly once. A close failure withholds the successful descriptor.
    let closed = unsafe { CloseHandle(token) };
    let closed = if closed == 0 {
        Err(os_error("token-close"))
    } else {
        Ok(())
    };
    match (work, closed) {
        (Ok(value), Ok(())) => Ok(value),
        (Err(mut primary), Err(cleanup)) => {
            primary.cleanup.push(cleanup.primary);
            Err(primary)
        }
        (Err(primary), _) | (_, Err(primary)) => Err(primary),
    }
}
fn security_current(file: &File, expected: &[u16]) -> Result<()> {
    let mut descriptor = null_mut();
    let error = unsafe {
        GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            null_mut(),
            null_mut(),
            &mut descriptor,
        )
    };
    if error != 0 {
        return Err(io_fail(
            "file-security",
            std::io::Error::from_raw_os_error(error as i32),
        ));
    }
    let descriptor = Allocation(descriptor);
    if security_text(descriptor.0)? != expected {
        return Err(fail("private-security-changed"));
    }
    Ok(())
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Stamp {
    volume: u32,
    index: u64,
    links: u32,
    attributes: u32,
    bytes: u64,
    created: u64,
    modified: u64,
}
fn stamp(file: &File) -> Result<Stamp> {
    let mut value = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), value.as_mut_ptr()) } == 0 {
        return Err(os_error("file-identity"));
    }
    let value = unsafe { value.assume_init() };
    if unsafe { GetFileType(file.as_raw_handle()) } != FILE_TYPE_DISK {
        return Err(fail("disk-file-required"));
    }
    Ok(Stamp {
        volume: value.dwVolumeSerialNumber,
        index: (u64::from(value.nFileIndexHigh) << 32) | u64::from(value.nFileIndexLow),
        links: value.nNumberOfLinks,
        attributes: value.dwFileAttributes,
        bytes: (u64::from(value.nFileSizeHigh) << 32) | u64::from(value.nFileSizeLow),
        created: (u64::from(value.ftCreationTime.dwHighDateTime) << 32)
            | u64::from(value.ftCreationTime.dwLowDateTime),
        modified: (u64::from(value.ftLastWriteTime.dwHighDateTime) << 32)
            | u64::from(value.ftLastWriteTime.dwLowDateTime),
    })
}
fn regular(value: &Stamp) -> bool {
    value.links == 1
        && value.attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT) == 0
}
fn same_file(left: &Stamp, right: &Stamp) -> bool {
    left.volume == right.volume
        && left.index == right.index
        && left.created == right.created
        && regular(right)
}
fn open_file(
    path: &Path,
    access: u32,
    sharing: u32,
    disposition: u32,
    flags: u32,
    security: Option<&PrivateSecurity>,
    stage: &'static str,
) -> Result<File> {
    let path = wide(path)?;
    let attributes = security.map(|value| SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: value.descriptor.0,
        bInheritHandle: 0,
    });
    let handle = unsafe {
        CreateFileW(
            path.as_ptr(),
            access,
            sharing,
            attributes
                .as_ref()
                .map_or(null(), |value| value as *const SECURITY_ATTRIBUTES),
            disposition,
            flags | FILE_FLAG_OPEN_REPARSE_POINT,
            null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        Err(os_error(stage))
    } else {
        Ok(unsafe { File::from_raw_handle(handle) })
    }
}
fn close_once(file: &mut Option<File>, stage: &'static str) -> Result<()> {
    let Some(file) = file.take() else {
        return Ok(());
    };
    if unsafe { CloseHandle(file.into_raw_handle()) } == 0 {
        Err(os_error(stage))
    } else {
        Ok(())
    }
}
fn directory_current(path: &Path, held: &File, identity: &Stamp) -> Result<()> {
    let mut named = Some(open_file(
        path,
        FILE_READ_ATTRIBUTES,
        FILE_SHARE_READ | FILE_SHARE_WRITE,
        OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS,
        None,
        "parent-readback",
    )?);
    let work = (|| {
        let current = stamp(named.as_ref().unwrap())?;
        let original = stamp(held)?;
        if current.attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || current.attributes & FILE_ATTRIBUTE_DIRECTORY == 0
            || (current.volume, current.index) != (identity.volume, identity.index)
            || (original.volume, original.index) != (identity.volume, identity.index)
        {
            return Err(fail("parent-changed"));
        }
        Ok(())
    })();
    let closed = close_once(&mut named, "parent-readback-close");
    match (work, closed) {
        (Ok(()), Ok(())) => Ok(()),
        (Err(mut primary), Err(cleanup)) => {
            primary.cleanup.push(cleanup.primary);
            Err(primary)
        }
        (Err(error), _) | (_, Err(error)) => Err(error),
    }
}
pub(super) fn save(
    selected: &Path,
    bytes: &[u8],
    current: &impl Fn() -> Result<()>,
) -> Result<Zeroizing<Vec<u8>>> {
    current()?;
    if !drive_path(selected) || bytes.is_empty() || bytes.len() > MAX_ARCHIVE {
        return Err(fail("file-input"));
    }
    let name = selected.file_name().ok_or_else(|| fail("file-name"))?;
    let units: Vec<u16> = name.encode_wide().collect();
    if units.is_empty()
        || units.len() > 255
        || units.iter().any(|value| [0, 47, 58, 92].contains(value))
        || matches!(units.last(), Some(32 | 46))
    {
        return Err(fail("file-name"));
    }
    let parent_path = selected
        .parent()
        .ok_or_else(|| fail("file-parent"))?
        .canonicalize()
        .map_err(|error| io_fail("parent-resolve", error))?;
    if !drive_path(&parent_path) {
        return Err(fail("local-drive-required"));
    }
    let path = parent_path.join(name);
    let security = current_user_security()?;
    let mut parent = Some(open_file(
        &parent_path,
        FILE_READ_ATTRIBUTES,
        FILE_SHARE_READ | FILE_SHARE_WRITE,
        OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS,
        None,
        "parent-open",
    )?);
    let mut writer = None;
    let mut reader = None;
    let work = (|| {
        let parent = parent.as_ref().ok_or_else(|| fail("parent-identity"))?;
        let identity = stamp(parent)?;
        directory_current(&parent_path, parent, &identity)?;
        current()?;
        writer = Some(open_file(
            &path,
            GENERIC_READ | GENERIC_WRITE,
            0,
            CREATE_NEW,
            FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH,
            Some(&security),
            "create-new",
        )?);
        let original = stamp(writer.as_ref().unwrap())?;
        if !regular(&original) || original.bytes != 0 {
            return Err(fail("created-identity"));
        }
        security_current(writer.as_ref().unwrap(), &security.expected)?;
        let mut offset = 0;
        while offset < bytes.len() {
            current()?;
            match writer.as_mut().unwrap().write(&bytes[offset..]) {
                Ok(0) => return Err(fail("write-zero")),
                Ok(count) => offset += count,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                Err(error) => return Err(io_fail("write", error)),
            }
        }
        current()?;
        writer
            .as_ref()
            .unwrap()
            .sync_all()
            .map_err(|error| io_fail("file-sync", error))?;
        let written = stamp(writer.as_ref().unwrap())?;
        if !same_file(&original, &written) || written.bytes != bytes.len() as u64 {
            return Err(fail("written-identity"));
        }
        security_current(writer.as_ref().unwrap(), &security.expected)?;
        close_once(&mut writer, "write-close")?;
        current()?;
        // WRITE_THROUGH plus FlushFileBuffers covers the file. No Unix directory-fsync claim.
        directory_current(&parent_path, parent, &identity)?;
        reader = Some(open_file(
            &path,
            GENERIC_READ,
            FILE_SHARE_READ,
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            None,
            "readback-open",
        )?);
        let reopened = stamp(reader.as_ref().unwrap())?;
        // Windows can defer last-write metadata until the final writer closes.
        if !same_file(&written, &reopened) || reopened.bytes != bytes.len() as u64 {
            return Err(fail("readback-identity"));
        }
        security_current(reader.as_ref().unwrap(), &security.expected)?;
        let mut returned = Zeroizing::new(Vec::with_capacity(bytes.len()));
        let mut chunk = Zeroizing::new([0u8; 8192]);
        loop {
            current()?;
            let count = match reader.as_mut().unwrap().read(&mut *chunk) {
                Ok(count) => count,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(io_fail("readback-read", error)),
            };
            if count == 0 {
                break;
            }
            if returned.len().saturating_add(count) > bytes.len() {
                return Err(fail("readback-bounds"));
            }
            returned.extend_from_slice(&chunk[..count]);
        }
        current()?;
        if returned.as_slice() != bytes || stamp(reader.as_ref().unwrap())? != reopened {
            return Err(fail("readback-changed"));
        }
        security_current(reader.as_ref().unwrap(), &security.expected)?;
        // The fresh reader denies write/delete sharing, so its name cannot be replaced while held.
        directory_current(&parent_path, parent, &identity)?;
        close_once(&mut reader, "readback-close")?;
        current()?;
        Ok(returned)
    })();
    let mut cleanup = Vec::new();
    for (file, stage) in [
        (&mut writer, "write-close"),
        (&mut reader, "readback-close"),
        (&mut parent, "parent-close"),
    ] {
        if let Err(error) = close_once(file, stage) {
            cleanup.push(error.primary);
            cleanup.extend(error.cleanup);
        }
    }
    match work {
        Err(mut error) => {
            error.cleanup.extend(cleanup);
            Err(error)
        }
        Ok(value) if cleanup.is_empty() => Ok(value),
        Ok(_) => {
            let primary = cleanup.remove(0);
            Err(Failure { primary, cleanup })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn synthetic_archive_has_private_security_and_fresh_readback() {
        let directory = tempfile::tempdir().unwrap();
        let selected = directory.path().join("synthetic.smkbackup");
        let bytes = b"synthetic encrypted archive";
        assert_eq!(
            save(&selected, bytes, &|| Ok(())).unwrap().as_slice(),
            bytes
        );
        assert_eq!(std::fs::read(&selected).unwrap(), bytes);
        assert!(save(&selected, b"must not replace", &|| Ok(())).is_err());
        assert_eq!(std::fs::read(&selected).unwrap(), bytes);
    }
    #[test]
    fn cancellation_never_returns_partial_ciphertext_or_overwrites_existing_files() {
        let directory = tempfile::tempdir().unwrap();
        let selected = directory.path().join("canceled.smkbackup");
        let bytes = b"synthetic encrypted archive";
        let calls = std::cell::Cell::new(0usize);
        let error = save(&selected, bytes, &|| {
            let count = calls.get() + 1;
            calls.set(count);
            if count >= 4 {
                Err(fail("canceled"))
            } else {
                Ok(())
            }
        })
        .unwrap_err();
        assert_eq!(error.primary.stage, "canceled");
        assert!(calls.get() >= 4);
        let original = directory.path().join("original");
        let alias = directory.path().join("hardlink");
        std::fs::write(&original, b"unchanged").unwrap();
        std::fs::hard_link(&original, &alias).unwrap();
        assert!(save(&alias, bytes, &|| Ok(())).is_err());
        assert_eq!(std::fs::read(&original).unwrap(), b"unchanged");
    }
    #[test]
    fn held_writer_rejects_replacement_or_detects_new_alias_before_readback() {
        let directory = tempfile::tempdir().unwrap();
        let selected = directory.path().join("selected");
        let alias = directory.path().join("alias");
        let attempted = std::cell::Cell::new(false);
        let linked = std::cell::Cell::new(false);
        let bytes = b"synthetic encrypted archive";
        let result = save(&selected, bytes, &|| {
            if !attempted.get() && selected.exists() {
                attempted.set(true);
                assert!(std::fs::rename(&selected, directory.path().join("replaced")).is_err());
                linked.set(std::fs::hard_link(&selected, &alias).is_ok());
            }
            Ok(())
        });
        assert!(attempted.get());
        if linked.get() {
            assert!(result.is_err());
        } else {
            assert_eq!(result.unwrap().as_slice(), bytes);
        }
    }
    #[test]
    fn nonlocal_paths_and_alternate_data_stream_names_refuse_before_creation() {
        for path in [
            r"\\server\share\archive",
            r"C:relative",
            r"\\?\GLOBALROOT\Device\archive",
        ] {
            assert!(save(Path::new(path), b"synthetic encrypted archive", &|| Ok(())).is_err());
        }
        let directory = tempfile::tempdir().unwrap();
        for name in ["archive:stream", "trailing.", "trailing "] {
            assert!(save(
                &directory.path().join(name),
                b"synthetic encrypted archive",
                &|| Ok(())
            )
            .is_err());
        }
    }
}
