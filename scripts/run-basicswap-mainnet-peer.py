#!/usr/bin/env python3
"""Reviewed local stock peer launcher. Default check has no runtime effects.

No funding API. All actual upstream wallet/engine methods remain unchanged.
Private profiles persist after failure; initialization is never automatically replayed.
The source and operator plan hashes bind reviewed bytes; they do not grant funding
authority. Only the macOS runtime is supported. Fundless policy tests are portable.
"""
import argparse
import contextlib
import ctypes
import errno
import getpass
import hashlib
import json
import logging
import os
from pathlib import Path
import pwd
import re
import resource
import secrets
import signal
import socket
import stat
import subprocess
import sys
import time
import warnings
from urllib.parse import urlsplit

PIN = 'd9313b20fc131251b50a4cf1cbcabeefbb006656'
ASSETS = {'particl', 'litecoin', 'wownero'}
class Refusal(Exception): pass

def need(condition, cause):
    if not condition: raise Refusal(cause)
def sha(path):
    with open(path, 'rb') as stream: return hashlib.file_digest(stream, 'sha256').hexdigest()
def node(path, mode, directory=False):
    info = path.lstat()
    need(not stat.S_ISLNK(info.st_mode) and info.st_uid == os.getuid(), 'unsafe_owned_path')
    need(stat.S_IMODE(info.st_mode) == mode, 'unsafe_owned_mode')
    need(stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode) and info.st_nlink == 1, 'unsafe_owned_node')
    return info

def canonical(path):
    need(path.is_absolute() and str(path) == os.path.abspath(path), 'absolute_canonical_path_required')
    for parent in [*reversed(path.parents), path]:
        if not parent.exists() and not parent.is_symlink(): continue
        info = parent.lstat()
        need(not stat.S_ISLNK(info.st_mode), 'symlink_ancestor_refused')
        need(info.st_uid in (0, os.getuid()), 'foreign_path_owner')
        need(not info.st_mode & 0o022 or info.st_uid == 0 and info.st_mode & stat.S_ISVTX, 'writable_path_ancestor')
    return path

def syncdir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try: os.fsync(fd)
    finally: os.close(fd)

def fresh_json(path, value):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as stream:
        json.dump(value, stream, sort_keys=True, indent=2); stream.write('\n'); stream.flush(); os.fsync(stream.fileno())
    syncdir(path.parent)

def read_private(path):
    before = node(path, 0o600)
    need(before.st_size <= 256 * 1024, 'private_file_too_large')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd) as stream:
        after = os.fstat(stream.fileno()); need((before.st_dev, before.st_ino) == (after.st_dev, after.st_ino), 'private_file_changed')
        return json.load(stream)

