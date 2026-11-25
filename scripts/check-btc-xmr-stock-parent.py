"""Join the original BTC/XMR inventory to a fresh authenticated Debian stock read."""
import argparse
import base64
import hashlib
import http.client
import importlib.util
import json
from pathlib import Path
import re
import resource
import shlex
import signal
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
ENTRY = 'scripts/check-btc-xmr-stock-parent.py'
OWNER = 'scripts/lib/basicswap_debian_stock_owner.py'
REFERENCE = 'scripts/lib/basicswap_stock_reference.py'
MAKER = 'scripts/control-basicswap-stock-maker.py'
BASELINE = '56e706bcc1a7c5a9cb014c57cfe84913d2f75ee43686f5893fbe57b85f263a9e'
PREDECESSOR = 'd92ffdbe81f9376d4c85c92c904345d206232451c3d80373951d642db3b61a0d'
TOPUP_ACK_SHA256 = '961c47073ddf2515ca5a7f47e9a14b17942c8b553ea1dd1c0bbf792d444d1043'
TOPUP_ACK = Path('/home/jw/Build/smirk-p8-deb-20261121/carol-stock-fee-transfer-r2/send.ack.json')
RELAY = 'ws://127.0.0.1:48767'
REMOTE_ROOT = '/home/jw/src/smirk-btc-stock-'
LIMIT = 65536


def module(name, path):
    spec = importlib.util.spec_from_file_location(name, ROOT / path)
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


debian = module('debian_stock_owner', OWNER)
maker = module('stock_maker', MAKER)
need = debian.reference.need


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def source_commit():
    return subprocess.check_output(['/usr/bin/git', '-C', str(ROOT), 'rev-parse', 'HEAD'],
                                   stderr=subprocess.DEVNULL, timeout=5).decode().strip()


def baseline(raw):
    need(sha(raw) == BASELINE, 'debian_stock_original_inventory_changed')
    value = json.loads(raw)
    need(value['ownedAcceptedSocketVerified'] is True and value['network'] == 'mainnet'
         and value['stockSource'] == debian.SOURCE and value['stockVersion'] == '0.19.2'
         and value['relayReceiving'] is True and value['financialAuthority'] is False,
         'debian_stock_original_inventory_scope')
    return value


def no_core_dumps():
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    need(resource.getrlimit(resource.RLIMIT_CORE) == (0, 0), 'debian_stock_core_limit')


def authenticate():
    # maker.exchange calls this closure only after the accepted descriptor has been verified.
    data = debian.reference.checked_bytes(debian.PROFILE / 'local-controller-auth.json', private=True, maximum=4096)
    value = maker.decode(data)
    user, password = value.get('http_user', ''), value.get('http_password')
    need(type(user) is str and user.isascii() and len(user) <= 64 and ':' not in user
         and type(password) is str and password.isascii() and 20 <= len(password) <= 128
         and (not user or user.isprintable()) and password.isprintable(), 'debian_stock_controller_auth_shape')
    return 'Basic ' + base64.b64encode((user + ':' + password).encode()).decode()


