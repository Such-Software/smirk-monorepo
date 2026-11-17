//! One compiled Tauri context owns GUI, enrollment and custody identities.
//!
//! The qualification overlay is an explicit build input, not a runtime path
//! selector. A custom WebKit store is mandatory because an unbundled executable
//! cannot rely on a macOS bundle identity to isolate the default store.

use std::sync::OnceLock;
use tauri::utils::config::Config;

type Result<T> = std::result::Result<T, &'static str>;

/// Recognize only the bundled entry document, including Tauri's custom-scheme
/// root URL, whose parsed path is empty rather than a slash.
pub fn is_bundled_main_document(url: &url::Url) -> bool {
    let local = matches!(
        (url.scheme(), url.host_str()),
        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
    );
    let entry = matches!(url.path(), "/" | "/index.html")
        || (url.scheme() == "tauri" && url.path().is_empty());
    local
        && entry
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
}

/// Construct embedded configuration and assets only. This does not create an
/// application, window, storage directory, Keychain query or network client.
pub fn context() -> tauri::Context<tauri::Wry> {
    let mut context = tauri::generate_context!();
    configure_windows(context.config_mut());
    context
}

pub(crate) fn compiled_config() -> &'static Config {
    static CONFIG: OnceLock<Config> = OnceLock::new();
    CONFIG.get_or_init(|| context().config().clone())
}

fn qualification_contracts() -> &'static [Config; 2] {
    static CONTRACTS: OnceLock<[Config; 2]> = OnceLock::new();
    CONTRACTS.get_or_init(|| {
        [
            include_str!("../tauri.swap-qualification.conf.json"),
            include_str!("../tauri.swap-qualification-peer-b.conf.json"),
        ]
        .map(|source| {
            serde_json::from_str(source).expect("checked-in qualification configuration is invalid")
        })
    })
}

fn qualification_contract(config: &Config) -> Result<&'static Config> {
    qualification_contracts()
        .iter()
        .find(|contract| contract.identifier == config.identifier)
        .ok_or("local swap control requires a fixed compiled qualification identity")
}

fn is_qualification(config: &Config) -> bool {
    qualification_contract(config).is_ok()
}

fn contract_store(contract: &Config) -> Result<[u8; 16]> {
    contract
        .plugins
        .0
        .get("smirkQualification")
        .and_then(|value| value.get("dataStoreIdentifier"))
        .and_then(|value| serde_json::from_value::<[u8; 16]>(value.clone()).ok())
        .filter(|store| *store != [0; 16])
        .ok_or("qualification WebKit store contract is missing")
}

fn configure_windows(config: &mut Config) {
    #[cfg(feature = "native-first-leader")]
    crate::native_first_leader::configure_windows(config);
    let Ok(contract) = qualification_contract(config) else {
        return;
    };
    if config.product_name != contract.product_name
        || config.plugins.0.get("smirkQualification")
            != contract.plugins.0.get("smirkQualification")
    {
        return;
    }
    let Ok(store) = contract_store(contract) else {
        return;
    };
    // tauri-utils 2.9.2 serializes this array as a Vec in generated Rust. Keep
    // its UUID in the compiled plugin config and set the typed field before
    // any Builder or window exists. A conflicting explicit value is refused
    // by the guard, never overwritten.
    for window in &mut config.app.windows {
        if window.data_store_identifier.is_none() {
            window.data_store_identifier = Some(store);
        }
    }
}

fn qualification_store(config: &Config) -> Result<[u8; 16]> {
    let contract = qualification_contract(config)?;
    let store = contract_store(contract)?;
    if config.product_name != contract.product_name {
        return Err("local swap control requires the compiled qualification overlay");
    }
    if config.plugins.0.get("smirkQualification") != contract.plugins.0.get("smirkQualification") {
        return Err("compiled qualification WebKit identity differs from the reviewed overlay");
    }
    if !config
        .app
        .windows
        .iter()
        .any(|window| window.label == "main")
        || config.app.windows.iter().any(|window| {
            window.data_store_identifier != Some(store)
                || window.data_directory.is_some()
                || window.incognito
        })
    {
        return Err("every qualification window must use the explicit isolated WebKit store");
    }
    let updater = config.plugins.0.get("updater");
    if updater.and_then(|value| value.get("active")) != Some(&serde_json::Value::Bool(false))
        || !updater
            .and_then(|value| value.get("endpoints"))
            .and_then(serde_json::Value::as_array)
            .is_some_and(Vec::is_empty)
    {
        return Err("qualification builds must disable the release updater");
    }
    Ok(store)
}

