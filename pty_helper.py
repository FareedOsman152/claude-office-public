#!/usr/bin/env python3
"""Run one command inside a real pseudo-terminal (PTY).

Electron has no built-in PTY, and node-pty needs a C++ compiler.
This tiny helper uses only the Python standard library instead:

    stdin  (fd 0) -> keystrokes written to the program
    stdout (fd 1) <- everything the program prints
    fd 3          -> control lines "ROWS COLS" to resize the terminal

Usage: pty_helper.py COLS ROWS CWD PROGRAM [ARGS...]
When stdin closes (the app quit or the desk was freed) the program gets SIGHUP.

Keystrokes are queued and written only when the PTY can take them, so the
helper keeps reading the program's output meanwhile. Writing a large paste in
one go blocked the helper while the program was blocked printing its screen,
and the session froze for good.
"""
import errno
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios
import time


def set_size(fd, rows, cols):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def write_all(fd, data):
    while data:
        try:
            n = os.write(fd, data)
            data = data[n:]
        except BlockingIOError:
            select.select([], [fd], [], 1)


def main():
    cols, rows, cwd = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
    cmd = sys.argv[4:]

    pid, master = pty.fork()
    if pid == 0:  # child: fd 0/1/2 are already the PTY
        try:
            set_size(0, rows, cols)
            os.chdir(cwd)
        except OSError:
            pass
        try:
            os.execvp(cmd[0], cmd)
        except OSError as e:
            os.write(2, f"\r\n[claude-office] could not start {cmd[0]}: {e}\r\n".encode())
            time.sleep(3)
            os._exit(127)

    set_size(master, rows, cols)
    os.set_blocking(master, False)
    watch = [0, 3, master]
    ctrl_buf = b""
    # Keystrokes the PTY has not taken yet, oldest first. Not capped on
    # purpose: main.js writes to stdin without waiting, so input the helper
    # leaves unread only piles up in the app instead, and the stdin EOF
    # queued behind it would never arrive, so the program would get no
    # SIGHUP. Its size is what was pasted.
    pending = bytearray()

    def flush():
        try:
            n = os.write(master, pending)
        except BlockingIOError:  # full again: wait for select()
            return
        except OSError as e:
            if e.errno != errno.EIO:
                raise
            pending.clear()  # the program has gone; reading master ends the loop
            return
        del pending[:n]

    def hang_up():
        for sig in (signal.SIGHUP, signal.SIGTERM):
            try:
                os.killpg(pid, sig)
            except OSError:
                try:
                    os.kill(pid, sig)
                except OSError:
                    return
            for _ in range(20):
                if os.waitpid(pid, os.WNOHANG)[0]:
                    return
                time.sleep(0.05)
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass

    while True:
        try:
            # Ask whether master is writable only while input waits, else
            # select() would return at once, again and again.
            ready, writable, _ = select.select(watch, [master] if pending else [], [])
        except InterruptedError:
            continue

        if master in ready:
            try:
                data = os.read(master, 65536)
            except BlockingIOError:  # nothing there after all
                data = None
            except OSError as e:
                if e.errno != errno.EIO:
                    raise
                data = b""
            if data == b"":  # program exited
                break
            if data:
                write_all(1, data)

        if master in writable and pending:
            flush()

        if 0 in ready:
            data = os.read(0, 65536)
            if not data:  # the app went away
                hang_up()
                sys.exit(0)
            pending += data
            flush()  # usually all of it at once, as before

        if 3 in ready:
            data = os.read(3, 4096)
            if not data:
                watch.remove(3)
            ctrl_buf += data
            while b"\n" in ctrl_buf:
                line, ctrl_buf = ctrl_buf.split(b"\n", 1)
                try:
                    r, c = (int(x) for x in line.split())
                    set_size(master, r, c)  # kernel sends SIGWINCH to the program
                except (ValueError, OSError):
                    pass

    _, status = os.waitpid(pid, 0)
    sys.exit(os.waitstatus_to_exitcode(status) & 0xFF)


if __name__ == "__main__":
    main()