def stock_publication_fee_basis(owner, deadline, original):
    """Request only the engine's read-only BTC fee estimate on its owned socket."""
    def same_runtime():
        owner.check()
        config = debian.reference.checked_bytes(debian.PROFILE / 'basicswap.json', private=True, maximum=LIMIT)
        need(sha(config) == original['configSha256'], 'debian_stock_bound_configuration_changed')
        chains = maker.decode(config).get('chainclients')
        bitcoin = chains.get('bitcoin') if type(chains) is dict else None
        target = bitcoin.get('conf_target', 2) if type(bitcoin) is dict else None
        # page_offers ignores the destination BTC override. When the app omits
        # fee_to_conf, BasicSwap postOffer queries target 2. The quote handler
        # uses the BTC interface's configured target instead.
        need(type(target) is int and target == 2, 'debian_stock_publication_fee_target_changed')
        return target

    target = same_runtime()
    deadline.check()
    connection = http.client.HTTPConnection(debian.LOOPBACK, owner.port, timeout=8)
    connection.auto_open = False
    def expired(*_):
        need(False, 'debian_stock_publication_fee_quote_timeout')
    prior = signal.signal(signal.SIGALRM, expired)
    signal.setitimer(signal.ITIMER_REAL, min(8, max(.001, deadline.end-time.monotonic())))
    try:
        connection.connect()
        owner.connected(connection.sock)
        deadline.check()
        authorization = authenticate()
        owner.check()
        deadline.check()
        # This HTTP POST carries the stock estimate form only. The handler in
        # the pinned engine reads the fee estimator and returns a quote.
        connection.request('POST', '/json/offerfeeestimate',
                           maker.canonical({'coin_from':2,'coin_to':6}),
                           {'Authorization':authorization,'Content-Type':'application/json','Connection':'close'})
        response = connection.getresponse()
        need(response.status == 200 and response.getheader('Content-Type','').split(';')[0].strip() == 'application/json',
             'debian_stock_publication_fee_quote_response')
        raw = response.read(8193)
        need(0 < len(raw) <= 8192, 'debian_stock_publication_fee_quote_response')
        value = maker.decode(raw)
    except (OSError, http.client.HTTPException, ValueError, UnicodeError):
        need(False, 'debian_stock_publication_fee_quote_unavailable')
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, prior)
        connection.close()
    need(same_runtime() == target, 'debian_stock_publication_fee_target_changed')
    deadline.check()
    fee_rate = value.get('fee_rate') if type(value) is dict else None
    need(type(value) is dict and value.get('coin_from') == 'BTC' and 'error' not in value
         and type(fee_rate) is str and re.fullmatch(r'(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{1,8})?', fee_rate)
         and type(value.get('fee_src')) is str, 'debian_stock_publication_fee_quote_response')
    return {'target':target,'source':value['fee_src'],'rateAtoms':maker.atoms(fee_rate,8)}


def project_networks(networks, expected):
    need(expected == [RELAY] and type(networks) is list and 1 <= len(networks) <= 16
         and all(type(row) is dict for row in networks), 'debian_stock_network_set')
    selected = [row for row in networks if row.get('type') == 'nostr']
    need(len(selected) == 1 and selected[0].get('relays') == expected, 'debian_stock_relay_selection')
    row = selected[0]
    need(all(type(row.get(k)) is bool for k in ('enabled', 'active', 'key_pending_restart', 'restart_required'))
         and type(row.get('relays_receiving')) is int and row['relays_receiving'] == 1, 'debian_stock_relay_status')
    states = row.get('relay_status')
    need(type(states) is list and len(states) == 1 and type(states[0]) is dict
         and states[0].get('url') == RELAY and states[0].get('connected') is True
         and states[0].get('receiving') is True, 'debian_stock_relay_liveness')
    return {k: row[k] for k in ('enabled', 'active', 'key_pending_restart', 'restart_required', 'relays_receiving')} | {
        'relays': [{'url': RELAY, 'connected': True, 'receiving': True}]}


def checked_credit(original):
    need(type(TOPUP_ACK_SHA256) is str and re.fullmatch('[a-f0-9]{64}', TOPUP_ACK_SHA256),
         'debian_stock_credit_selection_closed')
    raw = maker.read_bytes(TOPUP_ACK, private=True, maximum=4096)
    need(sha(raw) == TOPUP_ACK_SHA256, 'debian_stock_credit_receipt_changed')
    row = maker.decode(raw)
    need(set(row) == {'schema', 'kind', 'txid', 'intentSha256', 'signedWireSha256', 'recipientSha256',
                      'principalAtoms', 'maxFeeAtoms', 'submissionAcknowledged', 'recipientCreditVerified', 'automaticRetry'}
         and row['kind'] == 'carol-stock-xmr-topup-acknowledgement' and row['schema'] == 1
         and all(re.fullmatch('[0-9a-f]{64}', row[k]) for k in ('txid','intentSha256','signedWireSha256'))
         and row['principalAtoms'] == '150000000' and 0 < maker.amount(row['maxFeeAtoms']) <= 70009999
         and row['recipientSha256'] == original['assets']['XMR']['addressSha256']
         and row['submissionAcknowledged'] is True and row['recipientCreditVerified'] is False
         and row['automaticRetry'] is False, 'debian_stock_credit_receipt_changed')
    return TOPUP_ACK_SHA256


