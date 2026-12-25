"""A phone-sized browser pairs by the QR link and approves through the mailbox; the gate only ever talks to the mailbox."""
import sys

from playwright.sync_api import sync_playwright

from common import Araxia, scratch_env, start_box, virtual_authenticator, free_port

LOCAL_PORT = free_port()
BOX_PORT = free_port()
results = []


def check(name, ok, detail=""):
    results.append((name, ok))
    print(("PASS " if ok else "FAIL ") + name + (f"  {detail}" if detail and not ok else ""))


home, env = scratch_env("phone")
work = home / "work"
work.mkdir()
start_box(BOX_PORT)

with sync_playwright() as p:
    browser = p.chromium.launch()
    laptop_ctx = browser.new_context()
    laptop = laptop_ctx.new_page()
    virtual_authenticator(laptop_ctx, laptop)
    phone_ctx = browser.new_context(**p.devices["iPhone 13"])
    phone = phone_ctx.new_page()
    virtual_authenticator(phone_ctx, phone)

    def laptop_approve(a):
        laptop.goto("about:blank")
        laptop.goto(a.link())
        laptop.get_by_role("button", name="Approve with fingerprint").click()
        laptop.get_by_text("Approved").wait_for()

    # The laptop key first (setup), so that pairing a phone has to be approved by an existing key.
    setup = Araxia(["setup", "--port", str(LOCAL_PORT), "--hook", "no"], env)
    laptop.goto(setup.link())
    laptop.get_by_role("button", name="Create the key on this device").click()
    laptop.get_by_text("Paired").wait_for()
    laptop.goto("about:blank")
    laptop.goto(setup.link())
    laptop.get_by_role("button", name="Approve with fingerprint").click()
    laptop.get_by_text("Approved").wait_for()
    check("laptop setup", setup.finish()[0] == 0)

    pair = Araxia(["pair", "--site", f"http://localhost:{BOX_PORT}"], env)
    laptop.goto("about:blank")
    laptop.goto(pair.link())  # pairing a phone asks the laptop key first
    laptop.get_by_text("araxia", exact=False).first.wait_for()
    laptop.get_by_role("button", name="Approve with fingerprint").click()
    laptop.get_by_text("Approved").wait_for()

    phone.goto(pair.link())  # the QR code's link
    phone.get_by_role("button", name="Create the key on this device").click()
    phone.get_by_role("button", name="Approve with fingerprint").wait_for()  # the gate's proof-of-signing request arrives on the open page
    phone.screenshot(path=str(home / "phone-ask.png"))
    phone.get_by_role("button", name="Approve with fingerprint").click()
    try:
        phone.get_by_text("Approved").wait_for(timeout=8000)
    except Exception:
        print("PHONE:", phone.inner_text("body")[:700]); print("GATE:", "".join(pair.log)); raise
    code, out, err = pair.finish()
    check("phone pairs and signs once", code == 0 and "Phone paired" in err, err)

    run = Araxia(["run", "--via", "phone", "--", "echo", "from the phone"], env, cwd=work)
    phone.get_by_role("button", name="Approve with fingerprint").wait_for()
    check("the page shows the command", phone.get_by_text("from the phone").first.is_visible())
    phone.get_by_role("button", name="Approve with fingerprint").click()
    code, out, err = run.finish()
    check("approval through the mailbox runs the command", code == 0 and out.strip() == "from the phone", err)

    refused = Araxia(["run", "--via", "phone", "--", "echo", "no"], env, cwd=work)
    phone.get_by_label("If you say no").fill("wrong folder")
    phone.get_by_role("button", name="No").click()
    code, out, err = refused.finish()
    check("refusal note travels back through the mailbox", code == 3 and "wrong folder" in err, err)
    browser.close()

passed = sum(ok for _, ok in results)
print(f"{passed}/{len(results)} browser checks passed")
sys.exit(0 if passed == len(results) else 1)
