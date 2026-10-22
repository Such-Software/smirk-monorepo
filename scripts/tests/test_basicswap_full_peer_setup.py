"""Offline policy tests. No dependency build, wallet, service or network."""
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HELPER = Path(__file__).resolve().parents[1] / 'setup-basicswap-full-peer.py'
SPEC = importlib.util.spec_from_file_location('full_peer_setup', HELPER)
SETUP = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(SETUP)
CANARY = 'PUBLIC_NON_CREDENTIAL_TEST_CANARY'


class FullPeerSetupTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='basicswap-dependency-policy-', dir='/private/tmp' if Path('/private/tmp').exists() else None)
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.target = self.root / 'new-private-environment'
        self.reference = self.root / 'reference'
        self.reference.mkdir()
        self.derived = b'jinja2==3.1.6 \\\n    --hash=sha256:PUBLIC_REQUIREMENT_HASH\n'
        self.requirements = b'# public prefix\n' + SETUP.COINCURVE_BLOCK + self.derived
        (self.reference/'requirements.txt').write_bytes(self.requirements)

    def refusal(self, action, code):
        with self.assertRaises(SETUP.SetupRefusal) as caught:
            action()
        self.assertEqual(caught.exception.code, code)
        self.assertNotIn(CANARY, str(caught.exception))

    def test_environment_drops_auth_python_proxy_and_wallet_selectors(self):
        supplied = {name: CANARY for name in ['HOME','PIP_EXTRA_INDEX_URL','PIP_INDEX_URL','PIP_CONFIG_FILE',
                    'PIP_CERT','SSL_CERT_FILE','REQUESTS_CA_BUNDLE','HTTP_PROXY','ALL_PROXY','NETRC',
                    'PYTHONPATH','PYTHONHOME','COINCURVE_UPSTREAM_REF','CMAKE_ARGS','WALLET_ENCRYPTION_PWD',
                    'WOW_RPC_PASSWORD','GITHUB_TOKEN','SSH_AUTH_SOCK']}
        supplied.update(PATH='/usr/bin:/bin',LANG='C',TMPDIR=str(self.root))
        environment = SETUP.clean_environment(supplied)
        self.assertNotIn(CANARY, json.dumps(environment))
        self.assertNotIn('HOME',environment)
        self.assertEqual(environment['PATH'],supplied['PATH'])
        self.assertEqual(environment['NETRC'],os.devnull)
        self.assertEqual(environment['PIP_CONFIG_FILE'],os.devnull)
        self.assertEqual(environment['PIP_KEYRING_PROVIDER'],'disabled')
        self.assertEqual(environment['PIP_INDEX_URL'],'https://pypi.org/simple')

    def test_derivation_removes_only_the_exact_fork_block(self):
        with patch.object(SETUP,'REQUIREMENTS_SHA256',SETUP.sha(self.requirements)):
            result=SETUP.derive_requirements(self.requirements)
            self.assertEqual(result,b'# public prefix\n'+self.derived)
            self.assertIn(b'--hash=sha256:PUBLIC_REQUIREMENT_HASH',result)
            self.refusal(lambda:SETUP.derive_requirements(self.requirements+b'changed'),'requirements_mismatch')
        for malformed in [self.requirements.replace(SETUP.COINCURVE_BLOCK,b''),
                          self.requirements+SETUP.COINCURVE_BLOCK,
                          self.requirements.replace(b'basicswap_v0.4.zip',b'changed.zip')]:
            with patch.object(SETUP,'REQUIREMENTS_SHA256',SETUP.sha(malformed)):
                self.refusal(lambda:SETUP.derive_requirements(malformed),'requirements_mismatch')

    def path(self,value):
        return SETUP.directory_preflight(str(value),self.reference, self.root/'repository')

    def test_fresh_absolute_path_and_existing_siblings_are_preserved(self):
        sibling=self.root/'sibling';sibling.write_text(CANARY)
        self.assertEqual(self.path(self.target),self.target)
        self.assertFalse(self.target.exists())
        for occupied in [sibling,self.reference]:
            self.refusal(lambda:self.path(occupied),'directory_exists')
        hard=self.root/'hardlink';os.link(sibling,hard)
        self.refusal(lambda:self.path(hard),'directory_exists')
        self.assertEqual(sibling.read_text(),CANARY)
        self.assertEqual(hard.read_text(),CANARY)
        self.refusal(lambda:self.path('relative'),'unsafe_directory')
        self.refusal(lambda:self.path(str(self.root)+'/../elsewhere'),'unsafe_directory')

    def test_symlinks_and_unsafe_parent_permissions_refuse(self):
        linked=self.root/'linked';linked.symlink_to(self.reference,target_is_directory=True)
        self.refusal(lambda:self.path(linked/'child'),'unsafe_directory')
        self.refusal(lambda:self.path(linked),'directory_exists')
        self.reference.chmod(0o777)
        self.refusal(lambda:self.path(self.reference/'child'),'unsafe_directory')
        self.reference.chmod(0o700)
        with patch.object(SETUP.os,'getuid',return_value=os.getuid()+1):
            self.refusal(lambda:self.path(self.target),'unsafe_directory')

    def test_default_check_is_read_only_and_cannot_install(self):
        inputs=(self.target,Path(sys.executable),self.reference,HELPER,self.derived,[3,12,0],{})
        with patch.object(SETUP,'preflight',return_value=inputs),patch.object(SETUP,'run_owned') as run:
            result=SETUP.prepare(self.reference,sys.executable,str(self.target))
        self.assertEqual(result['mode'],'check')
        self.assertEqual(result['service_capability'],'closed')
        run.assert_not_called()
        self.assertFalse(self.target.exists())

    def test_python_and_reference_admission_fail_before_creation(self):
        def probe(output,status=0):return subprocess.CompletedProcess([],status,stdout=output,stderr=b'')
        with patch.object(SETUP,'run_probe',return_value=probe(b'[3,11,0]')):
            self.refusal(lambda:SETUP.preflight(self.reference,sys.executable,str(self.target)),'unsupported_python')
        with patch.object(SETUP,'run_probe',side_effect=[probe(b'[3,12,0]'),probe(b'wrong'),probe(b'')]):
            self.refusal(lambda:SETUP.preflight(self.reference,sys.executable,str(self.target)),'source_not_pinned')
        self.assertFalse(self.target.exists())

    def test_preflight_preserves_venv_invocation_path_and_verifies_lock(self):
        python=self.root/'python-venv';python.symlink_to(sys.executable)
        commands=[]
        def probe(command,env):
            commands.append(command)
            output=b'[3,12,0]' if '-c' in command else SETUP.REFERENCE.encode() if 'rev-parse' in command else b''
            return subprocess.CompletedProcess(command,0,stdout=output,stderr=b'')
        with patch.object(SETUP,'run_probe',side_effect=probe),patch.object(SETUP,'REQUIREMENTS_SHA256',SETUP.sha(self.requirements)):
            result=SETUP.preflight(self.reference,python,str(self.target))
        self.assertEqual(commands[0][0],str(python))
        self.assertEqual(result[1],python)
        self.assertFalse(self.target.exists())

    def test_exclusive_owned_files_refuse_symlink_hardlink_and_overwrite(self):
        sibling=self.root/'sibling';sibling.write_text(CANARY)
        for path in [sibling,self.root/'symlink',self.root/'hardlink']:
            if path.name=='symlink':path.symlink_to(sibling)
            if path.name=='hardlink':os.link(sibling,path)
            with self.assertRaises(OSError):SETUP.write_owned(path,b'replacement')
        self.assertEqual(sibling.read_text(),CANARY)
        fresh=self.root/'fresh';SETUP.write_owned(fresh,b'public')
        self.assertEqual(stat.S_IMODE(fresh.stat().st_mode),0o600)

    def test_child_failure_output_stays_only_in_owned_log(self):
        log=self.root/'failed.log'
        with self.assertRaises(SETUP.SetupRefusal) as caught:
            SETUP.run_owned([sys.executable,'-c',f'print({CANARY!r});raise SystemExit(7)'],SETUP.clean_environment(os.environ),log,'dependencies_failed',2)
        self.assertEqual(caught.exception.code,'dependencies_failed')
        self.assertEqual(caught.exception.status,7)
        self.assertNotIn(CANARY,str(caught.exception))
        self.assertIn(CANARY,log.read_text())

    def test_process_deadline_refuses_without_running_services(self):
        self.refusal(lambda:SETUP.run_owned([sys.executable,'-c','import time;time.sleep(10)'],
                     SETUP.clean_environment(os.environ),self.root/'timeout.log','dependencies_failed',0.05),'setup_deadline')

    def test_prepare_effect_order_binary_hash_policy_and_import_only_check(self):
        inputs=(self.target,Path(sys.executable),self.reference,HELPER,self.derived,[3,12,0],{})
        commands=[]
        def run(command,environment,log,code,timeout):
            commands.append(command)
            content=b'public step receipt\n'
            if code=='crypto_build_failed':
                crypto=self.target/'crypto';crypto.mkdir()
                SETUP.write_owned(crypto/'setup-provenance.json',json.dumps({'fork_archive_sha256':SETUP.FORK_SHA256,'c_archive_sha256':SETUP.C_SHA256,'source_build_cache_verified':True}).encode())
            if code=='imports_failed':
                content=json.dumps({'imports':['BasicSwap','LTCInterface','WOWInterface','prepare'],
                    'versions':{'jinja2':'3.1.6','coincurve':'21.0.4'},'native_artifact_sha256':'ab'*32}).encode()
            SETUP.write_owned(log,content)
        with patch.object(SETUP,'preflight',return_value=inputs),patch.object(SETUP,'run_owned',side_effect=run):
            result=SETUP.prepare(self.reference,sys.executable,str(self.target),enabled=True)
        pip=next(command for command in commands if 'pip' in command)
        for admitted in ['--require-hashes','--only-binary=:all:','--no-cache-dir','--keyring-provider=disabled']:
            self.assertIn(admitted,pip)
        self.assertEqual(pip[pip.index('--index-url')+1],'https://pypi.org/simple')
        self.assertEqual(commands[-1][commands[-1].index('-c')+1],SETUP.IMPORT_CHECK)
        self.assertEqual(result['service_capability'],'closed')
        self.assertEqual(stat.S_IMODE(self.target.stat().st_mode),0o700)
        self.assertTrue((self.target/'dependency-preparation.json').is_file())
        self.assertFalse((self.target/'basicswap.json').exists())
        self.refusal(lambda:SETUP.prepare(self.reference,sys.executable,str(self.target),enabled=True),'directory_exists')

    def test_cli_argument_refusal_does_not_echo_untrusted_values(self):
        result=subprocess.run([sys.executable,'-I','-B',str(HELPER),'--unknown',CANARY],capture_output=True,timeout=3)
        self.assertNotEqual(result.returncode,0)
        self.assertNotIn(CANARY.encode(),result.stdout+result.stderr)
        self.assertEqual(json.loads(result.stdout)['reason'],'invalid_arguments')


if __name__=='__main__':
    unittest.main()
