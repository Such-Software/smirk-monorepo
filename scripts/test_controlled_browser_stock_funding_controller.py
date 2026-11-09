"""Actual local pipes/groups with public synthetic input, never Vault or wallet access."""
import contextlib
import io
import importlib.util
import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import time
import types
import unittest
from unittest.mock import patch

PATH = Path(__file__).with_name('controlled-browser-stock-funding-controller.py')
spec = importlib.util.spec_from_file_location('controlled_mac_assessment_test', PATH)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
SOURCE = 'a' * 40
REVIEW = 'b' * 64
PHRASE = b'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
FRAME = struct.pack('>I', len(PHRASE)) + PHRASE


def ready():
    return {'schema': 1, 'kind': 'controlled-stock-funding-owner-ready', 'mode': 'readonly-assessment',
            'purpose': m.PURPOSE, 'sourceCommit': SOURCE, 'reviewSha256': REVIEW,
            'privateFrame': 'be32-utf8-mnemonic-v1', 'financialAuthority': False}


def result():
    return {'schema': 1, 'kind': 'controlled-stock-funding-owner-result', 'mode': 'readonly-assessment',
            'purpose': m.PURPOSE, 'sourceCommit': SOURCE, 'reviewSha256': REVIEW,
            'ok': True, 'cause': 'none', 'resultPath': '/tmp/assessment.json',
            'resultSha256': 'c' * 64, 'fundingAuthority': False,
            'privateInputDropped': True, 'privateProcessExitRequired': True}


