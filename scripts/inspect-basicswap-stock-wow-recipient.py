#!/usr/bin/env python3
"""Closed source-only stock WOW receipt support. No CLI or active selector.

The future admitted owner must bind the current wallet/engine/graph and run this
in a short-lived, core-disabled process. Returned bytes are not an admission or
custody proof; callers must clear them and retire the process on every path.
"""
import hashlib
import http.client
import importlib.util
import os
from pathlib import Path
import re
import stat

sys_source = Path(__file__).resolve().with_name('inspect-basicswap-stock-follower.py')
INSPECTOR_SHA256 = '6ab4e941dccc20f0b4a8bdc63ad771d3c3e4f3a677f8ecc779e8f5acbad27c7d'
# A future protected source change must select an exact reviewed runtime.
STOCK_WOW_CREDIT_ADMISSION = None
MODERN_STOCK_WOW_CREDIT_ADMISSION = None
MODERN_OBSERVER_SHA = '61dbb3fad4e5647072b93b91623066f2a50ca4fa0cc79aa96f29d1db3771437d'
_CREDIT_REFUSAL = None

def require_credit_admission(*, modern=False):
    selected=MODERN_STOCK_WOW_CREDIT_ADMISSION if modern else STOCK_WOW_CREDIT_ADMISSION
    if selected is None:raise ValueError('stock_credit_source_closed')
    fields={'support','retirement','node','nodeSha256','worker','workerSha256','cwd','mainAddressSha256','depositAddressSha256','daemon'}
    if type(selected) is not dict or set(selected)!=fields:raise ValueError('stock_credit_selection_unknown')
    def digest(value):return type(value) is str and re.fullmatch('[0-9a-f]{64}',value) is not None and any(ch!='0' for ch in value)
    def path(value):return type(value) is str and value.startswith('/') and str(Path(value))==value and os.path.normpath(value)==value and not any(ord(c)<32 or ord(c)==127 for c in value)
    def ref(value):return type(value) is dict and set(value)=={'path','sha256'} and path(value['path']) and digest(value['sha256'])
    support=selected['support'];daemon=selected['daemon']
    if type(support) is not dict or set(support)!={'lifecycle','observer','cached_reader','http_reader'} or not all(ref(value) for value in support.values()) or not ref(selected['retirement']):raise ValueError('stock_credit_selection_unknown')
    if not all(path(selected[key]) for key in ('node','worker','cwd')) or not all(digest(selected[key]) for key in ('nodeSha256','workerSha256','mainAddressSha256','depositAddressSha256')):raise ValueError('stock_credit_selection_unknown')
    if type(daemon) is not dict or set(daemon)!={'host','port'} or type(daemon['host']) is not str or type(daemon['port']) is not int or not 1<=daemon['port']<=65535:raise ValueError('stock_credit_selection_unknown')
    try:
        import ipaddress
        ipaddress.ip_address(daemon['host'])
    except ValueError:raise ValueError('stock_credit_selection_unknown') from None

SAFE_WALLET_CAUSES = frozenset(('wallet_accepted_owner_unconfirmed','wallet_connection_changed','passive_observation_expired','passive_response_wire_bound','passive_read_timeout_unknown','passive_connection_refused','required_metadata_missing','required_metadata_permission_refused','receipt_wallet_sequence_required','receipt_wallet_read_unknown','cached_primary_address_unknown','original_main_address_changed','bounded_cached_addresses_required','cached_address_shape_unknown','original_deposit_address_unknown','primary_view_key_unavailable','primary_wallet_changed'))

def wallet_failure(inspector, error):
    cause = inspector.cause(error)
    return cause if cause in SAFE_WALLET_CAUSES else 'receipt_wallet_read_unknown'


