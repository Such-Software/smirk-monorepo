"""Check or derive exactly one local receive-offer address on the reviewed BTC/XMR peer."""
import argparse
import ast
import base64
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
SIGNERS = Path('/home/jw/Build/such-fleet/smirk-p8-local-tooling/source-status-readback/allowed-signers')
SIGNERS_SHA256 = 'd0f45780e77acc04be3e71e155745ec12a3514eca5317ea89b7184ffb766ae76'
NAMESPACE = 'smirk-btc-stock-sender-setup-v1'
INVENTORY_SHA256 = 'd803d6ee0b86f6e9d4d3d894ffc36fe18e497beabc088e346595315eb9df47d1'
SETUP_ID = '7a2c39ee591d1625706d505620c1df80276249838b84da0629b45083e7814b32'
END = 1795539500
OUTPUT = Path('/home/jw/.local/share/smirk-test-custody/btc-xmr-offer-sender-v1')
LIMIT = 65536


class SourceRefusal(Exception):
    pass


def need(condition, code):
    if not condition:
        raise SourceRefusal(code)


def fixed_source():
    need(sys.platform == 'linux' and os.getuid() == os.geteuid() == 1000, 'sender_fixed_debian_owner_required')
    git = ['/usr/bin/git', '-C', str(ROOT)]
    commit = subprocess.check_output([*git,'rev-parse','HEAD'], timeout=5, stderr=subprocess.DEVNULL).decode().strip()
    need(str(ROOT) == '/home/jw/src/smirk-btc-stock-' + commit and ROOT.resolve() == ROOT, 'sender_source_path')
    def read(*args):
        return subprocess.check_output([*git, *args], timeout=10, stderr=subprocess.DEVNULL)
    need(read('remote', 'get-url', 'such-gitea').decode().strip() ==
         'ssh://such-git@git.such.software:2222/such-gitea/smirk-monorepo.git', 'sender_canonical_origin')
    need(commit.encode() in read('rev-list', '--first-parent', 'refs/remotes/such-gitea/main').splitlines()
         and not read('status', '--porcelain', '--untracked-files=all'), 'sender_protected_checkout')
    for name in ('scripts/prepare-btc-xmr-stock-sender.py','scripts/check-btc-xmr-stock-parent.py',
                 'scripts/prepare-basicswap-messaging.py','scripts/control-basicswap-stock-maker.py',
                 'scripts/lib/basicswap_debian_stock_owner.py','scripts/lib/basicswap_stock_reference.py',
                 'scripts/basicswap-stock-reference.json'):
        path = ROOT/name
        need(path.resolve() == path and path.read_bytes() == read('show',commit+':'+name), 'sender_bound_source_changed')
    return commit


if __name__ == '__main__':
    try:
        fixed_source()
    except SourceRefusal as error:
        print(json.dumps({'ok':False,'cause':error.args[0]}))
        raise SystemExit(1)
    except (OSError, subprocess.SubprocessError, UnicodeError):
        print(json.dumps({'ok':False,'cause':'sender_bound_source_unavailable'}))
        raise SystemExit(1)


def load(name, file):
    path = ROOT / 'scripts' / file
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


stock = load('protected_btc_stock', 'check-btc-xmr-stock-parent.py')
messaging = load('protected_stock_messaging', 'prepare-basicswap-messaging.py')
maker = stock.maker


class SenderJournal(messaging.MessagingJournal):
    @staticmethod
    def journal_directory(review, home):
        return OUTPUT


def signed_scope(plan, signature, now):
    need(type(plan) is dict and type(signature) is str and 1 <= len(signature) <= 5500, 'sender_approval_shape')
    need(plan.get('schema') == 1 and plan.get('kind') == 'derive-one-local-btc-xmr-stock-sender'
         and plan.get('operationId') == SETUP_ID and plan.get('financialAuthority') is False
         and plan.get('source') == fixed_source() and plan.get('externalInventorySha256') == INVENTORY_SHA256
         and plan.get('originalInventorySha256') == stock.BASELINE
         and plan.get('enginePid') == 4133888 and plan.get('engineStartTicks') == 365262798
         and type(plan.get('observedAt')) is int and plan['observedAt'] <= now < plan.get('validUntil', 0)
         and plan['validUntil'] == END and now - plan['observedAt'] <= 86400, 'sender_approval_scope')
    maker.exact(plan, ('schema','kind','operationId','source','externalInventorySha256','originalInventorySha256',
                       'enginePid','engineStartTicks','observedAt','validUntil','financialAuthority'))
    signers = maker.read_bytes(SIGNERS, maximum=4096)
    need(maker.sha(signers) == SIGNERS_SHA256, 'sender_reviewed_signer_changed')
    with tempfile.TemporaryDirectory(prefix='smirk-btc-sender-review-') as tmp:
        directory = Path(tmp)
        allowed, sig = directory/'allowed-signers', directory/'approval.sig'
        allowed.write_bytes(signers)
        sig.write_bytes(base64.b64decode(signature, validate=True))
        result = subprocess.run(['/usr/bin/ssh-keygen','-Y','verify','-f',str(allowed),'-I','smirk-release-owner',
            '-n',NAMESPACE,'-s',str(sig)], input=maker.canonical(plan), stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, timeout=10, check=False)
    need(result.returncode == 0, 'sender_exact_plan_signature_required')


