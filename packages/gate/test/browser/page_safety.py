"""What the page does with actions it cannot show plainly: no button, and the hidden part made visible."""
import json
import subprocess
import sys

from playwright.sync_api import sync_playwright

from common import GATE, SCRATCH, scratch_env, free_port

PORT = free_port()
results = []


def check(name, ok, detail=""):
    results.append((name, ok))
    print(("PASS " if ok else "FAIL ") + name + (f"  {detail}" if detail and not ok else ""))


home, env = scratch_env("safety")
tsx = GATE.parents[1] / "node_modules" / ".bin" / "tsx"
base = {"v": 2, "kind": "run", "for": "gate_local_1", "nonce": "A" * 43, "asked": "2026-12-25T10:00:00Z", "until": "2099-01-01T00:00:00Z",
        "argv": ["/bin/echo", "hi"], "cwd": "/tmp", "commit": "none", "dirty": [], "script": "none", "scriptSha256": "none"}
pay = {"v": 2, "kind": "pay", "for": "gate_local_1", "nonce": "B" * 43, "asked": "2026-12-25T10:00:00Z", "until": "2099-01-01T00:00:00Z",
       "payee": "Maple Power", "amount": "42.00", "currency": "USD", "memo": ""}

cases = {
    "a direction override in the command": ({**base, "argv": ["/bin/echo", "safe\u202e txt.sh"]}, "[U+202E]"),
    "a zero-width space in a path": ({**base, "cwd": "/tmp/a\u200bb"}, "[U+200B]"),
    "mixed alphabets in the payee": ({**pay, "payee": "Maple Pоwer"}, "mixes alphabets"),
    "an unknown kind": ({**base, "kind": "transfer"}, "not one this page knows how to show"),
    "an extra field it would not show": ({**base, "sudo": "yes"}, "cannot be shown"),
    "an expired request": ({**base, "until": "2026-12-25T10:05:00Z"}, "already expired"),
}

with sync_playwright() as p:
    browser = p.chromium.launch()
    for name, (action, expected) in cases.items():
        msg = home / "msg.json"
        msg.write_text(json.dumps({"type": "ask", "action": action, "credentialId": "AAAA", "executor": "gate_local_1"}))
        server = subprocess.Popen([str(tsx), str(GATE / "test" / "browser" / "serve-message.ts"), str(PORT), str(msg)], stdout=subprocess.PIPE, text=True, env=env)
        link = server.stdout.readline().split()[1]
        page = browser.new_page(viewport={"width": 390, "height": 844})
        page.goto(link)
        page.get_by_role("button", name="No").wait_for()
        yes = page.get_by_role("button", name="Approve with fingerprint")
        check(f"{name}: no approve button", yes.is_disabled())
        check(f"{name}: says why or shows the code", expected in page.inner_text("body"), page.inner_text("body")[:200])
        if name == "a direction override in the command":
            page.screenshot(path=str(home / "unsafe.png"))
        page.get_by_role("button", name="No").click()
        server.wait(timeout=20)
        page.close()
    browser.close()

passed = sum(ok for _, ok in results)
print(f"{passed}/{len(results)} browser checks passed")
sys.exit(0 if passed == len(results) else 1)