def confirmed_lock_capacity(wallet, principal, ceiling):
    # d9313b20 computes max_lock_amount with the same unlocked-input model used by ensureWalletCanSend.
    need(type(wallet) is dict and type(wallet.get('max_lock_amount')) is str
         and type(wallet.get('balance')) is str, 'debian_stock_lock_capacity_unavailable')
    balance = maker.atoms(wallet['balance'], 12)
    maximum = maker.atoms(wallet.get('max_lock_amount'), 12)
    need(principal <= maximum <= balance and balance - maximum <= ceiling, 'debian_stock_lock_capacity_insufficient')
    return maximum


def check_inventory(original, owner, request, credit_sha=None, *, retained_checked=False):
    # Match the previous independently observed wallet identities and exposure exactly.
    # In the existing maker, ltc/wow are field slots. pairId selects BTC (8) and XMR (12).
    case = {'pairId': 'btc-xmr', 'source_commit': debian.SOURCE, 'protocol': 8, 'direction': 'XmrForBtc',
            'stock_role': 'Follower', 'ltc_address_sha256': original['assets']['BTC']['addressSha256'],
            'wow_address_sha256': original['assets']['XMR']['addressSha256'],
            'ltc_atoms': '100001', 'ltc_fee_reserve_atoms': '0',
            'wow_atoms': '1000000001', 'wow_fee_reserve_atoms': '100000000',
            'max_wow_exposure_atoms': '1100000001', 'max_ltc_exposure_atoms': '100001'}
    capacity = {}
    if credit_sha is not None:
        case.update(wow_fee_reserve_atoms='250000000', max_wow_exposure_atoms='1250000001')
    def exact_request(method, path):
        result = request(method, path)
        if path in ('/json/wallets/BTC', '/json/wallets/XMR'):
            asset = path.rsplit('/', 1)[1]
            expected = original['assets'][asset]['balanceAtoms']
            if asset == 'XMR' and credit_sha is not None:
                expected += 150000000
            need(type(result) is dict, 'debian_stock_inventory_changed')
            unlocked = maker.atoms(result.get('balance'), 8 if asset == 'BTC' else 12)
            if asset == 'XMR' and credit_sha is not None and unlocked != expected:
                old = original['assets']['XMR']
                address, blocks, wallet_blocks = (result.get(k) for k in ('deposit_address', 'blocks', 'wallet_blocks'))
                if (old.get('unconfirmedAtoms') == 0 and old['balanceAtoms'] <= unlocked < expected
                        and result.get('expected_seed') is True and result.get('locked') is False
                        and type(address) is str and sha(address.encode()) == old['addressSha256']
                        and type(blocks) is int and type(wallet_blocks) is int and 0 < blocks <= wallet_blocks
                        and type(result.get('unconfirmed')) is str
                        and maker.atoms(result['unconfirmed'], 12) == expected - unlocked):
                    owner.check()
                    need(False, 'debian_stock_aggregate_pending_unlock')
            need(unlocked == expected, 'debian_stock_inventory_changed')
            if asset == 'XMR':
                maximum = confirmed_lock_capacity(result, int(case['wow_atoms']), int(case['wow_fee_reserve_atoms']))
                if credit_sha is not None:
                    capacity.update(balanceAtoms=str(expected), maxLockAmountAtoms=str(maximum),
                                    principalAtoms=case['wow_atoms'], feeCeilingAtoms=case['wow_fee_reserve_atoms'],
                                    topupAckSha256=credit_sha, predecessorCase32=PREDECESSOR)
        return result
    maker.check_readiness(case, 'publish', exact_request, project_networks, [RELAY], retained_checked=retained_checked)
    owner.check()
    return capacity


