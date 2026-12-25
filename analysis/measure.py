"""Measure the presence rule on every recording we have and print the tables in docs/band.md.

    python -m analysis.measure

tests/test_band_doc.py fails when the tables in the document differ from this output.
"""

from __future__ import annotations

import itertools
import json
import math
import random
from dataclasses import dataclass
from pathlib import Path

from bridge.presence import FLAT_LIMIT_S, PresenceTracker, State
from bridge.samples import load_recording

ROOT = Path(__file__).resolve().parents[1]
LIMITS = (6, 8, 10, 12, 15, 20, 30)
BREAK_S = 5  # a gap longer than this between readings splits a wear stretch
BOOTSTRAP = 1000
SEED = 20261225


@dataclass(frozen=True)
class Run:
    start: float
    length: float  # seconds the value stayed the same, from the change to the next change


def runs_of(t: list[float], bpm: list[int]) -> list[Run]:
    """Completed flat stretches. The first and last stretch of a recording have an unknown start or end."""
    changes = [t[i] for i in range(1, len(bpm)) if bpm[i] != bpm[i - 1]]
    return [Run(a, b - a) for a, b in itertools.pairwise(changes)]


def split_stretches(t: list[int], bpm: list[int]) -> list[tuple[list[float], list[int]]]:
    out: list[tuple[list[float], list[int]]] = []
    for i, (time, value) in enumerate(zip(t, bpm, strict=True)):
        if i == 0 or time - t[i - 1] > BREAK_S:
            out.append(([], []))
        out[-1][0].append(float(time))
        out[-1][1].append(value)
    return out


def load_external() -> dict[str, list[Run]]:
    raw = json.loads((ROOT / "analysis" / "data" / "qol-fitbit-hr.json").read_text())
    people: dict[str, list[Run]] = {}
    for person in raw["participants"]:
        runs: list[Run] = []
        for t, bpm in split_stretches(person["t"], person["bpm"]):
            runs += runs_of(t, bpm)
        people[person["id"]] = runs
    return people


def delay_area(length: float, limit: float) -> float:
    """Integral over removal moments inside one run of the seconds still to wait for FLAT."""
    return limit * length - length * length / 2 if limit >= length else limit * limit / 2


def refused(length: float, limit: float) -> float:
    return max(0.0, length - limit)


# Captures from the Fitbit Air -------------------------------------------------------------


@dataclass(frozen=True)
class Capture:
    packets: int
    span_s: float
    worn_s: float  # time inside completed value stretches, which all happened on a wrist
    longest_flat_s: float
    first_ready_s: float
    off_after_s: dict[int, float | None]  # first FLAT, seconds after the last value change
    runs: list[Run]
    frozen_tail_s: float  # from the last value change to the end of the capture


def run_capture(name: str) -> Capture:
    """A completed stretch lies between two value changes. The stretch before the first change and
    the one after the last are left out: the first has an unknown start, and in the taken-off
    capture the last is the frozen tail."""
    recording = load_recording(ROOT / "capture" / f"hr_{name}.jsonl")
    t = [s.t for s in recording]
    bpm = [s.bpm for s in recording]
    runs = runs_of(t, bpm)
    last_change = max(t[i] for i in range(1, len(t)) if bpm[i] != bpm[i - 1])
    off_after: dict[int, float | None] = {}
    first_ready = math.nan
    for limit in LIMITS:
        tracker = PresenceTracker(float(limit))
        first_flat: float | None = None
        for sample in recording:
            tracker.observe(sample.bpm, sample.t)
            state = tracker.read(sample.t).state
            if limit == FLAT_LIMIT_S and state is State.READY and math.isnan(first_ready):
                first_ready = sample.t - t[0]
            if state is State.FLAT and first_flat is None:
                first_flat = sample.t
        off_after[limit] = None if first_flat is None else first_flat - last_change
    return Capture(
        packets=len(recording),
        span_s=t[-1] - t[0],
        worn_s=sum(r.length for r in runs),
        longest_flat_s=max(r.length for r in runs),
        first_ready_s=first_ready,
        off_after_s=off_after,
        runs=runs,
        frozen_tail_s=t[-1] - last_change,
    )


