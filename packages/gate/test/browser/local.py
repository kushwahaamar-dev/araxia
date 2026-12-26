"""Setup, approve, refuse, replay and tamper through the localhost page, with Chrome's virtual authenticator as the fingerprint."""
import json
import os
import subprocess
import sys

from playwright.sync_api import sync_playwright

from common import Araxia, BUNDLE, scratch_env, virtual_authenticator, free_port

PORT = free_port()
results = []


def check(name, ok, detail=""):
    results.append((name, ok))
    print(("PASS " if ok else "FAIL ") + name + (f"  {detail}" if detail and not ok else ""))


home, env = scratch_env("local")
work = home / "work"
work.mkdir()

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    page = ctx.new_page()
    virtual_authenticator(ctx, page)

    # setup: enroll, then one approval that proves the key signs
    setup = Araxia(["setup", "--port", str(PORT), "--hook", "no"], env)
    page.goto(setup.link())
    page.get_by_role("button", name="Create the key on this device").click()
    try:
        link2 = setup.link()
    except Exception:
        print("".join(setup.log)); raise
    page.goto("about:blank")
    page.goto(link2)
    page.get_by_text("Confirm with your key").first.wait_for()
    page.get_by_role("button", name="Approve with fingerprint").click()
    page.get_by_text("Approved").wait_for()
    page.screenshot(path=str(home / "approved.png"))
    code, out, err = setup.finish()
    check("setup finishes", code == 0, err)

    def ask(args, decide, cwd=work):
        a = Araxia(args, env, cwd=cwd)
        page.goto("about:blank")
        page.goto(a.link())
        try:
            decide(page)
        except Exception:
            print("PAGE:", page.inner_text("body")[:600]); print("GATE:", "".join(a.log)); raise
        return a.finish()

    # approve a command: it runs once and its output comes through
    code, out, err = ask(["run", "--", "echo", "hello there"], lambda pg: (pg.get_by_text("hello there").first.wait_for(), pg.screenshot(path=str(home / "ask.png")), pg.get_by_role("button", name="Approve with fingerprint").click()))
    check("approved command runs", code == 0 and out.strip() == "hello there", err)
    if os.environ.get("ARAXIA_TRANSCRIPT"):
        print(err)

    # refuse with a note: one tap, the agent reads the note
    def refuse(pg):
        pg.get_by_label("If you say no").fill("not on a Friday")
        pg.get_by_role("button", name="No").click()
    code, out, err = ask(["run", "--", "echo", "never"], refuse)
    check("refusal carries the note", code == 3 and "not on a Friday" in err and out == "", err)

    # a second refusal in a row pauses asking
    code, out, err = ask(["run", "--", "echo", "never2"], lambda pg: pg.get_by_role("button", name="No").click())
    check("second refusal", code == 3, err)
    third = Araxia(["run", "--", "echo", "never3"], env, cwd=work)
    code, out, err = third.finish()
    check("asking is paused after two refusals", code == 3 and "paused" in err, err)

    # lifting the pause takes the fingerprint too, because any program can open a terminal
    resume = Araxia(["resume"], env)
    page.goto("about:blank")
    page.goto(resume.link())
    page.get_by_text("Confirm with your key").first.wait_for()
    page.get_by_role("button", name="Approve with fingerprint").click()
    page.get_by_text("Approved").wait_for()
    code, out, err = resume.finish()
    check("resume needs the fingerprint and lifts the pause", code == 0 and "allowed again" in err, err)
    # three agents ask at once: one question is open at a time, each gets its own answer
    procs = [Araxia(["run", "--", "echo", f"agent {i}"], env, cwd=work) for i in range(3)]
    import time
    outputs = {}
    waiting = dict(enumerate(procs))
    for round_ in range(3):
        deadline = time.time() + 25
        first = None
        while first is None and time.time() < deadline:
            for i, a in waiting.items():
                link = a.poll_link()
                if link:
                    first = (i, a, link)
                    break
            time.sleep(0.1)
        i, a, link = first
        if round_ == 0:
            time.sleep(1.0)
            check("only one question is open while the others wait", all(o.poll_link() is None for k, o in waiting.items() if k != i))
        page.goto("about:blank")
        page.goto(link)
        page.get_by_text(f"agent {i}").first.wait_for()
        page.get_by_role("button", name="Approve with fingerprint").click()
        page.get_by_text("Approved").wait_for()
        outputs[i] = a.finish()[1].strip()
        del waiting[i]
    check("each of three simultaneous asks ran its own command once", outputs == {0: "agent 0", 1: "agent 1", 2: "agent 2"}, str(outputs))

    # the log and the receipts
    log = subprocess.run(["node", str(BUNDLE), "log"], env=env, capture_output=True, text=True)
    check("log lists asks, approvals and runs", log.stderr.count(" ran ") >= 4 and "approved" in log.stderr, log.stderr)
    nonce = [l for l in (home / ".araxia" / "receipts").iterdir()][0].stem
    ver = subprocess.run(["node", str(BUNDLE), "verify", nonce], env=env, capture_output=True, text=True)
    check("a stored receipt verifies against the pinned key", ver.returncode == 0 and "Every check passed" in ver.stderr, ver.stderr)
    if os.environ.get("ARAXIA_TRANSCRIPT"):
        print(log.stderr)
        print(ver.stderr)
    browser.close()

passed = sum(ok for _, ok in results)
print(f"{passed}/{len(results)} browser checks passed")
sys.exit(0 if passed == len(results) else 1)
