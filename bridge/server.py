"""A Unix socket on this machine that says whether the band looks worn.

The folder holding the socket must belong to this user and be closed to everyone
else (mode 0700), and the socket is mode 0600. A request is one line, the answer
is one line, then the connection closes.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import stat
from pathlib import Path

from bridge.service import PROTOCOL, PresenceService

REQUEST = b'{"v":1,"op":"presence"}'
MAX_REQUEST = 256
READ_TIMEOUT_S = 2.0


class SocketError(Exception):
    pass


def prepare_folder(folder: Path) -> None:
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = folder.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
        raise SocketError(f"{folder} is not a folder owned by you")
    if info.st_mode & 0o077:
        raise SocketError(f"{folder} must not be open to other users; run: chmod 700 {folder}")


async def _in_use(path: Path) -> bool:
    try:
        _, writer = await asyncio.open_unix_connection(str(path))
    except OSError:
        return False
    writer.close()
    return True


async def start(service: PresenceService, path: Path) -> asyncio.Server:
    prepare_folder(path.parent)
    if path.is_socket() or path.is_symlink():
        if await _in_use(path):
            raise SocketError(f"another bridge is already answering on {path}")
        path.unlink()
    elif path.exists():
        raise SocketError(f"{path} exists and is not a socket")

    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            line = await asyncio.wait_for(reader.readline(), READ_TIMEOUT_S)
            if line.strip() == REQUEST and len(line) <= MAX_REQUEST:
                writer.write(service.answer())
            else:
                writer.write(b'{"v":%d,"error":"expected {\\"v\\":1,\\"op\\":\\"presence\\"}"}\n' % PROTOCOL)
            await writer.drain()
        except (TimeoutError, ConnectionError):
            pass
        finally:
            writer.close()
            with contextlib.suppress(ConnectionError):
                await writer.wait_closed()

    old_umask = os.umask(0o177)
    try:
        server = await asyncio.start_unix_server(handle, path=str(path))
    except OSError as exc:  # a path over about 100 bytes is the usual cause
        raise SocketError(f"cannot listen on {path}: {exc}") from exc
    finally:
        os.umask(old_umask)
    path.chmod(0o600)
    return server