def air_tables() -> list[str]:
    worn, off, rewear = (run_capture(n) for n in ("worn_4", "offwrist", "rewear"))
    caps = (worn, off, rewear)
    worn_total = sum(c.worn_s for c in caps)
    lines = [
        "| Capture | Packets | Span (s) | Worn time measured (s) | Longest time between value changes (s) |",
        "|---|---|---|---|---|",
    ]
    for label, c in zip(("Worn", "Taken off", "Put back on"), caps, strict=True):
        lines.append(f"| {label} | {c.packets} | {c.span_s:.0f} | {c.worn_s:.0f} | {c.longest_flat_s:.1f} |")
    lines += [
        "",
        f"| Limit (s) | Worn seconds past the limit (of {worn_total:.0f}) | Taken off: FLAT after last change (s) |",
        "|---|---|---|",
    ]
    for limit in LIMITS:
        flagged = sum(refused(r.length, limit) for c in caps for r in c.runs)
        after = off.off_after_s[limit]
        lines.append(f"| {limit} | {flagged:.1f} | {'never' if after is None else f'{after:.1f}'} |")
    lines += [
        "",
        f"After its last value change the taken-off capture repeats one number for {off.frozen_tail_s:.0f} s, "
        "until the capture ends.",
        "",
        f"With the {FLAT_LIMIT_S:.0f} s limit the worn capture first reads READY {worn.first_ready_s:.1f} s "
        f"after its first packet, and the put-back-on capture {rewear.first_ready_s:.1f} s after its first.",
    ]
    return lines


# Recordings from other people -------------------------------------------------------------


def fixed_row(people: dict[str, list[Run]], limit: float) -> tuple[float, float, float, int]:
    """Returns the share of worn time refused, alarms per hour, mean delay, people alarmed at least once."""
    runs = [r for rs in people.values() for r in rs]
    total = sum(r.length for r in runs)
    alarms = sum(r.length > limit for r in runs)
    return (
        sum(refused(r.length, limit) for r in runs) / total,
        alarms / (total / 3600),
        sum(delay_area(r.length, limit) for r in runs) / total,
        sum(any(r.length > limit for r in rs) for rs in people.values()),
    )


def external_table(people: dict[str, list[Run]]) -> list[str]:
    runs = [r for rs in people.values() for r in rs]
    hours = sum(r.length for r in runs) / 3600
    longest = max(r.length for r in runs)
    lines = [
        f"{len(people)} wearers, {hours:.1f} hours of completed value stretches, {len(runs)} stretches, "
        f"longest {longest:.0f} s.",
        "",
        "| Limit (s) | Worn time refused | Alarms per hour | Wearers alarmed | Mean wait after removal (s) |",
        "|---|---|---|---|---|",
    ]
    for limit in LIMITS:
        share, per_hour, delay, alarmed = fixed_row(people, limit)
        lines.append(f"| {limit} | {share * 100:.2f}% | {per_hour:.1f} | {alarmed} of {len(people)} | {delay:.1f} |")
    return lines


# A rule that adapts to the wearer ---------------------------------------------------------

ADAPT_WINDOW_S = 900
ADAPT_MIN_RUNS = 20
ADAPT_MIN_S = 6.0
ADAPT_MAX_S = 60.0
READING_S = 2.0  # one new value every two seconds


def adaptive_limits(runs: list[Run], alpha: float) -> list[float]:
    """For each run, the limit a sequential test would have used from the 15 minutes before it.

    A value that stays the same for n readings has probability p**n if the band is worn,
    where p is how often this wearer's value repeated lately. Alarm when that falls below alpha.
    """
    limits: list[float] = []
    for k, run in enumerate(runs):
        recent = [r.length for r in runs[:k] if run.start - r.start <= ADAPT_WINDOW_S]
        if len(recent) < ADAPT_MIN_RUNS:
            limits.append(FLAT_LIMIT_S)
            continue
        mean_readings = max(1.0, sum(recent) / len(recent) / READING_S)
        p = 1 - 1 / (mean_readings + 1)
        limits.append(min(ADAPT_MAX_S, max(ADAPT_MIN_S, READING_S * math.log(alpha) / math.log(p))))
    return limits