def clean_env():
    return {key: os.environ[key] for key in ('PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'SDKROOT') if key in os.environ} | {'PYTHONDONTWRITEBYTECODE': '1', 'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_TERMINAL_PROMPT': '0', 'GIT_OPTIONAL_LOCKS': '0'}

def actual_python_image():
    library = ctypes.CDLL('/usr/lib/libproc.dylib')
    library.proc_pidpath.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
    library.proc_pidpath.restype = ctypes.c_int
    buffer = ctypes.create_string_buffer(4096)
    need(library.proc_pidpath(os.getpid(), buffer, len(buffer)) > 0, 'actual_python_image_unavailable')
    return Path(os.fsdecode(buffer.value))

def check_power_tools():
    for tool in ('/usr/bin/caffeinate', '/usr/bin/pmset'):
        info = Path(tool).lstat()
        need(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022, 'trusted_macos_power_tool_required')

def check(plan):
    need(sys.platform == 'darwin', 'macos_operational_helper_only')
    need((3, 12) <= sys.version_info[:2] < (3, 14), 'supported_python_runtime_required')
    check_power_tools()
    need(plan['network'] == 'mainnet', 'mainnet_only')
    need(Path(sys.executable).absolute() == Path(plan['executables']['python']['path']).absolute(), 'reviewed_venv_invocation_required')
    reference = canonical(Path(plan['reference']))
    need(subprocess.check_output(['git', '-C', str(reference), 'rev-parse', 'HEAD'], text=True, env=clean_env(), stderr=subprocess.DEVNULL).strip() == PIN, 'wrong_reference_pin')
    need(not subprocess.check_output(['git', '-C', str(reference), 'status', '--porcelain'], text=True, env=clean_env(), stderr=subprocess.DEVNULL), 'reference_not_clean')
    for name in ('python', 'particld', 'wow_wallet_rpc'):
        entry = plan['executables'][name]; binary = Path(entry['path'])
        need(binary.is_absolute() and binary.is_file(), 'executable_not_regular')
        resolved = binary.resolve(); info = resolved.lstat()
        need(stat.S_ISREG(info.st_mode) and info.st_uid in (0, os.getuid()) and not info.st_mode & 0o022 and info.st_mode & 0o111, 'unsafe_executable_owner_or_mode')
        canonical(resolved)
        need(sha(binary) == entry['sha256'], 'executable_hash_mismatch')
    image = actual_python_image(); info = image.lstat()
    need(stat.S_ISREG(info.st_mode) and info.st_uid in (0, os.getuid()) and not info.st_mode & 0o022, 'unsafe_actual_python_process_image')
    need(sha(image) == plan['python_runtime_image_sha256'], 'actual_python_process_image_hash_mismatch')
    root = canonical(Path(plan['directory']))
    appdata = Path(pwd.getpwuid(os.getuid()).pw_dir) / 'Library' / 'Application Support'
    need(root.parent == appdata and root.name.startswith('Smirk-stock-mainnet-') and len(root.name) <= 96, 'dedicated_private_appdata_required')
    need(isinstance(plan['wow_restore_height'], int) and plan['wow_restore_height'] > 0, 'reviewed_restore_height_required')
    need(len(plan['peers']) == 2 and len(set(plan['peers'])) == 2, 'two_distinct_peers_required')
    for name, offset in plan['peers'].items():
        need(name in ('peer-a', 'peer-b') and type(offset) is int and 1000 <= offset <= 10000, 'invalid_peer_or_offset')
    need(len(set(plan['peers'].values())) == 2, 'distinct_offsets_required')
    need(bool(plan['relays']), 'explicit_reviewed_relays_required')
    for relay in plan['relays']:
        url = urlsplit(relay); need(url.scheme in ('ws', 'wss') and url.hostname in ('127.0.0.1', '::1') and url.port and not url.username and not url.password and not url.query and not url.fragment, 'isolated_loopback_relay_required')
    electrum = plan['electrum']; need(type(electrum['port']) is int and 1 <= electrum['port'] <= 65535, 'invalid_electrum_port')
    need(len(electrum['certificate_sha256']) == 64 and all(c in '0123456789abcdef' for c in electrum['certificate_sha256']), 'reviewed_certificate_pin_required')
    need(':' not in electrum['host'] and '/' not in electrum['host'] and '@' not in electrum['host'], 'invalid_electrum_host')
    need(type(plan['wow_daemon']['port']) is int and 1 <= plan['wow_daemon']['port'] <= 65535, 'invalid_daemon_port')
    need(':' not in plan['wow_daemon']['host'] and '/' not in plan['wow_daemon']['host'] and '@' not in plan['wow_daemon']['host'], 'invalid_daemon_host')
    return root

BOUND_CONFIG_FILES = ('basicswap.json', 'local-controller-auth.json', 'particl/particl.conf', 'wownero/wownero-wallet-rpc.conf', 'electrum_cert_pins.json')
def config_hashes(profile):
    result = {}
    for name in BOUND_CONFIG_FILES:
        file = profile / name; node(file, 0o600)
        need(file.stat().st_size <= 256 * 1024, 'owned_config_too_large')
        result[name] = sha(file)
    return result

def validate_retained_config(profile, digest):
    prepared = read_private(profile / 'configuration-complete.json')
    need(prepared['plan_sha256'] == digest and prepared['source'] == PIN, 'profile_plan_mismatch')
    info = node(profile, 0o700, True)
    need(prepared['profile_node'] == [info.st_dev, info.st_ino], 'retained_profile_identity_changed')
    need(prepared['config_sha256'] == config_hashes(profile), 'retained_generated_configuration_changed')
    return prepared

def sinks(profile, create=False):
    root_stat = node(profile, 0o700, True)
    null = Path('/dev/null').stat(); need(stat.S_ISCHR(null.st_mode) and null.st_uid == 0, 'null_device_not_root_owned_character_device')
    for leaf in [profile / 'basicswap.log', profile / 'particl' / 'core_stdout.log']:
        parent = node(leaf.parent, 0o700, True)
        if not leaf.exists() and not leaf.is_symlink():
            need(create, 'retained_log_sink_missing'); leaf.symlink_to('/dev/null')
        need(leaf.is_symlink() and os.readlink(leaf) == '/dev/null', 'unexpected_log_sink')
        target = leaf.stat(); need((target.st_dev, target.st_ino, target.st_rdev) == (null.st_dev, null.st_ino, null.st_rdev), 'log_sink_device_changed')
        current = node(leaf.parent, 0o700, True); need((current.st_dev, current.st_ino) == (parent.st_dev, parent.st_ino), 'log_parent_changed')
    current = node(profile, 0o700, True); need((current.st_dev, current.st_ino) == (root_stat.st_dev, root_stat.st_ino), 'profile_changed')

@contextlib.contextmanager
def silence():
    # Both direct print/traceback output and configured log handlers are discarded.
    saved = [os.dup(1), os.dup(2)]
    with open(os.devnull, 'w') as stream:
        try:
            sys.stdout.flush(); sys.stderr.flush(); os.dup2(stream.fileno(), 1); os.dup2(stream.fileno(), 2)
            yield
        finally:
            sys.stdout.flush(); sys.stderr.flush()
            for target, fd in zip((1, 2), saved): os.dup2(fd, target); os.close(fd)

def stock_imports(plan):
    sys.path.insert(0, plan['reference'])
    from basicswap.bin import prepare, run
    from basicswap.interface.prepare_util import PrepareContext
    return prepare, run, PrepareContext

def prompt_http_password():
    need(sys.stdin.isatty(), 'hidden_password_requires_interactive_tty')
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', getpass.GetPassWarning)
            password = getpass.getpass('New local UI password: ')
            confirmation = getpass.getpass('Confirm local UI password: ')
    except (getpass.GetPassWarning, EOFError, OSError):
        raise Refusal('hidden_password_input_unavailable') from None
    need(bool(password) and password == confirmation, 'password_empty_or_confirmation_mismatch')
    return password

def prepare_profile(plan, name, digest, http_password=None):
    operator_password = http_password is not None
    root = Path(plan['directory']); node(root, 0o700, True)
    profile = root / name; need(not profile.exists() and not profile.is_symlink(), 'profile_exists_never_reset')
    profile.mkdir(mode=0o700); syncdir(root)
    fresh_json(profile / 'configuration-intent.json', {'plan_sha256': digest, 'source': PIN, 'state': 'configuration_started'})
    os.environ.clear(); os.environ.update(clean_saved | {'NOSTR_RELAYS': ','.join(plan['relays']), 'WOW_RPC_HOST': plan['wow_daemon']['host'], 'WOW_MANAGE_DAEMON': 'false', 'WOW_WALLET_RPC_HOST': '127.0.0.1', 'WOW_WALLET_MANAGE_DAEMON': 'false'})
    with silence():
        prepare, _, _ = stock_imports(plan)
        common = ['--mainnet', f'--datadir={profile}', '--particl_mnemonic=none', '--nocores']
        first = ['--withcoins=litecoin,wownero', '--ltc-mode=electrum', '--ltc-electrum-server={host}:{port}:ssl'.format(**plan['electrum']), '--htmlhost=127.0.0.1', '--wshost=none', f'--portoffset={plan["peers"][name]}', f'--wowrestoreheight={plan["wow_restore_height"]}']
        for phase in [first, ['--addnetwork=nostr'], ['--disablenetwork=smsg']]:
            sys.argv = ['stock-prepare', *common, *phase]; prepare.main()
        config_file = profile / 'basicswap.json'; config = read_private(config_file)
        need(set(config['chainclients']) == ASSETS, 'unexpected_configured_coin')
        config.update(debug=False, debug_ui=False, enabled_log_categories=[], check_updates=False, zmq_queue_enabled=False, poll_smsg=False, rpc_connection_pool={'enabled': True, 'max_connections_per_daemon': 5})
        for network in config['networks']:
            if network['type'] == 'nostr': network.update(relays=list(plan['relays']), enabled=True)
            elif network['type'] == 'smsg': network['enabled'] = False
        part = config['chainclients']['particl']; part['bindir'] = str(Path(plan['executables']['particld']['path']).parent); part['manage_daemon'] = True
        ltc = config['chainclients']['litecoin']; ltc.update(connection_type='electrum', manage_daemon=False, electrum_clearnet_servers=['{host}:{port}:ssl'.format(**plan['electrum'])], electrum_onion_servers=[])
        wow = config['chainclients']['wownero']; wallet_user = 'dedicated-engine'; wallet_password = secrets.token_urlsafe(32)
        if http_password is None: http_password = secrets.token_urlsafe(32)
        wow.update(manage_daemon=False, manage_wallet_daemon=False, rpchost=plan['wow_daemon']['host'], rpcport=plan['wow_daemon']['port'], walletrpchost='127.0.0.1', walletrpcuser=wallet_user, walletrpcpassword=wallet_password, core_version_no='0.11.5.0', trusted_daemon=False)
        from basicswap.util.rfc2440 import rfc2440_hash_password
        config['client_auth_hash'] = rfc2440_hash_password(http_password)
        # Config is still exclusively owned, unstarted and fresh. No existing wallet
        # configuration is ever rewritten by this phase.
        with config_file.open('w') as stream: json.dump(config, stream, indent=2); stream.flush(); os.fsync(stream.fileno())
        fresh_json(profile / 'local-controller-auth.json', {'mode': 'operator-hidden-password'} if operator_password else {'http_password': http_password})
        part_config = Path(part['datadir']) / 'particl.conf'
        remove = ('zmqpubsmsg=', 'zmqpubhashwtx=', 'serverkeyzmq=', 'staking=', 'debug=', 'debuglogfile=', 'printtoconsole=', 'connect=', 'listen=', 'dnsseed=', 'findpeers=', 'maxconnections=')
        lines = [line for line in part_config.read_text().splitlines() if not line.startswith(remove)]
        lines += ['connect=0', 'listen=0', 'dnsseed=0', 'findpeers=0', 'maxconnections=0', 'staking=0', 'debug=0', 'nodebuglogfile=1', 'printtoconsole=0', 'nosettings=1']
        with part_config.open('w') as stream: stream.write('\n'.join(lines) + '\n'); stream.flush(); os.fsync(stream.fileno())
        wallet_dir = Path(wow['datadir']) / 'wallets'; wallet_dir.mkdir(mode=0o700)
        wallet_conf = Path(wow['datadir']) / 'wownero-wallet-rpc.conf'
        lines = ['rpc-bind-ip=127.0.0.1', f'rpc-bind-port={wow["walletrpcport"]}', f'wallet-dir={wallet_dir}', f'daemon-address={wow["rpchost"]}:{wow["rpcport"]}', 'untrusted-daemon=1', f'rpc-login={wallet_user}:{wallet_password}', 'log-file=/dev/null', 'log-level=0', 'no-dns=1', f'wow-shared-ringdb-dir={wallet_dir / "shared-ringdb"}']
        with wallet_conf.open('w') as stream: stream.write('\n'.join(lines) + '\n'); stream.flush(); os.fsync(stream.fileno())
        from basicswap.interface.electrumx import CertPinStore
        CertPinStore(str(profile / 'electrum_cert_pins.json')).set('litecoin', '{host}:{port}'.format(**plan['electrum']), plan['electrum']['certificate_sha256'])
    sinks(profile, create=True); syncdir(profile)
    fresh_json(profile / 'configuration-complete.json', {'plan_sha256': digest, 'source': PIN, 'state': 'prepared_unfunded_only', 'profile_node': [profile.stat().st_dev, profile.stat().st_ino], 'config_sha256': config_hashes(profile)})

def assert_inhibitor(process):
    need(process.poll() is None, 'sleep_inhibitor_exited')
    result = subprocess.run(['/usr/bin/pmset', '-g', 'assertions'], env=clean_saved, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=5)
    need(result.returncode == 0 and len(result.stdout) <= 256 * 1024, 'sleep_assertion_status_unavailable')
    pattern = rb'^\s*pid\s+' + str(process.pid).encode() + rb'\(caffeinate\):.*\bPreventUserIdleSystemSleep\b'
    need(re.search(pattern, result.stdout, re.MULTILINE) is not None, 'owned_idle_sleep_assertion_unconfirmed')
    # No other process names or assertion contents are retained or emitted.

def group_exists(pgid):
    try: os.killpg(pgid, 0); return True
    except ProcessLookupError: return False

def stop(process, grace=120, kill_grace=15):
    # Every caller supplies a group created by this supervisor with
    # start_new_session=True. Group cleanup is independent of leader exit.
    pgid = process.pid
    need(type(pgid) is int and pgid > 1, 'invalid_owned_process_group')
    for sig, timeout in [(signal.SIGINT, grace), (signal.SIGKILL, kill_grace)]:
        try: os.killpg(pgid, sig)
        except ProcessLookupError:
            process.wait(timeout=1); return
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            process.poll()  # Reap the direct child so it cannot keep the group alive.
            if not group_exists(pgid): return
            time.sleep(0.1)
    raise Refusal('owned_process_group_cleanup_unknown')

@contextlib.contextmanager
def lease(profile):
    file = profile / 'supervisor.lease'; fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    initial = os.fstat(fd); os.write(fd, str(os.getpid()).encode()); os.fsync(fd); syncdir(profile)
    clean_exit = False
    try:
        yield
        clean_exit = True
    finally:
        try:
            if clean_exit:
                current = file.lstat()
                need(stat.S_ISREG(current.st_mode) and current.st_nlink == 1 and (current.st_dev, current.st_ino) == (initial.st_dev, initial.st_ino), 'supervisor_lease_changed')
                file.unlink(); syncdir(profile)
            # Unknown or failed effects retain the lease for reviewed recovery.
        finally: os.close(fd)

def child(plan, name, action):
    profile = Path(plan['directory']) / name; sinks(profile)
    validate_retained_config(profile, sha(Path(child_plan_path)))
    lease_path = profile / 'supervisor.lease'; node(lease_path, 0o600)
    need(int(lease_path.read_text()) == os.getppid(), 'child_requires_owned_supervisor')
    config = read_private(profile / 'basicswap.json')
    # No signing interface is replaced: these are the real stock constructors,
    # database, wallet initialization, event loop and coin RPC interfaces.
    prepare, run, PrepareContext = stock_imports(plan)
    if action == 'initialize':
        context = PrepareContext(data_dir=str(profile), bin_dir=str(profile / 'bin'), port_offset=plan['peers'][name], should_manage_daemon=lambda ticker: ticker == 'PART', logger=prepare.logger)
        with silence(): prepare.initialise_wallets(None, set(ASSETS), str(profile), config, 'mainnet', False, extra_opts={'prepare_ctx': context})
        fresh_json(profile / 'wallet-initialization-complete.json', {'state': 'unfunded_initialization_returned', 'source': PIN})
    else:
        with silence(): result = run.runClient(str(profile), 'mainnet', set())
        need(result == 0, 'stock_peer_failed')

def supervise(plan, name, action, digest, args):
    profile = Path(plan['directory']) / name; node(profile, 0o700, True); sinks(profile)
    validate_retained_config(profile, digest)
    with lease(profile):
        if action == 'initialize':
            need(not (profile / 'wallet-initialization-intent.json').exists(), 'initialization_requires_reconciliation_never_replay')
            need(not list((profile / 'particl').rglob('wallet.dat')) and not list((profile / 'wownero' / 'wallets').glob('*.keys')), 'wallet_material_already_present')
            fresh_json(profile / 'wallet-initialization-intent.json', {'state': 'initialization_may_have_started', 'source': PIN, 'plan_sha256': digest})
        else: read_private(profile / 'wallet-initialization-complete.json')
        config = read_private(profile / 'basicswap.json'); wallet = None; engine = None; inhibitor = None
        node(profile / 'wownero' / 'wownero-wallet-rpc.conf', 0o600)
        node(profile / 'particl' / 'particl.conf', 0o600)
        need(all(network.get('relays') == plan['relays'] for network in config['networks'] if network['type'] == 'nostr'), 'relay_scope_mismatch')
        try:
            inhibitor = subprocess.Popen(['/usr/bin/caffeinate', '-i', '-s', '-w', str(os.getpid())], env=clean_saved, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
            for attempt in range(20):
                try: assert_inhibitor(inhibitor); break
                except Refusal:
                    need(inhibitor.poll() is None, 'sleep_inhibitor_exited_before_readiness')
                    if attempt == 19: raise
                    time.sleep(0.1)
            wallet = subprocess.Popen([plan['executables']['wow_wallet_rpc']['path'], '--config-file=' + str(profile / 'wownero' / 'wownero-wallet-rpc.conf')], cwd=profile, env=clean_saved, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
            sys.path.insert(0, plan['reference']); from basicswap.rpc_xmr import make_xmr_rpc_func
            wow = config['chainclients']['wownero']; rpc = make_xmr_rpc_func(wow['walletrpcport'], (wow['walletrpcuser'], wow['walletrpcpassword']), host='127.0.0.1', default_timeout=2)
            ready = False
            for _ in range(40):
                need(inhibitor.poll() is None, 'sleep_inhibitor_exited_after_readiness')
                need(wallet.poll() is None, 'wallet_rpc_exited_before_readiness')
                try: rpc('get_languages'); ready = True; break
                except Exception: time.sleep(0.25)
            need(ready, 'wallet_rpc_readiness_unavailable')
            argv = [plan['executables']['python']['path'], '-I', '-B', str(Path(__file__).absolute()), '--plan', args.plan, '--reviewed-source-sha256', args.reviewed_source_sha256, '--reviewed-plan-sha256', digest, '--peer', name, '--action', action, '--child']
            engine = subprocess.Popen(argv, cwd=profile, env=clean_saved, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
            deadline = time.monotonic() + 600 if action == 'initialize' else None
            interrupted = False
            next_assertion_check = time.monotonic() + 5
            try:
                while engine.poll() is None:
                    need(inhibitor.poll() is None, 'sleep_inhibitor_exited_after_readiness')
                    if time.monotonic() >= next_assertion_check:
                        assert_inhibitor(inhibitor); next_assertion_check = time.monotonic() + 5
                    need(wallet.poll() is None, 'wallet_rpc_exited_after_readiness')
                    need(deadline is None or time.monotonic() < deadline, 'initialization_deadline_state_preserved')
                    time.sleep(0.25)
            except KeyboardInterrupt:
                if action == 'initialize': raise Refusal('initialization_interrupted_requires_reconciliation')
                interrupted = True
            if not interrupted: need(engine.returncode == 0, 'stock_child_failed_state_preserved')
            if action == 'initialize': read_private(profile / 'wallet-initialization-complete.json')
        finally:
            cleanup_failed = False
            for owned in (engine, wallet, inhibitor):
                if owned is not None:
                    try: stop(owned)
                    except BaseException: cleanup_failed = True
            if cleanup_failed: raise Refusal('owned_process_cleanup_unknown_lease_retained')

clean_saved = clean_env()
def main():
    class SafeParser(argparse.ArgumentParser):
        def error(self, message): raise Refusal('invalid_public_arguments')
    parser = SafeParser(description=__doc__)
    parser.add_argument('--plan', required=True); parser.add_argument('--action', choices=['check', 'prepare', 'initialize', 'run'], default='check')
    parser.add_argument('--peer', choices=['peer-a', 'peer-b']); parser.add_argument('--reviewed-source-sha256'); parser.add_argument('--reviewed-plan-sha256'); parser.add_argument('--child', action='store_true', help=argparse.SUPPRESS)
    parser.add_argument('--prompt-ui-password', action='store_true', help='Choose local UI password through hidden TTY input during fresh prepare only')
    args = parser.parse_args()
    need(not args.prompt_ui_password or (args.action == 'prepare' and not args.child), 'password_prompt_requires_fresh_prepare')
    plan_path = canonical(Path(args.plan)); plan = read_private(plan_path); digest = sha(plan_path)
    root = check(plan)
    if args.action == 'check': return {'ok': True, 'scope': 'public_preflight_only', 'network': 'mainnet', 'runtime_started': False, 'wallets_initialized': False}
    need(args.reviewed_source_sha256 == sha(Path(__file__)) and args.reviewed_plan_sha256 == digest, 'reviewed_source_and_plan_hashes_required')
    need(args.peer in plan['peers'], 'explicit_peer_required')
    signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
    os.umask(0o077); resource.setrlimit(resource.RLIMIT_CORE, (0, 0)); logging.disable(logging.CRITICAL)
    os.environ.clear(); os.environ.update(clean_saved)
    if args.child:
        need(args.action in ('initialize', 'run'), 'invalid_child_action')
        global child_plan_path
        child_plan_path = args.plan
        child(plan, args.peer, args.action)
    elif args.action == 'prepare':
        if root.exists(): node(root, 0o700, True)
        profile = root / args.peer
        need(not profile.exists() and not profile.is_symlink(), 'profile_exists_never_reset')
        http_password = prompt_http_password() if args.prompt_ui_password else None
        if not root.exists(): root.mkdir(mode=0o700); syncdir(root.parent)
        node(root, 0o700, True); prepare_profile(plan, args.peer, digest, http_password)
    else: supervise(plan, args.peer, args.action, digest, args)
    return {'ok': True, 'action': args.action, 'peer': args.peer, 'funding_authority': False, 'chain_confirmation': 'unknown'}

if __name__ == '__main__':
    try: result = main()
    except BaseException as error:
        if isinstance(error, SystemExit): raise
        cause = str(error) if isinstance(error, Refusal) else {errno.ENOENT: 'required_path_missing', errno.EEXIST: 'owned_path_exists_reconcile', errno.EACCES: 'owned_path_access_denied', errno.EIO: 'storage_io_error', errno.ENOSPC: 'storage_disk_full', errno.ETIMEDOUT: 'operation_timed_out'}.get(getattr(error, 'errno', None), 'bootstrap_operation_failed_state_preserved')
        print(json.dumps({'ok': False, 'cause': cause})); raise SystemExit(1)
    print(json.dumps(result, sort_keys=True))