def remote_check(raw, commit, successor=False):
    need(sys.platform == 'linux' and source_commit() == commit
         and str(ROOT) == REMOTE_ROOT + commit, 'debian_stock_source_checkout')
    no_core_dumps()
    original = baseline(raw)
    owner = debian.DebianStockOwner(expected_pid=original['enginePid'], expected_start_ticks=original['engineStartTicks'])
    deadline = maker.Deadline(int(time.time()) + 60)
    budget = module('stock_budget_readiness', 'scripts/lib/debian_stock_budget.py') if successor else None
    retained_active = budget is not None and budget.RETAINED_OBSOLETE is not None
    endpoints = {'/json', '/json/updatestatus', '/json/networks', '/json/wallets/BTC', '/json/wallets/XMR'}
    if retained_active:
        endpoints.add('/json/offers/'+budget._OBSOLETE_OFFER+'?with_extra_info=true')
        if budget.RETAINED_F15 is not None:
            endpoints.update((budget._F15_OFFER_PATH, budget._F15_BID_PATH))
    def request(method, path):
        need(method == 'GET' and path in endpoints, 'debian_stock_check_endpoint')
        need(sha(debian.reference.checked_bytes(debian.PROFILE / 'basicswap.json', private=True, maximum=LIMIT))
             == original['configSha256'], 'debian_stock_bound_configuration_changed')
        return maker.exchange(owner, authenticate, deadline, method, path)
    credit_sha = checked_credit(original) if successor else None
    retained_checked = False
    if retained_active:
        try:
            # The financial selector binds the receipt produced by this read-only check.
            scope = budget.RETAINED_OBSOLETE
            need(type(scope) is dict, 'debian_stock_retained_obsolete_scope')
            retained_checked = budget.retained_obsolete_offer(maker, scope.get('successorCase32'),
                                                             request, deadline.check())
            request = budget.f15_readiness_request(maker, scope.get('successorCase32'), request, deadline.check)
        except budget.Refusal as error:
            need(False, error.args[0])
    capacity = check_inventory(original, owner, request, credit_sha, retained_checked=retained_checked)
    return {'schema': 1, 'kind': 'debian-btc-xmr-stock-preflight', 'pairId': 'btc-xmr', 'sourceCommit': commit,
            'originalInventorySha256': BASELINE, 'enginePid': owner.pid, 'engineStartTicks': owner.started,
            'acceptedSocketVerified': True, 'makerPublishReadiness': True, 'observedAt': int(time.time()),
            **({'lockCapacity': capacity} if successor else {}),
            'financialAuthority': False}


def checked_command(commit, mode='check'):
    need(mode in ('check', 'successor-check', 'inspect-accept', 'prepare', 'execute', 'status'), 'debian_stock_worker_mode')
    need(re.fullmatch('[0-9a-f]{40}', commit) and source_commit() == commit, 'debian_stock_parent_commit')
    git = ['/usr/bin/git', '-C', str(ROOT)]
    expected = {}
    files = [ENTRY, OWNER, REFERENCE, MAKER, 'scripts/basicswap-stock-reference.json']
    if mode != 'check':
        files += ['scripts/lib/debian_stock_budget.py', 'scripts/lib/debian_stock_budget_selection.json']
    if mode not in ('check','successor-check'):
        files.append('scripts/control-basicswap-stock-taker.py')
    for name in files:
        raw = subprocess.check_output([*git, 'show', commit + ':' + name], stderr=subprocess.DEVNULL, timeout=5)
        need(raw == (ROOT / name).read_bytes(), 'debian_stock_parent_source_changed')
        expected[name] = sha(raw)
    root = REMOTE_ROOT + commit
    # Before loading imports, the fixed Debian interpreter checks the selected source files.
    program = """import hashlib,os,pathlib,runpy,sys
root=pathlib.Path(sys.argv[1]); entry=sys.argv[2]; commit=sys.argv[3]
import json
for name, digest in json.loads(sys.argv[4]).items():
    p=root/name
    if p.resolve()!=p or hashlib.sha256(p.read_bytes()).hexdigest()!=digest:
        raise SystemExit(3)
sys.argv=[str(root/entry),'--remote-'+sys.argv[5],commit]
runpy.run_path(str(root/entry),run_name='__main__')
"""
    command = ['/usr/bin/python3', '-I', '-B', '-c', program, root, ENTRY, commit, json.dumps(expected), mode]
    return ['/usr/bin/ssh', '-a', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
            '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=10', 'jw@deb', shlex.join(command)]


