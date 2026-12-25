import functools
import re
from pathlib import Path

import pytest

from analysis import export, measure

ROOT = Path(__file__).resolve().parents[1]


@functools.cache
def rendered() -> str:
    return measure.render()


DOC = (ROOT / "docs" / "band.md").read_text()


def test_the_tables_in_the_document_are_what_the_script_prints() -> None:
    match = re.search(r"<!-- measurements:begin -->\n(.*)\n<!-- measurements:end -->", DOC, re.S)
    assert match is not None
    assert match.group(1) + "\n" == rendered()


@pytest.mark.parametrize("quoted", ["6.89%", "45.5", "65 of 66", "15.1", "1.87%", "12.3", "0.86%", "17.2", "168 s"])
def test_numbers_quoted_in_the_text_are_in_the_tables(quoted: str) -> None:
    assert quoted in rendered()
    prose = DOC.split("<!-- measurements:begin -->")[0] + DOC.split("<!-- measurements:end -->")[1]
    assert quoted in prose


def test_the_site_file_is_what_the_script_writes() -> None:
    assert (ROOT / "capture" / "band-recordings.json").read_text() == export.render()


def test_every_field_in_the_site_file_has_a_description() -> None:
    import json

    data = json.loads(export.render())
    described = set(data["fields"])
    assert {"limit_s", "recordings", "others"} <= described
    for recording in data["recordings"]:
        for key in recording:
            if key != "id":
                assert f"recordings[].{key}" in described
    for key in data["others"]:
        assert key in ("device", "wearers", "hours", "source", "stretches", "limits") or key in described
