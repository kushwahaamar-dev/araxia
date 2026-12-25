"""Download the QoL_Stress Fitbit heart-rate file and keep only what the analysis needs.

    python -m analysis.fetch_external

The source file is checked against the SHA-256 PhysioNet publishes, then reduced to
anonymous participant numbers, seconds since each participant's first reading, and bpm.
Output: analysis/data/qol-fitbit-hr.json. Needs network; the analysis itself does not.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import urllib.request
from pathlib import Path

URL = "https://physionet-open.s3.amazonaws.com/qol-stress/1.1.0/data/fitbit_heart_rate_per_second.csv"
SHA256 = "b8b69ebbc2a2e2b13aa366d75e4ceeb4d3e698a652644a6861e820ec95ea7ccd"
OUT = Path(__file__).parent / "data" / "qol-fitbit-hr.json"
DAY = 86400


def reduce(raw: bytes) -> dict[str, object]:
    by_user: dict[str, list[tuple[int, int]]] = {}
    for row in csv.DictReader(io.StringIO(raw.decode("utf-8-sig"))):
        h, m, s = (int(x) for x in row["time"].split(":"))
        by_user.setdefault(row["username"], []).append((h * 3600 + m * 60 + s, int(row["value"])))
    participants = []
    for number, readings in enumerate(by_user.values(), start=1):
        t: list[int] = []
        bpm: list[int] = []
        offset = -readings[0][0]
        previous = readings[0][0]
        for clock, value in readings:
            if clock < previous - DAY // 2:
                offset += DAY  # the clock passed midnight
            previous = clock
            t.append(clock + offset)
            bpm.append(value)
        participants.append({"id": f"p{number:02d}", "t": t, "bpm": bpm})
    return {
        "source": "QoL_Stress 1.1.0, fitbit_heart_rate_per_second.csv (Fitbit Charge 6)",
        "doi": "https://physionet.org/content/qol-stress/1.1.0/",
        "license": "CC BY 4.0, Calvo, Cejudo and Martin, PhysioNet",
        "sha256_of_source": SHA256,
        "participants": participants,
    }


def main() -> None:
    with urllib.request.urlopen(URL, timeout=60) as response:
        raw = response.read()
    digest = hashlib.sha256(raw).hexdigest()
    if digest != SHA256:
        raise SystemExit(f"download does not match the published checksum: {digest}")
    OUT.write_text(json.dumps(reduce(raw), separators=(",", ":")) + "\n")
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
