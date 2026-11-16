//! Windows SID/access-mask policy, separated for synthetic cross-platform tests.
// TrustedInstaller's fixed service SID is documented by Microsoft:
// https://learn.microsoft.com/en-us/archive/msdn-magazine/2008/november/access-control-understanding-windows-file-and-registry-permissions
const SYSTEM: &str = "S-1-5-18";
const ADMINS: &str = "S-1-5-32-544";
const INSTALLER: &str = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
pub(super) fn owner_allowed(owner: &str, user: &str, leaf: bool) -> bool {
    owner == user || !leaf && matches!(owner, SYSTEM | ADMINS | INSTALLER)
}
pub(super) fn grant_allowed(who: &str, user: &str, mask: u32, leaf: bool, private: bool) -> bool {
    if who == user || who == SYSTEM || !private && (who == ADMINS || !leaf && who == INSTALLER) {
        return true;
    }
    if private {
        return mask == 0;
    }
    // Broad generic write includes mutable attributes and is not a create-only grant.
    let mutable = 0x4000_0000 | 0x1000_0000 | 0x10 | 0x40 | 0x100 | 0x1_0000 | 0x4_0000 | 0x8_0000;
    // An ancestor may allow creation of new children. It may not allow changing
    // or deleting the protected existing component, its DACL or its ownership.
    // Native code additionally holds every component without FILE_SHARE_DELETE.
    let children_or_contents = if leaf { 0x2 | 0x4 } else { 0 };
    mask & (mutable | children_or_contents) == 0
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ordinary_system_ancestors_do_not_need_current_user_ownership() {
        for sid in [SYSTEM, ADMINS, INSTALLER] {
            assert!(owner_allowed(sid, "user", false));
            assert!(!owner_allowed(sid, "user", true));
        }
        assert!(!owner_allowed("other", "user", false));
        assert!(owner_allowed("user", "user", true));
    }
    #[test]
    fn sibling_creation_is_not_protected_component_mutation() {
        assert!(grant_allowed("other", "user", 0x2 | 0x4, false, false));
        assert!(!grant_allowed("other", "user", 0x2 | 0x4, true, false));
        for mask in [
            0x40,
            0x100,
            0x1_0000,
            0x4_0000,
            0x8_0000,
            0x4000_0000,
            0x1000_0000,
        ] {
            assert!(!grant_allowed("other", "user", mask, false, false));
        }
        assert!(grant_allowed("other", "user", 0x8000_0000, false, false));
        assert!(!grant_allowed("other", "user", 0x8000_0000, true, true));
    }
}
