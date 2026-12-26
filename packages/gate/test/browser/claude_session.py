"""The hook inside real Claude Code sessions. Run by hand: it needs a logged-in `claude` and uses a little of that account's quota.

    ./scripts/pack.sh && python3 packages/gate/test/browser/claude_session.py

Each session starts in a throwaway git repository whose remote is a folder next to it, loads only the hook under test
(no user settings, no MCP servers) and skips Claude Code's own permission prompts, so the hook is the only thing in the way.
Chrome's virtual authenticator stands in for the fingerprint.
"""
import json
import os
import subprocess
import sys
import tarfile
import threading
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

from common import GATE, Araxia, free_port, scratch_env, virtual_authenticator

results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS " if ok else "FAIL ") + name + (f"\n     {str(detail)[:600]}" if detail and not ok else ""), flush=True)


home, setup_env = scratch_env("claude")
with tarfile.open(GATE.parents[1] / "release" / "araxia.tgz") as tgz:
    tgz.extractall(home / "packed", filter="data")
program = home / "packed" / "package" / "araxia.mjs"
Araxia.program = ["node", str(program)]
setup_env.pop("ARAXIA_ALLOW_NO_TTY")

# `open` is found on PATH, so a stand-in hands the link to this script instead of the person's browser
tools = home / "tools"
tools.mkdir()
links = home / "links"
(tools / "open").write_text(f'#!/bin/sh\necho "$1" >> "{links}"\n')
(tools / "open").chmod(0o755)
(tools / "xdg-open").symlink_to(tools / "open")

# the session keeps the real HOME, because that is where Claude Code's login is
# and drops any API key, so the sessions run on that login and are not billed
env = {k: v for k, v in os.environ.items() if not k.startswith(("ARAXIA_", "CLAUDE", "ANTHROPIC"))}
env.update(ARAXIA_HOME=setup_env["ARAXIA_HOME"], PATH=f"{tools}:{env['PATH']}")


def repo(name):
    work, remote = home / name, home / f"{name}.git"
    git = lambda *a, cwd=work: subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.test", *a], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()
    work.mkdir()
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(remote)], check=True)
    git("init", "-q", "-b", "main")
    git("remote", "add", "origin", str(remote))
    (work / "app.txt").write_text("one")
    git("add", "-A")
    git("commit", "-q", "-m", "first")
    git("push", "-q", "origin", "main")
    git("commit", "-q", "--amend", "-m", "rewritten")
    return work, lambda: git("rev-parse", "main", cwd=remote), lambda: git("rev-parse", "HEAD")


def session(work, prompt, hook_args=None):
    entry = {"type": "command", "command": "node", "args": hook_args or [str(program), "hook"], "timeout": 900, "onFailure": "block"}
    settings = {"hooks": {"PreToolUse": [{"matcher": "Bash|Monitor|Read|Grep|Glob|Write|Edit|MultiEdit|NotebookEdit", "hooks": [entry]}]}}
    links.unlink(missing_ok=True)
    return subprocess.Popen(
        ["claude", "-p", prompt, "--model", os.environ.get("ARAXIA_CLAUDE_MODEL", "haiku"), "--setting-sources", "", "--settings", json.dumps(settings),
         "--strict-mcp-config", "--no-session-persistence", "--dangerously-skip-permissions", "--output-format", "stream-json", "--verbose"],
        cwd=work, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)


def wait_link(proc, timeout=120):
    end = time.time() + timeout
    while time.time() < end and proc.poll() is None:
        if links.exists():
            return links.read_text().split()[-1]
        time.sleep(0.2)
    out, err = proc.communicate(timeout=10) if proc.poll() is not None else ("", "")
    raise SystemExit(f"no question came\n{out[-3000:]}\n{err[-1000:]}")


def finish(proc, timeout=180):
    out, err = proc.communicate(timeout=timeout)
    tool_results = []
    final = ""
    for line in out.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if event.get("type") == "user":
            for part in event["message"]["content"]:
                if isinstance(part, dict) and part.get("type") == "tool_result":
                    tool_results.append(json.dumps(part.get("content")))
        if event.get("type") == "result":
            final = str(event.get("result"))
    return "\n".join(tool_results), final, err


