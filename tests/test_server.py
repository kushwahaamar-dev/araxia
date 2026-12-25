import asyncio
import json
import stat
from pathlib import Path

import pytest

from bridge.presence import PresenceTracker
from bridge.server import REQUEST, SocketError, prepare_folder, start
from bridge.service import PresenceService


def make_service() -> PresenceService:
    tracker = PresenceTracker()
    for t, bpm in enumerate([70, 71, 72, 70]):
        tracker.observe(bpm, float(t))
    return PresenceService("recorded", lambda: 3.0, tracker)


async def ask(path: Path, request: bytes = REQUEST + b"\n") -> bytes:
    reader, writer = await asyncio.open_unix_connection(str(path))
    writer.write(request)
    await writer.drain()
    answer = await asyncio.wait_for(reader.readline(), 3)
    writer.close()
    return answer


def test_answer_has_the_state_and_no_heart_rate(scratch: Path) -> None:
    async def go() -> dict[str, object]:
        server = await start(make_service(), scratch / "h" / "band.sock")
        async with server:
            return json.loads(await ask(scratch / "h" / "band.sock"))  # type: ignore[no-any-return]

    answer = asyncio.run(go())
    assert answer == {"v": 1, "source": "recorded", "state": "READY", "flat_ms": 0, "age_ms": 0}


def test_folder_and_socket_are_private(scratch: Path) -> None:
    path = scratch / "h" / "band.sock"

    async def go() -> None:
        server = await start(make_service(), path)
        async with server:
            assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
            assert stat.S_IMODE(path.stat().st_mode) == 0o600

    asyncio.run(go())


def test_refuses_a_folder_other_users_can_enter(scratch: Path) -> None:
    folder = scratch / "open"
    folder.mkdir()
    folder.chmod(0o755)
    with pytest.raises(SocketError, match="chmod 700"):
        prepare_folder(folder)


def test_refuses_a_folder_that_is_a_symlink(scratch: Path) -> None:
    real = scratch / "real"
    real.mkdir(mode=0o700)
    (scratch / "link").symlink_to(real)
    with pytest.raises(SocketError, match="not a folder owned by you"):
        prepare_folder(scratch / "link")


def test_replaces_a_dead_socket_but_not_a_live_one(scratch: Path) -> None:
    path = scratch / "h" / "band.sock"

    async def go() -> None:
        first = await start(make_service(), path)
        with pytest.raises(SocketError, match="already answering"):
            await start(make_service(), path)
        first.close()
        await first.wait_closed()
        assert path.exists()  # closing leaves the file behind, like a crash would
        second = await start(make_service(), path)
        async with second:
            assert json.loads(await ask(path))["state"] == "READY"

    asyncio.run(go())


def test_does_not_overwrite_a_regular_file(scratch: Path) -> None:
    folder = scratch / "h"
    folder.mkdir(mode=0o700)
    (folder / "band.sock").write_text("mine")
    with pytest.raises(SocketError, match="not a socket"):
        asyncio.run(start(make_service(), folder / "band.sock"))
    assert (folder / "band.sock").read_text() == "mine"


def test_a_path_that_is_too_long_is_a_plain_error(scratch: Path) -> None:
    with pytest.raises(SocketError, match="cannot listen"):
        asyncio.run(start(make_service(), scratch / ("d" * 120) / "band.sock"))


def test_a_wrong_request_gets_an_error_and_no_state(scratch: Path) -> None:
    path = scratch / "h" / "band.sock"

    async def go() -> tuple[bytes, bytes]:
        server = await start(make_service(), path)
        async with server:
            return await ask(path, b"hello\n"), await ask(path, b'{"v":1,"op":"presence","x":1}\n')

    for answer in asyncio.run(go()):
        body = json.loads(answer)
        assert "error" in body
        assert "state" not in body


def test_a_client_that_says_nothing_does_not_block_the_next_one(scratch: Path) -> None:
    path = scratch / "h" / "band.sock"

    async def go() -> bytes:
        server = await start(make_service(), path)
        async with server:
            _, silent = await asyncio.open_unix_connection(str(path))
            try:
                return await ask(path)
            finally:
                silent.close()

    assert json.loads(asyncio.run(go()))["state"] == "READY"
