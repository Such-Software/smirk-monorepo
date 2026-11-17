# Desktop wallet snapshot ownership

Status: source implementation, platform runtime qualification required
Updated: 2026-11-15
Owner: desktop native storage

The compiled application's AppData directory and `smirk-storage.json` remain the storage identity. The JSON map and encrypted wallet/ledger formats are unchanged. The renderer can request a batch read, set, or removal; it cannot select a filename, owner generation, or alternate store. Only the bundled main webview has the two fixed commands. The generic store plugin and its command capability are absent.

The native plugin opens the store before window creation. A missing file is fresh; an existing unreadable, malformed, duplicate-key, non-map, oversized, linked, or untrusted file refuses startup. Failed reads never become an empty map. The current bound is 256 MiB; refusal preserves the original file. An OS-held, private `.smirk-storage.lock` has one stable name and is never unlinked. A second cooperating process cannot open the snapshot until the owner retires.
On Unix the owner explicitly unlocks before closing its descriptor: a concurrent
fork must not keep a retired owner locked until exec. An inherited child cannot
use the parent's storage owner or unlock its live parent.

Each batch starts from the current owner snapshot. A private exclusive temporary file receives the complete next map, followed by a file flush, atomic same-directory replacement, directory durability barrier on Unix, and exact readback. macOS additionally uses `F_FULLFSYNC`. Windows uses same-volume `MoveFileExW` with replacement and write-through, without copy fallback. Events and the successful promise follow readback. A failure after replacement is reported as an unknown outcome and poisons the in-process owner. It does not rewrite the old map or retry a possibly completed commit. Interrupted temporary files are preserved; startup never promotes one over the fixed snapshot.

Normal legacy current-user Unix profiles may retain 0755 directories and 0644 files when no other principal can write. Opening does not chmod them. Their existing read exposure remains until an authorized replacement writes the file with mode 0600; the directory remains unchanged. The first-leader profile retains strict 0700/0600 admission. Extended ACLs are checked on macOS; unknown ACL reads refuse. Linux currently refuses nonempty extended POSIX access ACLs conservatively. Windows uses explicit current-user/System private DACLs for new files and checks ownership, grants, reparse points, links, file identity, and held ancestor handles. Ancestors may grant creation of siblings, but grants to change/delete a protected component, its DACL, or owner refuse. Standard System, Administrators, and the fixed TrustedInstaller service SID are trusted only in their explicit OS role; this is not trust in arbitrary service SIDs.

Enrollment retains a native owner identity, generation and header epoch. A completed UI-only snapshot replacement may advance the generation without invalidating the enrolled header. Touching the encrypted header, including changing it away and back, invalidates the lease. A different owner, same-inode external rewrite, pathname replacement, lock replacement, or parent replacement cannot masquerade as an owner commit. Renderer events are not enrollment authority.

The lock coordinates this owner implementation. An old application or another same-user program that ignores it can still race filesystem operations. Close older writers before adopting this version. Checks detect external drift but do not claim protection from an arbitrary hostile same-user process or dishonest filesystem/hardware.

Synthetic checks cover malformed data preservation, batch/null semantics, concurrent batches, explicit ACLs, legacy permissions, owner/enrollment transitions, external replacement, OS process exclusion and abrupt exits at commit stages. These are not power-loss tests or real-profile observations. macOS checks do not qualify Linux or Windows behavior. Windows owning-host tests and filesystem durability validation, Linux runtime checks, and independent source review remain release prerequisites.

References: [Apple filesec implementation](https://github.com/apple-oss-distributions/Libc/blob/main/gen/filesec.c), [Windows MoveFileExW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw), [Windows access-control identities](https://learn.microsoft.com/en-us/archive/msdn-magazine/2008/november/access-control-understanding-windows-file-and-registry-permissions).
