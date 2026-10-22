"""Bounded metadata fence over a validation function's complete read surface.

Capture runs only around single-threaded file validation. It never retains file
contents. The temporary open wrapper and audit capture are removed or disabled
before returning, including on refusal. This is a cooperative filesystem fence,
not protection against arbitrary same-owner mutation and rollback.
"""
import fcntl
import os
from pathlib import Path
import stat
import sys
import threading

MAX_PATHS = 1024
MAX_MEMBERS = 128
_ACTIVE = None
_CODES = frozenset((
    'validation_capture_busy', 'validation_capture_io_refused',
    'validation_capture_path_required', 'validation_capture_fd_unresolved',
    'validation_capture_unknown_fd', 'validation_capture_path_bound',
    'validation_capture_directory_bound', 'validation_capture_unsafe_node',
    'validation_capture_node_changed', 'validation_capture_directory_changed',
))


class Refusal(Exception):
    pass


def public_cause(error):
    code = error.args[0] if type(error) is Refusal and len(error.args) == 1 else None
    return code if code in _CODES else 'validation_capture_io_refused'


def need(value, code):
    if not value:
        raise Refusal(code)


def fingerprint(info):
    base = (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid)
    return base if stat.S_ISDIR(info.st_mode) else base + (
        info.st_nlink, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def absolute(value):
    need(isinstance(value, str) and 1 <= len(value) <= 2048
         and os.path.isabs(value) and os.path.normpath(value) == value
         and not any(ord(c) < 32 or ord(c) == 127 for c in value),
         'validation_capture_path_required')
    return value


def fd_path(fd):
    need(type(fd) is int and 0 <= fd < 2**31, 'validation_capture_fd_unresolved')
    try:
        if sys.platform == 'darwin':
            raw = fcntl.fcntl(fd, 50, bytes(1024))  # Darwin F_GETPATH.
            value = raw.split(b'\0', 1)[0].decode('utf-8')
        elif sys.platform.startswith('linux'):
            value = os.readlink('/proc/self/fd/' + str(fd))
        else:
            raise Refusal('validation_capture_fd_unresolved')
        value = absolute(value)
        need(fingerprint(os.fstat(fd)) == fingerprint(os.lstat(value)),
             'validation_capture_node_changed')
        return value
    except (OSError, UnicodeError, ValueError):
        raise Refusal('validation_capture_fd_unresolved') from None


class ReadFence:
    def __init__(self):
        self.nodes, self.members = {}, {}
        self.busy = False
        self.pending_open = None
        self.failure = None

    def record(self, value):
        path = Path(absolute(value))
        for item in (path, *path.parents):
            key = str(item)
            info = item.lstat()
            need(stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode),
                 'validation_capture_unsafe_node')
            need(item == path or stat.S_ISDIR(info.st_mode), 'validation_capture_unsafe_node')
            found = fingerprint(info)
            need(key in self.nodes or len(self.nodes) < MAX_PATHS, 'validation_capture_path_bound')
            need(key not in self.nodes or self.nodes[key] == found, 'validation_capture_node_changed')
            self.nodes[key] = found

    def directory_names(self, path):
        found = set()
        with os.scandir(path) as entries:
            for entry in entries:
                need(len(found) < MAX_MEMBERS, 'validation_capture_directory_bound')
                found.add(entry.name)
        return frozenset(found)

    def audit(self, event, args):
        if self.busy:
            return
        self.busy = True
        try:
            if event == 'open':
                path, mode, flags = args
                need(type(flags) is int and not flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND),
                     'validation_capture_io_refused')
                if type(path) is int:
                    path = fd_path(path)
                    need(path in self.nodes, 'validation_capture_unknown_fd')
                else:
                    path = os.fspath(path)
                    if not os.path.isabs(path):
                        need(self.pending_open is not None and self.pending_open[0] == path,
                             'validation_capture_fd_unresolved')
                        path = self.pending_open[1]
                self.record(path)
            elif event in ('os.listdir', 'os.scandir'):
                path = fd_path(args[0]) if type(args[0]) is int else absolute(os.fspath(args[0]))
                self.record(path)
                found = self.directory_names(path)
                need(path not in self.members or self.members[path] == found, 'validation_capture_directory_changed')
                self.members[path] = found
            elif event.startswith(('socket.', 'sqlite3.', 'subprocess.')) or event in (
                    'os.system', 'os.exec', 'os.posix_spawn', 'os.fork', 'os.forkpty',
                    'os.mkdir', 'os.remove', 'os.rename', 'os.rmdir', 'os.truncate', 'os.link', 'os.symlink'):
                need(False, 'validation_capture_io_refused')
        except Refusal as error:
            self.failure = public_cause(error)
            raise
        finally:
            self.busy = False

    def capture(self, function):
        global _ACTIVE
        need(_ACTIVE is None and threading.active_count() == 1, 'validation_capture_busy')
        original_open = os.open
        def opened(path, flags, mode=0o777, *, dir_fd=None):
            value = os.fspath(path)
            if not os.path.isabs(value):
                need(dir_fd is not None, 'validation_capture_fd_unresolved')
                parent = fd_path(dir_fd)
                need(stat.S_ISDIR(os.fstat(dir_fd).st_mode), 'validation_capture_fd_unresolved')
                value = absolute(parent + '/' + value)
            else:
                value = absolute(value)
            try:
                self.record(value)
            except Refusal as error:
                self.failure = public_cause(error)
                raise
            self.pending_open = (os.fspath(path), value)
            try:
                fd = original_open(path, flags, mode, dir_fd=dir_fd)
            finally:
                self.pending_open = None
            try:
                need(fingerprint(os.fstat(fd)) == self.nodes[value], 'validation_capture_node_changed')
                return fd
            except BaseException:
                os.close(fd)
                raise
        try:
            _ACTIVE = self
            os.open = opened
            try:
                result = function()
            except BaseException:
                if self.failure is not None:
                    raise Refusal(self.failure) from None
                raise
        finally:
            os.open = original_open
            _ACTIVE = None
        if self.failure is not None:
            raise Refusal(self.failure)
        self.check()
        return result

    def check(self):
        for path, expected in self.nodes.items():
            need(fingerprint(os.lstat(path)) == expected, 'validation_capture_node_changed')
        for path, expected in self.members.items():
            need(self.directory_names(path) == expected, 'validation_capture_directory_changed')

    def retain(self, other):
        """Keep earlier import reads even if a later validated load is cached."""
        self.check()
        other.check()
        for path, value in other.nodes.items():
            need(path in self.nodes or len(self.nodes) < MAX_PATHS, 'validation_capture_path_bound')
            need(path not in self.nodes or self.nodes[path] == value, 'validation_capture_node_changed')
            self.nodes[path] = value
        for path, value in other.members.items():
            need(path not in self.members or self.members[path] == value, 'validation_capture_directory_changed')
            self.members[path] = value


def _audit(event, args):
    if _ACTIVE is not None:
        _ACTIVE.audit(event, args)


sys.addaudithook(_audit)
