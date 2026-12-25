"""The whole path in Chrome with its virtual authenticator standing in for a fingerprint.

    python3 journey.py <shots-dir> [width height scheme]

Expects the site on http://localhost:42030 (npm run dev -w @araxia/site). Prints one line per step and exits 1 on the first failure.
"""
import json
import os
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = os.environ.get("ARAXIA_SITE", "http://localhost:42030")
shots = Path(sys.argv[1])
shots.mkdir(parents=True, exist_ok=True)
width, height = int(sys.argv[2]) if len(sys.argv) > 2 else 390, int(sys.argv[3]) if len(sys.argv) > 3 else 844
scheme = sys.argv[4] if len(sys.argv) > 4 else "light"
tag = f"{width}x{height}-{scheme}"


def until(fn, timeout=90):
    """Polls from the test side, because the page's CSP forbids evaluating strings."""
    import time
    end = time.time() + timeout
    while time.time() < end:
        if fn():
            return
        page.wait_for_timeout(200)
    check(False, "timed out waiting")


def check(ok, what):
    print(("ok   " if ok else "FAIL ") + what, flush=True)
    if not ok:
        sys.exit(1)


with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    ctx = browser.new_context(viewport={"width": width, "height": height}, color_scheme=scheme, device_scale_factor=2 if width < 800 else 1)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    cdp = ctx.new_cdp_session(page)
    cdp.send("WebAuthn.enable")
    cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {
        "protocol": "ctap2", "transport": "internal", "hasResidentKey": False,
        "hasUserVerification": True, "isUserVerified": True, "automaticPresenceSimulation": True}})
    page.goto(BASE + "/")
    page.wait_for_selector("#thumb:not([hidden])")
    page.screenshot(path=str(shots / f"1-first-{tag}.png"))
    page.click("[data-approve]")
    until(lambda: "Approve" in page.locator("[data-approve]").inner_text())
    page.screenshot(path=str(shots / f"2-form-{tag}.png"))
    page.click("[data-approve]")
    page.wait_for_selector("#cheats:not([hidden])")
    page.wait_for_timeout(1900)
    page.screenshot(path=str(shots / f"3-signed-{tag}.png"))
    check(page.locator("#sheet-white [data-f=markid]").inner_text().startswith("Mark "), "mark drawn on the white sheet")
    marks = {page.locator(f"#sheet-{c} [data-f=markid]").inner_text() for c in ("white", "canary", "pink", "gold")}
    check(len(marks) == 1, "same mark on all four sheets")

    def attempt(kind, expect_id, shot):
        page.click(f"[data-cheat={kind}]")
        until(lambda: page.locator("#verdict").inner_text() != "" and page.locator("[data-cheat]").first.is_enabled())
        page.wait_for_timeout(700)
        page.screenshot(path=str(shots / f"{shot}-{tag}.png"), full_page=False)
        page.locator("#form").screenshot(path=str(shots / f"{shot}-form-{tag}.png"))
        verdict = page.locator("#verdict").inner_text()
        got = page.locator("#checks li.fail").count()
        check(page.locator("#verdict").get_attribute("class").endswith("refused" if expect_id else "paid"), f"{kind}: {'refused' if expect_id else 'paid'}: {verdict}")
        if expect_id:
            ids = page.locator("#checks li.fail").first.inner_text()
            check(got >= 1, f"{kind}: one check failed: {ids[:70]}")

    attempt("amount", True, "4-amount")
    check(page.locator("#press").get_attribute("data-lay") == "canary", "changed copy laid over the shop's copy")
    check(page.locator("#sheet-white .off").count() >= 1, "the differing box is circled")
    attempt("payee", True, "5-payee")
    attempt("other", True, "6-other")
    attempt("twice", True, "7-twice")
    check("Paid once. The second handover was refused." in page.locator("#verdict").inner_text(), "twice: says the first handover was paid")
    check(page.locator("#take").is_visible(), "the receipt is offered as soon as the first handover is paid")
    check(page.locator("[data-cheat=real]").is_disabled(), "the real button is spent after the till has paid")
    check(not errors, f"no console errors {errors}")
    page.screenshot(path=str(shots / f"9-end-{tag}.png"), full_page=True)
    browser.close()
