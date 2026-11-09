#!/usr/bin/python3
"""Store protected notarization inputs in one owned disposable keychain."""
import errno
import os
import pathlib
import pwd
import select
import signal
import stat
import subprocess
import sys
import termios
import time
import uuid
import fcntl

PROFILE = 'smirk-owned-notary'
PROMPTS = (b'Path to App Store Connect API private key:', b'App Store Connect API Key ID:',
           b'App Store Connect API Issuer ID (Leave empty for Individual Keys):')


class Refusal(Exception):
    pass


def need(value, cause):
    if not value:
        raise Refusal(cause)


def private_file(path, limit):
    value = path.lstat()
    need(stat.S_ISREG(value.st_mode) and value.st_uid == os.geteuid() and
         value.st_nlink == 1 and not value.st_mode & 0o077 and 0 < value.st_size <= limit,
         'owned private input is required')
    need(path.parent.resolve() == path.parent, 'physical input parent is required')
    return value


def main(args):
    need(len(args) == 1, 'one owned keychain path is required')
    keychain = pathlib.Path(args[0])
    temporary = pathlib.Path(os.environ.get('RUNNER_TEMP', ''))
    need(keychain.is_absolute() and temporary.is_absolute() and keychain.name == 'signing.keychain-db' and
         keychain.parent.name.startswith('smirk-macos-sign.') and keychain.parent.parent == temporary,
         'owned signing keychain scope is required')
    private_file(keychain, 64 * 1024 * 1024)
    parent = keychain.parent.lstat()
    need(stat.S_ISDIR(parent.st_mode) and parent.st_uid == os.geteuid() and not parent.st_mode & 0o077,
         'private signing directory is required')
    key = pathlib.Path(os.environ.get('APPLE_API_KEY_PATH', ''))
    need(key.is_absolute(), 'protected notarization key path is required')
    before = private_file(key, 64 * 1024)
    key_id, issuer = os.environ.get('APPLE_API_KEY', ''), os.environ.get('APPLE_API_ISSUER', '')
    need(10 <= len(key_id) <= 64 and key_id.isascii() and key_id.isalnum(), 'bounded key identifier is required')
    try:
        valid_issuer = len(issuer) == 36 and str(uuid.UUID(issuer)) == issuer.lower()
    except ValueError:
        valid_issuer = False
    need(valid_issuer, 'bounded issuer identifier is required')
    answers = (str(key).encode(), key_id.encode(), issuer.encode())
    need(all(b'\n' not in value and b'\r' not in value for value in answers), 'single-line protected inputs are required')
    master, slave = os.openpty()
    child = None
    captured = bytearray()
    try:
        settings = termios.tcgetattr(slave)
        settings[3] &= ~termios.ECHO
        termios.tcsetattr(slave, termios.TCSANOW, settings)

        def child_terminal():
            os.setsid()
            fcntl.ioctl(slave, termios.TIOCSCTTY, 0)

        child = subprocess.Popen(['/usr/bin/xcrun', 'notarytool', 'store-credentials', PROFILE,
                                  '--no-validate', '--keychain', str(keychain)],
                                 stdin=slave, stdout=slave, stderr=slave, preexec_fn=child_terminal,
                                 env={'PATH': '/usr/bin:/bin', 'HOME': pwd.getpwuid(os.geteuid()).pw_dir,
                                      'LANG': 'C', 'LC_ALL': 'C', 'TERM': 'dumb'})
        os.close(slave)
        slave = None
        deadline, answered = time.monotonic() + 30, 0
        while True:
            need(time.monotonic() < deadline, 'profile enrollment deadline exceeded')
            if not select.select([master], [], [], 0.1)[0]:
                continue
            try:
                chunk = os.read(master, 4096)
            except OSError as error:
                if error.errno == errno.EIO:
                    break
                raise
            if not chunk:
                break
            need(len(captured) + len(chunk) <= 32768, 'profile output bound exceeded')
            captured.extend(chunk)
            if answered < len(PROMPTS) and PROMPTS[answered] in captured:
                settings = termios.tcgetattr(master)
                settings[3] &= ~termios.ECHO
                termios.tcsetattr(master, termios.TCSANOW, settings)
                response = answers[answered] + b'\n'
                need(os.write(master, response) == len(response), 'profile input write was incomplete')
                answered += 1
        outcome = child.wait(timeout=2)
        need(outcome == 0, 'notarytool returned exit ' + str(outcome))
        need(answered == len(PROMPTS) and b'Credentials saved to Keychain.' in captured,
             'profile prompt sequence did not complete')
        after = private_file(key, 64 * 1024)
        need((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) ==
             (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns),
             'protected notarization input changed')
    finally:
        if child is not None:
            # xcrun may launch notarytool. Retire the owned session's whole group.
            try:
                os.killpg(child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                child.wait(timeout=2)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait(timeout=2)
            deadline = time.monotonic() + 2
            while True:
                try:
                    os.killpg(child.pid, 0)
                except ProcessLookupError:
                    break
                need(time.monotonic() < deadline, 'profile descendant retirement is unknown')
                os.killpg(child.pid, signal.SIGKILL)
                time.sleep(0.05)
        if slave is not None:
            os.close(slave)
        os.close(master)
        captured[:] = b'\0' * len(captured)


def interrupted(*_):
    raise Refusal('profile enrollment interrupted')


if __name__ == '__main__':
    for item in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
        signal.signal(item, interrupted)
    try:
        main(sys.argv[1:])
    except Refusal as error:
        print('macOS notarization: ' + str(error) + '.', file=sys.stderr)
        sys.exit(1)
    except Exception:
        # Child output and native exception text may contain protected identifiers.
        print('macOS notarization: native profile operation failed; state is unknown.', file=sys.stderr)
        sys.exit(1)
