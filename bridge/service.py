"""The presence answer, kept in one place so the socket and the tests share it."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Literal

from bridge.presence import PresenceTracker

PROTOCOL = 1
Source = Literal["live", "recorded"]


class PresenceService:
    def __init__(self, source: Source, clock: Callable[[], float], tracker: PresenceTracker | None = None) -> None:
        self.source = source
        self.clock = clock
        self.tracker = tracker or PresenceTracker()

    def answer(self) -> bytes:
        """One JSON line. It carries no heart rate, only the state and two durations."""
        reading = self.tracker.read(self.clock())
        body = {
            "v": PROTOCOL,
            "source": self.source,
            "state": reading.state.value,
            "flat_ms": round(reading.flat_s * 1000),
            "age_ms": round(reading.age_s * 1000),
        }
        return (json.dumps(body, separators=(",", ":")) + "\n").encode()
