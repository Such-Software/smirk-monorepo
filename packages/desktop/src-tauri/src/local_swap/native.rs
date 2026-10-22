//! macOS-only native custody boundary. The fixed profile and Keychain seal are
//! enrolled by a separate reviewed procedure. This module neither enrolls them
//! nor establishes funded readiness from their presence. Process checks bind a
//! PID lifetime, executable and accepted TCP tuple. Python imports, wallet
//! balances and custody remain reviewed assertions in the sealed profile.

use super::{custody::*, Action, Amount, Binding, CoinAmounts, PeerObservation, Review, Selection};
use basicswap_desktop_engine::{
    Controller, Credentials, Direction, EngineTransport, FileStore, LocalSide, LoopbackHttp,
    MessageId, PublicProgress, Request,
};
use futures::executor::block_on;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    net::{IpAddr, SocketAddr, TcpStream},
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

#[derive(Default)]
pub(super) struct NativeState {
    session: Option<Session>,
}

#[derive(Clone)]
struct Guard {
    app_data: PathBuf,
    root_id: FileIdentity,
    profile_hash: [u8; 32],
    process: ProcessIdentity,
    case_directory: PathBuf,
    case_directory_id: FileIdentity,
}
impl Guard {
    fn check(&self) -> GuardResult<()> {
        let (_, current_hash, root_id) = read_profile(&self.app_data)?;
        if current_hash != self.profile_hash
            || root_id != self.root_id
            || directory(&self.case_directory, true)? != self.case_directory_id
        {
            return Err(
                "native reviewed case or journal directory changed; reopen only for recovery",
            );
        }
        check_process(&self.process)
    }
}

extern "C" {
    fn smirk_local_swap_connected_owner(
        pid: i32,
        uid: u32,
        sec: u64,
        usec: u64,
        version: i32,
        server_ip: *const u8,
        server_port: u16,
        client_ip: *const u8,
        client_port: u16,
    ) -> i32;
}

fn check_connected_owner(process: &ProcessIdentity, stream: &TcpStream) -> GuardResult<()> {
    let server = stream
        .peer_addr()
        .map_err(|_| "connected engine peer address is unavailable")?;
    let client = stream
        .local_addr()
        .map_err(|_| "connected engine client address is unavailable")?;
    if !server.ip().is_loopback() || !client.ip().is_loopback() {
        return Err("connected engine channel is not loopback");
    }
    let (version, server_ip, client_ip) = match (server.ip(), client.ip()) {
        (IpAddr::V4(server), IpAddr::V4(client)) => {
            let mut s = [0; 16];
            let mut c = [0; 16];
            s[..4].copy_from_slice(&server.octets());
            c[..4].copy_from_slice(&client.octets());
            (4, s, c)
        }
        (IpAddr::V6(server), IpAddr::V6(client)) => (6, server.octets(), client.octets()),
        _ => return Err("connected engine IP families differ"),
    };
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        // SDK-defined fixed structures in C avoid reproducing platform layouts.
        // The accepted socket must match the exact connected TCP tuple, not
        // merely a listener on the same port. No HTTP bytes have been sent.
        let ownership = unsafe {
            smirk_local_swap_connected_owner(
                process.pid,
                process.uid,
                process.started_seconds,
                process.started_micros,
                version,
                server_ip.as_ptr(),
                server.port(),
                client_ip.as_ptr(),
                client.port(),
            )
        };
        match ownership {
            1 => return Ok(()),
            0 if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            0 => return Err("reviewed engine does not own the accepted TCP connection"),
            _ => return Err("accepted engine connection ownership or process lifetime is unknown"),
        }
    }
}

struct GuardedHttp {
    http: LoopbackHttp,
    guard: Guard,
}
impl EngineTransport for GuardedHttp {
    fn endpoint(&self) -> SocketAddr {
        self.http.endpoint()
    }
    fn exchange(
        &mut self,
        request: &Request,
    ) -> basicswap_desktop_engine::Result<Zeroizing<Vec<u8>>> {
        self.guard
            .check()
            .map_err(basicswap_desktop_engine::Error::Refused)?;
        self.http.exchange_checked(request, |stream| {
            self.guard
                .check()
                .map_err(basicswap_desktop_engine::Error::Refused)?;
            check_connected_owner(&self.guard.process, stream)
                .map_err(basicswap_desktop_engine::Error::Refused)
        })
    }
}