fn macos_version_supported(version: Option<&str>) -> Result<()> {
    let Some(version) = version else {
        return Err("qualification WebKit isolation requires a known macOS version");
    };
    let mut components = version.split('.');
    let Some(major) = components
        .next()
        .filter(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
        .and_then(|part| part.parse::<u32>().ok())
    else {
        return Err("qualification macOS version is invalid");
    };
    if major < 14
        || !components.all(|part| {
            !part.is_empty()
                && part.bytes().all(|byte| byte.is_ascii_digit())
                && part.parse::<u32>().is_ok()
        })
    {
        return Err("qualification WebKit isolation requires macOS 14 or later");
    }
    Ok(())
}

pub(crate) fn require_macos_store() -> std::result::Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let mut bytes = [0u8; 32];
        let mut size = bytes.len();
        // Fixed public OS-version query. No subprocess, environment, home,
        // application data, credential or WebKit initialization is involved.
        let status = unsafe {
            libc::sysctlbyname(
                c"kern.osproductversion".as_ptr(),
                bytes.as_mut_ptr().cast(),
                &mut size,
                std::ptr::null_mut(),
                0,
            )
        };
        if status != 0 {
            return Err(format!(
                "macOS product-version query failed: {}",
                std::io::Error::last_os_error()
            ));
        }
        if size < 2 || size > bytes.len() || bytes[size - 1] != 0 {
            return Err("macOS product-version response framing is invalid".into());
        }
        let version = std::str::from_utf8(&bytes[..size - 1])
            .map_err(|_| "macOS product-version response is not UTF-8")?;
        macos_version_supported(Some(version)).map_err(str::to_owned)
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("local swap qualification is supported only on macOS".into())
    }
}

fn launch_policy(
    config: &Config,
    native_feature: bool,
    check_os: impl FnOnce() -> std::result::Result<(), String>,
) -> std::result::Result<bool, String> {
    if !native_feature
        && !is_qualification(config)
        && !config.plugins.0.contains_key("smirkQualification")
    {
        return Ok(false);
    }
    qualification_store(config)?;
    check_os()?;
    Ok(true)
}

/// Must run before Builder, plugins or windows. The return value also controls
/// whether the release updater plugin is installed. There is no home override.
pub fn before_gui(config: &Config) -> std::result::Result<bool, String> {
    if config.identifier == "cash.smirk.wallet.native-first-leader"
        || config.plugins.0.contains_key("smirkNativeFirstLeader")
    {
        return Err("native first leader requires its separately admitted startup".into());
    }
    launch_policy(
        config,
        cfg!(any(
            feature = "local-swap-engine",
            feature = "local-swap-enrollment"
        )),
        require_macos_store,
    )
}

/// Dynamic browser windows use the same explicit UUID as configured windows.
pub fn dynamic_store(config: &Config) -> std::result::Result<Option<[u8; 16]>, String> {
    before_gui(config)?;
    if is_qualification(config) {
        qualification_store(config).map(Some).map_err(str::to_owned)
    } else {
        Ok(None)
    }
}

/// Native IPC and enrollment refuse a personal or differently compiled context
/// before resolving custody paths or accessing the OS Keychain.
pub(crate) fn native_identity() -> std::result::Result<&'static str, String> {
    let config = compiled_config();
    qualification_store(config)?;
    require_macos_store()?;
    Ok(&config.identifier)
}

pub(crate) fn keychain_service() -> std::result::Result<String, String> {
    Ok(format!("{}.local-swap-engine.v1", native_identity()?))
}