def parent_check(path, successor=False):
    need(sys.platform == 'darwin', 'debian_stock_mac_parent_required')
    raw = maker.read_bytes(path, maximum=LIMIT)
    original = baseline(raw)
    commit = source_commit()
    started = int(time.time())
    result = subprocess.run(checked_command(commit, 'successor-check' if successor else 'check'), input=raw, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            timeout=90, check=False)
    need(len(result.stdout) <= 4096, 'debian_stock_reply_bound')
    reply = maker.decode(result.stdout) if result.stdout else {}
    if result.returncode:
        code = reply.get('cause') if type(reply) is dict else None
        if code in PUBLIC_CAUSES:
            raise debian.reference.Refusal(code)
        raise debian.reference.Refusal('debian_stock_ssh_or_worker_refused')
    expected = {'schema': 1, 'kind': 'debian-btc-xmr-stock-preflight', 'pairId': 'btc-xmr', 'sourceCommit': commit,
                'originalInventorySha256': BASELINE, 'enginePid': original['enginePid'],
                'engineStartTicks': original['engineStartTicks'], 'acceptedSocketVerified': True,
                'makerPublishReadiness': True, 'financialAuthority': False}
    if successor:
        capacity = reply.get('lockCapacity', {}) if type(reply) is dict else {}
        need(type(capacity) is dict and set(capacity) == {'balanceAtoms','maxLockAmountAtoms','principalAtoms',
             'feeCeilingAtoms','topupAckSha256','predecessorCase32'} and capacity['topupAckSha256'] == TOPUP_ACK_SHA256
             and capacity['predecessorCase32'] == PREDECESSOR and capacity['balanceAtoms'] == '1250000001'
             and capacity['principalAtoms'] == '1000000001' and capacity['feeCeilingAtoms'] == '250000000'
             and 1000000001 <= maker.amount(capacity['maxLockAmountAtoms']) <= 1250000001, 'debian_stock_parent_readback')
        expected['lockCapacity'] = capacity
    need(type(reply) is dict and set(reply) == set(expected) | {'observedAt'}
         and all(type(reply[k]) is type(v) and reply[k] == v for k, v in expected.items())
         and type(reply['observedAt']) is int and started - 5 <= reply['observedAt'] <= int(time.time()) + 5,
         'debian_stock_parent_readback')
    return reply


