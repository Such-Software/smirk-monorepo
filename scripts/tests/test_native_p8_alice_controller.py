"""Fundless fixed-purpose custody/FIFO boundaries. No profile, CLI, HTTP or wallet."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
def module(path,name):
    spec=importlib.util.spec_from_file_location(name,path);out=importlib.util.module_from_spec(spec)
    exec(compile(path.read_bytes(),str(path),'exec'),vars(out));return out
c=module(ROOT/'scripts/native-p8-alice-controller.py','p8_parent_test')
r=module(ROOT/'packages/e2e/scripts/native-ltc-recovery-password.py','p8_reader_test')
proof=module(ROOT/'packages/e2e/scripts/native-p8-machine-phase-a.py','p8_machine_phase_a_test')

class P8BoundaryTest(unittest.TestCase):
    def test_same_retained_fleet_green_receipt_requires_original_case_and_actual_named_status(self):
        fleet = proof.RETAINED_FLEET
        status = {'schema_version':1, 'target':'such-gitea/such-fleet', 'branch':'master', 'head':fleet,
                  'required_status_context':'Fleet gates / gates (pull_request)', 'status':'success', 'protected':True}
        line = 'PHASE A LOCAL GATE lane=covered_by_ci status_id=3'
        readback = {'localGate':line, 'protectedStatus':status}
        receipt = {'pairId':'ltc-wow', 'case32':proof.GREEN_CASE, 'fleetReadback':readback}
        self.assertTrue(proof.custody_status_verified(receipt, fleet))
        bob = {**receipt, 'pairId': 'btc-xmr', 'case32': proof.BOB_GREEN_CASE}
        self.assertTrue(proof.custody_status_verified(bob, fleet))
        current_bob = {**bob, 'case32': '9356bbb2956ec6903f0cd52866dbe826de0e1d7787a953d5025045b3b2816aa4'}
        self.assertTrue(proof.custody_status_verified(current_bob, fleet))
        self.assertFalse(proof.custody_status_verified({**current_bob, 'pairId': 'ltc-wow'}, fleet))
        self.assertFalse(proof.custody_status_verified({**current_bob, 'case32': current_bob['case32'][:-1] + '5'}, fleet))
        c8 = {**receipt, 'case32': proof.C8_GREEN_CASE}
        self.assertTrue(proof.custody_status_verified(c8, fleet))
        self.assertFalse(proof.custody_status_verified({**c8, 'pairId': 'btc-xmr'}, fleet))
        self.assertFalse(proof.custody_status_verified(c8, '1' * 40))
        wrong_status = {**readback, 'protectedStatus': {**status, 'status': 'pending'}}
        self.assertFalse(proof.custody_status_verified({**c8, 'fleetReadback': wrong_status}, fleet))
        minimum = {**receipt, 'case32': 'a2f6af9e177824ad7657fe289f73eeb56c9a7a15905e3d2c5cc4eb8ac4a4edaf'}
        self.assertTrue(proof.custody_status_verified(minimum, fleet))
        for drift in ({'pairId': 'btc-xmr'}, {'case32': minimum['case32'][:-1] + '0'},
                      {'fleetReadback': wrong_status}, {'fleetReadback': {**readback, 'localGate': 'covered_by_ci'}}):
            with self.subTest(minimum_change=drift):
                self.assertFalse(proof.custody_status_verified({**minimum, **drift}, fleet))
        self.assertFalse(proof.custody_status_verified(minimum, '1' * 40))
        self.assertFalse(proof.custody_status_verified({**bob, 'case32': proof.GREEN_CASE}, fleet))
        self.assertFalse(proof.custody_status_verified({**receipt, 'case32': proof.BOB_GREEN_CASE}, fleet))
        self.assertFalse(proof.custody_status_verified(bob, '1'*40))
        self.assertFalse(proof.custody_status_verified(receipt, '1'*40))
        for changes in ({'pairId':'btc-xmr'}, {'case32':'2'*64},
                        {'fleetReadback':{**readback,'localGate':line.replace('covered_by_ci','waived')}},
                        {'fleetReadback':{**readback,'localGate':line.replace('3','4')}}):
            with self.subTest(changes=changes):
                self.assertFalse(proof.custody_status_verified({**receipt,**changes}, fleet))
        for change in ({'schema_version':True},{'head':'1'*40},{'target':'Builds/smirk-monorepo'},
                       {'branch':'main'},{'protected':1},{'required_status_context':'other'},{'status':'pending'},{'extra':1}):
            altered = {**readback,'protectedStatus':{**status,**change}}
            with self.subTest(change=change):
                self.assertFalse(proof.custody_status_verified({**receipt,'fleetReadback':altered},fleet))

    def test_machine_source_receipt_binds_fresh_status_to_one_exact_review(self):
        record={'pins':{'sourceCommit40':'1'*40},'reviewSha256':'2'*64,
                'selection':{'pairId':'ltc-wow','case32':'3'*64}}
        fleet='4'*40
        now=100000
        value={'schema':1,'kind':'smirk-p8-deb-source-status-readback','target':'deb',
               'appSourceCommit':'1'*40,'fleetSourceCommit':fleet,'appReadback':(
                 'WAIVED target=such-gitea/smirk-monorepo branch=main commit='+'1'*40+
                 ' adapter=smirk_private_p8_qualification reason=campaign_required_status_disabled'
                 ' anchored=refs/remotes/such-gitea/main@'+'5'*40),
               'fleetReadback':proof.CUSTODY_PROOF,'observedAt':now-20,'runtimeActivation':False,
               'pairId':'ltc-wow','case32':'3'*64,'reviewSha256':'2'*64}
        def validate(candidate):
            return proof.validate_receipt(r,r.canonical(candidate)+b'\n',record,fleet,now)
        validate(value)
        bob={**record,'selection':{'pairId':'btc-xmr','case32':'6'*64}}
        bob_value={**value,'pairId':'btc-xmr','case32':'6'*64}
        proof.validate_receipt(r,r.canonical(bob_value)+b'\n',bob,fleet,now)
        self.assertEqual(c.MACHINE_RUNNERS['btc-xmr'].name,'bob-machine-runner.mjs')
        self.assertNotEqual(c.MACHINE_RUNNERS['btc-xmr'],c.MACHINE_RUNNERS['ltc-wow'])
        for changes in ({'observedAt':now-proof.MAX_AGE-1},{'observedAt':now+1},{'case32':'6'*64},
                        {'reviewSha256':'7'*64},{'runtimeActivation':True},{'pairId':'btc-xmr'},
                        {'fleetSourceCommit':'8'*40},{'appReadback':'WAIVED'},{'schema':True}):
            with self.subTest(changes=changes),self.assertRaises(proof.Refusal):
                validate({**value,**changes})

        with tempfile.TemporaryDirectory() as temporary:
            directory=Path(temporary).resolve()
            key=directory/'test-key'
            signers=directory/'signers'
            proof_path=directory/'review.json.source-status.json'
            subprocess.run(['/usr/bin/ssh-keygen','-q','-t','ed25519','-N','','-f',str(key)],check=True)
            signers.write_bytes(proof.SIGNER.encode()+b' '+(directory/'test-key.pub').read_bytes())
            signers.chmod(0o600)
            proof_path.write_bytes(r.canonical(value)+b'\n')
            proof_path.chmod(0o600)
            subprocess.run(['/usr/bin/ssh-keygen','-Y','sign','-q','-f',str(key),'-n',proof.NAMESPACE,
                            str(proof_path)],check=True)
            Path(str(proof_path)+'.sig').chmod(0o600)
            bound={**record,'reviewPath':str(directory/'review.json')}
            with patch.object(proof,'ALLOWED_SIGNERS',signers),patch.object(proof,'SIGNERS_SHA256',c.digest(signers.read_bytes())),patch.object(proof.time,'time',return_value=now):
                proof.verify_receipt(r,bound,fleet,directory)
                proof_path.write_bytes(r.canonical({**value,'observedAt':now-21})+b'\n')
                with self.assertRaises(proof.Refusal) as denied:
                    proof.verify_receipt(r,bound,fleet,directory)
                self.assertEqual(denied.exception.cause,'p8_machine_phase_a_signature')

    def test_null_closes_before_runtime_custody_or_process(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);(root/'scripts').mkdir()
            (root/'scripts/native-p8-alice-password-selection.json').write_bytes(b'null\n')
            with patch.object(c,'ROOT',root),patch.object(c,'load_support',side_effect=AssertionError('runtime opened')):
                with self.assertRaises(c.Refusal) as caught:c.main(['--run','--review','/public/missing','--expect-review','1'*64,'--pair','btc-xmr'])
                self.assertEqual(caught.exception.cause,'p8_password_source_closed')
        with patch.object(r,'read_owned',return_value=b'null'),patch.object(r,'_password_source_pins',side_effect=AssertionError('custody opened')):
            with self.assertRaises(r.Refusal):r.p8_local_binding(Path('/public/missing'),'1'*64,'btc-xmr')

    def test_two_source_entries_bind_pair_and_fixed_wallet_purpose(self):
        def entry(pair):return {'schema':1,'purpose':c.PURPOSE,'pairId':pair,'walletRole':r.P8_ROLES[pair],'profile':'/home/jw/Build/synthetic-'+pair+'/profile','ownerDirectory':'/home/jw/Build/synthetic-'+pair+'/owner','case32':('1' if pair=='ltc-wow' else '2')*64,'walletFingerprint':('3' if pair=='ltc-wow' else '5')*64,'extensionId':'a'*32,**{key:'4'*64 for key in ('nodeSha256','pythonSha256','readerSha256','consumerSha256','controllerSha256')},'profileIdentitySha256':('6' if pair=='ltc-wow' else '7')*64}
        table={'schema':2,'purpose':c.PURPOSE,'pairs':{pair:entry(pair)for pair in c.PAIRS}}
        def selected(pair):
            with patch.object(r,'read_owned',return_value=r.canonical(table)):return r.p8_selection(pair)
        self.assertNotEqual(selected('ltc-wow')['case32'],selected('btc-xmr')['case32'])
        for key,value in [('pairId','ltc-wow'),('purpose',r.STOCK_PURPOSE),('walletRole','alice'),('walletFingerprint','3'*64),('profileIdentitySha256','6'*64),('profile','/home/jw/Build/synthetic-ltc-wow/profile'),('ownerDirectory','/home/jw/Build/synthetic-ltc-wow/profile/nested')]:
            old=table['pairs']['btc-xmr'][key];table['pairs']['btc-xmr'][key]=value
            with self.assertRaises(r.Refusal):selected('btc-xmr')
            table['pairs']['btc-xmr'][key]=old
        table['pairs']['btc-xmr']=None
        with self.assertRaises(r.Refusal):selected('btc-xmr')

    def test_selected_wallet_password_read_is_finite_and_legacy_alice_stays_alice(self):
        from types import SimpleNamespace
        org='11111111-1111-1111-1111-111111111111';collection='22222222-2222-2222-2222-222222222222';item_id='33333333-3333-3333-3333-333333333333'
        row={'organizationId':org,'reviewedAdminIds':[],'collectionId':collection}
        selected=[]
        def target(call,spec,scope):
            selected.append(spec);return {'id':item_id,'revisionDate':'2026-11-18T00:00:00Z'}
        owner=SimpleNamespace(PURPOSES={role:{'title':'prod/apps/smirk/test-wallet-'+role,'collection':r.COLLECTION,'fields':('mnemonic','native_profile_password_v1')}for role in ('alice','bob')},observe_scope=lambda call,admins:{'organizationId':org,'aclQualified':True,'collection':{'name':r.COLLECTION,'organizationId':org,'id':collection}},guarded_scope=lambda *args:None,target_item=target,exact_item=lambda *args:{'mnemonic':'fundless-placeholder','native_profile_password_v1':'inert-placeholder'},public_fingerprint=lambda value:'4'*64,decode=r.decode)
        def call(args):
            self.assertTrue(r.allowed_cli(args,org,selected[-1]['metadata']['role'] if selected else 'bob'))
            return r.canonical({'id':item_id,'revisionDate':'2026-11-18T00:00:00Z'}) if args[:2]==['get','item'] else b'{}'
        password=r.read_wallet(owner,call,row,'4'*64,'bob')
        try:self.assertTrue(password);self.assertEqual(selected[-1]['title'],'prod/apps/smirk/test-wallet-bob');self.assertEqual(selected[-1]['metadata']['role'],'bob')
        finally:password[:]=b'\0'*len(password)
        password=r.read_alice(owner,call,row,'4'*64)
        try:self.assertTrue(password);self.assertEqual(selected[-1]['title'],r.TITLE);self.assertEqual(selected[-1]['metadata']['role'],'alice')
        finally:password[:]=b'\0'*len(password)
        for role in ('carol','__proto__','alice/../bob'):
            with self.assertRaises(r.Refusal):r.read_wallet(owner,lambda args:self.fail('unsupported role touched custody'),row,'4'*64,role)
        for role,other in [('alice','bob'),('bob','alice')]:
            self.assertFalse(r.allowed_cli(['list','items','--search','prod/apps/smirk/test-wallet-'+other,'--organizationid',org],org,role))

    def test_bob_requires_his_actual_retained_enrollment_row(self):
        value={'schema':1,'kind':'smirk-wallet-custody-result','state':'custody-verified','sourcePreserved':True,'secretValuesIncluded':False,'credentialDigestsIncluded':False,'liveIdsIncluded':False,'wallets':[{'role':'alice','state':'existing-verified'}]}
        raw=r.canonical(value)
        with patch.object(r,'read_owned',return_value=raw),patch.object(r,'ENROLLMENT_SHA256',r.digest(raw)):
            r.enrollment_binding()
            with self.assertRaises(r.Refusal):r.enrollment_binding('bob')
        value['wallets'].append({'role':'bob','state':'existing-verified'});raw=r.canonical(value)
        with patch.object(r,'read_owned',return_value=raw),patch.object(r,'ENROLLMENT_SHA256',r.digest(raw)):r.enrollment_binding('bob')

    def test_public_bridge_has_exact_case_order_and_bounded_facts(self):
        for sequence,method in enumerate(c.METHODS,1):
            request={'schema':1,'sequence':sequence,'method':method,'pairId':'btc-xmr','case32':'1'*64}
            if method=='accept':request['facts']={'native':'public'}
            self.assertEqual(c.bridge_request(request,sequence,'btc-xmr','1'*64),request)
            for field,value in [('pairId','ltc-wow'),('case32','2'*64),('sequence',True),('method','debug')]:
                bad=copy.deepcopy(request);bad[field]=value
                with self.assertRaises(c.Refusal):c.bridge_request(bad,sequence,'btc-xmr','1'*64)
        bad={'schema':1,'sequence':1,'method':'accept','pairId':'btc-xmr','case32':'1'*64,'facts':{'oversize':'x'*32768}}
        with self.assertRaises(c.Refusal):c.bridge_request(bad,1,'btc-xmr','1'*64)
        for value in [{'schema':1,'sequence':1,'ok':False,'cause':'raw private diagnostic'}, {'schema':1,'sequence':1,'ok':True,'value':{},'extra':'anything'}]:
            with self.assertRaises(c.Refusal):c.bridge_response(value,1)
        self.assertEqual(c.bridge_response({'schema':1,'sequence':1,'ok':False,'cause':'p8-refused'},1)['cause'],'p8-refused')

    def test_no_password_or_eof_before_both_groups_retire(self):
        terminal={'exit':0,'groupKnown':True,'groupRetired':True,'forced':False}
        for operator,wrapper,state in [(False,True,terminal),(True,False,terminal),(True,True,{**terminal,'groupKnown':False}),(True,True,{**terminal,'forced':True})]:
            read,write=os.pipe();os.set_blocking(read,False);frame=bytearray(struct.pack('>I',6)+b'inert!')
            try:
                with self.assertRaises(c.Refusal):c.deliver_after_retirement(frame,write,state,operator,wrapper,lambda:None)
                with self.assertRaises(BlockingIOError):os.read(read,1028)
            finally:os.close(write);os.close(read)
        read,write=os.pipe();frame=bytearray(struct.pack('>I',6)+b'inert!');expected=bytes(frame)
        try:
            c.deliver_after_retirement(frame,write,terminal,True,True,lambda:None)
            self.assertEqual(frame,bytearray(len(expected)));os.close(write);write=None
            self.assertEqual(os.read(read,1028),expected);self.assertEqual(os.read(read,1),b'')
        finally:
            if write is not None:os.close(write)
            os.close(read)

    def test_descriptor_remap_reaches_only_fixed_private_and_public_fds(self):
        # Real exec with inert bytes proves FD3 password framing and FD4 duplex wiring.
        read,write=os.pipe();parent,child=socket.socketpair()
        program="import os,json;assert os.read(3,64)==b'inert-frame';os.write(4,b'public-ready');assert os.read(4,64)==b'public-reply';print(json.dumps({'ok':True}))"
        process=None
        try:
            process=subprocess.Popen([sys.executable,'-I','-B','-c',c.FD_EXEC,str(read),str(child.fileno()),sys.executable,'-I','-B','-c',program],pass_fds=(read,child.fileno()),stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
            os.close(read);read=None;child.close();os.write(write,b'inert-frame');os.close(write);write=None
            self.assertEqual(parent.recv(64),b'public-ready');parent.sendall(b'public-reply');out,err=process.communicate(timeout=5)
            self.assertEqual(process.returncode,0);self.assertEqual(json.loads(out),{'ok':True});self.assertEqual(err,b'')
        finally:
            for fd in (read,write):
                if fd is not None:os.close(fd)
            parent.close();child.close()
            if process is not None and process.poll()is None:process.kill();process.wait()

    def test_failed_protected_app_admission_prevents_node_and_private_resources(self):
        from types import SimpleNamespace
        seen=[];sentinel=c.Refusal('p8_protected_source_refused')
        reader=SimpleNamespace(STOCK_FLEET=Path('/public/fleet'))
        record={'pins':{'sourceCommit40':'1'*40},'selection':{'case32':'2'*64},'cli':{'selection':'public-fixed-cli'}}
        review={'case32':'2'*64,'mode':'assess'}
        def preflight(argv,env,seconds):
            seen.append(argv)
            if Path(argv[0]).name=='verify-protected-green-ssh.sh':
                self.assertEqual(argv[0],'/public/qualification/scripts/verify-protected-green-ssh.sh')
                self.assertEqual(argv[argv.index('--commit')+1],record['pins']['sourceCommit40'])
                self.assertEqual(argv[argv.index('--source-repo')+1],str(c.ROOT))
                self.assertEqual(argv[argv.index('--target')+1],'such-gitea/smirk-monorepo')
                self.assertEqual(argv[argv.index('--campaign-release-adapter')+1],'smirk_private_p8_qualification')
                raise sentinel
        helper=SimpleNamespace(clean_environment=lambda **kwargs:{'fixed':'public'},preflight=preflight)
        with patch.dict(c.os.environ,{},clear=True),patch.object(c,'load_support',return_value=helper),patch.object(c,'qualification_fleet',return_value=Path('/public/qualification')),patch.object(c,'bind',return_value=(None,None,record,review)),patch.object(c,'node_check',side_effect=AssertionError('Node started')),patch.object(c,'run_directory',side_effect=AssertionError('private directory opened')),patch.object(c.sys,'stdin',SimpleNamespace(isatty=lambda:False)):
            with self.assertRaises(c.Refusal)as caught:c.execute(reader,Path('/public/review'),'3'*64,'btc-xmr')
        self.assertIs(caught.exception,sentinel)
        self.assertIn('--check-available',seen[0]);self.assertIn('--existing-account-only',seen[0])
        self.assertEqual([Path(argv[0]).name for argv in seen],['vaultwarden-ops-session.sh','verify-protected-green-ssh.sh'])

    def test_custody_preflight_uses_reviewed_qualification_checkout(self):
        from types import SimpleNamespace
        seen=[]
        reader=SimpleNamespace(STOCK_FLEET=Path('/public/credential-owner'))
        fleet=Path('/public/qualification')
        temp=Path('/public/qualification-tmp')
        helper=SimpleNamespace(clean_environment=lambda **kwargs:{},preflight=lambda argv,env,seconds:seen.append((argv,env)),PHASE_A='fixed named gate')
        record={'pins':{'sourceCommit40':'1'*40},'cli':{'selection':'public-fixed-cli'}}
        with patch.dict(c.os.environ,{},clear=True),patch.object(c,'load_support',return_value=helper),patch.object(c,'qualification_fleet',return_value=fleet),patch.object(c,'qualification_tmp',return_value=temp):
            c.phase_a(reader,record)
        self.assertEqual(seen[0][0][0],str(reader.STOCK_FLEET/'scripts/vaultwarden-ops-session.sh'))
        self.assertEqual(seen[1][0][0],str(fleet/'scripts/verify-protected-green-ssh.sh'))
        self.assertEqual(seen[2][0][-2:],[str(fleet),c.QUALIFICATION_FLEET_COMMIT])
        self.assertIn(helper.PHASE_A,seen[2][0])
        self.assertNotIn('TMPDIR',seen[0][1])
        self.assertNotIn('TMPDIR',seen[1][1])
        self.assertEqual(seen[2][1]['TMPDIR'],str(temp))

    def test_qualification_tmp_requires_private_physical_directory(self):
        from tempfile import TemporaryDirectory
        with TemporaryDirectory() as root:
            temp=Path(root).resolve()/'private'
            temp.mkdir(mode=0o700)
            with patch.object(c,'QUALIFICATION_TMP',temp):
                self.assertEqual(c.qualification_tmp(),temp)
                temp.chmod(0o777)
                with self.assertRaises(c.Refusal):
                    c.qualification_tmp()
                temp.chmod(0o700)
            link=temp.parent/'link'
            link.symlink_to(temp,target_is_directory=True)
            with patch.object(c,'QUALIFICATION_TMP',link),self.assertRaises(c.Refusal):
                c.qualification_tmp()

    def test_failed_node_check_precedes_run_directory_or_password_session(self):
        from types import SimpleNamespace
        events=[];sentinel=c.Refusal('p8-source-closed')
        record={'pins':{'sourceCommit40':'1'*40},'selection':{'case32':'2'*64}}
        review={'case32':'2'*64,'mode':'assess'}
        def check(*args):events.append('node-check');raise sentinel
        with patch.object(c,'load_support',return_value=SimpleNamespace()),patch.object(c,'bind',return_value=(None,None,record,review)),patch.object(c,'phase_a',side_effect=lambda *args:events.append('gate')),patch.object(c,'node_check',side_effect=check),patch.object(c,'run_directory',side_effect=AssertionError('run directory opened')),patch.object(c.sys,'stdin',SimpleNamespace(isatty=lambda:False)):
            with self.assertRaises(c.Refusal)as caught:c.execute(None,Path('/public/review'),'3'*64,'btc-xmr')
        self.assertIs(caught.exception,sentinel);self.assertEqual(events,['gate','node-check'])

    def test_node_check_decodes_and_retires_successful_readonly_child(self):
        from types import SimpleNamespace
        h=c.load_support()
        case='2'*64
        record={'schema':1,'kind':'private-p8-readonly-assessment-result','case32':case,
                'pairId':'ltc-wow','ok':True,'cause':'none','financialAuthority':False}
        calls=[]
        def retire():
            calls.append('retired')
            return {'exit':0,'groupKnown':True,'groupRetired':True,'forced':False}
        child=SimpleNamespace(
            buffers={'out':bytearray(json.dumps(record).encode()+b'\n'),'err':bytearray()},
            wait=lambda deadline:0,retire=retire,
        )
        with patch.object(h,'Child',return_value=child):
            c.node_check(Path('/public/review'),'3'*64,'ltc-wow',case,'assess')
        self.assertEqual(calls,['retired'])

    def test_node_binding_is_separate_from_fixed_live_mode(self):
        args=c.node_command(Path('/public/review'),'1'*64,'btc-xmr')
        self.assertEqual(args[2],'--run');self.assertNotIn('--password-fd',args);self.assertNotIn('--stock-read',args)
        result={'schema':1,'kind':'private-p8-live-result','pairId':'btc-xmr','case32':'1'*64,'ok':True,'cause':'none','financialAuthority':False}
        self.assertTrue(c.terminal_result(result,'btc-xmr','1'*64)['ok'])
        assessment={**result,'kind':'private-p8-readonly-assessment-result'}
        self.assertTrue(c.terminal_result(assessment,'btc-xmr','1'*64,'assess')['ok'])
        with self.assertRaises(c.Refusal):c.terminal_result(assessment,'btc-xmr','1'*64,'run')
        self.assertEqual(c.terminal_result({**result,'ok':False,'cause':'p8-source-closed'},'btc-xmr','1'*64)['cause'],'p8-source-closed')
        self.assertEqual(c.bridge_response({'schema':1,'sequence':1,'ok':False,'cause':'p8-stock-owner-unknown'},1)['cause'],'p8-stock-owner-unknown')
        for field,value in [('financialAuthority',True),('pairId','ltc-wow'),('cause','p8-unknown')]:
            bad={**result,field:value}
            with self.assertRaises(c.Refusal):c.terminal_result(bad,'btc-xmr','1'*64)

if __name__=='__main__':unittest.main()
