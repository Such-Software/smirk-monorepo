import { useEffect, useRef, useState } from 'preact/hooks';
import {
  api,
  deriveNostrIdentity,
  nostrKeySource,
  addDerivedIdentity,
  addBurnerIdentity,
  importIdentity,
  setActiveIdentity,
  renameIdentity,
  removeIdentity,
  resolveIdentity,
  encodeNsec,
  shortNpub,
  type IdentityVault,
  type StoredIdentity,
  type UnlockedWallet,
} from '@smirk/core';
import { IdentityAvatar, copyText, CopyableNpub } from '@smirk/ui';
import { settingsInputStyle } from '../ui-shared';
import {
  loadVault,
  loadVaultByFingerprint,
  saveVault,
  vaultCrypto,
  refreshActiveNostrKeyCache,
  exportVaultBackup,
  restoreVaultBackup,
  isForeignVaultBackup,
} from '../nostr-vault';
import { profileTarget, publishNip05Profile } from '../nostr-link';
import { nip05HomeDomain } from '../nip05';
import { walletKeystore, store } from '../singletons';
import { writeSessionCache } from '../session-cache';
import { authorizeOperation, assertOperationSession } from '../operation-auth';
import { confirmAction, useActionDialogScope } from '../action-dialog';

/**
 * Settings → Nostr identities (P2 multi-identity switcher). One wallet, many
 * identities: seed-derived (recoverable), random "burner" (seed-independent
 * compartmentalization), and `nsec`-imported (carried in from Goblin/another
 * wallet). Switch the active one, rename, remove, and link your PRIMARY (account-0)
 * identity to the backend for "Sign in with Nostr" (NIP-98): the backend account is
 * bound to the stable primary, not the switchable active identity. Burner/imported private keys are
 * encrypted at rest under a mnemonic-derived key; the plaintext never leaves an
 * unlocked context. See nostr-vault.ts + @smirk/core identity-store.
 */
// Scoped roots keep identity management available throughout the unlock period.
// The inline unlock remains a recovery path for an incomplete legacy session.