impl PeerObservation {
    fn from_progress(progress: &PublicProgress, checked_at: u64) -> Option<Self> {
        (matches!(progress.state, 1..=34 | 36..=39)
            && progress.observed_at > 0
            && progress.observed_at <= 8_640_000_000_000
            && progress.observed_at <= checked_at)
            .then_some(Self {
                state: progress.state,
                observed_at: progress.observed_at,
            })
    }
}

struct Session {
    controller: Controller<FileStore, GuardedHttp>,
    profile: Profile,
    guard: Guard,
    quarantined: bool,
    peer_report: &'static str,
    peer_observation: Option<PeerObservation>,
}

impl Session {
    fn command_started(&mut self) {
        self.peer_observation = None;
    }
    fn progress_checked(&mut self, progress: &PublicProgress, checked_at: u64) {
        self.peer_report = match progress.state {
            8 => "settled",
            17 => "refunded",
            18 => "compensated",
            1..=16 | 20 | 27..=30 | 32 | 34 | 37 | 39 => "pending",
            _ => "unknown",
        };
        self.peer_observation = PeerObservation::from_progress(progress, checked_at);
    }
    fn bound(&mut self, binding: &Binding) -> Result<()> {
        if *binding != self.profile.binding() {
            return Err("caller case or review binding differs from the native session".into());
        }
        if let Err(error) = self.guard.check() {
            self.quarantined = true;
            return Err(error.into());
        }
        Ok(())
    }
    fn view(&self) -> Result<Review> {
        let status = self.controller.status().map_err(|e| e.to_string())?;
        let expired = now()? >= self.profile.mandate.valid_until
            || now()? >= self.profile.admission.valid_until;
        let control = if self.quarantined || status.quarantined {
            "quarantined"
        } else if status.recovery_only {
            "recovery_only"
        } else if expired {
            "disabled"
        } else {
            "authoring"
        };
        let mut view = public_review(
            &self.profile,
            control,
            status.receipts.first().map(|r| r.offer_id.to_hex()),
            status
                .receipts
                .iter()
                .find_map(|r| r.bid_id.map(MessageId::to_hex)),
            self.peer_report,
        );
        view.peer_observation = self.peer_observation;
        Ok(view)
    }
}

pub(super) fn public_review(
    profile: &Profile,
    control: &'static str,
    offer_id: Option<String>,
    bid_id: Option<String>,
    peer_report: &'static str,
) -> Review {
    let m = &profile.mandate;
    let gives_ltc = matches!(
        (m.direction, m.side),
        (Direction::LtcForWow, LocalSide::Maker) | (Direction::WowForLtc, LocalSide::Taker)
    );
    let ltc = Amount {
        asset_id: "ltc",
        atoms: m.ltc_atoms.to_string(),
    };
    let wow = Amount {
        asset_id: "wow",
        atoms: m.wow_atoms.to_string(),
    };
    let (give, receive) = if gives_ltc { (ltc, wow) } else { (wow, ltc) };
    Review {
        case_id: hex::encode(m.case_id),
        review_id: profile.review_id.clone(),
        backend: m.backend_base_url.clone(),
        wallet_fingerprint: profile.wallet_fingerprint.clone(),
        peer_address: m.peer_messaging_address.clone(),
        network: "mainnet",
        side: if m.side == LocalSide::Maker {
            "maker"
        } else {
            "taker"
        },
        give,
        receive,
        exposure: profile.exposure.clone(),
        fee_rate_limits: CoinAmounts {
            ltc: m.max_ltc_fee_rate.to_string(),
            wow: m.max_wow_fee_rate.to_string(),
        },
        selected_fee_rates: m.selected_fee_rates.map(|rates| CoinAmounts {
            ltc: rates.ltc.to_string(),
            wow: rates.wow.to_string(),
        }),
        valid_until: m.valid_until,
        admission_valid_until: profile.admission.valid_until,
        control,
        offer_id,
        bid_id,
        peer_report,
        peer_observation: None,
    }
}