#[cfg(test)]
mod tests {
    #[test]
    fn bundled_document_accepts_framework_root_without_admitting_other_documents() {
        let framework_root = url::Url::parse("tauri://localhost").unwrap();
        assert!(framework_root.path().is_empty());
        assert!(super::is_bundled_main_document(&framework_root));
        for value in [
            "tauri://localhost/",
            "tauri://localhost/index.html",
            "http://tauri.localhost/",
            "https://tauri.localhost/index.html",
        ] {
            assert!(super::is_bundled_main_document(
                &url::Url::parse(value).unwrap()
            ));
        }
        for value in [
            "tauri://other",
            "custom://localhost",
            "tauri://localhost/other",
            "tauri://localhost?x=1",
            "tauri://localhost#x",
            "tauri://user@localhost",
            "tauri://user:synthetic@localhost",
            "tauri://localhost:8080",
            "http://localhost:1420/",
            "https://tauri.localhost/other",
            "https://tauri.localhost/?x=1",
            "https://tauri.localhost/#x",
            "http://tauri.localhost:8080/",
            "https://example.com/",
        ] {
            assert!(!super::is_bundled_main_document(
                &url::Url::parse(value).unwrap()
            ));
        }
    }

    use super::*;

    fn base() -> Config {
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap()
    }

    fn qualified() -> Config {
        let mut config = qualification_contracts()[0].clone();
        configure_windows(&mut config);
        config
    }

    #[test]
    fn personal_release_remains_unchanged_and_native_launch_refuses_it() {
        let config = base();
        assert!(!launch_policy(&config, false, || panic!("normal release queried OS")).unwrap());
        assert!(
            launch_policy(&config, true, || panic!("wrong identity reached OS guard")).is_err()
        );
        assert!(config.identifier != qualification_contracts()[0].identifier);
        assert!(config
            .app
            .windows
            .iter()
            .all(|window| window.data_store_identifier.is_none()));
    }

    #[test]
    fn qualification_requires_every_window_store_and_no_release_updater() {
        for source in qualification_contracts() {
            let mut contract = source.clone();
            configure_windows(&mut contract);
            let store = qualification_store(&contract).unwrap();
            assert!(store != [0; 16]);
            assert!(launch_policy(&contract, true, || Ok(())).unwrap());
            for alter in 0..6 {
                let mut config = contract.clone();
                match alter {
                    0 => config.app.windows[0].data_store_identifier = None,
                    1 => config.app.windows[0].data_store_identifier = Some([0; 16]),
                    2 => config.app.windows.push(Default::default()),
                    3 => config.app.windows[0].incognito = true,
                    4 => config.app.windows[0].data_directory = Some("other".into()),
                    _ => {
                        config.plugins.0.insert(
                        "updater".into(),
                        serde_json::json!({"active":true,"endpoints":["https://example.invalid"]}),
                    );
                    }
                }
                assert!(launch_policy(&config, true, || panic!(
                    "invalid isolation reached OS guard"
                ))
                .is_err());
            }
            assert!(matches!(
                contract.bundle.create_updater_artifacts,
                tauri::utils::config::Updater::Bool(false)
            ));
            assert!(contract.bundle.macos.minimum_system_version.as_deref() == Some("14.0"));
        }
    }

    #[test]
    fn typed_window_projection_requires_the_exact_compiled_marker() {
        let mut config = qualification_contracts()[0].clone();
        config.app.windows.push(tauri::utils::config::WindowConfig {
            label: "secondary".into(),
            ..Default::default()
        });
        configure_windows(&mut config);
        let store = qualification_store(&config).unwrap();
        assert!(config
            .app
            .windows
            .iter()
            .all(|window| window.data_store_identifier == Some(store)));
        for marker in [
            None,
            Some(serde_json::json!({"dataStoreIdentifier":([0u8;16])})),
        ] {
            let mut wrong = qualification_contracts()[0].clone();
            wrong.plugins.0.remove("smirkQualification");
            if let Some(marker) = marker {
                wrong.plugins.0.insert("smirkQualification".into(), marker);
            }
            configure_windows(&mut wrong);
            assert!(wrong
                .app
                .windows
                .iter()
                .all(|window| window.data_store_identifier.is_none()));
            assert!(qualification_store(&wrong).is_err());
        }
        config.app.windows[0].data_store_identifier = Some([3; 16]);
        configure_windows(&mut config);
        assert!(config.app.windows[0].data_store_identifier == Some([3; 16]));
        assert!(qualification_store(&config).is_err());
        let mut personal = base();
        configure_windows(&mut personal);
        assert!(personal
            .app
            .windows
            .iter()
            .all(|window| window.data_store_identifier.is_none()));
    }

