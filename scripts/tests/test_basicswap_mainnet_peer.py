"""Fundless portable policy tests. No stock wallets, processes or network run."""
import copy
import contextlib
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import signal
import tempfile
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / 'run-basicswap-mainnet-peer.py'
spec = importlib.util.spec_from_file_location('mainnet_peer', SOURCE)
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


class PeerPolicy(unittest.TestCase):
    def test_prepare_password_modes_hash_before_private_persistence(self):
        marker = 'PUBLIC_TEST_INPUT_NOT_A_CREDENTIAL'
        generated = 'PUBLIC_GENERATED_INPUT_NOT_A_CREDENTIAL'
        hashes = []
        auth = ModuleType('basicswap.util.rfc2440')
        def hash_password(value):
            hashes.append(value)
            return hashlib.sha256(value.encode()).hexdigest()
        auth.rfc2440_hash_password = hash_password
        electrum = ModuleType('basicswap.interface.electrumx')
        class Pins:
            def __init__(self, path): self.path = Path(path)
            def set(self, *args): helper.fresh_json(self.path, {})
        electrum.CertPinStore = Pins
        for chosen in (None, marker):
            name = 'generated' if chosen is None else 'operator'
            profile = self.root / name
            def stock_prepare():
                if (profile / 'basicswap.json').exists(): return
                for coin in ('particl', 'wownero'): (profile / coin).mkdir(mode=0o700)
                helper.fresh_json(profile / 'basicswap.json', {'networks': [], 'chainclients': {'particl': {'datadir': str(profile / 'particl')}, 'litecoin': {}, 'wownero': {'datadir': str(profile / 'wownero'), 'walletrpcport': 42000}}})
                (profile / 'particl' / 'particl.conf').touch(mode=0o600)
            with patch.dict('sys.modules', {'basicswap.util.rfc2440': auth, 'basicswap.interface.electrumx': electrum}), patch.dict(os.environ), patch.object(helper.sys, 'argv', []), patch.object(helper, 'silence', contextlib.nullcontext), patch.object(helper, 'stock_imports', return_value=(SimpleNamespace(main=stock_prepare), None, None)), patch.object(helper.secrets, 'token_urlsafe', return_value=generated):
                old = os.umask(0o077)
                try: helper.prepare_profile(self.plan | {'directory': str(self.root), 'peers': {name: 3000}}, name, 'a' * 64, chosen)
                finally: os.umask(old)
            expected = generated if chosen is None else marker
            self.assertEqual(hashes[-1], expected)
            self.assertEqual(helper.read_private(profile / 'basicswap.json')['client_auth_hash'], hash_password(expected))
            record = helper.read_private(profile / 'local-controller-auth.json')
            self.assertEqual(record, {'http_password': generated} if chosen is None else {'mode': 'operator-hidden-password'})
            helper.validate_retained_config(profile, 'a' * 64)
            if chosen is not None:
                for path in profile.rglob('*'):
                    if path.is_file() and not path.is_symlink(): self.assertNotIn(marker.encode(), path.read_bytes())

    def test_hidden_password_confirmation_and_no_echo_fallback(self):
        marker = 'PUBLIC_TEST_INPUT_NOT_A_CREDENTIAL'
        with patch.object(helper.sys.stdin, 'isatty', return_value=True):
            with patch.object(helper.getpass, 'getpass', side_effect=[marker, marker]):
                self.assertEqual(helper.prompt_http_password(), marker)
            for values in (['', ''], [marker, 'PUBLIC_MISMATCH']):
                with patch.object(helper.getpass, 'getpass', side_effect=values), self.assertRaises(helper.Refusal):
                    helper.prompt_http_password()
            def fallback(*args):
                helper.warnings.warn('PUBLIC_FALLBACK_WARNING', helper.getpass.GetPassWarning)
                self.fail('Echo fallback must not proceed')
            with patch.object(helper.getpass, 'getpass', side_effect=fallback), self.assertRaises(helper.Refusal):
                helper.prompt_http_password()
        with patch.object(helper.sys.stdin, 'isatty', return_value=False), patch.object(helper.getpass, 'getpass') as prompt:
            with self.assertRaises(helper.Refusal): helper.prompt_http_password()
            prompt.assert_not_called()

    def test_password_prompt_only_prepares_fresh_profiles_before_writes(self):
        root = Path(self.plan['directory'])
        arguments = ['launcher', '--plan', str(self.root / 'plan.json'), '--peer', 'peer-a', '--action', 'prepare', '--reviewed-source-sha256', 'a' * 64, '--reviewed-plan-sha256', 'a' * 64]
        with patch.object(helper, 'check', return_value=root), patch.object(helper, 'read_private', return_value=self.plan), patch.object(helper, 'sha', return_value='a' * 64), patch.object(helper.signal, 'signal'), patch.object(helper.os, 'umask'), patch.object(helper.resource, 'setrlimit'), patch.object(helper.logging, 'disable'), patch.dict(os.environ):
            with patch.object(helper.sys, 'argv', arguments + ['--prompt-ui-password']), patch.object(helper, 'prompt_http_password', side_effect=helper.Refusal('test_input_refused')), patch.object(helper, 'prepare_profile') as prepare:
                with self.assertRaises(helper.Refusal): helper.main()
                prepare.assert_not_called()
                self.assertFalse(root.exists())
            root.mkdir(mode=0o700)
            root.chmod(0o755)
            with patch.object(helper.sys, 'argv', arguments + ['--prompt-ui-password']), patch.object(helper, 'prompt_http_password') as prompt:
                with self.assertRaises(helper.Refusal): helper.main()
                prompt.assert_not_called()
            root.chmod(0o700)
            (root / 'peer-a').mkdir(mode=0o700)
            with patch.object(helper.sys, 'argv', arguments + ['--prompt-ui-password']), patch.object(helper, 'prompt_http_password') as prompt:
                with self.assertRaises(helper.Refusal): helper.main()
                prompt.assert_not_called()
            (root / 'peer-a').rmdir()
            with patch.object(helper.sys, 'argv', arguments), patch.object(helper, 'prompt_http_password') as prompt, patch.object(helper, 'prepare_profile') as prepare:
                helper.main()
                prompt.assert_not_called()
                self.assertIsNone(prepare.call_args.args[3])
            marker = 'PUBLIC_TEST_INPUT_NOT_A_CREDENTIAL'
            with patch.object(helper.sys, 'argv', arguments + ['--prompt-ui-password']), patch.object(helper, 'prompt_http_password', return_value=marker), patch.object(helper, 'prepare_profile') as prepare:
                helper.main()
                self.assertEqual(prepare.call_args.args[3], marker)
        for action in ('check', 'initialize', 'run'):
            with patch.object(helper.sys, 'argv', ['launcher', '--plan', 'unused', '--action', action, '--prompt-ui-password']), patch.object(helper, 'read_private') as read:
                with self.assertRaises(helper.Refusal): helper.main()
                read.assert_not_called()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=Path(tempfile.gettempdir()).resolve(), prefix='stock-peer-policy-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.root.chmod(0o700)
        self.home = self.root / 'home'
        (self.home / 'Library' / 'Application Support').mkdir(parents=True)
        for item in self.home.rglob('*'):
            if item.is_dir(): item.chmod(0o700)
        self.home.chmod(0o700)
        executable = self.root / 'public-executable-marker'
        executable.write_bytes(b'public non-executable fixture, never invoked')
        executable.chmod(0o700)
        self.binary = executable
        self.plan = {'network': 'mainnet', 'reference': str(self.root),
                     'directory': str(self.home / 'Library' / 'Application Support' / 'Smirk-stock-mainnet-policy'),
                     'executables': {name: {'path': str(executable), 'sha256': helper.sha(executable)} for name in ('python', 'particld', 'wow_wallet_rpc')},
                     'python_runtime_image_sha256': helper.sha(executable),
                     'peers': {'peer-a': 3000, 'peer-b': 4000}, 'relays': ['ws://127.0.0.1:48000'],
                     'electrum': {'host': 'reviewed-electrum.invalid', 'port': 50002, 'certificate_sha256': 'a' * 64},
                     'wow_daemon': {'host': 'reviewed-daemon.invalid', 'port': 34568}, 'wow_restore_height': 1}

    def checked(self, plan=None):
        def git(argv, **kwargs): return helper.PIN + '\n' if 'rev-parse' in argv else ''
        with patch.object(helper.sys, 'platform', 'darwin'), patch.object(helper.sys, 'version_info', (3, 12, 15)), patch.object(helper.sys, 'executable', str(self.binary)), patch.object(helper, 'check_power_tools'), patch.object(helper, 'actual_python_image', lambda: self.binary), patch.object(helper.pwd, 'getpwuid', lambda uid: SimpleNamespace(pw_dir=str(self.home))), patch.object(helper.subprocess, 'check_output', git):
            return helper.check(plan or self.plan)

    def profile(self, name='profile'):
        p = self.root / name
        p.mkdir(mode=0o700)
        for sub in ('particl', 'wownero'): (p / sub).mkdir(mode=0o700)
        helper.fresh_json(p / 'basicswap.json', {'networks': [{'type': 'nostr', 'relays': self.plan['relays']}], 'chainclients': {'wownero': {'walletrpcport': 42000, 'walletrpcuser': 'PUBLIC_MARKER', 'walletrpcpassword': 'PUBLIC_NOT_A_CREDENTIAL'}}})
        for name in helper.BOUND_CONFIG_FILES:
            if name == 'basicswap.json': continue
            fd = os.open(p / name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            os.close(fd)
        helper.sinks(p, create=True)
        helper.fresh_json(p / 'configuration-complete.json', {'plan_sha256': 'a' * 64, 'source': helper.PIN, 'profile_node': [p.stat().st_dev, p.stat().st_ino], 'config_sha256': helper.config_hashes(p)})
        return p

    def test_scope_and_executable_admission(self):
        self.assertEqual(self.checked(), Path(self.plan['directory']))
        for change in ({'network': 'testnet'}, {'relays': []}, {'relays': ['wss://public.invalid']}, {'directory': str(self.root / 'foreign')}, {'peers': {'peer-a': 3000, 'peer-b': 3000}}):
            with self.subTest(change=change), self.assertRaises(helper.Refusal): self.checked(self.plan | change)
        bad = copy.deepcopy(self.plan)
        bad['electrum']['certificate_sha256'] = 'not-a-pin'
        with self.assertRaises(helper.Refusal): self.checked(bad)
        self.binary.chmod(0o720)
        with self.assertRaises(helper.Refusal): self.checked()

    def test_old_reference_refuses_before_runtime_or_profile_effects(self):
        old_source = '277b46b0278f1cc76199f7e847988647a1b36e38'
        self.assertNotEqual(old_source, helper.PIN)
        with patch.object(helper.sys, 'platform', 'darwin'), patch.object(helper.sys, 'version_info', (3, 12, 15)), patch.object(helper.sys, 'executable', str(self.binary)), patch.object(helper, 'check_power_tools'), patch.object(helper.subprocess, 'check_output', return_value=old_source + '\n'), patch.object(helper, 'actual_python_image') as image, patch.object(helper, 'stock_imports') as imports, patch.object(helper.subprocess, 'Popen') as child, patch.object(helper, 'fresh_json') as write:
            with self.assertRaises(helper.Refusal): helper.check(self.plan)
        image.assert_not_called()
        imports.assert_not_called()
        child.assert_not_called()
        write.assert_not_called()
        self.assertFalse(Path(self.plan['directory']).exists())

    def test_actual_image_hash_is_independent_of_invocation(self):
        bad = self.plan | {'python_runtime_image_sha256': '0' * 64}
        with self.assertRaises(helper.Refusal): self.checked(bad)
        with patch.object(helper.sys, 'platform', 'linux'), self.assertRaises(helper.Refusal): helper.check(self.plan)

    def test_every_retained_configuration_file_is_bound(self):
        p = self.profile()
        helper.validate_retained_config(p, 'a' * 64)
        for name in helper.BOUND_CONFIG_FILES:
            target = p / name
            original = target.read_bytes()
            target.write_bytes(original + b' ')
            with self.subTest(file=name), self.assertRaises(helper.Refusal): helper.validate_retained_config(p, 'a' * 64)
            target.write_bytes(original)
        with self.assertRaises(helper.Refusal): helper.validate_retained_config(p, 'b' * 64)

    def test_private_files_refuse_hardlinks_symlinks_and_modes(self):
        f = self.root / 'public.json'
        helper.fresh_json(f, {})
        link = self.root / 'link'
        os.link(f, link)
        with self.assertRaises(helper.Refusal): helper.read_private(f)
        link.unlink()
        link.symlink_to(f)
        with self.assertRaises(helper.Refusal): helper.read_private(link)
        f.chmod(0o644)
        with self.assertRaises(helper.Refusal): helper.read_private(f)

    def test_retained_sinks_are_never_recreated_or_retargeted(self):
        p = self.profile()
        leaf = p / 'basicswap.log'
        leaf.unlink()
        with self.assertRaises(helper.Refusal): helper.sinks(p)
        self.assertFalse(leaf.exists())
        leaf.write_text('public marker')
        with self.assertRaises(helper.Refusal): helper.sinks(p)

    def test_unknown_effect_retains_exclusive_lease(self):
        p = self.root / 'lease'; p.mkdir(mode=0o700)
        with self.assertRaises(helper.Refusal):
            with helper.lease(p): raise helper.Refusal('injected_unknown_effect')
        self.assertTrue((p / 'supervisor.lease').exists())
        with self.assertRaises(FileExistsError):
            with helper.lease(p): pass

    def test_clean_lease_releases_only_original_node(self):
        p = self.root / 'lease'; p.mkdir(mode=0o700)
        with helper.lease(p): self.assertTrue((p / 'supervisor.lease').exists())
        self.assertFalse((p / 'supervisor.lease').exists())
        with self.assertRaises(helper.Refusal):
            with helper.lease(p):
                (p / 'supervisor.lease').rename(p / 'retained-original')
                helper.fresh_json(p / 'supervisor.lease', {})
        self.assertTrue((p / 'supervisor.lease').exists())

    def test_dead_leader_still_cleans_owned_group(self):
        events = []
        def killpg(pid, sig):
            events.append((pid, sig))
            if sig == 0: raise ProcessLookupError()
        process = SimpleNamespace(pid=424242, poll=lambda: 0, wait=lambda timeout: 0)
        with patch.object(helper.os, 'killpg', killpg): helper.stop(process, grace=.1, kill_grace=.1)
        self.assertIn((process.pid, signal.SIGINT), events)

    def test_sleep_assertion_requires_exact_owned_process(self):
        process = SimpleNamespace(pid=424242, poll=lambda: None)
        for body, accepted in [(b'pid 424242(caffeinate): [public] PreventUserIdleSystemSleep named: public', True), (b'pid 424243(caffeinate): [public] PreventUserIdleSystemSleep named: public', False), (b'PreventUserIdleSystemSleep 1', False)]:
            with patch.object(helper.subprocess, 'run', lambda *a, **k: SimpleNamespace(returncode=0, stdout=body)):
                if accepted: helper.assert_inhibitor(process)
                else:
                    with self.assertRaises(helper.Refusal): helper.assert_inhibitor(process)

    def test_coupled_failure_attempts_all_groups_and_retains_uncertainty(self):
        rpc = ModuleType('basicswap.rpc_xmr')
        rpc.make_xmr_rpc_func = lambda *a, **k: lambda *a, **k: []
        for scenario in ('cleanup_failure', 'wallet_loss', 'inhibitor_loss'):
            with self.subTest(scenario=scenario):
                p = self.profile(scenario); stopped = []; argv_seen = []
                class Process:
                    def __init__(self, pid): self.pid = pid; self.calls = 0; self.returncode = 1 if pid == 200 and scenario == 'cleanup_failure' else None
                    def poll(self):
                        self.calls += 1
                        if (self.pid == 100 and scenario == 'wallet_loss' or self.pid == 300 and scenario == 'inhibitor_loss') and self.calls > 1: return 1
                        return self.returncode
                queue = [Process(300), Process(100), Process(200)]
                def popen(argv, **kwargs): argv_seen.append(argv); return queue.pop(0)
                def stop(process):
                    stopped.append(process.pid)
                    if scenario == 'cleanup_failure' and process.pid == 200: raise helper.Refusal('injected_cleanup_failure')
                args = SimpleNamespace(plan=str(self.root / 'public-plan.json'), reviewed_source_sha256='a' * 64)
                with patch.dict('sys.modules', {'basicswap.rpc_xmr': rpc}), patch.object(helper.subprocess, 'Popen', popen), patch.object(helper, 'stop', stop), patch.object(helper, 'assert_inhibitor'), self.assertRaises(helper.Refusal):
                    helper.supervise(self.plan | {'directory': str(self.root)}, scenario, 'initialize', 'a' * 64, args)
                self.assertTrue({100, 200, 300}.issubset(stopped))
                self.assertTrue((p / 'supervisor.lease').exists())
                self.assertTrue((p / 'wallet-initialization-intent.json').exists())
                self.assertNotIn('PUBLIC_NOT_A_CREDENTIAL', json.dumps(argv_seen))

    def test_clean_environment_drops_authority_selectors(self):
        with patch.dict(os.environ, {'HOME': 'public-marker', 'WOW_RPC_PASSWORD': 'public-marker', 'PYTHONPATH': 'public-marker'}, clear=True):
            environment = helper.clean_env()
        self.assertNotIn('HOME', environment)
        self.assertNotIn('WOW_RPC_PASSWORD', environment)
        self.assertNotIn('PYTHONPATH', environment)


if __name__ == '__main__': unittest.main()