def public_review(original):
    return {'schema': 2, 'sources': {'stock_plan_sha256':stock.BASELINE,
            'self_sha256':maker.sha(Path(messaging.__file__).read_bytes())},
            'setup':{'setup_id':SETUP_ID,'review_id':SETUP_ID,'peer':'peer-a','engine_pid':original['enginePid'],
                     'valid_until': END, 'source_commit':stock.debian.SOURCE,
                     'expected_network_address':maker.modern_reference().discovery_address(),
                     'ltc_address_sha256':original['assets']['BTC']['addressSha256'],
                     'wow_address_sha256':original['assets']['XMR']['addressSha256']},
            'action':{'operation':'new'}}


def run(mode, packet):
    need(mode in ('check','apply'), 'sender_fixed_operation')
    fields = ('baseline','inventory') if mode == 'check' else ('baseline','inventory','plan','signature')
    maker.exact(packet, fields)
    commit = fixed_source()
    need(int(time.time()) < END, 'sender_approval_expired')
    if mode == 'apply':
        signed_scope(packet['plan'], packet['signature'], int(time.time()))
    original_bytes = base64.b64decode(packet['baseline'], validate=True)
    origin = stock.baseline(original_bytes)
    inventory_raw = base64.b64decode(packet['inventory'], validate=True)
    need(maker.sha(inventory_raw) == INVENTORY_SHA256, 'sender_original_role_inventory_changed')
    prior = maker.decode(inventory_raw)
    need(prior['uniqueReceiveOffer'] is False and prior['roles'] == {'(1, 1)':1}
         and prior['financialAuthority'] is False, 'sender_original_local_role_present')
    need(not os.path.lexists(OUTPUT), 'sender_prior_attempt_requires_readback')
    observed = stock.remote_check(original_bytes, commit)
    review = public_review(origin)
    scope = {'schema':1,'kind':'derive-one-local-btc-xmr-stock-sender','operationId':SETUP_ID,'source':commit,
             'externalInventorySha256':INVENTORY_SHA256,'originalInventorySha256':stock.BASELINE,
             'enginePid':observed['enginePid'],'engineStartTicks':observed['engineStartTicks'],
             'observedAt':observed['observedAt'],'validUntil':END,'financialAuthority':False}
    owner = stock.debian.DebianStockOwner(expected_pid=origin['enginePid'], expected_start_ticks=origin['engineStartTicks'])
    deadline = maker.Deadline(END)
    journal = None
    submitted = False
    def request(method, path, body=None):
        nonlocal submitted
        owner.check()
        deadline.check()
        need(maker.sha(stock.debian.reference.checked_bytes(stock.debian.PROFILE/'basicswap.json',private=True,
             maximum=stock.LIMIT))==origin['configSha256'], 'sender_original_config_changed')
        if method == 'POST':
            need(mode == 'apply' and journal is not None and journal.uncertain and not submitted
                 and path == '/json/smsgaddresses/new' and body == {'addressnote':'smirk-recv-'+SETUP_ID+'-peer-a'},
                 'sender_single_durable_new_required')
            journal.check()
            intent = journal.read('new.intent.json')
            need(intent['path'] == path and intent['body'] == body and intent['body_sha256'] == maker.sha(maker.canonical(body))
                 and intent['review_sha256'] == maker.sha(maker.canonical(packet['plan'])), 'sender_intent_changed')
            submitted = True
        else:
            need(method == 'GET' and path == '/json/smsgaddresses' and body is None, 'sender_fixed_messaging_read')
        return messaging.exchange(owner, stock.authenticate, deadline, method, path, body)
    messaging.baseline(request('GET','/json/smsgaddresses'),review['setup'])
    if mode == 'check':
        return scope
    need(scope | {'observedAt': packet['plan']['observedAt']} == packet['plan'], 'sender_live_plan_binding_changed')
    try:
        journal = SenderJournal(review)
        result = messaging.create_identity(review, maker.sha(maker.canonical(packet['plan'])), journal, request, deadline)
        receipt = messaging.public_identity(journal.read('new.receipt.json'), 'peer-a', stock.BASELINE)
        need(maker.modern_reference().smsg_address(receipt['pubkey']) == receipt['address'], 'sender_public_key_does_not_match')
        return {'schema':1,'kind':'debian-btc-xmr-stock-sender-created','receipt':result['receipt'],
                'receiptSha256':result['receipt_sha256'],'financialAuthority':False}
    finally:
        if journal is not None:
            journal.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--check', action='store_true')
    group.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    try:
        raw = sys.stdin.buffer.read(LIMIT + 1)
        need(0 < len(raw) <= LIMIT, 'sender_input_bounds')
        value = run('check' if args.check else 'apply', maker.decode(raw))
        sys.stdout.buffer.write(maker.canonical(value))
    except Exception as exc:
        sources = [Path(__file__),Path(messaging.__file__),Path(maker.__file__),Path(stock.debian.__file__)]
        codes = {node.value for source in sources for node in ast.walk(ast.parse(source.read_bytes()))
                 if isinstance(node,ast.Constant) and type(node.value) is str
                 and stock.re.fullmatch('[a-z][a-z0-9_]{1,100}',node.value)}
        code = exc.args[0] if type(exc) in (SourceRefusal,maker.Refusal,messaging.Refusal,stock.debian.reference.Refusal) and len(exc.args)==1 else None
        print(json.dumps({'ok':False,'cause':code if type(code)is str and code in codes else 'sender_observation_unknown'}))
        raise SystemExit(1)