def fixed_inspector():
    """Compile the exact buffered source once, without reopening the checked path."""
    before = sys_source.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_size > 262144:
        raise ValueError('fixed_inspector_unavailable')
    fd = os.open(sys_source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        opened = os.fstat(stream.fileno()); raw = stream.read(262145); after = os.fstat(stream.fileno())
    fields = lambda row: (row.st_dev, row.st_ino, row.st_mode, row.st_size, row.st_mtime_ns, row.st_ctime_ns)
    if not (fields(before) == fields(opened) == fields(after) == fields(sys_source.lstat())) or hashlib.sha256(raw).hexdigest() != INSPECTOR_SHA256:
        raise ValueError('fixed_inspector_changed')
    spec = importlib.util.spec_from_file_location('fixed_stock_follower_inspector', sys_source)
    module = importlib.util.module_from_spec(spec)
    exec(compile(raw, str(sys_source), 'exec'), module.__dict__)
    return module


class ReceiptWalletRpc:
    """Three fixed accepted-socket reads. No generic wallet operation is exposed."""
    _calls = (('get_address', {'account_index': 0}), ('query_key', {'key_type': 'view_key'}),
              ('get_address', {'account_index': 0}))

    def __init__(self, inspector, old, owner, credential, rpc_class, budget, guard, *, modern=False):
        self.modern=modern
        self.inspector, self.old, self.owner, self.credential = inspector, old, owner, credential
        self.rpc_class, self.budget, self.guard, self.calls = rpc_class, budget, guard, 0
        self.primary_address = None

    def _call(self, method, params):
        p = self.inspector
        try:require_credit_admission(modern=self.modern)
        except ValueError as error:raise p.Refusal(error.args[0]) from None
        p.need(self.calls < len(self._calls) and (method, params) == self._calls[self.calls], 'receipt_wallet_sequence_required')
        self.calls += 1
        old, owner, budget, guard = self.old, self.owner, self.budget, self.guard
        response = p.bounded_response(old, budget)
        class Connection(old.GuardedConnection):
            response_class = response
            def __init__(self):
                http.client.HTTPConnection.__init__(self, '127.0.0.1', owner.port, timeout=3)
                self.owner, self.deadline, self.connected_socket, self.requests = owner, budget.deadline, None, 0
                self.auto_open = 0
            def check(self):
                guard(); super().check()
        class Transport(old.FixedTransport):
            def make_connection(self, host):
                p.need(host == '127.0.0.1:' + str(owner.port), 'fixed_wallet_endpoint_required')
                self.connection.check(); return self.connection
        connection = Connection()
        try:
            guard(); connection.connect(); connection.check()
            user, secret = self.credential(connection.check)
            connection.check()
            client = self.rpc_class('http://127.0.0.1:' + str(owner.port) + '/json_rpc', transport=Transport(connection))
            body = {'jsonrpc': '2.0', 'id': client.request_id(), 'method': method, 'params': params}
            raw = client.json_request(body, username=user, password=secret, timeout=3)
            del user, secret
            guard(); result = old.rpc_result(p.decode(raw), body['id'])
        except BaseException as error:
            raise p.Refusal(wallet_failure(p,error)) from None
        finally:
            budget.requests += connection.requests; connection.close()
        budget.check(); return result

    def borrow_primary(self, stock):
        """Fixed account-zero view borrow, bracketed by actual primary identity."""
        import resource
        p = self.inspector; key = None; self.primary_address = None
        try:require_credit_admission(modern=self.modern)
        except ValueError as error:raise p.Refusal(error.args[0]) from None
        p.need(resource.getrlimit(resource.RLIMIT_CORE)[0]==0, 'receipt_core_dump_disabled_required')
        try:
            first = self._call('get_address', {'account_index': 0}); p.addresses(first, stock)
            result = self._call('query_key', {'key_type': 'view_key'})
            p.need(type(result) is dict and set(result) == {'key'} and type(result['key']) is str
                   and re.fullmatch('[0-9a-f]{64}', result['key']) is not None, 'primary_view_key_unavailable')
            key = bytearray.fromhex(result['key']); result['key'] = None
            second = self._call('get_address', {'account_index': 0}); p.addresses(second, stock)
            p.need(first['address'] == second['address'], 'primary_wallet_changed')
            self.guard(); self.budget.check()
            self.primary_address = first['address']
            return key
        except BaseException as error:
            if key is not None:
                key[:] = b'\0' * len(key)
            raise p.Refusal(wallet_failure(p,error)) from None


def _descriptor_snapshot():
    """Bounded descriptor identities for the isolated, single-threaded owner."""
    result={};names=os.listdir('/dev/fd')
    if len(names)>4096:raise ValueError('stock_graph_descriptor_bound')
    for name in names:
        if not name.isdecimal():continue
        fd=int(name)
        try:info=os.fstat(fd)
        except OSError:continue
        result[fd]=(info.st_dev,info.st_ino)
    return result


def read_case_graph(database, bid_id, offer_id, lock_id, sweep_id, ltc_atoms, wow_atoms, guard, primary_address, *, modern=False):
    """Read a fixed graph with SQLite DB/WAL/SHM fds bound to anchored objects.

    SQL is query-only and the main database descriptor is read-only. SQLite may
    open WAL read/write and perform shared-memory locking and index bookkeeping,
    including recreation if SHM vanishes during open.
    The caller must own the genuine process/profile and run in an isolated,
    single-threaded process with no other in-process descriptor openers.
    This cooperative check is not a defense against hostile in-process code.
    """
    import fcntl
    import sqlite3
    import threading
    import time
    from urllib.parse import quote
    require_credit_admission(modern=modern)
    if threading.active_count()!=1:raise ValueError('stock_graph_process_not_isolated')
    if any(type(value) is not str or re.fullmatch(pattern, value) is None or not any(c != '0' for c in value)
           for value, pattern in ((bid_id, '[0-9a-f]{56}'), (offer_id, '[0-9a-f]{56}'), (lock_id, '[0-9a-f]{64}'))):
        raise ValueError('stock_graph_identity_unknown')
    if sweep_id is not None and (type(sweep_id) is not str or re.fullmatch('[0-9a-f]{64}',sweep_id) is None or not any(c!='0' for c in sweep_id)):
        raise ValueError('stock_graph_identity_unknown')
    if any(type(value) is not str or re.fullmatch('[1-9][0-9]{0,18}', value) is None or int(value) >= 2**63 for value in (ltc_atoms, wow_atoms)):
        raise ValueError('stock_graph_amount_unknown')
    if type(primary_address) is not str or not primary_address.isascii() or not 1 <= len(primary_address) <= 256:
        raise ValueError('stock_graph_primary_address_unknown')
    path=Path(database)
    if not path.is_absolute() or path.resolve()!=path:raise ValueError('stock_graph_path_unknown')
    guard();wal=Path(str(path)+'-wal');shm=Path(str(path)+'-shm');journal=Path(str(path)+'-journal')
    if os.path.lexists(journal) or os.path.lexists(wal)!=os.path.lexists(shm):raise ValueError('stock_graph_sidecar_unknown')
    paths=[path]+([wal,shm] if os.path.lexists(wal) else []);anchors={};sqlite_fds={};connection=None;result=None
    try:
        for item in paths:
            before=item.lstat()
            if item.resolve()!=item or not stat.S_ISREG(before.st_mode) or before.st_uid!=os.getuid() or stat.S_IMODE(before.st_mode)!=0o600 or before.st_nlink!=1 or before.st_size>512*1024*1024:
                raise ValueError('stock_graph_file_unknown')
            fd=os.open(item,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK);opened=os.fstat(fd)
            if (opened.st_dev,opened.st_ino)!=(before.st_dev,before.st_ino):os.close(fd);raise ValueError('stock_graph_file_changed')
            anchors[item]=(fd,(opened.st_dev,opened.st_ino))
        guard();before_fds=_descriptor_snapshot()
        for fd,identity in anchors.values():
            if sum(value==identity for value in before_fds.values())!=1 or before_fds.get(fd)!=identity:raise ValueError('stock_graph_descriptor_ambiguous')
        connection=sqlite3.connect('file:'+quote(str(path),safe='/')+'?mode=ro',uri=True,timeout=2,isolation_level=None)
        def bind_opened(item):
            now=_descriptor_snapshot();identity=anchors[item][1]
            found=[fd for fd,value in now.items() if fd not in before_fds and value==identity]
            if len(found)!=1:raise ValueError('stock_graph_opened_object_unknown')
            sqlite_fds[item]=found[0]
        bind_opened(path)
        connection.execute('PRAGMA query_only=ON')
        until=time.monotonic()+2;connection.set_progress_handler(lambda:int(time.monotonic()>until),1000)
        allowed={'kv_int':{'key','value'},'offers':{'offer_id','protocol_version','coin_from','coin_to','amount_from','amount_to','bid_reversed'},'bids':{'bid_id','offer_id','amount','amount_to','was_sent','was_received'},'xmr_swaps':{'bid_id','b_lock_tx_id','dest_bl'},'transactions':{'bid_id','tx_type','txid','spend_txid'}}
        def authorize(action,table,column,database,source):
            if action==sqlite3.SQLITE_READ:return sqlite3.SQLITE_OK if table in allowed and (column=='' or column in allowed[table]) else sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK if action in (sqlite3.SQLITE_SELECT,sqlite3.SQLITE_TRANSACTION) else sqlite3.SQLITE_DENY
        connection.set_authorizer(authorize);connection.execute('BEGIN')
        versions=connection.execute("SELECT key,value FROM kv_int WHERE key IN ('db_version','db_data_version') LIMIT 3").fetchall()
        for item in paths[1:]:bind_opened(item)
        def audit():
            if threading.active_count()!=1:raise ValueError('stock_graph_process_not_isolated')
            if os.path.lexists(journal) or os.path.lexists(wal)!=(wal in anchors) or os.path.lexists(shm)!=(shm in anchors):raise ValueError('stock_graph_sidecar_unknown')
            for item,(anchor,identity) in anchors.items():
                try:current=item.lstat();a=os.fstat(anchor);opened=os.fstat(sqlite_fds[item])
                except OSError:raise ValueError('stock_graph_opened_object_unknown') from None
                if any((v.st_dev,v.st_ino)!=identity for v in (current,a,opened)) or not stat.S_ISREG(current.st_mode) or current.st_uid!=os.getuid() or stat.S_IMODE(current.st_mode)!=0o600 or current.st_nlink!=1:
                    raise ValueError('stock_graph_opened_object_changed')
                if item==path and fcntl.fcntl(sqlite_fds[item],fcntl.F_GETFL)&os.O_ACCMODE!=os.O_RDONLY:raise ValueError('stock_graph_sql_write_unknown')
            guard()
        audit()
        if len(versions)!=2 or dict(versions)!=({'db_version':42,'db_data_version':11} if modern else {'db_version':40,'db_data_version':10}):raise ValueError('stock_graph_schema_unknown')
        offers=connection.execute('SELECT offer_id,protocol_version,coin_from,coin_to,amount_from,amount_to,bid_reversed FROM offers WHERE offer_id=? LIMIT 2',(bytes.fromhex(offer_id),)).fetchall()
        bids=connection.execute('SELECT bid_id,offer_id,amount,amount_to,was_sent,was_received FROM bids WHERE bid_id=? LIMIT 2',(bytes.fromhex(bid_id),)).fetchall()
        swaps=connection.execute('SELECT bid_id,b_lock_tx_id,dest_bl FROM xmr_swaps WHERE bid_id=? LIMIT 2',(bytes.fromhex(bid_id),)).fetchall()
        locks=connection.execute('SELECT bid_id,tx_type,txid,spend_txid FROM transactions WHERE bid_id=? AND tx_type=12 LIMIT 2',(bytes.fromhex(bid_id),)).fetchall()
        if len(locks)!=1 or type(locks[0][3]) is not bytes or len(locks[0][3])!=32 or not any(locks[0][3]) or locks[0][3]==bytes.fromhex(lock_id):raise ValueError('stock_graph_sweep_unknown')
        actual_sweep=locks[0][3].hex()
        if sweep_id is not None and actual_sweep!=sweep_id:raise ValueError('stock_graph_sweep_unknown')
        if offers!=[(bytes.fromhex(offer_id),8 if modern else 7,3,9,int(ltc_atoms),int(wow_atoms),0)] or len(bids)!=1 or bids[0][:4]!=(bytes.fromhex(bid_id),bytes.fromhex(offer_id),int(ltc_atoms),int(wow_atoms)) or bids[0][4] not in (None,0) or bids[0][5]!=1 or len(swaps)!=1 or swaps[0][:2]!=(bytes.fromhex(bid_id),bytes.fromhex(lock_id)) or swaps[0][2] not in (None,'',primary_address) or locks[0][:3]!=(bytes.fromhex(bid_id),12,bytes.fromhex(lock_id)):raise ValueError('stock_graph_case_unknown')
        audit();result={'bid':{'bid_id':bid_id,'offer_id':offer_id},'swap':{'bid_id':bid_id,'b_lock_tx_id':lock_id},'lock':{'bid_id':bid_id,'tx_type':12,'txid':lock_id,'spend_txid':actual_sweep}}
        connection.close();connection=None
        after_fds=_descriptor_snapshot()
        identities={identity for _,identity in anchors.values()}
        if any(fd not in before_fds and identity in identities for fd,identity in after_fds.items()):
            raise ValueError('stock_graph_descriptor_retirement_unknown')
        guard();return result
    finally:
        if connection is not None:connection.close()
        for fd,_ in anchors.values():os.close(fd)


def _checked_source(path, expected, limit, deadline, retain=False):
    """Read at most the original bounded size plus one EOF byte.

    The short-lived owning process must also enforce its outer alarm: per-chunk
    checks alone cannot interrupt a stalled filesystem syscall.
    """
    import time
    path=Path(path)
    if not path.is_absolute() or path.resolve()!=path or type(expected)is not str or re.fullmatch('[0-9a-f]{64}',expected) is None:
        raise ValueError('worker_source_unknown')
    before=path.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_size<=0 or before.st_size>limit:raise ValueError('worker_source_unknown')
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        opened=os.fstat(fd);identity=lambda row:(row.st_dev,row.st_ino,row.st_mode,row.st_size,row.st_mtime_ns,row.st_ctime_ns)
        if identity(before)!=identity(opened):raise ValueError('worker_source_changed')
        remaining=opened.st_size;digest=hashlib.sha256();chunks=[]
        while remaining:
            if time.monotonic()>=deadline:raise ValueError('worker_deadline_unknown')
            part=os.read(fd,min(1048576,remaining))
            if not part:raise ValueError('worker_source_changed')
            digest.update(part);remaining-=len(part)
            if retain:chunks.append(part)
        if time.monotonic()>=deadline:raise ValueError('worker_deadline_unknown')
        if os.read(fd,1) or identity(opened)!=identity(os.fstat(fd)) or identity(opened)!=identity(path.lstat()) or digest.hexdigest()!=expected:
            raise ValueError('worker_source_changed')
        return identity(opened),b''.join(chunks) if retain else None
    finally:os.close(fd)


def _checked_file(path,expected,limit,deadline):return _checked_source(path,expected,limit,deadline)[0]
def _checked_bundle(path,expected,deadline):return _checked_source(path,expected,2*1024*1024,deadline,True)

def run_fixed_credit_worker(node, node_sha256, worker, worker_sha256, cwd, public_json, view_key, deadline, guard, *, modern=False):
    """Private bounded pipe to one retired verifier. No active admission is provided.

    Source-selected caller must pin the full module/dependency closure and retain
    the genuine case/wallet/daemon owner. These arguments cannot grant authority.
    """
    import json
    import resource
    import selectors
    import signal
    import subprocess
    import time
    process = None; source_write = None
    if not isinstance(view_key, bytearray):
        raise ValueError('worker_key_buffer_unknown')
    try:
        require_credit_admission(modern=modern)
        if resource.getrlimit(resource.RLIMIT_CORE)[0] != 0 or len(view_key) != 32 or type(public_json) is not bytes or not 0 < len(public_json) <= 8*1024*1024:
            raise ValueError('worker_private_boundary_unknown')
        if not isinstance(deadline, (int,float)) or not time.monotonic() < deadline <= time.monotonic()+30:
            raise ValueError('worker_deadline_unknown')
        guard(); node_identity = _checked_file(node,node_sha256,256*1024*1024,deadline); worker_identity,worker_bytes = _checked_bundle(worker,worker_sha256,deadline)
        base = Path(cwd)
        if not base.is_absolute() or base.resolve() != base:
            raise ValueError('worker_source_unknown')
        source_read,source_write=os.pipe()
        bootstrap='import{readFileSync}from"node:fs";const b=readFileSync(Number(process.argv[1]));await import("data:text/javascript;base64,"+b.toString("base64"))'
        try:
            process = subprocess.Popen([str(node),'--input-type=module','--eval',bootstrap,str(source_read)],cwd=base,env={'PATH':'/usr/bin:/bin','NODE_NO_WARNINGS':'1'},
                                       stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,start_new_session=False,close_fds=True,pass_fds=(source_read,))
        finally:os.close(source_read)
        assert process.stdin is not None and process.stdout is not None
        input_fd, output_fd = process.stdin.fileno(), process.stdout.fileno()
        for descriptor in (input_fd,output_fd,source_write):os.set_blocking(descriptor,False)
        selector=selectors.DefaultSelector();selector.register(input_fd,selectors.EVENT_WRITE);selector.register(output_fd,selectors.EVENT_READ);selector.register(source_write,selectors.EVENT_WRITE)
        pieces=[memoryview(len(public_json).to_bytes(4,'big')),memoryview(public_json),memoryview(view_key)];index=0;offset=0;source_offset=0;output=bytearray()
        try:
            while selector.get_map():
                guard();remaining=deadline-time.monotonic()
                if remaining<=0:raise ValueError('worker_deadline_unknown')
                for event,_ in selector.select(min(remaining,.1)):
                    if event.fd==source_write:
                        source_offset+=os.write(source_write,memoryview(worker_bytes)[source_offset:])
                        if source_offset==len(worker_bytes):selector.unregister(source_write);os.close(source_write);source_write=None
                    elif event.fd==input_fd:
                        sent=os.write(input_fd,pieces[index][offset:]);offset+=sent
                        if offset==len(pieces[index]):index+=1;offset=0
                        if index==len(pieces):selector.unregister(input_fd);process.stdin.close()
                    else:
                        chunk=os.read(output_fd,131073-len(output))
                        if not chunk:selector.unregister(output_fd);process.stdout.close()
                        else:
                            output.extend(chunk)
                            if len(output)>131072:raise ValueError('worker_output_bound')
            status=process.wait(timeout=max(.001,deadline-time.monotonic()));guard()
        finally:
            selector.close()
            if source_write is not None:os.close(source_write)
        if status!=0 or _checked_file(node,node_sha256,256*1024*1024,deadline)!=node_identity or _checked_file(worker,worker_sha256,2*1024*1024,deadline)!=worker_identity:
            raise ValueError('worker_result_unknown')
        try:result=json.loads(output)
        except (ValueError,UnicodeError):raise ValueError('worker_result_unknown') from None
        if type(result) is not dict or set(result)!={'ok','receipt'} or result['ok'] is not True or type(result['receipt']) is not dict:
            raise ValueError('worker_result_unknown')
        receipt=result['receipt']
        keys={'schema','session32','transaction32','wireDigest32','recipientAddressSha256','receivedAtoms','feeAtoms','principalAtoms','outputs','inclusionHeight','tipHeight','tipHash32','confirmations','recipientOwnershipVerified','ownedAmountCommitmentsVerified','nonOwnedOutputAmountsVerified','unownedOutputCount','wireDigestMatched','canonicalTransactionHashVerified','chainTrust','chainworkVerified','financialAuthority','kind','case32','offerId28','bidId28','daemonWireDigestMatched','stockGraphDataMatched','stockOwnerVerified','nativeCausalityVerified','stockCustodyVerified','settlementVerified'}
        if set(receipt)!=keys or receipt['schema']!=1 or receipt['kind']!='stock-leader-wow-recipient-comparison' or receipt['chainTrust']!='selected-backend-daemon':
            raise ValueError('worker_result_unknown')
        if any(receipt.get(key) is not False for key in ('financialAuthority','chainworkVerified','nonOwnedOutputAmountsVerified','stockOwnerVerified','nativeCausalityVerified','stockCustodyVerified','settlementVerified')) or any(receipt.get(key) is not True for key in ('recipientOwnershipVerified','ownedAmountCommitmentsVerified','wireDigestMatched','canonicalTransactionHashVerified','daemonWireDigestMatched','stockGraphDataMatched')):
            raise ValueError('worker_result_unknown')
        for key in ('session32','transaction32','wireDigest32','recipientAddressSha256','tipHash32','case32'):
            if type(receipt[key]) is not str or re.fullmatch('[0-9a-f]{64}',receipt[key]) is None:raise ValueError('worker_result_unknown')
        for key in ('offerId28','bidId28'):
            if type(receipt[key]) is not str or re.fullmatch('[0-9a-f]{56}',receipt[key]) is None:raise ValueError('worker_result_unknown')
        for key in ('receivedAtoms','feeAtoms','principalAtoms'):
            if type(receipt[key]) is not str or re.fullmatch('0|[1-9][0-9]{0,19}',receipt[key]) is None:raise ValueError('worker_result_unknown')
        if any(type(receipt[key]) is not int or receipt[key]<0 or receipt[key]>2**53-1 for key in ('inclusionHeight','tipHeight','confirmations','unownedOutputCount')) or type(receipt['outputs']) is not list or not 1<=len(receipt['outputs'])<=2:
            raise ValueError('worker_result_unknown')
        if receipt['unownedOutputCount'] not in (0,1):raise ValueError('worker_result_unknown')
        for row in receipt['outputs']:
            if type(row) is not dict or set(row)!={'index','publicKey32','amountAtoms'} or type(row['index']) is not int or row['index'] not in (0,1) or type(row['publicKey32']) is not str or re.fullmatch('[0-9a-f]{64}',row['publicKey32']) is None or type(row['amountAtoms']) is not str or re.fullmatch('0|[1-9][0-9]{0,19}',row['amountAtoms']) is None:
                raise ValueError('worker_result_unknown')
        return receipt
    except BaseException as error:
        allowed={'stock_credit_source_closed','stock_credit_selection_unknown','worker_source_unknown','worker_source_changed','worker_private_boundary_unknown','worker_deadline_unknown','worker_output_bound','worker_result_unknown'}
        if type(error) is ValueError and len(error.args)==1 and error.args[0] in allowed:cause=error.args[0]
        elif isinstance(error,subprocess.TimeoutExpired):cause='worker_deadline_unknown'
        elif isinstance(error,BrokenPipeError):cause='worker_pipe_unknown'
        else:cause='stock_credit_worker_unknown'
        raise ValueError(cause) from None
    finally:
        view_key[:] = b'\0'*len(view_key)
        if source_write is not None:
            try:os.close(source_write)
            except OSError:pass
        if process is not None:
            if process.poll() is None:
                try:process.kill()
                except ProcessLookupError:pass
            try:process.wait(timeout=2)
            except subprocess.TimeoutExpired:raise ValueError('stock_credit_worker_retirement_unknown') from None
            for stream in (process.stdin,process.stdout):
                if stream is not None and not stream.closed:stream.close()


def observe_owned_stock_credit(review, scope, candidate):
    """Join the fixed inventory child, current wallet and stock graph.

    The source selector is deliberately unfinished and closed. The genuine
    parent must supply the retained public candidate and independently verify
    its case and native Session provenance. This returns no custody authority.
    """
    import json
    import resource
    import signal
    import sys
    import time
    from types import SimpleNamespace
    modern=type(review)is dict and review.get('schema')==5
    require_credit_admission(modern=modern)
    selected=MODERN_STOCK_WOW_CREDIT_ADMISSION if modern else STOCK_WOW_CREDIT_ADMISSION
    global _CREDIT_REFUSAL
    p=fixed_inspector();_CREDIT_REFUSAL=p.Refusal
    # Five fixed wallet RPCs may each need one Digest challenge; six fixed
    # daemon requests bring the maximum to 16. Wire and time limits stay fixed.
    p.MAX_REQUESTS=16
    child=sys.modules.get('__main__')
    child_path=Path(__file__).resolve().with_name('control-basicswap-stock-taker.py')
    p.need(sys.platform=='darwin' and resource.getrlimit(resource.RLIMIT_CORE)[0]==0 and os.getpid()==os.getpgrp(), 'stock_credit_isolated_child_required')
    p.need(child is not None and getattr(child,'__file__',None)==str(child_path) and type(scope) is getattr(child,'PublicInventoryScope',None), 'stock_credit_fixed_child_required')
    channel=getattr(child,'_MV3_PARENT_CHANNEL',None)
    p.need(type(channel) is getattr(child,'OwnedStockChannel',None) and scope.channel is channel and channel.operation=='inspect' and channel.phase=='ready', 'stock_credit_owned_channel_required')
    m=child.m;scope.check();m.require_ordinary_plan_owner(review,scope)
    p.exact(candidate,('case32','offerId28','bidId28','native','ltcAtoms','wowAtoms','maxSweepFeeAtoms'))
    for value,pattern in ((candidate['case32'],'[0-9a-f]{64}'),(candidate['offerId28'],'[0-9a-f]{56}'),(candidate['bidId28'],'[0-9a-f]{56}')):
        p.need(type(value)is str and re.fullmatch(pattern,value) is not None and any(c!='0' for c in value), 'stock_credit_case_unknown')
    native=candidate['native'];p.exact(native,('role','direction','offerId28','bidId28','session32','depositTransaction32','depositWireDigest32'))
    p.need(native['role']=='forward-requester-follower' and native['direction']=='LtcForWow' and native['offerId28']==candidate['offerId28'] and native['bidId28']==candidate['bidId28'], 'stock_credit_case_unknown')
    for name in ('session32','depositTransaction32','depositWireDigest32'):
        p.need(type(native[name])is str and re.fullmatch('[0-9a-f]{64}',native[name]) is not None and native[name]!='0'*64, 'stock_credit_case_unknown')
    for name in ('ltcAtoms','wowAtoms','maxSweepFeeAtoms'):p.atoms(candidate[name])
    p.exact(selected,('support','retirement','node','nodeSha256','worker','workerSha256','cwd','mainAddressSha256','depositAddressSha256','daemon'))
    p.exact(selected['support'],tuple(p.SUPPORT))
    selected_bytes=json.dumps(selected,sort_keys=True,ensure_ascii=False,separators=(',',':')).encode()
    p.need(channel.credit_node_sha256==selected['nodeSha256'] and channel.credit_selection_sha256==hashlib.sha256(selected_bytes).hexdigest(),'stock_credit_runtime_changed')
    expected_support=dict(p.SUPPORT)
    if modern:
        expected_support.update(lifecycle=m.modern_reference().reference()['configuration']['helperSha256'],observer=MODERN_OBSERVER_SHA)
    source_inputs={'sources':{}}
    for name,expected in expected_support.items():
        ref=selected['support'][name];raw=p.reference(ref);p.need(ref['sha256']==expected,'stock_credit_support_changed')
        source_inputs['sources'][name]=(raw,Path(ref['path']))
    for name in ('lifecycle','observer'):
        prefix='helper' if name=='lifecycle' else name
        p.need(selected['support'][name]=={'path':review['sources'][prefix+'_path'],'sha256':review['sources'][prefix+'_sha256']}, 'stock_credit_support_changed')
    support=p.support_modules(source_inputs);cached,old=support['cached_reader'],support['http_reader']
    ref=selected['retirement'];retirement_bytes=p.reference(ref)
    retirement_path=Path(ref['path'])
    p.need(retirement_path==child_path.with_name('retire-basicswap-unstarted-case.py'), 'stock_credit_retirement_source_changed')
    spec=importlib.util.spec_from_file_location('stock_credit_retirement',retirement_path);retire=importlib.util.module_from_spec(spec)
    exec(compile(retirement_bytes,str(retirement_path),'exec'),retire.__dict__);retire._public_support()
    p.need(signal.getitimer(signal.ITIMER_REAL)==(0.0,0.0),'stock_credit_deadline_owner_required')
    previous=signal.signal(signal.SIGALRM,lambda *_:(_ for _ in ()).throw(ValueError('stock_credit_deadline_unknown')))
    outer_deadline=time.monotonic()+30
    signal.setitimer(signal.ITIMER_REAL,30);key=None
    try:
        budget=p.Budget(review['case']['valid_until'])
        owner,request,observer=m._prepare_runtime(review,scope,child_path,inventory=True)
        plan=m.decode(m.read_bytes(m.absolute(review['sources']['stock_plan_path']),private=True))
        p.need(plan['network']=='mainnet' and review['case']['peer']==('peer-a' if modern else 'peer-b') and plan['wow_daemon']==selected['daemon'], 'stock_credit_runtime_changed')
        wallet_identity=retire.public_current_wallet_identity(owner,review,plan)
        profile=Path(owner.profile);config_path=profile/'configuration-complete.json'
        config=p.decode(p.read_bytes(config_path));p.need(config.get('plan_sha256')==review['sources']['stock_plan_sha256'] and config.get('source')==(m.modern_reference().reference()['sourceCommit'] if modern else p.PIN) and config.get('profile_node')==[int(wallet_identity['profile_node']['device']),int(wallet_identity['profile_node']['inode'])], 'stock_credit_configuration_changed')
        config_sha=p.digest(config.get('config_sha256',{}).get('wownero/wownero-wallet-rpc.conf'))
        guard_receipt_path=(observer.GUARD_ROOT if modern else Path(observer.__file__).parent/'connected-owner-guard')/'build-qualification.json'
        guard_raw=p.read_bytes(guard_receipt_path,private=False);p.need(p.sha(guard_raw)==observer.GUARD_RECEIPT_SHA, 'stock_credit_guard_changed')
        native_guard=p.decode(guard_raw)
        wallet_scope={'profile':profile,'peer':{'profile_node':wallet_identity['profile_node'],'engine':wallet_identity['engine'],'supervisor':wallet_identity['supervisor']},'wallet':wallet_identity['wallet'],'port':34798+plan['peers'][review['case']['peer']],'guard':native_guard,'config_sha256':config_sha}
        facade=SimpleNamespace(no_links=p.no_links,decode=p.decode,read_bytes=p.read_bytes,sha=p.sha)
        def boundary():
            p.need((MODERN_STOCK_WOW_CREDIT_ADMISSION if modern else STOCK_WOW_CREDIT_ADMISSION) is selected and hashlib.sha256(json.dumps(selected,sort_keys=True,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()==channel.credit_selection_sha256,'stock_credit_selection_changed')
            scope.check();owner.check();budget.check()
        boundary();wallet_owner=cached.WalletOwner(facade,old,wallet_scope,boundary)
        credential=cached.credential_loader(facade,old,wallet_owner,{'wallet':wallet_scope,'daemon':plan['wow_daemon']},boundary)
        rpc_class=cached.load_rpc_class(facade,old)
        def wallet_status():
            # The existing stock exchange owns its shorter per-request alarm and
            # clears it on return. Restore this operation's absolute outer bound.
            try:value=observer.project_wallet(request('GET','/json/wallets/WOW'),'WOW')
            finally:
                remaining=outer_deadline-time.monotonic()
                if remaining<=0:raise ValueError('stock_credit_deadline_unknown')
                signal.setitimer(signal.ITIMER_REAL,remaining)
            p.need(value['expected_seed'] is True and value['deposit_address_sha256']==selected['depositAddressSha256'], 'stock_credit_wallet_identity_changed');return value
        wallet_status()
        stock={'main_address_sha256':selected['mainAddressSha256'],'deposit_address_sha256':selected['depositAddressSha256']}
        first_rpc=ReceiptWalletRpc(p,old,wallet_owner,credential,rpc_class,budget,boundary,modern=modern)
        first=first_rpc._call('get_address',{'account_index':0});p.addresses(first,stock);primary=first['address']
        codecs=child.public_receive_decoders(plan,modern=modern)
        decoded=bytes.fromhex(codecs['base58'].decode(primary));params=codecs['wowparams'].params['mainnet'];prefix=params['address_prefix']
        p.need(len(decoded)==70 and decoded[:2]==bytes(((prefix&0x7f)|0x80,prefix>>7)) and codecs['base58'].encode(decoded.hex())==primary, 'stock_credit_primary_address_unknown')
        checksum=bytes.fromhex(codecs['keccak'].Keccak().Keccak((len(decoded[:-4])*8,decoded[:-4].hex()),1088,512,256,False))[:4]
        p.need(decoded[-4:]==checksum,'stock_credit_primary_address_unknown')
        graph=read_case_graph(profile/'db.sqlite',candidate['bidId28'],candidate['offerId28'],native['depositTransaction32'],None,candidate['ltcAtoms'],candidate['wowAtoms'],boundary,primary,modern=modern)
        sweep=graph['lock']['spend_txid'];daemon=ReceiptDaemonRpc(p,old,plan['wow_daemon'],budget,boundary,modern=modern);observed=daemon.collect(sweep)
        wallet=ReceiptWalletRpc(p,old,wallet_owner,credential,rpc_class,budget,boundary,modern=modern);key=wallet.borrow_primary(stock)
        p.need(wallet.primary_address==primary,'stock_credit_wallet_identity_changed');wallet_status()
        current_graph=read_case_graph(profile/'db.sqlite',candidate['bidId28'],candidate['offerId28'],native['depositTransaction32'],sweep,candidate['ltcAtoms'],candidate['wowAtoms'],boundary,primary,modern=modern)
        p.need(current_graph==graph and retire.public_current_wallet_identity(owner,review,plan)==wallet_identity,'stock_credit_owner_changed')
        stock_projection={'network':'mainnet','expectedSeedBefore':True,'expectedSeedAfter':True,'primaryBefore':{'address':primary},'primaryAfter':{'address':wallet.primary_address},'primaryAddressSha256':selected['mainAddressSha256'],'offerId28':candidate['offerId28'],'bidId28':candidate['bidId28'],'lockTransaction32':native['depositTransaction32'],'sweepTransaction32':sweep,'sweepWireDigest32':observed['wireDigest32'],'principalAtoms':candidate['wowAtoms'],'maxSweepFeeAtoms':candidate['maxSweepFeeAtoms'],'graph':graph}
        public={'case32':candidate['case32'],'offerId28':candidate['offerId28'],'bidId28':candidate['bidId28'],'native':native,'stock':stock_projection,'daemonBefore':observed['daemonBefore'],'daemonAfter':observed['daemonAfter'],'evidence':observed['evidence'],'publicSpendKey':decoded[2:34].hex(),'publicViewKey':decoded[34:66].hex()}
        receipt=run_fixed_credit_worker(selected['node'],selected['nodeSha256'],selected['worker'],selected['workerSha256'],selected['cwd'],json.dumps(public,separators=(',',':')).encode(),key,min(budget.deadline,outer_deadline),boundary,modern=modern)
        key=None;wallet_status()
        last_rpc=ReceiptWalletRpc(p,old,wallet_owner,credential,rpc_class,budget,boundary,modern=modern)
        last=last_rpc._call('get_address',{'account_index':0});p.addresses(last,stock);p.need(last['address']==primary,'stock_credit_wallet_identity_changed')
        final_graph=read_case_graph(profile/'db.sqlite',candidate['bidId28'],candidate['offerId28'],native['depositTransaction32'],sweep,candidate['ltcAtoms'],candidate['wowAtoms'],boundary,primary,modern=modern)
        p.need(final_graph==graph and p.daemon_tip(daemon._request('/get_info',{}))==p.daemon_tip(observed['daemonAfter']), 'stock_credit_observation_changed')
        boundary();wallet_owner.check();p.need(retire.public_current_wallet_identity(owner,review,plan)==wallet_identity,'stock_credit_owner_changed')
        return receipt
    finally:
        if key is not None:key[:]=b'\0'*len(key)
        signal.setitimer(signal.ITIMER_REAL,0);signal.signal(signal.SIGALRM,previous)


class ReceiptDaemonRpc:
    """Fixed selected-daemon transaction, two blocks and bracketed tip reads."""
    def __init__(self, inspector, old, endpoint, budget, guard, *, modern=False):
        self.modern=modern
        self.inspector,self.old,self.endpoint,self.budget,self.guard = inspector,old,endpoint,budget,guard

    def _request(self, path, body):
        import json
        p, budget, guard = self.inspector,self.budget,self.guard
        try:require_credit_admission(modern=self.modern)
        except ValueError as error:raise p.Refusal(error.args[0]) from None
        class Connection(http.client.HTTPConnection):
            response_class = p.bounded_response(self.old, budget)
            def send(self, data):
                guard();p.need(self.sock is not None and len(data)<=8192,'receipt_daemon_request_refused')
                self.sock.settimeout(min(3,max(.001,budget.deadline-__import__('time').monotonic())))
                return super().send(data)
        conn=Connection(self.endpoint['host'],self.endpoint['port'],timeout=3);conn.auto_open=0
        try:
            guard();conn.connect();guard();budget.requests+=1;budget.check()
            conn.request('POST',path,json.dumps(body),{'Content-Type':'application/json','Accept':'application/json','Connection':'close'})
            response=conn.getresponse();p.need(response.status==200,'receipt_daemon_status_unknown')
            raw=response.read();guard();return p.decode(raw)
        finally:conn.close()

    def collect(self, transaction32):
        p=self.inspector
        try:require_credit_admission(modern=self.modern)
        except ValueError as error:raise p.Refusal(error.args[0]) from None
        p.need(type(transaction32)is str and re.fullmatch('[0-9a-f]{64}',transaction32) and transaction32!='0'*64,'receipt_sweep_identity_unknown')
        first=self._request('/get_info',{});height,tip=p.daemon_tip(first);p.need(height>1,'receipt_daemon_tip_unknown')
        data=self._request('/get_transactions',{'txs_hashes':[transaction32],'decode_as_json':False,'prune':False})
        p.need(type(data)is dict and data.get('status')=='OK' and type(data.get('txs'))is list and len(data['txs'])==1,'receipt_daemon_transaction_unknown')
        tx=data['txs'][0];p.need(type(tx)is dict and tx.get('tx_hash')==transaction32 and tx.get('in_pool') is False,'receipt_daemon_transaction_unknown')
        inclusion=p.uint(tx.get('block_height'),1,height-1);p.need(height-inclusion>=10,'receipt_confirmations_unknown');wire=tx.get('as_hex');indices=tx.get('output_indices')
        p.need(type(wire)is str and 0<len(wire)<=2000000 and re.fullmatch('(?:[0-9a-f]{2})+',wire) and type(indices)is list and len(indices)<=16 and all(type(v)is int and 0<=v<2**64 for v in indices),'receipt_daemon_transaction_unknown')
        def block(at):
            result=self._request('/json_rpc',{'jsonrpc':'2.0','id':1,'method':'get_block','params':{'height':at}})
            result=self.old.rpc_result(result,1);p.need(type(result)is dict and result.get('status')=='OK' and type(result.get('block_header'))is dict,'receipt_daemon_block_unknown')
            header=result['block_header'];blob=result.get('blob');digest=header.get('hash')
            p.need(header.get('height')==at and type(digest)is str and re.fullmatch('[0-9a-f]{64}',digest) and type(blob)is str and 0<len(blob)<=2000000 and re.fullmatch('(?:[0-9a-f]{2})+',blob),'receipt_daemon_block_unknown')
            return {'height':at,'hash':digest,'blob':blob}
        inclusion_block=block(inclusion);tip_block=block(height-1)
        last=self._request('/get_info',{});after_height,after_tip=p.daemon_tip(last)
        p.need(after_height==height and after_tip==tip and tip_block['hash']==tip,'receipt_daemon_tip_changed')
        self.guard();self.budget.check()
        evidence={'schema_version':1,'transaction':transaction32,'transaction_blob':wire,'inclusion_height':inclusion,
                  'output_indices':indices,'tip_height':height-1,'tip_hash':tip,'blocks':[inclusion_block,tip_block],'outputs':[],'ring':[]}
        projection=lambda v:{key:v[key] for key in ('status','nettype','untrusted','height','top_block_hash')}
        return {'daemonBefore':projection(first),'daemonAfter':projection(last),'wireDigest32':hashlib.sha256(bytes.fromhex(wire)).hexdigest(),'evidence':evidence}
