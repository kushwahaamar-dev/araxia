import json
from pathlib import Path

from bridge.presence import FLAT_LIMIT_S, PresenceTracker, State

CAPTURE = Path(__file__).resolve().parents[1] / "capture"


def load(name: str) -> list[tuple[float, int]]:
    rows = [json.loads(line) for line in (CAPTURE / f"hr_{name}.jsonl").read_text().splitlines() if line]
    return [(r["t"], r["bpm"]) for r in rows]


def replay(name: str, limit: float = FLAT_LIMIT_S) -> list[tuple[float, State]]:
    tracker = PresenceTracker(limit)
    states = []
    for t, bpm in load(name):
        tracker.observe(bpm, t)
        states.append((t, tracker.read(t).state))
    return states


def test_nothing_heard_is_offline() -> None:
    assert PresenceTracker().read(5.0).state is State.OFFLINE


def test_first_packet_warms_until_the_value_changes() -> None:
    tracker = PresenceTracker()
    tracker.observe(70, 0.0)
    tracker.observe(70, 1.0)
    assert tracker.read(1.0).state is State.WARMING
    tracker.observe(71, 2.0)
    assert tracker.read(2.0).state is State.READY


def test_limit_is_inclusive_and_a_change_resets_it() -> None:
    tracker = PresenceTracker(10.0)
    tracker.observe(70, 0.0)
    tracker.observe(71, 1.0)
    for t in range(2, 11):
        tracker.observe(71, float(t))
    assert tracker.read(10.9).state is State.READY
    tracker.observe(71, 11.0)
    assert tracker.read(11.0).state is State.FLAT
    tracker.observe(72, 12.0)
    assert tracker.read(12.0).state is State.READY


def test_silence_then_offline() -> None:
    tracker = PresenceTracker()
    for i, bpm in enumerate([70, 71, 70, 72]):
        tracker.observe(bpm, float(i))
    assert tracker.read(3.5).state is State.READY
    assert tracker.read(6.5).state is State.SILENT
    assert tracker.read(13.5).state is State.OFFLINE


def test_disconnect_forgets_everything() -> None:
    tracker = PresenceTracker()
    for i, bpm in enumerate([70, 71, 70]):
        tracker.observe(bpm, float(i))
    tracker.disconnected()
    assert tracker.read(2.5).state is State.OFFLINE
    tracker.observe(80, 3.0)
    assert tracker.read(3.0).state is State.WARMING


def test_values_outside_30_to_220_and_late_packets_are_ignored() -> None:
    tracker = PresenceTracker()
    tracker.observe(70, 1.0)
    tracker.observe(0, 2.0)
    tracker.observe(255, 3.0)
    tracker.observe(75, 0.5)
    reading = tracker.read(3.0)
    assert reading.state is State.WARMING
    assert reading.age_s == 2.0


def test_worn_capture_is_ready_and_never_flat() -> None:
    states = replay("worn_4")
    assert states[0][1] is State.WARMING
    assert all(s is State.READY for _, s in states[2:])


def test_taken_off_capture_goes_flat_after_the_limit_and_stays() -> None:
    rows = load("offwrist")
    last_change = max(rows[i][0] for i in range(1, len(rows)) if rows[i][1] != rows[i - 1][1])
    states = replay("offwrist")
    first_flat = next(t for t, s in states if s is State.FLAT)
    assert FLAT_LIMIT_S <= first_flat - last_change <= FLAT_LIMIT_S + 1.1
    assert all(s is State.FLAT for t, s in states if t >= first_flat)


def test_put_back_on_capture_repeats_the_old_value_then_recovers() -> None:
    states = replay("rewear")
    assert states[0][1] is State.WARMING
    first_ready = next(t for t, s in states if s is State.READY)
    assert first_ready - states[0][0] > 15.0  # nothing moved for the first 21 s
    assert states[-1][1] is State.READY


def test_the_old_eight_second_limit_flags_the_wearers_own_capture() -> None:
    assert any(s is State.FLAT for _, s in replay("rewear", 8.0)[22:])
    assert all(s is State.READY for _, s in replay("rewear")[22:])
