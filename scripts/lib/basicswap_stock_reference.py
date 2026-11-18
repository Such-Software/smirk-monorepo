"""Finite modern stock reference and public runtime evidence, no action authority.

Legacy readers do not import this owner. Modern callers retain their original
source, process, one-shot intent, budget and accepted-socket checks.
"""
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import stat
import time

CONTRACT_SHA256 = 'ab748940af948d4e847240120b141ecca34585624b9ae66b5d77d5fe80854359'
CONTRACT_PATH = Path(__file__).resolve().parents[1] / 'basicswap-stock-reference.json'
REFERENCE_ID = 'modern-0192'
HEX = re.compile('[0-9a-f]{64}')
PROCESS_FIELDS = {'pid', 'uid', 'ruid', 'ppid', 'started_seconds', 'started_micros', 'executable', 'executable_sha256'}
EVIDENCE_FIELDS = {'schema', 'kind', 'case32', 'referenceId', 'contractSha256', 'stockPlanSha256', 'helperSha256',
                   'observerSha256', 'sourceCommit', 'version', 'protocol', 'peer', 'profileNode',
                   'configurationReceiptSha256', 'configurationState', 'configHashes', 'database',
                   'engine', 'supervisor', 'observedAt', 'validUntil', 'financialAuthority'}


class Refusal(Exception):
    pass


def need(value, cause):
    if not value:
        raise Refusal(cause)


def exact(value, fields):
    need(type(value) is dict and set(value) == set(fields), 'stock_reference_fields')


def digest(value):
    need(type(value) is str and HEX.fullmatch(value) and value != '0' * 64, 'stock_reference_digest')
    return value


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()


def checked_bytes(path, expected=None, *, private=False, maximum=65536):
    path = Path(path)
    need(path.is_absolute() and path.resolve() == path, 'stock_reference_path')
    before = path.lstat()
    need(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_uid == os.getuid()
         and not before.st_mode & 0o022 and before.st_size <= maximum
         and (not private or stat.S_IMODE(before.st_mode) == 0o600), 'stock_reference_file_custody')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        opened = os.fstat(fd)
        need((opened.st_dev, opened.st_ino) == (before.st_dev, before.st_ino), 'stock_reference_file_changed')
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            raw = stream.read(maximum + 1)
        after, final = os.fstat(fd), path.lstat()
        fields = ('st_dev', 'st_ino', 'st_size', 'st_mtime_ns', 'st_ctime_ns', 'st_uid', 'st_mode', 'st_nlink')
        need(len(raw) <= maximum and all(getattr(before, k) == getattr(after, k) == getattr(final, k) for k in fields),
             'stock_reference_file_changed')
    finally:
        os.close(fd)
    if expected is not None:
        need(hashlib.sha256(raw).hexdigest() == digest(expected), 'stock_reference_file_digest')
    return raw


def reference():
    value = json.loads(checked_bytes(CONTRACT_PATH, CONTRACT_SHA256, maximum=8192))
    exact(value, {'schema', 'references'})
    need(type(value['schema']) is int and value['schema'] == 1, 'stock_reference_contract_schema')
    return value['references'][REFERENCE_ID]


def process(value):
    exact(value, PROCESS_FIELDS)
    need(type(value['pid']) is int and 1 < value['pid'] < 2**31, 'stock_reference_process_identity')
    need(type(value['ppid']) is int and 1 <= value['ppid'] < 2**31, 'stock_reference_process_identity')
    for field in ('uid', 'ruid'):
        need(type(value[field]) is int and 0 <= value[field] < 2**32, 'stock_reference_process_identity')
    need(value['uid'] == value['ruid'], 'stock_reference_process_owner')
    need(type(value['started_seconds']) is int and 0 < value['started_seconds'] < 2**53
         and type(value['started_micros']) is int and 0 <= value['started_micros'] < 1000000,
         'stock_reference_process_start')
    need(type(value['executable']) is str and len(value['executable']) <= 2048 and Path(value['executable']).is_absolute()
         and str(Path(value['executable'])) == value['executable'], 'stock_reference_process_image')
    digest(value['executable_sha256'])