    #[test]
    fn fixed_peer_domains_are_disjoint_and_mixed_or_unknown_contexts_refuse() {
        let [primary, peer_b] = qualification_contracts();
        assert_ne!(primary.identifier, peer_b.identifier);
        assert_ne!(primary.product_name, peer_b.product_name);
        assert_ne!(
            contract_store(primary).unwrap(),
            contract_store(peer_b).unwrap()
        );
        for (source, other) in [(primary, peer_b), (peer_b, primary)] {
            let mut valid = source.clone();
            configure_windows(&mut valid);
            assert_eq!(
                qualification_store(&valid).unwrap(),
                contract_store(source).unwrap()
            );
            assert!(launch_policy(&valid, true, || Ok(())).unwrap());
            for alter in 0..5 {
                let mut mixed = valid.clone();
                match alter {
                    0 => mixed.identifier = other.identifier.clone(),
                    1 => mixed.product_name = other.product_name.clone(),
                    2 => {
                        mixed.plugins.0.insert(
                            "smirkQualification".into(),
                            other.plugins.0["smirkQualification"].clone(),
                        );
                    }
                    3 => {
                        mixed.app.windows[0].data_store_identifier =
                            Some(contract_store(other).unwrap())
                    }
                    _ => {
                        mixed.identifier = "cash.smirk.wallet.swap-qualification.unreviewed".into()
                    }
                }
                configure_windows(&mut mixed);
                assert!(
                    launch_policy(&mixed, true, || panic!("mixed identity reached OS guard"))
                        .is_err()
                );
                assert!(launch_policy(&mixed, false, || panic!(
                    "invalid qualification reached OS guard"
                ))
                .is_err());
            }
        }
    }

    #[test]
    fn unsupported_or_unknown_os_refuses_without_a_fallback() {
        for version in [
            None,
            Some(""),
            Some("13.9"),
            Some("14.x"),
            Some("14.0\0"),
            Some("14."),
            Some("+14.0"),
        ] {
            assert!(macos_version_supported(version).is_err());
        }
        for version in ["14", "14.0", "15.3.1", "26.0"] {
            assert!(macos_version_supported(Some(version)).is_ok());
        }
        assert!(
            launch_policy(&qualified(), true, || macos_version_supported(Some("13.0"))
                .map_err(str::to_owned))
            .is_err()
        );
    }

    #[test]
    fn gui_and_enroller_share_the_effective_compiled_context() {
        let gui = context();
        let cli = compiled_config();
        assert!(gui.config().identifier == cli.identifier);
        assert!(gui.config().app.windows == cli.app.windows);
        assert!(gui.config().plugins == cli.plugins);
        if let Some(overlay) = option_env!("TAURI_CONFIG") {
            let overlay: serde_json::Value = serde_json::from_str(overlay).unwrap();
            if let Some(identifier) = overlay.get("identifier") {
                assert!(identifier.as_str() == Some(cli.identifier.as_str()));
            }
        }
        // With TAURI_CONFIG set to the reviewed overlay at compilation, this
        // asserts its actual embedded context rather than the base JSON file.
        if is_qualification(cli) {
            assert!(qualification_store(cli).is_ok());
            assert!(cli.identifier != base().identifier);
            #[cfg(target_os = "macos")]
            assert_eq!(
                keychain_service().unwrap(),
                format!("{}.local-swap-engine.v1", cli.identifier)
            );
        }
    }
}
