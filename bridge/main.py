"""Araxia band bridge: answers the gate's presence question on a local Unix socket.

    python -m bridge.main --address <band address>
    python -m bridge.main --replay capture/hr_worn_4.jsonl [--speed 10] [--stop-at 60]

Heart rate stays inside this process. A recorded run labels every answer
"recorded", and the gate refuses those unless its test switch is set.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import os
import signal
import sys
import time
from collections.abc import AsyncIterator, Callable
from pathlib import Path

from bridge.presence import PresenceTracker
from bridge.samples import RecordingClock, Sample, load_recording, play
from bridge.server import SocketError, start
from bridge.service import PresenceService


def default_socket() -> Path:
    home = os.environ.get("ARAXIA_HOME")
    return (Path(home) if home else Path.home() / ".araxia") / "band.sock"


async def feed(source: AsyncIterator[Sample | None], tracker: PresenceTracker) -> None:
    async for sample in source:
        if sample is None:
            tracker.disconnected()
        else:
            tracker.observe(sample.bpm, sample.t)


async def run(args: argparse.Namespace) -> int:
    tracker = PresenceTracker()
    source: AsyncIterator[Sample | None]
    clock: Callable[[], float]
    if args.replay:
        recording = load_recording(Path(args.replay))
        clock = RecordingClock(recording[0].t, args.speed, args.stop_at)
        source = play(recording, clock, args.stop_at)
        service = PresenceService("recorded", clock, tracker)
    else:
        from bridge.band import samples  # imported here so recorded mode runs without Bluetooth

        source = samples(args.address)
        clock = time.monotonic
        service = PresenceService("live", clock, tracker)

    try:
        server = await start(service, Path(args.socket))
    except SocketError as exc:
        print(f"bridge: {exc}", file=sys.stderr)
        return 1
    print(f"bridge: answering on {args.socket} ({service.source})", flush=True)
    feeder = asyncio.create_task(feed(source, tracker))
    me = asyncio.current_task()
    if me is not None:
        asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, me.cancel)
    try:
        async with server:
            await asyncio.gather(server.serve_forever(), feeder)
    finally:
        feeder.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await feeder
        Path(args.socket).unlink(missing_ok=True)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--address", default="", help="Bluetooth address of the band")
    parser.add_argument("--replay", default="", help="play a capture/*.jsonl file instead of the band")
    parser.add_argument("--speed", type=float, default=1.0, help="replay speed, 1 is real time")
    parser.add_argument("--stop-at", type=float, default=None, help="replay: stop the clock this many s in")
    parser.add_argument("--socket", default=str(default_socket()))
    args = parser.parse_args()
    if bool(args.address) == bool(args.replay):
        parser.error("give exactly one of --address and --replay")
    if args.speed <= 0:
        parser.error("--speed must be positive")
    try:
        return asyncio.run(run(args))
    except KeyboardInterrupt:
        return 130
    except asyncio.CancelledError:  # SIGTERM
        return 143


if __name__ == "__main__":
    sys.exit(main())
