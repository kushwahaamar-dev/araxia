import json
import os
import signal
import socket
import subprocess
import sys
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def ask(path: Path) -> dict[str, object]:
    with socket.socket(socket.AF_UNIX) as s:
        s.settimeout(3)
        s.connect(str(path))
        s.sendall(b'{"v":1,"op":"presence"}\n')
        return json.loads(s.makefile().readline())  # type: ignore[no-any-return]


@contextmanager
def bridge(home: Path, *args: str) -> Iterator[Path]:
    """Run the real bridge process and wait until its socket answers."""
    env = {**os.environ, "ARAXIA_HOME": str(home)}
    process = subprocess.Popen(
        [sys.executable, "-m", "bridge.main", *args],
        cwd=ROOT,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    path = home / "band.sock"
    try:
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError(f"bridge exited early: {process.stdout.read().decode() if process.stdout else ''}")
            if path.exists():
                try:
                    ask(path)
                    break
                except OSError:
                    pass
            time.sleep(0.05)
        yield path
    finally:
        if process.poll() is None:
            process.send_signal(signal.SIGTERM)
        process.wait(timeout=10)
        if process.stdout:
            process.stdout.close()