def profile_node(info):
    return {'device': str(info.st_dev), 'inode': str(info.st_ino)}


def evidence_path(case_id, home=None):
    digest(case_id)
    home = Path(pwd.getpwuid(os.getuid()).pw_dir) if home is None else Path(home)
    return home / 'Build' / 'smirk-stock-reference-evidence' / (case_id + '.json')


def validate_projection(value, review, *, now=None, home=None, retained=False):
    row = reference()
    exact(value, EVIDENCE_FIELDS)
    case, sources = review['case'], review['sources']
    need(type(review['schema']) is int and review['schema'] == 5, 'stock_reference_modern_controller')
    need(digest(value['case32']) == case['case_id'], 'stock_reference_case_identity')
    need(type(value['schema']) is int and value['schema'] == 1
         and value['kind'] == 'stock-reference-observation' and value['referenceId'] == REFERENCE_ID
         and value['contractSha256'] == CONTRACT_SHA256 and value['financialAuthority'] is False,
         'stock_reference_observation_scope')
    for field, key in (('sourceCommit', 'source_commit'), ('protocol', 'protocol'), ('peer', 'peer')):
        need(value[field] == row[field] == case[key], 'stock_reference_case_tuple')
    need(type(value['protocol']) is int and value['version'] == row['version'], 'stock_reference_runtime_version')
    for field, key in (('stockPlanSha256', 'stock_plan_sha256'), ('helperSha256', 'helper_sha256'), ('observerSha256', 'observer_sha256')):
        need(digest(value[field]) == sources[key], 'stock_reference_source_binding')
    need(value['helperSha256'] == row['configuration']['helperSha256'], 'stock_reference_helper_binding')
    exact(value['profileNode'], {'device', 'inode'})
    for item in value['profileNode'].values():
        need(type(item) is str and re.fullmatch('0|[1-9][0-9]{0,19}', item) and int(item) < 2**64,
             'stock_reference_profile_identity')
    digest(value['configurationReceiptSha256'])
    need(value['configurationState'] == row['configuration']['state'], 'stock_reference_configuration_state')
    exact(value['configHashes'], row['configuration']['boundFiles'])
    for item in value['configHashes'].values():
        digest(item)
    exact(value['database'], {'version', 'dataVersion'})
    need(all(type(value['database'][key]) is int and value['database'][key] == row['dbSchema'][key]
             for key in ('version', 'dataVersion')), 'stock_reference_database_schema')
    process(value['engine']); process(value['supervisor'])
    need(value['engine']['pid'] == case['engine_pid'] and value['engine']['ppid'] == value['supervisor']['pid'],
         'stock_reference_process_lineage')
    now = int(time.time()) if now is None else now
    need(type(value['observedAt']) is int and type(value['validUntil']) is int
         and 0 < value['observedAt'] < value['validUntil']
         and 0 < value['validUntil'] - value['observedAt'] <= 86400
         and case['valid_until'] <= value['validUntil'], 'stock_reference_observation_freshness')
    need(retained or value['observedAt'] <= now < value['validUntil'], 'stock_reference_observation_expired')
    ref = review['referenceEvidence']; exact(ref, {'path', 'sha256'}); digest(ref['sha256'])
    need(ref['path'] == str(evidence_path(case['case_id'], home)), 'stock_reference_evidence_path')
    return value


def read_evidence(review, *, now=None, home=None, retained=False):
    ref = review['referenceEvidence']
    exact(ref, {'path', 'sha256'})
    need(ref['path'] == str(evidence_path(review['case']['case_id'], home)), 'stock_reference_evidence_path')
    raw = checked_bytes(ref['path'], ref['sha256'], private=True)
    value = json.loads(raw)
    need(raw == canonical(value), 'stock_reference_canonical_evidence')
    return validate_projection(value, review, now=now, home=home, retained=retained)


def _descriptors():
    """Same bounded fd-identity method as the existing owned credit reader."""
    names = os.listdir('/dev/fd')
    need(len(names) <= 4096, 'stock_reference_descriptor_bound')
    result = {}
    for name in names:
        if name.isdecimal():
            try:
                info = os.fstat(int(name))
            except OSError:
                continue
            result[int(name)] = (info.st_dev, info.st_ino)
    return result


