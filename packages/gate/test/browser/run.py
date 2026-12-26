"""Runs every browser test. Needs Python Playwright with Chromium and a built gate (npm run build -w @araxia/gate)."""
import os
import subprocess
import sys
from pathlib import Path

here = Path(__file__).parent
env = {**os.environ, "PYTHONPATH": str(here)}
scripts = ("local.py", "phone.py", "phone.py short", "hook.py", "page_safety.py")
failed = [s for s in scripts if subprocess.run([sys.executable, str(here / s.split()[0]), *s.split()[1:]], env=env).returncode != 0]
print("failed: " + ", ".join(failed) if failed else "all browser tests passed")
sys.exit(1 if failed else 0)
