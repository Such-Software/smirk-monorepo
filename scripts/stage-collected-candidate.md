# Stage a fresh Smirk client candidate

> Status: explicit opt-in local staging · Updated: 2026-11-08 · Owner: Smirk release artifacts

Use this source-owned helper after the protected Fleet schema 2 collector has
completed one fresh initial dispatch. Review the actual collection receipt and
its SHA-256, source PIN, Builds wrapper, ingress base and run ID first. These are
public selectors. Local receipt hashes select evidence; they do not authenticate
its origin. Fleet's independently authenticated provider collection remains the
owner of that proof.

The fixed command consumes only `collection.json` and the five original
`native.zip`, `macos.zip`, `linux.zip`, `windows.zip` and `extension.zip` files.
It rejects partial/failed selections, mixed identities, changed archive bytes,
unknown collection members and duplicate JSON keys. The selected workflow is the
reviewed private desktop workflow. Supply the matching version and activation
selector for 0.3.2, 0.3.3 or 0.3.4. The command has no repository, network, signing,
credential or publication option.

Prepare the private run parent below Build. From the exact reviewed source,
substitute the actual independently reviewed public identifiers and paths:

```sh
node scripts/stage-collected-candidate.mjs --version 0.3.4 --activate stage-collected-v034-v1 \
  --collection "$HOME/Build/EXACT_COLLECTION/collection.json" \
  --collection-sha256 REVIEWED_COLLECTION_SHA256 --run ACTUAL_RUN_ID \
  --source PROTECTED_SOURCE_PIN --wrapper BUILDS_WRAPPER --ingress-base BUILDS_BASE \
  --dest "$HOME/Build/smirk-release/v0.3.4-run-ACTUAL_RUN_ID/staged"
```

The run parent must already exist, be mode 0700, owned by the current user and
reachable through a safe physical path. The destination must be absent. There
is no overwrite, merge, repair or retry lane. Failed staging retains its partial
directory and original collection, and never acquires a completion receipt.

Archive admission precedes writes. ZIP/TAR paths, duplicate/case aliases, link
and special-file types, sizes, CRC/checksums and member bounds are checked. The
fixed desktop exporter is flat. Bounded PAX ownership/timestamp/xattr metadata is
ignored, never applied; recognized AppleDouble sidecars must correspond to an
actual member or the root directory and are discarded. Metadata is never printed.
Native inflation is capped at 24 MiB/16 archive entries before decompression.
Other roles are capped at 1 GiB and 256 entries each, with 2 GiB total staged
bytes. The initial free-space floor is 2.5 GiB. These are decoded-data bounds,
not a claim about process RSS.

Only the selected platform's artifact types and its exact provenance members
are accepted. Source-owned historical v0.3.0 toolchain/checksum text carried by
the existing extension exporter stays explicitly named; no prior binary or run
is borrowed. The native bundle preserves every original byte and passes the
existing portable native source/qualification validator for this Builds wrapper
and combined selector. The v0.3.4 Chrome package must also preserve the qualified
v0.3.2 funded-follower transition and run-21009 receipt-only transition. The
original admission receipt and producer path remain intact.

Files are copied create-only under private directories and read back. Linux
AppImages receive mode 0700 for later separately authorized execution; other
files are mode 0600. Nothing executes an archive payload. The owning
`release-artifacts.mjs` verifier checks all four staged platforms against the
same source/tree/wrapper/ingress base before `STAGING-RECEIPT.json` is written.
Collection evidence is rechecked before completion.

The completed stage includes `native-bundle/` and the ordinary platform layout.
It keeps signature, release and publication verdicts false. Verify Apple trust,
Windows signatures, updater signatures and GPG evidence separately. To unpack
the verified Chrome ZIP into a fresh browser directory, use the existing
`scripts/extract-release-candidate.py` helper, then the recorder's own ZIP/dist
comparison. The [public native recorder](../packages/e2e/NATIVE_PUBLIC_RECORDING.md)
uses that actual staged artifact and remains separate from live-chain evidence.

## Checklist

- [ ] Fresh completed schema 2 collection and exact hashes reviewed.
- [ ] Public source, wrapper, base and initial run selected independently.
- [ ] New private destination and retained originals confirmed.
- [ ] All four provenance checks and native readback passed.
- [ ] Platform trust, protocol qualification, approved video and delivery recorded separately.
