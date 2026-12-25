"""Records a real run for visitors whose browser cannot make passkeys.

    python3 record.py <out.json>

Starts nothing itself: run a site with ARAXIA_APPROVAL_SECONDS=20 on port 42031 first. Chrome's virtual
authenticator stands in for the fingerprint, and the till's real answers are copied down as they come.
"""
import json
import sys
from datetime import datetime, timezone

from playwright.sync_api import sync_playwright

BASE = "http://localhost:42031"
import base64


def unb64(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4)).decode()


answers = {}
info = {}


def session(p, plan):
    browser = p.chromium.launch(headless=True)
    ctx = browser.new_context(viewport={"width": 420, "height": 900})
    page = ctx.new_page()
    cdp = ctx.new_cdp_session(page)
    cdp.send("WebAuthn.enable")
    cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {
        "protocol": "ctap2", "transport": "internal", "hasResidentKey": False,
        "hasUserVerification": True, "isUserVerified": True, "automaticPresenceSimulation": True}})
    seen = []
    page.on("response", lambda r: seen.append(r) if r.url.endswith("/api/till/pay") else None)
    orders = []
    page.on("response", lambda r: orders.append(r) if r.url.endswith("/api/till/order") else None)
    page.goto(BASE + "/")
    page.wait_for_selector("#thumb:not([hidden])")
    page.click("[data-approve]")
    page.wait_for_selector("[data-approve]:has-text('Approve')")
    page.click("[data-approve]")
    page.wait_for_selector("#cheats:not([hidden])")
    page.wait_for_timeout(500)
    for kind, keys in plan:
        before = len(seen)
        page.click(f"[data-cheat={kind}]")
        want = before + len(keys)
        for _ in range(400):
            if len(seen) >= want and page.locator("[data-cheat]").first.is_enabled():
                break
            page.wait_for_timeout(250)
        for r, key in zip(seen[before:], keys):
            body = r.json()
            answers[key] = {k: body[k] for k in ("outcome", "failed", "checks", "paid")}
            if key == "real":
                receipt = json.loads(unb64(json.loads(r.request.post_data)["receipt"]))
                info["action"] = receipt["action"]
                info["signature"] = receipt["response"]["signature"]
        print(kind, [answers[k]["outcome"] for k in keys], flush=True)
    browser.close()


with sync_playwright() as p:
    session(p, [("amount", ["amount"]), ("payee", ["payee"]), ("other", ["other"]), ("twice", ["real", "twice"])])
    session(p, [("late", ["late"])])
out = {
    "recordedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
    "how": "Chrome's test authenticator played the fingerprint and a separate till answered.",
    "action": info["action"],
    "signature": info["signature"],
    "answers": answers,
}
json.dump(out, open(sys.argv[1], "w"), indent=1)