FIXED_GRID = [float(n) for n in range(3, 61)]


def interpolate_fixed(curve: list[tuple[float, float]], delay: float) -> float:
    """Refused share of the fixed rule at a given mean delay; curve is (delay, refused) sorted by delay."""
    for (d0, r0), (d1, r1) in itertools.pairwise(curve):
        if d0 <= delay <= d1:
            return r0 + (delay - d0) / (d1 - d0) * (r1 - r0)
    return math.nan


@dataclass(frozen=True)
class Totals:
    time: float
    refused: float
    delay: float


def person_totals_fixed(runs: list[Run]) -> list[Totals]:
    return [
        Totals(
            sum(r.length for r in runs),
            sum(refused(r.length, n) for r in runs),
            sum(delay_area(r.length, n) for r in runs),
        )
        for n in FIXED_GRID
    ]


def person_totals_adaptive(runs: list[Run], alpha: float) -> Totals:
    limits = adaptive_limits(runs, alpha)
    return Totals(
        sum(r.length for r in runs),
        sum(refused(r.length, n) for r, n in zip(runs, limits, strict=True)),
        sum(delay_area(r.length, n) for r, n in zip(runs, limits, strict=True)),
    )


def compare(fixed: list[list[Totals]], adaptive: list[Totals]) -> tuple[float, float, float, float]:
    """Adaptive delay, adaptive refused share, fixed refused share at the same delay, relative cut."""
    time = sum(a.time for a in adaptive)
    delay = sum(a.delay for a in adaptive) / time
    share = sum(a.refused for a in adaptive) / time
    curve = [
        (sum(p[i].delay for p in fixed) / time, sum(p[i].refused for p in fixed) / time) for i in range(len(FIXED_GRID))
    ]
    base = interpolate_fixed(curve, delay)
    return delay, share, base, 1 - share / base if base > 0 else math.nan


ALPHAS = (0.1, 0.03, 0.01, 0.003)


def adaptive_table(people: dict[str, list[Run]]) -> list[str]:
    names = sorted(people)
    fixed = [person_totals_fixed(people[n]) for n in names]
    rng = random.Random(SEED)
    lines = [
        "| Alpha | Mean wait (s) | Adaptive refuses | Fixed refuses at that wait | Cut "
        "| 95% interval | Even wearers | Odd wearers |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for alpha in ALPHAS:
        adaptive = [person_totals_adaptive(people[n], alpha) for n in names]
        delay, share, base, cut = compare(fixed, adaptive)
        cuts = []
        for _ in range(BOOTSTRAP):
            pick = [rng.randrange(len(names)) for _ in names]
            c = compare([fixed[i] for i in pick], [adaptive[i] for i in pick])[3]
            if not math.isnan(c):
                cuts.append(c)
        cuts.sort()
        low, high = cuts[int(0.025 * len(cuts))], cuts[int(0.975 * len(cuts)) - 1]
        halves = [compare(fixed[h::2], adaptive[h::2])[3] for h in (0, 1)]
        lines.append(
            f"| {alpha} | {delay:.1f} | {share * 100:.2f}% | {base * 100:.2f}% | {cut * 100:.0f}% | "
            f"{low * 100:.0f}% to {high * 100:.0f}% | {halves[0] * 100:.0f}% | {halves[1] * 100:.0f}% |"
        )
    return lines


def render() -> str:
    people = load_external()
    parts = [
        "Fitbit Air captures, one wearer. Rule: a value unchanged for the limit means off the wrist.",
        "",
        *air_tables(),
        "",
        "Fitbit Charge 6 recordings of other people, same rule applied to completed stretches.",
        "",
        *external_table(people),
        "",
        "Adaptive rule against the fixed rule, same people, matched on the mean wait.",
        "",
        *adaptive_table(people),
    ]
    return "\n".join(parts) + "\n"


if __name__ == "__main__":
    print(render(), end="")