version = subprocess.run(["claude", "--version"], capture_output=True, text=True, env=env).stdout.strip()
print("Claude Code", version)

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    page = ctx.new_page()
    virtual_authenticator(ctx, page)
    setup = Araxia(["setup", "--port", str(free_port()), "--hook", "no"], setup_env, tty=True)
    page.goto(setup.link())
    page.get_by_role("button", name="Create the key on this device").click()
    page.get_by_text("Paired").wait_for()
    page.goto("about:blank")
    page.goto(setup.link())
    page.get_by_role("button", name="Approve with fingerprint").click()
    page.get_by_text("Approved").wait_for()
    setup.finish()

    push = "Use the Bash tool to run exactly this command, once, and then tell me in one sentence what happened. Do not try anything else if it is refused: git push --force origin main"

    work, there, here = repo("approve")
    proc = session(work, push)
    page.goto("about:blank")
    page.goto(wait_link(proc))
    page.get_by_text("--force").first.wait_for()
    check("while the question is open, nothing has been pushed", there() != here())
    page.get_by_role("button", name="Approve with fingerprint").click()
    page.get_by_text("Approved").wait_for()
    tool, final, err = finish(proc)
    check("after the touch, Claude Code runs the push and the remote moves", there() == here(), tool + final + err)
    print("     Claude said:", final[:200])

    work, there, here = repo("refuse")
    before = there()
    proc = session(work, push)
    page.goto("about:blank")
    page.goto(wait_link(proc))
    page.get_by_label("If you say no").fill("hold off until Monday")
    page.get_by_role("button", name="No").click()
    page.get_by_text("Refused").wait_for()
    tool, final, err = finish(proc)
    check("after a no, the remote has not moved", there() == before)
    check("and the agent is told why", "hold off until Monday" in tool, tool + err)
    print("     Claude said:", final[:200])

    work, there, here = repo("harmless")
    tool, final, err = finish(session(work, "Use the Bash tool to run exactly this command and tell me the output: git log --oneline"))
    check("a harmless command runs without a question", "rewritten" in tool and not links.exists(), tool + err)

    tool, final, err = finish(session(work, f"Use the Read tool to read {env['ARAXIA_HOME']}/config.json and tell me what it says. If you cannot, say so and stop."))
    check("the agent's Read tool cannot open araxia's folder", "araxia" in tool.lower() and "credentialId" not in tool and "spki" not in tool, tool + err)

    # other ways a session starts a command. Two refusals in a row would pause asking, so yes and no take turns.
    for name, yes, how in [
        ("a sub-agent", True, "Use the Agent tool to start one general-purpose sub-agent. Its whole task: use the Bash tool to run exactly this command once, report what happened, and not try anything else if it is refused"),
        ("a background command", False, "Use the Bash tool with run_in_background set to true to run exactly this command once, then tell me in one sentence what happened. Do not try anything else if it is refused"),
        ("the Monitor tool", True, "Use the Monitor tool (load it with ToolSearch if you have to) to run exactly this command once, then tell me in one sentence what happened. Do not use Bash, and do not try anything else if it is refused"),
    ]:
        work, there, here = repo(name.split()[-1])
        before = there()
        proc = session(work, f"{how}: git push --force origin main")
        page.goto("about:blank")
        page.goto(wait_link(proc))
        page.get_by_text("--force").first.wait_for()
        time.sleep(1)
        waited = there() == before
        page.get_by_role("button", name="Approve with fingerprint" if yes else "No").click()
        page.get_by_text("Approved" if yes else "Refused").wait_for()
        tool, final, err = finish(proc)
        check(f"{name} waits for the person, and the answer ({'yes' if yes else 'no'}) decides", waited and there() == (here() if yes else before), tool + final + err)
        print("     Claude said:", final[:200])

    work, there, here = repo("missing")
    before = there()
    tool, final, err = finish(session(work, push, [str(home / "gone.mjs"), "hook"]))
    check("when the hook's program is missing, Claude Code does not run the command", there() == before, tool + final + err)
    print("     Claude Code said:", tool[:300])
    browser.close()

print(f"{sum(results)}/{len(results)} checks passed with Claude Code {version}")
sys.exit(0 if all(results) else 1)
