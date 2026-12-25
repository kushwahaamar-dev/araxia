import shutil
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest


@pytest.fixture
def scratch() -> Iterator[Path]:
    """A short folder path, because a Unix socket path must stay under about 100 bytes."""
    folder = Path(tempfile.mkdtemp(prefix="ax"))
    yield folder
    shutil.rmtree(folder, ignore_errors=True)
