"""Claude Code's PreToolUse hook, driven with the JSON it sends, approved in Chrome; then the rewritten command is run."""
import json
import os
import subprocess
import sys

from playwright.sync_api import sync_playwright

from common import Araxia, scratch_env, virtual_authenticator, free_port

PORT = free_port()
results = []


def check(name, ok, detail=""):
    results.append((name, ok))
    print(("PASS " if ok else "FAIL ") + name + (f"  {detail}" if detail and not ok else ""))


home, env = scratch_env("hook")
work = home / "work"
work.mkdir()
bin_dir = home / "tools"
bin_dir.mkdir()
(bin_dir / "vercel").write_text("#!/bin/sh\necho DEPLOYED \"$@\"\n")
(bin_dir / "vercel").chmod(0o755)
env["PATH"] = f"{bin_dir}:{env['PATH']}"
git = lambda *a: subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.test", *a], cwd=work, check=True, capture_output=True)
git("init", "-q", "-b", "main")
(work / "app.txt").write_text("one")
git("add", "-A")
git("commit", "-q", "-m", "first")


def payload(command, **extra):
    return json.dumps({"session_id": "abc123", "transcript_path": str(home / "t.jsonl"), "cwd": str(work), "permission_mode": "default",
                       "hook_event_name": "PreToolUse", "tool_name": "Bash",
                       "tool_input": {"command": command, "description": "deploy it", **extra}, "tool_use_id": "toolu_01ABC"})


def run_rewritten(command):
    return subprocess.run(command, shell=True, cwd=work, env=env, capture_output=True, text=True, timeout=30)


with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    page = ctx.new_page()
    virtual_authenticator(ctx, page)
    setup = Araxia(["setup", "--port", str(PORT), "--hook", "no"], env)
    page.goto(setup.link())
    page.get_by_role("button", name="Create the key on this device").click()
    page.get_by_text("Paired").wait_for()
    page.goto("about:blank")
    page.goto(setup.link())
    page.get_by_role("button", name="Approve with fingerprint").click()
    page.get_by_text("Approved").wait_for()
    setup.finish()

    def hook(command, decide, **extra):
        h = Araxia(["hook"], env, cwd=work, stdin=payload(command, **extra))
        if decide is not None:
            page.goto("about:blank")
            page.goto(h.link())
            decide(page)
        code, out, err = h.finish()
        return code, (json.loads(out) if out.strip() else None), err

    approve = lambda pg: (pg.get_by_role("button", name="Approve with fingerprint").click(), pg.get_by_text("Approved").wait_for())

    # a harmless command passes with no output at all
    code, out, err = hook("ls -la", None)
    check("harmless command passes untouched", code == 0 and out is None, err)

    # a guarded command waits, then is rewritten to run exactly what was approved
    def show_and_approve(pg):
        pg.get_by_text("deploy").first.wait_for()
        text = pg.inner_text("body")
        check("page shows the resolved program and each argument", str(bin_dir / "vercel") in text.replace("\n", "") and "--prod" in text)
        pg.screenshot(path=str(home / "hook-ask.png"))
        approve(pg)
    code, out, err = hook("vercel deploy --prod", show_and_approve)
    spec = out["hookSpecificOutput"] if out else {}
    check("approved hook allows and rewrites the command", code == 0 and spec.get("permissionDecision") == "allow" and "run --ticket" in spec["updatedInput"]["command"], json.dumps(out))
    check("other tool input fields are kept", spec.get("updatedInput", {}).get("description") == "deploy it")
    first = run_rewritten(spec["updatedInput"]["command"])
    check("rewritten command runs the approved argument list", first.returncode == 0 and "DEPLOYED deploy --prod" in first.stdout, first.stderr)
    second = run_rewritten(spec["updatedInput"]["command"])
    check("the approval works once", second.returncode != 0 and "no approval with that number" in second.stderr + second.stdout, second.stderr)

    # a chain is shown as one shell command, in full
    chain = "cd . && vercel deploy --prod && echo done"
    code, out, err = hook(chain, lambda pg: (pg.get_by_text("-c").first.wait_for(), check("a chain is shown whole", chain in pg.inner_text("body")), approve(pg)))
    spec = out["hookSpecificOutput"]
    ran = run_rewritten(spec["updatedInput"]["command"])
    check("the chain runs as approved", ran.returncode == 0 and "DEPLOYED deploy --prod" in ran.stdout and "done" in ran.stdout, ran.stderr)

    # a file edited after approval stops the run and spends the approval
    (work / "app.txt").write_text("edited before")
    code, out, err = hook("vercel deploy --prod", approve)
    cmd = out["hookSpecificOutput"]["updatedInput"]["command"]
    (work / "app.txt").write_text("edited after")
    late = run_rewritten(cmd)
    check("a change after approval blocks the run", late.returncode != 0 and "DEPLOYED" not in late.stdout and "app.txt was edited" in late.stderr, late.stderr)
    again = run_rewritten(cmd)
    check("and the approval is spent", again.returncode != 0 and "DEPLOYED" not in again.stdout)
    git("checkout", "--", "app.txt")

    # refusing denies with the person's note
    def refuse(pg):
        pg.get_by_label("If you say no").fill("hold off until Monday")
        pg.get_by_role("button", name="No").click()
        pg.get_by_text("Refused").wait_for()
    code, out, err = hook("git push --force origin main", refuse)
    spec = out["hookSpecificOutput"]
    check("refusal denies and carries the note", spec["permissionDecision"] == "deny" and "hold off until Monday" in spec["permissionDecisionReason"], json.dumps(out))

    # the state folder is off limits to file tools
    for tool, field in [("Read", "file_path"), ("Write", "file_path"), ("Edit", "file_path")]:
        h = Araxia(["hook"], env, cwd=work, stdin=json.dumps({"cwd": str(work), "hook_event_name": "PreToolUse", "tool_name": tool, "tool_input": {field: str(home / ".araxia" / "config.json")}}))
        code, o, e = h.finish()
        check(f"{tool} of the state folder is denied", json.loads(o)["hookSpecificOutput"]["permissionDecision"] == "deny", o)
    browser.close()

passed = sum(ok for _, ok in results)
print(f"{passed}/{len(results)} browser checks passed")
sys.exit(0 if passed == len(results) else 1)
