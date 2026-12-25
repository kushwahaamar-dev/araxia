"""Write capture/band-recordings.json, the data behind the site's /band page.

    python -m analysis.export

tests/test_band_doc.py fails when the committed file differs from this output.
"""

from __future__ import annotations

import json

from analysis.measure import ROOT, fixed_row, load_external
from bridge.presence import FLAT_LIMIT_S, PresenceTracker
from bridge.samples import load_recording

OUT = ROOT / "capture" / "band-recordings.json"

FIELDS = {
    "limit_s": "Seconds a value may stay the same before the detector says FLAT.",
    "recordings": "Three captures from one Fitbit Air worn by one person, about one packet a second.",
    "recordings[].id": "Short name of the capture: worn, taken-off or put-back-on.",
    "recordings[].t": "Seconds since this capture's first packet, rounded to 10 ms.",
    "recordings[].bpm": "Heart rate in beats per minute, exactly as the band sent it.",
    "recordings[].flat_s": "Seconds since the value last changed, at each packet. Compare it with limit_s.",
    "recordings[].state": "The detector's answer at each packet: WARMING (no change seen yet), READY, or FLAT.",
    "recordings[].events": "What we know about what happened to the band, with the time in the same units as t.",
    "others": "Fitbit Charge 6 recordings of 66 other people, from the open QoL_Stress dataset (CC BY 4.0).",
    "others.stretches": "Completed stretches of one unchanged value, counted by whole seconds: [seconds, count].",
    "others.limits": "For each limit, the share of worn time past the limit, false alarms per hour of wear, "
    "and the mean seconds a removal would wait before FLAT.",
}

EVENTS = {
    "worn": [("start", "Recording starts with the band on a wrist. It stays on.")],
    "taken-off": [
        ("start", "Recording starts with the band on a wrist."),
        (
            "last_change",
            "The value changes for the last time. The band came off at or just after this; "
            "the exact moment was not recorded. From here it repeats the same number.",
        ),
    ],
    "put-back-on": [
        ("start", "Recording starts after the band was put back on and reconnected. It still repeats the old number."),
        ("first_change", "The value moves again: live readings have returned."),
    ],
}
FILES = {"worn": "worn_4", "taken-off": "offwrist", "put-back-on": "rewear"}


def recording(name: str) -> dict[str, object]:
    packets = load_recording(ROOT / "capture" / f"hr_{FILES[name]}.jsonl")
    t0 = packets[0].t
    tracker = PresenceTracker()
    t: list[float] = []
    bpm: list[int] = []
    flat: list[float] = []
    state: list[str] = []
    change_times = []
    for sample in packets:
        tracker.observe(sample.bpm, sample.t)
        reading = tracker.read(sample.t)
        if bpm and sample.bpm != bpm[-1]:
            change_times.append(round(sample.t - t0, 2))
        t.append(round(sample.t - t0, 2))
        bpm.append(sample.bpm)
        flat.append(round(reading.flat_s, 2))
        state.append(reading.state.value)
    marks = {"start": t[0], "last_change": change_times[-1], "first_change": change_times[0]}
    return {
        "id": name,
        "t": t,
        "bpm": bpm,
        "flat_s": flat,
        "state": state,
        "events": [{"t": marks[key], "text": text} for key, text in EVENTS[name]],
    }


def others() -> dict[str, object]:
    people = load_external()
    lengths = [r.length for runs in people.values() for r in runs]
    histogram: dict[int, int] = {}
    for length in lengths:
        histogram[int(length)] = histogram.get(int(length), 0) + 1
    limits = []
    for limit in range(3, 41):
        share, per_hour, delay, _ = fixed_row(people, float(limit))
        limits.append([limit, round(share, 4), round(per_hour, 1), round(delay, 1)])
    return {
        "device": "Fitbit Charge 6",
        "wearers": len(people),
        "hours": round(sum(lengths) / 3600, 1),
        "source": "https://physionet.org/content/qol-stress/1.1.0/",
        "stretches": [[k, histogram[k]] for k in sorted(histogram)],
        "limits": limits,
    }


def scalars_on_one_line(value: object, indent: int = 0) -> str:
    pad = "  " * indent
    if isinstance(value, dict):
        inner = ",\n".join(f"{pad}  {json.dumps(k)}: {scalars_on_one_line(v, indent + 1)}" for k, v in value.items())
        return "{\n" + inner + "\n" + pad + "}"
    if isinstance(value, list) and any(isinstance(v, dict) for v in value):
        inner = ",\n".join(f"{pad}  {scalars_on_one_line(v, indent + 1)}" for v in value)
        return "[\n" + inner + "\n" + pad + "]"
    return json.dumps(value, separators=(",", ":"))


def render() -> str:
    document = {
        "format": 1,
        "fields": FIELDS,
        "limit_s": FLAT_LIMIT_S,
        "recordings": [recording(n) for n in FILES],
        "others": others(),
    }
    return scalars_on_one_line(document) + "\n"


if __name__ == "__main__":
    OUT.write_text(render())
    print(f"wrote {OUT}")