def database_versions(profile, guard):
    """Query only the two public schema values, with actual SQLite fd binding.

    Like the existing credit owner, this requires a single-threaded process.
    SQLite may perform WAL/SHM lock bookkeeping; no zero-write claim is made.
    """
    import fcntl
    import sqlite3
    import threading
    from urllib.parse import quote
    need(threading.active_count() == 1, 'stock_reference_isolated_reader')
    guard()
    path = Path(profile) / 'db.sqlite'
    wal, shm, journal = (Path(str(path) + suffix) for suffix in ('-wal', '-shm', '-journal'))
    need(not os.path.lexists(journal) and os.path.lexists(wal) == os.path.lexists(shm), 'stock_reference_database_sidecars')
    paths = [path] + ([wal, shm] if os.path.lexists(wal) else [])
    anchors, opened_fds, connection = {}, {}, None
    try:
        for item in paths:
            before = item.lstat()
            need(item.resolve() == item and stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid()
                 and stat.S_IMODE(before.st_mode) == 0o600 and before.st_nlink == 1
                 and before.st_size <= 512 * 1024 * 1024, 'stock_reference_database_custody')
            fd = os.open(item, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            anchors[item] = (fd, (before.st_dev, before.st_ino))
            info = os.fstat(fd)
            need((info.st_dev, info.st_ino) == anchors[item][1], 'stock_reference_database_changed')
        before_fds = _descriptors()
        for fd, identity in anchors.values():
            need(before_fds.get(fd) == identity and sum(v == identity for v in before_fds.values()) == 1,
                 'stock_reference_database_descriptor_ambiguous')
        connection = sqlite3.connect('file:' + quote(str(path), safe='/') + '?mode=ro', uri=True, timeout=2, isolation_level=None)
        def bind(item):
            found = [fd for fd, identity in _descriptors().items() if fd not in before_fds and identity == anchors[item][1]]
            need(len(found) == 1, 'stock_reference_database_opened_object')
            opened_fds[item] = found[0]
        bind(path)
        connection.execute('PRAGMA query_only=ON')
        until = time.monotonic() + 2
        connection.set_progress_handler(lambda: int(time.monotonic() >= until), 1000)
        def authorize(action, table, column, database, source):
            if action == sqlite3.SQLITE_READ:
                return sqlite3.SQLITE_OK if table == 'kv_int' and column in ('key', 'value', '') else sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK if action in (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_TRANSACTION) else sqlite3.SQLITE_DENY
        connection.set_authorizer(authorize)
        connection.execute('BEGIN')
        rows = connection.execute("SELECT key,value FROM kv_int WHERE key IN ('db_version','db_data_version') LIMIT 3").fetchall()
        for item in paths[1:]:
            bind(item)
        need(threading.active_count() == 1 and not os.path.lexists(journal)
             and os.path.lexists(wal) == (wal in anchors) and os.path.lexists(shm) == (shm in anchors),
             'stock_reference_database_sidecars')
        for item, (fd, identity) in anchors.items():
            for info in (item.lstat(), os.fstat(fd), os.fstat(opened_fds[item])):
                need((info.st_dev, info.st_ino) == identity and stat.S_ISREG(info.st_mode)
                     and info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1,
                     'stock_reference_database_opened_object')
        need(fcntl.fcntl(opened_fds[path], fcntl.F_GETFL) & os.O_ACCMODE == os.O_RDONLY,
             'stock_reference_database_readonly')
        expected = reference()['dbSchema']
        need(len(rows) == 2 and dict(rows) == {'db_version': expected['version'], 'db_data_version': expected['dataVersion']}
             and all(type(value) is int for _, value in rows), 'stock_reference_database_schema')
        guard()
        connection.execute('ROLLBACK')
        connection.close(); connection = None
        identities = {identity for _, identity in anchors.values()}
        need(not any(fd not in before_fds and identity in identities for fd, identity in _descriptors().items()),
             'stock_reference_database_descriptor_retirement')
        guard()
        return {'version': expected['version'], 'dataVersion': expected['dataVersion']}
    finally:
        try:
            if connection is not None:
                connection.close()
        finally:
            for fd, _ in anchors.values():
                os.close(fd)


def actual_projection(review, owner, helper, plan, request, *, now=None):
    """Called only by the genuine selected owner, never by a caller proof alone."""
    row = reference()
    case, sources = review['case'], review['sources']
    need(review['schema'] == 5 and case['source_commit'] == row['sourceCommit']
         and case['protocol'] == row['protocol'] and case['peer'] == row['peer'], 'stock_reference_modern_controller')
    checked_bytes(Path(helper.__file__).resolve(), row['configuration']['helperSha256'], maximum=128*1024)
    need(helper.PIN == row['sourceCommit'] and sources['helper_sha256'] == row['configuration']['helperSha256'],
         'stock_reference_helper_binding')
    owner.check()
    profile = Path(plan['directory']) / row['peer']
    need(Path(owner.profile) == profile and owner.engine['pid'] == case['engine_pid'], 'stock_reference_owned_profile')
    image = Path(plan['executables']['python']['path']).resolve(strict=True)
    for actual in (owner.engine, owner.supervisor):
        process(actual)
        need(actual['executable'] == str(image) and actual['executable_sha256'] == plan['python_runtime_image_sha256']
             and actual['uid'] == actual['ruid'] == os.getuid(), 'stock_reference_reviewed_process_image')
    info = helper.node(profile, 0o700, True)
    before_engine, before_supervisor = dict(owner.engine), dict(owner.supervisor)
    prepared = helper.validate_retained_config(profile, sources['stock_plan_sha256'])
    need(prepared.get('state') == row['configuration']['state'], 'stock_reference_configuration_state')
    raw = checked_bytes(profile / row['configuration']['receipt'], private=True)
    need(json.loads(raw) == prepared, 'stock_reference_configuration_changed')
    exact(prepared['config_sha256'], row['configuration']['boundFiles'])
    version = request('GET', '/json/updatestatus')
    need(type(version) is dict and version.get('current_version') == row['version'], 'stock_reference_runtime_version')
    database = database_versions(profile, owner.check)
    need(helper.validate_retained_config(profile, sources['stock_plan_sha256']) == prepared
         and profile_node(helper.node(profile, 0o700, True)) == profile_node(info), 'stock_reference_configuration_changed')
    owner.check()
    need(owner.engine == before_engine and owner.supervisor == before_supervisor, 'stock_reference_process_changed')
    observed = int(time.time()) if now is None else now
    return {'schema': 1, 'kind': 'stock-reference-observation', 'case32': case['case_id'], 'referenceId': REFERENCE_ID,
            'contractSha256': CONTRACT_SHA256, 'stockPlanSha256': sources['stock_plan_sha256'],
            'helperSha256': sources['helper_sha256'], 'observerSha256': sources['observer_sha256'],
            'sourceCommit': row['sourceCommit'], 'version': row['version'], 'protocol': row['protocol'], 'peer': row['peer'],
            'profileNode': profile_node(info), 'configurationReceiptSha256': hashlib.sha256(raw).hexdigest(),
            'configurationState': prepared['state'], 'configHashes': prepared['config_sha256'], 'database': database,
            'engine': before_engine, 'supervisor': before_supervisor, 'observedAt': observed,
            'validUntil': case['valid_until'], 'financialAuthority': False}


def recheck(review, owner, helper, plan, request):
    evidence = read_evidence(review)
    actual = actual_projection(review, owner, helper, plan, request)
    for field in EVIDENCE_FIELDS - {'observedAt', 'validUntil'}:
        need(actual[field] == evidence[field], 'stock_reference_runtime_evidence_changed')
    return actual


# Public BasicSwap mainnet discovery context, not a wallet or credential.

def smsg_address(public33):
    need(type(public33)is str and re.fullmatch('(02|03)[0-9a-f]{64}',public33), 'stock_reference_public_sender')
    x=int(public33[2:],16);prime=2**256-2**32-977
    need(x<prime and pow((x*x*x+7)%prime,(prime-1)//2,prime)==1, 'stock_reference_public_sender_curve')
    payload=bytes([reference()['messagingPrefix']])+hashlib.new('ripemd160',hashlib.sha256(bytes.fromhex(public33)).digest()).digest()
    raw=payload+hashlib.sha256(hashlib.sha256(payload).digest()).digest()[:4]
    alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';number=int.from_bytes(raw,'big');text=''
    while number:number,digit=divmod(number,58);text=alphabet[digit]+text
    return '1'*(len(raw)-len(raw.lstrip(b'\0')))+text

def discovery_address():
    return smsg_address(reference()['discoveryPublicKey33'])


def checked_smsg_address(value):
    alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
    need(type(value)is str and 26<=len(value)<=40 and all(c in alphabet for c in value), 'stock_reference_sender_address')
    number=0
    for c in value:number=number*58+alphabet.index(c)
    raw=b'\0'*(len(value)-len(value.lstrip('1')))+number.to_bytes((number.bit_length()+7)//8,'big')
    need(len(raw)==25 and raw[0]==reference()['messagingPrefix'] and raw[-4:]==hashlib.sha256(hashlib.sha256(raw[:-4]).digest()).digest()[:4], 'stock_reference_sender_address_checksum')
    return value


def native_case_association(review, ref):
    """Reopen parent-selected actual Session facts before stock sender observation."""
    exact(ref,('path','sha256'));raw=checked_bytes(ref['path'],ref['sha256'],private=True)
    facts=json.loads(raw);need(canonical(facts)==raw, 'stock_reference_native_case_canonical')
    exact(facts,('schema','kind','role','direction','offer','phase','submittedBid','acceptedBid','economicAmounts','walletFingerprint','backendIdentity32','relayUrls','source','clientSourceCommit40','financialAuthority','stockReceiptVerified'))
    case=review['case'];action=review['action'];pair=case.get('pairId','ltc-wow')
    pairs={'ltc-wow':(('LtcForWow','WowForLtc'),('3','9')),'btc-xmr':(('BtcForXmr','XmrForBtc'),('2','6'))}
    need(type(pair)is str and pair in pairs, 'stock_reference_native_pair')
    directions,coins=pairs[pair];need(case['direction'] in directions, 'stock_reference_native_pair')
    reverse=case['direction']==directions[1];maker=case['stock_side']=='Maker'
    expected=('reverse-requester-leader' if reverse else 'forward-requester-follower') if maker else ('reverse-maker-follower' if reverse else 'forward-maker-leader')
    need(type(facts['schema'])is int and facts['schema']==1 and facts['kind']=='native-ordinary-stock-case' and facts['role']==expected
         and facts['direction']==case['direction'] and facts['financialAuthority'] is False and facts['stockReceiptVerified'] is False
         and facts['acceptedBid'] is None, 'stock_reference_native_case_role')
    need(facts['economicAmounts']=={'ltcAtoms':case['ltc_atoms'],'wowAtoms':case['wow_atoms']}, 'stock_reference_native_case_amounts')
    offer=facts['offer'];need(type(offer)is dict and offer.get('offerId28')==action['offer_id'] and offer.get('proposal',{}).get('protocol_version')=='8', 'stock_reference_native_case_offer')
    proposal=offer['proposal'];need(proposal.get('coin_from')==coins[1 if reverse else 0] and proposal.get('coin_to')==coins[0 if reverse else 1], 'stock_reference_native_pair')
    if maker:
        bid=facts['submittedBid'];exact(bid,('id28','eventId32','frameDigest32'))
        need(bid['id28']==action['bid_id'], 'stock_reference_native_bid_identity')
        digest(bid['eventId32']);digest(bid['frameDigest32'])
        need(case['peer_messaging_address']==discovery_address(), 'stock_reference_native_discovery_required')
    else:
        need(facts['submittedBid'] is None and case['peer_messaging_address']==smsg_address(offer.get('sender33')), 'stock_reference_native_maker_sender')
    return facts
