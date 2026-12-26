"""Shared helpers for the browser tests: scratch home, the araxia command, Chrome with a virtual authenticator."""
import atexit
import os
import pty
import queue
import random
import re
import socket
import subprocess
import tempfile
import threading
from pathlib import Path

GATE = Path(__file__).resolve().parents[2]
BUNDLE = GATE / "dist" / "araxia-test.mjs"
LINK = r"(https?://[^\s/]+/(?:approve|pair)#\S+)"  # on this computer, or on a deployed site
SCRATCH = Path(os.environ.get("ARAXIA_SCRATCH", tempfile.gettempdir()))


def scratch_env(name):
    home = Path(tempfile.mkdtemp(prefix=f"araxia-{name}-", dir=SCRATCH))
    env = {k: v for k, v in os.environ.items() if not k.startswith(("ARAXIA_", "CLAUDE"))}
    env.update(npm_config_update_notifier="false", HOME=str(home), ARAXIA_HOME=str(home / ".araxia"), ARAXIA_OPEN="never", ARAXIA_ALLOW_NO_TTY="1")
    return home, env


class Araxia:
    """One araxia process. Its stderr lines can be waited on."""

    program = ["node", str(BUNDLE)]

    def __init__(self, args, env, cwd=None, stdin=None, tty=False):
        """tty=True gives the command a terminal on standard input, which the shipped program wants for setup and pair."""
        self.tty_master = None
        if tty:
            self.tty_master, slave = pty.openpty()
            stdin_arg = slave
        else:
            stdin_arg = subprocess.PIPE if stdin is not None else subprocess.DEVNULL
        self.proc = subprocess.Popen([*self.program, *args], env=env, cwd=cwd, stdin=stdin_arg, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if tty:
            os.close(slave)
        if stdin is not None:
            self.proc.stdin.write(stdin)
            self.proc.stdin.close()
            self.proc.stdin = None
        atexit.register(self.stop)
        self.lines = queue.Queue()
        self.log = []
        self.pump = threading.Thread(target=self._pump, daemon=True)
        self.pump.start()

    def _pump(self):
        for line in self.proc.stderr:
            self.log.append(line)
            self.lines.put(line)

    def stop(self):
        if self.proc.poll() is None:
            self.proc.terminate()

    def poll_link(self):
        """The link if the gate has printed one by now, without waiting."""
        while True:
            try:
                line = self.lines.get_nowait()
            except queue.Empty:
                return None
            m = re.search(LINK, line)
            if m:
                return m.group(1)

    def link(self, timeout=20):
        """The approval link the gate printed."""
        while True:
            line = self.lines.get(timeout=timeout)
            m = re.search(LINK, line)
            if m:
                return m.group(1)

    def finish(self, timeout=30):
        out = self.proc.stdout.read()
        self.proc.wait(timeout=timeout)
        self.pump.join(5)
        return self.proc.returncode, out, "".join(self.log)


def virtual_authenticator(context, page):
    cdp = context.new_cdp_session(page)
    cdp.send("WebAuthn.enable")
    cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {
        "protocol": "ctap2", "transport": "internal", "hasResidentKey": False, "hasUserVerification": True,
        "isUserVerified": True, "automaticPresenceSimulation": True}})
    return cdp


def start_box(port, *mode):
    """The in-memory mailbox and page server, as a child process we stop at exit."""
    tsx = GATE.parents[1] / "node_modules" / ".bin" / "tsx"
    proc = subprocess.Popen([str(tsx), str(GATE / "test" / "browser" / "box-server.ts"), str(port), *mode], stdout=subprocess.PIPE, text=True)
    atexit.register(lambda: proc.poll() is None and proc.terminate())
    assert proc.stdout.readline().strip() == "ready"
    return proc


_handed_out = set()


def free_port():
    """A port in 42030 to 42039 that nobody is listening on. Other sessions share this machine, so fixed ports collide.
    A port is not handed out twice by one run, because the first caller has not started listening yet."""
    for port in random.sample(sorted(set(range(42030, 42040)) - _handed_out), 10 - len(_handed_out)):
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", port))
            except OSError:
                continue
            _handed_out.add(port)
            return port
    raise RuntimeError("no free port between 42030 and 42039")
