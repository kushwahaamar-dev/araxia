"""Is the band on a wrist? Decided from variation alone.

The Fitbit Air keeps sending its last heart rate after it comes off, so packets
arriving prove nothing. A worn band changes value every few seconds; a band
on a desk repeats one value for as long as it is connected. The rule is: a
value that has not changed for FLAT_LIMIT_S seconds means off the wrist.
docs/band.md has the measurements behind the number.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum

FLAT_LIMIT_S = 15.0
SILENT_AFTER_S = 3.0
OFFLINE_AFTER_S = 10.0
BPM_MIN = 30
BPM_MAX = 220


class State(StrEnum):
    READY = "READY"  # the value is changing
    WARMING = "WARMING"  # connected, no change seen yet, flat for less than the limit
    FLAT = "FLAT"  # one value for FLAT_LIMIT_S or longer
    SILENT = "SILENT"  # connected, but no packet for a few seconds
    OFFLINE = "OFFLINE"  # no connection, or silent for a long time


@dataclass(frozen=True)
class Reading:
    state: State
    flat_s: float  # seconds since the value last changed
    age_s: float  # seconds since the last packet


class PresenceTracker:
    def __init__(self, flat_limit_s: float = FLAT_LIMIT_S) -> None:
        self.flat_limit_s = flat_limit_s
        self.disconnected()

    def disconnected(self) -> None:
        self._last_t: float | None = None
        self._last_bpm: int | None = None
        self._last_change_t = 0.0
        self._changed = False

    def observe(self, bpm: int, t: float) -> None:
        """Feed one packet. Values outside 30..220 and out-of-order packets are ignored."""
        if not BPM_MIN <= bpm <= BPM_MAX or (self._last_t is not None and t < self._last_t):
            return
        if self._last_bpm is None:
            self._last_change_t = t
        elif bpm != self._last_bpm:
            self._last_change_t = t
            self._changed = True
        self._last_bpm = bpm
        self._last_t = t

    def read(self, now: float) -> Reading:
        if self._last_t is None:
            return Reading(State.OFFLINE, 0.0, 0.0)
        age = now - self._last_t
        flat = now - self._last_change_t
        if age >= OFFLINE_AFTER_S:
            state = State.OFFLINE
        elif age >= SILENT_AFTER_S:
            state = State.SILENT
        elif flat >= self.flat_limit_s:
            state = State.FLAT
        elif self._changed:
            state = State.READY
        else:
            state = State.WARMING
        return Reading(state, flat, age)
