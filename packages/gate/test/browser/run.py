"""Runs every browser test. Needs Python Playwright with Chromium and a built gate (npm run build -w @araxia/gate)."""
import os
import subprocess
import sys
from pathlib import Path

here = Path(__file__).parent
env = {**os.environ, "PYTHONPATH": str(here)}
failed = [s for s in ("local.py", "phone.py", "hook.py", "page_safety.py") if subprocess.run([sys.executable, str(here / s)], env=env).returncode != 0]
print("failed: " + ", ".join(failed) if failed else "all browser tests passed")
sys.exit(1 if failed else 0)