class ControllerTests(unittest.TestCase):
    def setUp(self): m.CANCELED = False

    def test_null_source_refuses_before_args_source_tools_or_private_reads(self):
        with tempfile.TemporaryDirectory() as directory:
            selection = Path(directory) / 'selection.json'
            selection.write_text('null\n')
            for argv in ([], ['--assess'], ['--private-reader']):
                with patch.object(m, 'SELECTION_PATH', selection), \
                        patch.object(m, 'load_reader', side_effect=AssertionError('reader acquired')):
                    with self.assertRaises(m.Refusal) as caught: m.main(argv)
                    self.assertEqual(caught.exception.cause, 'source_closed')

    def test_actual_main_boundary_never_reports_a_refused_assessment_complete(self):
        for ok in (True, False):
            outcome = dict(result(), ok=ok, cause='none' if ok else 'assessment_wallet_identity')
            output = io.StringIO()
            with patch.object(m, 'selected', return_value={'purpose': m.PURPOSE}), patch.object(m, 'load_reader', return_value=object()), \
                    patch.object(m, 'execute', return_value=outcome), contextlib.redirect_stdout(output):
                if ok:
                    m.main(['--assess', '--run-id', 'a' * 32])
                    self.assertEqual(json.loads(output.getvalue())['state'], 'readonly-assessment-complete')
                else:
                    with self.assertRaises(m.Refusal) as caught: m.main(['--assess', '--run-id', 'a' * 32])
                    self.assertEqual(caught.exception.cause, 'assessment_wallet_identity')
                    self.assertEqual(output.getvalue(), '')

    def test_child_setup_failure_retires_the_actual_started_process_and_group(self):
        children=[]
        popen=m.subprocess.Popen
        def capture(*args, **kwargs):
            child=popen(*args, **kwargs);children.append(child);return child
        with patch.object(m.subprocess, 'Popen', side_effect=capture), \
                patch.object(m.selectors, 'DefaultSelector', side_effect=OSError('public synthetic selector fault')):
            with self.assertRaises(m.Refusal) as caught:
                m.Child([sys.executable, '-I', '-B', '-c', 'import time;time.sleep(30)'], m.clean_environment())
            self.assertEqual(caught.exception.cause, 'child_setup_refused')
        self.assertIsNotNone(children[0].poll())
        with self.assertRaises(ProcessLookupError): os.killpg(children[0].pid, 0)

    def test_actual_named_gate_receives_fixed_commit_not_an_interpreter_path(self):
        with tempfile.TemporaryDirectory() as directory:
            fleet = Path(directory)
            (fleet/'scripts/lib').mkdir(parents=True)
            script = fleet/'scripts/lib/reviewed-production-preflight.sh'
            script.write_text('such_fleet_run_reviewed_smirk_test_wallet_custody_phase_a() { printf \'%s\\n\' \"$@\"; }\n')
            reader = types.SimpleNamespace(FLEET=fleet, FLEET_COMMIT='8f7e42b1ab411548635a3b3c2fb35235a828f40a')
            observed = m.subprocess.check_output(m.phase_a_command(reader), env=m.clean_environment(), text=True).splitlines()
            self.assertEqual(observed[-1], reader.FLEET_COMMIT)
            self.assertNotIn(str(m.PYTHON), observed)
            self.assertIn(str(fleet/'scripts/enroll-smirk-test-wallet-custody.py'), observed)

    def test_clean_environment_discards_session_preloads_and_ssh_by_default(self):
        with patch.dict(os.environ, {'BW_SESSION': 'public-synthetic-session', 'NODE_OPTIONS': '--import bogus',
                'PYTHONPATH': '/tmp/bogus', 'SSH_AUTH_SOCK': '/tmp/public-synthetic-agent'}, clear=True):
            env = m.clean_environment()
            self.assertFalse(any(key in env for key in ('BW_SESSION','NODE_OPTIONS','PYTHONPATH','SSH_AUTH_SOCK')))
            self.assertEqual(env['PATH'].split(':')[:2], [str(m.NODE.parent), str(m.PYTHON.parent)])
            self.assertEqual(m.clean_environment(include_go=True)['PATH'].split(':')[0], str(m.GO.parent))
            self.assertEqual(m.clean_environment(include_ssh=True)['SSH_AUTH_SOCK'], '/tmp/public-synthetic-agent')

    def test_ready_binds_exact_purpose_source_review_mode_and_no_extra_fields(self):
        m.ready_matches(ready(), SOURCE, REVIEW)
        for key, value in [('purpose', 'mac-alice-funding-outbox-key'), ('schema', True),
                ('sourceCommit', 'd' * 40), ('reviewSha256', 'e' * 64), ('financialAuthority', True),
                ('financialAuthority',0), ('privateFrame', 'json-seed'), ('extra', 'unexpected')]:
            with self.subTest(key=key), self.assertRaises(m.Refusal):
                m.ready_matches(dict(ready(), **{key:value}), SOURCE, REVIEW)

    def test_result_binds_only_public_output_and_requires_drop_and_process_exit(self):
        m.result_matches(result(), SOURCE, REVIEW, Path('/tmp/assessment.json'))
        bads = [('purpose','mac-alice-funding-outbox-key'), ('fundingAuthority',True),
                ('privateInputDropped',False), ('privateProcessExitRequired',False),
                ('resultPath','/tmp/foreign.json'), ('resultSha256','bad'), ('schema',True), ('extra','untyped')]
        for key,value in bads:
            with self.subTest(key=key), self.assertRaises(m.Refusal):
                m.result_matches(dict(result(), **{key:value}), SOURCE, REVIEW, Path('/tmp/assessment.json'))
        refusal = dict(result(), ok=False, cause='assessment_wallet_identity', resultPath=None, resultSha256=None)
        m.result_matches(refusal, SOURCE, REVIEW, Path('/tmp/assessment.json'))
        m.result_matches(dict(refusal, cause='assessment_http_401'), SOURCE, REVIEW, Path('/tmp/assessment.json'))
        with self.assertRaises(m.Refusal):
            m.result_matches(dict(refusal,cause='raw CLI error'),SOURCE,REVIEW,Path('/tmp/assessment.json'))

    def test_financial_result_requires_public_unique_bound_reports_and_no_settlement_claim(self):
        value = result()
        del value['fundingAuthority']
        value.update(mode='funding', purpose=m.FUNDING_PURPOSE, financialAuthority=False,
                     reports=[{'operationId': 'd' * 64, 'status': 'submitted_unconfirmed', 'txid': 'e' * 64}],
                     settlementVerified=False)
        m.result_matches(value, SOURCE, REVIEW, Path('/tmp/assessment.json'), m.FUNDING_PURPOSE, ['d' * 64])
        for changed in (dict(value, reports=[]),
                        dict(value,reports=[dict(value['reports'][0],status='refused_or_unknown')]),
                        dict(value, settlementVerified=True), dict(value, reports=value['reports'] * 2),
                        dict(value, reports=[dict(value['reports'][0], txid=None)]),
                        dict(value, reports=[dict(value['reports'][0], privateKey='forbidden')])):
            with self.assertRaises(m.Refusal):
                m.result_matches(changed, SOURCE, REVIEW, Path('/tmp/assessment.json'), m.FUNDING_PURPOSE, ['d' * 64])

    def test_artifact_agrees_with_envelope_and_every_review_binding(self):
        value={'schema':1,'kind':'controlled-stock-funding-result','sourceCommit':SOURCE,
               'reviewSha256':REVIEW,'publicReviewSha256':'d'*64,'inputAssessmentSha256':'e'*64,
               'ok':True,'cause':'none','reports':[{'operationId':'campaign:ltc-1','status':'submitted_unconfirmed','txid':'f'*64}],
               'settlementVerified':False,'financialAuthority':False}
        reader=types.SimpleNamespace(decode=json.loads)
        review={'publicReviewSha256':'d'*64,'inputAssessmentSha256':'e'*64}
        m.artifact_matches(reader,json.dumps(value).encode(),value,SOURCE,REVIEW,review)
        for field,bad in [('publicReviewSha256','0'*64),('inputAssessmentSha256','0'*64),
                          ('sourceCommit','0'*40),('reports',[]),('schema',True),('ok',1),('financialAuthority',0),('settlementVerified',True)]:
            with self.assertRaises(m.Refusal):
                m.artifact_matches(reader,json.dumps(dict(value,**{field:bad})).encode(),value,SOURCE,REVIEW,review)
        envelope=result();del envelope['fundingAuthority']
        envelope.update(mode='funding',purpose=m.FUNDING_PURPOSE,financialAuthority=False,
                        reports=value['reports'],settlementVerified=False)
        m.result_matches(envelope,SOURCE,REVIEW,Path('/tmp/assessment.json'),m.FUNDING_PURPOSE,['campaign:ltc-1'])
        for ids in (['wrong-id'],['campaign:ltc-1','campaign:ltc-2'],[]):
            with self.assertRaises(m.Refusal):
                m.result_matches(envelope,SOURCE,REVIEW,Path('/tmp/assessment.json'),m.FUNDING_PURPOSE,ids)

    def test_remote_prompt_progress_binds_source_review_and_dropped_input(self):
        review = {'remoteReviewSha256': 'f' * 64,
                  'remoteSourceDirectory': '/home/jw/src/reviewed-source',
                  'remoteReviewPath': '/home/jw/Build/reviewed-operation/review.json'}
        value = {'schema':1,'kind':'controlled-stock-funding-owner-progress','mode':'funding',
                 'purpose':m.FUNDING_PURPOSE,'sourceCommit':SOURCE,'reviewSha256':REVIEW,
                 'stage':'remote-password-required','remoteReviewSha256':'f'*64,
                 'privateInputDropped':True,'financialAuthority':False}
        m.progress_matches(value, SOURCE, REVIEW, review)
        for field, bad in [('privateInputDropped',False),('remoteReviewSha256','e'*64),
                           ('command','arbitrary'),('schema',True),('financialAuthority',0),('privateInputDropped',1)]:
            with self.assertRaises(m.Refusal): m.progress_matches(dict(value, **{field:bad}), SOURCE, REVIEW, review)
        command=m.remote_unlock_command(review)
        self.assertIn('--unlock-local',command)
        self.assertIn('-F /dev/null',command)
        self.assertIn('-oProxyCommand=none',command)
        self.assertIn('-oPermitLocalCommand=no',command)
        self.assertIn('-oIdentitiesOnly=yes',command)
        self.assertIn('jw@10.42.3.10',command)
        for field,bad in [('remoteSourceDirectory','/tmp/foreign'),
                          ('remoteReviewPath','/home/jw/Build/../other.json'),
                          ('remoteSourceDirectory','/home/jw/src/$(printf bad)')]:
            with self.assertRaises(m.Refusal): m.remote_unlock_command(dict(review,**{field:bad}))

    def test_financial_local_refusal_does_not_request_a_remote_password(self):
        value={'schema':1,'kind':'controlled-stock-funding-owner-result','ok':False,'cause':'funding_inventory_changed'}
        script='import json;print(json.dumps('+repr(value)+'))'
        child=m.Child([sys.executable,'-I','-B','-c',script],m.clean_environment())
        try:
            output=io.StringIO()
            with contextlib.redirect_stdout(output):
                got=m.await_owner_result(child,{'purpose':m.FUNDING_PURPOSE,'assessmentReviewSha256':REVIEW},
                    {'sourceCommit40':SOURCE},{'maxRunMs':1000})
            self.assertEqual(got,value)
            self.assertEqual(output.getvalue(),'')
            self.assertEqual(child.wait(5),0)
        finally:child.retire()

    def preflight_failure(self):
        value = result()
        del value['fundingAuthority']
        value.update(mode='funding', purpose=m.FUNDING_PURPOSE, financialAuthority=False,
                     ok=False, cause='funding_remote_preflight_refused', resultPath=None,
                     resultSha256=None, reports=[], settlementVerified=False)
        return value

    def public_child(self, stdout='', stderr='', code=1):
        return m.Child([sys.executable, '-I', '-B', '-c',
            'import sys;sys.stdout.write(' + repr(stdout) + ');sys.stderr.write(' + repr(stderr)
            + ');raise SystemExit(' + str(code) + ')'], m.clean_environment(), input_pipe=True)

    def test_pre_ready_typed_failure_and_cli_failure_preserve_only_fixed_cause(self):
        for channel in ('stdout', 'stderr'):
            with self.subTest(channel=channel):
                value = self.preflight_failure() if channel == 'stdout' else {
                    'ok': False, 'cause': 'funding_source_closed', 'financialAuthority': False}
                child = self.public_child(**{channel: json.dumps(value) + '\n'})
                try:
                    found = m.await_owner_ready(child,
                        {'purpose': m.FUNDING_PURPOSE, 'assessmentReviewSha256': REVIEW},
                        {'sourceCommit40': SOURCE}, {'out': '/tmp/assessment'}, ['operation-1'])
                    self.assertEqual(found['cause'], value['cause'])
                    self.assertEqual(child.process.returncode, 1)
                    self.assertTrue(child.group_gone())
                    self.assertFalse(child.buffers['out'] or child.buffers['err'])
                finally: terminal = child.retire()
                self.assertFalse(terminal['forced'])
                self.assertTrue(terminal['groupRetired'])

    def test_pre_ready_rejects_foreign_success_extra_raw_duplicate_and_exit_mismatch(self):
        failure = self.preflight_failure()
        cli = {'ok': False, 'cause': 'funding_source_closed', 'financialAuthority': False}
        cases = [(json.dumps(dict(failure, **change)) + '\n', '', 1) for change in (
            {'sourceCommit': 'f' * 40}, {'reviewSha256': 'f' * 64}, {'purpose': m.PURPOSE},
            {'extra': 'provider text'}, {'ok': True}, {'cause': 'raw provider text'},
            {'reports': [{'operationId': 'operation-1', 'status': 'refused_or_unknown', 'txid': None}]})]
        cases += [(json.dumps(failure) + '\n', '', 0),
                  (json.dumps(failure) + '\n', 'provider diagnostic\n', 1),
                  (json.dumps(failure) + '\n{}\n', '', 1),
                  ('', json.dumps(cli) + '\n', 0),
                  ('', json.dumps(dict(cli, extra='provider text')) + '\n', 1),
                  ('', json.dumps(dict(cli, cause='raw provider text')) + '\n', 1),
                  ('', json.dumps(dict(cli, financialAuthority=0)) + '\n', 1),
                  ('', json.dumps(dict(cli, ok=True)) + '\n', 1),
                  ('', 'raw provider error\n', 1),
                  ('', '{"ok":false,"ok":false,"cause":"funding_source_closed","financialAuthority":false}\n', 1),
                  ('', json.dumps(cli) + '\n{}\n', 1)]
        for stdout, stderr, code in cases:
            with self.subTest(stdout=stdout[:40], stderr=stderr[:40], code=code):
                child = self.public_child(stdout, stderr, code)
                try:
                    with self.assertRaises(m.Refusal):
                        m.await_owner_ready(child,
                            {'purpose': m.FUNDING_PURPOSE, 'assessmentReviewSha256': REVIEW},
                            {'sourceCommit40': SOURCE}, {'out': '/tmp/assessment'}, ['operation-1'])
                    child.wait(5)
                finally: child.retire()

    def test_pre_ready_ready_path_preserves_both_modes_without_private_input(self):
        for purpose in (m.PURPOSE, m.FUNDING_PURPOSE):
            value = dict(ready(), purpose=purpose,
                mode='funding' if purpose == m.FUNDING_PURPOSE else 'readonly-assessment')
            script = 'import sys;print(' + repr(json.dumps(value)) + ',flush=True);sys.stdin.buffer.read()'
            child = m.Child([sys.executable, '-I', '-B', '-c', script], m.clean_environment(), input_pipe=True)
            try:
                self.assertIsNone(m.await_owner_ready(child,
                    {'purpose': purpose, 'assessmentReviewSha256': REVIEW},
                    {'sourceCommit40': SOURCE}, {'out': '/tmp/result'}, ['operation-1']))
                self.assertIsNone(child.process.poll())
                child.process.stdin.close()
                self.assertEqual(child.wait(5), 0)
            finally: child.retire()

    def test_pre_ready_failure_with_retained_descendant_never_qualifies_natural_retirement(self):
        value = self.preflight_failure()
        script = ('import subprocess,sys;subprocess.Popen([sys.executable,"-I","-B","-c",'
            '"import time;time.sleep(10)"],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,'
            'stderr=subprocess.DEVNULL);print(' + repr(json.dumps(value)) + ');raise SystemExit(1)')
        child = m.Child([sys.executable, '-I', '-B', '-c', script], m.clean_environment(), input_pipe=True)
        try:
            with self.assertRaises(m.Refusal) as caught:
                m.await_owner_ready(child,
                    {'purpose': m.FUNDING_PURPOSE, 'assessmentReviewSha256': REVIEW},
                    {'sourceCommit40': SOURCE}, {'out': '/tmp/result'}, ['operation-1'])
            self.assertEqual(caught.exception.cause, 'child_group_retained')
        finally: terminal = child.retire()
        self.assertTrue(terminal['forced'])
        self.assertTrue(terminal['groupRetired'])

    def test_actual_execute_pre_ready_refusal_never_acquires_private_reader(self):
        for channel in ('stdout', 'stderr'):
            with tempfile.TemporaryDirectory() as directory:
                base = Path(directory).resolve()
                (base / 'runs').mkdir()
                run = base / 'runs' / 'synthetic'
                choice = {'purpose': m.FUNDING_PURPOSE, 'reviewId': 'a' * 32,
                          'assessmentReviewSha256': REVIEW}
                row = {'purpose': m.FUNDING_PURPOSE, 'runDirectory': str(run)}
                record = {'sourceCommit40': SOURCE, 'cli': {'selection': 'public-test'}}
                reader = types.SimpleNamespace(BASE=base, FLEET=base, FLEET_COMMIT=SOURCE,
                    FLEET_FILES={}, git=lambda _root, *args: (SOURCE+'\n').encode() if args[0]=='rev-parse' else b'',
                    read_owned=lambda *args, **kwargs: b'', review_path=lambda _id: base/'review.json',
                    private_path=lambda _path: None, wipe=lambda raw: raw.clear())
                value = self.preflight_failure() if channel == 'stdout' else {
                    'ok': False, 'cause': 'funding_source_closed', 'financialAuthority': False}
                child = self.public_child(**{channel: json.dumps(value)+'\n'})
                try:
                    with patch.object(m, 'source_preflight', return_value=(row, record, {'out': '/tmp/result'})), \
                            patch.object(m.sys.stdin, 'isatty', return_value=True), \
                            patch.object(m.sys.stderr, 'isatty', return_value=True), \
                            patch.object(m, 'preflight_child'), patch.object(m, 'public_operations', return_value=['operation-1']), \
                            patch.object(m, 'revalidate_delivery') as revalidate, \
                            patch.object(m, 'Child', return_value=child), \
                            patch.object(m, 'read_frame', side_effect=AssertionError('private reader started')) as private:
                        with self.assertRaises(m.Refusal) as caught: m.execute(reader, choice)
                        self.assertEqual(caught.exception.cause, value['cause'])
                        revalidate.assert_called_once_with(reader, choice, row, record)
                        private.assert_not_called()
                    saved = json.loads((run/'owner-preflight-refusal.json').read_bytes())
                    self.assertEqual(saved['sourceCommit'], SOURCE)
                    self.assertEqual(saved['reviewSha256'], REVIEW)
                    self.assertEqual(saved['purpose'], m.FUNDING_PURPOSE)
                    self.assertEqual(saved['cause'], value['cause'])
                    self.assertFalse(saved['privateReaderStarted'] or saved['privateInputDelivered'] or saved['financialAuthority'])
                    self.assertTrue(saved['consumer']['groupRetired'])
                    self.assertEqual(saved['consumer']['exit'], 1)
                    self.assertFalse(saved['consumer']['forced'])
                    self.assertFalse((run/'reader-launch.json').exists())
                finally:
                    if child.process.poll() is None: child.retire()

    def test_source_run_selection_is_finite_unique_and_mode_bound(self):
        choice={'schema':1,'purpose':m.FUNDING_PURPOSE,'reviewId':'a'*32,
                'readerReviewSha256':'b'*64,'assessmentReviewSha256':'c'*64,
                'nodeSha256':'d'*64,'pythonSha256':'e'*64}
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'selection.json'
            path.write_text(json.dumps({'schema':1,'operations':[choice]}))
            with patch.object(m,'SELECTION_PATH',path):
                self.assertEqual(m.selected('a'*32),choice)
                for invalid in (None,'b'*32,'../run'):
                    with self.assertRaises(m.Refusal):m.selected(invalid)
                path.write_text(json.dumps({'schema':1,'operations':[choice,choice]}))
                with self.assertRaises(m.Refusal):m.selected('a'*32)
        with patch.object(m,'selected',return_value=choice),patch.object(m,'load_reader',side_effect=AssertionError('loaded')):
            with self.assertRaises(m.Refusal):m.main(['--assess','--run-id','a'*32])

    def test_group_absence_uncertainty_and_reappearance_never_regain_signaling(self):
        values=iter([True,False,True])
        observer=m.GroupObservation(lambda:next(values))
        self.assertTrue(observer.observe()['maySignal'])
        self.assertFalse(observer.observe()['present'])
        self.assertFalse(observer.observe()['known'])
        unknown=m.GroupObservation(lambda: (_ for _ in ()).throw(PermissionError()))
        self.assertFalse(unknown.observe()['maySignal'])
        unknown.probe=lambda:True
        self.assertFalse(unknown.observe()['known'])

    def test_real_fast_public_child_line_survives_terminal_and_retires_normally(self):
        child=m.Child([sys.executable,'-I','-B','-c','import sys;sys.stdout.write(\'{"schema":1}\\n\')'],m.clean_environment())
        try:
            time.sleep(.1)
            self.assertEqual(m.public_line(child,time.monotonic()+5),{'schema':1})
            self.assertEqual(child.wait(5),0)
        finally: terminal=child.retire()
        self.assertTrue(terminal['groupRetired'])
        self.assertFalse(terminal['forced'])

    def test_duplicate_or_overbound_public_fields_refuse_without_emission(self):
        for body in ('{"schema":1,"schema":2}\n', 'x'*4097):
            child=m.Child([sys.executable,'-I','-B','-c','import sys;sys.stdout.write('+repr(body)+')'],m.clean_environment())
            try:
                with self.assertRaises(m.Refusal): m.public_line(child,time.monotonic()+5)
                child.wait(5)
            finally: child.retire()

    def test_real_private_stdin_delivers_exact_frame_and_closes_before_result(self):
        script='import sys,struct,json; raw=sys.stdin.buffer.read(1029); assert raw == '+repr(FRAME)+'; print(json.dumps({"received":True}))'
        child=m.Child([sys.executable,'-I','-B','-c',script],m.clean_environment(),input_pipe=True)
        try:
            m.deliver(child,bytearray(FRAME))
            self.assertEqual(m.public_line(child,time.monotonic()+5),{'received':True})
            self.assertEqual(child.wait(5),0)
        finally: terminal=child.retire()
        self.assertTrue(terminal['groupRetired'])
        self.assertFalse(terminal['forced'])

    def test_cancellation_never_delivers_private_input(self):
        child=m.Child([sys.executable,'-I','-B','-c','import sys;sys.stdin.buffer.read()'],m.clean_environment(),input_pipe=True)
        try:
            m.CANCELED=True
            with self.assertRaises(m.Refusal): m.deliver(child,bytearray(FRAME))
            self.assertIsNone(child.process.poll())
        finally:
            m.CANCELED=False
            child.process.stdin.close()
            child.wait(5)
            child.retire()

    def test_actual_fifo_is_held_until_normal_wrapper_exit_and_failed_lock_refuses(self):
        reader_path=PATH.with_name('mac-alice-outbox-custody.py')
        spec=importlib.util.spec_from_file_location('modeled_reader_for_parent_test',reader_path)
        reader=importlib.util.module_from_spec(spec);spec.loader.exec_module(reader)
        with tempfile.TemporaryDirectory() as directory:
            base=Path(directory).resolve()
            for code in (0,1):
                run=base/str(code);run.mkdir(mode=0o700)
                row={'runDirectory':str(run),'purpose':m.PURPOSE,'reviewId':'a'*32}
                record={'sourceCommit40':SOURCE,'reviewSha256':REVIEW}
                original=m.Child
                children=[]
                def actual_wrapper(_argv,env,**kwargs):
                    script='import os,time; p='+repr(str(run/'alice-mnemonic.fifo'))+'; fd=os.open(p,os.O_WRONLY|os.O_NONBLOCK);os.write(fd,'+repr(FRAME)+');os.close(fd);time.sleep(.05);raise SystemExit('+str(code)+')'
                    child=original([sys.executable,'-I','-B','-c',script],env,**kwargs)
                    children.append(child)
                    return child
                consumer=types.SimpleNamespace(process=types.SimpleNamespace(poll=lambda:None),
                    buffers={'out':bytearray(),'err':bytearray()},poll=lambda:None)
                # Model only the Mac ACL metadata API; real private paths, FIFO,
                # pipe bytes, wrapper exit and group retirement stay exercised.
                with patch.object(reader,'no_extended_acl'), patch.object(m,'Child',actual_wrapper),patch.object(m,'PYTHON',Path(sys.executable)):
                    if code==0:
                        frame,terminal=m.read_frame(reader,row,record,consumer,m.clean_environment())
                        self.assertEqual(frame,FRAME)
                        self.assertTrue(terminal['groupRetired'])
                        self.assertFalse(terminal['forced'])
                        reader.wipe(frame)
                        self.assertFalse(any(frame))
                    else:
                        with self.assertRaises(reader.Refusal):
                            m.read_frame(reader,row,record,consumer,m.clean_environment())
                self.assertFalse((run/'alice-mnemonic.fifo').exists())
                self.assertTrue((run/'reader-launch.json').is_file())
                self.assertEqual(children[0].process.returncode,code)

    def test_foreign_platform_cannot_create_fifo_or_start_private_wrapper(self):
        reader_path=PATH.with_name('mac-alice-outbox-custody.py')
        spec=importlib.util.spec_from_file_location('foreign_reader_for_parent_test',reader_path)
        reader=importlib.util.module_from_spec(spec);spec.loader.exec_module(reader)
        with tempfile.TemporaryDirectory() as directory:
            run=Path(directory).resolve();run.chmod(0o700)
            with patch.object(reader.sys,'platform','linux'), patch.object(m,'Child') as child:
                with self.assertRaises(reader.Refusal):
                    m.read_frame(reader,{'runDirectory':str(run)},None,None,None)
                child.assert_not_called()
            self.assertFalse(any(run.iterdir()))

    def test_public_receipt_is_create_only_owner_private_and_contains_no_frame(self):
        with tempfile.TemporaryDirectory() as directory:
            target=Path(directory)/'result.json'
            m.write_record(target,{'schema':1,'financialAuthority':False})
            self.assertEqual(target.stat().st_mode & 0o777,0o600)
            self.assertNotIn(PHRASE,target.read_bytes())
            with self.assertRaises(FileExistsError): m.write_record(target,{'schema':2})



