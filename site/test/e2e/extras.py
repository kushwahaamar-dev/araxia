"""The checks that are not the happy path.

    python3 extras.py <shots-dir>

No JavaScript, no passkey support (Chrome, Firefox and WebKit), reduced motion, keyboard only, 200 and 400 percent zoom,
and the accessibility tree. Needs the dev server on http://localhost:42030.
"""
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = os.environ.get("ARAXIA_SITE", "http://localhost:42030")
shots = Path(sys.argv[1])
shots.mkdir(parents=True, exist_ok=True)
fails = []


def check(ok, what):
    print(("ok   " if ok else "FAIL ") + what, flush=True)
    if not ok:
        fails.append(what)


def until(page, fn, timeout=30):
    import time
    end = time.time() + timeout
    while time.time() < end:
        if fn():
            return True
        page.wait_for_timeout(150)
    return False


def authenticator(ctx, page):
    cdp = ctx.new_cdp_session(page)
    cdp.send("WebAuthn.enable")
    cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {
        "protocol": "ctap2", "transport": "internal", "hasResidentKey": False,
        "hasUserVerification": True, "isUserVerified": True, "automaticPresenceSimulation": True}})


with sync_playwright() as p:
    # no passkey support: the recorded run plays instead, in all three engines
    for engine in ("chromium", "firefox", "webkit"):
        browser = getattr(p, engine).launch()
        ctx = browser.new_context(viewport={"width": 390, "height": 844})
        ctx.add_init_script("delete window.PublicKeyCredential;")
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(BASE + "/")
        until(page, lambda: "recorded" in page.locator("#status").inner_text().lower() or "passkeys" in page.locator("#status").inner_text())
        check("passkeys" in page.locator("#status").inner_text(), f"{engine} without passkeys: says so")
        page.screenshot(path=str(shots / f"nopasskey-{engine}-1.png"))
        page.click("[data-approve]")
        check(until(page, lambda: page.locator("#cheats").is_visible()), f"{engine} without passkeys: recorded run signs")
        check("ecorded" in page.locator("#status").inner_text(), f"{engine} without passkeys: labelled as recorded")
        page.click("[data-cheat=amount]")
        check(until(page, lambda: page.locator("#verdict").inner_text() != ""), f"{engine} without passkeys: recorded answer shows")
        page.wait_for_timeout(900)
        page.screenshot(path=str(shots / f"nopasskey-{engine}-2.png"))
        page.click("[data-cheat=twice]")
        until(page, lambda: "already" in page.locator("#verdict").inner_text())
        check("already" in page.locator("#verdict").inner_text(), f"{engine} without passkeys: replay refused")
        check(not errors, f"{engine} without passkeys: no page errors {errors}")
        browser.close()

    # firefox and webkit with whatever passkey support they have: the page loads and the first screen is intact
    for engine in ("firefox", "webkit"):
        browser = getattr(p, engine).launch()
        page = browser.new_page(viewport={"width": 390, "height": 844})
        page.goto(BASE + "/")
        page.wait_for_timeout(800)
        check(page.locator("#thumb").is_visible() or "passkeys" in page.locator("#status").inner_text(), f"{engine} native: first screen offers the button or the recorded run")
        page.screenshot(path=str(shots / f"native-{engine}-first.png"))
        browser.close()

    # no JavaScript at all
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, java_script_enabled=False)
    page = ctx.new_page()
    page.goto(BASE + "/")
    check(page.locator("#recorded table").is_visible(), "no JavaScript: the recorded run is a plain table")
    check(not page.locator(".tabs").is_visible(), "no JavaScript: the copy tabs that need script are hidden")
    check(page.locator("noscript").count() > 0 and "JavaScript" in page.locator("noscript").first.inner_html(), "no JavaScript: says what is missing")
    page.screenshot(path=str(shots / "nojs.png"), full_page=True)
    for path in ("/spec", "/band", "/verify"):
        page.goto(BASE + path)
        check(page.locator("h1").count() == 1, f"no JavaScript: {path} still has its text")
    browser.close()

    # reduced motion: nothing is left half drawn
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
    page = ctx.new_page()
    authenticator(ctx, page)
    page.goto(BASE + "/")
    page.wait_for_selector("#thumb:not([hidden])")
    page.click("[data-approve]")
    until(page, lambda: "Approve" in page.locator("[data-approve]").inner_text())
    page.click("[data-approve]")
    page.wait_for_selector("#cheats:not([hidden])")
    offset = page.evaluate("getComputedStyle(document.querySelector('#sheet-white [data-mark] path')).strokeDashoffset")
    check(offset in ("0px", "0"), f"reduced motion: the mark is already drawn ({offset})")
    page.click("[data-cheat=amount]")
    until(page, lambda: page.locator("#verdict").inner_text() != "")
    check(float(page.evaluate("getComputedStyle(document.querySelector('#stamp')).opacity")) > 0.5, "reduced motion: the stamp shows without its animation")
    check(page.evaluate("getComputedStyle(document.documentElement).scrollBehavior") == "auto", "reduced motion: no smooth scrolling")
    browser.close()

    # keyboard only
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 390, "height": 844})
    page = ctx.new_page()
    authenticator(ctx, page)
    page.goto(BASE + "/")
    page.wait_for_selector("#thumb:not([hidden])")
    order = []
    for _ in range(14):
        page.keyboard.press("Tab")
        order.append(page.evaluate("document.activeElement.textContent.trim().slice(0,24) || document.activeElement.tagName"))
        if page.evaluate("document.activeElement.hasAttribute('data-approve')"):
            break
    check(page.evaluate("document.activeElement.hasAttribute('data-approve')"), f"keyboard: Tab reaches the button ({' > '.join(order)})")
    page.keyboard.press("Enter")
    until(page, lambda: "Approve" in page.locator("[data-approve]").inner_text())
    page.focus("[data-approve]")
    page.keyboard.press("Enter")
    check(until(page, lambda: page.locator("#cheats").is_visible()), "keyboard: both touches by keyboard")
    page.focus("[data-cheat=amount]")
    page.keyboard.press("Enter")
    check(until(page, lambda: page.locator("#verdict").inner_text() != ""), "keyboard: a cheat by keyboard")
    page.keyboard.press("Shift+Tab")
    page.focus("[data-tab=canary]")
    page.keyboard.press("Space")
    check(page.locator("[data-tab=canary]").get_attribute("aria-pressed") == "true", "keyboard: a copy can be lifted with Space")
    check(page.locator("#sheet-canary").get_attribute("inert") is None and page.locator("#sheet-white").get_attribute("inert") is not None, "keyboard: only the visible copy can be reached")
    tree = page.locator("body").aria_snapshot()
    Path(shots / "aria-home.txt").write_text(tree)
    check("Pay to" in tree and "Maple Power" in tree, "screen reader: the visible copy reads out its fields")
    check(tree.count("Pay to") == 1, f"screen reader: hidden copies are not read as well ({tree.count('Pay to')} copies of the form)")
    browser.close()

    # zoom: 200 percent of a 1280 wide window, then 400 percent (320 css pixels)
    browser = p.chromium.launch()
    for w, h in ((640, 400), (320, 256)):
        ctx = browser.new_context(viewport={"width": w, "height": h}, device_scale_factor=2)
        page = ctx.new_page()
        for path in ("/", "/verify", "/spec", "/band"):
            page.goto(BASE + path)
            page.wait_for_timeout(500)
            over = page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
            check(over <= 0, f"zoom {1280 // w * 100}%: {path} has no sideways scroll ({over}px)")
        page.goto(BASE + "/")
        page.screenshot(path=str(shots / f"zoom-{w}.png"))
        ctx.close()
    browser.close()

print("FAILED: " + "; ".join(fails) if fails else "all extras passed")
sys.exit(1 if fails else 0)
