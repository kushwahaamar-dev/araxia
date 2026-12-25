"""The README path as a new person walks it, in Chrome with a virtual authenticator for the fingerprint.

It builds the site and packs the gate when they are missing. Run: ARAXIA_SCRATCH=<folder> python3 scripts/walkthrough.py
The packed gate is started with npx from an empty folder, with a scratch HOME. It sets up, guards git push, pairs a phone-sized
browser through the site running locally, has the hook ask for a push, approves it on the "phone", runs it, refuses one,
changes a file between approval and run, and checks the receipt with the command and on /verify.
"""
import atexit, json, os, subprocess, sys, time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "packages/gate/test/browser"))
from playwright.sync_api import sync_playwright
from common import Araxia, scratch_env, virtual_authenticator, free_port

TGZ = "file:" + str(ROOT / "release/araxia.tgz")
Araxia.program = ["npx", "-y", TGZ]
SITE_PORT, LOCAL_PORT = free_port(), free_port()
results = []
def check(name, ok, detail=""):
    results.append(ok); print(("PASS " if ok else "FAIL ") + name + (f"  {detail}" if detail and not ok else ""), flush=True)

home, env = scratch_env("whole")
(home / ".claude").mkdir()
work = home / "work"; work.mkdir()
empty = home / "empty"; empty.mkdir()
subprocess.run(["node", "site/build.mjs"], cwd=ROOT, check=True)
if not (ROOT / "release/araxia.tgz").exists():
    subprocess.run(["./scripts/pack.sh"], cwd=ROOT, check=True, stdout=subprocess.DEVNULL)
site = subprocess.Popen(["node", "--import", "tsx", "dev.ts"], cwd=ROOT / "site", env={**os.environ, "PORT": str(SITE_PORT)}, stdout=subprocess.PIPE, text=True)
print("SITE PID", site.pid, "port", SITE_PORT, flush=True)
atexit.register(lambda: site.poll() is None and site.terminate())
site.stdout.readline()
SITE = f"http://localhost:{SITE_PORT}"

git = lambda *a, cwd=work: subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.test", *a], cwd=cwd, check=True, capture_output=True, text=True)
remote = home / "remote.git"
git("init", "-q", "--bare", "-b", "main", str(remote), cwd=home)
git("init", "-q", "-b", "main"); (work / "app.txt").write_text("one\n"); git("add", "-A"); git("commit", "-q", "-m", "first")
git("remote", "add", "origin", str(remote))

class Hook(Araxia):
    program = ["node", str(home / ".araxia" / "bin" / "araxia.mjs")]

def payload(command):
    return json.dumps({"session_id": "s1", "cwd": str(work), "hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": {"command": command}})