PUBLIC_CAUSES = frozenset(('debian_stock_source_checkout', 'debian_stock_original_inventory_changed',
    'debian_stock_reviewed_lifetime_changed', 'debian_stock_bound_configuration_changed', 'debian_stock_check_endpoint',
    'debian_stock_accepted_socket_not_owned', 'debian_stock_accepted_socket_ambiguous', 'debian_stock_listener_not_owned',
    'debian_stock_controller_auth_shape', 'debian_stock_inventory_changed', 'debian_stock_relay_selection', 'debian_stock_relay_liveness',
    'debian_stock_aggregate_pending_unlock',
    'debian_stock_retained_obsolete_scope','debian_stock_retained_obsolete_proof',
    'debian_stock_retained_obsolete_shape','debian_stock_retained_obsolete_exact_current_row',
    'debian_stock_publication_fee_target_changed','debian_stock_publication_fee_quote_timeout',
    'debian_stock_publication_fee_quote_response','debian_stock_publication_fee_quote_unavailable',
    'exclusive_maker_case_unknown', 'other_stock_work_present', 'stock_version_unknown',
    'isolated_nostr_readiness_unknown', 'dedicated_wallet_address_changed', 'dedicated_wallet_locked_or_unknown',
    'public_wallet_exposure_exceeded_btc', 'public_wallet_exposure_exceeded_xmr',
    'debian_stock_credit_selection_closed','debian_stock_credit_receipt_changed','debian_stock_lock_capacity_insufficient',
    'debian_stock_lock_capacity_unavailable',
    'wow_principal_and_fee_reserve_unavailable','stock_http_status_401','stock_http_deadline'))


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--check', metavar='ORIGINAL_INVENTORY_PATH', type=Path)
    mode.add_argument('--check-successor', metavar='ORIGINAL_INVENTORY_PATH', type=Path)
    mode.add_argument('--remote-successor-check', metavar='COMMIT', help=argparse.SUPPRESS)
    mode.add_argument('--remote-check', metavar='COMMIT', help=argparse.SUPPRESS)
    for stage in ('inspect-accept','prepare','execute','status'):
        mode.add_argument('--remote-' + stage, metavar='COMMIT', help=argparse.SUPPRESS)
    parser.add_argument('--case32')
    parser.add_argument('--valid-until', type=int)
    args = parser.parse_args()
    need((args.case32 is None) == (args.valid_until is None)
         and (args.case32 is None or (args.check or args.check_successor) and re.fullmatch('[0-9a-f]{64}', args.case32)
              and args.case32 != '0'*64), 'debian_stock_case_receipt_arguments')
    for stage in ('inspect-accept','prepare','execute','status'):
        commit = getattr(args, 'remote_' + stage.replace('-', '_'))
        if commit:
            need(re.fullmatch('[a-f0-9]{40}', commit), 'debian_stock_parent_commit')
            budget = module('stock_budget', 'scripts/lib/debian_stock_budget.py')
            raw = sys.stdin.buffer.read(LIMIT + 1)
            need(0 < len(raw) <= LIMIT, 'debian_stock_worker_frame')
            try:
                return budget.remote_action(sys.modules[__name__], maker.decode(raw), commit, stage)
            except budget.Refusal as error:
                code = error.args[0] if len(error.args) == 1 else None
                if type(code) is str and code in budget.BUDGET_CAUSES:
                    return {'ok': False, 'cause': code}
                raise
    if args.check or args.check_successor:
        proof = parent_check(args.check or args.check_successor, successor=bool(args.check_successor))
        if args.case32 is None:
            return proof
        now = proof['observedAt']
        need(now < args.valid_until <= now + 86400, 'debian_stock_case_receipt_window')
        return {'schema': 1, 'kind': 'stock-reference-observation', 'platform': 'debian-stock-peer',
                'sourceCommit': debian.SOURCE, 'version': '0.19.2', 'protocol': 8, 'peer': 'peer-a',
                'case32': args.case32, 'observedAt': now, 'validUntil': args.valid_until,
                'stockPlanSha256': BASELINE, 'preflight': proof, 'financialAuthority': False}
    commit = args.remote_check or args.remote_successor_check
    need(re.fullmatch('[a-f0-9]{40}', commit), 'debian_stock_parent_commit')
    return remote_check(sys.stdin.buffer.read(LIMIT + 1), commit, successor=bool(args.remote_successor_check))


if __name__ == '__main__':
    try:
        result = main()
        sys.stdout.write(json.dumps(result, sort_keys=True, separators=(',',':')) + ('' if result.get('platform') == 'debian-stock-peer' else '\n'))
        if result.get('ok') is False:
            raise SystemExit(1)
    except Exception as error:
        code = error.args[0] if type(error) in (debian.reference.Refusal, maker.Refusal) and len(error.args) == 1 else None
        print(json.dumps({'ok': False, 'cause': code if code in PUBLIC_CAUSES else 'debian_stock_check_refused'}))
        raise SystemExit(1)
