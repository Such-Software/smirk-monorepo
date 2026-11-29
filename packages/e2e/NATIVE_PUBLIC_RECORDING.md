# Genuine native public UI observation

> Status: explicit opt-in source lane · Updated: 2026-11-08 · Owner: Smirk E2E

This macOS/Linux lane records the normal Chromium extension from a verified staged v0.3.2
candidate. An operator uses its actual controls. It imports no test peer,
synthetic backend, fixture wallet, protocol projection or runtime callback.
The recorder does not drive or authorize transactions and records no swap verdict.
Keep separate qualification evidence for each actual peer, backend, role, chain
transaction, confirmation, fee and recovery result.

Use a clean isolated source checkout at the candidate's exact protected source.
First [stage all four platforms from one fresh admitted Builds dispatch](../../scripts/stage-collected-candidate.md), run the
app artifact/provenance and platform signature checks, and retain that evidence.
The recorder independently uses the owning staged-release verifier, binds the
source/run/wrapper, and compares every unpacked extension file with the staged
Chrome ZIP. It rechecks that public artifact graph after capture. Signature and
live-chain verification remain separate receipt fields and stay false here.

Create an explicit mode 0700 browser profile below `~/Build` for the selected
wallet. Its parent chain must be physical and protected from other users' writes.
Only this invocation may use that profile. The recorder launches it with the
staged extension as its sole enabled extension; it never copies, exports, removes
or reads wallet files. The actual product may read and persist its own profile.
Keep that profile and any unresolved swap after failure or interruption.

The command uses only public paths and identifiers. Final source/run, staging,
profile, output, role and actual native offer event ID require an exact reviewed
execution selection. This example does not supply those missing inputs:

```sh
FOOTAGE=guarded node --import tsx packages/e2e/scripts/native-p2p-public-record.mjs \
  --activate native-p2p-public-v1 --version 0.3.3 \
  --staged "$HOME/Build/smirk-release/v0.3.3-run-RUN/staged" \
  --run RUN --source PROTECTED_SOURCE_PIN \
  --dist "$HOME/Build/smirk-release/v0.3.3-run-RUN/chrome" \
  --profile "$HOME/Build/smirk-native-video/private/selected-profile" \
  --out "$HOME/Build/smirk-native-video/private/new-observation" \
  --case PUBLIC_OFFER_EVENT_ID --role ordinary-follower \
  --wait-seconds 900 --seconds 1800
```

Use the same version at staging and recording. For 0.3.3, pass `--activate stage-collected-v033-v1 --version 0.3.3` to `scripts/stage-collected-candidate.mjs`. Omitting the version keeps the existing 0.3.2 selection.

The admitted command prints only its process ID and static instructions. After
the desired public result and its hold, finish the clip from another terminal with
`kill -USR1 RECORDER_PID`. This requests footage completion, closes only the owned
browser, and permits encoding after the normal checks. It declares no swap result.
`Ctrl-C`, `SIGINT` and `SIGTERM` cancel instead, retaining incomplete evidence.
Finishing before the public case is armed cannot produce footage. The time limit
is a bounded clip window, not a promise to record every confirmation of a long swap.

The fixed roles are `ordinary-follower` and `reverse-requester`. Their genuine
peer must have published the selected offer before launch. Fresh maker authoring
is outside this lane: its generated offer ID and live owner cannot be supplied
by closing and reopening an authoring session. A role label describes the
operator's selected view; the
recorder does not authenticate the participant's protocol role. Use the genuine
public event ID shared by that case, retained with the qualification evidence.
No password, seed, key, token or private wallet file is a command input.
`DEBUG`, `PWDEBUG` and ordinary Playwright capture overrides refuse.

Import and unlock happen through the actual UI while no recorder exists.
Capture begins only after two stable observations of the selected extension's
native route and the exact case exported by its genuine Session. Every frame
retains the existing secret guard and the native restriction before and after
the screenshot. Navigation, hidden/unknown route, changed case/revision, busy or
suspended state, saved/private views, dialogs, password/file input and full-unlock
surfaces either withhold a frame or discard an in-flight frame. Private intervals
appear as solid dark cards. Unknown guard results never produce a screenshot.

The operator follows the existing video policy: six seconds before an action,
twelve seconds on the resulting settled screen and twenty-five seconds on key
results. This observation lane does not observe every manual interaction and
therefore keeps `automaticHoldPolicyVerified` false. It cannot replace the
separately guarded automated E2E lane's action/hold assertions.

Admission waits at most fifteen minutes; capture lasts at most thirty minutes.
The fixed budget stops before 7,200 guarded samples or 512 MiB of sample bytes,
counted before deduplication. Two GiB of free space is required. Output is
create-only, mode 0700/0600, and cannot overlap the profile or artifact tree.
After capture, only the owned browser context is closed. Unknown browser or
recorder retirement refuses encoding and retains evidence. No process-name kill,
profile deletion or automatic retry is available.

The lane retains `observation.json`, the guarded timeline and frames. A completed
observation with positively retired browser/recorder and unchanged artifact proof
also produces `public-observation.mp4` and `video-receipt.json`. The encoder keeps
elapsed time and withheld intervals at 1.0x, caps its output, and checks the actual
encoded duration. Interrupted/empty/exhausted observations do not get a completed
video receipt. The source tests record only owned solid-color sentinel frames.

Raw footage stays under Build. Review the entire original before moving approved
media to `~/Seafile/Marketing Media`; retain the original evidence separately.
Nothing uploads automatically.

## Platform boundary and checklist

The packaged macOS AX smoke owns signed-image, isolation, frontmost-window and
secret-screen checks for its Home/lock/history flow. Its AX projection has no
native case/revision/busy binding, so this Chromium lane does not activate a Mac
native-swap recording. Extending that path requires its own exact public-case
projection and independent privacy review.

- [ ] One fresh source PIN, Builds wrapper/run and complete verified staged set.
- [ ] Exact unpacked Chrome ZIP and retained private profile selected.
- [ ] Actual case, participant/backend qualification and spending scope reviewed.
- [ ] No private UI frames; browser/recorder retirement positively observed.
- [ ] Original footage reviewed; protocol, chain and release verdicts remain separate.