class FixedCliEnvironmentTests(unittest.TestCase):
    def reader(self):
        spec = importlib.util.spec_from_file_location('synthetic_mac_fixed_reader', m.READER)
        reader = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(reader)
        return reader

    def test_actual_parent_and_private_child_prepare_share_fixed_alias_and_preserve_private_session(self):
        reader = self.reader(); observed = []
        def prepare(review_id):
            observed.append((review_id, os.environ.get('PATH'), os.environ.get('APP_TENANT_BW'), os.environ.get('BW_SESSION')))
            return object(), {}, {'cli': {'selection': str(m.FIXED_CLI)}}
        class StopBeforePrivateAccess(Exception): pass
        choice = {'reviewId': 'a' * 32}
        for private in (False, True):
            env = {'PATH': '/foreign', 'APP_TENANT_BW': '/foreign/bw'}
            if private:
                env['BW_SESSION'] = 'synthetic-session'
                env['APP_TENANT_BW'] = str(m.FIXED_CLI)
            with patch.dict(os.environ, env, clear=True), patch.object(reader, 'prepare', side_effect=prepare), \
                    patch.object(m, 'selection_binding', side_effect=StopBeforePrivateAccess), \
                    patch.object(m.sys, 'platform', 'darwin'), patch.object(m.Path, 'home', return_value=Path('/Users/jw')), \
                    patch.object(m.resource, 'setrlimit'):
                with self.assertRaises(StopBeforePrivateAccess):
                    (m.private_reader if private else m.source_preflight)(reader, choice)
                self.assertEqual(os.environ['PATH'], m.clean_environment()['PATH'])
                self.assertEqual(os.environ['APP_TENANT_BW'], str(m.FIXED_CLI))
                self.assertEqual(os.environ.get('BW_SESSION'), 'synthetic-session' if private else None)
        with patch.dict(os.environ, {'PATH': '/foreign', 'APP_TENANT_BW': '/foreign/bw', 'BW_SESSION': 'synthetic-session'}, clear=True), \
                patch.object(reader, 'prepare', side_effect=AssertionError('unexpected source preparation')):
            with self.assertRaises(m.Refusal) as error: m.private_reader(reader, choice)
            self.assertEqual(error.exception.cause, 'reader_wrapper_cli_selection')
            self.assertEqual(os.environ['BW_SESSION'], 'synthetic-session')
        self.assertEqual(len(observed), 2)
        for _, path, alias, _ in observed:
            self.assertEqual(path.split(':')[0], str(m.NODE.parent))
            self.assertEqual(alias, str(m.NODE.with_name('bw')))

    def test_clean_child_private_prepare_uses_fixed_public_alias_without_dropping_session(self):
        script = '''import importlib.util,json,os,sys,types
spec=importlib.util.spec_from_file_location("child_controller",sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Stop(Exception): pass
class Reader:
 def prepare(self,review):
  assert os.environ.get("APP_TENANT_BW")==str(m.FIXED_CLI)
  assert os.environ.get("PATH")==m.clean_environment()["PATH"]
  assert os.environ.get("BW_SESSION")=="synthetic-session"
  return object(),{}, {"cli":{"selection":str(m.FIXED_CLI)}}
m.selection_binding=lambda *_: (_ for _ in ()).throw(Stop())
try: m.private_reader(Reader(),{"reviewId":"a"*32})
except Stop: print(json.dumps({"fixedAlias":True,"sessionRetained":True,"privateRead":False}))
else: raise SystemExit(1)
'''
        env = {'HOME': '/Users/jw', 'PATH': '/usr/bin:/bin', 'APP_TENANT_BW': str(m.FIXED_CLI),
               'BW_SESSION': 'synthetic-session', 'PYTHONDONTWRITEBYTECODE': '1'}
        result = m.subprocess.run([sys.executable, '-I', '-B', '-c', script, str(PATH)], env=env,
                                  stdout=m.subprocess.PIPE, stderr=m.subprocess.PIPE, timeout=10)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stderr, b'')
        self.assertEqual(json.loads(result.stdout), {'fixedAlias': True, 'sessionRetained': True, 'privateRead': False})
        self.assertNotIn(b'synthetic-session', result.stdout)

    def test_foreign_selected_alias_and_unknown_exceptions_refuse_without_text(self):
        reader = self.reader(); choice = {'reviewId': 'a' * 32}
        with patch.dict(os.environ, {'PATH': '/foreign', 'APP_TENANT_BW': '/foreign/bw'}, clear=True), \
                patch.object(reader, 'prepare', return_value=(object(), {}, {'cli': {'selection': '/foreign/bw'}})):
            with self.assertRaises(m.Refusal) as error: m.prepare_reader(reader, choice)
            self.assertEqual(error.exception.cause, 'cli_selection_changed')
        class FleetRefusal(Exception):
            def __init__(self, phase, cause, cleanup=False, native_errno=None): self.phase, self.cause, self.cleanup_failed, self.native_errno = phase, cause, cleanup, native_errno
        owner = types.SimpleNamespace(Refusal=FleetRefusal)
        for cause in ('foreign-cli-selection', 'cli-changed', 'cli-read-drift'):
            self.assertEqual(m.known_reader_failure(reader, FleetRefusal('tool', cause), owner), 'reader_fleet_tool_' + cause.replace('-', '_'))
        detailed = 'fleet_vault_child_timeout_cleanup_failed_errno_13'
        self.assertEqual(m.known_reader_failure(reader, FleetRefusal('vault-child', 'timeout', True, 13), owner), 'reader_' + detailed)
        self.assertEqual(m.known_reader_failure(reader, reader.Refusal(detailed)), 'reader_' + detailed)
        self.assertIsNone(m.known_reader_failure(reader, FleetRefusal('tool', 'PRIVATE_CANARY'), owner))
        self.assertIsNone(m.known_reader_failure(reader, RuntimeError('PRIVATE_CANARY'), owner))
        self.assertEqual(m.known_reader_failure(reader, FileNotFoundError(2, 'PRIVATE_CANARY')), 'reader_native_errno_2')
        self.assertEqual(m.known_reader_failure(reader, reader.Refusal('cli_binding')), 'reader_cli_binding')
        self.assertIsNone(m.known_reader_failure(reader, reader.Refusal('PRIVATE_CANARY')))

    def test_fixed_availability_projection_preserves_known_cause_and_retires_child(self):
        path = Path('/fixed/reviewed/vaultwarden-ops-session.sh')
        argv = [str(path), '--check-available', '--existing-account-only']
        busy = b'Refusing: another Vaultwarden operator batch is already active on this workstation.\nPRIVATE_CANARY\n'
        self.assertEqual(m.preflight_failure(argv, busy, path), 'preflight_operator_busy')
        self.assertEqual(m.preflight_failure(argv, b'PRIVATE_CANARY', path), 'preflight_exit')
        self.assertEqual(m.preflight_failure(['/foreign'], busy, path), 'preflight_exit')
        retired = []
        class Child:
            buffers = {'err': busy}
            def __init__(self, *_args): pass
            def wait(self, _seconds): return 1
            def retire(self): retired.append(True); return {'groupRetired': True, 'forced': False}
        with patch.object(m, 'Child', Child), self.assertRaises(m.Refusal) as error:
            m.preflight_child(argv, {}, 1, availability_path=path)
        self.assertEqual(error.exception.cause, 'preflight_operator_busy')
        self.assertEqual(retired, [True])

if __name__=='__main__': unittest.main()
