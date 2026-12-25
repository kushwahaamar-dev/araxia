"""Packet sources that do not need Bluetooth: the Sample type and the recording player."""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncGenerator, Callable
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Sample:
    t: float
    bpm: int


def load_recording(path: Path) -> list[Sample]:
    """Read a capture/*.jsonl file. Only `t` and `bpm` are used."""
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    samples = [Sample(float(row["t"]), int(row["bpm"])) for row in rows]
    if not samples:
        raise ValueError(f"{path} has no packets")
    return samples


class RecordingClock:
    """Recording time: starts at the first packet and runs `speed` times faster than the wall clock.

    With `stop_at` it stands still that many seconds into the recording.
    """

    def __init__(self, first_t: float, speed: float, stop_at: float | None) -> None:
        self.first_t = first_t
        self.speed = speed
        self.stop_at = stop_at
        self._started = time.monotonic()

    def __call__(self) -> float:
        elapsed = (time.monotonic() - self._started) * self.speed
        if self.stop_at is not None:
            elapsed = self.stop_at
        return self.first_t + elapsed


async def play(recording: list[Sample], clock: Callable[[], float], stop_at: float | None) -> AsyncGenerator[Sample]:
    """Yield each packet when the recording clock reaches it, or at once up to `stop_at`."""
    first = recording[0].t
    for sample in recording:
        if stop_at is not None:
            if sample.t - first > stop_at:
                return
        else:
            await asyncio.sleep(max(0.0, sample.t - clock()))
        yield sample