fn reviewed_open_guard(
    profile: &Profile,
    expected: Option<&Binding>,
    recovery_only: bool,
    authoring_side: Option<LocalSide>,
    clock: impl FnOnce() -> Result<u64>,
) -> Result<()> {
    let Some(binding) = expected else {
        return if authoring_side.is_none() && !recovery_only {
            Ok(())
        } else {
            Err("operator role or recovery requires an exact reviewed binding".into())
        };
    };
    // This boundary precedes process access and Keychain custody in open().
    profile.validate_binding(binding)?;
    match (authoring_side, recovery_only) {
        (None, true) => Ok(()),
        (Some(side), false) => {
            if profile.mandate.side != side {
                return Err(
                    "reviewed operator authoring role differs from the enrolled profile".into(),
                );
            }
            let current = clock()?;
            if current >= profile.mandate.valid_until || current >= profile.admission.valid_until {
                return Err("reviewed operator authoring mandate or admission has expired".into());
            }
            Ok(())
        }
        _ => Err("reviewed operator authoring and recovery modes conflict".into()),
    }
}

fn open(
    app_data: &Path,
    selection: Selection,
    expected: Option<&Binding>,
    recovery_only: bool,
    authoring_side: Option<LocalSide>,
) -> Result<Session> {
    if selection.backend.len() > 512 || selection.wallet_fingerprint.len() > 128 {
        return Err("selected backend or wallet fingerprint exceeds its public bound".into());
    }
    let (profile, profile_hash, root_id) = read_profile(app_data)?;
    profile.validate(&selection)?;
    reviewed_open_guard(&profile, expected, recovery_only, authoring_side, now)?;
    let root = app_data.join("local-swap-engine");
    let case_directory = root.join(format!("case-{}", hex::encode(profile.mandate.case_id)));
    if recovery_only {
        // Observation never creates a fresh authoring directory.
        directory(&case_directory, true)?;
    }
    check_process(&profile.process)?;
    let secrets = load_secrets(profile_hash, &profile)?;
    // Only successful creation of a new case directory permits initial
    // authoring. Every existing directory reopens recovery-only, even if empty.
    // Whole-directory rollback/cloning is not fenced by this local mechanism.
    let fresh = if recovery_only {
        false
    } else {
        match fs::DirBuilder::new().mode(0o700).create(&case_directory) {
            Ok(()) => {
                File::open(&root).and_then(|f| f.sync_all()).map_err(|_| {
                    "native case directory durability is uncertain; recovery required"
                })?;
                true
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => false,
            Err(_) => return Err("native case journal directory cannot be created".into()),
        }
    };
    let case_directory_id = directory(&case_directory, true)?;
    let guard = Guard {
        app_data: app_data.to_owned(),
        root_id,
        profile_hash,
        process: profile.process.clone(),
        case_directory,
        case_directory_id,
    };
    guard.check()?;
    let store = FileStore::open(&guard.case_directory).map_err(|e| e.to_string())?;
    let http = LoopbackHttp::new(
        profile.admission.endpoint,
        Credentials::from_password(secrets.password).map_err(|e| e.to_string())?,
        Duration::from_secs(15),
    )
    .map_err(|e| e.to_string())?;
    let transport = GuardedHttp {
        http,
        guard: guard.clone(),
    };
    let scope: [u8; 32] =
        Sha256::digest([b"smirk-native-engine-case-v1/".as_slice(), &profile_hash].concat()).into();
    let controller = if fresh {
        block_on(Controller::create(
            store,
            secrets.journal_key,
            scope,
            profile.mandate.clone(),
            profile.admission.clone(),
            transport,
            now()?,
        ))
    } else {
        block_on(Controller::open_recovery(
            store,
            secrets.journal_key,
            scope,
            profile.mandate.clone(),
            profile.admission.clone(),
            transport,
        ))
    }
    .map_err(|e| e.to_string())?;
    Ok(Session {
        controller,
        profile,
        guard,
        quarantined: false,
        peer_report: "unknown",
        peer_observation: None,
    })
}

fn attach(
    state: &mut NativeState,
    app_data: &Path,
    selection: Selection,
    expected: Option<Binding>,
    recovery_only: bool,
    authoring_side: Option<LocalSide>,
) -> Result<Option<Review>> {
    if let Some(session) = &mut state.session {
        session.profile.validate(&selection)?;
        reviewed_open_guard(
            &session.profile,
            expected.as_ref(),
            recovery_only,
            authoring_side,
            now,
        )?;
        if recovery_only
            && !session
                .controller
                .status()
                .map_err(|e| e.to_string())?
                .recovery_only
        {
            return Err("observation requires a recovery-only native session".into());
        }
        if let Err(error) = session.guard.check() {
            session.quarantined = true;
            return Err(error.into());
        }
        return session.view().map(Some);
    }
    let session = open(
        app_data,
        selection,
        expected.as_ref(),
        recovery_only,
        authoring_side,
    )?;
    let view = session.view()?;
    state.session = Some(session);
    Ok(Some(view))
}

pub(super) fn operate(
    state: &mut NativeState,
    app_data: &Path,
    action: Action,
) -> Result<Option<Review>> {
    match action {
        Action::Open(selection) => return attach(state, app_data, selection, None, false, None),
        #[cfg(feature = "local-swap-operator")]
        Action::OpenReviewed {
            selection,
            binding,
            recovery_only,
            authoring_side,
        } => {
            return attach(
                state,
                app_data,
                selection,
                Some(binding),
                recovery_only,
                authoring_side,
            );
        }
        _ => {}
    }
    let session = state
        .session
        .as_mut()
        .ok_or("native reviewed swap session has not been opened")?;
    match action {
        Action::Command {
            binding,
            operation,
            id,
        } => {
            session.bound(&binding)?;
            if session.quarantined {
                return Err("native case is quarantined; mutation remains refused".into());
            }
            session.command_started();
            let result = match operation.as_str() {
                "publish" if id.is_none() => block_on(session.controller.create_offer(now()?)),
                "take" => block_on(
                    session.controller.create_bid(
                        MessageId::from_hex(
                            id.as_deref().ok_or("exact offer identifier is required")?,
                        )
                        .map_err(|e| e.to_string())?,
                        now()?,
                    ),
                ),
                "accept" => block_on(
                    session.controller.accept_bid(
                        MessageId::from_hex(
                            id.as_deref().ok_or("exact bid identifier is required")?,
                        )
                        .map_err(|e| e.to_string())?,
                        now()?,
                    ),
                ),
                _ => return Err("unsupported native swap command or unexpected identifier".into()),
            };
            if let Err(error) = result {
                // The controller retains intent before POST. If its status is
                // unreadable, preserve uncertainty rather than granting a retry.
                session.quarantined |= session.controller.status().map_or(true, |s| s.quarantined);
                return Err(error.to_string());
            }
            session.peer_report = "pending";
            session.view().map(Some)
        }
        Action::Refresh { binding, bid_id } => {
            session.bound(&binding)?;
            let id = MessageId::from_hex(&bid_id).map_err(|e| e.to_string())?;
            let checked_at = now()?;
            match session.controller.progress(id, checked_at) {
                Ok(progress) => session.progress_checked(&progress, checked_at),
                Err(error) => {
                    session.peer_report = "unknown";
                    return Err(error.to_string());
                }
            }
            session.view().map(Some)
        }
        Action::Open(_) => unreachable!("open is handled before session access"),
        #[cfg(feature = "local-swap-operator")]
        Action::OpenReviewed { .. } => {
            unreachable!("reviewed open is handled before session access")
        }
    }
}

#[cfg(test)]
mod tests;