export function NostrIdentityRoute({
  wallet,
  onBack,
  onUnlocked,
}: {
  wallet: UnlockedWallet;
  onBack: () => void;
  /** Called after a successful inline unlock so the app can adopt the full wallet. */
  onUnlocked?: (w: UnlockedWallet) => void;
}) {
  // A fresh password unlock can replace an incomplete legacy session.
  const [reunlocked, setReunlocked] = useState<UnlockedWallet | null>(null);
  const activeWallet = reunlocked ?? wallet;
  const keySource = nostrKeySource(activeWallet);
  const [vault, setVault] = useState<IdentityVault | null>(null);
  const [linkedPubkey, setLinkedPubkey] = useState<string | null>(null);
  // The account's claimed Smirk username, so we can lead with the human handle
  // (`<username>@<domain>`) instead of a raw npub. Null = no handle claimed.
  const [handle, setHandle] = useState<string | null>(null);
  // Outcome of the /auth/me lookup, so a failed session is never mistaken for
  // "you have no handle". See the effect below.
  const [meState, setMeState] = useState<'loading' | 'ok' | 'unauthenticated' | 'error'>(
    'loading',
  );
  // Result of the last "Publish handle to Nostr" press, so the button reports.
  const [publishMsg, setPublishMsg] = useState<string | null>(null);
  // Why the seed is being asked for, shown NEXT TO the control that was pressed.
  const [unlockPrompt, setUnlockPrompt] = useState<string | null>(null);
  const unlockInputRef = useRef<HTMLInputElement | null>(null);
  // Post-onboarding handle claim. Until now `setMySmirkUsername` had exactly one
  // call site, the onboarding wizard, so a user who skipped that step or whose
  // claim collided had no way to ever get a handle.
  const [claimInput, setClaimInput] = useState('');
  const [claiming, setClaiming] = useState(false);
  const [claimErr, setClaimErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);
  const [nsec, setNsec] = useState('');
  const [renaming, setRenaming] = useState<{ pubkeyHex: string; label: string } | null>(null);
  const [revealedNsec, setRevealedNsec] = useState<{ pubkeyHex: string; nsec: string } | null>(null);
  const [showUnlock, setShowUnlock] = useState(false);
  const [unlockPw, setUnlockPw] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockErr, setUnlockErr] = useState<string | undefined>(undefined);
  const [backupText, setBackupText] = useState('');
  const [showRestore, setShowRestore] = useState(false);
  const [publishingProfile, setPublishingProfile] = useState(false);
  const actionDialog = useActionDialogScope(activeWallet, vault, keySource);
  const inputAtRender = useRef({ nsec, backupText });
  inputAtRender.current = { nsec, backupText };
  const identityActionCurrent = () => {
    if (!actionDialog.isCurrent()) return false;
    try { assertOperationSession(activeWallet); return true; } catch { return false; }
  };
  const assertIdentityCurrent = () => {
    if (!identityActionCurrent()) throw new Error('The identity, wallet, or input changed while confirmation was open.');
  };


  useEffect(() => {
    if (keySource) {
      void loadVault(keySource).then(setVault).catch((e) => setError(String(e)));
      return;
    }
    // An incomplete legacy session can still read public vault metadata.
    setError(undefined);
    void loadVaultByFingerprint(activeWallet.fingerprint)
      .then((v) => {
        if (v) setVault(v);
      })
      .catch(() => {});
  }, [keySource]);

  // Recover an incomplete legacy session through the normal password unlock.
  // Complete restored sessions already have the scoped authority needed here.
  const doInlineUnlock = async () => {
    if (!unlockPw) return;
    setUnlocking(true);
    setUnlockErr(undefined);
    try {
      const w = await walletKeystore.unlock(unlockPw);
      const minutes = (await store.load()).ui.autoLockMinutes ?? 0;
      await writeSessionCache(w, minutes);
      setReunlocked(w);
      // Tell the app, not just this component. `reunlocked` is local state, so
      // without this the rest of the popup kept the stripped wallet: Send still
      // reported "Wallet not unlocked (no keySource available)", Grin flows still
      // refused, and the header chip still would not persist a switch. The user
      // typed their password and the wallet appeared to get worse.
      onUnlocked?.(w);
      setUnlockPw('');
      setShowUnlock(false);
      setUnlockPrompt(null);
    } catch {
      setUnlockErr('Incorrect password');
    } finally {
      setUnlocking(false);
    }
  };

  // Everything server-derived on this screen (your handle, whether the account is
  // linked) comes from this one call. Without a failure path, an unauthenticated or
  // failed /auth/me renders *identically* to "account has no handle": a blank screen
  // with no explanation. Track the outcome so the screen can say which it is; the
  // difference matters, because one is fixed by re-unlocking and the other by
  // claiming a name.
  useEffect(() => {
    let stale = false;
    void api
      .getMe()
      .then((r) => {
        if (stale) return;
        if (r.status === 401) {
          setMeState('unauthenticated');
          return;
        }
        if (!r.data) {
          setMeState('error');
          return;
        }
        setMeState('ok');
        const pk = r.data.nostrPubkey;
        if (pk) setLinkedPubkey((prev) => prev ?? pk);
        setHandle(r.data.username ?? null);
      })
      .catch(() => {
        if (!stale) setMeState('error');
      });
    return () => {
      stale = true;
    };
  }, []);

  /**
   * Ask for the password, VISIBLY.
   *
   * `setShowUnlock(true)` alone is not enough: the unlock field sits at the TOP
   * of a long scrolling panel while the controls that need it are at the BOTTOM.
   * When the field is already open, setting the flag again is a no-op, nothing
   * moves, and `autoFocus` does not re-fire because the input never remounts,
   * so the screen reads as inert.
   *
   * Scroll the field into view, focus it, and leave a note beside the control
   * that was pressed saying what it is waiting for.
   */
  const promptUnlock = (why: string) => {
    setShowUnlock(true);
    setUnlockPrompt(why);
    // Defer so the field exists on the first open.
    setTimeout(() => {
      const el = unlockInputRef.current;
      if (!el) return;
      el.scrollIntoView({ block: 'center' });
      el.focus();
    }, 0);
  };

  // Persist a mutated vault + reflect it in state. `op` labels the in-flight
  // action so buttons can show progress; errors surface, never throw.
  const commit = async (op: string, next: IdentityVault) => {
    if (!keySource) {
      // An incomplete legacy session needs password recovery before a write
      // of throwing on the saveVault non-null assertion.
      promptUnlock('Enter your password to change your identities.');
      return;
    }
    setBusy(op);
    setError(undefined);
    try {
      assertIdentityCurrent();
      await saveVault(keySource, next);
      assertIdentityCurrent();
      setVault(next);
      // Keep the session-cached active key in sync so a switched burner/imported
      // identity survives a warm resume too (see nostr-vault.ts).
      void refreshActiveNostrKeyCache(activeWallet);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save');
    } finally {
      setBusy(null);
    }
  };

  const onSwitch = (pubkeyHex: string) => {
    if (!vault) return;
    void commit('switch', setActiveIdentity(vault, pubkeyHex));
  };
  const onAddDerived = () => {
    if (!vault || !keySource) return;
    void commit('add-derived', addDerivedIdentity(vault, keySource).vault);
  };
  const onAddBurner = async () => {
    if (!vault || !keySource) return;
    // Burner keys are random, NOT seed-derived; restoring the seed on a new
    // device will not bring them back. Make that explicit at creation time.
    const ok = await confirmAction(
      'Create a new burner identity?\n\n' +
        'A burner has a fresh random key that is NOT part of your seed phrase. ' +
        'Restoring your seed on a new device will NOT recover it. back up its nsec ' +
        '(🔑 Reveal) if you want to keep it.', actionDialog.signal,
    );
    if (!ok || !identityActionCurrent()) return;
    void commit('add-burner', addBurnerIdentity(vault, vaultCrypto(keySource).encrypt).vault);
  };
  const onImport = async () => {
    if (!vault || !keySource || !nsec.trim()) return;
    const importedText = nsec.trim();
    // Imported keys are external: stored encrypted here but outside your seed.
    const ok = await confirmAction(
      'Import this nsec?\n\n' +
        'Imported keys are stored encrypted in this wallet but are NOT part of your ' +
        'seed phrase. Keep your own backup of the nsec. restoring your seed elsewhere ' +
        'will not recover it.', actionDialog.signal,
    );
    if (!ok || !identityActionCurrent() || inputAtRender.current.nsec.trim() !== importedText) return;
    try {
      const next = importIdentity(vault, importedText, vaultCrypto(keySource).encrypt).vault;
      setNsec('');
      void commit('import', next);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Invalid nsec');
    }
  };
  const onRename = () => {
    if (!vault || !renaming) return;
    const next = renameIdentity(vault, renaming.pubkeyHex, renaming.label.trim());
    setRenaming(null);
    void commit('rename', next);
  };
  const onRemove = async (id: StoredIdentity) => {
    if (!vault) return;
    const backupNote =
      id.source === 'derived'
        ? 'It can be re-derived from your seed.'
        : 'Its key is NOT in your seed. back up the nsec first or it is gone.';
    if (!await confirmAction(`Remove "${id.label ?? shortNpub(id.npub)}"?\n\n${backupNote}`, actionDialog.signal) || !identityActionCurrent()) return;
    try {
      void commit('remove', removeIdentity(vault, id.pubkeyHex));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Cannot remove');
    }
  };

  const onLinkActive = async () => {
    if (!vault) return;
    if (!keySource) {
      promptUnlock('Enter your password to link your identity.');
      return;
    }
    setBusy('link');
    setError(undefined);
    try {
      // Backend "Sign in with Nostr" binds the STABLE primary (account-0), the same
      // key the auth bootstrap signs with, NOT the switchable active identity, so
      // compartmentalizing with a burner never changes or breaks your Smirk account.
      const target=await profileTarget(assertIdentityCurrent);
      await authorizeOperation('sign', activeWallet, 'Link your primary identity'+target.description);
      target.current();
      const primary = deriveNostrIdentity(keySource, 0);
      const r = await api.linkNostr(primary);
      target.current();
      if (r.data?.nostrPubkey === primary.pubkeyHex) {
        setLinkedPubkey(r.data.nostrPubkey);
        // Advertise the now-linked handle on Nostr so external clients verify it.
        await publishNip05Profile(primary,target);
      }
      else if (r.status === 409) setError('This identity is already linked to a different Smirk account.');
      else if (r.status === 401) setError('Your session expired. unlock and try again.');
      else setError(r.error ?? 'Link failed');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Link failed');
    } finally {
      setBusy(null);
    }
  };

  // Reveal/export the nsec for backup (esp. burner/imported keys, which live ONLY in
  // the encrypted vault). Gated behind an explicit confirm; toggles off on re-tap.
  const onReveal = async (id: StoredIdentity) => {
    if (!vault || !keySource) return;
    if (revealedNsec?.pubkeyHex === id.pubkeyHex) {
      setRevealedNsec(null);
      return;
    }
    const ok = await confirmAction(
      `Reveal the secret key (nsec) for "${id.label ?? shortNpub(id.npub)}"?\n\n` +
        'Anyone with this nsec fully controls this identity. Only reveal it to back it ' +
        'up somewhere safe. never paste it into a website.', actionDialog.signal,
    );
    if (!ok || !identityActionCurrent()) return;
    try {
      await authorizeOperation('sign', activeWallet, "Reveal this identity's private key");
      assertIdentityCurrent();
      const resolved = resolveIdentity(vault, id.pubkeyHex, keySource, vaultCrypto(keySource).decrypt);
      setRevealedNsec({ pubkeyHex: id.pubkeyHex, nsec: encodeNsec(resolved.privateKey) });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reveal the key');
    }
  };

  const onClaimHandle = async () => {
    const wanted = claimInput.trim().replace(/^@/, '').toLowerCase();
    if (!wanted) return;
    setClaiming(true);
    setClaimErr(null);
    try {
      const target=keySource?await profileTarget(assertIdentityCurrent):null;
      if (target) {await authorizeOperation('sign', activeWallet, 'Claim your handle'+target.description);target.current();}
      assertOperationSession(activeWallet);
      const res = await api.setMySmirkUsername(wanted);
      assertIdentityCurrent();
      target?.current();
      if (res.status === 409) {
        // The single most likely outcome when reclaiming a name you used on an
        // older wallet: it is still held by THAT account, which is a different
        // account even though it is the same person.
        setClaimErr(
          `"${wanted}" is already taken. If it was yours on an older wallet, it is still ` +
            `held by that wallet's account. the operator has to release or move it.`,
        );
        return;
      }
      if (res.error || !res.data) {
        setClaimErr(res.error ?? 'Could not claim that handle.');
        return;
      }
      setHandle(res.data.username);
      setClaimInput('');
      // A claimed handle is not discoverable until a kind-0 advertises it.
      if (keySource&&target) await publishNip05Profile(deriveNostrIdentity(keySource,0),target);
    } catch (e) {
      setClaimErr(e instanceof Error ? e.message : 'Could not claim that handle.');
    } finally {
      setClaiming(false);
    }
  };

  const onPublishProfile = async () => {
    if (!keySource) {
      promptUnlock('Enter your password to publish your handle.');
      return;
    }
    setPublishingProfile(true);
    setPublishMsg(null);
    try {
      const target=await profileTarget(assertIdentityCurrent);
      if(target.relay) await authorizeOperation('sign', activeWallet, 'Publish your primary profile to '+target.relay);
      target.current();
      const res = await publishNip05Profile(
        deriveNostrIdentity(keySource, 0), target,
      );
      target.current();
      if (res.ok) setPublishMsg(`Published ${res.nip05} to Nostr.`);
      else if (res.reason === 'no-handle') setPublishMsg('Claim a Smirk handle before publishing it.');
      else if (res.reason === 'no-relays') setPublishMsg('No Nostr relays are configured on this backend.');
      else setPublishMsg(`Could not publish: ${res.detail ?? 'the relays did not accept it'}`);
    } catch (e) {
      setPublishMsg(e instanceof Error ? e.message : 'Could not publish your profile.');
    } finally {
      setPublishingProfile(false);
    }
  };

  // Download an encrypted backup of the whole identity vault so burner/imported keys
  // survive a reinstall. Sealed under the mnemonic-derived key (same trust boundary
  // as the seed): only THIS wallet's seed can restore it.
  const onExportBackup = async () => {
    if (!keySource) {
      setShowUnlock(true);
      return;
    }
    try {
      const blob = await exportVaultBackup(keySource);
      const url = URL.createObjectURL(new Blob([blob], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'smirk-identities-backup.json';
      a.click();
      URL.revokeObjectURL(url);
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Export failed');
    }
  };

  const onRestoreBackup = async () => {
    if (!keySource) {
      setShowUnlock(true);
      return;
    }
    const text = backupText.trim();
    if (!text) return;
    if (
      isForeignVaultBackup(keySource, text) &&
      !await confirmAction(
        'This backup was made with a DIFFERENT wallet seed, so its keys cannot be ' +
          'decrypted here. Continue anyway?', actionDialog.signal,
      )
    ) {
      return;
    }
    if (!identityActionCurrent() || inputAtRender.current.backupText.trim() !== text) return;
    const assertRestoreCurrent = () => {
      assertIdentityCurrent();
      if (inputAtRender.current.backupText.trim() !== text) throw new Error('The backup input changed while restore was pending.');
    };
    setBusy('restore');
    setError(undefined);
    try {
      const merged = await restoreVaultBackup(keySource, text, assertRestoreCurrent);
      assertIdentityCurrent();
      setVault(merged);
      void refreshActiveNostrKeyCache(activeWallet);
      setBackupText('');
      setShowRestore(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Restore failed');
    } finally {
      setBusy(null);
    }
  };

  const sourceBadge: Record<StoredIdentity['source'], { text: string; color: string }> = {
    derived: { text: 'seed', color: '#6366f1' },
    burner: { text: 'burner', color: '#f59e0b' },
    imported: { text: 'imported', color: '#22c55e' },
  };
  const activeIdentity = vault?.identities.find((i) => i.pubkeyHex === vault.active);

  return (
    <div data-testid="settings-nostr-screen">
      <button onClick={onBack} style={backBtn}>
        ‹ Back
      </button>
      <h2 style={{ fontSize: 16, marginTop: 4 }}>Nostr identities</h2>
      <p style={{ fontSize: 12, opacity: 0.7, lineHeight: 1.4, marginTop: 4 }}>
        Switch which identity signs, pays, and receives. Burner + imported keys are
        encrypted with your wallet. Back up an nsec before removing it.
      </p>

      {!keySource && (
        <div
          data-testid="nostr-locked-notice"
          style={{
            marginTop: 10,
            padding: '10px 12px',
            borderRadius: 8,
            background: 'rgba(245,158,11,0.10)',
            border: '1px solid rgba(245,158,11,0.35)',
            fontSize: 12,
            lineHeight: 1.4,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <span style={{ opacity: 0.9 }}>
            🔓 You can view your identities. Enter your password to add, switch, rename,
            reveal, or import.
          </span>
          {!showUnlock ? (
            <button
              data-testid="nostr-unlock-manage"
              onClick={() => setShowUnlock(true)}
              style={{ ...actionBtn, alignSelf: 'flex-start' }}
            >
              Unlock to manage
            </button>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="password"
                  autoFocus
                  ref={unlockInputRef}
                  data-testid="nostr-unlock-input"
                  value={unlockPw}
                  placeholder="Password"
                  disabled={unlocking}
                  onInput={(e) => setUnlockPw((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => {
                    if ((e as KeyboardEvent).key === 'Enter') void doInlineUnlock();
                  }}
                  style={{ ...settingsInputStyle, flex: 1 }}
                />
                <button
                  data-testid="nostr-unlock-submit"
                  onClick={() => void doInlineUnlock()}
                  disabled={unlocking || !unlockPw}
                  style={actionBtn}
                >
                  {unlocking ? '…' : 'Unlock'}
                </button>
              </div>
              {unlockErr && <span style={{ color: '#ef4444' }}>{unlockErr}</span>}
            </div>
          )}
        </div>
      )}

      {/* No handle is not the same as no answer. Rendering both as an empty gap makes
          "my handle is missing" impossible to act on, so say which one it is. */}
      {!handle && meState !== 'loading' && (
        <div
          data-testid="nostr-handle-absent"
          style={{
            marginTop: 10,
            padding: '10px 12px',
            borderRadius: 10,
            background: 'rgba(255,255,255,0.04)',
            border: '1px solid rgba(255,255,255,0.10)',
            fontSize: 12,
            opacity: 0.85,
          }}
        >
          {meState === 'unauthenticated'
            ? 'Not signed in to this backend right now, so your handle cannot be shown. Unlock the wallet and reopen this screen.'
            : meState === 'error'
              ? 'Could not reach this backend to look up your handle.'
              : `No Smirk handle is claimed on the account this wallet is signed in to at ${nip05HomeDomain()}. A handle claimed by a previous wallet or a different seed does not carry over on its own.`}

          {meState === 'ok' && (
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  data-testid="nostr-claim-handle-input"
                  value={claimInput}
                  onInput={(e) => setClaimInput((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => {
                    if ((e as KeyboardEvent).key === 'Enter') void onClaimHandle();
                  }}
                  placeholder="yourname"
                  autocapitalize="none"
                  autocorrect="off"
                  spellcheck={false}
                  disabled={claiming}
                  style={{ ...settingsInputStyle, flex: 1, minWidth: 0 }}
                />
                <span style={{ fontSize: 12, opacity: 0.7, whiteSpace: 'nowrap' }}>
                  @{nip05HomeDomain()}
                </span>
              </div>
              <button
                data-testid="nostr-claim-handle-btn"
                onClick={() => void onClaimHandle()}
                disabled={claiming || !claimInput.trim()}
                style={{ ...primaryBtn, alignSelf: 'flex-start' }}
              >
                {claiming ? 'Claiming…' : 'Claim this handle'}
              </button>
              {claimErr && (
                <span data-testid="nostr-claim-handle-error" style={{ color: '#ef4444', fontSize: 12 }}>
                  {claimErr}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {handle && (
        <div
          data-testid="nostr-handle"
          style={{
            marginTop: 10,
            padding: '10px 12px',
            borderRadius: 10,
            background: 'rgba(245,197,66,0.10)',
            border: '1px solid rgba(245,197,66,0.35)',
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          <span style={{ fontSize: 11, opacity: 0.6 }}>Your Smirk handle</span>
          <span style={{ fontSize: 15, fontWeight: 700, wordBreak: 'break-all' }}>
            {handle}@{nip05HomeDomain()}
          </span>
          <span style={{ fontSize: 11, opacity: 0.75 }}>
            {linkedPubkey
              ? '✓ verified. people can find and pay you by this name'
              : 'Reserved. Link your identity below to activate it.'}
          </span>
        </div>
      )}

      {activeIdentity ? (
        <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 11, opacity: 0.6 }}>Active npub</span>
          <div
            data-testid="nostr-npub"
            style={{
              fontFamily: 'monospace',
              fontSize: 11,
              wordBreak: 'break-all',
              padding: '8px 10px',
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid rgba(255,255,255,0.10)',
              borderRadius: 6,
              cursor: 'pointer',
            }}
            title="Click to copy"
            onClick={() => void copyText(activeIdentity.npub).catch(() => {})}
          >
            {activeIdentity.npub}
          </div>
        </div>
      ) : null}

      <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {(vault?.identities ?? []).map((id) => {
          const active = id.pubkeyHex === vault?.active;
          const linked = linkedPubkey === id.pubkeyHex;
          const badge = sourceBadge[id.source];
          return (
            <div key={id.pubkeyHex} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div
                data-testid={`nostr-identity-${id.pubkeyHex}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: active ? 'rgba(99,102,241,0.12)' : 'rgba(255,255,255,0.04)',
                  border: `1px solid ${active ? 'rgba(99,102,241,0.5)' : 'rgba(255,255,255,0.10)'}`,
                }}
              >
                <IdentityAvatar pubkeyHex={id.pubkeyHex} size={30} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontSize: 13, fontWeight: active ? 600 : 400 }}>
                      {id.label ?? shortNpub(id.npub)}
                    </span>
                    <span style={{ fontSize: 9, padding: '1px 5px', borderRadius: 4, background: `${badge.color}22`, color: badge.color }}>
                      {badge.text}
                    </span>
                    {linked ? <span style={{ fontSize: 10, color: '#22c55e' }}>✓ linked</span> : null}
                  </div>
                  <div style={{ fontFamily: 'monospace', fontSize: 10, opacity: 0.55, wordBreak: 'break-all' }}>
                    <CopyableNpub
                      value={id.npub}
                      display={shortNpub(id.npub)}
                      testid={`nostr-copy-npub-${id.pubkeyHex}`}
                    />
                  </div>
                </div>
                {active ? (
                  <span style={{ fontSize: 11, color: '#6366f1' }}>active</span>
                ) : (
                  <button
                    data-testid={`nostr-switch-${id.pubkeyHex}`}
                    onClick={() =>
                      keySource
                        ? onSwitch(id.pubkeyHex)
                        : promptUnlock('Enter your password to switch identity.')
                    }
                    disabled={!!busy}
                    style={smallBtn}
                    title="Use this identity"
                  >
                    Use
                  </button>
                )}
                <button
                  onClick={() =>
                    keySource
                      ? setRenaming({ pubkeyHex: id.pubkeyHex, label: id.label ?? '' })
                      : promptUnlock('Enter your password to rename this identity.')
                  }
                  disabled={!!busy}
                  style={smallBtn}
                  title="Rename"
                >
                  ✎
                </button>
                <button
                  data-testid={`nostr-reveal-${id.pubkeyHex}`}
                  onClick={() =>
                    keySource
                      ? onReveal(id)
                      : promptUnlock('Enter your password to reveal this secret key.')
                  }
                  disabled={!!busy}
                  style={smallBtn}
                  title="Reveal / export secret key (nsec)"
                >
                  🔑
                </button>
                {(vault?.identities.length ?? 0) > 1 ? (
                  <button data-testid={`nostr-remove-${id.pubkeyHex}`} onClick={() => onRemove(id)} disabled={!!busy} style={{ ...smallBtn, color: '#ef4444' }} title="Remove">
                    ✕
                  </button>
                ) : null}
              </div>
              {revealedNsec?.pubkeyHex === id.pubkeyHex ? (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'rgba(239,68,68,0.08)',
                    border: '1px solid rgba(239,68,68,0.4)',
                  }}
                >
                  <span style={{ fontSize: 10, color: '#ef4444', fontWeight: 600 }}>
                    Secret key. back this up, never share it
                  </span>
                  <div
                    data-testid={`nostr-nsec-${id.pubkeyHex}`}
                    onClick={() => void copyText(revealedNsec.nsec).catch(() => {})}
                    title="Click to copy"
                    style={{ fontFamily: 'monospace', fontSize: 11, wordBreak: 'break-all', cursor: 'pointer' }}
                  >
                    {revealedNsec.nsec}
                  </div>
                  <button onClick={() => setRevealedNsec(null)} style={{ ...smallBtn, alignSelf: 'flex-start' }}>
                    Hide
                  </button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {renaming ? (
        <div style={{ marginTop: 10, display: 'flex', gap: 6 }}>
          <input
            autoFocus
            value={renaming.label}
            placeholder="Private label (e.g. market seller)"
            onInput={(e) => setRenaming({ ...renaming, label: (e.target as HTMLInputElement).value })}
            style={{ ...settingsInputStyle, flex: 1 }}
          />
          <button onClick={onRename} style={smallBtn}>Save</button>
          <button onClick={() => setRenaming(null)} style={smallBtn}>Cancel</button>
        </div>
      ) : null}

      <div style={{ marginTop: 14, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button data-testid="nostr-add-derived" onClick={onAddDerived} disabled={!!busy || !keySource} style={actionBtn}>
          + Seed account
        </button>
        <button data-testid="nostr-add-burner" onClick={onAddBurner} disabled={!!busy || !keySource} style={actionBtn}>
          + Burner
        </button>
      </div>

      <div style={{ marginTop: 10, display: 'flex', gap: 6 }}>
        <input
          data-testid="nostr-import-nsec"
          value={nsec}
          placeholder="Import nsec1…"
          onInput={(e) => setNsec((e.target as HTMLInputElement).value)}
          style={{ ...settingsInputStyle, flex: 1 }}
        />
        <button data-testid="nostr-import-btn" onClick={onImport} disabled={!!busy || !nsec.trim() || !keySource} style={actionBtn}>
          Import
        </button>
      </div>

      {/* Encrypted backup of the whole vault: the recovery path for burner +
          imported keys, which are NOT re-derivable from the seed. */}
      <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button data-testid="nostr-export-backup" onClick={() => void onExportBackup()} disabled={!!busy || !keySource} style={actionBtn}>
            ⬇ Export identities backup
          </button>
          <button data-testid="nostr-restore-toggle" onClick={() => setShowRestore((s) => !s)} disabled={!!busy || !keySource} style={actionBtn}>
            Restore…
          </button>
        </div>
        <p style={{ fontSize: 11, opacity: 0.6, lineHeight: 1.4, margin: 0 }}>
          Encrypted with a key derived from your recovery phrase. Only this wallet can restore it. It's how burner
          and imported keys survive a reinstall.
        </p>
        {showRestore && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <textarea
              data-testid="nostr-restore-input"
              value={backupText}
              placeholder="Paste an identities backup (JSON)…"
              onInput={(e) => setBackupText((e.target as HTMLTextAreaElement).value)}
              style={{ ...settingsInputStyle, minHeight: 60, resize: 'vertical', fontFamily: 'monospace', fontSize: 11 }}
            />
            <button data-testid="nostr-restore-btn" onClick={() => void onRestoreBackup()} disabled={busy === 'restore' || !backupText.trim()} style={{ ...actionBtn, alignSelf: 'flex-start' }}>
              {busy === 'restore' ? 'Restoring…' : 'Restore identities'}
            </button>
          </div>
        )}
      </div>

      <div style={{ marginTop: 16 }}>
        {/* The link binds your STABLE primary (account-0) identity to this account,
            NOT the switchable active/burner. So "linked" is a property of the account,
            independent of which identity is currently active (a burner being active must
            not read as "not linked"). */}
        {linkedPubkey ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div data-testid="nostr-linked-badge" style={linkedBadge}>
              ✓ Your account is linked to your primary Nostr identity
            </div>
            {/* Rendered unconditionally: gating this on `keySource` would hide the
                control outright on a warm resume. The handler prompts for the
                password. */}
            <button data-testid="nostr-publish-profile" onClick={onPublishProfile} disabled={publishingProfile} style={{ ...smallBtn, alignSelf: 'flex-start' }}>
              {publishingProfile ? 'Publishing…' : 'Publish handle to Nostr'}
            </button>
          </div>
        ) : (
          // Not disabled on a missing seed: a disabled primary button is
          // indistinguishable from a broken one. Clicking asks for the password.
          <button data-testid="nostr-link-btn" onClick={() => void onLinkActive()} disabled={busy === 'link' || !vault} style={primaryBtn}>
            {busy === 'link' ? 'Linking…' : 'Link your identity to activate your handle'}
          </button>
        )}
        {/* Shown at the control that was pressed. Without it the only feedback is a
            field far above the fold, which reads as a dead button. */}
        {unlockPrompt && !keySource && (
          <div
            data-testid="nostr-unlock-prompt"
            style={{ fontSize: 12, color: '#f5c542', marginTop: 8 }}
          >
            ↑ {unlockPrompt}
          </div>
        )}
        {publishMsg && (
          <div data-testid="nostr-publish-result" style={{ fontSize: 12, opacity: 0.85, marginTop: 8 }}>
            {publishMsg}
          </div>
        )}
      </div>

      {error && (
        <div data-testid="nostr-error" style={{ color: '#ef4444', fontSize: 12, marginTop: 10 }}>
          {error}
        </div>
      )}
    </div>
  );
}

const backBtn = { background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: 12, padding: '4px 0', opacity: 0.7 } as const;
const smallBtn = { padding: '4px 8px', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 6, color: 'inherit', fontSize: 12, cursor: 'pointer' } as const;
const actionBtn = { padding: '6px 12px', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 6, color: 'inherit', fontSize: 12, cursor: 'pointer' } as const;
const primaryBtn = { padding: '8px 14px', background: 'var(--smirk-accent, #6366f1)', border: 'none', borderRadius: 6, color: 'var(--smirk-accent-fg, #fff)', fontFamily: 'inherit', fontSize: 13, cursor: 'pointer' } as const;
const linkedBadge = { display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderRadius: 6, background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.4)', color: '#22c55e', fontSize: 13 } as const;
