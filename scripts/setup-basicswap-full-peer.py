#!/usr/bin/env python3
"""Default-closed dependency preparation for pinned stock BasicSwap.

--check (default) performs local preflight without writes or network.
--prepare creates a fresh private venv and dependencies only. It never creates
wallet/config/runtime data or starts a peer, daemon, wallet RPC or service.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys

REFERENCE = '277b46b0278f1cc76199f7e847988647a1b36e38'
REQUIREMENTS_SHA256 = 'b730a46750eb59afd064e38c0732bfad86b6b8e74f363ef68a2f96088e18a78a'
HELPER_SHA256 = '117dcc37875aa11254644f26142fd88c38b6808e2af5c14b9161f55fefa64c60'
FORK_SHA256 = '5a96faeeaf202c69ec8c1807086d5139541048dddf8b7f19a144ea9100a2f0be'
C_SHA256 = 'f4a850fe414f4a1c8f92f44a5c588cb3264b67a68afb1943e9d31d1ebd24d6d3'
COINCURVE_BLOCK = (
    'coincurve @ https://github.com/basicswap/coincurve/archive/refs/tags/basicswap_v0.4.zip \\\n'
    '    --hash=sha256:' + FORK_SHA256 + '\n'
    '    # via -r requirements.in\n'
).encode()
CODES = {'invalid_arguments', 'unsafe_directory', 'directory_exists', 'unsafe_python', 'unsupported_python',
         'source_unavailable', 'source_not_pinned', 'requirements_mismatch', 'crypto_helper_mismatch',
         'directory_changed', 'venv_failed', 'dependencies_failed', 'crypto_build_failed',
         'imports_failed', 'receipt_invalid', 'setup_unavailable', 'setup_deadline'}


class SetupRefusal(Exception):
    def __init__(self, code, status=None):
        self.code = code if code in CODES else 'setup_unavailable'
        self.status = status if type(status) is int else None
        super().__init__(self.code)


def require(condition, code):
    if not condition:
        raise SetupRefusal(code)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def clean_environment(source):
    # Do not repurpose HOME or inherit Python, proxy, index, auth, keychain,
    # certificate override, compiler flag, coin, daemon or wallet selectors.
    kept = {'PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'SDKROOT', 'SYSTEMROOT', 'WINDIR'}
    environment = {key: value for key, value in source.items() if key in kept}
    environment.update(PYTHONDONTWRITEBYTECODE='1', PIP_CONFIG_FILE=os.devnull,
                       PIP_INDEX_URL='https://pypi.org/simple', PIP_DISABLE_PIP_VERSION_CHECK='1',
                       PIP_NO_INPUT='1', PIP_KEYRING_PROVIDER='disabled', NETRC=os.devnull,
                       GIT_OPTIONAL_LOCKS='0')
    return environment


def derive_requirements(data):
    require(sha(data) == REQUIREMENTS_SHA256, 'requirements_mismatch')
    require(data.count(COINCURVE_BLOCK) == 1, 'requirements_mismatch')
    derived = data.replace(COINCURVE_BLOCK, b'', 1)
    require(b'coincurve @' not in derived, 'requirements_mismatch')
    return derived


def expected_versions(data):
    return dict(re.findall(r'^([a-zA-Z0-9_-]+)==([^\s\\]+)', data.decode(), re.M))


def directory_preflight(value, reference, repository):
    require(type(value) is str and len(value) <= 1024 and '\x00' not in value
            and not any(ord(c) < 32 for c in value), 'unsafe_directory')
    require(value.startswith('/') and '..' not in value.split('/'), 'unsafe_directory')
    target = Path(value)
    require(not os.path.lexists(target), 'directory_exists')
    require(target.parent.is_dir(), 'unsafe_directory')
    for parent in target.parents:
        require(not stat.S_ISLNK(parent.lstat().st_mode), 'unsafe_directory')
    info = target.parent.stat()
    require(info.st_uid == os.getuid() or (info.st_uid == 0 and info.st_mode & stat.S_ISVTX), 'unsafe_directory')
    require(not (info.st_mode & 0o022) or bool(info.st_mode & stat.S_ISVTX), 'unsafe_directory')
    require(target != reference and reference not in target.parents
            and target != repository and repository not in target.parents, 'unsafe_directory')
    return target


def run_probe(command, environment):
    try:
        result = subprocess.run(command, env=environment, capture_output=True, timeout=10)
    except subprocess.TimeoutExpired:
        raise SetupRefusal('setup_deadline') from None
    except OSError:
        raise SetupRefusal('setup_unavailable') from None
    return result


def preflight(reference, python, directory):
    environment = clean_environment(os.environ)
    reference = Path(reference).resolve()
    repository = Path(__file__).resolve().parents[1]
    target = directory_preflight(str(directory), reference, repository)
    interpreter = Path(python).absolute()  # Preserve the venv invocation path.
    require(Path(python).is_absolute() and interpreter.is_file() and os.access(interpreter, os.X_OK), 'unsafe_python')
    version = run_probe([str(interpreter), '-I', '-B', '-c', 'import sys,json; print(json.dumps(list(sys.version_info[:3])))'], environment)
    require(version.returncode == 0, 'unsupported_python')
    try:
        version_info = json.loads(version.stdout)
    except (ValueError, UnicodeError):
        raise SetupRefusal('unsupported_python') from None
    require(isinstance(version_info, list) and len(version_info) == 3
            and all(type(v) is int for v in version_info)
            and (3, 12) <= tuple(version_info[:2]) < (3, 14), 'unsupported_python')
    head = run_probe(['git', '-C', str(reference), 'rev-parse', 'HEAD'], environment)
    dirty = run_probe(['git', '-C', str(reference), 'status', '--porcelain'], environment)
    require(head.returncode == 0 and dirty.returncode == 0, 'source_unavailable')
    require(head.stdout.strip() == REFERENCE.encode() and not dirty.stdout, 'source_not_pinned')
    requirements = (reference / 'requirements.txt').read_bytes()
    derived = derive_requirements(requirements)
    helper = repository / 'scripts/setup-basicswap-verification-reference.py'
    require(sha(helper.read_bytes()) == HELPER_SHA256, 'crypto_helper_mismatch')
    return target, interpreter, reference, helper, derived, version_info, environment


def write_owned(path, data):
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, 'wb') as output:
        output.write(data)


def run_owned(command, environment, log, code, timeout):
    descriptor = os.open(log, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(descriptor, 'wb') as output:
            with subprocess.Popen(command, env=environment, stdout=output, stderr=subprocess.STDOUT,
                                  start_new_session=True) as process:
                try:
                    status = process.wait(timeout=timeout)
                except subprocess.TimeoutExpired:
                    # Build tools can have descendants. Bound the owned group,
                    # never search for or signal unrelated interpreter processes.
                    try:
                        os.killpg(process.pid, signal.SIGTERM)
                    except ProcessLookupError:
                        pass
                    try:
                        process.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        pass
                    try:
                        os.killpg(process.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    process.wait(timeout=2)
                    raise SetupRefusal('setup_deadline') from None
    except (OSError, subprocess.SubprocessError):
        raise SetupRefusal(code) from None
    if status:
        raise SetupRefusal(code, status)


IMPORT_CHECK = r'''
import sys,json,os,hashlib,importlib.metadata,sqlite3,ssl,socket,subprocess,ctypes,logging,multiprocessing,platform,functools
# PyCryptodome asks this stdlib property during import. Cache the actual public
# OS probe before forbidding all later dependency subprocess attempts.
platform.architecture = functools.lru_cache(maxsize=4)(platform.architecture)
platform.architecture()
reference, prefix = sys.argv[1:]
if sys.prefix != prefix or sys.prefix == sys.base_prefix:
    raise RuntimeError('venv admission failed')
# Preload stdlib before installing the diagnostic's network/process/write gate.
def audit(event, arguments):
    if event in ('socket.connect','socket.bind','subprocess.Popen','os.system','os.fork','os.posix_spawn'):
        raise RuntimeError('import attempted an external effect')
    if event == 'open':
        mode,flags=arguments[1:3]
        if not isinstance(arguments[0],int) and ((isinstance(mode,str) and any(c in mode for c in 'wax+')) or (isinstance(flags,int) and flags & (os.O_WRONLY|os.O_RDWR|os.O_CREAT))):
            raise RuntimeError('import attempted a filesystem write')
sys.addaudithook(audit)
sys.path.insert(0,reference)
import coincurve
# Context blinding on import is permitted. No private-key object, witness,
# prover, signer, wallet or service constructor is admitted by this diagnostic.
def forbidden(*args,**kwargs):
    raise RuntimeError('secret-side operation forbidden in dependency import check')
coincurve.PrivateKey.__init__=forbidden
import coincurve.dleag,coincurve.ecdsaotves
coincurve.dleag.dleag_prove=forbidden
coincurve.ecdsaotves.ecdsaotves_enc_sign=forbidden
from basicswap.basicswap import BasicSwap
from basicswap.interface.ltc.ltc import LTCInterface
from basicswap.interface.wow.wow import WOWInterface
from basicswap.bin import prepare
assert callable(BasicSwap) and callable(LTCInterface) and callable(WOWInterface) and callable(prepare.main)
from coincurve import _libsecp256k1
native=hashlib.sha256(open(_libsecp256k1.__file__,'rb').read()).hexdigest()
versions={name:importlib.metadata.version(name) for name in ['coincurve','jinja2','markupsafe','pycryptodome','pysocks','python-gnupg','pyzmq','websocket-client']}
print(json.dumps({'imports':['BasicSwap','LTCInterface','WOWInterface','prepare'], 'versions':versions,'native_artifact_sha256':native},sort_keys=True))
'''


def prepare(reference, python, directory, enabled=False):
    target, interpreter, reference, helper, derived, version, environment = preflight(reference, python, directory)
    receipt = {'ok': True, 'mode': 'check', 'reference_commit': REFERENCE,
               'python_version': version, 'upstream_requirements_sha256': REQUIREMENTS_SHA256,
               'derived_requirements_sha256': sha(derived), 'crypto_helper_sha256': HELPER_SHA256,
               'service_capability': 'closed', 'scope': 'Dependencies only; no wallet/config/runtime data or service bootstrap.'}
    if not enabled:
        return receipt
    # mkdir is exclusive. Never reuse or remove an existing target or sibling.
    try:
        target.mkdir(mode=0o700)
    except FileExistsError:
        raise SetupRefusal('directory_exists') from None
    identity = (target.stat().st_dev, target.stat().st_ino)
    def unchanged():
        info = target.lstat()
        require(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode)
                and (info.st_dev, info.st_ino) == identity and info.st_uid == os.getuid()
                and stat.S_IMODE(info.st_mode) == 0o700, 'directory_changed')
    unchanged()
    write_owned(target / 'runtime-requirements.txt', derived)
    venv = target / 'venv'
    run_owned([str(interpreter), '-I', '-B', '-m', 'venv', str(venv)], environment,
              target / 'venv.log', 'venv_failed', 60)
    unchanged()
    installed_python = venv / 'bin/python'
    run_owned([str(installed_python), '-I', '-B', '-m', 'pip', 'install', '--require-hashes',
               '--only-binary=:all:', '--index-url', 'https://pypi.org/simple', '--no-input',
               '--keyring-provider=disabled', '--no-cache-dir', '-r', str(target / 'runtime-requirements.txt')],
              environment, target / 'dependencies.log', 'dependencies_failed', 600)
    unchanged()
    run_owned([str(installed_python), '-I', '-B', str(helper), '--python', str(installed_python),
               '--directory', str(target / 'crypto')], environment, target / 'crypto-build.log', 'crypto_build_failed', 600)
    unchanged()
    run_owned([str(installed_python), '-I', '-B', '-c', IMPORT_CHECK, str(reference), str(venv)], environment,
              target / 'imports.log', 'imports_failed', 30)
    unchanged()
    try:
        imports = json.loads((target / 'imports.log').read_bytes())
        require(imports.get('imports') == ['BasicSwap', 'LTCInterface', 'WOWInterface', 'prepare'], 'receipt_invalid')
        require(imports.get('versions') == {**expected_versions(derived), 'coincurve': '21.0.4'}, 'receipt_invalid')
        require(re.fullmatch('[0-9a-f]{64}', imports.get('native_artifact_sha256', '')) is not None, 'receipt_invalid')
        crypto = json.loads((target / 'crypto/setup-provenance.json').read_bytes())
        require(crypto.get('fork_archive_sha256') == FORK_SHA256 and crypto.get('c_archive_sha256') == C_SHA256
                and crypto.get('source_build_cache_verified') is True, 'receipt_invalid')
    except (ValueError, TypeError, AttributeError):
        raise SetupRefusal('receipt_invalid') from None
    receipt.update(mode='prepare', imports=imports,
                   fork_archive_sha256=FORK_SHA256, c_archive_sha256=C_SHA256,
                   crypto_provenance_sha256=sha((target / 'crypto/setup-provenance.json').read_bytes()),
                   log_sha256={name: sha((target / name).read_bytes()) for name in
                               ['venv.log', 'dependencies.log', 'crypto-build.log', 'imports.log']},
                   limits='PEP517 build dependencies resolve separately. Dependency preparation is not a reproducible artifact build, full-peer startup, custody enrollment, cryptographic audit or swap qualification.')
    write_owned(target / 'dependency-preparation.json', (json.dumps(receipt, indent=2, sort_keys=True) + '\n').encode())
    return receipt


class Parser(argparse.ArgumentParser):
    def error(self, _message):
        raise SetupRefusal('invalid_arguments')


def main():
    parser = Parser(description=__doc__)
    parser.add_argument('--reference', required=True)
    parser.add_argument('--python', required=True)
    parser.add_argument('--directory', required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--prepare', action='store_true')
    try:
        args = parser.parse_args()
        receipt = prepare(args.reference, args.python, args.directory, enabled=args.prepare)
        print(json.dumps(receipt, sort_keys=True))
        return 0
    except SetupRefusal as error:
        receipt = {'ok': False, 'reason': error.code}
        if error.status is not None:
            receipt['status'] = error.status
        print(json.dumps(receipt, sort_keys=True))
        return 1
    except (OSError, ValueError, TypeError):
        print(json.dumps({'ok': False, 'reason': 'setup_unavailable'}))
        return 1


if __name__ == '__main__':
    sys.exit(main())
