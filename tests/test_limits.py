"""What the band cannot stop. Each test shows the detector saying READY (or missing the event).

docs/band.md quotes these by name.
"""

import dataclasses
import json
import random
from pathlib import Path

from bridge.presence import FLAT_LIMIT_S, PresenceTracker, State
from bridge.samples import Sample, load_recording

ROOT = Path(__file__).resolve().parents[1]


def states(packets: list[Sample]) -> list[State]:
    tracker = PresenceTracker()
    out = []
    for sample in packets:
        tracker.observe(sample.bpm, sample.t)
        out.append(tracker.read(sample.t).state)
    return out


def external_wearer(index: int, seconds: int | None = None) -> list[Sample]:
    """One person's recorded readings, held for each second so they look like the band's 1 Hz stream."""
    raw = json.loads((ROOT / "analysis" / "data" / "qol-fitbit-hr.json").read_text())
    person = raw["participants"][index]
    t, bpm = person["t"], person["bpm"]
    out: list[Sample] = []
    for i, start in enumerate(t):
        end = t[i + 1] if i + 1 < len(t) and t[i + 1] - start <= 5 else start + 1
        out += [Sample(float(s), bpm[i]) for s in range(start, end)]
        if seconds is not None and len(out) >= seconds:
            return out[:seconds]
    return out


def shifted(packets: list[Sample], by: float) -> list[Sample]:
    first = packets[0].t
    return [dataclasses.replace(p, t=by + p.t - first) for p in packets]


def test_a_replayed_recording_reads_ready() -> None:
    old = load_recording(ROOT / "capture" / "hr_worn_4.jsonl")
    replayed = shifted(old, by=1_000_000.0)  # the same packets, sent again much later
    assert set(states(replayed)[2:]) == {State.READY}


def test_a_made_up_heart_rate_reads_ready() -> None:
    rng = random.Random(7)
    bpm = 70
    packets = []
    for second in range(600):
        if second % 2 == 0:
            bpm = min(120, max(50, bpm + rng.choice([-2, -1, 1, 2])))
        packets.append(Sample(float(second), bpm))
    assert set(states(packets)[5:]) == {State.READY}


def test_two_numbers_taking_turns_read_ready() -> None:
    packets = [Sample(float(s), 70 + (s // 2) % 2) for s in range(300)]
    assert set(states(packets)[5:]) == {State.READY}


def test_sixty_six_other_wearers_all_read_ready_nearly_all_the_time() -> None:
    shares = []
    for index in range(66):
        s = [x for x in states(external_wearer(index)) if x is not State.WARMING]
        shares.append(s.count(State.READY) / len(s))
    assert min(shares) > 0.85
    assert sum(shares) / len(shares) > 0.97


def hand_over(gap_s: int) -> list[Sample]:
    """Wearer A for a minute, the band repeats A's last value for gap_s seconds, then wearer B."""
    a = load_recording(ROOT / "capture" / "hr_worn_4.jsonl")[:60]
    held = [Sample(a[-1].t + 1 + i, a[-1].bpm) for i in range(gap_s)]
    b = shifted(external_wearer(3, 120), by=held[-1].t + 1 if held else a[-1].t + 1)
    return [*a, *held, *b]


def test_a_hand_over_shorter_than_the_limit_is_never_noticed() -> None:
    s = states(hand_over(int(FLAT_LIMIT_S) - 3))
    assert State.FLAT not in s
    assert s[-1] is State.READY


def test_a_hand_over_longer_than_the_limit_is_noticed_while_it_lasts() -> None:
    packets = hand_over(int(FLAT_LIMIT_S) + 10)
    s = states(packets)
    assert State.FLAT in s
    assert s[-1] is State.READY  # and the new wearer is accepted as soon as the value moves


def test_a_packet_carries_no_sign_of_where_it_came_from() -> None:
    assert [f.name for f in dataclasses.fields(Sample)] == ["t", "bpm"]


def test_the_heart_rate_characteristic_offers_only_plain_notifications() -> None:
    gatt = json.loads((ROOT / "capture" / "gatt_sharing_on.json").read_text())
    heart_rate = next(c for s in gatt["services"] for c in s["characteristics"] if c["uuid"].startswith("00002a37"))
    assert heart_rate["properties"] == ["notify"]
