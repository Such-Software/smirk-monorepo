import base64
import importlib.util
import json
import subprocess
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch


file = Path(__file__).resolve().parents[1] / 'prepare-btc-xmr-stock-sender.py'
spec = importlib.util.spec_from_file_location('stock_sender_test_module',file)
sender = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sender)


class StockSenderTest(unittest.TestCase):
    def exercise(self, *, ambiguous=False, signed=True, stale=False):
        stock, messaging = sender.stock, sender.messaging
        source = 'f' * 40
        original = {'enginePid':4133888,'engineStartTicks':365262798,'configSha256':sender.maker.sha(b'fixture'),
                    'assets':{'BTC':{'addressSha256':'1'*64},'XMR':{'addressSha256':'2'*64}}}
        inventory = sender.maker.canonical({'uniqueReceiveOffer':False,'roles':{'(1, 1)':1},'financialAuthority':False})
        now = sender.END-3600
        proof = {'enginePid':4133888,'engineStartTicks':365262798,'observedAt':now}
        packet = {'baseline':base64.b64encode(b'fixture').decode(),'inventory':base64.b64encode(inventory).decode()}
        ref = stock.maker.modern_reference()
        key = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
        local = ref.smsg_address(key)
        discovery = ref.discovery_address()
        shared = {'type':1,'active_ind':1,'addr':discovery}
        created = {'type':3,'active_ind':1,'addr':local,'pubkey':key,'note':'smirk-recv-'+sender.SETUP_ID+'-peer-a'}
        calls, posts = [], []
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory).resolve()/'new-slot'
            def exchange(owner, auth, deadline, method, path, body=None):
                calls.append((method,path))
                if method == 'GET':
                    return [shared,created] if posts else [shared]
                self.assertEqual((method,path,body),('POST','/json/smsgaddresses/new',{'addressnote':created['note']}))
                intent = json.loads((target/'new.intent.json').read_bytes())
                self.assertEqual(intent['body'],body)
                posts.append(body)
                if ambiguous:
                    raise OSError('synthetic lost acknowledgement')
                return {'new_address':local,'pubkey':key}
            with patch.object(sender,'OUTPUT',target),patch.object(sender,'fixed_source',return_value=source), \
                 patch.object(sender.time,'time',return_value=now),patch.object(sender,'INVENTORY_SHA256',sender.maker.sha(inventory)), \
                 patch.object(stock,'baseline',return_value=original),patch.object(stock,'remote_check',return_value=proof), \
                 patch.object(stock.debian,'DebianStockOwner',return_value=Mock()), \
                 patch.object(stock.debian.reference,'checked_bytes',return_value=b'fixture'), \
                 patch.object(messaging,'exchange',side_effect=exchange):
                plan = sender.run('check',packet)
                self.assertFalse(target.exists())
                self.assertFalse(plan['financialAuthority'])
                self.assertEqual(calls,[('GET','/json/smsgaddresses')])
                approved = packet | {'plan':plan,'signature':'fixture'}
                if stale:
                    approved['plan'] = plan | {'enginePid':4133889}
                    with self.assertRaisesRegex(sender.SourceRefusal,'approval_scope'):
                        sender.run('apply',approved)
                    self.assertEqual(len(calls),1)
                    return
                with patch.object(sender,'signed_scope',side_effect=None if signed else sender.maker.Refusal('sender_exact_plan_signature_required')):
                    if not signed:
                        with self.assertRaisesRegex(sender.maker.Refusal,'signature_required'):
                            sender.run('apply',approved)
                        self.assertFalse(target.exists())
                        self.assertEqual(len(calls),1)
                        return
                    if ambiguous:
                        with self.assertRaises(OSError):
                            sender.run('apply',approved)
                        self.assertTrue((target/'new.intent.json').is_file())
                        self.assertFalse((target/'new.receipt.json').exists())
                    else:
                        result = sender.run('apply',approved)
                        self.assertEqual(result['receiptSha256'],sender.maker.sha((target/'new.receipt.json').read_bytes()))
                        self.assertFalse(result['financialAuthority'])
                    with self.assertRaisesRegex(sender.SourceRefusal,'prior_attempt'):
                        sender.run('apply',approved)
                    self.assertEqual(len(posts),1)

    def test_real_approval_signature_is_bound_to_exact_check_and_namespace(self):
        now = sender.END - 600
        commit = 'b'*40
        plan = {'schema':1,'kind':'derive-one-local-btc-xmr-stock-sender','operationId':sender.SETUP_ID,
                'source':commit,'externalInventorySha256':sender.INVENTORY_SHA256,
                'originalInventorySha256':sender.stock.BASELINE,'enginePid':4133888,'engineStartTicks':365262798,
                'observedAt':now,'validUntil':sender.END,'financialAuthority':False}
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp).resolve()
            key = path/'fixture'
            subprocess.run(['/usr/bin/ssh-keygen','-q','-t','ed25519','-N','','-f',str(key)], check=True)
            allowed = path/'allowed'
            allowed.write_bytes(b'smirk-release-owner ' + b' '.join(key.with_suffix('.pub').read_bytes().split()[:2]) + b'\n')
            sig = subprocess.run(['/usr/bin/ssh-keygen','-Y','sign','-f',str(key),'-n',sender.NAMESPACE,'-'],
                                 input=sender.maker.canonical(plan),capture_output=True,check=True).stdout
            encoded = base64.b64encode(sig).decode()
            with patch.object(sender,'fixed_source',return_value=commit),patch.object(sender,'SIGNERS',allowed), \
                 patch.object(sender,'SIGNERS_SHA256',sender.maker.sha(allowed.read_bytes())):
                sender.signed_scope(plan,encoded,now)
                with self.assertRaisesRegex(sender.SourceRefusal,'signature_required'):
                    sender.signed_scope(plan | {'observedAt':now-1},encoded,now)
                with self.assertRaisesRegex(sender.SourceRefusal,'approval_scope'):
                    sender.signed_scope(plan,encoded,sender.END)

    def test_single_public_sender_from_one_existing_discovery_identity(self):
        self.exercise()

    def test_unknown_write_never_replays(self):
        self.exercise(ambiguous=True)

    def test_signed_scope_precedes_auth_or_writes(self):
        self.exercise(signed=False)

    def test_modified_plan_stops_before_signature_or_wallet_reads(self):
        self.exercise(stale=True)


if __name__ == '__main__':
    unittest.main()