with sync_playwright() as p:
    browser = p.chromium.launch()
    lctx = browser.new_context(); laptop = lctx.new_page(); virtual_authenticator(lctx, laptop)
    pctx = browser.new_context(**p.devices["iPhone 13"]); phone = pctx.new_page(); virtual_authenticator(pctx, phone)
    btn = lambda pg: pg.get_by_role("button", name="Approve with fingerprint")

    r = subprocess.run(["npx", "-y", TGZ, "status"], cwd=empty, env=env, capture_output=True, text=True, timeout=90)
    check("npx from an empty folder says not set up", "Not set up" in r.stdout + r.stderr, r.stderr[-300:])
    check("and leaves nothing behind", [x.name for x in empty.iterdir()] == [])

    s = Araxia(["setup", "--port", str(LOCAL_PORT), "--hook", "yes"], env, cwd=empty, tty=True)
    laptop.goto(s.link()); laptop.get_by_role("button", name="Create the key on this device").click(); laptop.get_by_text("Paired").wait_for()
    laptop.goto("about:blank"); laptop.goto(s.link()); btn(laptop).click(); laptop.get_by_text("Approved").wait_for()
    code, out, err = s.finish(); print(err[-900:])
    check("setup ends cleanly", code == 0, err[-300:])
    settings = home / ".claude" / "settings.json"
    check("hook lines were added", settings.exists() and "araxia" in settings.read_text(), "no settings")

    def approve_local(a):
        laptop.goto("about:blank"); laptop.goto(a.link()); btn(laptop).click(); laptop.get_by_text("Approved").wait_for()
    g = Araxia(["guard", "add", "git push"], env, cwd=work); code, out, err = g.finish()
    check("guard add git push", code == 0, err)
    g = Araxia(["guard", "list"], env, cwd=work); code, out, err = g.finish(); check("git push is listed", "git push" in out + err, out + err)

    pair = Araxia(["pair", "--site", SITE], env, cwd=work, tty=True)
    approve_local(pair)
    phone.goto(pair.link())
    phone.get_by_role("button", name="Create the key on this device").click()
    btn(phone).wait_for(); btn(phone).click(); phone.get_by_text("Approved").wait_for(timeout=10000)
    code, out, err = pair.finish(); check("phone pairs", code == 0 and "Phone paired" in err, err[-300:])
    phone.screenshot(path=str(home / "phone-after-pair.png"))

    def hook(command, decide):
        h = Hook(["hook"], env, cwd=work, stdin=payload(command))
        if decide: decide(h)
        code, out, err = h.finish()
        return code, (json.loads(out) if out.strip() else None), err
    # a harmless one
    code, out, err = hook("ls", None); check("ls passes untouched", code == 0 and out is None, err)

    # git push approved on the phone
    (work / "app.txt").write_text("two\n"); git("commit", "-qam", "second")
    h = Hook(["hook"], env, cwd=work, stdin=payload("git push origin main"))
    time.sleep(0.5)
    try:
        btn(phone).wait_for(timeout=15000)
    except Exception:
        print("PHONE:", phone.inner_text("body")[:600]); print("GATE:", "".join(h.log)); raise
    phone.screenshot(path=str(home / "phone-git-push.png"))
    body = phone.inner_text("body")
    check("phone shows git push and the folder", "push" in body and str(work.resolve()) in body.replace("\n", ""))
    btn(phone).click()
    code, out, err = h.finish()
    spec = (json.loads(out) if out.strip() else {}).get("hookSpecificOutput", {})
    check("hook allows with rewrite", code == 0 and spec.get("permissionDecision") == "allow", out + err)
    cmd = spec["updatedInput"]["command"]; print("REWRITTEN:", cmd)
    run = lambda c: subprocess.run(c, shell=True, cwd=work, env=env, capture_output=True, text=True, timeout=60)
    r1 = run(cmd)
    pushed = git("rev-parse", "main", cwd=remote).stdout.strip() == git("rev-parse", "main").stdout.strip()
    check("push ran and reached the remote", r1.returncode == 0 and pushed, r1.stderr[-300:])
    r2 = run(cmd); check("second run of the same approval refused", r2.returncode != 0, r2.stdout + r2.stderr)
    print("second:", (r2.stderr or r2.stdout)[:200])

    # refuse one
    (work / "app.txt").write_text("three\n"); git("commit", "-qam", "third")
    h = Hook(["hook"], env, cwd=work, stdin=payload("git push origin main"))
    btn(phone).wait_for(timeout=15000)
    phone.get_by_label("If you say no").fill("not now"); phone.get_by_role("button", name="No").click()
    code, out, err = h.finish()
    spec = json.loads(out)["hookSpecificOutput"]
    check("refusal denies with the note", spec["permissionDecision"] == "deny" and "not now" in spec["permissionDecisionReason"], out)
    check("remote did not move", git("rev-parse", "main", cwd=remote).stdout.strip() != git("rev-parse", "main").stdout.strip())

    # change a file between approval and run
    (work / "app.txt").write_text("four\n"); git("commit", "-qam", "fourth")
    (work / "notes.txt").write_text("before\n")
    h = Hook(["hook"], env, cwd=work, stdin=payload("git push origin main"))
    btn(phone).wait_for(timeout=15000); btn(phone).click()
    code, out, err = h.finish(); cmd = json.loads(out)["hookSpecificOutput"]["updatedInput"]["command"]
    (work / "notes.txt").write_text("after\n")
    r = run(cmd)
    check("changed file after approval blocks the push", r.returncode != 0 and git("rev-parse", "main", cwd=remote).stdout.strip() != git("rev-parse", "main").stdout.strip(), r.stdout + r.stderr)
    print("blocked says:", r.stderr[:300])
    (work / "notes.txt").unlink()

    r = subprocess.run(["npx", "-y", TGZ, "log"], cwd=work, env=env, capture_output=True, text=True); print(r.stderr + r.stdout)
    nonce = cmd.split()[-1]
    first = sorted((home / ".araxia" / "receipts").iterdir())
    print([f.name for f in first])
    good = [f.stem for f in first if f.stem != nonce][-1] if len(first) > 1 else first[0].stem
    r = subprocess.run(["npx", "-y", TGZ, "verify", good], cwd=work, env=env, capture_output=True, text=True)
    check("araxia verify passes on the stored receipt", r.returncode == 0 and "Every check passed" in r.stderr + r.stdout, r.stderr[-300:])
    r = subprocess.run(["npx", "-y", TGZ, "export", good], cwd=work, env=env, capture_output=True, text=True)
    check("araxia export prints a file", r.returncode == 0 and r.stdout.startswith("{"), r.stderr)
    exp = home / "receipt.json"; exp.write_text(r.stdout)
    vp = laptop
    vp.goto(SITE + "/verify")
    vp.set_input_files("#file", str(exp))
    vp.get_by_role("button", name="Check the receipt").click()
    vp.locator("#result").wait_for(state="visible")
    txt = vp.inner_text("#result")
    check("/verify passes the gate's receipt", "git" in txt and "FAIL" not in txt.upper().replace("FAILS", ""), txt[:300])
    vp.screenshot(path=str(home / "verify.png"), full_page=True)
    # a tampered receipt: change the key's credential id
    bad = json.loads(exp.read_text()); bad["pinned"]["credentialId"] = "A" * 43
    exp2 = home / "bad.json"; exp2.write_text(json.dumps(bad))
    vp.goto(SITE + "/verify"); vp.set_input_files("#file", str(exp2)); vp.get_by_role("button", name="Check the receipt").click()
    vp.locator("#result").wait_for(state="visible"); t2 = vp.inner_text("#result")
    check("/verify refuses a receipt under a key it was not signed by", "credential" in t2.lower() and ("did not" in t2.lower() or "not" in t2.lower()), t2[:300])
    browser.close()

print(f"{sum(results)}/{len(results)} checks passed")
sys.exit(0 if all(results) else 1)
