import importlib.util
from pathlib import Path
from types import SimpleNamespace
import stat
import struct
import time
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('stock_auth_owner',ROOT/'scripts/control-basicswap-stock-maker.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)


class AuthTests(unittest.TestCase):
    def tearDown(self):m.clear_hidden_auth()
    def setup_scope(self, marker):
        events=[]
        class Connection:
            def close(self):events.append('socket_closed')
        class Owner:
            port=12345
            def check(self):events.append('owner_checked')
            def connected(self,_socket):events.append('socket_owned')
        class Helper:
            def validate_retained_config(self,*_):events.append('config_checked')
            def read_private(self,*_):events.append('marker_read');return marker
        return events,Connection(),Owner(),Helper(),SimpleNamespace(end=time.monotonic()+10,check=lambda:None)
    def test_socket_proof_precedes_marker_and_unicode_tty_input_then_zeroes(self):
        events,connection,owner,helper,deadline=self.setup_scope({'mode':'operator-hidden-password'})
        chars=iter([b'\xce',b'\xbb',b'\n']);settings=[0,0,0,m.termios.ECHO,0,0,[]]
        with patch.object(m.socket,'create_connection',return_value=connection),patch.object(m.os,'isatty',return_value=True), \
             patch.object(m.os,'open',return_value=99),patch.object(m.os,'fstat',return_value=SimpleNamespace(st_mode=stat.S_IFCHR)), \
             patch.object(m.termios,'tcgetattr',side_effect=lambda *_:list(settings)),patch.object(m.termios,'tcsetattr'),patch.object(m.termios,'tcflush'), \
             patch.object(m.os,'write',side_effect=lambda *_:events.append('prompt')),patch.object(m.os,'read',side_effect=lambda *_:next(chars)), \
             patch.object(m.os,'close'),patch.object(m.select,'select',return_value=([99],[],[])):
            value=m.prepare_operator_auth(owner,helper,Path('/fixed'),'1'*64,deadline,lambda:events.append('guard'))
        self.assertEqual(bytes(value),'λ'.encode());self.assertLess(events.index('socket_owned'),events.index('marker_read'))
        self.assertLess(events.index('socket_closed'),events.index('prompt'));m.clear_hidden_auth();self.assertEqual(bytes(value),b'\0\0')
    def test_generated_legacy_marker_does_not_prompt_and_bad_marker_refuses(self):
        for marker,expected in (({'http_password':'existing'},None),({'mode':'operator-hidden-password','unexpected':True},'refuse')):
            events,connection,owner,helper,deadline=self.setup_scope(marker)
            with patch.object(m.socket,'create_connection',return_value=connection),patch.object(m.os,'open',side_effect=AssertionError('unexpected tty')):
                if expected is None:self.assertIsNone(m.prepare_operator_auth(owner,helper,Path('/fixed'),'1'*64,deadline,lambda:None))
                else:
                    with self.assertRaises(m.Refusal):m.prepare_operator_auth(owner,helper,Path('/fixed'),'1'*64,deadline,lambda:None)
    def test_input_failure_survives_terminal_cleanup_failure(self):
        events,connection,owner,helper,deadline=self.setup_scope({'mode':'operator-hidden-password'})
        settings=[0,0,0,m.termios.ECHO,0,0,[]];primary=m.Refusal('stock_hidden_input_timeout')
        with patch.object(m.socket,'create_connection',return_value=connection),patch.object(m.os,'isatty',return_value=True), \
             patch.object(m.os,'open',return_value=99),patch.object(m.os,'fstat',return_value=SimpleNamespace(st_mode=stat.S_IFCHR)), \
             patch.object(m.termios,'tcgetattr',side_effect=lambda *_:list(settings)),patch.object(m.termios,'tcsetattr') as restore, \
             patch.object(m.termios,'tcflush',side_effect=OSError),patch.object(m.os,'write'),patch.object(m.os,'close'), \
             patch.object(m.select,'select',side_effect=primary):
            with self.assertRaises(m.Refusal) as caught:m.prepare_operator_auth(owner,helper,Path('/fixed'),'1'*64,deadline,lambda:None)
        self.assertIs(caught.exception,primary);self.assertTrue(primary.stock_tty_cleanup_unknown);self.assertEqual(restore.call_count,2)
    def test_complete_private_frame_cannot_admit_without_parent_confirmation(self):
        events,connection,owner,helper,deadline=self.setup_scope({'mode':'operator-hidden-password'})
        chunks=iter([struct.pack('>I',1)+b'x',b''])
        def confirm():events.append('confirm');raise m.Refusal('reader_not_joined')
        with patch.object(m.socket,'create_connection',return_value=connection), \
             patch.object(m.os,'fstat',return_value=SimpleNamespace(st_mode=stat.S_IFSOCK,st_uid=m.os.getuid())), \
             patch.object(m.os,'read',side_effect=lambda *_:next(chunks)),patch.object(m.os,'close'), \
             patch.object(m.select,'select',return_value=([5],[],[])):
            with self.assertRaisesRegex(m.Refusal,'reader_not_joined'):
                m.prepare_operator_auth(owner,helper,Path('/fixed'),'1'*64,deadline,lambda:None,tty_fd=5,
                                        prompt_request=lambda:events.append('request'),prompt_confirm=confirm)
        self.assertLess(events.index('socket_closed'),events.index('request'));self.assertEqual(m._HIDDEN_AUTH,[])

    def test_operator_without_private_channel_refuses_before_prompt(self):
        events,connection,owner,helper,deadline=self.setup_scope({'mode':'operator-hidden-password'})
        with patch.object(m.socket,'create_connection',return_value=connection), \
             patch.object(m.os,'fstat',side_effect=OSError):
            with self.assertRaisesRegex(m.Refusal,'stock_private_auth_channel_required'):
                m.prepare_operator_auth(owner,helper,Path('/fixed'),'1'*64,deadline,lambda:None,tty_fd=5,
                                        prompt_request=lambda:events.append('request'),prompt_confirm=lambda:None)
        self.assertNotIn('request',events)


if __name__=='__main__':unittest.main()
