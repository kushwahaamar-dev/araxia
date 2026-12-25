import stat
import subprocess
import sys
from pathlib import Path

from tests.helpers import ROOT, ask, bridge


def test_recorded_worn_capture_says_ready_and_says_recorded(scratch: Path) -> None:
    with bridge(scratch, "--replay", "capture/hr_worn_4.jsonl", "--stop-at", "100") as path:
        answer = ask(path)
    assert answer["source"] == "recorded"
    assert answer["state"] == "READY"


def test_recorded_taken_off_capture_says_flat_once_the_limit_has_passed(scratch: Path) -> None:
    with bridge(scratch, "--replay", "capture/hr_offwrist.jsonl", "--stop-at", "40") as path:
        answer = ask(path)
    assert answer["state"] == "FLAT"
    assert answer["flat_ms"] > 15000  # type: ignore[operator]


def test_recorded_run_before_the_limit_is_still_ready(scratch: Path) -> None:
    with bridge(scratch, "--replay", "capture/hr_offwrist.jsonl", "--stop-at", "14") as path:
        assert ask(path)["state"] == "READY"


def test_a_running_recording_changes_its_answer_as_time_passes(scratch: Path) -> None:
    import time

    with bridge(scratch, "--replay", "capture/hr_offwrist.jsonl", "--speed", "30") as path:
        seen = set()
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline and "FLAT" not in seen:
            seen.add(ask(path)["state"])
            time.sleep(0.05)
    assert {"FLAT"} <= seen


def test_the_socket_is_private_and_removed_on_exit(scratch: Path) -> None:
    with bridge(scratch, "--replay", "capture/hr_worn_4.jsonl", "--stop-at", "10") as path:
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
        assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
    assert not path.exists()


def test_it_needs_exactly_one_source() -> None:
    for args in ([], ["--address", "x", "--replay", "y"]):
        done = subprocess.run([sys.executable, "-m", "bridge.main", *args], cwd=ROOT, capture_output=True)
        assert done.returncode == 2
