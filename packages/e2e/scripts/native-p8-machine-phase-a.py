"""Verify the Mac-signed source receipt before the named Debian custody check."""
import hashlib
from pathlib import Path
import re
import subprocess
import tempfile
import time

NAMESPACE = 'smirk-p8-deb-source-status-v1'
SIGNER = 'smirk-release-owner'
ALLOWED_SIGNERS = Path('/home/jw/Build/such-fleet/smirk-p8-local-tooling/source-status-readback/allowed-signers')
SIGNERS_SHA256 = 'd0f45780e77acc04be3e71e155745ec12a3514eca5317ea89b7184ffb766ae76'
CUSTODY_PROOF = 'PHASE A REQUIRED CI state=waived reason=campaign_required_status_disabled'
RETAINED_FLEET = '85b1819e7f7dd2f9230fc880347cd67ba1243721'
GREEN_CASE = 'ac2dc5f5a9ce9aac5c3df0d0cca01b3a6c7aa358f8fca132342ab4e7eb8f8a5c'
C8_GREEN_CASE = 'c8cfb9a6d052b69d963627ea1b52ce1f343b5695e932b129500efd83cdffb31b'
A2F6_GREEN_CASE = 'a2f6af9e177824ad7657fe289f73eeb56c9a7a15905e3d2c5cc4eb8ac4a4edaf'
BOB_GREEN_CASE = 'f15b3eead20b621d5a1fbf0a5265fa4911c9b27a3bbda26bdcd76fb35ff01ebe'
BOB_9356_GREEN_CASE = '9356bbb2956ec6903f0cd52866dbe826de0e1d7787a953d5025045b3b2816aa4'
MAX_AGE = 1800


class Refusal(ValueError):
    def __init__(self, cause):
        super().__init__(cause)
        self.cause = cause


def require(condition, cause):
    if not condition:
        raise Refusal(cause)


def custody_status_verified(value, fleet_commit):
    readback = value['fleetReadback']
    if readback == CUSTODY_PROOF:
        return True
    green_cases = (
        ('ltc-wow', GREEN_CASE),
        ('btc-xmr', BOB_GREEN_CASE),
        ('ltc-wow', C8_GREEN_CASE),
        ('ltc-wow', A2F6_GREEN_CASE),
        ('btc-xmr', BOB_9356_GREEN_CASE),
    )
    if (fleet_commit != RETAINED_FLEET
            or (value['pairId'], value['case32']) not in green_cases
            or type(readback) is not dict or set(readback) != {'localGate', 'protectedStatus'}):
        return False
    status = readback['protectedStatus']
    return (readback['localGate'] == 'PHASE A LOCAL GATE lane=covered_by_ci status_id=3'
            and type(status) is dict and type(status.get('schema_version')) is int
            and status.get('protected') is True and status == {
                'schema_version': 1, 'target': 'such-gitea/such-fleet', 'branch': 'master',
                'head': RETAINED_FLEET, 'required_status_context': 'Fleet gates / gates (pull_request)',
                'status': 'success', 'protected': True,
            })


def validate_receipt(reader, raw, record, fleet_commit, now):
    value = reader.decode(raw)
    fields = {'schema', 'kind', 'target', 'appSourceCommit', 'fleetSourceCommit', 'appReadback',
              'fleetReadback', 'observedAt', 'runtimeActivation', 'pairId', 'case32', 'reviewSha256'}
    require(type(value) is dict and set(value) == fields and reader.canonical(value) + b'\n' == raw,
            'p8_machine_phase_a_receipt_shape')
    require(type(value['schema']) is int and value['schema'] == 1
            and value['kind'] == 'smirk-p8-deb-source-status-readback' and value['target'] == 'deb'
            and value['runtimeActivation'] is False, 'p8_machine_phase_a_receipt_kind')
    selected = record['selection']
    app_commit = record['pins']['sourceCommit40']
    require(value['appSourceCommit'] == app_commit and value['fleetSourceCommit'] == fleet_commit
            and value['pairId'] == selected['pairId'] and value['pairId'] in ('ltc-wow','btc-xmr') and value['case32'] == selected['case32']
            and value['reviewSha256'] == record['reviewSha256'], 'p8_machine_phase_a_receipt_binding')
    observed = value['observedAt']
    require(type(observed) is int and 0 <= now - observed <= MAX_AGE, 'p8_machine_phase_a_receipt_expired')
    prefix = (f'WAIVED target=such-gitea/smirk-monorepo branch=main commit={app_commit}'
              ' adapter=smirk_private_p8_qualification reason=campaign_required_status_disabled'
              ' anchored=refs/remotes/such-gitea/main@')
    app_readback = value['appReadback']
    require(type(app_readback) is str and app_readback.startswith(prefix)
            and re.fullmatch('[0-9a-f]{40}', app_readback[len(prefix):])
            and custody_status_verified(value, fleet_commit), 'p8_machine_phase_a_receipt_status')


def verify_receipt(reader, record, fleet_commit, scratch):
    source = Path(record['reviewPath'] + '.source-status.json')
    raw = reader.read_owned(source, 8192, private=True)
    validate_receipt(reader, raw, record, fleet_commit, int(time.time()))
    signers = reader.read_owned(ALLOWED_SIGNERS, 4096, private=True)
    require(hashlib.sha256(signers).hexdigest() == SIGNERS_SHA256, 'p8_machine_phase_a_signer')
    signature = reader.read_owned(Path(str(source) + '.sig'), 4096, private=True)
    # Verify the byte snapshots that passed custody and digest checks.
    with tempfile.TemporaryDirectory(prefix='p8-status-', dir=scratch) as directory:
        allow = Path(directory) / 'signers'
        sig = Path(directory) / 'proof.sig'
        allow.write_bytes(signers)
        sig.write_bytes(signature)
        result = subprocess.run(
            ['/usr/bin/ssh-keygen', '-Y', 'verify', '-f', str(allow), '-s', str(sig),
             '-I', SIGNER, '-n', NAMESPACE],
            input=raw, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}, timeout=10, check=False,
        )
    require(result.returncode == 0, 'p8_machine_phase_a_signature')
